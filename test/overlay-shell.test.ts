import { expect, test } from "bun:test";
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

test("fish launches via --init-command on darwin", () => {
	const { argv, env } = buildShellLaunch(
		"fish",
		"darwin",
		"/usr/bin/fish",
		`${DIR}/integration.fish`,
	);
	expect(argv).toEqual([
		"script",
		"-q",
		"/dev/null",
		"/usr/bin/fish",
		"--init-command",
		`source '${DIR}/integration.fish'`,
	]);
	expect(env).toEqual({});
});

test("fish launches via a quoted command string on linux", () => {
	const { argv } = buildShellLaunch(
		"fish",
		"linux",
		"/usr/bin/fish",
		`${DIR}/integration.fish`,
	);
	expect(argv[0]).toBe("script");
	expect(argv[1]).toBe("-qfc");
	expect(argv[3]).toBe("/dev/null");
	expect(argv[2]).toBe(
		`'/usr/bin/fish' '--init-command' 'source '\\''${DIR}/integration.fish'\\'''`,
	);
});

test("zsh launches with ZDOTDIR pointing at the generated dir", () => {
	const { argv, env } = buildShellLaunch(
		"zsh",
		"darwin",
		"/bin/zsh",
		`${DIR}/integration.zsh`,
	);
	expect(argv).toEqual(["script", "-q", "/dev/null", "/bin/zsh"]);
	expect(env.ZDOTDIR).toBe(`${DIR}/zdotdir`);
	expect(env.DWIW_INTEGRATION).toBe(`${DIR}/integration.zsh`);
	const linux = buildShellLaunch(
		"zsh",
		"linux",
		"/bin/zsh",
		`${DIR}/integration.zsh`,
	);
	expect(linux.argv).toEqual(["script", "-qfc", "'/bin/zsh'", "/dev/null"]);
	expect(linux.env).toEqual(env);
});

test("bash launches with the generated rcfile", () => {
	const { argv, env } = buildShellLaunch(
		"bash",
		"darwin",
		"/bin/bash",
		`${DIR}/integration.bash`,
	);
	expect(argv).toEqual([
		"script",
		"-q",
		"/dev/null",
		"/bin/bash",
		"--rcfile",
		`${DIR}/bashrc`,
		"-i",
	]);
	expect(env).toEqual({ DWIW_INTEGRATION: `${DIR}/integration.bash` });
	const linux = buildShellLaunch(
		"bash",
		"linux",
		"/bin/bash",
		`${DIR}/integration.bash`,
	);
	expect(linux.argv).toEqual([
		"script",
		"-qfc",
		`'/bin/bash' '--rcfile' '${DIR}/bashrc' '-i'`,
		"/dev/null",
	]);
});

test("unknown shells get a plain wrapped shell with no extra env", () => {
	for (const platform of ["darwin", "linux"]) {
		const { argv, env } = buildShellLaunch(
			"ksh",
			platform,
			"/bin/ksh",
			`${DIR}/integration.fish`,
		);
		expect(env).toEqual({});
		expect(argv.includes("--rcfile")).toBe(false);
		expect(argv.includes("--init-command")).toBe(false);
		expect(argv[argv.length - (platform === "linux" ? 2 : 1)]).toContain(
			"/bin/ksh",
		);
	}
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
