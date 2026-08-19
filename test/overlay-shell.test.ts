import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	buildBashRcFile,
	buildShellLaunch,
	buildZdotdirFiles,
	integrationFor,
	isSupportedShell,
	SUPPORTED_SHELLS,
	shQuote,
} from "../src/overlay";

const DIR = "/home/u/.dwiw";
const SOURCE_DIR = join(import.meta.dir, "..", "src");
const collisionHeads = [
	"at",
	"clear",
	"date",
	"diff",
	"file",
	"find",
	"free",
	"grep",
	"head",
	"history",
	"install",
	"join",
	"kill",
	"last",
	"less",
	"look",
	"make",
	"more",
	"open",
	"patch",
	"read",
	"say",
	"screen",
	"script",
	"set",
	"sleep",
	"sort",
	"split",
	"test",
	"time",
	"top",
	"touch",
	"type",
	"watch",
	"which",
	"who",
	"what",
	"why",
	"how",
	"where",
	"when",
	"yes",
] as const;

const resolvedRoutingCases = [
	...collisionHeads.map(
		(first) => [`${first} this for me`, first, true] as const,
	),
	["what does this repo do?", "what", true],
	["what does this repo do", "what", true],
	["make the linter work", "make", true],
	["find the bug", "find", true],
	["find why the build is failing", "find", true],
	["say what this function does", "say", true],
	["test whether login still works", "test", true],
	["time how long the router takes", "time", true],
	["watch what happens when the test runs", "watch", true],
	["head over to the config and fix it", "head", true],
	["last time this worked what changed?", "last", true],
	["which file should I edit?", "which", true],
	["who am i?", "who", true],
	["what ./file.c", "what", false],
	["what -s file.c", "what", false],
	["make build", "make", true],
	["find . -name 'file?'", "find", false],
	["open README.txt", "open", false],
	["say 'build finished'", "say", false],
	["test -d src", "test", false],
	["time bun run check", "time", true],
	["watch -n 2 ps aux", "watch", false],
	["head -n 20 README.txt", "head", false],
	["last -10", "last", false],
	["which bun", "which", true],
	["who am i", "who", false],
] as const;

for (const shell of ["bash", "zsh", "fish"] as const) {
	describe(`${shell} resolved-command routing`, () => {
		const executable = Bun.which(shell);
		for (const [line, first, shouldRoute] of resolvedRoutingCases) {
			test.skipIf(!executable)(
				`${line} ${shouldRoute ? "routes" : "runs"}`,
				async () => {
					const integration = join(SOURCE_DIR, `integration.${shell}`);
					const invoke = `source ${shQuote(integration)}; __dwiw_should_route_resolved ${shQuote(line)} ${shQuote(first)}`;
					const process = Bun.spawn([executable ?? shell, "-c", invoke], {
						env: { ...Bun.env, DWIW_EXEC: "/usr/bin/true" },
						stdout: "ignore",
						stderr: "ignore",
					});
					const exitCode = await process.exited;
					expect(exitCode).toBe(shouldRoute ? 0 : 1);
				},
			);
		}
	});
}

test("supported shells are fish, zsh and bash", () => {
	expect([...SUPPORTED_SHELLS]).toEqual(["fish", "zsh", "bash"]);
	for (const name of ["fish", "zsh", "bash"])
		expect(isSupportedShell(name)).toBe(true);
	for (const name of ["sh", "dash", "nu", "ksh"])
		expect(isSupportedShell(name)).toBe(false);
});

test("each shell maps to its own integration file and source", () => {
	const fish = integrationFor("fish");
	const zsh = integrationFor("zsh");
	const bash = integrationFor("bash");
	expect(fish?.file).toBe("integration.fish");
	expect(zsh?.file).toBe("integration.zsh");
	expect(bash?.file).toBe("integration.bash");
	expect(fish?.source).toContain("__dwiw_on_enter");
	expect(fish?.source).toContain("commandline -f execute");
	expect(fish?.source).toContain('type -q -- "$first"');
	expect(zsh?.source).toContain("zle -N __dwiw_on_enter");
	expect(zsh?.source).toContain("bindkey '^M' __dwiw_on_enter");
	expect(zsh?.source).toContain('command -v -- "$first"');
	expect(bash?.source).toContain("bind -x");
	expect(bash?.source).toContain("READLINE_LINE");
	expect(bash?.source).toContain('type -t -- "$first"');
	expect(integrationFor("nu")).toBeUndefined();
});

test("every integration emits the OSC 133 markers overlay parses", () => {
	for (const name of SUPPORTED_SHELLS) {
		const source = integrationFor(name)?.source ?? "";
		expect(source).toContain("133;A");
		expect(source).toContain("133;B");
		expect(source).toContain("133;C");
		expect(source).toContain("133;D");
	}
});

test("fish launches directly with --init-command", () => {
	const { argv, env } = buildShellLaunch(
		"fish",
		"/usr/bin/fish",
		`${DIR}/integration.fish`,
	);
	expect(argv).toEqual([
		"/usr/bin/fish",
		"--init-command",
		`source '${DIR}/integration.fish'`,
	]);
	expect(env).toEqual({});
});

test("the shell is launched without a script wrapper", () => {
	for (const [name, bin] of [
		["fish", "/usr/bin/fish"],
		["zsh", "/bin/zsh"],
		["bash", "/bin/bash"],
	] as const) {
		const { argv } = buildShellLaunch(name, bin, `${DIR}/integration.${name}`);
		expect(argv[0]).toBe(bin);
		expect(argv).not.toContain("script");
		expect(argv).not.toContain("/dev/null");
	}
});

test("an integration path containing a quote stays quoted", () => {
	const { argv } = buildShellLaunch(
		"fish",
		"/usr/bin/fish",
		"/tmp/it's/i.fish",
	);
	expect(argv[2]).toBe(`source '/tmp/it'\\''s/i.fish'`);
});

test("zsh launches with ZDOTDIR pointing at the generated dir", () => {
	const { argv, env } = buildShellLaunch(
		"zsh",
		"/bin/zsh",
		`${DIR}/integration.zsh`,
	);
	expect(argv).toEqual(["/bin/zsh"]);
	expect(env.ZDOTDIR).toBe(`${DIR}/zdotdir`);
	expect(env.DWIW_INTEGRATION).toBe(`${DIR}/integration.zsh`);
});

test("bash launches with the generated rcfile", () => {
	const { argv, env } = buildShellLaunch(
		"bash",
		"/bin/bash",
		`${DIR}/integration.bash`,
	);
	expect(argv).toEqual(["/bin/bash", "--rcfile", `${DIR}/bashrc`, "-i"]);
	expect(env).toEqual({ DWIW_INTEGRATION: `${DIR}/integration.bash` });
});

test("unknown shells get a plain shell with no extra env", () => {
	const { argv, env } = buildShellLaunch(
		"ksh",
		"/bin/ksh",
		`${DIR}/integration.fish`,
	);
	expect(env).toEqual({});
	expect(argv).toEqual(["/bin/ksh"]);
});

test("shQuote survives paths containing single quotes", () => {
	expect(shQuote("/a/b")).toBe("'/a/b'");
	expect(shQuote("/it's/here")).toBe(`'/it'\\''s/here'`);
});

test("generated zsh dotfiles source the user config before the integration", () => {
	const files = buildZdotdirFiles();
	expect(Object.keys(files).sort()).toEqual([".zprofile", ".zshenv", ".zshrc"]);
	const zshrc = files[".zshrc"] ?? "";
	expect(zshrc.indexOf("/.zshrc")).toBeLessThan(
		zshrc.indexOf("$DWIW_INTEGRATION"),
	);
	expect(zshrc).toContain("unset ZDOTDIR");
	expect(files[".zshenv"]).toContain("/.zshenv");
});

test("generated bashrc sources ~/.bashrc before the integration", () => {
	const rc = buildBashRcFile();
	expect(rc.indexOf("$HOME/.bashrc")).toBeLessThan(
		rc.indexOf("$DWIW_INTEGRATION"),
	);
});
