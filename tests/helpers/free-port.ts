import net from "node:net";

/**
 * Ports for servers that must be told their port before they listen.
 *
 * Asking listen(0) for a port and closing it again is racy: test files run in
 * parallel processes, and the OS can hand the same ephemeral port to another
 * one before this test binds it. These candidates sit below every ephemeral
 * range (Linux starts at 32768, macOS and Windows at 49152), and each process
 * works through its own slice of them, picked from its pid.
 */
export const FIRST_PORT = 10_000;
export const SLICE_SIZE = 100;
const SLICE_COUNT = 200;
export const LAST_PORT = FIRST_PORT + SLICE_SIZE * SLICE_COUNT - 1;

const RANGE_SIZE = SLICE_SIZE * SLICE_COUNT;
const sliceStart = (process.pid % SLICE_COUNT) * SLICE_SIZE;
let cursor = 0;

async function canBind(port: number): Promise<boolean> {
	const server = net.createServer();
	try {
		await new Promise<void>((resolveListen, reject) => {
			server.once("error", reject);
			server.listen(port, "127.0.0.1", resolveListen);
		});
	} catch (error) {
		const { code } = error as NodeJS.ErrnoException;
		// EACCES: Windows reserves blocks of ports and refuses them this way.
		if (code === "EADDRINUSE" || code === "EACCES") return false;
		throw error;
	}
	await new Promise<void>((resolveClose, reject) => {
		server.close((error) => (error ? reject(error) : resolveClose()));
	});
	return true;
}

export async function getFreePort(): Promise<number> {
	// The cursor moves before the await, so concurrent calls get distinct ports.
	for (let attempt = 0; attempt < SLICE_SIZE; attempt++) {
		const port = FIRST_PORT + sliceStart + (cursor++ % SLICE_SIZE);
		if (await canBind(port)) return port;
	}
	// The whole slice is busy, so borrow from the ones after it.
	for (let step = SLICE_SIZE; step < RANGE_SIZE; step++) {
		const port = FIRST_PORT + ((sliceStart + step) % RANGE_SIZE);
		if (await canBind(port)) return port;
	}
	throw new Error(`no free port between ${FIRST_PORT} and ${LAST_PORT}`);
}
