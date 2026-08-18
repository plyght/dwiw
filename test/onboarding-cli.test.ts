import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, read, writeSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPty } from "../src/pty";

const homes: string[] = [];

async function tempHome() {
	const home = await mkdtemp(join(tmpdir(), "dwiw-onboarding-cli-"));
	homes.push(home);
	return home;
}

function run(args: string[], home: string) {
	return Bun.spawnSync([process.execPath, "src/cli.ts", ...args], {
		cwd: join(import.meta.dir, ".."),
		env: {
			...process.env,
			HOME: home,
			NO_COLOR: "1",
			TERM: "dumb",
		},
		stdin: new Blob([]),
		stdout: "pipe",
		stderr: "pipe",
	});
}

async function waitForOutput(readOutput: () => string, text: string) {
	const deadline = Date.now() + 5000;
	while (Date.now() < deadline) {
		if (readOutput().includes(text)) return;
		await Bun.sleep(20);
	}
	throw new Error(`timed out waiting for ${text}\n${readOutput()}`);
}

afterEach(async () => {
	await Promise.all(
		homes.splice(0).map((home) => rm(home, { recursive: true })),
	);
});

describe("onboarding CLI", () => {
	test("help advertises setup", async () => {
		const result = run(["--help"], await tempHome());
		expect(result.exitCode).toBe(0);
		expect(result.stdout.toString()).toContain("dwiw setup");
	});

	test("explicit setup requires an interactive terminal", async () => {
		const home = await tempHome();
		const result = run(["setup"], home);
		expect(result.exitCode).toBe(1);
		expect(result.stderr.toString().toLowerCase()).toContain("interactive");
		expect(await Bun.file(join(home, ".dwiw", "config.json")).exists()).toBe(
			false,
		);
	});

	test("explicit setup completes through a real terminal", async () => {
		const home = await tempHome();
		const { master, slave } = openPty(30, 100);
		let reading = true;
		let output = "";
		const buffer = Buffer.alloc(65536);
		const drain = () => {
			read(master, buffer, 0, buffer.length, null, (error, bytes) => {
				if (!error && bytes > 0) {
					output += buffer.toString("utf8", 0, bytes);
					if (reading) drain();
				}
			});
		};
		const proc = Bun.spawn([process.execPath, "src/cli.ts", "setup"], {
			cwd: join(import.meta.dir, ".."),
			env: {
				...process.env,
				HOME: home,
				ANTHROPIC_API_KEY: "",
				NO_COLOR: "1",
				LANG: "C",
			},
			stdin: slave,
			stdout: slave,
			stderr: slave,
		});
		closeSync(slave);
		drain();
		try {
			await waitForOutput(() => output, "How should commands land?");
			writeSync(master, "\r");
			await waitForOutput(() => output, "Choose your model connection");
			writeSync(master, "\u001b[B\r");
			await waitForOutput(() => output, "You're ready.");
			expect(await proc.exited).toBe(0);
			const config = await Bun.file(join(home, ".dwiw", "config.json")).json();
			expect(config).toMatchObject({
				autoRun: false,
				provider: "",
				model: "",
				onboardingComplete: true,
			});
		} finally {
			reading = false;
			proc.kill();
			closeSync(master);
		}
	}, 8000);
});
