import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Context, Model, ToolCall } from "@earendil-works/pi-ai";
import type { BrainOptions } from "../src/brain";
import {
	createBrain as createRuntimeBrain,
	parseBrainResponse,
} from "../src/brain";
import type { BrainEvent, BrainRequest } from "../src/protocol";
import {
	createSessionJournal,
	type SessionJournal,
	type SessionTurn,
} from "../src/session-journal";

const request: BrainRequest = {
	type: "prompt",
	message: "show me big files",
	context: { cwd: "/tmp", history: [], lastOutput: "" },
};

async function collect(brain: ReturnType<typeof createBrain>) {
	const events: BrainEvent[] = [];
	await brain.ask(request, (event) => events.push(event));
	return events;
}

const model = {} as Model<Api>;
const temporaryDirectories: string[] = [];

function createBrain(options: BrainOptions = {}) {
	return createRuntimeBrain({
		...options,
		createJournal:
			options.createJournal ??
			(async (cwd) => {
				const turns: SessionTurn[] = [];
				return {
					cwd,
					sessionId: "test",
					path: "",
					currentTurns: turns,
					record: async (turn) => {
						const entry = {
							version: 1,
							id: `turn-${turns.length + 1}`,
							sessionId: "test",
							timestamp: new Date(0).toISOString(),
							cwd,
							userRequest: turn.userRequest,
							finalResponse: turn.finalResponse,
							toolActions: turn.toolActions ?? [],
						} satisfies SessionTurn;
						turns.push(entry);
						return entry;
					},
					search: async () => ({
						content: "No matching session history found.",
						count: 0,
						truncated: false,
					}),
				} satisfies SessionJournal;
			}),
	});
}

afterEach(async () => {
	await Promise.all(
		temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })),
	);
});

function assistant(content: Array<{ type: "text"; text: string } | ToolCall>) {
	return {
		role: "assistant",
		content,
		api: "test",
		provider: "test",
		model: "test",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: content.some((item) => item.type === "toolCall")
			? "toolUse"
			: "stop",
		timestamp: Date.now(),
	} as Awaited<ReturnType<NonNullable<BrainOptions["complete"]>>>;
}

function completionReturning(text: string) {
	return (async () => assistant([{ type: "text", text }])) as NonNullable<
		BrainOptions["complete"]
	>;
}

function expectFailure(events: BrainEvent[], message: string) {
	const error = events.find((event) => event.type === "error");
	expect(error?.type === "error" && error.message).toContain(message);
	expect(events.some((event) => event.type === "proposal")).toBe(false);
	expect(events.at(-1)?.type).toBe("done");
}

test("parses a command with its rationale", () => {
	expect(
		parseBrainResponse("COMMAND: bun run check\nWHY: re-run the failing gate"),
	).toEqual({
		kind: "command",
		command: "bun run check",
		why: "re-run the failing gate",
	});
});

test("keeps the command when no rationale is given", () => {
	expect(parseBrainResponse("COMMAND: git status")).toEqual({
		kind: "command",
		command: "git status",
		why: undefined,
	});
});

test("never leaks the rationale line into the command", () => {
	const parsed = parseBrainResponse(
		"COMMAND: ls -la\nWHY: list everything here",
	);
	expect(parsed?.kind === "command" && parsed.command).toBe("ls -la");
});

test("normalizes a noisy rationale", () => {
	const parsed = parseBrainResponse('COMMAND: ls\nWHY: "Lists The Files."');
	expect(parsed?.kind === "command" && parsed.why).toBe("lists the files");
});

test("caps a runaway rationale", () => {
	const long = Array.from({ length: 30 }, () => "word").join(" ");
	const parsed = parseBrainResponse(`COMMAND: ls\nWHY: ${long}`);
	const why = parsed?.kind === "command" ? (parsed.why ?? "") : "";
	expect(why.split(/\s+/).length).toBeLessThanOrEqual(10);
});

test("still parses chat replies", () => {
	expect(parseBrainResponse("CHAT: you are on master")).toEqual({
		kind: "chat",
		text: "you are on master",
	});
});

test("says so plainly when the configured model is unknown", async () => {
	const events = await collect(
		createBrain({ provider: "openai-codex", model: "gpt-9.9-imaginary" }),
	);
	expectFailure(events, "not a known model");
	expectFailure(events, "gpt-9.9-imaginary");
});

test("applies the model and speed selected for each request", async () => {
	const calls: Array<{ id: string; payload: unknown; hint: unknown }> = [];
	const brain = createBrain({
		getToken: async () => "test-token",
		complete: async (model, _context, options) => {
			calls.push({
				id: model.id,
				payload: await options?.onPayload?.({ model: model.id }, model),
				hint: options?.headers?.["x-codex-routing-hint"],
			});
			return assistant([{ type: "text", text: "CHAT: done" }]);
		},
	});
	const provider = "openai-codex";
	const latest = "gpt-6.2-sol";
	await brain.ask(request, () => {}, {
		provider,
		model: "gpt-5.6-luna",
		speed: "standard",
	});
	const modelCatalog: NonNullable<BrainOptions["modelCatalog"]> = {
		provider,
		id: latest,
		name: "GPT-6.2 Sol",
		speeds: ["standard", "fast", "ultrafast"],
		supportedReasoning: ["low", "medium", "high"],
	};
	for (const speed of ["fast", "ultrafast"] as const) {
		await brain.ask(request, () => {}, {
			provider,
			model: latest,
			speed,
			modelCatalog,
		});
	}
	await brain.ask(request, () => {}, {
		provider: "openai",
		model: "gpt-5.6-luna",
		speed: "fast",
	});
	await brain.ask(request, () => {}, {
		provider: "anthropic",
		model: "claude-haiku-4-5",
		speed: "fast",
	});
	expect(calls).toEqual([
		{
			id: "gpt-5.6-luna",
			payload: undefined,
			hint: "model=gpt-5.6-luna",
		},
		{
			id: latest,
			payload: { model: latest, service_tier: "priority" },
			hint: `model=${latest};tier=priority`,
		},
		{
			id: latest,
			payload: { model: latest, service_tier: "ultrafast" },
			hint: `model=${latest};tier=ultrafast`,
		},
		{
			id: "gpt-5.6-luna",
			payload: { model: "gpt-5.6-luna", service_tier: "fast" },
			hint: undefined,
		},
		{ id: "claude-haiku-4-5", payload: undefined, hint: undefined },
	]);
});

test("fails visibly when nothing is configured", async () => {
	const events = await collect(createBrain({}));
	expectFailure(events, "no model configured");
});

test("fails visibly when authentication throws", async () => {
	const events = await collect(
		createBrain({
			provider: "openai-codex",
			model,
			getToken: async () => {
				throw new Error("refresh rejected");
			},
		}),
	);
	expectFailure(events, "auth error");
	expectFailure(events, "refresh rejected");
});

test("fails visibly when the user is not signed in", async () => {
	const events = await collect(
		createBrain({
			provider: "openai-codex",
			model,
			getToken: async () => null,
		}),
	);
	expectFailure(events, "not signed in");
});

test("rejects malformed and empty model responses", async () => {
	for (const response of ["ls -la", "", "COMMAND:", "CHAT:"]) {
		const events = await collect(
			createBrain({ model, complete: completionReturning(response) }),
		);
		expectFailure(events, "model returned an invalid response");
	}
});

test("fails visibly when the provider throws", async () => {
	const events = await collect(
		createBrain({
			model,
			complete: (async () => {
				throw new Error("provider unavailable");
			}) as NonNullable<BrainOptions["complete"]>,
		}),
	);
	expectFailure(events, "provider unavailable");
});

test("emits a proposal only for a valid command response", async () => {
	const events = await collect(
		createBrain({
			model,
			complete: completionReturning("COMMAND: ls -la\nWHY: list files"),
		}),
	);
	expect(events).toEqual([
		{
			type: "proposal",
			command: "ls -la",
			explanation: "list files",
		},
		{ type: "done" },
	]);
});

test("runs tool calls across model rounds and exposes their real names", async () => {
	const contexts: Array<{
		messages: Context["messages"];
		toolNames: string[];
	}> = [];
	const responses = [
		assistant([
			{ type: "text", text: "i’ll take a look!" },
			{
				type: "toolCall",
				id: "call-1",
				name: "read_file",
				arguments: { path: "package.json" },
			},
			{ type: "text", text: "now i’m checking the readme." },
			{
				type: "toolCall",
				id: "call-2",
				name: "read_file",
				arguments: { path: "README.txt" },
			},
		]),
		assistant([{ type: "text", text: "CHAT: this is the dwiw repo" }]),
	];
	const events = await collect(
		createBrain({
			model,
			complete: (async (_model, context) => {
				contexts.push({
					messages: structuredClone(context.messages),
					toolNames: context.tools?.map((tool) => tool.name) ?? [],
				});
				const response = responses.shift();
				if (!response) throw new Error("unexpected completion");
				return response;
			}) as NonNullable<BrainOptions["complete"]>,
			createTools: async () => ({
				definitions: [] as never,
				execute: async () => ({
					content: '{"name":"dwiw"}',
					isError: false,
					summary: "Read package.json",
				}),
			}),
		}),
	);
	expect(events).toEqual([
		{ type: "narration", text: "i’ll take a look!" },
		{
			type: "activity",
			id: "call-1",
			action: "read",
			tool: "read_file",
			target: "package.json",
		},
		{ type: "narration", text: "now i’m checking the readme." },
		{
			type: "activity",
			id: "call-2",
			action: "read",
			tool: "read_file",
			target: "README.txt",
		},
		{ type: "text", text: "this is the dwiw repo" },
		{ type: "done" },
	]);
	expect(contexts).toHaveLength(2);
	expect(contexts[0]?.toolNames).toEqual(["session_history", "sdt_history"]);
	expect(contexts[1]?.messages.map((message) => message.role)).toEqual([
		"user",
		"assistant",
		"toolResult",
		"toolResult",
	]);
	expect(contexts[1]?.messages[2]).toMatchObject({
		role: "toolResult",
		toolCallId: "call-1",
		toolName: "read_file",
		isError: false,
	});
});

test("edits a workspace file and then returns a normal answer", async () => {
	const root = await mkdtemp(join(tmpdir(), "dwiw-brain-"));
	temporaryDirectories.push(root);
	const path = join(root, "answer.txt");
	await writeFile(path, "answer: 41\n");
	const responses = [
		assistant([
			{
				type: "toolCall",
				id: "edit-1",
				name: "replace_text",
				arguments: {
					path: "answer.txt",
					oldText: "41",
					newText: "42",
				},
			},
		]),
		assistant([{ type: "text", text: "CHAT: Updated answer.txt to 42." }]),
	];
	const events: BrainEvent[] = [];
	await createBrain({
		model,
		complete: (async () => {
			const response = responses.shift();
			if (!response) throw new Error("unexpected completion");
			return response;
		}) as NonNullable<BrainOptions["complete"]>,
	}).ask(
		{
			type: "prompt",
			message: "change the answer to 42",
			context: { cwd: root, history: [], lastOutput: "" },
		},
		(event) => events.push(event),
	);
	expect(await readFile(path, "utf8")).toBe("answer: 42\n");
	expect(events.some((event) => event.type === "proposal")).toBe(false);
	expect(events).toContainEqual({
		type: "activity",
		id: "edit-1",
		action: "edit",
		tool: "replace_text",
		target: "answer.txt",
	});
	expect(events).toContainEqual({
		type: "text",
		text: "Updated answer.txt to 42.",
	});
});

test("bounds tool rounds and forces a final answer", async () => {
	let calls = 0;
	const events = await collect(
		createBrain({
			model,
			complete: (async (_model, context) => {
				calls += 1;
				if (!context.tools)
					return assistant([
						{ type: "text", text: "CHAT: stopped after enough inspection" },
					]);
				return assistant([
					{
						type: "toolCall",
						id: `list-${calls}`,
						name: "list_files",
						arguments: {},
					},
				]);
			}) as NonNullable<BrainOptions["complete"]>,
			createTools: async () => ({
				definitions: [] as never,
				execute: async () => ({
					content: "file.txt",
					isError: false,
					summary: "Listed 1 file",
				}),
			}),
		}),
	);
	expect(calls).toBe(6);
	expect(events.filter((event) => event.type === "activity")).toHaveLength(5);
	expect(events).toContainEqual({
		type: "text",
		text: "stopped after enough inspection",
	});
});

test("records turns after completion and recalls them only through the tool", async () => {
	const root = await mkdtemp(join(tmpdir(), "dwiw-session-brain-"));
	const sessions = await mkdtemp(join(tmpdir(), "dwiw-session-files-"));
	temporaryDirectories.push(root, sessions);
	let journalCreations = 0;
	let completions = 0;
	let recalled = "";
	const brain = createRuntimeBrain({
		model,
		createJournal: async (cwd) => {
			journalCreations += 1;
			return await createSessionJournal(cwd, {
				sessionsDirectory: sessions,
				sessionId: "brain-session",
			});
		},
		createTools: async () => ({
			definitions: [] as never,
			execute: async () => ({
				content: "unexpected workspace tool",
				isError: true,
				summary: "Unexpected workspace tool",
			}),
		}),
		complete: (async (_model, context) => {
			completions += 1;
			if (completions === 1) {
				expect(journalCreations).toBe(0);
				return assistant([
					{ type: "text", text: "CHAT: Changed the timeout." },
				]);
			}
			if (completions === 2)
				return assistant([
					{
						type: "toolCall",
						id: "history-1",
						name: "session_history",
						arguments: { query: "timeout" },
					},
				]);
			const result = context.messages.find(
				(message) => message.role === "toolResult",
			);
			recalled =
				result?.role === "toolResult" && result.content[0]?.type === "text"
					? result.content[0].text
					: "";
			return assistant([
				{ type: "text", text: "CHAT: I found the previous timeout change." },
			]);
		}) as NonNullable<BrainOptions["complete"]>,
	});
	const firstEvents: BrainEvent[] = [];
	await brain.ask(
		{
			type: "prompt",
			message: "change the timeout",
			context: { cwd: root, history: [], lastOutput: "" },
		},
		(event) => firstEvents.push(event),
	);
	expect(journalCreations).toBe(1);
	const secondEvents: BrainEvent[] = [];
	await brain.ask(
		{
			type: "prompt",
			message: "what did you do before?",
			context: { cwd: root, history: [], lastOutput: "" },
		},
		(event) => secondEvents.push(event),
	);
	expect(recalled).toContain("change the timeout");
	expect(recalled).toContain("Changed the timeout.");
	expect(secondEvents).toContainEqual({
		type: "activity",
		id: "history-1",
		action: "inspect",
		tool: "session_history",
		target: '"timeout"',
	});
	expect(journalCreations).toBe(1);
	const files = await Array.fromAsync(
		new Bun.Glob("*.jsonl").scan({ cwd: sessions, absolute: true }),
	);
	const stored = (await readFile(files[0] ?? "", "utf8"))
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	expect(stored).toHaveLength(2);
	expect(stored[1]?.toolActions).toEqual([
		{
			name: "session_history",
			target: '"timeout"',
			summary: "Recalled 1 prior turn",
			isError: false,
		},
	]);
});

test("journals a bounded description of exact file replacements", async () => {
	const root = await mkdtemp(join(tmpdir(), "dwiw-journal-edit-"));
	temporaryDirectories.push(root);
	const recorded: Array<Parameters<SessionJournal["record"]>[0]> = [];
	const responses = [
		assistant([
			{
				type: "toolCall",
				id: "replace-history",
				name: "replace_text",
				arguments: {
					path: "config.ts",
					oldText: "timeout = 12_000",
					newText: "timeout = 90_000",
				},
			},
		]),
		assistant([{ type: "text", text: "CHAT: Updated the timeout." }]),
	];
	const brain = createBrain({
		model,
		complete: (async () =>
			responses.shift() as (typeof responses)[number]) as NonNullable<
			BrainOptions["complete"]
		>,
		createTools: async () => ({
			definitions: [] as never,
			execute: async () => ({
				content: "Replaced exact text in config.ts.",
				isError: false,
				summary: "Edited config.ts",
			}),
		}),
		createJournal: async (cwd) => ({
			cwd,
			sessionId: "edit-test",
			path: "",
			currentTurns: [],
			record: async (turn) => {
				recorded.push(turn);
				return {} as SessionTurn;
			},
			search: async () => ({ content: "", count: 0, truncated: false }),
		}),
	});
	await brain.ask(
		{
			type: "prompt",
			message: "increase the timeout",
			context: { cwd: root, history: [], lastOutput: "" },
		},
		() => undefined,
	);
	expect(recorded[0]?.toolActions).toEqual([
		{
			name: "replace_text",
			target: "config.ts",
			summary:
				'Edited config.ts: replaced "timeout = 12_000" with "timeout = 90_000"',
			isError: false,
		},
	]);
});

test("always terminates with done", async () => {
	for (const options of [
		{},
		{ provider: "", model: "" },
		{ provider: "openai-codex", model: "gpt-9.9-imaginary" },
	])
		expect((await collect(createBrain(options))).at(-1)?.type).toBe("done");
});
