import { expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import type { CatalogModel } from "../src/model-catalog";
import { runModelPicker } from "../src/model-picker";

function terminal(steps: [string, string][] = []) {
	const rawModes: boolean[] = [];
	const input = Object.assign(new PassThrough(), {
		isTTY: true,
		isRaw: false,
		setRawMode(enabled: boolean) {
			this.isRaw = enabled;
			rawModes.push(enabled);
		},
	});
	let printed = "";
	const output = {
		isTTY: true,
		columns: 80,
		rows: 12,
		write(chunk: string) {
			printed += chunk;
			const next = steps[0];
			if (next && chunk.includes(next[0])) {
				steps.shift();
				queueMicrotask(() => input.write(next[1]));
			}
		},
	};
	return { input, output, rawModes, text: () => printed };
}

const standardModel: CatalogModel = {
	id: "claude-sonnet-example",
	name: "Claude Sonnet",
	speeds: ["standard"],
};

const acceleratedModel: CatalogModel = {
	id: "gpt-example",
	name: "GPT Example",
	speeds: ["standard", "fast", "ultrafast"],
};

test("the picker starts at the saved provider, model, and speed", async () => {
	const tty = terminal([
		["Choose a provider", "\r"],
		["Choose a model", "\r"],
		["Choose a speed", "\r"],
	]);
	const current = {
		provider: "openai-codex",
		model: acceleratedModel.id,
		speed: "fast",
	} as const;
	const result = await runModelPicker(current, {
		...tty,
		listProviders: async () => ["anthropic", "openai-codex"],
		listModels: async (provider) => {
			expect(provider).toBe("openai-codex");
			return {
				models: [
					{ id: "gpt-other", name: "Other GPT", speeds: ["standard"] },
					acceleratedModel,
				],
			};
		},
	});
	expect(result).toEqual({ ...current, catalogModel: acceleratedModel });
	expect(tty.rawModes).toEqual([true, false, true, false, true, false]);
});

test("the picker can filter long catalogs and skips speed when only Standard is supported", async () => {
	const tty = terminal([["Choose a model", "sonnet\r"]]);
	const result = await runModelPicker(
		{ provider: "openai-codex", model: "gpt-example", speed: "ultrafast" },
		{
			...tty,
			listProviders: async () => ["anthropic"],
			listModels: async () => ({
				models: [
					...Array.from({ length: 20 }, (_, index) => ({
						id: `claude-other-${index}`,
						name: `Claude Other ${index}`,
						speeds: standardModel.speeds,
					})),
					standardModel,
				],
			}),
		},
	);
	expect(result).toEqual({
		provider: "anthropic",
		model: standardModel.id,
		speed: "standard",
		catalogModel: standardModel,
	});
	expect(tty.text()).toContain("of 21");
	expect(tty.text()).not.toContain("Choose a speed");
	expect(tty.rawModes).toEqual([true, false]);
});

test("the picker supports arrow movement with Enter and Esc cancels safely", async () => {
	const tty = terminal([
		["Choose a model", "\u001b[B\r"],
		["Choose a speed", "\u001b"],
	]);
	const result = await runModelPicker(
		{ provider: "openai", model: "gpt-other", speed: "standard" },
		{
			...tty,
			listProviders: async () => ["openai"],
			listModels: async () => ({
				models: [
					{ id: "gpt-other", name: "Other GPT", speeds: ["standard"] },
					acceleratedModel,
				],
			}),
		},
	);
	expect(result).toBeNull();
	expect(tty.rawModes).toEqual([true, false, true, false]);
	expect(tty.text().endsWith("\u001b[?25h")).toBe(true);
});
