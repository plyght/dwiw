import { expect, test } from "bun:test";
import { StringDecoder } from "node:string_decoder";
import {
	findInnerTtyPath,
	splitPendingMarker,
	wrapWithScript,
} from "../src/overlay";

const ESC = "";

test("a complete marker is passed through untouched", () => {
	const text = `before${ESC}]133;Cafter`;
	expect(splitPendingMarker(text)).toEqual({ body: text, carry: "" });
});

test("a marker split across reads is held back rather than leaked", () => {
	const first = splitPendingMarker(`out${ESC}]133;`);
	expect(first.body).toBe("out");
	expect(first.carry).toBe(`${ESC}]133;`);
	// The next read completes it, and the joined text now carries the marker.
	const second = splitPendingMarker(`${first.carry}D;0rest`);
	expect(second.body).toBe(`${ESC}]133;D;0rest`);
	expect(second.carry).toBe("");
});

test("an unrelated trailing escape is not held back", () => {
	const text = `frame${ESC}[?1049h`;
	expect(splitPendingMarker(text)).toEqual({ body: text, carry: "" });
});

test("a long trailing escape is flushed instead of buffered forever", () => {
	const text = `x${ESC}]133;${"z".repeat(200)}`;
	expect(splitPendingMarker(text).carry).toBe("");
});

test("StringDecoder keeps a multi-byte glyph split across reads intact", () => {
	// The box-drawing characters TUIs draw with are three bytes each, so a read
	// boundary landing mid-character used to produce replacement characters.
	const glyphs = Buffer.from("─│┌┐└┘", "utf8");
	const decoder = new StringDecoder("utf8");
	let out = "";
	for (let i = 0; i < glyphs.length; i++)
		out += decoder.write(glyphs.subarray(i, i + 1));
	out += decoder.end();
	expect(out).toBe("─│┌┐└┘");
	expect(out).not.toContain("�");
});

test("the shell is wrapped in script so it gets a controlling terminal", () => {
	// macOS needs an explicit TIOCSCTTY that posix_spawn cannot issue, so
	// dropping this wrapper left fish with "No TTY for interactive shell".
	expect(wrapWithScript(["/usr/bin/fish", "-i"], "darwin")).toEqual([
		"script",
		"-q",
		"/dev/null",
		"/usr/bin/fish",
		"-i",
	]);
	const linux = wrapWithScript(["/bin/bash", "--rcfile", "/tmp/rc"], "linux");
	expect(linux[0]).toBe("script");
	expect(linux[1]).toBe("-qfc");
	expect(linux[2]).toBe(`'/bin/bash' '--rcfile' '/tmp/rc'`);
	expect(linux[3]).toBe("/dev/null");
});

test("the inner tty is found from script's child, not script itself", () => {
	const run = (cmd: string[]) => {
		if (cmd[0] === "pgrep") return "4242\n";
		if (cmd[0] === "ps") return "ttys038\n";
		return "";
	};
	expect(findInnerTtyPath(99, run)).toBe("/dev/ttys038");
});

test("a child with no terminal yields no inner tty", () => {
	const run = (cmd: string[]) => (cmd[0] === "pgrep" ? "4242\n" : "??\n");
	expect(findInnerTtyPath(99, run)).toBeUndefined();
	expect(findInnerTtyPath(99, () => "")).toBeUndefined();
});
