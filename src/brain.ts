import type { Api, Model } from "@earendil-works/pi-ai";
import { completeSimple, getModel } from "@earendil-works/pi-ai/compat";
import { getCodexToken } from "./auth";
import type { BrainEvent, BrainRequest } from "./protocol";

export type Brain = {
	ask: (
		request: BrainRequest,
		emit: (event: BrainEvent) => void,
	) => Promise<void>;
};

export type BrainOptions = {
	provider?: string;
	model?: Model<Api> | string;
	complete?: typeof completeSimple;
	getToken?: typeof getCodexToken;
};

type ProposeResult =
	| { kind: "chat"; text: string }
	| { kind: "command"; command: string; why?: string }
	| { kind: "error"; message: string };

export function createBrain(options: BrainOptions = {}): Brain {
	return {
		async ask(request, emit) {
			const response = await proposeResponse(request, options);
			if (response.kind === "chat") emit({ type: "text", text: response.text });
			else if (response.kind === "error")
				emit({ type: "error", message: response.message });
			else
				emit({
					type: "proposal",
					command: response.command,
					explanation: response.why,
				});
			emit({ type: "done" });
		},
	};
}

async function proposeResponse(
	request: BrainRequest,
	options: BrainOptions,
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
	const streamOptions: {
		maxTokens: number;
		apiKey?: string;
		reasoning: "minimal" | "low" | "medium" | "high" | "xhigh";
	} = {
		maxTokens: 300,
		reasoning: "minimal",
	};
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
		const response = await (options.complete ?? completeSimple)(
			model,
			{
				systemPrompt:
					"You are dwiw, a fast natural shell brain. The router has already decided this is natural language, not a native shell command. Decide the best response type. If the user wants conversation, explanation, or advice, respond with exactly: CHAT: <short natural reply>. If the user wants the computer to do or check something through the shell, respond with exactly: COMMAND: <one runnable shell command>, then on the next line exactly: WHY: <at most 8 words saying what the command does, lowercase, no period>. The WHY line is shown dimly under the command so the user can tell at a glance whether you understood them; make it about intent, not syntax, and never restate the command itself. Answer from the context you were given whenever it is already sufficient: the 'history' and 'last output' blocks above are the user's real session, so questions like 'what did I just run', 'what was that error', or 'what did that print' must be answered with CHAT quoting the relevant line, never by proposing a command that re-derives it. Only reach for COMMAND when the answer genuinely requires running something. The 'shell' field above is the user's actual shell and your command MUST be valid syntax for exactly that shell — fish is not POSIX: it has no 'export VAR=x' (use 'set -x VAR x'), no '$(...)' preferred form (use '(...)'), no '&&'/'||' in older versions (use 'and'/'or'), no 'history N', and no bash-style redirects like '2>&1' (use '2>&1' only where fish supports it). When in doubt for fish, prefer a plain external command over a shell builtin. Do not ask for confirmation, just produce the command. Use the conversation so far to resolve follow-ups like 'yes do it' or 'yes check' into the concrete COMMAND that was being discussed. It has internet and standard tools; assume named tools are installed. Prefer Bun for JS/TS. No markdown, no backticks, no extra labels.",
				messages: [
					{
						role: "user",
						timestamp: Date.now(),
						content: `shell: ${request.context.shell ?? "sh"}\ncwd: ${request.context.cwd}\nmemory: ${(request.context.memory ?? []).join("; ")}\nconversation:\n${formatConversation(request.context.conversation)}\nhistory: ${request.context.history.join("\n")}\nlast output: ${request.context.lastOutput.slice(-4000)}\nrequest: ${request.message}`,
					},
				],
			},
			streamOptions,
		);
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
	} catch (error) {
		return {
			kind: "error" as const,
			message: `brain error: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
}

function formatConversation(
	conversation: BrainRequest["context"]["conversation"],
) {
	if (!conversation || conversation.length === 0) return "(none)";
	return conversation
		.map((turn) => `${turn.role === "user" ? "user" : "dwiw"}: ${turn.text}`)
		.join("\n");
}

function resolveModel(options: BrainOptions) {
	if (typeof options.model !== "string") return options.model;
	if (!options.model || !options.provider) return undefined;
	try {
		return (
			(getModel(
				options.provider as never,
				options.model as never,
			) as Model<Api>) ?? undefined
		);
	} catch {
		return undefined;
	}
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
