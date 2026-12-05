import type {
	Api,
	Context,
	Model,
	SimpleStreamOptions,
	ToolCall,
	ToolResultMessage,
} from "@earendil-works/pi-ai";
import { completeSimple, getModel } from "@earendil-works/pi-ai/compat";
import { type AgentToolExecution, createAgentTools } from "./agent-tools";
import { getCodexToken } from "./auth";
import type { ModelSettings } from "./config";
import { createHistoryTools } from "./history-tools";
import type { BrainEvent, BrainRequest, ToolActivityAction } from "./protocol";
import {
	createSessionJournal,
	type SessionJournal,
	type SessionToolAction,
} from "./session-journal";

const MAX_TOOL_ROUNDS = 5;
const MAX_TOOL_CALLS = 8;

export type Brain = {
	ask: (
		request: BrainRequest,
		emit: (event: BrainEvent) => void,
		settings?: BrainModelSettings,
	) => Promise<void>;
};

export type BrainModelSettings = Partial<Omit<ModelSettings, "model">> & {
	model?: Model<Api> | string;
	apiKey?: string;
};

export type BrainOptions = BrainModelSettings & {
	complete?: typeof completeSimple;
	getToken?: typeof getCodexToken;
	createTools?: typeof createAgentTools;
	createJournal?: typeof createSessionJournal;
};

type ProposeResult =
	| { kind: "chat"; text: string }
	| { kind: "command"; command: string; why?: string }
	| { kind: "error"; message: string };

export function createBrain(options: BrainOptions = {}): Brain {
	const journals = new Map<string, SessionJournal>();
	const journalFor = (cwd: string): SessionJournal => {
		const existing = journals.get(cwd);
		if (existing) return existing;
		let journalPromise: Promise<SessionJournal> | undefined;
		const load = async () => {
			if (!journalPromise)
				journalPromise = (options.createJournal ?? createSessionJournal)(cwd);
			return await journalPromise;
		};
		const lazy: SessionJournal = {
			cwd,
			sessionId: "pending",
			path: "",
			currentTurns: [],
			record: async (turn) => await (await load()).record(turn),
			search: async (searchOptions) =>
				await (await load()).search(searchOptions),
		};
		journals.set(cwd, lazy);
		return lazy;
	};
	return {
		async ask(request, emit, settings) {
			const journal = journalFor(request.context.cwd);
			const toolActions: SessionToolAction[] = [];
			const response = await proposeResponse(
				request,
				{ ...options, ...settings },
				emit,
				journal,
				toolActions,
			);
			if (response.kind === "chat") emit({ type: "text", text: response.text });
			else if (response.kind === "error")
				emit({ type: "error", message: response.message });
			else
				emit({
					type: "proposal",
					command: response.command,
					explanation: response.why,
				});
			if (response.kind !== "error") {
				await journal
					.record({
						userRequest: request.message,
						finalResponse: {
							kind: response.kind,
							text: response.kind === "chat" ? response.text : response.command,
						},
						toolActions,
					})
					.catch(() => undefined);
			}
			emit({ type: "done" });
		},
	};
}

async function proposeResponse(
	request: BrainRequest,
	options: BrainOptions,
	emit: (event: BrainEvent) => void,
	journal: SessionJournal,
	toolActions: SessionToolAction[],
): Promise<ProposeResult> {
	const model = resolveModel(options);
	if (!model) {
		if (options.provider && options.model)
			return {
				kind: "error" as const,
				message: `'${String(options.model)}' is not a known model for provider '${options.provider}' — fix model in ~/.dwiw/config.json`,
			};
		return {
			kind: "error" as const,
			message:
				"no model configured — set provider and model in ~/.dwiw/config.json",
		};
	}
	const streamOptions: SimpleStreamOptions = {
		maxTokens: 800,
		reasoning: "minimal",
		apiKey: options.apiKey,
	};
	const codex = model.api === "openai-codex-responses";
	const openai = model.api === "openai-responses";
	const serviceTier =
		options.speed === "ultrafast"
			? "ultrafast"
			: options.speed === "fast"
				? codex
					? "priority"
					: "fast"
				: openai
					? "default"
					: undefined;
	if ((codex || openai) && serviceTier) {
		streamOptions.onPayload = (payload) =>
			payload && typeof payload === "object"
				? { ...payload, service_tier: serviceTier }
				: undefined;
	}
	if (codex) {
		const routingHint = `model=${model.id}`;
		streamOptions.headers = {
			"x-codex-routing-hint": serviceTier
				? `${routingHint};tier=${serviceTier}`
				: routingHint,
		};
	}
	if (options.provider === "openai-codex") {
		let token: string | null = null;
		try {
			token = await (options.getToken ?? getCodexToken)();
		} catch (error) {
			return {
				kind: "error" as const,
				message: `auth error — try 'dwiw login' again (${error instanceof Error ? error.message : String(error)})`,
			};
		}
		if (!token)
			return {
				kind: "error" as const,
				message: "not signed in — run 'dwiw login'",
			};
		streamOptions.apiKey = token;
	}
	try {
		const workspaceTools = await (options.createTools ?? createAgentTools)(
			request.context.cwd,
		);
		const historyTools = createHistoryTools(request.context.cwd, journal);
		const context: Context = {
			systemPrompt:
				"You are dwiw, a fast natural shell agent. The router has already decided this is natural language, not a native shell command. You have workspace tools for listing, searching, reading, and exact file edits. You also have session_history for older DWIW work and sdt_history for exact Superdetermine repository history; call either only when the request actually depends on prior work beyond the one recent exchange supplied. Use tools repeatedly when needed, inspect files before changing them, and keep every action inside the current workspace. Briefly narrate useful progress before or between tool calls in plain text because the user sees it in a chronological terminal transcript; do not add speaker labels or dump tool results. After tools finish, respond with exactly CHAT: <concise answer describing findings or completed work>. If the request instead needs a command to run in the user's interactive shell, respond with exactly COMMAND: <one runnable shell command>, then on the next line exactly WHY: <at most 8 words saying what the command does, lowercase, no period>. Never return COMMAND for work already completed with tools. Answer from supplied context whenever sufficient. The shell field is the user's actual shell and every proposed command must use its syntax. Do not ask for confirmation. Prefer Bun for JS/TS. No markdown, no backticks, no extra labels.",
			messages: [
				{
					role: "user",
					timestamp: Date.now(),
					content: `shell: ${request.context.shell ?? "sh"}\ncwd: ${request.context.cwd}\nmemory: ${(request.context.memory ?? []).join("; ")}\nconversation:\n${formatConversation(request.context.conversation)}\nhistory: ${request.context.history.join("\n")}\nlast output: ${request.context.lastOutput.slice(-4000)}\nrequest: ${request.message}`,
				},
			],
			tools: [...workspaceTools.definitions, ...historyTools.definitions],
		};
		let toolRounds = 0;
		let toolCalls = 0;
		while (true) {
			const response = await (options.complete ?? completeSimple)(
				model,
				context,
				streamOptions,
			);
			if (
				response.stopReason === "error" ||
				response.stopReason === "aborted"
			) {
				return {
					kind: "error",
					message:
						response.errorMessage || "model request ended before responding",
				};
			}
			const calls = response.content.filter(
				(item): item is ToolCall => item.type === "toolCall",
			);
			if (calls.length === 0) {
				const text = response.content
					.filter((item) => item.type === "text")
					.map((item) => item.text)
					.join("")
					.trim();
				const parsed = parseBrainResponse(text);
				if (parsed) return parsed;
				return {
					kind: "error" as const,
					message: "model returned an invalid response",
				};
			}
			if (!context.tools)
				return {
					kind: "error" as const,
					message: "model requested another tool after reaching the limit",
				};
			context.messages.push(response);
			toolRounds += 1;
			for (const item of response.content) {
				if (item.type === "text") {
					const text = item.text.trim();
					if (text) emit({ type: "narration", text });
					continue;
				}
				if (item.type !== "toolCall") continue;
				const call = item;
				let result: AgentToolExecution;
				if (toolCalls >= MAX_TOOL_CALLS) {
					result = {
						content: "Error: tool call limit reached",
						isError: true,
						summary: "Tool call limit reached",
					};
				} else {
					toolCalls += 1;
					emit(toolActivity(call));
					result =
						(await historyTools.execute(call.name, call.arguments)) ??
						(await workspaceTools.execute(call.name, call.arguments));
					toolActions.push({
						name: call.name,
						target: toolTarget(call),
						summary: journalToolSummary(call, result),
						isError: result.isError,
					});
				}
				const toolResult: ToolResultMessage = {
					role: "toolResult",
					toolCallId: call.id,
					toolName: call.name,
					content: [{ type: "text", text: result.content }],
					details: { summary: result.summary },
					isError: result.isError,
					timestamp: Date.now(),
				};
				context.messages.push(toolResult);
			}
			if (toolRounds >= MAX_TOOL_ROUNDS || toolCalls >= MAX_TOOL_CALLS)
				context.tools = undefined;
		}
	} catch (error) {
		return {
			kind: "error" as const,
			message: `brain error: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
}

function toolActivity(call: ToolCall): BrainEvent {
	const actionByName: Record<string, ToolActivityAction> = {
		list_files: "list",
		search_text: "search",
		read_file: "read",
		replace_text: "edit",
		session_history: "inspect",
		sdt_history: "inspect",
	};
	return {
		type: "activity",
		id: call.id,
		action: actionByName[call.name] ?? "tool",
		tool: call.name,
		target: toolTarget(call),
	};
}

function toolTarget(call: ToolCall): string | undefined {
	if (call.name === "search_text" || call.name === "session_history")
		return displayArgument(call.arguments.query, true) ?? "recent turns";
	if (call.name === "sdt_history") {
		const action = displayArgument(call.arguments.action);
		const path = displayArgument(call.arguments.path);
		return [action, path].filter(Boolean).join(" ") || undefined;
	}
	return displayArgument(call.arguments.path);
}

function displayArgument(value: unknown, quote = false): string | undefined {
	if (typeof value !== "string" || value.length === 0) return undefined;
	const compact = value.replace(/\s+/g, " ").trim().slice(0, 120);
	return quote ? JSON.stringify(compact) : compact;
}

function journalToolSummary(
	call: ToolCall,
	result: AgentToolExecution,
): string {
	if (call.name !== "replace_text" || result.isError) return result.summary;
	const oldText = journalValue(call.arguments.oldText);
	const newText = journalValue(call.arguments.newText);
	if (!oldText || newText === undefined) return result.summary;
	return `${result.summary}: replaced ${oldText} with ${newText}`;
}

function journalValue(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	return JSON.stringify(value.replace(/\s+/g, " ").trim().slice(0, 120));
}

function formatConversation(
	conversation: BrainRequest["context"]["conversation"],
) {
	if (!conversation || conversation.length === 0) return "(none)";
	return conversation
		.map((turn) => `${turn.role === "user" ? "user" : "dwiw"}: ${turn.text}`)
		.join("\n");
}

function resolveModel(options: BrainOptions): Model<Api> | undefined {
	if (typeof options.model !== "string") return options.model;
	if (!options.model || !options.provider) return undefined;
	const known = getModel(options.provider as never, options.model as never) as
		| Model<Api>
		| undefined;
	if (known) return known;
	const model = options.modelCatalog;
	if (model?.id !== options.model || model.provider !== options.provider)
		return undefined;
	const fallbackModels = {
		"openai-codex": getModel("openai-codex", "gpt-5.6-luna"),
		openai: getModel("openai", "gpt-5.6-luna"),
		anthropic: getModel("anthropic", "claude-haiku-4-5"),
	};
	const fallback = fallbackModels[model.provider];
	if (!fallback) return undefined;
	const leastReasoning = [
		"minimal",
		"low",
		"medium",
		"high",
		"xhigh",
		"max",
	].find((level) => model.supportedReasoning?.includes(level));
	return {
		...fallback,
		id: model.id,
		name: model.name,
		contextWindow: model.contextWindow ?? fallback.contextWindow,
		maxTokens: model.maxTokens ?? fallback.maxTokens,
		input: model.input ?? fallback.input,
		reasoning: model.supportedReasoning
			? Boolean(leastReasoning)
			: fallback.reasoning,
		thinkingLevelMap: leastReasoning
			? { minimal: leastReasoning }
			: fallback.thinkingLevelMap,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
}

export function parseBrainResponse(text: string): ProposeResult | undefined {
	const why = text.match(/^\s*WHY:\s*(.+)$/im)?.[1]?.trim();
	const body = text.replace(/^\s*WHY:.*$/gim, "").trim();
	const chat = body.match(/^CHAT:\s*([\s\S]*)$/i);
	if (chat?.[1]?.trim()) return { kind: "chat" as const, text: chat[1].trim() };
	const command = body.match(/^COMMAND:\s*([\s\S]*)$/i);
	if (command?.[1]?.trim()) {
		const sanitized = sanitizeCommand(command[1]);
		if (sanitized)
			return {
				kind: "command" as const,
				command: sanitized,
				why: cleanWhy(why),
			};
	}
	return undefined;
}

function cleanWhy(why: string | undefined) {
	if (!why) return undefined;
	const trimmed = why.replace(/^["'`]|["'`.]+$/g, "").trim();
	if (!trimmed) return undefined;
	const words = trimmed.split(/\s+/);
	return (words.length > 10 ? words.slice(0, 10).join(" ") : trimmed)
		.toLowerCase()
		.slice(0, 72);
}

function sanitizeCommand(text: string) {
	return text
		.replace(/^```(?:sh|bash|shell)?/i, "")
		.replace(/```$/i, "")
		.split("\n")
		.find((line) => line.trim() && !line.trim().startsWith("#"))
		?.trim();
}
