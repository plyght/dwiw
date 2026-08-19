import { expect, test } from "bun:test";
import { buildContext, redactSensitiveText } from "../src/plugins";

test("redacts authentication credentials and known token formats", () => {
	const secrets = [
		"Authorization: Bearer opaque-access-token-value",
		"session eyJhbGciOiJIUzI1NiJ9.payload.signature",
		"https://deploy:super-secret@example.com/releases",
		"discovered key AKIAIOSFODNN7EXAMPLE",
		"github_pat_11AA22BB33CC44DD55EE66FF77GG88HH",
		["xoxb", "123456789012", "123456789012", "abcdefghijklmnop"].join("-"),
		"npm_abcdefghijklmnopqrstuvwxyz123456",
	];
	const redacted = redactSensitiveText(secrets.join("\n"));

	expect(redacted).not.toContain("opaque-access-token-value");
	expect(redacted).not.toContain("eyJhbGciOiJIUzI1NiJ9");
	expect(redacted).not.toContain("super-secret");
	expect(redacted).not.toContain("AKIAIOSFODNN7EXAMPLE");
	expect(redacted).not.toContain("github_pat_");
	expect(redacted).not.toContain("xoxb-");
	expect(redacted).not.toContain("npm_");
	expect(redacted).toContain("https://[redacted]@example.com/releases");
});

test("redacts sensitive assignments, structured fields, and CLI flags", () => {
	const redacted = redactSensitiveText(
		`API_TOKEN="private value"\n{"client_secret":"json-secret"}\ncurl --api-key command-secret --url https://example.com\nlogin --password='quoted secret'`,
	);

	expect(redacted).not.toContain("private value");
	expect(redacted).not.toContain("json-secret");
	expect(redacted).not.toContain("command-secret");
	expect(redacted).not.toContain("quoted secret");
	expect(redacted.match(/\[redacted\]/g)?.length).toBe(4);
});

test("preserves useful benign shell context", async () => {
	const context = await buildContext(
		{
			shell: "zsh",
			cwd: "/Users/dev/project",
			history: ["bun test", "curl --url https://example.com/status"],
			lastOutput: "42 tests passed in 180ms",
			lastExitCode: 0,
			conversation: [
				{ role: "user", text: "explain the failure" },
				{ role: "assistant", text: "the timeout is too short" },
				{ role: "user", text: "show the latest test output" },
			],
		},
		[],
	);

	expect(context).toEqual({
		shell: "zsh",
		cwd: "/Users/dev/project",
		history: ["bun test", "curl --url https://example.com/status"],
		lastOutput: "42 tests passed in 180ms",
		lastExitCode: 0,
		memory: [],
		conversation: [
			{ role: "assistant", text: "the timeout is too short" },
			{ role: "user", text: "show the latest test output" },
		],
	});
});

test("redacts recalled memory before model context", async () => {
	const context = await buildContext(
		{ cwd: "/tmp", history: [], lastOutput: "" },
		[
			{
				name: "memory-test",
				injectContext: () => ({
					facts: ["API_TOKEN=private-value", "use bun"],
				}),
			},
		],
	);

	expect(context.memory).toEqual(["API_TOKEN=[redacted]", "use bun"]);
});
