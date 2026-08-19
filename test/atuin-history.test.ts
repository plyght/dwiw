import { expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

function run(shell: string, setup: string) {
	const result = Bun.spawnSync([shell, "-c", setup], {
		cwd: root,
		stderr: "pipe",
		stdout: "pipe",
	});
	expect(result.exitCode).toBe(0);
	return result.stdout.toString().replaceAll("\x1b]133;C\x07", "");
}

for (const shell of [
	{ name: "zsh" as const, path: Bun.which("zsh") },
	{ name: "bash" as const, path: Bun.which("bash") },
]) {
	test.skipIf(!shell.path)(
		`${shell.name} records an intercepted request through Atuin hooks`,
		() => {
			const source =
				shell.name === "zsh" ? "src/integration.zsh" : "src/integration.bash";
			const output = run(
				shell.path as string,
				`_atuin_preexec() { printf 'start:%s\\n' "$1"; ATUIN_HISTORY_ID=recording; }
_atuin_precmd() { printf 'end:%s\\n' "$ATUIN_HISTORY_ID"; ATUIN_HISTORY_ID=; }
source ${source}
__dwiw_record_history 'show me the files'`,
			);
			expect(output).toBe("start:show me the files\nend:recording\n");
		},
	);

	test.skipIf(!shell.path)(
		`${shell.name} leaves an active Atuin entry unchanged`,
		() => {
			const source =
				shell.name === "zsh" ? "src/integration.zsh" : "src/integration.bash";
			const output = run(
				shell.path as string,
				`_atuin_preexec() { printf 'unexpected-start\\n'; }
_atuin_precmd() { printf 'unexpected-end\\n'; }
ATUIN_HISTORY_ID=active
source ${source}
__dwiw_record_history 'show me the files'
printf '%s\\n' "$ATUIN_HISTORY_ID"`,
			);
			expect(output).toBe("active\n");
		},
	);

	test.skipIf(!shell.path)(
		`${shell.name} works without Atuin integration`,
		() => {
			const source =
				shell.name === "zsh" ? "src/integration.zsh" : "src/integration.bash";
			const output = run(
				shell.path as string,
				`source ${source}
__dwiw_record_history 'show me the files'
printf 'ok\\n'`,
			);
			expect(output).toBe("ok\n");
		},
	);
}
