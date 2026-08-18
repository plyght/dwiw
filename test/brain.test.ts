import { expect, test } from "bun:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { BrainOptions } from "../src/brain";
import { createBrain, parseBrainResponse } from "../src/brain";
import type { BrainEvent, BrainRequest } from "../src/protocol";

const request: BrainRequest = {
	type: "prompt",
	message: "show me big files",
	context: { cwd: "/tmp", history: [], lastOutput: "" },
};

async function collect(brain: ReturnType<typeof createBrain>) {
	const events: BrainEvent[] = [];
	await brain.ask(request, (event) => events.push(event));
	return events;
}

const model = {} as Model<Api>;

function completionReturning(text: string) {
	return (async () => ({
		content: [{ type: "text", text }],
	})) as unknown as NonNullable<BrainOptions["complete"]>;
}

function expectFailure(events: BrainEvent[], message: string) {
	const error = events.find((event) => event.type === "error");
	expect(error?.type === "error" && error.message).toContain(message);
	expect(events.some((event) => event.type === "proposal")).toBe(false);
	expect(events.at(-1)?.type).toBe("done");
}

test("parses a command with its rationale", () => {
	expect(
		parseBrainResponse("COMMAND: bun run check\nWHY: re-run the failing gate"),
	).toEqual({
		kind: "command",
		command: "bun run check",
		why: "re-run the failing gate",
	});
});

test("keeps the command when no rationale is given", () => {
	expect(parseBrainResponse("COMMAND: git status")).toEqual({
		kind: "command",
		command: "git status",
		why: undefined,
	});
});

test("never leaks the rationale line into the command", () => {
	const parsed = parseBrainResponse(
		"COMMAND: ls -la\nWHY: list everything here",
	);
	expect(parsed?.kind === "command" && parsed.command).toBe("ls -la");
});

test("normalizes a noisy rationale", () => {
	const parsed = parseBrainResponse('COMMAND: ls\nWHY: "Lists The Files."');
	expect(parsed?.kind === "command" && parsed.why).toBe("lists the files");
});

test("caps a runaway rationale", () => {
	const long = Array.from({ length: 30 }, () => "word").join(" ");
	const parsed = parseBrainResponse(`COMMAND: ls\nWHY: ${long}`);
	const why = parsed?.kind === "command" ? (parsed.why ?? "") : "";
	expect(why.split(/\s+/).length).toBeLessThanOrEqual(10);
});

test("still parses chat replies", () => {
	expect(parseBrainResponse("CHAT: you are on master")).toEqual({
		kind: "chat",
		text: "you are on master",
	});
});

test("says so plainly when the configured model is unknown", async () => {
	const events = await collect(
		createBrain({ provider: "openai-codex", model: "gpt-9.9-imaginary" }),
	);
	expectFailure(events, "not a known model");
	expectFailure(events, "gpt-9.9-imaginary");
});

test("fails visibly when nothing is configured", async () => {
	const events = await collect(createBrain({}));
	expectFailure(events, "no model configured");
});

test("fails visibly when authentication throws", async () => {
	const events = await collect(
		createBrain({
			provider: "openai-codex",
			model,
			getToken: async () => {
				throw new Error("refresh rejected");
			},
		}),
	);
	expectFailure(events, "auth error");
	expectFailure(events, "refresh rejected");
});

test("fails visibly when the user is not signed in", async () => {
	const events = await collect(
		createBrain({
			provider: "openai-codex",
			model,
			getToken: async () => null,
		}),
	);
	expectFailure(events, "not signed in");
});

test("rejects malformed and empty model responses", async () => {
	for (const response of ["ls -la", "", "COMMAND:", "CHAT:"]) {
		const events = await collect(
			createBrain({ model, complete: completionReturning(response) }),
		);
		expectFailure(events, "model returned an invalid response");
	}
});

test("fails visibly when the provider throws", async () => {
	const events = await collect(
		createBrain({
			model,
			complete: (async () => {
				throw new Error("provider unavailable");
			}) as NonNullable<BrainOptions["complete"]>,
		}),
	);
	expectFailure(events, "provider unavailable");
});

test("emits a proposal only for a valid command response", async () => {
	const events = await collect(
		createBrain({
			model,
			complete: completionReturning("COMMAND: ls -la\nWHY: list files"),
		}),
	);
	expect(events).toEqual([
		{
			type: "proposal",
			command: "ls -la",
			explanation: "list files",
		},
		{ type: "done" },
	]);
});

test("always terminates with done", async () => {
	for (const options of [
		{},
		{ provider: "", model: "" },
		{ provider: "openai-codex", model: "gpt-9.9-imaginary" },
	])
		expect((await collect(createBrain(options))).at(-1)?.type).toBe("done");
});
