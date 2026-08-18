import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

function run(args: string[]) {
	return Bun.spawnSync([process.execPath, "src/cli.ts", ...args], {
		cwd: root,
		env: { ...process.env, NO_COLOR: "1", TERM: "dumb" },
		stdin: new Blob([]),
		stdout: "pipe",
		stderr: "pipe",
	});
}

describe("version CLI", () => {
	test("prints the package version for every spelling", async () => {
		const { version } = await Bun.file(join(root, "package.json")).json();
		expect(version).toMatch(/^\d+\.\d+\.\d+/);

		for (const args of [["--version"], ["-v"], ["version"]]) {
			const result = run(args);
			expect(result.exitCode).toBe(0);
			expect(result.stdout.toString().trim()).toBe(version);
		}
	}, 10_000);

	test("lists version in the help output", () => {
		const result = run(["--help"]);
		expect(result.exitCode).toBe(0);
		expect(result.stdout.toString()).toContain("dwiw version");
	});
});
