import { isLoggedIn } from "./auth";
import type { ModelProvider } from "./model-catalog";
import {
	createUi,
	detectCapabilities,
	displayWidth,
	type EnvLike,
	type Ui,
} from "./ui";

export type ProviderSetupIntent =
	| "saved-codex"
	| "anthropic-env"
	| "openai-env"
	| "codex-login"
	| "later";

export type OnboardingResult = {
	autoRun: boolean;
	provider: ModelProvider | null;
	providerSetup: ProviderSetupIntent;
};

export type OnboardingInput = {
	isTTY?: boolean;
	on: (event: "data", listener: (chunk: unknown) => void) => unknown;
	off: (event: "data", listener: (chunk: unknown) => void) => unknown;
	setRawMode?: (enabled: boolean) => unknown;
	resume?: () => unknown;
	pause?: () => unknown;
};

export type OnboardingOutput = {
	isTTY?: boolean;
	columns?: number;
	write: (chunk: string) => unknown;
};

export type OnboardingDependencies = {
	detectSavedCodexLogin: () => boolean | Promise<boolean>;
	detectAnthropicKey: () => boolean | Promise<boolean>;
	detectOpenAIKey: () => boolean | Promise<boolean>;
};

export type OnboardingOptions = {
	input?: OnboardingInput;
	output?: OnboardingOutput;
	env?: EnvLike;
	ui?: Ui;
	dependencies?: Partial<OnboardingDependencies>;
	initialAutoRun?: boolean;
	initialProvider?: OnboardingResult["provider"];
	initialProviderSetup?: ProviderSetupIntent;
	onComplete?: (result: OnboardingResult) => void | Promise<void>;
};

type Choice<T> = {
	label: string;
	detail: string;
	value: T;
	recommended?: boolean;
};

type Screen<T> = {
	step: number;
	title: string;
	prompt: string;
	choices: readonly Choice<T>[];
};

const ESC = "\u001B";
const HIDE_CURSOR = `${ESC}[?25l`;
const SHOW_CURSOR = `${ESC}[?25h`;

function defaultInput(): OnboardingInput {
	return process.stdin as OnboardingInput;
}

function defaultOutput(): OnboardingOutput {
	return process.stdout as OnboardingOutput;
}

function providerFor(
	intent: ProviderSetupIntent,
): OnboardingResult["provider"] {
	if (intent === "anthropic-env") return "anthropic";
	if (intent === "openai-env") return "openai";
	if (intent === "later") return null;
	return "openai-codex";
}

function plainLength(input: string): number {
	return displayWidth(input);
}

function pad(input: string, width: number): string {
	return `${input}${" ".repeat(Math.max(0, width - plainLength(input)))}`;
}

function renderScreen<T>(
	screen: Screen<T>,
	selected: number,
	ui: Ui,
	columns: number,
): string {
	const width = Math.max(42, Math.min(70, columns - 4));
	const inner = width - 2;
	const horizontal = ui.capabilities.unicode ? "─" : "-";
	const borders = ui.capabilities.unicode
		? { tl: "╭", tr: "╮", bl: "╰", br: "╯", v: "│" }
		: { tl: "+", tr: "+", bl: "+", br: "+", v: "|" };
	const line = (content = ""): string => {
		const clipped = ui.truncate(content, inner - 4);
		return `${ui.muted(borders.v)}  ${pad(clipped, inner - 4)}  ${ui.muted(borders.v)}`;
	};
	const progress = Array.from({ length: 2 }, (_, index) => {
		if (index + 1 < screen.step) return ui.success(ui.glyphs.success);
		if (index + 1 === screen.step) return ui.accent(ui.glyphs.active);
		return ui.muted(ui.glyphs.pending);
	}).join(ui.muted(` ${horizontal.repeat(5)} `));
	const lines = [
		"",
		`${ui.muted(borders.tl)}${ui.muted(horizontal.repeat(inner))}${ui.muted(borders.tr)}`,
		line(
			`${ui.bold(ui.accent("dwiw"))}  ${ui.italic(ui.muted("your shell, fluent"))}`,
		),
		line(),
		line(`${progress}  ${ui.muted(`0${screen.step} / 02`)}`),
		line(),
		line(ui.bold(screen.title)),
		line(screen.prompt),
		line(),
	];
	for (let index = 0; index < screen.choices.length; index += 1) {
		const choice = screen.choices[index];
		if (!choice) continue;
		const active = index === selected;
		const marker = active
			? ui.accent(ui.glyphs.proposal)
			: ui.muted(ui.glyphs.note);
		const label = active ? ui.bold(ui.accent(choice.label)) : choice.label;
		const badge = choice.recommended
			? ` ${ui.success(ui.capabilities.unicode ? "recommended" : "recommended")}`
			: "";
		lines.push(line(`${marker} ${label}${badge}`));
		lines.push(line(`  ${ui.muted(choice.detail)}`));
		if (index < screen.choices.length - 1) lines.push(line());
	}
	lines.push(line());
	lines.push(
		line(
			ui.muted(
				ui.capabilities.unicode
					? "↑↓ move   enter select   esc exit"
					: "arrows move   enter select   esc exit",
			),
		),
	);
	lines.push(
		`${ui.muted(borders.bl)}${ui.muted(horizontal.repeat(inner))}${ui.muted(borders.br)}`,
	);
	return `${lines.join("\n")}\n`;
}

function eraseRender(rendered: string): string {
	const lines = rendered.split("\n").length - 1;
	let output = lines > 0 ? `${ESC}[${lines}A` : "";
	for (let index = 0; index < lines; index += 1) {
		output += `${ESC}[2K${index < lines - 1 ? "\n" : ""}`;
	}
	if (lines > 1) output += `${ESC}[${lines - 1}A`;
	return output;
}

function readChoice<T>(
	screen: Screen<T>,
	input: OnboardingInput,
	output: OnboardingOutput,
	ui: Ui,
	initialSelected = 0,
): Promise<T | null> {
	return new Promise((resolve) => {
		let selected = Math.max(
			0,
			Math.min(screen.choices.length - 1, initialSelected),
		);
		let rendered = renderScreen(screen, selected, ui, output.columns ?? 80);
		output.write(rendered);
		const finish = (value: T | null): void => {
			input.off("data", onData);
			output.write(eraseRender(rendered));
			resolve(value);
		};
		const redraw = (): void => {
			output.write(eraseRender(rendered));
			rendered = renderScreen(screen, selected, ui, output.columns ?? 80);
			output.write(rendered);
		};
		const onData = (chunk: unknown): void => {
			const key = String(chunk);
			if (key === "\u0003" || key === "\u001b" || key.toLowerCase() === "q") {
				finish(null);
				return;
			}
			if (key.includes("\r") || key.includes("\n")) {
				finish(screen.choices[selected]?.value ?? null);
				return;
			}
			const digit = Number.parseInt(key, 10);
			if (digit >= 1 && digit <= screen.choices.length) {
				selected = digit - 1;
				redraw();
				return;
			}
			const previous = key === "\u001b[A" || key === "k" || key === "\u001b[Z";
			const next = key === "\u001b[B" || key === "j" || key === "\t";
			if (!previous && !next) return;
			selected =
				(selected + (previous ? -1 : 1) + screen.choices.length) %
				screen.choices.length;
			redraw();
		};
		input.on("data", onData);
	});
}

export async function runOnboarding(
	options: OnboardingOptions = {},
): Promise<OnboardingResult | null> {
	const input = options.input ?? defaultInput();
	const output = options.output ?? defaultOutput();
	const ui =
		options.ui ??
		createUi(
			detectCapabilities({
				env: options.env,
				isTTY: Boolean(input.isTTY && output.isTTY),
			}),
		);
	if (!input.isTTY || !output.isTTY) {
		output.write("dwiw setup needs an interactive terminal.\n");
		return null;
	}
	const dependencies: OnboardingDependencies = {
		detectSavedCodexLogin:
			options.dependencies?.detectSavedCodexLogin ?? isLoggedIn,
		detectAnthropicKey:
			options.dependencies?.detectAnthropicKey ??
			(() => Boolean((options.env ?? process.env).ANTHROPIC_API_KEY)),
		detectOpenAIKey:
			options.dependencies?.detectOpenAIKey ??
			(() => Boolean((options.env ?? process.env).OPENAI_API_KEY)),
	};
	const [savedCodex, anthropicKey, openaiKey] = await Promise.all([
		dependencies.detectSavedCodexLogin(),
		dependencies.detectAnthropicKey(),
		dependencies.detectOpenAIKey(),
	]);
	const behavior: Screen<boolean> = {
		step: 1,
		title: "How should commands land?",
		prompt: "You can change this whenever you want.",
		choices: [
			{
				label: "Review first",
				detail: "Put every proposal on your prompt before it runs.",
				value: false,
				recommended: true,
			},
			{
				label: "Auto-run safe proposals",
				detail: "Run routine commands now; risky ones still wait for you.",
				value: true,
			},
		],
	};
	const providers: Choice<ProviderSetupIntent>[] = [];
	if (savedCodex) {
		providers.push({
			label: "Use saved Codex account",
			detail: "Reuse the local Codex credentials already on this machine.",
			value: "saved-codex",
			recommended: true,
		});
	}
	if (anthropicKey) {
		providers.push({
			label: "Use Anthropic API key",
			detail: "Use the key already available in this shell.",
			value: "anthropic-env",
			recommended: !savedCodex,
		});
	}
	if (openaiKey) {
		providers.push({
			label: "Use OpenAI API key",
			detail: "Use the key already available in this shell.",
			value: "openai-env",
			recommended: !savedCodex && !anthropicKey,
		});
	}
	providers.push({
		label: "Sign in to Codex",
		detail: "Connect your OpenAI account in the browser.",
		value: "codex-login",
		recommended: !savedCodex && !anthropicKey && !openaiKey,
	});
	providers.push({
		label: "Do this later",
		detail: "Finish setup without connecting a model provider.",
		value: "later",
	});
	const provider: Screen<ProviderSetupIntent> = {
		step: 2,
		title: "Choose your model connection",
		prompt: "dwiw only uses the provider you select.",
		choices: providers,
	};
	input.setRawMode?.(true);
	input.resume?.();
	output.write(HIDE_CURSOR);
	try {
		const behaviorIndex =
			options.initialAutoRun === undefined
				? 0
				: behavior.choices.findIndex(
						(choice) => choice.value === options.initialAutoRun,
					);
		const autoRun = await readChoice(
			behavior,
			input,
			output,
			ui,
			behaviorIndex,
		);
		if (autoRun === null) return null;
		const initialProviderSetup =
			options.initialProviderSetup ??
			(options.initialProvider === "anthropic"
				? "anthropic-env"
				: options.initialProvider === "openai"
					? "openai-env"
					: options.initialProvider === "openai-codex"
						? savedCodex
							? "saved-codex"
							: "codex-login"
						: options.initialProvider === null
							? "later"
							: undefined);
		const providerIndex =
			initialProviderSetup === undefined
				? 0
				: Math.max(
						0,
						provider.choices.findIndex(
							(choice) => choice.value === initialProviderSetup,
						),
					);
		const providerSetup = await readChoice(
			provider,
			input,
			output,
			ui,
			providerIndex,
		);
		if (providerSetup === null) return null;
		const result: OnboardingResult = {
			autoRun,
			provider: providerFor(providerSetup),
			providerSetup,
		};
		await options.onComplete?.(result);
		output.write(
			`\n${ui.success(ui.glyphs.success)} ${ui.bold("You're ready.")} ${ui.muted("Ask your shell for anything.")}\n`,
		);
		return result;
	} finally {
		input.setRawMode?.(false);
		input.pause?.();
		output.write(SHOW_CURSOR);
	}
}
