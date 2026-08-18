import { closeSync, read, writeSync } from "node:fs";
import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { createBrainClient } from "./brain-client";
import { loadConfig, needsConfirm, proposalAction } from "./config";
import BASH_INTEGRATION from "./integration.bash" with { type: "text" };
import FISH_INTEGRATION from "./integration.fish" with { type: "text" };
import ZSH_INTEGRATION from "./integration.zsh" with { type: "text" };
import { type IpcConn, type IpcRequest, serveIpc } from "./ipc";
import { buildContext, loadPlugins } from "./plugins";
import { openPty } from "./pty";
import { createResolutionTable } from "./resolution";
import { routeLine } from "./router";
import {
	formatError,
	formatNote,
	formatReason,
	formatWarning,
	stripAnsi,
} from "./ui";

export type ShellName = "fish" | "zsh" | "bash";

export const SUPPORTED_SHELLS: readonly ShellName[] = ["fish", "zsh", "bash"];

export const ASK_TIMEOUT_MS = Number(Bun.env.DWIW_TIMEOUT_MS) || 12000;

const INTEGRATIONS: Record<ShellName, { file: string; source: string }> = {
	fish: { file: "integration.fish", source: FISH_INTEGRATION },
	zsh: { file: "integration.zsh", source: ZSH_INTEGRATION },
	bash: { file: "integration.bash", source: BASH_INTEGRATION },
};

export function isSupportedShell(shellName: string): shellName is ShellName {
	return (SUPPORTED_SHELLS as readonly string[]).includes(shellName);
}

export function integrationFor(shellName: string) {
	return isSupportedShell(shellName) ? INTEGRATIONS[shellName] : undefined;
}

export function shQuote(value: string) {
	return `'${value.split("'").join(`'\\''`)}'`;
}

export function buildZdotdirFiles(): Record<string, string> {
	const home = `\${DWIW_REAL_ZDOTDIR:-$HOME}`;
	const restore = [
		'if [[ -n "$DWIW_REAL_ZDOTDIR" ]]; then',
		'\tZDOTDIR="$DWIW_REAL_ZDOTDIR"',
		"else",
		"\tunset ZDOTDIR",
		"fi",
	].join("\n");
	const sourceUser = (file: string) =>
		`[[ -f "${home}/${file}" ]] && source "${home}/${file}"`;
	return {
		".zshenv": `${sourceUser(".zshenv")}\ntrue\n`,
		".zprofile": `${sourceUser(".zprofile")}\ntrue\n`,
		".zshrc": [
			'if [[ -n "$ZDOTDIR" && "$HISTFILE" == "$ZDOTDIR"/* ]]; then',
			`\tHISTFILE="${home}/.zsh_history"`,
			"fi",
			sourceUser(".zshrc"),
			restore,
			'[[ -n "$DWIW_INTEGRATION" && -f "$DWIW_INTEGRATION" ]] && source "$DWIW_INTEGRATION"',
			"true",
			"",
		].join("\n"),
	};
}

export function buildBashRcFile() {
	return [
		'if [ -f "$HOME/.bashrc" ]; then',
		'\t. "$HOME/.bashrc"',
		"fi",
		'if [ -n "$DWIW_INTEGRATION" ] && [ -f "$DWIW_INTEGRATION" ]; then',
		'\t. "$DWIW_INTEGRATION"',
		"fi",
		"true",
		"",
	].join("\n");
}

export function buildShellLaunch(
	shellName: string,
	platform: string,
	shell: string,
	integrationPath: string,
): { argv: string[]; env: Record<string, string> } {
	const dir = dirname(integrationPath);
	let parts = [shell];
	let env: Record<string, string> = {};
	if (shellName === "fish") {
		parts = [shell, "--init-command", `source '${integrationPath}'`];
	} else if (shellName === "zsh") {
		parts = [shell];
		env = {
			ZDOTDIR: join(dir, "zdotdir"),
			DWIW_INTEGRATION: integrationPath,
		};
	} else if (shellName === "bash") {
		parts = [shell, "--rcfile", join(dir, "bashrc"), "-i"];
		env = { DWIW_INTEGRATION: integrationPath };
	}
	const argv =
		platform === "linux"
			? ["script", "-qfc", parts.map(shQuote).join(" "), "/dev/null"]
			: ["script", "-q", "/dev/null", ...parts];
	return { argv, env };
}

export async function runOverlay() {
	const shell = Bun.env.SHELL ?? "/bin/sh";
	const shellName = basename(shell);
	if (!Bun.which("script")) {
		console.error(
			"dwiw: the 'script' command is required to wrap your shell but was not found.",
		);
		process.exit(1);
	}
	if (!isSupportedShell(shellName)) {
		console.error(
			`dwiw: only ${SUPPORTED_SHELLS.join(", ")} are supported right now (your shell is ${shellName}). Starting a plain wrapped shell without AI routing.`,
		);
	}

	const dwiwDir = join(Bun.env.HOME ?? ".", ".dwiw");
	await mkdir(dwiwDir, { recursive: true });
	const integration = integrationFor(shellName) ?? INTEGRATIONS.fish;
	const integrationPath = join(dwiwDir, integration.file);
	await writeFile(integrationPath, integration.source);
	if (shellName === "zsh") {
		const zdotdir = join(dwiwDir, "zdotdir");
		await mkdir(zdotdir, { recursive: true });
		for (const [name, body] of Object.entries(buildZdotdirFiles()))
			await writeFile(join(zdotdir, name), body);
	}
	if (shellName === "bash")
		await writeFile(join(dwiwDir, "bashrc"), buildBashRcFile());
	const sockPath = join(dwiwDir, `sock-${process.pid}.sock`);
	try {
		const { unlinkSync } = await import("node:fs");
		unlinkSync(sockPath);
	} catch {}
	await sweepStaleSockets(dwiwDir);

	const table = await createResolutionTable();
	const config = await loadConfig();
	const brain = createBrainClient({
		provider: config.provider,
		model: config.model,
	});
	const plugins = await loadPlugins(config.plugins);
	const history: string[] = [];
	const conversation: { role: "user" | "assistant"; text: string }[] = [];
	let lastOutput = "";
	let lastExitCode: number | undefined;
	let capturingOutput = false;

	// The router and brain live here; the in-shell binding asks over the socket.
	async function handleAsk(req: { line: string; cwd: string }, conn: IpcConn) {
		const decision = routeLine(req.line, table, false);
		const message = decision.kind === "intent" ? decision.line : req.line;
		const context = await buildContext(
			{
				shell: shellName,
				cwd: req.cwd,
				history,
				lastOutput,
				lastExitCode,
				conversation,
			},
			plugins,
		);
		const request = {
			type: "prompt" as const,
			message,
			context,
		};
		await Promise.all(
			plugins.map((plugin) =>
				plugin.observeShellEvent?.({ type: "command", value: message }),
			),
		);
		let proposal: string | undefined;
		let rawProposal: string | undefined;
		let why: string | undefined;
		let chatText = "";
		let failed = false;
		let settled = false;
		const startedAt = Date.now();
		const eventLog: string[] = [];
		const debug = (note: string) => {
			if (!Bun.env.DWIW_DEBUG) return;
			void writeFile(
				join(dwiwDir, "debug.log"),
				`${new Date().toISOString()} ${note}\n`,
				{ flag: "a" },
			).catch(() => {});
		};
		const finalize = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			debug(
				`ask "${message}" ms=${Date.now() - startedAt} events=[${eventLog.join(",")}] proposal=${JSON.stringify(proposal)} chatLen=${chatText.length}`,
			);
			conversation.push({ role: "user", text: message });
			if (proposal?.trim()) {
				conversation.push({ role: "assistant", text: `proposed: ${proposal}` });
				const guard = needsConfirm(proposal, config);
				const reason = formatReason(why);
				if (reason) conn.send({ out: `${reason}\n` });
				if (guard)
					conn.send({
						out: `${formatWarning("review this command before running")}\n`,
					});
				conn.send({
					result: {
						action: proposalAction(proposal, config),
						command: proposal,
					},
				});
			} else if (chatText.trim()) {
				conversation.push({ role: "assistant", text: chatText.trim() });
				if (!chatText.endsWith("\n")) conn.send({ out: "\n" });
				conn.send({ result: { action: "chat" } });
			} else if (!failed) {
				conn.send({
					out: `${formatNote("nothing came back — try rephrasing, or run 'dwiw login' if this keeps happening")}\n`,
				});
				conn.send({ result: { action: "chat" } });
			}
			conn.close();
		};
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			debug(`ask "${message}" TIMEOUT events=[${eventLog.join(",")}]`);
			conn.send({ out: `${formatNote("that took too long; try again")}\n` });
			conn.send({ result: { action: "chat" } });
			conn.close();
		}, ASK_TIMEOUT_MS);
		try {
			await brain.ask(request, async (event) => {
				if (settled) return;
				eventLog.push(event.type);
				if (event.type === "text") {
					chatText += event.text;
					conn.send({ out: event.text });
				}
				if (event.type === "proposal") {
					rawProposal = event.command;
					why = event.explanation;
				}
				if (event.type === "error") {
					failed = true;
					conn.send({ out: `${formatError(event.message)}\n` });
				}
			});
			if (rawProposal) proposal = await applyPostProcess(rawProposal, plugins);
			finalize();
		} catch (error) {
			if (!settled) {
				debug(`ask "${message}" THREW ${String(error)}`);
				conn.send({
					out: `${formatError(error instanceof Error ? error.message : String(error))}\n`,
				});
				settled = true;
				clearTimeout(timer);
				conn.send({ result: { action: "chat" } });
				conn.close();
			}
		}
	}

	const server = serveIpc(sockPath, (request: IpcRequest, conn) => {
		if (request.op === "route") {
			const decision = routeLine(request.line, table, false);
			if (decision.kind === "intent" || decision.kind === "command")
				history.push(decision.line);
			const kind = decision.kind === "passthrough" ? "command" : decision.kind;
			conn.send({ kind, line: decision.line });
			conn.close();
			return;
		}
		if (request.op === "ask") {
			void handleAsk(request, conn);
			return;
		}
	});

	const { master, slave } = openPty(
		process.stdout.rows ?? 24,
		process.stdout.columns ?? 80,
	);
	// Run the shell under `script` so it gets a real *controlling* terminal
	// (setsid + login_tty): job control, tcsetpgrp, and multiplexers like
	// herdr/tmux all need this. We hand `script` the pty slave — a genuine tty,
	// so its tcgetattr succeeds where a pipe failed — and drive the master end.
	// Load the integration via fish's --init-command so the Enter binding is
	// installed *before* the first prompt and without echoing a visible `source`
	// line. Non-fish shells just get a plain wrapped shell.
	const launch = buildShellLaunch(
		shellName,
		process.platform,
		shell,
		integrationPath,
	);
	const child = Bun.spawn(launch.argv, {
		cwd: process.cwd(),
		env: {
			...process.env,
			TERM: process.env.TERM ?? "xterm-256color",
			DWIW_SOCK: sockPath,
			DWIW_EXEC: process.execPath,
			DWIW_SCRIPT: Bun.argv[1]?.endsWith(".ts") ? resolve(Bun.argv[1]) : "",
			DWIW_REAL_ZDOTDIR: process.env.ZDOTDIR ?? "",
			...launch.env,
		},
		stdin: slave,
		stdout: slave,
		stderr: slave,
	});
	closeSync(slave);
	const writeChild = (data: string | Buffer) => {
		if (typeof data === "string") writeSync(master, data);
		else writeSync(master, data);
	};

	let cleaned = false;
	const cleanup = () => {
		if (cleaned) return;
		cleaned = true;
		try {
			process.stdin.setRawMode?.(false);
		} catch {}
		brain.close();
		server.stop();
		try {
			const { unlinkSync } = require("node:fs");
			unlinkSync(sockPath);
		} catch {}
		child.kill();
		try {
			closeSync(master);
		} catch {}
	};
	child.exited.then(() => {
		cleanup();
		process.exit(0);
	});
	process.on("exit", cleanup);
	process.on("SIGINT", () => {
		cleanup();
		process.exit(0);
	});

	process.stdin.setRawMode?.(true);
	process.stdin.resume();

	// Mirror the pty master to stdout, stripping the OSC 133 prompt markers our
	// fish integration emits while recording the prompt state and exit codes.
	const readBuffer = Buffer.alloc(65536);
	const onMaster = (err: Error | null, bytes: number) => {
		if (err || bytes <= 0) {
			cleanup();
			process.exit(0);
			return;
		}
		const data = readBuffer.toString("utf8", 0, bytes);
		const marker = osc133Marker();
		let offset = 0;
		let match = marker.exec(data);
		while (match) {
			if (capturingOutput && match.index > offset)
				lastOutput = (
					lastOutput +
					stripAnsi(data.slice(offset, match.index)).replace(/\r/g, "")
				).slice(-12000);
			if (match[1] === "C") {
				lastOutput = "";
				capturingOutput = true;
			}
			if (match[1] === "D" && match[2])
				lastExitCode = Number(match[2].slice(1));
			if (match[1] === "D") capturingOutput = false;
			offset = match.index + match[0].length;
			match = marker.exec(data);
		}
		if (capturingOutput && offset < data.length)
			lastOutput = (
				lastOutput + stripAnsi(data.slice(offset)).replace(/\r/g, "")
			).slice(-12000);
		const cleanedData = data.replace(osc133Marker(), "");
		process.stdout.write(cleanedData);
		read(master, readBuffer, 0, readBuffer.length, null, onMaster);
	};
	read(master, readBuffer, 0, readBuffer.length, null, onMaster);

	process.stdin.on("data", (chunk: Buffer) => {
		writeChild(chunk);
	});
}

export function socketPid(name: string) {
	const match = /^sock-(\d+)\.sock$/.exec(name);
	if (!match?.[1]) return undefined;
	const pid = Number(match[1]);
	return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

export function pidIsAlive(pid: number, kill = process.kill) {
	try {
		kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "EPERM";
	}
}

async function sweepStaleSockets(dir: string) {
	let entries: string[];
	try {
		entries = await readdir(dir);
	} catch {
		return;
	}
	await Promise.all(
		entries.map(async (entry) => {
			const pid = socketPid(entry);
			if (pid === undefined || pid === process.pid || pidIsAlive(pid)) return;
			try {
				await unlink(join(dir, entry));
			} catch {}
		}),
	);
}

function osc133Marker() {
	const esc = String.fromCharCode(27);
	const bel = String.fromCharCode(7);
	return new RegExp(
		`${esc}\\]133;([A-D])(;[^${bel}${esc}]*)?(?:${bel}|${esc}\\\\)`,
		"g",
	);
}

async function applyPostProcess(
	command: string,
	plugins: Awaited<ReturnType<typeof loadPlugins>>,
) {
	let next = command;
	for (const plugin of plugins)
		next = (await plugin.postProcessProposal?.(next)) ?? next;
	return next;
}
