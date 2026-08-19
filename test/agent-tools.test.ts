import { afterEach, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentTools } from "../src/agent-tools";

const temporaryDirectories: string[] = [];

async function workspace() {
	const root = await mkdtemp(join(tmpdir(), "dwiw-agent-tools-"));
	temporaryDirectories.push(root);
	return root;
}

afterEach(async () => {
	await Promise.all(
		temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })),
	);
});

test("lists files recursively in stable order and skips dependency metadata", async () => {
	const root = await workspace();
	await mkdir(join(root, "src"));
	await mkdir(join(root, "node_modules"));
	await writeFile(join(root, "z.txt"), "z");
	await writeFile(join(root, "src", "a.txt"), "a");
	await writeFile(join(root, "node_modules", "hidden.js"), "hidden");
	const tools = await createAgentTools(root);
	const result = await tools.execute("list_files", {});
	expect(result).toEqual({
		content: "src/a.txt\nz.txt",
		isError: false,
		summary: "Listed 2 files",
	});
});

test("searches literal text with line locations and bounded results", async () => {
	const root = await workspace();
	await writeFile(join(root, "one.txt"), "alpha.*\nalpha.*\n");
	await writeFile(join(root, "two.txt"), "alpha and beta\n");
	const tools = await createAgentTools(root);
	const result = await tools.execute("search_text", {
		query: "alpha.*",
		maxResults: 1,
	});
	expect(result.content).toBe("one.txt:1:alpha.*\n[results limited to 1]");
	expect(result.summary).toBe("Found 1 match (limited to 1)");
});

test("reads selected lines and truncates large output", async () => {
	const root = await workspace();
	await writeFile(join(root, "notes.txt"), `${"x".repeat(120)}\nsecond\nthird`);
	const tools = await createAgentTools(root, { maxOutputBytes: 100 });
	const truncated = await tools.execute("read_file", { path: "notes.txt" });
	expect(Buffer.byteLength(truncated.content)).toBeLessThanOrEqual(100);
	expect(truncated.content).toEndWith("[output truncated]");
	const selected = await tools.execute("read_file", {
		path: "notes.txt",
		startLine: 2,
		endLine: 3,
	});
	expect(selected.content).toBe("second\nthird");
	const outside = await tools.execute("read_file", {
		path: "notes.txt",
		startLine: 10,
	});
	expect(outside.isError).toBe(true);
	expect(outside.content).toContain("exceeds");
});

test("truncates UTF-8 only between complete characters", async () => {
	const root = await workspace();
	await writeFile(join(root, "unicode.txt"), "🙂".repeat(100));
	const tools = await createAgentTools(root, { maxOutputBytes: 101 });
	const result = await tools.execute("read_file", { path: "unicode.txt" });
	expect(Buffer.byteLength(result.content)).toBeLessThanOrEqual(101);
	expect(result.content).not.toContain("�");
	expect(result.content).toEndWith("[output truncated]");
});

test("rejects paths outside the workspace, including symlink escapes", async () => {
	const root = await workspace();
	const outside = await workspace();
	await writeFile(join(outside, "secret.txt"), "secret");
	await symlink(join(outside, "secret.txt"), join(root, "escape.txt"));
	const tools = await createAgentTools(root);
	for (const path of [
		"../secret.txt",
		join(outside, "secret.txt"),
		"escape.txt",
	]) {
		const result = await tools.execute("read_file", { path });
		expect(result.isError).toBe(true);
		expect(result.content).toContain("workspace");
	}
});

test("atomically replaces one exact occurrence", async () => {
	const root = await workspace();
	const path = join(root, "code.ts");
	await writeFile(path, "const answer = 41;\n");
	const tools = await createAgentTools(root);
	const result = await tools.execute("replace_text", {
		path: "code.ts",
		oldText: "41",
		newText: "42",
	});
	expect(result).toEqual({
		content: "Replaced exact text in code.ts.",
		isError: false,
		summary: "Edited code.ts",
	});
	expect(await readFile(path, "utf8")).toBe("const answer = 42;\n");
	const files = await Array.fromAsync(
		new Bun.Glob("*.dwiw-*.tmp").scan({ cwd: root }),
	);
	expect(files).toEqual([]);
});

test("leaves the file unchanged when exact replacement is ambiguous or absent", async () => {
	const root = await workspace();
	const path = join(root, "code.ts");
	await writeFile(path, "same same");
	const tools = await createAgentTools(root);
	const ambiguous = await tools.execute("replace_text", {
		path: "code.ts",
		oldText: "same",
		newText: "changed",
	});
	expect(ambiguous.isError).toBe(true);
	expect(ambiguous.content).toContain("more than once");
	const absent = await tools.execute("replace_text", {
		path: "code.ts",
		oldText: "missing",
		newText: "changed",
	});
	expect(absent.isError).toBe(true);
	expect(await readFile(path, "utf8")).toBe("same same");
	await writeFile(path, "aaa");
	const overlapping = await tools.execute("replace_text", {
		path: "code.ts",
		oldText: "aa",
		newText: "changed",
	});
	expect(overlapping.isError).toBe(true);
	expect(await readFile(path, "utf8")).toBe("aaa");
});

test("validates tool arguments and rejects unknown tools", async () => {
	const root = await workspace();
	const tools = await createAgentTools(root);
	expect(
		(await tools.execute("list_files", { unexpected: true })).isError,
	).toBe(true);
	expect(
		(await tools.execute("search_text", { query: "x", maxResults: 0 })).isError,
	).toBe(true);
	expect((await tools.execute("run_shell", {})).content).toContain(
		"unknown tool",
	);
});
