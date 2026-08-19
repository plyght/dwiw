import {
	chmod,
	lstat,
	open,
	readdir,
	readFile,
	realpath,
	rename,
	stat,
	unlink,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { type Tool, Type } from "@earendil-works/pi-ai";

const DEFAULT_MAX_OUTPUT_BYTES = 32_000;
const DEFAULT_MAX_RESULTS = 200;
const MAX_RESULTS = 1_000;
const DEFAULT_MAX_FILE_BYTES = 1_000_000;
const IGNORED_DIRECTORIES = new Set([".git", "node_modules"]);

export const AGENT_TOOL_DEFINITIONS = [
	{
		name: "list_files",
		description: "List files recursively within the current workspace.",
		parameters: Type.Object(
			{
				path: Type.Optional(Type.String({ minLength: 1 })),
				maxResults: Type.Optional(
					Type.Integer({ minimum: 1, maximum: MAX_RESULTS }),
				),
			},
			{ additionalProperties: false },
		),
	},
	{
		name: "search_text",
		description: "Search workspace text files for a literal string.",
		parameters: Type.Object(
			{
				query: Type.String({ minLength: 1 }),
				path: Type.Optional(Type.String({ minLength: 1 })),
				maxResults: Type.Optional(
					Type.Integer({ minimum: 1, maximum: MAX_RESULTS }),
				),
			},
			{ additionalProperties: false },
		),
	},
	{
		name: "read_file",
		description: "Read a UTF-8 text file from the current workspace.",
		parameters: Type.Object(
			{
				path: Type.String({ minLength: 1 }),
				startLine: Type.Optional(Type.Integer({ minimum: 1 })),
				endLine: Type.Optional(Type.Integer({ minimum: 1 })),
			},
			{ additionalProperties: false },
		),
	},
	{
		name: "replace_text",
		description:
			"Atomically replace one exact, unique text occurrence in a workspace file.",
		parameters: Type.Object(
			{
				path: Type.String({ minLength: 1 }),
				oldText: Type.String({ minLength: 1 }),
				newText: Type.String(),
			},
			{ additionalProperties: false },
		),
	},
] satisfies Tool[];

export type AgentToolName = (typeof AGENT_TOOL_DEFINITIONS)[number]["name"];

export interface AgentToolExecution {
	content: string;
	isError: boolean;
	summary: string;
}

export interface AgentToolLimits {
	maxOutputBytes?: number;
	maxFileBytes?: number;
}

interface Workspace {
	root: string;
	maxOutputBytes: number;
	maxFileBytes: number;
}

function success(content: string, summary: string): AgentToolExecution {
	return { content, isError: false, summary };
}

function failure(error: unknown): AgentToolExecution {
	const message = error instanceof Error ? error.message : String(error);
	return { content: `Error: ${message}`, isError: true, summary: message };
}

function requireObject(value: Record<string, unknown>): void {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("arguments must be an object");
}

function rejectUnknown(
	value: Record<string, unknown>,
	allowed: readonly string[],
): void {
	const unknown = Object.keys(value).find((key) => !allowed.includes(key));
	if (unknown) throw new Error(`unknown argument: ${unknown}`);
}

function requiredString(
	value: Record<string, unknown>,
	key: string,
	allowEmpty = false,
): string {
	const result = value[key];
	if (typeof result !== "string" || (!allowEmpty && result.length === 0))
		throw new Error(
			`${key} must be ${allowEmpty ? "a string" : "a non-empty string"}`,
		);
	return result;
}

function optionalString(value: Record<string, unknown>, key: string): string {
	const result = value[key];
	if (result === undefined) return ".";
	if (typeof result !== "string" || result.length === 0)
		throw new Error(`${key} must be a non-empty string`);
	return result;
}

function optionalInteger(
	value: Record<string, unknown>,
	key: string,
	defaultValue?: number,
): number | undefined {
	const result = value[key];
	if (result === undefined) return defaultValue;
	if (!Number.isSafeInteger(result) || (result as number) < 1)
		throw new Error(`${key} must be a positive integer`);
	return result as number;
}

function resultLimit(value: Record<string, unknown>): number {
	const limit = optionalInteger(value, "maxResults", DEFAULT_MAX_RESULTS);
	if (limit === undefined || limit > MAX_RESULTS)
		throw new Error(`maxResults must be at most ${MAX_RESULTS}`);
	return limit;
}

function isWithin(root: string, candidate: string): boolean {
	const pathFromRoot = relative(root, candidate);
	return (
		pathFromRoot === "" ||
		(!pathFromRoot.startsWith("..") && !isAbsolute(pathFromRoot))
	);
}

async function resolveExisting(
	workspace: Workspace,
	input: string,
): Promise<string> {
	if (input.includes("\0")) throw new Error("path contains a null byte");
	if (isAbsolute(input))
		throw new Error("path must be relative to the workspace");
	const lexicalPath = resolve(workspace.root, input);
	if (!isWithin(workspace.root, lexicalPath))
		throw new Error("path is outside the workspace");
	let canonicalPath: string;
	try {
		canonicalPath = await realpath(lexicalPath);
	} catch {
		throw new Error(`path does not exist: ${input}`);
	}
	if (!isWithin(workspace.root, canonicalPath))
		throw new Error("path resolves outside the workspace");
	return canonicalPath;
}

function workspacePath(workspace: Workspace, path: string): string {
	const result = relative(workspace.root, path);
	return result === "" ? "." : result;
}

function truncateUtf8(value: string, maximumBytes: number): string {
	const encoded = Buffer.from(value);
	if (encoded.byteLength <= maximumBytes) return value;
	const suffix = "\n[output truncated]";
	const available = Math.max(0, maximumBytes - Buffer.byteLength(suffix));
	let end = available;
	let prefix = "";
	while (end > 0) {
		try {
			prefix = new TextDecoder("utf-8", { fatal: true }).decode(
				encoded.subarray(0, end),
			);
			break;
		} catch {
			end -= 1;
		}
	}
	return `${prefix}${suffix}`;
}

async function readTextFile(
	workspace: Workspace,
	path: string,
): Promise<string> {
	const metadata = await stat(path);
	if (!metadata.isFile()) throw new Error("path is not a file");
	if (metadata.size > workspace.maxFileBytes)
		throw new Error(
			`file exceeds the ${workspace.maxFileBytes}-byte reading limit`,
		);
	const bytes = await readFile(path);
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		throw new Error("file is not valid UTF-8 text");
	}
}

async function collectFiles(
	workspace: Workspace,
	startPath: string,
	maximum: number,
): Promise<{ files: string[]; limited: boolean }> {
	const start = await resolveExisting(workspace, startPath);
	const startMetadata = await stat(start);
	if (startMetadata.isFile())
		return { files: [workspacePath(workspace, start)], limited: false };
	if (!startMetadata.isDirectory())
		throw new Error("path is not a file or directory");
	const files: string[] = [];
	const directories = [start];
	let limited = false;
	while (directories.length > 0) {
		const directory = directories.pop();
		if (!directory) break;
		const entries = await readdir(directory, { withFileTypes: true });
		entries.sort((left, right) => left.name.localeCompare(right.name));
		for (const entry of entries) {
			if (entry.isDirectory() && IGNORED_DIRECTORIES.has(entry.name)) continue;
			const fullPath = resolve(directory, entry.name);
			if (entry.isDirectory()) directories.push(fullPath);
			else if (entry.isFile()) files.push(workspacePath(workspace, fullPath));
			else if (entry.isSymbolicLink()) {
				try {
					const destination = await realpath(fullPath);
					if (isWithin(workspace.root, destination)) {
						const destinationMetadata = await stat(destination);
						if (destinationMetadata.isFile())
							files.push(workspacePath(workspace, fullPath));
					}
				} catch {}
			}
			if (files.length >= maximum) {
				limited = true;
				break;
			}
		}
		if (limited) break;
	}
	files.sort();
	return { files, limited };
}

async function listFiles(
	workspace: Workspace,
	arguments_: Record<string, unknown>,
): Promise<AgentToolExecution> {
	rejectUnknown(arguments_, ["path", "maxResults"]);
	const startPath = optionalString(arguments_, "path");
	const maximum = resultLimit(arguments_);
	const { files, limited } = await collectFiles(workspace, startPath, maximum);
	const content = files.length === 0 ? "No files found." : files.join("\n");
	return success(
		truncateUtf8(
			limited ? `${content}\n[results limited to ${maximum}]` : content,
			workspace.maxOutputBytes,
		),
		`Listed ${files.length} file${files.length === 1 ? "" : "s"}${limited ? ` (limited to ${maximum})` : ""}`,
	);
}

async function searchText(
	workspace: Workspace,
	arguments_: Record<string, unknown>,
): Promise<AgentToolExecution> {
	rejectUnknown(arguments_, ["query", "path", "maxResults"]);
	const query = requiredString(arguments_, "query");
	const startPath = optionalString(arguments_, "path");
	const maximum = resultLimit(arguments_);
	const { files } = await collectFiles(workspace, startPath, MAX_RESULTS);
	const matches: string[] = [];
	let limited = false;
	for (const file of files) {
		let text: string;
		try {
			text = await readTextFile(
				workspace,
				await resolveExisting(workspace, file),
			);
		} catch {
			continue;
		}
		const lines = text.split(/\r?\n/);
		for (let index = 0; index < lines.length; index += 1) {
			const line = lines[index];
			if (line?.includes(query)) matches.push(`${file}:${index + 1}:${line}`);
			if (matches.length >= maximum) {
				limited = true;
				break;
			}
		}
		if (limited) break;
	}
	const content =
		matches.length === 0 ? "No matches found." : matches.join("\n");
	return success(
		truncateUtf8(
			limited ? `${content}\n[results limited to ${maximum}]` : content,
			workspace.maxOutputBytes,
		),
		`Found ${matches.length} match${matches.length === 1 ? "" : "es"}${limited ? ` (limited to ${maximum})` : ""}`,
	);
}

async function readFileTool(
	workspace: Workspace,
	arguments_: Record<string, unknown>,
): Promise<AgentToolExecution> {
	rejectUnknown(arguments_, ["path", "startLine", "endLine"]);
	const inputPath = requiredString(arguments_, "path");
	const startLine = optionalInteger(arguments_, "startLine", 1) ?? 1;
	const endLine = optionalInteger(arguments_, "endLine");
	if (endLine !== undefined && endLine < startLine)
		throw new Error("endLine must be greater than or equal to startLine");
	const path = await resolveExisting(workspace, inputPath);
	const text = await readTextFile(workspace, path);
	const lines = text.split(/\r?\n/);
	if (startLine > lines.length)
		throw new Error(`startLine exceeds the file's ${lines.length} lines`);
	const selected = lines.slice(startLine - 1, endLine).join("\n");
	const displayedEnd = Math.min(endLine ?? lines.length, lines.length);
	return success(
		truncateUtf8(selected, workspace.maxOutputBytes),
		`Read ${workspacePath(workspace, path)} lines ${startLine}-${displayedEnd}`,
	);
}

async function replaceText(
	workspace: Workspace,
	arguments_: Record<string, unknown>,
): Promise<AgentToolExecution> {
	rejectUnknown(arguments_, ["path", "oldText", "newText"]);
	const inputPath = requiredString(arguments_, "path");
	const oldText = requiredString(arguments_, "oldText");
	const newText = requiredString(arguments_, "newText", true);
	const lexicalPath = resolve(workspace.root, inputPath);
	const path = await resolveExisting(workspace, inputPath);
	const linkMetadata = await lstat(lexicalPath);
	if (linkMetadata.isSymbolicLink())
		throw new Error("refusing to edit a symbolic link");
	const metadata = await stat(path);
	const text = await readTextFile(workspace, path);
	const firstIndex = text.indexOf(oldText);
	if (firstIndex === -1) throw new Error("oldText was not found");
	if (text.indexOf(oldText, firstIndex + 1) !== -1)
		throw new Error(
			"oldText occurs more than once; provide more surrounding text",
		);
	const updated = `${text.slice(0, firstIndex)}${newText}${text.slice(firstIndex + oldText.length)}`;
	if (Buffer.byteLength(updated) > workspace.maxFileBytes)
		throw new Error(
			`updated file exceeds the ${workspace.maxFileBytes}-byte editing limit`,
		);
	const temporaryPath = resolve(
		dirname(path),
		`.${basename(path)}.dwiw-${crypto.randomUUID()}.tmp`,
	);
	let handle: Awaited<ReturnType<typeof open>> | undefined;
	try {
		handle = await open(temporaryPath, "wx", metadata.mode);
		await handle.writeFile(updated, "utf8");
		await handle.sync();
		await handle.close();
		handle = undefined;
		await chmod(temporaryPath, metadata.mode);
		await rename(temporaryPath, path);
	} catch (error) {
		await handle?.close().catch(() => undefined);
		await unlink(temporaryPath).catch(() => undefined);
		throw error;
	}
	return success(
		`Replaced exact text in ${workspacePath(workspace, path)}.`,
		`Edited ${workspacePath(workspace, path)}`,
	);
}

export async function createAgentTools(
	cwd: string,
	limits: AgentToolLimits = {},
): Promise<{
	definitions: typeof AGENT_TOOL_DEFINITIONS;
	execute: (
		name: string,
		arguments_: Record<string, unknown>,
	) => Promise<AgentToolExecution>;
}> {
	const root = await realpath(cwd);
	const rootMetadata = await stat(root);
	if (!rootMetadata.isDirectory())
		throw new Error("workspace must be a directory");
	const maxOutputBytes = limits.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
	const maxFileBytes = limits.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
	if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 100)
		throw new Error("maxOutputBytes must be an integer of at least 100");
	if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1)
		throw new Error("maxFileBytes must be a positive integer");
	const workspace: Workspace = { root, maxOutputBytes, maxFileBytes };
	return {
		definitions: AGENT_TOOL_DEFINITIONS,
		execute: async (name, arguments_) => {
			try {
				requireObject(arguments_);
				switch (name) {
					case "list_files":
						return await listFiles(workspace, arguments_);
					case "search_text":
						return await searchText(workspace, arguments_);
					case "read_file":
						return await readFileTool(workspace, arguments_);
					case "replace_text":
						return await replaceText(workspace, arguments_);
					default:
						throw new Error(`unknown tool: ${name}`);
				}
			} catch (error) {
				return failure(error);
			}
		},
	};
}
