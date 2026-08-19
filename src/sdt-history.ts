import { isAbsolute, relative, resolve, sep } from "node:path";
import { StringEnum, type Tool, Type } from "@earendil-works/pi-ai";

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;
const DEFAULT_MAX_OUTPUT_BYTES = 32_000;
const DEFAULT_TIMEOUT_MS = 3_000;

export const SDT_HISTORY_TOOL_DEFINITION = {
	name: "sdt_history",
	description:
		"Inspect Superdetermine history or current changes on demand without modifying the repository.",
	parameters: Type.Object(
		{
			action: StringEnum(["recent", "status", "diff", "why"]),
			path: Type.Optional(Type.String({ minLength: 1 })),
			limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_LIMIT })),
		},
		{ additionalProperties: false },
	),
} satisfies Tool;

export interface SdtHistoryExecution {
	content: string;
	isError: boolean;
	summary: string;
}

export interface SdtRunRequest {
	argv: readonly string[];
	cwd: string;
	maxOutputBytes: number;
	timeoutMs: number;
}

export interface SdtRunResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	timedOut?: boolean;
}

export type SdtRunner = (request: SdtRunRequest) => Promise<SdtRunResult>;

export interface SdtHistoryOptions {
	runner?: SdtRunner;
	maxOutputBytes?: number;
	timeoutMs?: number;
}

interface BoundedOutput {
	text: string;
	truncated: boolean;
}

function truncateUtf8(bytes: Uint8Array, maximumBytes: number): string {
	let end = Math.min(bytes.byteLength, maximumBytes);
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

function capText(value: string, maximumBytes: number): string {
	const bytes = Buffer.from(value);
	if (bytes.byteLength <= maximumBytes) return value;
	return markTruncated(bytes, maximumBytes);
}

function markTruncated(bytes: Uint8Array, maximumBytes: number): string {
	const suffix = "\n[output truncated]";
	return `${truncateUtf8(bytes, maximumBytes - Buffer.byteLength(suffix))}${suffix}`;
}

async function readBounded(
	stream: ReadableStream<Uint8Array>,
	maximumBytes: number,
): Promise<BoundedOutput> {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let retained = 0;
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (retained < maximumBytes) {
			const remaining = maximumBytes - retained;
			const chunk = value.subarray(0, remaining);
			chunks.push(chunk);
			retained += chunk.byteLength;
		}
	}
	const bytes = new Uint8Array(retained);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return {
		text: truncateUtf8(bytes, maximumBytes),
		truncated: total > maximumBytes,
	};
}

export const runSdt: SdtRunner = async ({
	argv,
	cwd,
	maxOutputBytes,
	timeoutMs,
}) => {
	const child = Bun.spawn([...argv], {
		cwd,
		env: { ...process.env, NO_COLOR: "1" },
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	let timedOut = false;
	const timeout = setTimeout(() => {
		timedOut = true;
		child.kill();
	}, timeoutMs);
	try {
		const [exitCode, stdout, stderr] = await Promise.all([
			child.exited,
			readBounded(child.stdout, maxOutputBytes),
			readBounded(child.stderr, maxOutputBytes),
		]);
		return {
			exitCode,
			stdout: stdout.truncated
				? markTruncated(Buffer.from(stdout.text), maxOutputBytes)
				: stdout.text,
			stderr: stderr.truncated
				? markTruncated(Buffer.from(stderr.text), maxOutputBytes)
				: stderr.text,
			timedOut,
		};
	} finally {
		clearTimeout(timeout);
	}
};

function failure(error: unknown): SdtHistoryExecution {
	const message = error instanceof Error ? error.message : String(error);
	return { content: `Error: ${message}`, isError: true, summary: message };
}

function validatePath(root: string, input: unknown): string | undefined {
	if (input === undefined) return undefined;
	if (typeof input !== "string" || input.length === 0)
		throw new Error("path must be a non-empty string");
	if (input.includes("\0")) throw new Error("path contains a null byte");
	if (isAbsolute(input))
		throw new Error("path must be relative to the workspace");
	const pathFromRoot = relative(root, resolve(root, input));
	if (
		pathFromRoot === "" ||
		pathFromRoot === ".." ||
		pathFromRoot.startsWith(`..${sep}`) ||
		isAbsolute(pathFromRoot)
	)
		throw new Error("path is outside the workspace");
	return pathFromRoot;
}

function parseArguments(
	root: string,
	arguments_: Record<string, unknown>,
): {
	action: "recent" | "status" | "diff" | "why";
	path?: string;
	limit: number;
} {
	if (
		!arguments_ ||
		typeof arguments_ !== "object" ||
		Array.isArray(arguments_)
	)
		throw new Error("arguments must be an object");
	const unknown = Object.keys(arguments_).find(
		(key) => !["action", "path", "limit"].includes(key),
	);
	if (unknown) throw new Error(`unknown argument: ${unknown}`);
	const { action } = arguments_;
	if (!["recent", "status", "diff", "why"].includes(String(action)))
		throw new Error("action must be recent, status, diff, or why");
	const path = validatePath(root, arguments_.path);
	const rawLimit = arguments_.limit;
	if (
		rawLimit !== undefined &&
		(!Number.isSafeInteger(rawLimit) ||
			(rawLimit as number) < 1 ||
			(rawLimit as number) > MAX_LIMIT)
	)
		throw new Error(`limit must be an integer from 1 to ${MAX_LIMIT}`);
	if (action !== "recent" && rawLimit !== undefined)
		throw new Error("limit is only valid for recent history");
	if (action !== "why" && path !== undefined)
		throw new Error("path is only valid for why");
	if (action === "why" && path === undefined)
		throw new Error("path is required for why");
	return {
		action: action as "recent" | "status" | "diff" | "why",
		path,
		limit: (rawLimit as number | undefined) ?? DEFAULT_LIMIT,
	};
}

function commandFor({
	action,
	path,
	limit,
}: ReturnType<typeof parseArguments>): string[] {
	if (action === "recent") return ["sdt", "log", "-n", String(limit)];
	if (action === "why") return ["sdt", "why", path as string];
	return ["sdt", action];
}

function actionSummary(action: string, path?: string): string {
	const target = path ? ` for ${path}` : "";
	return `Inspected sdt ${action}${target}`;
}

function limitRecentHistory(output: string, limit: number): string {
	const entries = output.split(/(?=^● )/m).filter((entry) => entry.trim());
	if (entries.length <= limit) return output;
	return entries.slice(0, limit).join("").trim();
}

function runnerError(error: unknown): SdtHistoryExecution {
	const code =
		typeof error === "object" && error !== null && "code" in error
			? String(error.code)
			: "";
	if (code === "ENOENT") return failure("sdt is not installed or unavailable");
	return failure(error);
}

export function createSdtHistory(
	cwd: string,
	options: SdtHistoryOptions = {},
): {
	definition: typeof SDT_HISTORY_TOOL_DEFINITION;
	execute: (
		arguments_: Record<string, unknown>,
	) => Promise<SdtHistoryExecution>;
} {
	if (typeof cwd !== "string" || cwd.length === 0)
		throw new Error("workspace must be a non-empty path");
	const root = resolve(cwd);
	const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 100)
		throw new Error("maxOutputBytes must be an integer of at least 100");
	if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1)
		throw new Error("timeoutMs must be a positive integer");
	const runner = options.runner ?? runSdt;
	return {
		definition: SDT_HISTORY_TOOL_DEFINITION,
		execute: async (arguments_) => {
			let parsed: ReturnType<typeof parseArguments>;
			try {
				parsed = parseArguments(root, arguments_);
			} catch (error) {
				return failure(error);
			}
			let result: SdtRunResult;
			try {
				result = await runner({
					argv: commandFor(parsed),
					cwd: root,
					maxOutputBytes,
					timeoutMs,
				});
			} catch (error) {
				return runnerError(error);
			}
			if (result.timedOut)
				return failure(`sdt ${parsed.action} timed out after ${timeoutMs}ms`);
			const stdout = capText(result.stdout.trim(), maxOutputBytes);
			const stderr = capText(result.stderr.trim(), maxOutputBytes);
			if (result.exitCode !== 0) {
				const detail =
					stderr || stdout || `sdt exited with code ${result.exitCode}`;
				const message =
					/not (?:an? )?(?:sdt|superdetermine) repo(?:sitory)?|not initialized/i.test(
						detail,
					)
						? "workspace is not an sdt repository"
						: detail;
				return failure(message);
			}
			const content =
				parsed.action === "recent"
					? limitRecentHistory(stdout, parsed.limit)
					: stdout;
			return {
				content: content || stderr || "No history information found.",
				isError: false,
				summary: actionSummary(parsed.action, parsed.path),
			};
		},
	};
}
