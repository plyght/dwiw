import { expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { integrationFor } from "../src/overlay";

const fish = Bun.which("fish");

async function runFish(script: string, env: Record<string, string>) {
	if (!fish) throw new Error("fish is unavailable");
	const proc = Bun.spawn([fish, "--no-config", "-c", script], {
		env: { ...process.env, ...env },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [code, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stderr).text(),
	]);
	expect(stderr).toBe("");
	expect(code).toBe(0);
}

test.skipIf(!fish)(
	"fish records an intent through Atuin's hooks once",
	async () => {
		const dir = await mkdtemp(join(tmpdir(), "dwiw-atuin-fish-"));
		const integration = join(dir, "integration.fish");
		const record = join(dir, "record");
		await Bun.write(integration, integrationFor("fish")?.source ?? "");
		try {
			await runFish(
				`set -e fish_private_mode
function _atuin_preexec
    printf 'start:%s\\n' "$argv[1]" >> "$RECORD_FILE"
    set -g ATUIN_HISTORY_ID dwiw-test-id
end
function _atuin_postexec
    printf 'end:%s:%s\\n' "$ATUIN_HISTORY_ID" "$status" >> "$RECORD_FILE"
    set -e ATUIN_HISTORY_ID
end
source "$INTEGRATION_FILE"
__dwiw_record_intent 'show me the files'
`,
				{ INTEGRATION_FILE: integration, RECORD_FILE: record },
			);
			expect(await Bun.file(record).text()).toBe(
				"start:show me the files\nend:dwiw-test-id:0\n",
			);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	},
);

test.skipIf(!fish)("fish does not record intents in private mode", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dwiw-atuin-private-fish-"));
	const integration = join(dir, "integration.fish");
	const record = join(dir, "record");
	await Bun.write(integration, integrationFor("fish")?.source ?? "");
	try {
		await runFish(
			`set -g fish_private_mode 1
function _atuin_preexec
    touch "$RECORD_FILE"
end
function _atuin_postexec
    touch "$RECORD_FILE"
end
source "$INTEGRATION_FILE"
__dwiw_record_intent 'show me the files'
`,
			{ INTEGRATION_FILE: integration, RECORD_FILE: record },
		);
		expect(await Bun.file(record).exists()).toBe(false);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test.skipIf(!fish)(
	"fish records through the Atuin CLI when hooks are absent",
	async () => {
		const dir = await mkdtemp(join(tmpdir(), "dwiw-atuin-cli-fish-"));
		const integration = join(dir, "integration.fish");
		const record = join(dir, "record");
		const atuin = join(dir, "atuin");
		await Bun.write(integration, integrationFor("fish")?.source ?? "");
		await Bun.write(
			atuin,
			`#!/bin/sh
if [ "$2" = start ]; then
    printf 'start:%s\\n' "$4" >> "$RECORD_FILE"
    printf dwiw-test-id
else
    printf 'end:%s:%s\\n' "$6" "$4" >> "$RECORD_FILE"
fi
`,
		);
		await chmod(atuin, 0o755);
		try {
			await runFish(
				`set -e fish_private_mode
source "$INTEGRATION_FILE"
__dwiw_record_intent 'show me the files'
wait
`,
				{
					INTEGRATION_FILE: integration,
					PATH: `${dir}:${process.env.PATH ?? ""}`,
					RECORD_FILE: record,
				},
			);
			expect(await Bun.file(record).text()).toBe(
				"start:show me the files\nend:dwiw-test-id:0\n",
			);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	},
);
