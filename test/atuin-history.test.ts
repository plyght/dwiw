import { expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

function run(shell: "zsh" | "bash", setup: string) {
	const result = Bun.spawnSync([shell, "-c", setup], {
		cwd: root,
		stderr: "pipe",
		stdout: "pipe",
	});
	expect(result.exitCode).toBe(0);
	return result.stdout.toString().replaceAll("\x1b]133;C\x07", "");
}

for (const shell of ["zsh", "bash"] as const) {
	test(`${shell} records an intercepted request through Atuin hooks`, () => {
		const source =
			shell === "zsh" ? "src/integration.zsh" : "src/integration.bash";
		const output = run(
			shell,
			`_atuin_preexec() { printf 'start:%s\\n' "$1"; ATUIN_HISTORY_ID=recording; }
_atuin_precmd() { printf 'end:%s\\n' "$ATUIN_HISTORY_ID"; ATUIN_HISTORY_ID=; }
source ${source}
__dwiw_record_history 'show me the files'`,
		);
		expect(output).toBe("start:show me the files\nend:recording\n");
	});

	test(`${shell} leaves an active Atuin entry unchanged`, () => {
		const source =
			shell === "zsh" ? "src/integration.zsh" : "src/integration.bash";
		const output = run(
			shell,
			`_atuin_preexec() { printf 'unexpected-start\\n'; }
_atuin_precmd() { printf 'unexpected-end\\n'; }
ATUIN_HISTORY_ID=active
source ${source}
__dwiw_record_history 'show me the files'
printf '%s\\n' "$ATUIN_HISTORY_ID"`,
		);
		expect(output).toBe("active\n");
	});

	test(`${shell} works without Atuin integration`, () => {
		const source =
			shell === "zsh" ? "src/integration.zsh" : "src/integration.bash";
		const output = run(
			shell,
			`source ${source}
__dwiw_record_history 'show me the files'
printf 'ok\\n'`,
		);
		expect(output).toBe("ok\n");
	});
}
