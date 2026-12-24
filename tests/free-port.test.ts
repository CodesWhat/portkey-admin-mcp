import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { describe, it } from "node:test";
import {
	FIRST_PORT,
	getFreePort,
	LAST_PORT,
	SLICE_SIZE,
} from "./helpers/free-port.js";

const PRINT_PORTS = `
import("./tests/helpers/free-port.ts").then(async ({ getFreePort }) => {
	const ports = [];
	for (let i = 0; i < 20; i++) ports.push(await getFreePort());
	console.log(JSON.stringify(ports));
});
`;

function spawnPortPrinter(): ChildProcess {
	return spawn(process.execPath, ["--import", "tsx", "--eval", PRINT_PORTS], {
		cwd: process.cwd(),
		stdio: ["ignore", "pipe", "pipe"],
		timeout: 30_000,
	});
}

async function readPorts(child: ChildProcess): Promise<number[]> {
	let stdout = "";
	let stderr = "";
	child.stdout?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		stdout += chunk;
	});
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});
	const [code] = (await once(child, "close")) as [number | null];
	assert.equal(code, 0, stderr);
	return JSON.parse(stdout) as number[];
}

describe("getFreePort", () => {
	it("returns ports below the ephemeral ranges without repeating", async () => {
		const ports: number[] = [];
		for (let i = 0; i < SLICE_SIZE / 2; i++) ports.push(await getFreePort());

		assert.ok(ports.every((port) => port >= FIRST_PORT && port <= LAST_PORT));
		assert.ok(LAST_PORT < 32_768);
		assert.equal(new Set(ports).size, ports.length);
	});

	it("gives concurrent callers distinct ports", async () => {
		const ports = await Promise.all(Array.from({ length: 10 }, getFreePort));

		assert.equal(new Set(ports).size, ports.length);
	});

	it("skips a port that is in use", async () => {
		const previous = await getFreePort();
		const busyPort = previous + 1;
		const blocker = net.createServer();
		// If something else already holds the port, it is busy all the same.
		await new Promise<void>((resolveListen) => {
			blocker.once("error", () => resolveListen());
			blocker.listen(busyPort, "127.0.0.1", resolveListen);
		});

		try {
			assert.notEqual(await getFreePort(), busyPort);
		} finally {
			if (blocker.listening) {
				await new Promise<void>((resolveClose) =>
					blocker.close(() => resolveClose()),
				);
			}
		}
	});

	it("gives two processes started together disjoint ports", async () => {
		const first = spawnPortPrinter();
		const firstPorts = readPorts(first);
		let second = spawnPortPrinter();
		// Slices repeat every 200 pids, so replace a child that landed on the
		// first one's slice.
		while ((second.pid ?? 0) % 200 === (first.pid ?? 0) % 200) {
			second.kill();
			second = spawnPortPrinter();
		}

		const [a, b] = await Promise.all([firstPorts, readPorts(second)]);

		assert.equal(new Set([...a, ...b]).size, a.length + b.length);
	});
});
