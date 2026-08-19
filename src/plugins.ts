import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ShellContext } from "./protocol";

export type DwiwPlugin = {
	name: string;
	injectContext?: (
		context: ShellContext,
	) =>
		| Promise<Record<string, unknown> | undefined>
		| Record<string, unknown>
		| undefined;
	observeShellEvent?: (event: {
		type: "command" | "output" | "exit";
		value: string;
	}) => void | Promise<void>;
	postProcessProposal?: (command: string) => string | Promise<string>;
};

export async function loadPlugins(paths: string[]): Promise<DwiwPlugin[]> {
	const plugins: DwiwPlugin[] = [shellContextPlugin(), memoryPlugin()];
	for (const path of paths) {
		const mod = await import(path);
		const plugin = mod.default ?? mod.plugin;
		if (plugin?.name) plugins.push(plugin);
	}
	return plugins;
}

export async function buildContext(
	context: ShellContext,
	plugins: DwiwPlugin[],
): Promise<ShellContext> {
	let memory: string[] = [];
	for (const plugin of plugins) {
		const value = await plugin.injectContext?.(context);
		if (value && Array.isArray((value as { facts?: unknown }).facts))
			memory = (value as { facts: string[] }).facts.map(redactSensitiveText);
	}
	return {
		shell: context.shell,
		cwd: context.cwd,
		history: context.history.slice(-20).map(redactSensitiveText),
		lastOutput: redactSensitiveText(context.lastOutput).slice(-8000),
		lastExitCode: context.lastExitCode,
		memory,
		conversation: (context.conversation ?? []).slice(-2).map((turn) => ({
			role: turn.role,
			text: redactSensitiveText(turn.text),
		})),
	};
}

function shellContextPlugin(): DwiwPlugin {
	return {
		name: "shell-context",
		injectContext(context) {
			return {
				cwd: context.cwd,
				history: context.history.slice(-20).map(redactSensitiveText),
				lastOutput: redactSensitiveText(context.lastOutput).slice(-8000),
				lastExitCode: context.lastExitCode,
			};
		},
	};
}

function memoryPlugin(): DwiwPlugin {
	const dir = join(Bun.env.HOME ?? ".", ".dwiw");
	const file = join(dir, "memory.json");
	return {
		name: "memory",
		async injectContext() {
			try {
				return JSON.parse(await readFile(file, "utf8"));
			} catch {
				return { facts: [] };
			}
		},
		async observeShellEvent(event) {
			const match = event.value.match(/^remember\s+(.+)/i);
			if (!match) return;
			await mkdir(dir, { recursive: true });
			let facts: string[] = [];
			try {
				facts = JSON.parse(await readFile(file, "utf8")).facts ?? [];
			} catch {}
			facts.push(match[1] ?? "");
			await writeFile(file, JSON.stringify({ facts }, null, 2));
		},
	};
}

export function redactSensitiveText(value: string) {
	return value
		.replace(
			/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/gi,
			"$1[redacted]@",
		)
		.replace(/(\b(?:bearer|basic)\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, "$1[redacted]")
		.replace(
			/(^|\s)(--(?:api[-_]?key|access[-_]?key|access[-_]?token|auth[-_]?token|client[-_]?secret|password|passwd|secret|token))(=|\s+)("[^"\r\n]*"|'[^'\r\n]*'|[^\s]+)/gim,
			"$1$2$3[redacted]",
		)
		.replace(
			/(\b[A-Z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD)[A-Z0-9_]*\s*=\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s]+)/gi,
			"$1[redacted]",
		)
		.replace(
			/(["']?(?:api[-_]?key|access[-_]?key|access[-_]?token|auth[-_]?token|client[-_]?secret|password|passwd|secret|token)["']?\s*:\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,}]+)/gi,
			"$1[redacted]",
		)
		.replace(
			/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
			"[redacted]",
		)
		.replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[redacted]")
		.replace(/\bAIza[A-Za-z0-9_-]{30,}\b/g, "[redacted]")
		.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[redacted]")
		.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[redacted]")
		.replace(/\bglpat-[A-Za-z0-9_-]{20,}\b/g, "[redacted]")
		.replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "[redacted]")
		.replace(/\bnpm_[A-Za-z0-9]{20,}\b/g, "[redacted]")
		.replace(/\bpypi-[A-Za-z0-9_-]{20,}\b/g, "[redacted]")
		.replace(/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{12,}\b/g, "[redacted]")
		.replace(/\b(?:sk|pk)-[A-Za-z0-9_-]{20,}\b/g, "[redacted]");
}
