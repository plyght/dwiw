import { expect, test } from "bun:test";
import { closeSync } from "node:fs";
import { openPty, readPtySize, resizePty } from "../src/pty";

test("openPty allocates a real pty pair via FFI", () => {
	const { master, slave } = openPty(24, 80);
	expect(master).toBeGreaterThan(2);
	expect(slave).toBeGreaterThan(2);
	closeSync(master);
	closeSync(slave);
});

test("resizePty changes the window size the pty reports", () => {
	const { master, slave } = openPty(24, 80);
	expect(readPtySize(master)).toEqual({ rows: 24, cols: 80 });
	expect(resizePty(master, 50, 200)).toBe(true);
	// Resizing the master is what the slave side -- and every process running
	// on it -- actually observes.
	expect(readPtySize(master)).toEqual({ rows: 50, cols: 200 });
	expect(readPtySize(slave)).toEqual({ rows: 50, cols: 200 });
	closeSync(master);
	closeSync(slave);
});
