import { emitKeypressEvents, type Key } from "node:readline";
import type { Readable } from "node:stream";
import {
	type CatalogModel,
	listModelProviders,
	listProviderModels,
	type ModelProvider,
	type ModelSpeed,
} from "./model-catalog";
import type { OnboardingOutput } from "./onboarding";
import { createUi, detectCapabilities, stripAnsi, type Ui } from "./ui";

export type ModelSelection = {
	provider: ModelProvider;
	model: string;
	speed: ModelSpeed;
	catalogModel: CatalogModel;
};

type PickerInput = Readable & {
	isTTY?: boolean;
	isRaw?: boolean;
	setRawMode?: (enabled: boolean) => unknown;
};

type PickerOutput = OnboardingOutput & { rows?: number };

type PickerOptions = {
	input?: PickerInput;
	output?: PickerOutput;
	listProviders?: typeof listModelProviders;
	listModels?: typeof listProviderModels;
};

type Menu<T extends string> = {
	title: string;
	choices: { label: string; value: T }[];
	current?: string;
	search?: boolean;
	warning?: string;
};

const providerNames: Record<ModelProvider, string> = {
	"openai-codex": "OpenAI Codex (ChatGPT sign-in)",
	openai: "OpenAI API",
	anthropic: "Anthropic API",
};

const speedNames: Record<ModelSpeed, string> = {
	standard: "Standard",
	fast: "Fast",
	ultrafast: "Ultrafast",
};

function plainLine(value: string): string {
	return stripAnsi(value)
		.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
		.trim();
}

function choose<T extends string>(
	menu: Menu<T>,
	input: PickerInput,
	output: PickerOutput,
	ui: Ui,
): Promise<T | null> {
	return new Promise((resolve) => {
		let matches = menu.choices;
		let selected = Math.max(
			0,
			matches.findIndex((choice) => choice.value === menu.current),
		);
		let query = "";
		let renderedLines = 0;
		const raw = input.isRaw === true;
		const flowing = input.readableFlowing === true;
		const erase = () => {
			if (renderedLines > 0) output.write(`\u001b[${renderedLines}A\r\u001b[J`);
		};
		const redraw = () => {
			const count = Math.max(
				1,
				Math.min(
					10,
					(output.rows || 24) -
						(menu.search ? 5 : 3) -
						Number(Boolean(menu.warning)),
				),
			);
			const start = Math.min(
				Math.max(0, selected - Math.floor(count / 2)),
				Math.max(0, matches.length - count),
			);
			const lines = [ui.bold(menu.title)];
			if (menu.warning) lines.push(ui.warning(plainLine(menu.warning)));
			if (menu.search)
				lines.push(`Search: ${query || ui.muted("type to filter")}`);
			for (const [index, choice] of matches
				.slice(start, start + count)
				.entries()) {
				lines.push(
					ui.formatPicker([choice.label], index + start === selected ? 0 : -1),
				);
			}
			if (matches.length === 0) lines.push(ui.muted("No matching models."));
			if (matches.length > count) {
				lines.push(
					ui.muted(
						`${start + 1}-${Math.min(start + count, matches.length)} of ${matches.length}`,
					),
				);
			}
			lines.push(ui.muted("Arrow keys move, Enter selects, Esc cancels"));
			erase();
			renderedLines = lines.length;
			const width = Math.max(1, (output.columns || 80) - 1);
			output.write(
				`${lines.map((line) => ui.truncate(line, width)).join("\n")}\n`,
			);
		};
		const finish = (value: T | null) => {
			input.off("keypress", onKey);
			input.off("end", cancel);
			if (!flowing) input.pause();
			input.setRawMode?.(raw);
			erase();
			output.write("\u001b[?25h");
			resolve(value);
		};
		const cancel = () => finish(null);
		const onKey = (character: string | undefined, key: Key) => {
			if (key.name === "escape" || (key.ctrl && key.name === "c")) {
				cancel();
				return;
			}
			if (key.name === "return" || key.name === "enter") {
				const choice = matches[selected];
				if (choice) finish(choice.value);
				return;
			}
			if (key.name === "up" || key.name === "down") {
				if (matches.length > 0) {
					const step = key.name === "up" ? -1 : 1;
					selected = (selected + step + matches.length) % matches.length;
					redraw();
				}
				return;
			}
			if (!menu.search) return;
			if (key.name === "backspace") {
				query = Array.from(query).slice(0, -1).join("");
			} else if (
				character &&
				!key.ctrl &&
				!key.meta &&
				!/\p{Cc}/u.test(character)
			) {
				query += character;
			} else {
				return;
			}
			const terms = query.toLowerCase().trim().split(/\s+/);
			matches = menu.choices.filter((choice) =>
				terms.every((term) => choice.label.toLowerCase().includes(term)),
			);
			selected = 0;
			redraw();
		};
		emitKeypressEvents(input);
		input.setRawMode?.(true);
		output.write("\u001b[?25l");
		redraw();
		input.on("keypress", onKey);
		input.once("end", cancel);
		input.resume();
	});
}

export async function runModelPicker(
	current: { provider: string; model: string; speed: ModelSpeed },
	options: PickerOptions = {},
): Promise<ModelSelection | null> {
	const input = options.input ?? process.stdin;
	const output = options.output ?? process.stdout;
	if (!input.isTTY || !output.isTTY) {
		output.write("dwiw model needs an interactive terminal.\n");
		return null;
	}
	const ui = createUi(detectCapabilities({ isTTY: true }));
	const providers = await (options.listProviders ?? listModelProviders)();
	if (providers.length === 0) {
		output.write(
			"Run dwiw login for Codex, or set OPENAI_API_KEY or ANTHROPIC_API_KEY.\n",
		);
		return null;
	}
	const provider =
		providers.length === 1
			? providers[0]
			: await choose(
					{
						title: "Choose a provider",
						choices: providers.map((value) => ({
							label: providerNames[value],
							value,
						})),
						current: current.provider,
					},
					input,
					output,
					ui,
				);
	if (!provider) return null;
	output.write(
		ui.truncate(
			ui.muted(`Loading ${providerNames[provider]} models...`),
			Math.max(1, (output.columns || 80) - 1),
		),
	);
	const catalog = await (options.listModels ?? listProviderModels)(
		provider,
	).finally(() => output.write("\r\u001b[K"));
	if (catalog.models.length === 0) {
		output.write(
			`${catalog.warning ? plainLine(catalog.warning) : `No models available from ${providerNames[provider]}.`}\n`,
		);
		return null;
	}
	const modelId = await choose(
		{
			title: "Choose a model",
			choices: catalog.models.map(({ id, name }) => ({
				label: plainLine(name === id ? id : `${name} (${id})`),
				value: id,
			})),
			current: current.provider === provider ? current.model : undefined,
			search: true,
			warning: catalog.warning,
		},
		input,
		output,
		ui,
	);
	const model = catalog.models.find(({ id }) => id === modelId);
	if (!model) return null;
	const speed =
		model.speeds.length < 2
			? (model.speeds[0] ?? "standard")
			: await choose(
					{
						title: "Choose a speed",
						choices: model.speeds.map((value) => ({
							label: speedNames[value],
							value,
						})),
						current:
							current.provider === provider && current.model === model.id
								? current.speed
								: "standard",
					},
					input,
					output,
					ui,
				);
	return speed
		? { provider, model: model.id, speed, catalogModel: model }
		: null;
}
