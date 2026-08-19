import { describe, expect, test } from "bun:test";
import { hasUnbalancedQuote, routeLine } from "../src/router";

const table = {
	resolves: (token: string) =>
		new Set(["ls", "git", "z", "claude", "echo", "cat"]).has(token),
};

describe("routeLine", () => {
	test("passes through empty lines", () => {
		expect(routeLine("", table).kind).toBe("passthrough");
	});

	test("runs resolved commands natively", () => {
		expect(routeLine("ls -la", table)).toMatchObject({
			kind: "command",
			reason: "resolved-command",
		});
		expect(routeLine("git status", table).kind).toBe("command");
	});

	test("routes capitalized prose to intent", () => {
		const capitalized = routeLine("Summarize the big files here", table);
		expect(capitalized).toMatchObject({
			kind: "intent",
			reason: "prose-score",
		});
		const lowercase = routeLine("summarize the big files here", table);
		expect(lowercase.kind).toBe(capitalized.kind);
		expect(lowercase.reason).toBe(capitalized.reason);
	});

	test("never routes on capitalization alone", () => {
		expect(routeLine("Deploy", table).reason).not.toBe(
			"capitalized-unresolved",
		);
		expect(routeLine("Kubectl get pods -n prod", table).kind).not.toBe(
			"intent",
		);
	});

	test("routes lowercase prose to intent", () => {
		expect(routeLine("show me big files", table)).toMatchObject({
			kind: "intent",
		});
	});

	test("keeps agent CLIs as commands", () => {
		expect(routeLine("claude fix this", table)).toMatchObject({
			kind: "command",
			reason: "agent-cli",
		});
		expect(routeLine("codex explain this repo to me", table)).toMatchObject({
			kind: "command",
			reason: "agent-cli",
		});
	});

	test("executes every resolved first token as a command", () => {
		expect(routeLine("echo why did that fail", table)).toMatchObject({
			kind: "command",
			reason: "resolved-command",
		});
	});

	test("routes sentence-shaped questions despite a resolved English head", () => {
		const collisions = {
			resolves: (token: string) => new Set(["what", "make", "find"]).has(token),
		};
		expect(routeLine("what does this repo do?", collisions)).toMatchObject({
			kind: "intent",
			reason: "resolved-prose",
		});
		expect(routeLine("what does this repo do", collisions)).toMatchObject({
			kind: "intent",
			reason: "resolved-prose",
		});
		expect(routeLine("make the linter work", collisions).kind).toBe("intent");
		expect(routeLine("find out why the build broke", collisions).kind).toBe(
			"intent",
		);
	});

	test("keeps strong shell evidence ahead of resolved prose collisions", () => {
		const collisions = {
			resolves: (token: string) => new Set(["what", "make", "find"]).has(token),
		};
		expect(routeLine("what ./file.c", collisions).kind).toBe("command");
		expect(routeLine("what -s file.c", collisions).kind).toBe("command");
		expect(routeLine("make build", collisions).kind).toBe("command");
		expect(routeLine("find . -name 'file?'", collisions).kind).toBe("command");
		expect(
			routeLine("grep the config", { resolves: (token) => token === "grep" })
				.kind,
		).toBe("command");
		expect(routeLine("what does this repo do | cat", collisions)).toMatchObject(
			{
				kind: "command",
				reason: "shell-syntax",
			},
		);
	});

	test("treats shell syntax as command even when unresolved", () => {
		expect(routeLine("./script.sh --fast", table).kind).toBe("command");
		expect(routeLine("NODE_ENV=prod bun run start", table).kind).toBe(
			"command",
		);
	});

	test("supports explicit overrides", () => {
		expect(routeLine("!!ls", table)).toMatchObject({
			kind: "intent",
			line: "ls",
		});
		expect(routeLine("::show me", table)).toMatchObject({
			kind: "command",
			line: "show me",
		});
	});

	test("stays under the per-keystroke budget", () => {
		const lines = [
			"git commit -m 'fix the broken test'",
			"why did the deploy fail this time",
			"kubectl get pods -n prod | grep CrashLoop",
			"find out why the build broke",
		];
		const start = performance.now();
		for (let i = 0; i < 2000; i++)
			for (const line of lines) routeLine(line, table);
		const perCall = (performance.now() - start) / (2000 * lines.length);
		expect(perCall).toBeLessThan(1);
	});
});

describe("contractions and quotes", () => {
	const real = {
		resolves: (token: string) =>
			new Set(["what", "i", "w", "echo", "git", "top", "cut", "ls"]).has(token),
	};

	test("routes a contraction question to intent, not a command", () => {
		expect(routeLine("what'd i jus run?", real).kind).toBe("intent");
		expect(routeLine("what've i got here", real).kind).toBe("intent");
		expect(routeLine("why isn't this working", real).kind).toBe("intent");
	});

	test("keeps an apostrophe word as a single token", () => {
		expect(routeLine("don't do that", real).kind).toBe("intent");
	});

	test("still runs a real invocation of an overloaded binary", () => {
		expect(routeLine("what ./file.c", real).kind).toBe("command");
		expect(routeLine("cut -d: -f1 /etc/passwd", real).kind).toBe("command");
		expect(routeLine("top", real).kind).toBe("command");
	});

	test("keeps balanced quotes as a command", () => {
		expect(routeLine("git commit -m 'fix the broken test'", real).kind).toBe(
			"command",
		);
	});

	test("passes an open quote to the shell for continuation", () => {
		expect(routeLine("echo 'unterminated", real)).toMatchObject({
			kind: "passthrough",
			reason: "open-quote",
		});
		expect(routeLine('echo "still going', real).kind).toBe("passthrough");
	});

	test("does not mistake an apostrophe for an open quote", () => {
		expect(hasUnbalancedQuote("what'd i jus run?")).toBe(false);
		expect(hasUnbalancedQuote("git commit -m 'ok'")).toBe(false);
		expect(hasUnbalancedQuote("echo 'open")).toBe(true);
		expect(hasUnbalancedQuote("echo \\' escaped")).toBe(false);
	});
});
