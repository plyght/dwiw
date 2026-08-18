import { expect, test } from "bun:test";
import {
	type OnboardingInput,
	type OnboardingOutput,
	runOnboarding,
} from "../src/onboarding";

class ScriptedInput implements OnboardingInput {
	isTTY = true;
	readonly rawModes: boolean[] = [];
	readonly batches: string[][];

	constructor(batches: string[][]) {
		this.batches = batches;
	}

	on(_event: "data", listener: (chunk: unknown) => void) {
		const batch = this.batches.shift() ?? [];
		queueMicrotask(() => {
			for (const key of batch) listener(Buffer.from(key));
		});
	}

	off() {}

	setRawMode(enabled: boolean) {
		this.rawModes.push(enabled);
	}

	resume() {}

	pause() {}
}

function capturedOutput() {
	let text = "";
	const output: OnboardingOutput = {
		isTTY: true,
		columns: 80,
		write(chunk) {
			text += chunk;
		},
	};
	return { output, text: () => text };
}

test("onboarding renders both screens and returns the selected choices", async () => {
	const input = new ScriptedInput([
		["\u001b[B", "\r"],
		["\u001b[B", "\r"],
	]);
	const capture = capturedOutput();
	const completed: unknown[] = [];
	const result = await runOnboarding({
		input,
		output: capture.output,
		env: { LANG: "C", NO_COLOR: "1" },
		dependencies: {
			detectSavedCodexLogin: () => false,
			detectAnthropicKey: () => false,
		},
		onComplete(selection) {
			completed.push(selection);
		},
	});
	expect(result).toEqual({
		autoRun: true,
		provider: null,
		providerSetup: "later",
	});
	expect(completed).toEqual([result]);
	expect(capture.text()).toContain("How should commands land?");
	expect(capture.text()).toContain("Choose your model connection");
	expect(capture.text()).toContain("You're ready.");
	expect(input.rawModes).toEqual([true, false]);
});

test("rerunning setup starts from the current choices", async () => {
	const input = new ScriptedInput([["\r"], ["\r"]]);
	const capture = capturedOutput();
	const result = await runOnboarding({
		input,
		output: capture.output,
		env: { LANG: "en_US.UTF-8", NO_COLOR: "1" },
		initialAutoRun: true,
		initialProvider: "anthropic",
		dependencies: {
			detectSavedCodexLogin: () => true,
			detectAnthropicKey: () => true,
		},
	});
	expect(result).toEqual({
		autoRun: true,
		provider: "anthropic",
		providerSetup: "anthropic-env",
	});
	expect(input.rawModes).toEqual([true, false]);
});

test("escape cancels without completing and restores terminal mode", async () => {
	const input = new ScriptedInput([["\u001b"]]);
	const capture = capturedOutput();
	let completed = false;
	const result = await runOnboarding({
		input,
		output: capture.output,
		env: { LANG: "C", NO_COLOR: "1" },
		dependencies: {
			detectSavedCodexLogin: () => false,
			detectAnthropicKey: () => false,
		},
		onComplete() {
			completed = true;
		},
	});
	expect(result).toBeNull();
	expect(completed).toBe(false);
	expect(input.rawModes).toEqual([true, false]);
});
