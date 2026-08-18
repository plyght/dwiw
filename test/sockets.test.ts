import { describe, expect, test } from "bun:test";
import { pidIsAlive, socketPid } from "../src/overlay";

describe("socketPid", () => {
	test("reads the pid out of a socket name", () => {
		expect(socketPid("sock-4821.sock")).toBe(4821);
	});

	test("ignores anything that is not a socket", () => {
		for (const name of [
			"config.json",
			"integration.fish",
			"bashrc",
			"sock-.sock",
			"sock-abc.sock",
			"sock-12.sock.bak",
			"presock-12.sock",
		])
			expect(socketPid(name)).toBeUndefined();
	});

	test("rejects a zero or negative pid", () => {
		expect(socketPid("sock-0.sock")).toBeUndefined();
		expect(socketPid("sock--3.sock")).toBeUndefined();
	});
});

describe("pidIsAlive", () => {
	test("treats a live pid as alive", () => {
		expect(pidIsAlive(process.pid)).toBe(true);
	});

	test("treats ESRCH as dead", () => {
		const kill = () => {
			throw Object.assign(new Error("no such process"), { code: "ESRCH" });
		};
		expect(pidIsAlive(999999, kill as unknown as typeof process.kill)).toBe(
			false,
		);
	});

	test("treats EPERM as alive so another user's process is never swept", () => {
		const kill = () => {
			throw Object.assign(new Error("operation not permitted"), {
				code: "EPERM",
			});
		};
		expect(pidIsAlive(1, kill as unknown as typeof process.kill)).toBe(true);
	});
});
