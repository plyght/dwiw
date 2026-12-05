import {
	chmod,
	mkdir,
	readFile,
	rename,
	unlink,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { isLoggedIn } from "./auth";
import {
	type CatalogModel,
	type ModelProvider,
	type ModelSpeed,
	normalizeModelSpeed,
} from "./model-catalog";

export type ModelSettings = {
	provider: string;
	model: string;
	speed: ModelSpeed;
	modelCatalog?: CatalogModel & { provider: ModelProvider };
};

export type DwiwConfig = ModelSettings & {
	onboardingComplete: boolean;
	autoRun: boolean;
	destructiveGuard: boolean;
	confirmAll: boolean;
	plugins: string[];
};

export type ConfigOptions = {
	home?: string;
};

const CODEX_MODEL = "gpt-5.6-luna";
const ANTHROPIC_MODEL = "claude-haiku-4-5";

function configPath(options: ConfigOptions = {}) {
	return join(options.home ?? Bun.env.HOME ?? ".", ".dwiw", "config.json");
}

async function readConfigFile(options: ConfigOptions = {}) {
	try {
		const parsed = JSON.parse(await readFile(configPath(options), "utf8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error("dwiw config must be a JSON object");
		}
		return parsed as Record<string, unknown>;
	} catch (error) {
		if (
			error &&
			typeof error === "object" &&
			"code" in error &&
			error.code === "ENOENT"
		) {
			return {};
		}
		throw error;
	}
}

export async function loadConfig(
	options: ConfigOptions = {},
): Promise<DwiwConfig> {
	const defaults: DwiwConfig = {
		onboardingComplete: false,
		autoRun: false,
		destructiveGuard: true,
		confirmAll: false,
		provider: Bun.env.DWIW_PROVIDER ?? "",
		model: Bun.env.DWIW_MODEL ?? "",
		speed: "standard",
		plugins: (Bun.env.DWIW_PLUGINS ?? "").split(":").filter(Boolean),
	};
	let config = defaults;
	try {
		const file = await readConfigFile(options);
		config = { ...defaults, ...file };
	} catch {}

	if (!config.provider) {
		const loggedIn = options.home
			? await Bun.file(join(options.home, ".dwiw", "auth.json")).exists()
			: await isLoggedIn();
		if (loggedIn) {
			config.provider = "openai-codex";
			config.model ||= CODEX_MODEL;
		} else if (Bun.env.ANTHROPIC_API_KEY) {
			config.provider = "anthropic";
		} else if (Bun.env.OPENAI_API_KEY) {
			config.provider = "openai";
		}
	}
	if (config.provider === "openai-codex") config.model ||= CODEX_MODEL;
	if (config.provider === "anthropic") config.model ||= ANTHROPIC_MODEL;
	if (config.provider === "openai") config.model ||= CODEX_MODEL;
	config.speed = normalizeModelSpeed(config.speed);
	return config;
}

export async function saveConfig(
	updates: Partial<DwiwConfig> & Record<string, unknown>,
	options: ConfigOptions = {},
) {
	const path = configPath(options);
	const directory = dirname(path);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const existing = await readConfigFile(options);
	const next = { ...existing, ...updates };
	const temporaryPath = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
	try {
		await writeFile(temporaryPath, `${JSON.stringify(next, null, 2)}\n`, {
			mode: 0o600,
		});
		await chmod(temporaryPath, 0o600);
		await rename(temporaryPath, path);
		await chmod(path, 0o600);
	} finally {
		await unlink(temporaryPath).catch(() => {});
	}
}

export async function isOnboardingNeeded(options: ConfigOptions = {}) {
	try {
		const config = await readConfigFile(options);
		return config.onboardingComplete !== true;
	} catch {
		return true;
	}
}

export async function markOnboardingComplete(options: ConfigOptions = {}) {
	await saveConfig({ onboardingComplete: true }, options);
}

export function needsConfirm(
	command: string,
	config: Pick<DwiwConfig, "confirmAll" | "destructiveGuard">,
) {
	if (config.confirmAll) return true;
	return (
		config.destructiveGuard &&
		(/\brm\b(?=[^;&|\n]*(?:\s--recursive\b|\s-[a-z]*r[a-z]*))(?=[^;&|\n]*(?:\s--force\b|\s-[a-z]*f[a-z]*))/i.test(
			command,
		) ||
			/\bdd\s+[^\n]*\bif=/.test(command) ||
			/\bgit\s+push\b[^\n]*(?:--force(?:-with-lease)?\b|-f\b)/.test(command) ||
			/>\s*\/dev\//.test(command) ||
			/\b(?:curl|wget)\b[^\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh)\b/.test(command))
	);
}

export function proposalAction(
	command: string,
	config: Pick<DwiwConfig, "autoRun" | "confirmAll" | "destructiveGuard">,
): "edit" | "run" {
	return config.autoRun && !needsConfirm(command, config) ? "run" : "edit";
}
