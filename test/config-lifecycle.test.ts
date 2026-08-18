import { expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	isOnboardingNeeded,
	loadConfig,
	markOnboardingComplete,
	saveConfig,
} from "../src/config";

async function temporaryHome() {
	return await mkdtemp(join(tmpdir(), "dwiw-config-"));
}

test("onboarding is needed until completion is persisted", async () => {
	const home = await temporaryHome();
	try {
		expect(await isOnboardingNeeded({ home })).toBe(true);
		await markOnboardingComplete({ home });
		expect(await isOnboardingNeeded({ home })).toBe(false);
		expect((await loadConfig({ home })).onboardingComplete).toBe(true);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

test("config writes preserve unknown fields and restrict file permissions", async () => {
	const home = await temporaryHome();
	const directory = join(home, ".dwiw");
	const path = join(directory, "config.json");
	try {
		await mkdir(directory);
		await writeFile(
			path,
			JSON.stringify({ autoRun: false, futureSetting: { enabled: true } }),
		);
		await saveConfig({ autoRun: true }, { home });
		const stored = JSON.parse(await readFile(path, "utf8"));
		expect(stored).toEqual({
			autoRun: true,
			futureSetting: { enabled: true },
		});
		expect((await stat(path)).mode & 0o777).toBe(0o600);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

test("marking onboarding complete preserves existing config", async () => {
	const home = await temporaryHome();
	try {
		await saveConfig(
			{ autoRun: true, provider: "anthropic", customValue: "kept" },
			{ home },
		);
		await markOnboardingComplete({ home });
		const stored = JSON.parse(
			await readFile(join(home, ".dwiw", "config.json"), "utf8"),
		);
		expect(stored.autoRun).toBe(true);
		expect(stored.provider).toBe("anthropic");
		expect(stored.customValue).toBe("kept");
		expect(stored.onboardingComplete).toBe(true);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

test("invalid existing config is not overwritten", async () => {
	const home = await temporaryHome();
	const directory = join(home, ".dwiw");
	const path = join(directory, "config.json");
	try {
		await mkdir(directory);
		await writeFile(path, "{invalid");
		expect(saveConfig({ autoRun: true }, { home })).rejects.toBeDefined();
		expect(await readFile(path, "utf8")).toBe("{invalid");
		expect(await isOnboardingNeeded({ home })).toBe(true);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

test("an injected home controls auth-based provider discovery", async () => {
	const home = await temporaryHome();
	const directory = join(home, ".dwiw");
	try {
		await mkdir(directory);
		await writeFile(join(directory, "auth.json"), "{}");
		const config = await loadConfig({ home });
		expect(config.provider).toBe("openai-codex");
		expect(config.model).toBe("gpt-5.6-luna");
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

test("explicit providers receive their default model", async () => {
	const home = await temporaryHome();
	try {
		await saveConfig({ provider: "openai-codex", model: "" }, { home });
		expect((await loadConfig({ home })).model).toBe("gpt-5.6-luna");
		await saveConfig({ provider: "anthropic", model: "" }, { home });
		expect((await loadConfig({ home })).model).toBe("claude-haiku-4-5");
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});
