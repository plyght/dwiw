import { describe, expect, test } from "bun:test";
import {
	ASCII_GLYPHS,
	type Capabilities,
	createUi,
	detectCapabilities,
	displayWidth,
	stripAnsi,
	UNICODE_GLYPHS,
} from "../src/ui.ts";

const ESC = "\u001B";

const UTF8_ENV = { LANG: "en_US.UTF-8" };

function caps(
	env: Record<string, string | undefined>,
	isTTY = true,
): Capabilities {
	return detectCapabilities({ env: { ...UTF8_ENV, ...env }, isTTY });
}

function uiWith(
	env: Record<string, string | undefined>,
	isTTY = true,
): ReturnType<typeof createUi> {
	return createUi(caps(env, isTTY));
}

const SAMPLES = ["", "hello", "rm -rf /tmp/x", "a b  c", "unicode ›"];

describe("capability detection", () => {
	test("NO_COLOR disables color at any value", () => {
		expect(caps({ NO_COLOR: "" }).colorLevel).toBe(0);
		expect(caps({ NO_COLOR: "1" }).colorLevel).toBe(0);
		expect(caps({ NO_COLOR: "", FORCE_COLOR: "3" }).colorLevel).toBe(0);
	});

	test("FORCE_COLOR levels", () => {
		expect(caps({ FORCE_COLOR: "0" }, false).colorLevel).toBe(0);
		expect(caps({ FORCE_COLOR: "1" }, false).colorLevel).toBe(1);
		expect(caps({ FORCE_COLOR: "2" }, false).colorLevel).toBe(2);
		expect(caps({ FORCE_COLOR: "3" }, false).colorLevel).toBe(3);
	});

	test("dumb terminal and non-tty disable color", () => {
		expect(caps({ TERM: "dumb" }).colorLevel).toBe(0);
		expect(caps({ TERM: "xterm-256color" }, false).colorLevel).toBe(0);
	});

	test("colorterm and term drive the level", () => {
		expect(caps({ COLORTERM: "truecolor", TERM: "xterm" }).colorLevel).toBe(3);
		expect(caps({ COLORTERM: "24bit", TERM: "xterm" }).colorLevel).toBe(3);
		expect(caps({ TERM: "screen-256color" }).colorLevel).toBe(2);
		expect(caps({ TERM: "xterm" }).colorLevel).toBe(1);
	});

	test("locale drives unicode support", () => {
		expect(detectCapabilities({ env: { LANG: "en_US.UTF-8" } }).unicode).toBe(
			true,
		);
		expect(detectCapabilities({ env: { LC_ALL: "C.utf8" } }).unicode).toBe(
			true,
		);
		expect(detectCapabilities({ env: { LANG: "C" } }).unicode).toBe(false);
		expect(detectCapabilities({ env: {} }).unicode).toBe(false);
	});
});

describe("style primitives", () => {
	test("NO_COLOR returns input unchanged byte for byte", () => {
		const ui = uiWith({ NO_COLOR: "" });
		const stylers = [
			ui.bold,
			ui.dim,
			ui.italic,
			ui.success,
			ui.warning,
			ui.danger,
			ui.muted,
			ui.accent,
		];
		for (const styler of stylers) {
			for (const sample of SAMPLES) {
				expect(styler(sample)).toBe(sample);
			}
		}
	});

	test("FORCE_COLOR=0 disables and FORCE_COLOR=3 is truecolor", () => {
		expect(uiWith({ FORCE_COLOR: "0" }).danger("x")).toBe("x");
		expect(uiWith({ FORCE_COLOR: "3" }).danger("x")).toBe(
			`${ESC}[38;2;215;95;95mx${ESC}[39m`,
		);
	});

	test("256 color uses indices and 16 color uses basic codes", () => {
		const ui256 = uiWith({ FORCE_COLOR: "2" });
		expect(ui256.success("x")).toBe(`${ESC}[38;5;71mx${ESC}[39m`);
		expect(ui256.warning("x")).toBe(`${ESC}[38;5;179mx${ESC}[39m`);
		expect(ui256.accent("x")).toBe(`${ESC}[38;5;68mx${ESC}[39m`);
		expect(ui256.muted("x")).toBe(`${ESC}[38;5;244mx${ESC}[39m`);
		const ui16 = uiWith({ FORCE_COLOR: "1" });
		expect(ui16.success("x")).toBe(`${ESC}[32mx${ESC}[39m`);
		expect(ui16.muted("x")).toBe(`${ESC}[2mx${ESC}[22m`);
	});

	test("empty string is never wrapped", () => {
		expect(uiWith({ FORCE_COLOR: "3" }).bold("")).toBe("");
	});
});

describe("glyphs", () => {
	test("non-utf8 locale yields ascii glyphs only", () => {
		const ui = createUi(
			detectCapabilities({ env: { LANG: "C" }, isTTY: true }),
		);
		expect(ui.glyphs).toBe(ASCII_GLYPHS);
		const all = [
			ui.glyphs.proposal,
			ui.glyphs.warning,
			ui.glyphs.error,
			ui.glyphs.success,
			ui.glyphs.note,
			ui.glyphs.pending,
			ui.glyphs.active,
			ui.glyphs.run,
			...ui.glyphs.spinner,
		];
		for (const glyph of all) {
			for (const char of glyph) {
				expect(char.charCodeAt(0)).toBeLessThan(128);
			}
		}
	});

	test("every unicode glyph is single display width", () => {
		const all = [
			UNICODE_GLYPHS.proposal,
			UNICODE_GLYPHS.warning,
			UNICODE_GLYPHS.error,
			UNICODE_GLYPHS.success,
			UNICODE_GLYPHS.note,
			UNICODE_GLYPHS.pending,
			UNICODE_GLYPHS.active,
			UNICODE_GLYPHS.run,
			...UNICODE_GLYPHS.spinner,
		];
		for (const glyph of all) {
			expect(displayWidth(glyph)).toBe(1);
		}
	});
});

describe("spinner", () => {
	test("writes nothing when not a tty", () => {
		const chunks: string[] = [];
		const ui = uiWith({ TERM: "xterm-256color" }, false);
		const spinner = ui.createSpinner({
			label: "thinking",
			write: (chunk) => {
				chunks.push(chunk);
			},
		});
		spinner.start();
		spinner.setLabel("still thinking");
		spinner.stop();
		expect(chunks.length).toBe(0);
		expect(spinner.active).toBe(false);
	});

	test("writes nothing when color is disabled", () => {
		const chunks: string[] = [];
		const ui = uiWith({ NO_COLOR: "" });
		ui.createSpinner({
			write: (chunk) => {
				chunks.push(chunk);
			},
		})
			.start()
			.stop();
		expect(chunks.length).toBe(0);
	});

	test("hides the cursor, erases on stop, and is safe to stop twice", () => {
		const chunks: string[] = [];
		const ui = uiWith({ TERM: "xterm-256color" });
		const spinner = ui.createSpinner({
			label: "working",
			intervalMs: 10_000,
			write: (chunk) => {
				chunks.push(chunk);
			},
		});
		spinner.start();
		expect(spinner.active).toBe(true);
		expect(chunks[0]).toBe(`${ESC}[?25l`);
		expect(chunks[1]).toContain("working");
		expect(chunks[1]).toContain(`\r${ESC}[K`);
		spinner.setLabel("almost");
		expect(chunks[chunks.length - 1]).toContain("almost");
		spinner.stop();
		expect(spinner.active).toBe(false);
		expect(chunks[chunks.length - 1]).toBe(`\r${ESC}[K${ESC}[?25h`);
		const afterFirstStop = chunks.length;
		spinner.stop();
		expect(chunks.length).toBe(afterFirstStop);
		const joined = chunks.join("");
		expect(joined).not.toContain("?1049");
		expect(joined).not.toContain(`${ESC}[2J`);
		expect(joined).not.toContain("\n");
	});

	test("restores the cursor and exits when interrupted mid-spin", () => {
		const chunks: string[] = [];
		const listeners = new Map<string, () => void>();
		const exits: number[] = [];
		const ui = uiWith({ TERM: "xterm-256color" });
		const spinner = ui.createSpinner({
			label: "thinking",
			intervalMs: 10_000,
			write: (chunk) => {
				chunks.push(chunk);
			},
			runtime: {
				on: (signal, listener) => listeners.set(signal, listener),
				off: (signal) => listeners.delete(signal),
				exit: (code) => exits.push(code),
			},
		});
		spinner.start();
		expect(listeners.has("SIGINT")).toBe(true);

		listeners.get("SIGINT")?.();

		expect(chunks[chunks.length - 1]).toBe(`\r${ESC}[K${ESC}[?25h`);
		expect(exits).toEqual([130]);
		expect(spinner.active).toBe(false);
		expect(listeners.size).toBe(0);
	});

	test("drops signal listeners once the spinner stops", () => {
		const listeners = new Map<string, () => void>();
		const ui = uiWith({ TERM: "xterm-256color" });
		const spinner = ui.createSpinner({
			intervalMs: 10_000,
			write: () => {},
			runtime: {
				on: (signal, listener) => listeners.set(signal, listener),
				off: (signal) => listeners.delete(signal),
				exit: () => {},
			},
		});
		spinner.start();
		expect(listeners.size).toBe(3);
		spinner.stop();
		expect(listeners.size).toBe(0);
	});
});

describe("width and truncation", () => {
	test("escape sequences have zero display width", () => {
		const ui = uiWith({ FORCE_COLOR: "3" });
		expect(displayWidth(ui.danger("abcde"))).toBe(5);
		expect(stripAnsi(ui.danger("abcde"))).toBe("abcde");
	});

	test("truncates to the requested display width", () => {
		const ui = uiWith({ NO_COLOR: "", LANG: "C" });
		expect(ui.truncate("abcdef", 10)).toBe("abcdef");
		expect(displayWidth(ui.truncate("abcdefghij", 5))).toBe(5);
		expect(ui.truncate("abcdefghij", 5)).toBe("ab...");
		expect(ui.truncate("abcdef", 0)).toBe("");
	});

	test("uses a unicode ellipsis when supported", () => {
		const ui = uiWith({ TERM: "xterm-256color" });
		expect(ui.truncate("abcdefghij", 5)).toBe("abcd…");
	});

	test("never emits a partial escape sequence", () => {
		const ui = uiWith({ FORCE_COLOR: "3" });
		const styled = `${ui.danger("abcdefgh")}${ui.accent("ijklmnop")}`;
		for (let width = 1; width <= 20; width += 1) {
			const out = ui.truncate(styled, width);
			expect(displayWidth(out)).toBeLessThanOrEqual(width);
			let index = 0;
			let sawEsc = false;
			while (index < out.length) {
				if (out.charCodeAt(index) === 0x1b) {
					sawEsc = true;
					let end = index + 2;
					let terminated = false;
					while (end < out.length) {
						const code = out.charCodeAt(end);
						if (code >= 0x40 && code <= 0x7e) {
							terminated = true;
							break;
						}
						end += 1;
					}
					expect(out.charCodeAt(index + 1)).toBe(0x5b);
					expect(terminated).toBe(true);
					index = end + 1;
					continue;
				}
				index += 1;
			}
			if (sawEsc && out !== styled) {
				expect(out.endsWith(`${ESC}[0m`)).toBe(true);
			}
		}
	});
});

describe("message formatting", () => {
	test("single line, no dwiw label except on errors", () => {
		const ui = uiWith({ NO_COLOR: "", LANG: "C" });
		expect(ui.formatWarning("review this command before running.")).toBe(
			"! review this command before running.",
		);
		expect(ui.formatNote("using cached plan")).toBe("- using cached plan");
		expect(ui.formatError("brain unavailable")).toBe(
			"x dwiw: brain unavailable",
		);
		for (const line of [
			ui.formatWarning("a"),
			ui.formatNote("a"),
			ui.formatError("a"),
		]) {
			expect(line).not.toContain("\n");
		}
	});
});

describe("activity surface", () => {
	const plain = uiWith({ NO_COLOR: "", LANG: "C" });
	const colored = uiWith({ FORCE_COLOR: "3", LANG: "C" });

	test("reason renders nothing when absent or empty", () => {
		expect(plain.formatReason(undefined)).toBe("");
		expect(plain.formatReason("")).toBe("");
		expect(plain.formatReason("   ")).toBe("");
		expect(colored.formatReason("")).toBe("");
	});

	test("reason is subordinate, single line, indented", () => {
		expect(plain.formatReason("safer than rm -rf")).toBe(
			"  - safer than rm -rf",
		);
		expect(plain.formatReason("x")).not.toContain("\n");
		expect(stripAnsi(colored.formatReason("safer than rm -rf"))).toBe(
			plain.formatReason("safer than rm -rf"),
		);
		expect(colored.formatReason("x")).not.toBe(plain.formatReason("x"));
		expect(colored.formatReason("x")).not.toContain("\n");
	});

	test("proposal, destructive proposal and echo are distinct and minimal", () => {
		expect(plain.formatProposal("ls -la")).toBe("> ls -la");
		expect(plain.formatDestructiveProposal("rm -rf /")).toBe("! rm -rf /");
		expect(plain.formatCommandEcho("ls -la")).toBe("$ ls -la");
		expect(plain.formatProposal("ls")).not.toBe(plain.formatCommandEcho("ls"));
		expect(plain.formatProposal("ls")).not.toBe(
			plain.formatDestructiveProposal("ls"),
		);
	});

	test("tool activity uses semantic human steps instead of command echoes", () => {
		expect(
			plain.formatActivity({ action: "read", target: "package.json" }),
		).toBe("* read_file  package.json");
		expect(
			plain.formatActivity({ action: "search", target: "BrainEvent" }),
		).toBe("* search_text  BrainEvent");
		expect(
			plain.formatActivity({
				action: "tool",
				tool: "repository metadata",
				target: "origin",
			}),
		).toBe("* repository metadata  origin");
		for (const activity of [
			plain.formatActivity({ action: "edit", target: "src/ui.ts" }),
			plain.formatActivity({ action: "run", target: "tests" }),
			plain.formatActivity({ action: "inspect", target: "manifest" }),
		]) {
			expect(activity.startsWith("$ ")).toBe(false);
			expect(activity.startsWith("> ")).toBe(false);
			expect(activity).not.toContain("\n");
		}
	});

	test("tool activity collapses untrusted detail to one line", () => {
		expect(
			plain.formatActivity({ action: "read", target: "one\n two\tthree" }),
		).toBe("* read_file  one two three");
	});

	test("steps are single line with a stable width gutter", () => {
		const states = ["pending", "active", "done", "failed"] as const;
		const widths = new Set<number>();
		for (const state of states) {
			const line = plain.formatStep({ label: "resolve", state });
			expect(line).not.toContain("\n");
			widths.add(displayWidth(line));
			expect(
				displayWidth(colored.formatStep({ label: "resolve", state })),
			).toBe(displayWidth(line));
		}
		expect(widths.size).toBe(1);
		expect(
			plain.formatStep({ label: "resolve", detail: "3 files", state: "done" }),
		).toBe("+ resolve 3 files");
	});

	test("step block is line-count aware", () => {
		const block = plain.renderStepBlock([
			{ label: "one", state: "done" },
			{ label: "two", state: "active" },
		]);
		expect(block.lines).toBe(2);
		expect(block.text.split("\n").length - 1).toBe(2);
		expect(plain.renderStepBlock([]).lines).toBe(0);
	});

	test("redraw uses only relative cursor movement", () => {
		const one = { label: "one", state: "done" } as const;
		const two = { label: "two", state: "active" } as const;
		const steps = [one, two];
		const single = plain.redrawStepBlock([one], 1);
		expect(single.text.startsWith(`${ESC}[1A`)).toBe(true);
		expect(single.lines).toBe(1);
		const many = plain.redrawStepBlock(steps, 2);
		expect(many.text.startsWith(`${ESC}[2A`)).toBe(true);
		const shrunk = plain.redrawStepBlock([one], 3);
		expect(shrunk.text).toContain(`${ESC}[2A`);
		const first = plain.redrawStepBlock(steps, 0);
		expect(first.text.startsWith(`\r${ESC}[K`)).toBe(true);
		for (const text of [single.text, many.text, shrunk.text, first.text]) {
			expect(text).not.toContain("?1049");
			expect(text).not.toContain(`${ESC}[2J`);
			expect(text).not.toContain(`${ESC}[H`);
			for (let index = 0; index < text.length; index += 1) {
				if (text.charCodeAt(index) !== 0x1b) continue;
				let end = index + 2;
				while (end < text.length) {
					const code = text.charCodeAt(end);
					if (code >= 0x40 && code <= 0x7e) break;
					end += 1;
				}
				expect(["A", "B", "K"].includes(text[end] ?? "")).toBe(true);
			}
		}
	});

	test("picker is one line and marks selection without color", () => {
		const options = ["run as command", "ask dwiw"];
		const zero = plain.formatPicker(options, 0);
		const one = plain.formatPicker(options, 1);
		expect(zero).not.toContain("\n");
		expect(one).not.toContain("\n");
		expect(zero).not.toBe(one);
		expect(zero).toBe(plain.formatPickerPlain(options, 0));
		expect(zero.indexOf(">")).toBeLessThan(zero.indexOf("run as command"));
		expect(one.indexOf(">")).toBeGreaterThan(one.indexOf("run as command"));
		const styled = colored.formatPicker(options, 0);
		expect(styled).not.toBe(colored.formatPicker(options, 1));
		expect(stripAnsi(styled)).toBe(colored.formatPickerPlain(options, 0));
		expect(displayWidth(styled)).toBe(
			displayWidth(colored.formatPicker(options, 1)),
		);
	});
});
