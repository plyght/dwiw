import { afterEach, expect, test } from "bun:test";
import {
	appendFile,
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionJournal } from "../src/session-journal";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(name: string): Promise<string> {
	const path = await mkdtemp(join(tmpdir(), name));
	temporaryDirectories.push(path);
	return path;
}

afterEach(async () => {
	await Promise.all(
		temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })),
	);
});

test("records completed turns in memory and private JSONL storage", async () => {
	const root = await temporaryDirectory("dwiw-journal-workspace-");
	const sessionsDirectory = await temporaryDirectory("dwiw-journal-sessions-");
	await chmod(sessionsDirectory, 0o755);
	const journal = await createSessionJournal(root, {
		sessionsDirectory,
		sessionId: "session-a",
		now: () => new Date("2026-08-18T10:00:00.000Z"),
	});
	const entry = await journal.record({
		userRequest: "edit this file",
		finalResponse: { kind: "chat", text: "Done." },
		toolActions: [
			{
				name: "replace_text",
				target: "src/a.ts",
				summary: "Edited src/a.ts",
				isError: false,
			},
		],
	});
	const stored = JSON.parse((await readFile(journal.path, "utf8")).trim());
	expect(stored).toEqual(entry);
	expect(journal.currentTurns).toEqual([entry]);
	expect(entry.cwd).toBe(await realpath(root));
	expect(entry.sessionId).toBe("session-a");
	expect(entry.timestamp).toBe("2026-08-18T10:00:00.000Z");
	expect((await stat(sessionsDirectory)).mode & 0o777).toBe(0o700);
	expect((await stat(journal.path)).mode & 0o777).toBe(0o600);
});

test("searches current and prior sessions only on demand for the same canonical workspace", async () => {
	const parent = await temporaryDirectory("dwiw-journal-search-");
	const root = join(parent, "workspace");
	const other = join(parent, "other");
	const sessionsDirectory = join(parent, "sessions");
	await mkdir(root);
	await mkdir(other);
	let firstTime = new Date("2026-08-18T10:00:00.000Z");
	const prior = await createSessionJournal(root, {
		sessionsDirectory,
		sessionId: "prior",
		now: () => firstTime,
	});
	await prior.record({
		userRequest: "Update the timeout",
		finalResponse: { kind: "chat", text: "Changed it to 90 seconds." },
		toolActions: [
			{
				name: "replace_text",
				target: "src/config.ts",
				summary: "Edited timeout",
				isError: false,
			},
		],
	});
	const unrelated = await createSessionJournal(other, {
		sessionsDirectory,
		sessionId: "other",
		now: () => new Date("2026-08-18T10:01:00.000Z"),
	});
	await unrelated.record({
		userRequest: "Update the timeout",
		finalResponse: { kind: "chat", text: "Secret other workspace result" },
	});
	firstTime = new Date("2026-08-18T10:02:00.000Z");
	const current = await createSessionJournal(root, {
		sessionsDirectory,
		sessionId: "current",
		now: () => firstTime,
	});
	await current.record({
		userRequest: "What did you change?",
		finalResponse: { kind: "command", text: "sdt diff" },
	});
	const result = await current.search({ query: "TIMEOUT" });
	expect(result.count).toBe(1);
	expect(result.truncated).toBe(false);
	expect(result.content).toContain("Update the timeout");
	expect(result.content).toContain("replace_text src/config.ts");
	expect(result.content).not.toContain("Secret other workspace result");
});

test("bounds turns and UTF-8 output while reporting truncation", async () => {
	const root = await temporaryDirectory("dwiw-journal-bounds-");
	const sessionsDirectory = await temporaryDirectory("dwiw-journal-files-");
	let milliseconds = 1_700_000_000_000;
	const journal = await createSessionJournal(root, {
		sessionsDirectory,
		sessionId: "bounded",
		now: () => new Date(milliseconds++),
	});
	for (let index = 0; index < 4; index += 1) {
		await journal.record({
			userRequest: `Request ${index} ${"🙂".repeat(30)}`,
			finalResponse: { kind: "chat", text: `Response ${index}` },
		});
	}
	const byTurns = await journal.search({ maxTurns: 2 });
	expect(byTurns.count).toBe(2);
	expect(byTurns.truncated).toBe(true);
	expect(byTurns.content).toContain("Request 3");
	expect(byTurns.content).toContain("Request 2");
	const byBytes = await journal.search({ maxOutputBytes: 100 });
	expect(Buffer.byteLength(byBytes.content)).toBeLessThanOrEqual(100);
	expect(byBytes.content).not.toContain("�");
	expect(byBytes.truncated).toBe(true);
});

test("ignores corrupt lines, malformed entries, and unreadable session paths", async () => {
	const parent = await temporaryDirectory("dwiw-journal-corrupt-");
	const root = join(parent, "workspace");
	const sessionsDirectory = join(parent, "sessions");
	await mkdir(root);
	const journal = await createSessionJournal(root, {
		sessionsDirectory,
		sessionId: "valid",
		now: () => new Date("2026-08-18T10:00:00.000Z"),
	});
	await journal.record({
		userRequest: "Valid request",
		finalResponse: { kind: "chat", text: "Valid response" },
	});
	await appendFile(journal.path, "not json\n{}\n");
	await mkdir(join(sessionsDirectory, "9999999999999-directory.jsonl"));
	await writeFile(join(sessionsDirectory, "9999999999998-corrupt.jsonl"), "{");
	const result = await journal.search();
	expect(result.count).toBe(1);
	expect(result.content).toContain("Valid request");
});

test("does not read history while creating or recording a journal", async () => {
	const parent = await temporaryDirectory("dwiw-journal-lazy-");
	const root = join(parent, "workspace");
	const sessionsDirectory = join(parent, "sessions");
	await mkdir(root);
	await mkdir(sessionsDirectory);
	await writeFile(join(sessionsDirectory, "bad.jsonl"), "unreadable");
	await chmod(join(sessionsDirectory, "bad.jsonl"), 0o000);
	const journal = await createSessionJournal(root, {
		sessionsDirectory,
		sessionId: "lazy",
	});
	await journal.record({
		userRequest: "Ordinary turn",
		finalResponse: { kind: "chat", text: "No history needed" },
	});
	expect(journal.currentTurns).toHaveLength(1);
});
