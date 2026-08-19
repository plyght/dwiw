import { constants } from "node:fs";
import {
	chmod,
	mkdir,
	open,
	readdir,
	readFile,
	realpath,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const DEFAULT_MAX_TURNS = 8;
const MAX_TURNS = 100;
const DEFAULT_MAX_OUTPUT_BYTES = 16_000;
const MAX_OUTPUT_BYTES = 128_000;
const MAX_REQUEST_BYTES = 16_000;
const MAX_RESPONSE_BYTES = 16_000;
const MAX_TOOL_NAME_BYTES = 128;
const MAX_TOOL_TARGET_BYTES = 512;
const MAX_TOOL_SUMMARY_BYTES = 1_024;

export type SessionResponseKind = "chat" | "command";

export interface SessionToolAction {
	name: string;
	target?: string;
	summary: string;
	isError: boolean;
}

export interface SessionTurn {
	version: 1;
	id: string;
	sessionId: string;
	timestamp: string;
	cwd: string;
	userRequest: string;
	finalResponse: {
		kind: SessionResponseKind;
		text: string;
	};
	toolActions: SessionToolAction[];
}

export interface CompletedSessionTurn {
	userRequest: string;
	finalResponse: {
		kind: SessionResponseKind;
		text: string;
	};
	toolActions?: SessionToolAction[];
}

export interface SessionJournalOptions {
	sessionsDirectory?: string;
	sessionId?: string;
	now?: () => Date;
}

export interface SessionHistorySearchOptions {
	query?: string;
	maxTurns?: number;
	maxOutputBytes?: number;
}

export interface SessionHistorySearchResult {
	content: string;
	count: number;
	truncated: boolean;
}

export interface SessionJournal {
	readonly cwd: string;
	readonly sessionId: string;
	readonly path: string;
	readonly currentTurns: readonly SessionTurn[];
	record(turn: CompletedSessionTurn): Promise<SessionTurn>;
	search(
		options?: SessionHistorySearchOptions,
	): Promise<SessionHistorySearchResult>;
}

function positiveInteger(
	value: number | undefined,
	fallback: number,
	maximum: number,
	name: string,
): number {
	if (value === undefined) return fallback;
	if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
		throw new Error(`${name} must be an integer between 1 and ${maximum}`);
	return value;
}

function validText(value: unknown, name: string): string {
	if (typeof value !== "string" || value.length === 0)
		throw new Error(`${name} must be a non-empty string`);
	return value;
}

function validateTurn(turn: CompletedSessionTurn): void {
	validText(turn.userRequest, "userRequest");
	if (!turn.finalResponse || typeof turn.finalResponse !== "object")
		throw new Error("finalResponse must be an object");
	if (
		turn.finalResponse.kind !== "chat" &&
		turn.finalResponse.kind !== "command"
	)
		throw new Error("finalResponse.kind must be chat or command");
	validText(turn.finalResponse.text, "finalResponse.text");
	for (const action of turn.toolActions ?? []) {
		validText(action.name, "tool action name");
		validText(action.summary, "tool action summary");
		if (action.target !== undefined && typeof action.target !== "string")
			throw new Error("tool action target must be a string");
		if (typeof action.isError !== "boolean")
			throw new Error("tool action isError must be a boolean");
	}
}

function isSessionTurn(value: unknown): value is SessionTurn {
	if (!value || typeof value !== "object") return false;
	const turn = value as Partial<SessionTurn>;
	return (
		turn.version === 1 &&
		typeof turn.id === "string" &&
		typeof turn.sessionId === "string" &&
		typeof turn.timestamp === "string" &&
		typeof turn.cwd === "string" &&
		typeof turn.userRequest === "string" &&
		!!turn.finalResponse &&
		(turn.finalResponse.kind === "chat" ||
			turn.finalResponse.kind === "command") &&
		typeof turn.finalResponse.text === "string" &&
		Array.isArray(turn.toolActions) &&
		turn.toolActions.every(
			(action) =>
				!!action &&
				typeof action === "object" &&
				typeof action.name === "string" &&
				(action.target === undefined || typeof action.target === "string") &&
				typeof action.summary === "string" &&
				typeof action.isError === "boolean",
		)
	);
}

function matches(turn: SessionTurn, query: string | undefined): boolean {
	if (!query) return true;
	const needle = query.toLocaleLowerCase();
	const searchable = [
		turn.userRequest,
		turn.finalResponse.text,
		...turn.toolActions.flatMap((action) => [
			action.name,
			action.target ?? "",
			action.summary,
		]),
	].join("\n");
	return searchable.toLocaleLowerCase().includes(needle);
}

function formatTurn(turn: SessionTurn): string {
	const tools = turn.toolActions.map((action) => {
		const target = action.target ? ` ${action.target}` : "";
		const error = action.isError ? " [error]" : "";
		return `- ${action.name}${target}: ${action.summary}${error}`;
	});
	return [
		`Turn ${turn.id} (${turn.timestamp})`,
		`User: ${turn.userRequest}`,
		...(tools.length > 0 ? ["Tools:", ...tools] : []),
		`${turn.finalResponse.kind === "command" ? "Command" : "Answer"}: ${turn.finalResponse.text}`,
	].join("\n");
}

function utf8Prefix(value: string, maximumBytes: number): string {
	const bytes = Buffer.from(value);
	if (bytes.byteLength <= maximumBytes) return value;
	let end = maximumBytes;
	while (end > 0) {
		try {
			return new TextDecoder("utf-8", { fatal: true }).decode(
				bytes.subarray(0, end),
			);
		} catch {
			end -= 1;
		}
	}
	return "";
}

function renderTurns(
	turns: SessionTurn[],
	maximumBytes: number,
	moreAvailable: boolean,
): SessionHistorySearchResult {
	const blocks: string[] = [];
	let usedBytes = 0;
	let truncated = moreAvailable;
	for (const turn of turns) {
		const block = formatTurn(turn);
		const separator = blocks.length === 0 ? "" : "\n\n";
		const needed = Buffer.byteLength(separator) + Buffer.byteLength(block);
		if (usedBytes + needed <= maximumBytes) {
			blocks.push(block);
			usedBytes += needed;
			continue;
		}
		truncated = true;
		const remaining = maximumBytes - usedBytes - Buffer.byteLength(separator);
		if (remaining > 0) blocks.push(utf8Prefix(block, remaining));
		break;
	}
	return { content: blocks.join("\n\n"), count: turns.length, truncated };
}

function parseNewestFirst(text: string): SessionTurn[] {
	const turns: SessionTurn[] = [];
	const lines = text.split("\n");
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		const line = lines[index];
		if (!line) continue;
		try {
			const value: unknown = JSON.parse(line);
			if (isSessionTurn(value)) turns.push(value);
		} catch {}
	}
	return turns;
}

export async function createSessionJournal(
	cwd: string,
	options: SessionJournalOptions = {},
): Promise<SessionJournal> {
	const canonicalCwd = await realpath(cwd);
	const sessionsDirectory =
		options.sessionsDirectory ??
		join(Bun.env.HOME ?? homedir(), ".dwiw", "sessions");
	const sessionId = options.sessionId ?? crypto.randomUUID();
	if (!/^[A-Za-z0-9._-]+$/.test(sessionId))
		throw new Error("sessionId contains unsupported characters");
	const now = options.now ?? (() => new Date());
	await mkdir(sessionsDirectory, { recursive: true, mode: 0o700 });
	await chmod(sessionsDirectory, 0o700);
	const createdAt = now();
	const path = join(
		sessionsDirectory,
		`${createdAt.getTime()}-${sessionId}.jsonl`,
	);
	const currentTurns: SessionTurn[] = [];
	let pendingWrite = Promise.resolve();

	async function record(turn: CompletedSessionTurn): Promise<SessionTurn> {
		validateTurn(turn);
		const entry: SessionTurn = {
			version: 1,
			id: crypto.randomUUID(),
			sessionId,
			timestamp: now().toISOString(),
			cwd: canonicalCwd,
			userRequest: utf8Prefix(turn.userRequest, MAX_REQUEST_BYTES),
			finalResponse: {
				kind: turn.finalResponse.kind,
				text: utf8Prefix(turn.finalResponse.text, MAX_RESPONSE_BYTES),
			},
			toolActions: (turn.toolActions ?? []).map((action) => ({
				name: utf8Prefix(action.name, MAX_TOOL_NAME_BYTES),
				target:
					action.target === undefined
						? undefined
						: utf8Prefix(action.target, MAX_TOOL_TARGET_BYTES),
				summary: utf8Prefix(action.summary, MAX_TOOL_SUMMARY_BYTES),
				isError: action.isError,
			})),
		};
		const write = pendingWrite.then(async () => {
			const file = await open(
				path,
				constants.O_APPEND |
					constants.O_CREAT |
					constants.O_WRONLY |
					constants.O_NOFOLLOW,
				0o600,
			);
			try {
				await file.appendFile(`${JSON.stringify(entry)}\n`, "utf8");
				await file.chmod(0o600);
			} finally {
				await file.close();
			}
		});
		pendingWrite = write.catch(() => {});
		await write;
		currentTurns.push(entry);
		return entry;
	}

	async function search(
		searchOptions: SessionHistorySearchOptions = {},
	): Promise<SessionHistorySearchResult> {
		const maximumTurns = positiveInteger(
			searchOptions.maxTurns,
			DEFAULT_MAX_TURNS,
			MAX_TURNS,
			"maxTurns",
		);
		const maximumBytes = positiveInteger(
			searchOptions.maxOutputBytes,
			DEFAULT_MAX_OUTPUT_BYTES,
			MAX_OUTPUT_BYTES,
			"maxOutputBytes",
		);
		const query = searchOptions.query;
		if (query !== undefined && typeof query !== "string")
			throw new Error("query must be a string");
		await pendingWrite;
		let names: string[] = [];
		try {
			names = (await readdir(sessionsDirectory))
				.filter((name) => name.endsWith(".jsonl") && name !== basename(path))
				.sort((left, right) => right.localeCompare(left));
		} catch {}
		const matchingCurrent = currentTurns
			.toReversed()
			.filter((turn) => matches(turn, query));
		const found = matchingCurrent.slice(0, maximumTurns);
		let moreAvailable = matchingCurrent.length > maximumTurns;
		for (const name of names) {
			if (moreAvailable) break;
			let text: string;
			try {
				text = await readFile(join(sessionsDirectory, name), "utf8");
			} catch {
				continue;
			}
			for (const turn of parseNewestFirst(text)) {
				if (turn.cwd !== canonicalCwd || !matches(turn, query)) continue;
				if (found.length === maximumTurns) {
					moreAvailable = true;
					break;
				}
				found.push(turn);
			}
			if (moreAvailable) break;
		}
		return renderTurns(found, maximumBytes, moreAvailable);
	}

	return {
		cwd: canonicalCwd,
		sessionId,
		path,
		currentTurns,
		record,
		search,
	};
}
