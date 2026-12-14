import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getServerConfig } from "../src/lib/config.js";
import { Logger } from "../src/lib/logger.js";

const ORIGINAL_ENV = { ...process.env };

function resetEnv(): void {
	process.env = { ...ORIGINAL_ENV };
}

describe("getServerConfig", () => {
	afterEach(() => {
		resetEnv();
	});

	it("uses safe defaults for HTTP hosting", () => {
		delete process.env.MCP_TRANSPORT;
		delete process.env.PORT;
		delete process.env.MCP_PORT;
		delete process.env.MCP_HOST;
		delete process.env.MCP_MAX_SESSIONS;
		delete process.env.MCP_SESSION_TIMEOUT;
		delete process.env.MCP_EVENT_STORE_COMMAND_TIMEOUT_MS;
		delete process.env.MCP_EVENT_STORE_MAX_EVENTS;
		delete process.env.MCP_EVENT_STORE_MAX_BYTES;
		delete process.env.MCP_TLS_KEY_PATH;
		delete process.env.MCP_TLS_CERT_PATH;
		delete process.env.MCP_TLS_CA_PATH;

		const config = getServerConfig();
		assert.equal(config.transport, "stdio");
		assert.equal(config.protocol, "http");
		assert.equal(config.port, 3000);
		assert.equal(config.host, "127.0.0.1");
		assert.equal(config.maxSessions, 100);
		assert.equal(config.shutdownTimeout, 10_000);
		assert.equal(config.tls.enabled, false);
	});

	it("allows explicitly binding HTTP transport to all interfaces", () => {
		process.env.MCP_HOST = "0.0.0.0";

		const config = getServerConfig();

		assert.equal(config.host, "0.0.0.0");
	});

	it("prefers PORT over MCP_PORT", () => {
		process.env.PORT = "4321";
		process.env.MCP_PORT = "9999";

		const config = getServerConfig();
		assert.equal(config.port, 4321);
	});

	it("throws on invalid transport", () => {
		process.env.MCP_TRANSPORT = "grpc";
		assert.throws(() => getServerConfig(), /Invalid MCP_TRANSPORT value/);
	});

	it("throws when only one TLS path is set", () => {
		process.env.MCP_TLS_KEY_PATH = "/tmp/key.pem";
		delete process.env.MCP_TLS_CERT_PATH;
		assert.throws(
			() => getServerConfig(),
			/MCP_TLS_KEY_PATH and MCP_TLS_CERT_PATH must both be set/,
		);
	});

	it("allows overriding the maximum active session count", () => {
		process.env.MCP_MAX_SESSIONS = "250";

		const config = getServerConfig();

		assert.equal(config.maxSessions, 250);
	});

	it("throws on invalid maximum session count", () => {
		process.env.MCP_MAX_SESSIONS = "0";

		assert.throws(() => getServerConfig(), /Invalid MCP_MAX_SESSIONS value/);
	});

	it("rejects malformed active numeric settings", () => {
		for (const [name, value] of [
			["PORT", "3000oops"],
			["MCP_MAX_SESSIONS", "2.5"],
		]) {
			resetEnv();
			process.env[name] = value;
			assert.throws(
				() => getServerConfig(),
				new RegExp(`Invalid ${name} value`),
			);
		}
	});

	it("ignores retired replay/session settings and warns using names only", (t) => {
		const names = [
			"MCP_SESSION_MODE",
			"MCP_SESSION_TIMEOUT",
			"MCP_EVENT_STORE",
			"MCP_EVENT_TTL_SECONDS",
			"MCP_EVENT_STORE_MAX_EVENTS",
			"MCP_EVENT_STORE_MAX_BYTES",
			"MCP_EVENT_STORE_COMMAND_TIMEOUT_MS",
			"MCP_EVENT_ENCRYPTION_KEY",
			"MCP_REDIS_KEY_PREFIX",
		];
		const sensitive = "private-legacy-value";
		for (const name of names) process.env[name] = sensitive;
		const warn = t.mock.method(Logger, "warn", () => {});
		const config = getServerConfig();
		assert.equal("sessionMode" in config, false);
		assert.equal("eventStore" in config, false);
		assert.equal(config.maxSessions, 100);
		const messages = warn.mock.calls
			.map((call) => JSON.stringify(call.arguments))
			.join("\n");
		for (const name of names) assert.ok(messages.includes(name), name);
		assert.ok(!messages.includes(sensitive));
		assert.match(messages, /ignored/);
	});

	it("rejects a malformed shutdown timeout", () => {
		process.env.MCP_SHUTDOWN_TIMEOUT_MS = "5000ms";

		assert.throws(
			() => getServerConfig(),
			/Invalid MCP_SHUTDOWN_TIMEOUT_MS value/,
		);
	});

	it("validates host, integer and TLS edge cases", () => {
		process.env.MCP_HOST = "   ";
		assert.throws(() => getServerConfig(), /Invalid MCP_HOST value/);
		resetEnv();
		process.env.MCP_SHUTDOWN_TIMEOUT_MS = "0";
		assert.throws(
			() => getServerConfig(),
			/Invalid MCP_SHUTDOWN_TIMEOUT_MS value/,
		);

		resetEnv();
		process.env.MCP_TLS_KEY_PATH = "/tmp/server-key.pem";
		process.env.MCP_TLS_CERT_PATH = "/tmp/server-cert.pem";
		process.env.MCP_TLS_CA_PATH = "/tmp/server-ca.pem";
		const tlsConfig = getServerConfig();
		assert.equal(tlsConfig.protocol, "https");
		assert.deepEqual(tlsConfig.tls, {
			enabled: true,
			keyPath: "/tmp/server-key.pem",
			certPath: "/tmp/server-cert.pem",
			caPath: "/tmp/server-ca.pem",
		});
	});

	it("trims the transport and falls back to the default when it is blank", () => {
		process.env.MCP_TRANSPORT = "  http  ";
		assert.equal(getServerConfig().transport, "http");
		process.env.MCP_TRANSPORT = "";
		assert.equal(getServerConfig().transport, "stdio");
	});

	it("trims MCP_PORT when PORT is unset", () => {
		delete process.env.PORT;
		process.env.MCP_PORT = "  4000  ";
		assert.equal(getServerConfig().port, 4000);
	});

	it("rejects an empty MCP_HOST and returns the host trimmed", () => {
		process.env.MCP_HOST = "";
		assert.throws(() => getServerConfig(), /Invalid MCP_HOST value/);
		process.env.MCP_HOST = "  0.0.0.0  ";
		assert.equal(getServerConfig().host, "0.0.0.0");
	});

	it("uses the default shutdown timeout for an empty value and trims a set one", () => {
		process.env.MCP_SHUTDOWN_TIMEOUT_MS = "";
		assert.equal(getServerConfig().shutdownTimeout, 10_000);
		process.env.MCP_SHUTDOWN_TIMEOUT_MS = "  2500  ";
		assert.equal(getServerConfig().shutdownTimeout, 2500);
	});

	it("throws when only a TLS key path is set, in both directions", () => {
		process.env.MCP_TLS_KEY_PATH = "/tmp/key.pem";
		delete process.env.MCP_TLS_CERT_PATH;
		assert.throws(() => getServerConfig(), /must both be set/);
		delete process.env.MCP_TLS_KEY_PATH;
		process.env.MCP_TLS_CERT_PATH = "/tmp/cert.pem";
		assert.throws(() => getServerConfig(), /must both be set/);
	});

	it("trims TLS paths and treats blank ones as unset", () => {
		process.env.MCP_TLS_KEY_PATH = "  /tmp/key.pem  ";
		process.env.MCP_TLS_CERT_PATH = "  /tmp/cert.pem  ";
		process.env.MCP_TLS_CA_PATH = "  /tmp/ca.pem  ";
		assert.deepEqual(getServerConfig().tls, {
			enabled: true,
			keyPath: "/tmp/key.pem",
			certPath: "/tmp/cert.pem",
			caPath: "/tmp/ca.pem",
		});

		process.env.MCP_TLS_KEY_PATH = "";
		process.env.MCP_TLS_CERT_PATH = "   ";
		process.env.MCP_TLS_CA_PATH = " ";
		const config = getServerConfig();
		assert.equal(config.protocol, "http");
		assert.deepEqual(config.tls, {
			enabled: false,
			keyPath: undefined,
			certPath: undefined,
			caPath: undefined,
		});
	});

	it("warns about a retired setting that is set but empty, and stays quiet with none", (t) => {
		const retired = [
			"MCP_SESSION_MODE",
			"MCP_SESSION_TIMEOUT",
			"MCP_EVENT_STORE",
			"MCP_EVENT_TTL_SECONDS",
			"MCP_EVENT_STORE_MAX_EVENTS",
			"MCP_EVENT_STORE_MAX_BYTES",
			"MCP_EVENT_STORE_COMMAND_TIMEOUT_MS",
			"MCP_EVENT_ENCRYPTION_KEY",
			"MCP_REDIS_KEY_PREFIX",
		];
		for (const name of retired) delete process.env[name];
		const warn = t.mock.method(Logger, "warn", () => {});
		getServerConfig();
		assert.equal(warn.mock.callCount(), 0);

		process.env.MCP_EVENT_STORE = "";
		getServerConfig();
		assert.equal(warn.mock.callCount(), 1);
		assert.ok(
			JSON.stringify(warn.mock.calls[0]?.arguments).includes("MCP_EVENT_STORE"),
		);
	});
});

// FZ7 seeded corpus for parseStrictInteger, seen through PORT,
// MCP_SHUTDOWN_TIMEOUT_MS and MCP_MAX_SESSIONS. Reference rule: surrounding JS
// whitespace is ignored, then the whole string must be ASCII decimal digits
// (no sign, exponent, radix prefix, separator, fraction or non-ASCII digit),
// the value must be a safe integer, and positive (PORT: 1-65535). An empty
// variable falls back to its default; a whitespace-only one is rejected.
function mulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type Rng = () => number;

function pick<T>(rng: Rng, items: readonly T[]): T {
	return items[Math.floor(rng() * items.length)] as T;
}

function between(rng: Rng, low: number, high: number): number {
	return low + Math.floor(rng() * (high - low + 1));
}

const REFERENCE_WHITESPACE = new Set("\t\n\v\f\r                  　﻿");

function referenceTrim(value: string): string {
	let start = 0;
	let end = value.length;
	while (start < end && REFERENCE_WHITESPACE.has(value[start] as string)) {
		start += 1;
	}
	while (end > start && REFERENCE_WHITESPACE.has(value[end - 1] as string)) {
		end -= 1;
	}
	return value.slice(start, end);
}

function referenceParse(value: string, max: number): number | undefined {
	const trimmed = referenceTrim(value);
	if (trimmed.length === 0) return undefined;
	for (const char of trimmed) {
		if (char < "0" || char > "9") return undefined;
	}
	const exact = BigInt(trimmed);
	if (exact <= 0n || exact > BigInt(max)) return undefined;
	return Number(exact);
}

function generateEnvString(rng: Rng): string {
	const digits = (length: number) =>
		Array.from({ length }, () => String(between(rng, 0, 9))).join("");
	const body = pick(rng, [
		() => String(between(rng, 1, 9999)),
		() => digits(between(rng, 1, 5)),
		() => `${"0".repeat(between(rng, 1, 4))}${between(rng, 1, 999)}`,
		() => pick(rng, ["0", "00", "1", "01", "65535", "65536", "65537", "99999"]),
		() =>
			pick(rng, [
				"9007199254740990",
				"9007199254740991",
				"9007199254740992",
				"9007199254740993",
				"18014398509481984",
			]),
		() => digits(between(rng, 17, 40)),
		() => `${between(rng, 0, 99)}.${between(rng, 0, 99)}`,
		() => pick(rng, ["1.0", "5.", ".5", "1.5e1", "10.00"]),
		() =>
			`${between(rng, 1, 9)}${pick(rng, ["e", "E", "e+", "e-"])}${between(rng, 0, 4)}`,
		() => pick(rng, ["0x10", "0XFF", "0b11", "0o17", "0x", "1_000", "1,000"]),
		() => pick(rng, ["NaN", "Infinity", "-Infinity", "null", "true", "abc"]),
		() => pick(rng, ["１２３", "٣", "²", "١٢٣", "१२", "12３"]),
		() =>
			`${between(rng, 1, 999)}${pick(rng, ["abc", "px", "ms", " 5", "\n5", "-", "+"])}`,
		() => pick(rng, ["", " ", "\t", "\n"]),
	])();
	const sign = pick(rng, ["", "", "", "", "", "+", "-", "−"]);
	const pad = () =>
		pick(rng, ["", "", "", " ", "  ", "\t", "\n", " ", "﻿", " "]);
	return `${pad()}${sign}${body}${pad()}`;
}

describe("seeded env integer corpus (FZ7)", () => {
	const SAMPLES = 3000;

	afterEach(() => {
		resetEnv();
	});

	it("getServerConfig never accepts an integer the reference rejects", () => {
		const rng = mulberry32(0xf27_0004);
		const targets = [
			{ name: "PORT", key: "port", fallback: 3000, max: 65535 },
			{
				name: "MCP_SHUTDOWN_TIMEOUT_MS",
				key: "shutdownTimeout",
				fallback: 10_000,
				max: Number.MAX_SAFE_INTEGER,
			},
			{
				name: "MCP_MAX_SESSIONS",
				key: "maxSessions",
				fallback: 100,
				max: Number.MAX_SAFE_INTEGER,
			},
		] as const;
		let accepted = 0;
		let rejected = 0;
		let stricter = 0;

		for (let i = 0; i < SAMPLES; i += 1) {
			const target = pick(rng, targets);
			const raw = generateEnvString(rng);
			resetEnv();
			delete process.env.PORT;
			delete process.env.MCP_PORT;
			delete process.env.MCP_SHUTDOWN_TIMEOUT_MS;
			delete process.env.MCP_MAX_SESSIONS;
			process.env[target.name] = raw;

			// An unset-equivalent value takes the default. PORT treats a
			// whitespace-only value as unset; the other two reject it.
			const usesDefault =
				raw === "" || (target.name === "PORT" && referenceTrim(raw) === "");
			const reference = usesDefault
				? target.fallback
				: referenceParse(raw, target.max);

			let actual: number | undefined;
			try {
				actual = getServerConfig()[target.key];
			} catch (error) {
				assert.match(
					(error as Error).message,
					new RegExp(`Invalid ${target.name} value`),
					JSON.stringify(raw),
				);
			}

			const label = `${target.name}=${JSON.stringify(raw)}`;
			if (actual === undefined) {
				rejected += 1;
				if (reference !== undefined) stricter += 1;
			} else {
				accepted += 1;
				assert.equal(
					actual,
					reference,
					`accepted what the reference rejects: ${label}`,
				);
			}
		}

		assert.ok(accepted > 500, `accepted: ${accepted}`);
		assert.ok(rejected > 500, `rejected: ${rejected}`);
		assert.equal(stricter, 0, "implementation is stricter than the reference");
	});
});

describe("Logger level filtering", () => {
	afterEach(() => {
		resetEnv();
	});

	it("defaults invalid levels to info and writes structured entries", async () => {
		process.env.LOG_LEVEL = "verbose";
		const { Logger } = await import("../src/lib/logger.js");
		const originalWrite = process.stderr.write;
		const writes: string[] = [];
		process.stderr.write = ((chunk: string | Uint8Array) => {
			writes.push(String(chunk));
			return true;
		}) as typeof process.stderr.write;

		try {
			Logger.debug("debug message");
			Logger.info("info message", { requestId: "request-1" });
			Logger.warn("warn message", { statusCode: 429 });
			Logger.error("error message", { error: "upstream failure" });
		} finally {
			process.stderr.write = originalWrite;
		}

		const entries = writes.map(
			(write) => JSON.parse(write) as Record<string, unknown>,
		);
		assert.deepEqual(
			entries.map((entry) => entry.level),
			["info", "warn", "error"],
		);
		assert.equal(entries[0]?.requestId, "request-1");
		assert.equal(entries.at(-1)?.message, "error message");
		assert.equal(entries.at(-1)?.error, "upstream failure");
	});

	// The level is cached when logger.ts loads, so each case imports a fresh
	// copy of the module under its own LOG_LEVEL.
	let loads = 0;
	async function emitAll(level: string | undefined): Promise<string[]> {
		if (level === undefined) {
			delete process.env.LOG_LEVEL;
		} else {
			process.env.LOG_LEVEL = level;
		}
		loads += 1;
		const { Logger: fresh } = (await import(
			`../src/lib/logger.js?load=${loads}`
		)) as typeof import("../src/lib/logger.js");
		const originalWrite = process.stderr.write;
		const writes: string[] = [];
		process.stderr.write = ((chunk: string | Uint8Array) => {
			writes.push(String(chunk));
			return true;
		}) as typeof process.stderr.write;
		try {
			fresh.debug("d");
			fresh.info("i");
			fresh.warn("w");
			fresh.error("e");
		} finally {
			process.stderr.write = originalWrite;
		}
		return writes;
	}

	function levelsOf(writes: string[]): unknown[] {
		return writes.map(
			(write) => (JSON.parse(write) as { level: unknown }).level,
		);
	}

	it("emits only entries at or above each configured level", async () => {
		const expected: Record<string, string[]> = {
			debug: ["debug", "info", "warn", "error"],
			info: ["info", "warn", "error"],
			warn: ["warn", "error"],
			error: ["error"],
		};
		for (const [level, levels] of Object.entries(expected)) {
			assert.deepEqual(levelsOf(await emitAll(level)), levels, level);
		}
	});

	it("reads the level case-insensitively", async () => {
		assert.deepEqual(levelsOf(await emitAll("DEBUG")), [
			"debug",
			"info",
			"warn",
			"error",
		]);
		assert.deepEqual(levelsOf(await emitAll("Warn")), ["warn", "error"]);
	});

	it("falls back to info when LOG_LEVEL is unset or not a level", async () => {
		for (const level of [undefined, "", "verbose", "trace"]) {
			assert.deepEqual(
				levelsOf(await emitAll(level)),
				["info", "warn", "error"],
				String(level),
			);
		}
	});

	it("falls back to info when LOG_LEVEL names a prototype property", async () => {
		for (const level of ["constructor", "__proto__"]) {
			assert.deepEqual(
				levelsOf(await emitAll(level)),
				["info", "warn", "error"],
				level,
			);
		}
	});

	it("writes one newline-terminated JSON line with a current ISO timestamp", async () => {
		const before = Date.now();
		const [line] = await emitAll("error");
		const after = Date.now();

		assert.ok(line?.endsWith("}\n"));
		assert.equal(line.indexOf("\n"), line.length - 1);
		const entry = JSON.parse(line) as { timestamp: string; message: string };
		assert.equal(entry.message, "e");
		assert.equal(new Date(entry.timestamp).toISOString(), entry.timestamp);
		const stamped = Date.parse(entry.timestamp);
		assert.ok(stamped >= before && stamped <= after, entry.timestamp);
	});
});
