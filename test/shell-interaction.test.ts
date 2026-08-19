import { expect, test } from "bun:test";
import { closeSync, read, writeSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { integrationFor, type ShellName, shQuote } from "../src/overlay";
import { openPty } from "../src/pty";

function interactiveBash() {
	const path = Bun.which("bash");
	if (!path) return null;
	const version = Bun.spawnSync([path, "-c", 'printf %s "$BASH_VERSINFO"'], {
		stderr: "ignore",
		stdout: "pipe",
	}).stdout.toString();
	return Number.parseInt(version, 10) >= 4 ? path : null;
}

const shells: { name: ShellName; path: string | null }[] = [
	{ name: "fish", path: Bun.which("fish") },
	{ name: "zsh", path: Bun.which("zsh") },
	{ name: "bash", path: interactiveBash() },
];

async function waitForFile(path: string, timeout = 8000, detail = () => "") {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		if (await Bun.file(path).exists()) return;
		await Bun.sleep(25);
	}
	throw new Error(`timed out waiting for ${path}\n${detail()}`);
}

function launchArgs(name: ShellName, shell: string, dir: string) {
	const integration = join(dir, `integration.${name}`);
	let command: string[];
	if (name === "fish")
		command = [shell, "--init-command", `source '${integration}'`];
	else if (name === "zsh") command = [shell];
	else command = [shell, "--rcfile", join(dir, "bashrc"), "-i"];
	if (process.platform === "linux")
		return ["script", "-qfc", command.map(shQuote).join(" "), "/dev/null"];
	return ["script", "-q", "/dev/null", ...command];
}

for (const shell of shells) {
	test.skipIf(!shell.path)(
		`${shell.name} keeps a generated command editable until the next Enter`,
		async () => {
			const dir = await mkdtemp(join(tmpdir(), `dwiw-${shell.name}-`));
			const asked = join(dir, "asked");
			const executed = join(dir, "executed");
			const autoExecuted = join(dir, "auto-executed");
			const resolvedExecuted = join(dir, "resolved-executed");
			const routed = join(dir, "routed");
			const questionAsked = join(dir, "question-asked");
			const mock = join(dir, "mock");
			const integration = join(dir, `integration.${shell.name}`);
			await Bun.write(
				mock,
				`#!/bin/sh\nline=\nfor arg do line=$arg; done\nif [ "$1" = route ]; then\ntouch '${routed}'\ncase "$line" in\ntouch*) printf 'command\\n%s' "$line" ;;\n*) printf 'intent\\n%s' "$line" ;;\nesac\nelif [ "$1" = ask ]; then\ntouch '${asked}'\ncase "$line" in\nwhat*) touch '${questionAsked}'; printf 'DONE\\n' ;;\nauto*) printf 'RUN\\ntouch ${autoExecuted}' ;;\n*) printf 'EDIT\\ntouch ${executed}' ;;\nesac\nfi\n`,
			);
			await chmod(mock, 0o755);
			await Bun.write(
				integration,
				`${integrationFor(shell.name)?.source ?? ""}\n${
					shell.name === "fish"
						? `function dwiwfunc; touch ${resolvedExecuted}; end`
						: `dwiwfunc() { touch ${resolvedExecuted}; }`
				}\n`,
			);
			if (shell.name === "zsh") {
				await mkdir(join(dir, "zdotdir"));
				await Bun.write(
					join(dir, "zdotdir", ".zshrc"),
					`source '${integration}'\n`,
				);
			}
			if (shell.name === "bash")
				await Bun.write(join(dir, "bashrc"), `source '${integration}'\n`);

			const { master, slave } = openPty(24, 80);
			let reading = true;
			let output = "";
			const buffer = Buffer.alloc(65536);
			const drain = () => {
				read(master, buffer, 0, buffer.length, null, (error, bytes) => {
					if (!error && bytes > 0) {
						output = (output + buffer.toString("utf8", 0, bytes)).slice(-4000);
						if (reading) drain();
					}
				});
			};
			const proc = Bun.spawn(
				launchArgs(shell.name, shell.path as string, dir),
				{
					env: {
						...process.env,
						HOME: dir,
						TERM: "dumb",
						DWIW_EXEC: mock,
						DWIW_SCRIPT: "",
						DWIW_INTEGRATION: integration,
						ZDOTDIR: shell.name === "zsh" ? join(dir, "zdotdir") : "",
					},
					stdin: slave,
					stdout: slave,
					stderr: slave,
				},
			);
			closeSync(slave);
			drain();
			try {
				await Bun.sleep(shell.name === "fish" ? 2500 : 500);
				writeSync(master, "dwiwfunc\r");
				await waitForFile(resolvedExecuted, 8000, () => output);
				expect(await Bun.file(routed).exists()).toBe(false);
				await Bun.sleep(100);
				writeSync(master, "what does this repo do?\r");
				await waitForFile(questionAsked, 8000, () => output);
				await Bun.sleep(100);
				writeSync(master, "show me the files\r");
				await waitForFile(asked);
				await Bun.sleep(150);
				expect(await Bun.file(executed).exists()).toBe(false);
				writeSync(master, "\r");
				await waitForFile(executed);
				writeSync(master, "auto run this\r");
				await waitForFile(autoExecuted, 8000, () => output);
				writeSync(master, "exit\r");
			} finally {
				reading = false;
				proc.kill();
				closeSync(master);
				await rm(dir, { recursive: true, force: true });
			}
		},
		12000,
	);
}
