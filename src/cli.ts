#!/usr/bin/env bun
const command = Bun.argv[2];

if (command === "brain-rpc") {
	await import("./brain-rpc");
	process.exit(0);
}
if (command === "login") {
	const { runLogin } = await import("./auth");
	await runLogin();
	process.exit(process.exitCode ?? 0);
}
if (command === "logout") {
	const { runLogout } = await import("./auth");
	await runLogout();
	process.exit(0);
}
if (command === "setup") {
	const completed = await runSetup(true);
	process.exit(completed ? 0 : 1);
}
if (command === "model" || command === "models") {
	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		console.error("dwiw model needs an interactive terminal.");
		process.exit(1);
	}
	const [{ loadConfig, saveConfig }, { runModelPicker }] = await Promise.all([
		import("./config"),
		import("./model-picker"),
	]);
	try {
		const selection = await runModelPicker(await loadConfig());
		if (selection) {
			const { provider, model, speed, catalogModel } = selection;
			await saveConfig({
				provider,
				model,
				speed,
				modelCatalog: { ...catalogModel, provider },
			});
			console.log(`dwiw: using ${model} (${provider}, ${speed})`);
		}
	} catch (error) {
		console.error(
			`dwiw: model selection failed (${error instanceof Error ? error.message : String(error)})`,
		);
		process.exitCode = 1;
	}
	process.exit(process.exitCode ?? 0);
}
if (command === "route" || command === "ask") {
	await runClient(command);
	process.exit(0);
}
if (command === "--version" || command === "-v" || command === "version") {
	const { version } = await import("../package.json");
	console.log(version);
	process.exit(0);
}
if (command === "--help" || command === "-h") {
	console.log(
		[
			"dwiw — talk to your shell",
			"  dwiw          start the shell overlay",
			"  dwiw setup    configure proposal behavior and model provider",
			"  dwiw model    choose a model and speed for your connected providers",
			"  dwiw login    sign in to OpenAI Codex (OAuth)",
			"  dwiw logout   remove saved Codex credentials",
			"  dwiw version  print the installed version",
			"  inside the shell: !!text forces intent, ::command forces a command",
		].join("\n"),
	);
	process.exit(0);
}

const { isOnboardingNeeded } = await import("./config");
if (
	(await isOnboardingNeeded()) &&
	process.stdin.isTTY &&
	process.stdout.isTTY
) {
	const completed = await runSetup(false);
	if (!completed) process.exit(process.exitCode ?? 0);
}

const { runOverlay } = await import("./overlay");
await runOverlay();

async function runSetup(explicit: boolean) {
	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		if (explicit) console.error("dwiw setup needs an interactive terminal.");
		return false;
	}
	const [{ loadConfig, saveConfig }, { runOnboarding }] = await Promise.all([
		import("./config"),
		import("./onboarding"),
	]);
	const config = await loadConfig();
	try {
		const result = await runOnboarding({
			initialAutoRun: config.autoRun,
			initialProvider:
				config.provider === "openai-codex" ||
				config.provider === "anthropic" ||
				config.provider === "openai"
					? config.provider
					: null,
			onComplete: async (selection) => {
				if (selection.providerSetup === "codex-login") {
					process.stdin.resume();
					const { runLogin } = await import("./auth");
					await runLogin();
					if (process.exitCode && process.exitCode !== 0)
						throw new Error("Codex sign-in did not complete.");
				}
				await saveConfig({
					autoRun: selection.autoRun,
					provider: selection.provider ?? "",
					model: selection.provider === config.provider ? config.model : "",
					speed:
						selection.provider === config.provider ? config.speed : "standard",
					onboardingComplete: true,
				});
			},
		});
		return result !== null;
	} catch (error) {
		console.error(
			`dwiw: setup failed — ${error instanceof Error ? error.message : String(error)}`,
		);
		process.exitCode = 1;
		return false;
	}
}

async function runClient(op: "route" | "ask") {
	const sock = Bun.env.DWIW_SOCK;
	const args = Bun.argv.slice(3);
	const dashes = args.indexOf("--");
	const line = dashes >= 0 ? args.slice(dashes + 1).join(" ") : "";
	const cwdFlag = args.indexOf("--cwd");
	const cwd =
		cwdFlag >= 0 ? (args[cwdFlag + 1] ?? process.cwd()) : process.cwd();

	if (!sock) {
		// Fail safe: without a daemon, never break the shell — just run the line.
		if (op === "route") process.stdout.write(`command\n${line}`);
		process.exit(0);
	}

	const { ipcRequest } = await import("./ipc");
	try {
		if (op === "route") {
			let reply = { kind: "command", line };
			await ipcRequest(sock, { op: "route", line }, (message) => {
				if ("kind" in message) reply = message;
			});
			process.stdout.write(`${reply.kind}\n${reply.line}`);
			return;
		}
		if (op === "ask") {
			let action = "chat";
			let cmd = "";
			const { createSpinner, detectCapabilities } = await import("./ui");
			const caps = detectCapabilities({
				isTTY: Boolean(process.stderr.isTTY),
			});
			const spinner = createSpinner({
				label: "thinking",
				enabled: caps.animation,
			});
			spinner.start();
			try {
				const { loadConfig } = await import("./config");
				const { provider } = await loadConfig();
				const apiKey =
					provider === "openai"
						? Bun.env.OPENAI_API_KEY
						: provider === "anthropic"
							? Bun.env.ANTHROPIC_API_KEY
							: undefined;
				await ipcRequest(
					sock,
					{
						op: "ask",
						line,
						cwd,
						apiAuth: apiKey ? { provider, apiKey } : undefined,
					},
					(message) => {
						if ("out" in message) {
							spinner.stop();
							process.stderr.write(message.out);
						}
						if ("result" in message) {
							spinner.stop();
							action = message.result.action;
							cmd = message.result.command ?? "";
						}
					},
				);
			} finally {
				spinner.stop();
			}
			if (action === "edit") process.stdout.write(`EDIT\n${cmd}`);
			if (action === "run") process.stdout.write(`RUN\n${cmd}`);
			return;
		}
	} catch {
		if (op === "route") process.stdout.write(`command\n${line}`);
	}
}
