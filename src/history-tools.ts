import { type Tool, Type } from "@earendil-works/pi-ai";
import type { AgentToolExecution } from "./agent-tools";
import { redactSensitiveText } from "./plugins";
import { createSdtHistory } from "./sdt-history";
import type { SessionJournal } from "./session-journal";

const MAX_HISTORY_TURNS = 20;

export const SESSION_HISTORY_TOOL_DEFINITION = {
	name: "session_history",
	description:
		"Retrieve earlier DWIW turns for the current workspace on demand. Use this when the request refers to work older than the one recent exchange already provided.",
	parameters: Type.Object(
		{
			query: Type.Optional(Type.String({ minLength: 1 })),
			maxTurns: Type.Optional(
				Type.Integer({ minimum: 1, maximum: MAX_HISTORY_TURNS }),
			),
		},
		{ additionalProperties: false },
	),
} satisfies Tool;

export type HistoryToolsOptions = {
	createSdt?: typeof createSdtHistory;
};

function failure(error: unknown): AgentToolExecution {
	const message = error instanceof Error ? error.message : String(error);
	return { content: `Error: ${message}`, isError: true, summary: message };
}

function sessionArguments(arguments_: Record<string, unknown>): {
	query?: string;
	maxTurns?: number;
} {
	if (
		!arguments_ ||
		typeof arguments_ !== "object" ||
		Array.isArray(arguments_)
	)
		throw new Error("arguments must be an object");
	const unknown = Object.keys(arguments_).find(
		(key) => !["query", "maxTurns"].includes(key),
	);
	if (unknown) throw new Error(`unknown argument: ${unknown}`);
	const query = arguments_.query;
	if (query !== undefined && (typeof query !== "string" || query.length === 0))
		throw new Error("query must be a non-empty string");
	const maxTurns = arguments_.maxTurns;
	if (
		maxTurns !== undefined &&
		(!Number.isSafeInteger(maxTurns) ||
			(maxTurns as number) < 1 ||
			(maxTurns as number) > MAX_HISTORY_TURNS)
	)
		throw new Error(
			`maxTurns must be an integer from 1 to ${MAX_HISTORY_TURNS}`,
		);
	return {
		query: query as string | undefined,
		maxTurns: maxTurns as number | undefined,
	};
}

export function createHistoryTools(
	cwd: string,
	journal: SessionJournal,
	options: HistoryToolsOptions = {},
): {
	definitions: Tool[];
	execute: (
		name: string,
		arguments_: Record<string, unknown>,
	) => Promise<AgentToolExecution | undefined>;
} {
	const sdt = (options.createSdt ?? createSdtHistory)(cwd);
	return {
		definitions: [SESSION_HISTORY_TOOL_DEFINITION, sdt.definition],
		execute: async (name, arguments_) => {
			if (name === "session_history") {
				try {
					const parsed = sessionArguments(arguments_);
					const result = await journal.search(parsed);
					return {
						content: redactSensitiveText(
							result.content || "No matching session history found.",
						),
						isError: false,
						summary: `Recalled ${result.count} prior turn${result.count === 1 ? "" : "s"}${result.truncated ? " (truncated)" : ""}`,
					};
				} catch (error) {
					return failure(error);
				}
			}
			if (name === "sdt_history") return await sdt.execute(arguments_);
			return undefined;
		},
	};
}
