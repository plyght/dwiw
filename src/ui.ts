import type { ToolActivity } from "./protocol";

export type ColorLevel = 0 | 1 | 2 | 3;

export type EnvLike = Record<string, string | undefined>;

export type DetectInput = {
	env?: EnvLike;
	isTTY?: boolean;
};

export type Capabilities = {
	colorLevel: ColorLevel;
	unicode: boolean;
	isTTY: boolean;
	animation: boolean;
};

export type Styler = (input: string) => string;

export type GlyphSet = {
	proposal: string;
	warning: string;
	error: string;
	success: string;
	note: string;
	pending: string;
	active: string;
	run: string;
	spinner: readonly string[];
};

export type StepState = "pending" | "active" | "done" | "failed";

export type Step = {
	label: string;
	detail?: string;
	state: StepState;
};

export type StepBlock = {
	text: string;
	lines: number;
};

export type SpinnerSignal = "SIGINT" | "SIGTERM" | "SIGHUP";

export type SpinnerRuntime = {
	on: (signal: SpinnerSignal, listener: () => void) => unknown;
	off: (signal: SpinnerSignal, listener: () => void) => unknown;
	exit: (code: number) => unknown;
};

export type SpinnerOptions = {
	label?: string;
	write?: (chunk: string) => void;
	intervalMs?: number;
	enabled?: boolean;
	runtime?: SpinnerRuntime;
};

export type Spinner = {
	readonly active: boolean;
	start(): Spinner;
	setLabel(label: string): void;
	stop(): void;
};

export type Ui = {
	capabilities: Capabilities;
	glyphs: GlyphSet;
	bold: Styler;
	dim: Styler;
	italic: Styler;
	success: Styler;
	warning: Styler;
	danger: Styler;
	muted: Styler;
	accent: Styler;
	formatWarning: (message: string) => string;
	formatError: (message: string) => string;
	formatNote: (message: string) => string;
	formatProposal: (command: string) => string;
	formatDestructiveProposal: (command: string) => string;
	formatReason: (reason: string | undefined) => string;
	formatCommandEcho: (command: string) => string;
	formatActivity: (activity: Activity) => string;
	formatStep: (step: Step) => string;
	renderStepBlock: (steps: readonly Step[]) => StepBlock;
	redrawStepBlock: (steps: readonly Step[], previousLines: number) => StepBlock;
	formatPicker: (options: readonly string[], selectedIndex: number) => string;
	formatPickerPlain: (
		options: readonly string[],
		selectedIndex: number,
	) => string;
	truncate: (input: string, maxWidth: number) => string;
	createSpinner: (options?: SpinnerOptions) => Spinner;
};

export type Activity = Omit<ToolActivity, "id">;

const ESC = "\u001B";
const HIDE_CURSOR = `${ESC}[?25l`;
const SHOW_CURSOR = `${ESC}[?25h`;
const ERASE_LINE = `\r${ESC}[K`;
const RESET_ALL = `${ESC}[0m`;

export const UNICODE_GLYPHS: GlyphSet = {
	proposal: "›",
	warning: "△",
	error: "✕",
	success: "✓",
	note: "·",
	pending: "○",
	active: "◆",
	run: "▪",
	spinner: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
};

export const ASCII_GLYPHS: GlyphSet = {
	proposal: ">",
	warning: "!",
	error: "x",
	success: "+",
	note: "-",
	pending: "o",
	active: "*",
	run: "$",
	spinner: ["|", "/", "-", "\\"],
};

type Paint = {
	rgb: [number, number, number];
	index: number;
	basicOpen: string;
	basicClose: string;
};

const COLOR_CLOSE = `${ESC}[39m`;

const PAINT_SUCCESS: Paint = {
	rgb: [95, 175, 95],
	index: 71,
	basicOpen: `${ESC}[32m`,
	basicClose: COLOR_CLOSE,
};

const PAINT_WARNING: Paint = {
	rgb: [215, 175, 95],
	index: 179,
	basicOpen: `${ESC}[33m`,
	basicClose: COLOR_CLOSE,
};

const PAINT_DANGER: Paint = {
	rgb: [215, 95, 95],
	index: 167,
	basicOpen: `${ESC}[31m`,
	basicClose: COLOR_CLOSE,
};

const PAINT_ACCENT: Paint = {
	rgb: [95, 135, 215],
	index: 68,
	basicOpen: `${ESC}[34m`,
	basicClose: COLOR_CLOSE,
};

const PAINT_MUTED: Paint = {
	rgb: [128, 128, 128],
	index: 244,
	basicOpen: `${ESC}[2m`,
	basicClose: `${ESC}[22m`,
};

function parseForceColor(raw: string): ColorLevel {
	const value = raw.trim().toLowerCase();
	if (value === "0" || value === "false" || value === "none") return 0;
	if (value === "2") return 2;
	if (value === "3" || value === "truecolor" || value === "24bit") return 3;
	return 1;
}

function detectColorLevel(env: EnvLike, isTTY: boolean): ColorLevel {
	if (env.NO_COLOR !== undefined) return 0;
	const force = env.FORCE_COLOR;
	if (force !== undefined) return parseForceColor(force);
	const term = env.TERM ?? "";
	if (term === "dumb") return 0;
	if (!isTTY) return 0;
	const colorterm = (env.COLORTERM ?? "").toLowerCase();
	if (colorterm.includes("truecolor") || colorterm.includes("24bit")) return 3;
	if (term.toLowerCase().includes("-256color")) return 2;
	return 1;
}

function detectUnicode(env: EnvLike): boolean {
	const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || "";
	const normalized = locale.toLowerCase().replace(/-/g, "");
	return normalized.includes("utf8");
}

export function detectCapabilities(input: DetectInput = {}): Capabilities {
	const env = input.env ?? (process.env as EnvLike);
	const isTTY =
		input.isTTY !== undefined ? input.isTTY : Boolean(process.stdout.isTTY);
	const colorLevel = detectColorLevel(env, isTTY);
	return {
		colorLevel,
		unicode: detectUnicode(env),
		isTTY,
		animation: isTTY && colorLevel > 0,
	};
}

function wrap(input: string, open: string, close: string): string {
	if (input.length === 0) return input;
	if (input.includes(close)) {
		return open + input.split(close).join(close + open) + close;
	}
	return open + input + close;
}

function makePaint(level: ColorLevel, paint: Paint): Styler {
	if (level === 0) return (input) => input;
	if (level >= 3) {
		const open = `${ESC}[38;2;${paint.rgb[0]};${paint.rgb[1]};${paint.rgb[2]}m`;
		return (input) => wrap(input, open, COLOR_CLOSE);
	}
	if (level === 2) {
		const open = `${ESC}[38;5;${paint.index}m`;
		return (input) => wrap(input, open, COLOR_CLOSE);
	}
	return (input) => wrap(input, paint.basicOpen, paint.basicClose);
}

function makeAttribute(level: ColorLevel, open: string, close: string): Styler {
	if (level === 0) return (input) => input;
	return (input) => wrap(input, open, close);
}

export function ansiSequenceLength(input: string, index: number): number {
	if (input.charCodeAt(index) !== 0x1b) return 0;
	const next = input.charCodeAt(index + 1);
	if (Number.isNaN(next)) return 1;
	if (next === 0x5b) {
		let cursor = index + 2;
		while (cursor < input.length) {
			const code = input.charCodeAt(cursor);
			if (code >= 0x40 && code <= 0x7e) return cursor - index + 1;
			cursor += 1;
		}
		return input.length - index;
	}
	if (next === 0x5d) {
		let cursor = index + 2;
		while (cursor < input.length) {
			const code = input.charCodeAt(cursor);
			if (code === 0x07) return cursor - index + 1;
			if (code === 0x1b && input.charCodeAt(cursor + 1) === 0x5c) {
				return cursor - index + 2;
			}
			cursor += 1;
		}
		return input.length - index;
	}
	return 2;
}

function codePointWidth(code: number): number {
	if (code === 0) return 0;
	if (code < 32 || (code >= 0x7f && code < 0xa0)) return 0;
	if (code >= 0x300 && code <= 0x36f) return 0;
	if (code >= 0x200b && code <= 0x200f) return 0;
	if (code >= 0xfe00 && code <= 0xfe0f) return 0;
	if (code >= 0x20d0 && code <= 0x20ff) return 0;
	if (
		(code >= 0x1100 && code <= 0x115f) ||
		(code >= 0x2e80 && code <= 0x303e) ||
		(code >= 0x3041 && code <= 0x33ff) ||
		(code >= 0x3400 && code <= 0x4dbf) ||
		(code >= 0x4e00 && code <= 0x9fff) ||
		(code >= 0xa000 && code <= 0xa4cf) ||
		(code >= 0xac00 && code <= 0xd7a3) ||
		(code >= 0xf900 && code <= 0xfaff) ||
		(code >= 0xfe30 && code <= 0xfe6f) ||
		(code >= 0xff00 && code <= 0xff60) ||
		(code >= 0xffe0 && code <= 0xffe6) ||
		(code >= 0x1f300 && code <= 0x1f64f) ||
		(code >= 0x1f900 && code <= 0x1f9ff) ||
		(code >= 0x20000 && code <= 0x3fffd)
	) {
		return 2;
	}
	return 1;
}

export function stripAnsi(input: string): string {
	if (!input.includes(ESC)) return input;
	let out = "";
	let index = 0;
	while (index < input.length) {
		const skip = ansiSequenceLength(input, index);
		if (skip > 0) {
			index += skip;
			continue;
		}
		const code = input.codePointAt(index) ?? 0;
		const size = code > 0xffff ? 2 : 1;
		out += input.slice(index, index + size);
		index += size;
	}
	return out;
}

export function displayWidth(input: string): number {
	let width = 0;
	let index = 0;
	while (index < input.length) {
		const skip = ansiSequenceLength(input, index);
		if (skip > 0) {
			index += skip;
			continue;
		}
		const code = input.codePointAt(index) ?? 0;
		width += codePointWidth(code);
		index += code > 0xffff ? 2 : 1;
	}
	return width;
}

function truncateWith(
	input: string,
	maxWidth: number,
	ellipsis: string,
): string {
	if (maxWidth <= 0) return "";
	if (displayWidth(input) <= maxWidth) return input;
	const ellipsisWidth = displayWidth(ellipsis);
	const budget = maxWidth - ellipsisWidth;
	if (budget <= 0) return ellipsisWidth <= maxWidth ? ellipsis : "";
	let out = "";
	let used = 0;
	let index = 0;
	let styled = false;
	while (index < input.length) {
		const skip = ansiSequenceLength(input, index);
		if (skip > 0) {
			out += input.slice(index, index + skip);
			styled = true;
			index += skip;
			continue;
		}
		const code = input.codePointAt(index) ?? 0;
		const size = code > 0xffff ? 2 : 1;
		const width = codePointWidth(code);
		if (used + width > budget) break;
		out += input.slice(index, index + size);
		used += width;
		index += size;
	}
	return `${out}${ellipsis}${styled ? RESET_ALL : ""}`;
}

function defaultWrite(chunk: string): void {
	process.stderr.write(chunk);
}

const SPINNER_SIGNALS: readonly SpinnerSignal[] = [
	"SIGINT",
	"SIGTERM",
	"SIGHUP",
];

const EXIT_CODES: Record<SpinnerSignal, number> = {
	SIGINT: 130,
	SIGTERM: 143,
	SIGHUP: 129,
};

function defaultRuntime(): SpinnerRuntime {
	return {
		on: (signal, listener) => process.on(signal, listener),
		off: (signal, listener) => process.off(signal, listener),
		exit: (code) => process.exit(code),
	};
}

function buildSpinner(
	capabilities: Capabilities,
	frames: readonly string[],
	paint: Styler,
	options: SpinnerOptions,
): Spinner {
	const write = options.write ?? defaultWrite;
	const enabled = options.enabled ?? capabilities.animation;
	const intervalMs = options.intervalMs ?? 90;
	let label = options.label ?? "";
	let timer: ReturnType<typeof setInterval> | null = null;
	let frame = 0;
	let hidden = false;
	let onExit: (() => void) | null = null;
	let onSignal: Array<[SpinnerSignal, () => void]> = [];
	const runtime = options.runtime ?? defaultRuntime();

	const render = (): void => {
		const glyph = frames[frame % frames.length] ?? "";
		frame += 1;
		write(
			label.length > 0
				? `${ERASE_LINE}${paint(glyph)} ${label}`
				: `${ERASE_LINE}${paint(glyph)}`,
		);
	};

	const restore = (): void => {
		if (!hidden) return;
		hidden = false;
		write(`${ERASE_LINE}${SHOW_CURSOR}`);
	};

	const api: Spinner = {
		get active() {
			return timer !== null;
		},
		start() {
			if (!enabled || timer !== null) return api;
			hidden = true;
			write(HIDE_CURSOR);
			onExit = () => {
				restore();
			};
			process.on("exit", onExit);
			onSignal = SPINNER_SIGNALS.map((signal) => {
				const listener = () => {
					api.stop();
					runtime.exit(EXIT_CODES[signal]);
				};
				runtime.on(signal, listener);
				return [signal, listener] as [SpinnerSignal, () => void];
			});
			render();
			timer = setInterval(render, intervalMs);
			(timer as { unref?: () => void }).unref?.();
			return api;
		},
		setLabel(next: string) {
			label = next;
			if (timer !== null) render();
		},
		stop() {
			if (timer !== null) {
				clearInterval(timer);
				timer = null;
			}
			if (onExit !== null) {
				process.off("exit", onExit);
				onExit = null;
			}
			for (const [signal, listener] of onSignal) runtime.off(signal, listener);
			onSignal = [];
			restore();
		},
	};

	return api;
}

export function createUi(
	capabilities: Capabilities = detectCapabilities(),
): Ui {
	const level = capabilities.colorLevel;
	const glyphs = capabilities.unicode ? UNICODE_GLYPHS : ASCII_GLYPHS;
	const bold = makeAttribute(level, `${ESC}[1m`, `${ESC}[22m`);
	const dim = makeAttribute(level, `${ESC}[2m`, `${ESC}[22m`);
	const italic = makeAttribute(level, `${ESC}[3m`, `${ESC}[23m`);
	const success = makePaint(level, PAINT_SUCCESS);
	const warning = makePaint(level, PAINT_WARNING);
	const danger = makePaint(level, PAINT_DANGER);
	const muted = makePaint(level, PAINT_MUTED);
	const accent = makePaint(level, PAINT_ACCENT);
	const ellipsis = capabilities.unicode ? "…" : "...";
	const formatActivity = (activity: Activity): string => {
		const names: Record<Activity["action"], string> = {
			read: "read_file",
			search: "search_text",
			list: "list_files",
			edit: "replace_text",
			run: "run_command",
			inspect: "inspect",
			tool: "tool",
		};
		const target = activity.target?.replace(/\s+/g, " ").trim();
		const tool = activity.tool?.replace(/\s+/g, " ").trim();
		const name = tool || names[activity.action];
		return `${accent(glyphs.active)} ${name}${target ? `  ${muted(target)}` : ""}`;
	};

	const stepGlyph = (state: StepState): string => {
		if (state === "done") return success(glyphs.success);
		if (state === "failed") return danger(glyphs.error);
		if (state === "active") return accent(glyphs.active);
		return muted(glyphs.pending);
	};

	const formatStep = (step: Step): string => {
		const label = step.state === "pending" ? muted(step.label) : step.label;
		const detail =
			step.detail !== undefined && step.detail.length > 0
				? ` ${muted(step.detail)}`
				: "";
		return `${stepGlyph(step.state)} ${label}${detail}`;
	};

	const renderStepBlock = (steps: readonly Step[]): StepBlock => {
		let text = "";
		for (const step of steps) {
			text += `${ERASE_LINE}${formatStep(step)}\n`;
		}
		return { text, lines: steps.length };
	};

	const redrawStepBlock = (
		steps: readonly Step[],
		previousLines: number,
	): StepBlock => {
		const up = previousLines > 0 ? `${ESC}[${previousLines}A` : "";
		const block = renderStepBlock(steps);
		let text = up + block.text;
		const surplus = previousLines - block.lines;
		if (surplus > 0) {
			for (let index = 0; index < surplus; index += 1) {
				text += `${ERASE_LINE}\n`;
			}
			text += `${ESC}[${surplus}A`;
		}
		return { text, lines: block.lines };
	};

	const pickerText = (
		options: readonly string[],
		selectedIndex: number,
		style: boolean,
	): string => {
		const separator = `   ${style ? muted(glyphs.note) : glyphs.note}   `;
		const parts: string[] = [];
		for (let index = 0; index < options.length; index += 1) {
			const option = options[index] ?? "";
			if (index === selectedIndex) {
				const marker = style ? accent(glyphs.proposal) : glyphs.proposal;
				parts.push(`${marker} ${style ? accent(option) : option}`);
			} else {
				parts.push(`  ${style ? muted(option) : option}`);
			}
		}
		return parts.join(separator);
	};

	return {
		capabilities,
		glyphs,
		bold,
		dim,
		italic,
		success,
		warning,
		danger,
		muted,
		accent,
		formatWarning: (message) => `${warning(glyphs.warning)} ${message}`,
		formatError: (message) =>
			`${danger(glyphs.error)} ${danger("dwiw:")} ${message}`,
		formatNote: (message) => muted(`${glyphs.note} ${message}`),
		formatProposal: (command) => `${accent(glyphs.proposal)} ${command}`,
		formatDestructiveProposal: (command) =>
			`${danger(glyphs.warning)} ${danger(command)}`,
		formatReason: (reason) => {
			if (reason === undefined) return "";
			const text = reason.trim();
			if (text.length === 0) return "";
			return muted(`  ${glyphs.note} ${text}`);
		},
		formatCommandEcho: (command) => `${muted(glyphs.run)} ${command}`,
		formatActivity,
		formatStep,
		renderStepBlock,
		redrawStepBlock,
		formatPicker: (options, selectedIndex) =>
			pickerText(options, selectedIndex, level > 0),
		formatPickerPlain: (options, selectedIndex) =>
			pickerText(options, selectedIndex, false),
		truncate: (input, maxWidth) => truncateWith(input, maxWidth, ellipsis),
		createSpinner: (options = {}) =>
			buildSpinner(capabilities, glyphs.spinner, dim, options),
	};
}

export const capabilities: Capabilities = detectCapabilities();

export const ui: Ui = createUi(capabilities);

export const glyphs: GlyphSet = ui.glyphs;
export const bold: Styler = ui.bold;
export const dim: Styler = ui.dim;
export const italic: Styler = ui.italic;
export const success: Styler = ui.success;
export const warning: Styler = ui.warning;
export const danger: Styler = ui.danger;
export const muted: Styler = ui.muted;
export const accent: Styler = ui.accent;
export const formatWarning = ui.formatWarning;
export const formatError = ui.formatError;
export const formatNote = ui.formatNote;
export const formatProposal = ui.formatProposal;
export const formatDestructiveProposal = ui.formatDestructiveProposal;
export const formatReason = ui.formatReason;
export const formatCommandEcho = ui.formatCommandEcho;
export const formatActivity = ui.formatActivity;
export const formatStep = ui.formatStep;
export const renderStepBlock = ui.renderStepBlock;
export const redrawStepBlock = ui.redrawStepBlock;
export const formatPicker = ui.formatPicker;
export const formatPickerPlain = ui.formatPickerPlain;
export const truncate = ui.truncate;
export const createSpinner = ui.createSpinner;
