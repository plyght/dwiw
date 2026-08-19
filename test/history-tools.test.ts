import { expect, test } from "bun:test";
import { createHistoryTools } from "../src/history-tools";
import type { SessionJournal } from "../src/session-journal";

function journal(search: SessionJournal["search"]): SessionJournal {
	return {
		cwd: "/workspace",
		sessionId: "test",
		path: "/sessions/test.jsonl",
		currentTurns: [],
		record: async () => {
			throw new Error("record was not expected");
		},
		search,
	};
}

test("does not search either history source during construction", async () => {
	let sessionSearches = 0;
	let sdtExecutions = 0;
	const tools = createHistoryTools(
		"/workspace",
		journal(async () => {
			sessionSearches += 1;
			return { content: "", count: 0, truncated: false };
		}),
		{
			createSdt: () => ({
				definition: { name: "sdt_history" } as never,
				execute: async () => {
					sdtExecutions += 1;
					return { content: "", isError: false, summary: "" };
				},
			}),
		},
	);
	expect(tools.definitions.map((tool) => tool.name)).toEqual([
		"session_history",
		"sdt_history",
	]);
	expect(sessionSearches).toBe(0);
	expect(sdtExecutions).toBe(0);
});

test("retrieves and redacts session history only when called", async () => {
	let received: unknown;
	const tools = createHistoryTools(
		"/workspace",
		journal(async (options) => {
			received = options;
			return {
				content: "User: use API_TOKEN=secret-value-here",
				count: 1,
				truncated: false,
			};
		}),
		{
			createSdt: () => ({
				definition: { name: "sdt_history" } as never,
				execute: async () => {
					throw new Error("sdt was not expected");
				},
			}),
		},
	);
	const result = await tools.execute("session_history", {
		query: "API_TOKEN",
		maxTurns: 3,
	});
	expect(received).toEqual({ query: "API_TOKEN", maxTurns: 3 });
	expect(result).toEqual({
		content: "User: use API_TOKEN=[redacted]",
		isError: false,
		summary: "Recalled 1 prior turn",
	});
});

test("dispatches sdt lazily and rejects invalid session arguments", async () => {
	let sdtArguments: unknown;
	const tools = createHistoryTools(
		"/workspace",
		journal(async () => ({ content: "", count: 0, truncated: false })),
		{
			createSdt: () => ({
				definition: { name: "sdt_history" } as never,
				execute: async (arguments_) => {
					sdtArguments = arguments_;
					return {
						content: "recent state",
						isError: false,
						summary: "Inspected sdt status",
					};
				},
			}),
		},
	);
	expect(
		await tools.execute("session_history", { maxTurns: 21 }),
	).toMatchObject({ isError: true });
	expect(await tools.execute("unknown", {})).toBeUndefined();
	expect(await tools.execute("sdt_history", { action: "status" })).toEqual({
		content: "recent state",
		isError: false,
		summary: "Inspected sdt status",
	});
	expect(sdtArguments).toEqual({ action: "status" });
});
