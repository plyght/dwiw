import { dlopen, FFIType, ptr } from "bun:ffi";
import { constants, openSync } from "node:fs";

// openpty lives in libutil; on macOS those symbols are re-exported from
// libSystem. We bind it via FFI to allocate a real tty pair: the shell opens
// the slave as its controlling terminal (see spawn-tty) and we drive the
// master end.
const libName =
	process.platform === "darwin" ? "libSystem.dylib" : "libutil.so.1";

const { symbols } = dlopen(libName, {
	openpty: {
		args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
		returns: FFIType.int,
	},
});

export type Pty = { master: number; slave: number };

export function openPty(rows: number, cols: number): Pty {
	const master = new Int32Array(1);
	const slave = new Int32Array(1);
	// struct winsize { unsigned short ws_row, ws_col, ws_xpixel, ws_ypixel; }
	const winsize = new Uint16Array([rows, cols, 0, 0]);
	const rc = symbols.openpty(ptr(master), ptr(slave), null, null, ptr(winsize));
	if (rc !== 0) throw new Error("openpty() failed");
	return { master: master[0] ?? -1, slave: slave[0] ?? -1 };
}

// TIOCSWINSZ has to go through stty rather than an FFI ioctl: ioctl is
// variadic, and Apple's arm64 ABI passes variadic arguments on the stack while
// bun:ffi passes them in registers, so the winsize pointer arrives as garbage.
// That silently corrupted the size instead of failing loudly. stty does the
// same ioctl from a process that was compiled against the right ABI.
export function resizePty(fd: number, rows: number, cols: number): boolean {
	const result = Bun.spawnSync(
		["stty", "rows", String(rows), "columns", String(cols)],
		{ stdin: fd, stdout: "ignore", stderr: "ignore" },
	);
	return result.exitCode === 0;
}

export function readPtySize(fd: number): { rows: number; cols: number } {
	const result = Bun.spawnSync(["stty", "size"], {
		stdin: fd,
		stderr: "ignore",
	});
	const [rows, cols] = result.stdout.toString().trim().split(/\s+/).map(Number);
	if (!Number.isFinite(rows) || !Number.isFinite(cols))
		throw new Error("stty size failed");
	return { rows: rows ?? 0, cols: cols ?? 0 };
}

// Opened with O_NOCTTY so inspecting another session's terminal can never
// make it ours.
export function openTtyPath(path: string): number | undefined {
	try {
		return openSync(path, constants.O_RDWR | constants.O_NOCTTY);
	} catch {
		return undefined;
	}
}
