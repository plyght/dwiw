import { expect, test } from "bun:test";
import {
	createSdtHistory,
	type SdtRunner,
	type SdtRunRequest,
} from "../src/sdt-history";

function recordingRunner(result = { exitCode: 0, stdout: "ok\n", stderr: "" }) {
	const calls: SdtRunRequest[] = [];
	const runner: SdtRunner = async (request) => {
		calls.push(request);
		return result;
	};
	return { calls, runner };
}

test("does not invoke sdt until history is explicitly executed", async () => {
	const { calls, runner } = recordingRunner();
	const history = createSdtHistory("/workspace", { runner });
	expect(history.definition.name).toBe("sdt_history");
	expect(calls).toHaveLength(0);
	await Promise.resolve();
	expect(calls).toHaveLength(0);
});

test("maps strict actions to argv arrays", async () => {
	const { calls, runner } = recordingRunner();
	const history = createSdtHistory("/workspace", { runner });
	await history.execute({ action: "recent", limit: 3 });
	await history.execute({ action: "status" });
	await history.execute({ action: "diff" });
	await history.execute({ action: "why", path: "src/main.ts" });
	expect(calls.map((call) => call.argv)).toEqual([
		["sdt", "log", "-n", "3"],
		["sdt", "status"],
		["sdt", "diff"],
		["sdt", "why", "src/main.ts"],
	]);
	expect(calls.every((call) => call.cwd === "/workspace")).toBe(true);
});

test("rejects invalid arguments and workspace escapes before running", async () => {
	const { calls, runner } = recordingRunner();
	const history = createSdtHistory("/workspace", { runner });
	for (const arguments_ of [
		{ action: "recent", path: "src/main.ts" },
		{ action: "status", path: "src/main.ts" },
		{ action: "status", limit: 2 },
		{ action: "why" },
		{ action: "diff", path: "../secret" },
		{ action: "diff", path: "/etc/passwd" },
		{ action: "recent", limit: 21 },
		{ action: "wat" },
		{ action: "status", extra: true },
	]) {
		const result = await history.execute(arguments_);
		expect(result.isError).toBe(true);
	}
	expect(calls).toHaveLength(0);
});

test("returns bounded success and useful execution summaries", async () => {
	const { calls, runner } = recordingRunner({
		exitCode: 0,
		stdout: "change one\nchange two\n",
		stderr: "",
	});
	const history = createSdtHistory("/workspace", {
		runner,
		maxOutputBytes: 500,
		timeoutMs: 250,
	});
	const result = await history.execute({ action: "recent" });
	expect(result).toEqual({
		content: "change one\nchange two",
		isError: false,
		summary: "Inspected sdt recent",
	});
	expect(calls[0]).toMatchObject({
		argv: ["sdt", "log", "-n", "5"],
		maxOutputBytes: 500,
		timeoutMs: 250,
	});
	const oversized = createSdtHistory("/workspace", {
		maxOutputBytes: 100,
		runner: async () => ({
			exitCode: 0,
			stdout: "🙂".repeat(100),
			stderr: "",
		}),
	});
	const bounded = await oversized.execute({ action: "status" });
	expect(Buffer.byteLength(bounded.content)).toBeLessThanOrEqual(100);
	expect(bounded.content).toEndWith("[output truncated]");
	expect(bounded.content).not.toContain("�");
});

test("enforces the recent entry limit even when sdt returns extra entries", async () => {
	const history = createSdtHistory("/workspace", {
		runner: async () => ({
			exitCode: 0,
			stdout:
				"● first  change one\n  author\n\n● second  change two\n  author\n",
			stderr: "",
		}),
	});
	const result = await history.execute({ action: "recent", limit: 1 });
	expect(result.content).toBe("● first  change one\n  author");
});

test("handles missing sdt, non-repositories, timeouts, and command errors", async () => {
	const missing = createSdtHistory("/workspace", {
		runner: async () => {
			throw Object.assign(new Error("spawn sdt ENOENT"), { code: "ENOENT" });
		},
	});
	expect((await missing.execute({ action: "status" })).content).toContain(
		"not installed",
	);
	const nonRepo = createSdtHistory("/workspace", {
		runner: async () => ({
			exitCode: 1,
			stdout: "",
			stderr: "not an sdt repository",
		}),
	});
	expect((await nonRepo.execute({ action: "status" })).content).toContain(
		"not an sdt repository",
	);
	const timeout = createSdtHistory("/workspace", {
		timeoutMs: 10,
		runner: async () => ({
			exitCode: 143,
			stdout: "",
			stderr: "",
			timedOut: true,
		}),
	});
	expect((await timeout.execute({ action: "diff" })).content).toContain(
		"timed out after 10ms",
	);
	const failed = createSdtHistory("/workspace", {
		runner: async () => ({ exitCode: 2, stdout: "", stderr: "bad ref" }),
	});
	expect(await failed.execute({ action: "status" })).toEqual({
		content: "Error: bad ref",
		isError: true,
		summary: "bad ref",
	});
});
