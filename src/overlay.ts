import { closeSync, read, writeSync } from "node:fs";
import { chmod, mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { createBrainClient } from "./brain-client";
import { loadConfig, needsConfirm, proposalAction } from "./config";
import BASH_INTEGRATION from "./integration.bash" with { type: "text" };
import FISH_INTEGRATION from "./integration.fish" with { type: "text" };
import ZSH_INTEGRATION from "./integration.zsh" with { type: "text" };
import { type IpcConn, type IpcRequest, serveIpc } from "./ipc";
import { buildContext, loadPlugins } from "./plugins";
import { openPty, openTtyPath, readPtySize, resizePty } from "./pty";
import { createResolutionTable } from "./resolution";
import { routeLine } from "./router";
import {
	formatActivity,
	formatError,
	formatNote,
	formatReason,
	formatWarning,
	stripAnsi,
} from "./ui";

export type ShellName = "fish" | "zsh" | "bash";

export const SUPPORTED_SHELLS: readonly ShellName[] = ["fish", "zsh", "bash"];

export const ASK_TIMEOUT_MS = Number(Bun.env.DWIW_TIMEOUT_MS) || 90000;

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
	shell: string,
	integrationPath: string,
): { argv: string[]; env: Record<string, string> } {
	const dir = dirname(integrationPath);
	let argv = [shell];
	let env: Record<string, string> = {};
	if (shellName === "fish") {
		argv = [shell, "--init-command", `source ${shQuote(integrationPath)}`];
	} else if (shellName === "zsh") {
		argv = [shell];
		env = {
			ZDOTDIR: join(dir, "zdotdir"),
			DWIW_INTEGRATION: integrationPath,
		};
	} else if (shellName === "bash") {
		argv = [shell, "--rcfile", join(dir, "bashrc"), "-i"];
		env = { DWIW_INTEGRATION: integrationPath };
	}
	return { argv, env };
}

// macOS only makes a tty the controlling terminal on an explicit TIOCSCTTY,
// which posix_spawn cannot issue, so the shell has to be wrapped in something
// that calls login_tty() or it comes up with no controlling terminal at all:
// "No TTY for interactive shell (tcgetpgrp failed)".
export function wrapWithScript(argv: string[], platform: string): string[] {
	return platform === "linux"
		? ["script", "-qfc", argv.map(shQuote).join(" "), "/dev/null"]
		: ["script", "-q", "/dev/null", ...argv];
}

// `script` runs the shell on a pty of its own, so a resize has to be applied to
// that inner tty. It is found by looking at what terminal script's child ended
// up on rather than by guessing a device name.
export function findInnerTtyPath(
	scriptPid: number,
	run: (cmd: string[]) => string = (cmd) =>
		Bun.spawnSync(cmd).stdout.toString(),
): string | undefined {
	const kids = run(["pgrep", "-P", String(scriptPid)])
		.trim()
		.split("\n")
		.filter(Boolean);
	for (const kid of kids) {
		const tty = run(["ps", "-o", "tty=", "-p", kid]).trim();
		if (tty && tty !== "??" && tty !== "?" && tty !== "-") return `/dev/${tty}`;
	}
	return undefined;
}

// A marker split across two reads would otherwise leak half an escape to the
// screen and desync the capture state machine, so a trailing partial marker is
// held back until the next read completes it.
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const OSC_PREFIX = `${ESC}]133;`;
const MAX_PENDING_MARKER = 32;

export function splitPendingMarker(text: string): {
	body: string;
	carry: string;
} {
	const idx = text.lastIndexOf(ESC);
	if (idx < 0) return { body: text, carry: "" };
	const tail = text.slice(idx);
	if (tail.length > MAX_PENDING_MARKER) return { body: text, carry: "" };
	const shared = Math.min(tail.length, OSC_PREFIX.length);
	if (tail.slice(0, shared) !== OSC_PREFIX.slice(0, shared))
		return { body: text, carry: "" };
	const body = tail.slice(1);
	if (body.includes(BEL) || body.includes(`${ESC}\\`))
		return { body: text, carry: "" };
	return { body: text.slice(0, idx), carry: tail };
}

export async function runOverlay() {
	const shell = Bun.env.SHELL ?? "/bin/sh";
	const shellName = basename(shell);
	// Without a real terminal on both ends there is nothing to overlay, and the
	// caller is almost always a non-interactive harness (Raycast, an editor
	// task, a script) whose command must be allowed to run instead.
	if (!Bun.which("script")) {
		console.error(
			"dwiw: the 'script' command is required to wrap your shell but was not found.",
		);
		process.exit(1);
	}
	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		console.error(
			"dwiw: needs an interactive terminal; not starting the overlay.",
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
	const brain = createBrainClient();
	const plugins = await loadPlugins(config.plugins);
	const history: string[] = [];
	const conversation: { role: "user" | "assistant"; text: string }[] = [];
	let lastOutput = "";
	let lastExitCode: number | undefined;
	let capturingOutput = false;

	// The router and brain live here; the in-shell binding asks over the socket.
	async function handleAsk(
		req: Extract<IpcRequest, { op: "ask" }>,
		conn: IpcConn,
	) {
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
			if (conversation.length > 2)
				conversation.splice(0, conversation.length - 2);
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
			const { provider, model, speed, modelCatalog } = await loadConfig();
			const apiKey =
				req.apiAuth?.provider === provider ? req.apiAuth.apiKey : undefined;
			await brain.ask(
				request,
				async (event) => {
					if (settled) return;
					eventLog.push(event.type);
					if (event.type === "text") {
						chatText += event.text;
						conn.send({ out: event.text });
					}
					if (event.type === "narration") {
						const narration = event.text.trim();
						if (narration) conn.send({ out: `${narration}\n` });
					}
					if (event.type === "activity") {
						conn.send({ out: `${formatActivity(event)}\n` });
					}
					if (event.type === "proposal") {
						rawProposal = event.command;
						why = event.explanation;
					}
					if (event.type === "error") {
						failed = true;
						conn.send({ out: `${formatError(event.message)}\n` });
					}
				},
				{ provider, model, speed, modelCatalog, apiKey },
			);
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
	await chmod(sockPath, 0o600);

	const { master, slave } = openPty(
		process.stdout.rows ?? 24,
		process.stdout.columns ?? 80,
	);
	// Run the shell under `script` so it gets a real *controlling* terminal
	// (setsid + login_tty): job control, tcsetpgrp, and multiplexers like
	// herdr/tmux all need this. We hand `script` the pty slave — a genuine tty,
	// so its tcgetattr succeeds where a pipe failed — and drive the master end.
	// `script` allocates a second pty of its own and forwards no window-size
	// change into it, so resizes are applied to that inner tty directly.
	// Load the integration via fish's --init-command so the Enter binding is
	// installed *before* the first prompt and without echoing a visible `source`
	// line. Non-fish shells just get a plain wrapped shell.
	const launch = buildShellLaunch(shellName, shell, integrationPath);
	const child = Bun.spawn(wrapWithScript(launch.argv, process.platform), {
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
	const childPid = child.pid;
	closeSync(slave);

	// writeSync can write short or fail with EAGAIN on a busy pty; dropping the
	// remainder silently lost keystrokes under fast paste, so the tail is queued
	// and retried instead.
	let pendingWrites: Buffer[] = [];
	let writeScheduled = false;
	const scheduleFlush = () => {
		if (writeScheduled) return;
		writeScheduled = true;
		setTimeout(() => {
			writeScheduled = false;
			flushWrites();
		}, 4);
	};
	const flushWrites = () => {
		while (pendingWrites.length > 0) {
			const buf = pendingWrites[0];
			if (!buf) {
				pendingWrites.shift();
				continue;
			}
			let written = 0;
			try {
				written = writeSync(master, buf, 0, buf.length);
			} catch (error) {
				const code = (error as NodeJS.ErrnoException)?.code;
				if (code === "EAGAIN" || code === "EWOULDBLOCK" || code === "EINTR") {
					scheduleFlush();
					return;
				}
				pendingWrites = [];
				return;
			}
			if (written < buf.length) {
				pendingWrites[0] = buf.subarray(written);
				scheduleFlush();
				return;
			}
			pendingWrites.shift();
		}
	};
	const writeChild = (data: string | Buffer) => {
		pendingWrites.push(
			typeof data === "string" ? Buffer.from(data, "utf8") : data,
		);
		flushWrites();
	};

	let sizePoll: ReturnType<typeof setInterval> | undefined;
	let innerTtyFd: number | undefined;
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
		if (sizePoll) clearInterval(sizePoll);
		// An interactive shell ignores SIGTERM, which is why killing the overlay
		// used to leave the shell running with no parent. SIGHUP is what a
		// terminal sends when it goes away, and closing the master hangs up the
		// line for anything that outlived it.
		try {
			process.kill(childPid, "SIGHUP");
		} catch {}
		try {
			closeSync(master);
		} catch {}
		if (innerTtyFd !== undefined) {
			try {
				closeSync(innerTtyFd);
			} catch {}
		}
	};
	child.exited.then(() => {
		cleanup();
		process.exit(0);
	});
	process.on("exit", cleanup);
	// SIGTERM and SIGHUP used to bypass cleanup entirely, which orphaned the
	// wrapped shell and left its socket behind every time the overlay was killed
	// rather than exited.
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
		process.on(signal, () => {
			cleanup();
			process.exit(0);
		});

	// A resize only reaches the shell if the pty is told about it; without this
	// every TUI inside kept drawing at the size the overlay started with.
	// process.stdout.rows is refreshed only when the signal is handled, so it is
	// read inside the handler rather than cached. A slow poll backs the signal
	// up and switches itself off the moment a real SIGWINCH arrives, so the
	// common case costs nothing.
	let lastRows = process.stdout.rows ?? 24;
	let lastCols = process.stdout.columns ?? 80;
	const innerTty = () => {
		if (innerTtyFd === undefined) {
			const path = findInnerTtyPath(childPid);
			if (path) innerTtyFd = openTtyPath(path);
		}
		return innerTtyFd;
	};
	const applySize = (rows: number, cols: number) => {
		if (rows === lastRows && cols === lastCols) return;
		const target = innerTty();
		if (target === undefined) return;
		lastRows = rows;
		lastCols = cols;
		resizePty(target, rows, cols);
	};
	process.on("SIGWINCH", () => {
		if (sizePoll) {
			clearInterval(sizePoll);
			sizePoll = undefined;
		}
		applySize(process.stdout.rows ?? 24, process.stdout.columns ?? 80);
	});
	sizePoll = setInterval(() => {
		try {
			const size = readPtySize(0);
			applySize(size.rows, size.cols);
		} catch {}
	}, 2000);

	process.stdin.setRawMode?.(true);
	process.stdin.resume();

	// Mirror the pty master to stdout, stripping the OSC 133 prompt markers our
	// fish integration emits while recording the prompt state and exit codes.
	const readBuffer = Buffer.alloc(65536);
	// Decoding per read turned any multi-byte character straddling the 64KB
	// boundary into replacement characters, which is what corrupted box-drawing
	// and powerline glyphs in TUIs; StringDecoder carries the partial sequence.
	const decoder = new StringDecoder("utf8");
	let carry = "";
	let altScreen = false;
	const onMaster = (err: Error | null, bytes: number) => {
		if (err || bytes <= 0) {
			cleanup();
			process.exit(0);
			return;
		}
		const pending = splitPendingMarker(
			carry + decoder.write(readBuffer.subarray(0, bytes)),
		);
		carry = pending.carry;
		const data = pending.body;
		if (!data) {
			read(master, readBuffer, 0, readBuffer.length, null, onMaster);
			return;
		}
		// A full-screen app repaints constantly and none of it is command
		// output, so capture pauses while the alternate screen is active rather
		// than feeding megabytes of redraw noise to the model as context.
		const entered = data.lastIndexOf(`${ESC}[?1049h`);
		const left = data.lastIndexOf(`${ESC}[?1049l`);
		if (entered >= 0 || left >= 0) altScreen = entered > left;
		const recording = capturingOutput && !altScreen;
		const marker = osc133Marker();
		let offset = 0;
		let match = marker.exec(data);
		while (match) {
			if (recording && match.index > offset)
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
		if (recording && capturingOutput && offset < data.length)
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
