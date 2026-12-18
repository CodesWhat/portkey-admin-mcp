import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { after, afterEach, beforeEach, describe, it, mock } from "node:test";
import { Logger } from "../src/lib/logger.js";

// Hand-mutation (MT2) regression tests for the guards in src/lib/security.ts.
// Each test pins a branch, boundary or normalization that the other security
// suites let a mutant slip past.
//
// MT30 (Stryker run 49460719673 on dev/0.16) left 21 survivors in
// src/lib/security.ts. None of them can change observable behaviour, so none
// has a test. Line numbers are those of that run. A scratch differential over
// every string up to six characters from `[ ] : 0 1 a A . <space>` confirmed
// the lines 44, 47 and 51 claims below.
//
// - 34 `protocol.toLowerCase()` to `toUpperCase()`: URL already lowercases the
//   protocol, and the value is only compared with another value that took the
//   same path.
// - 38 `catch {}` in parseOriginParts: it then returns undefined instead of
//   null. Both callers only test the result for truthiness.
// - 44 `value.trim()` to `value`: normalizeHostWithoutPort only sees allow-list
//   entries, and parseOrigins already trimmed those. Only a caller that pushes
//   into the array getAllowedOrigins() returns could tell, and MT37 does that
//   in "trims an entry pushed onto the live allow-list", so it is killed.
// - 47 (three mutants, one never covered): with no closing bracket, falling
//   through gives a remainder equal to the whole entry, which starts with `[`,
//   so it matches neither remainder test and returns `normalized` anyway.
//   `bracketEnd <= 0` differs only at 0, and an entry starting with `[` cannot
//   have `]` at index 0.
// - 51 `remainder === ""` to false, and the emptied `""`: an empty remainder
//   then takes the else branch, which returns `normalized`, the same string as
//   `normalized.slice(0, bracketEnd + 1)` when nothing follows the bracket.
// - 77 `match[2] !== undefined` to true: a missing port is undefined, Number()
//   turns it into NaN, and NaN fails both range comparisons.
// - 157 `hostWithoutPort === null` to false or an empty block: every allow-list
//   comparison then runs against null and fails, so the result is still false.
// - 320 `if (timeout)` to true: the Promise executor runs synchronously, so
//   `timeout` is always set by the time `finally` runs.
// - 353 the `?? ""` fallback: the regex rejects "" and the replacement alike.
// - 454 to 458 the "utf8" arguments of the five hash updates: an empty input
//   encoding falls back to utf8 in Buffer.from, and the digests are equal.
// - 535 `{ allowed: false }` to `{}`: the only reader tests it for truthiness.
// - 575 `!rateLimitRedisClient` to true: the client is only ever set together
//   with rateLimitRedisCreatePromise and cleared with it, so `??=` keeps the
//   same promise and the await yields the same client. Only the tick count
//   changes.
// - 705 the catch body in closeRateLimitStore: the `.catch` on the create
//   promise already cleared it before the rejection reaches this await, and
//   `!rateLimitRedisClient` returns right after.
//
// MT37 (first sharded run 49544165726 on dev/0.16 at ea88621) left 23
// survivors in src/lib/security.ts. 20 are the MT30 ones above, still
// equivalent, and 44 is now killed. These 2 are new, so they are recorded here.
//
// - 702 (two mutants) `!rateLimitRedisClient && rateLimitRedisCreatePromise`
//   to true, and `&&` to `||`, in closeRateLimitStore: the client and the
//   create promise are set together by getRateLimitRedisClient (promise first,
//   client after it resolves), cleared together at the end of this function,
//   and the `.catch` clears only the promise while the client is still unset.
//   So the states are both unset, promise only, or both set. With both unset the
//   mutant awaits undefined and writes undefined over undefined. With both set
//   it awaits the promise the client came from and writes the same client back.
//   Only a client set with no promise would differ, and nothing produces that.

const MANAGED_ENV_KEYS = [
	"ALLOWED_ORIGINS",
	"CORS_ORIGIN",
	"MCP_REDIS_URL",
	"NODE_ENV",
	"RATE_LIMIT_ENABLED",
	"RATE_LIMIT_MAX",
	"RATE_LIMIT_MAX_BUCKETS",
	"RATE_LIMIT_REDIS_KEY_PREFIX",
	"RATE_LIMIT_REDIS_URL",
	"RATE_LIMIT_REFILL",
	"RATE_LIMIT_SINGLE_PROCESS",
	"RATE_LIMIT_STORE",
	"RATE_LIMIT_WINDOW_MS",
	"REDIS_URL",
] as const;

const ORIGINAL_ENV = { ...process.env };

function clearManagedEnv(): void {
	for (const key of MANAGED_ENV_KEYS) {
		delete process.env[key];
	}
}

clearManagedEnv();
process.env.NODE_ENV = "test";

interface FakeRedisClient {
	isOpen: boolean;
	connectCalls: number;
	closeCalls: number;
	evalCalls: number;
	connect(): Promise<unknown>;
	close(): Promise<unknown>;
	eval(
		script: string,
		options: { keys: string[]; arguments: string[] },
	): Promise<unknown>;
	on(event: "error", listener: (error: unknown) => void): FakeRedisClient;
}

function createFakeRedisClient(options?: {
	isOpen?: boolean;
	connectDelayMs?: number;
	connectError?: Error;
	evalResult?: unknown;
}): FakeRedisClient {
	const client: FakeRedisClient = {
		isOpen: options?.isOpen ?? false,
		connectCalls: 0,
		closeCalls: 0,
		evalCalls: 0,
		async connect() {
			client.connectCalls += 1;
			if (options?.connectDelayMs) {
				await new Promise((resolve) =>
					setTimeout(resolve, options.connectDelayMs),
				);
			}
			if (options?.connectError) {
				throw options.connectError;
			}
			client.isOpen = true;
		},
		async close() {
			client.closeCalls += 1;
			client.isOpen = false;
		},
		async eval() {
			client.evalCalls += 1;
			return options?.evalResult ?? [1, 0];
		},
		on() {
			return client;
		},
	};
	return client;
}

let redisFactory: () => FakeRedisClient = () => {
	throw new Error("Unexpected Redis client creation");
};
let redisFactoryCalls = 0;
const factoryName = "__portkeySecurityGuardsRedisFactory";
(globalThis as Record<string, unknown>)[factoryName] = () => {
	redisFactoryCalls += 1;
	return redisFactory();
};
const fakeRedisModuleUrl = `data:text/javascript,${encodeURIComponent(
	`export const createClient = (options) => globalThis.${factoryName}(options);`,
)}`;
const moduleHooks = registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "redis") {
			return { shortCircuit: true, url: fakeRedisModuleUrl };
		}
		return nextResolve(specifier, context);
	},
});

const security = await import("../src/lib/security.js");

async function configure(
	env: Partial<Record<(typeof MANAGED_ENV_KEYS)[number], string>>,
): Promise<void> {
	clearManagedEnv();
	process.env.NODE_ENV = "test";
	for (const [key, value] of Object.entries(env)) {
		process.env[key] = value;
	}
	await security.resetSecurityStateForTest();
}

beforeEach(() => {
	redisFactory = () => {
		throw new Error("Unexpected Redis client creation");
	};
	redisFactoryCalls = 0;
});

afterEach(async () => {
	mock.restoreAll();
	clearManagedEnv();
	process.env.NODE_ENV = "test";
	await security.resetSecurityStateForTest();
});

after(async () => {
	await security.closeRateLimitStore();
	moduleHooks.deregister();
	delete (globalThis as Record<string, unknown>)[factoryName];
	process.env = { ...ORIGINAL_ENV };
});

function createRequest(options: { path?: string; ip?: string | undefined }) {
	return {
		headers: {},
		ip: "ip" in options ? options.ip : "192.0.2.1",
		method: "POST",
		path: options.path ?? "/mcp",
	};
}

function createResponse() {
	const state: {
		statusCode?: number;
		body?: unknown;
		headers: Record<string, string>;
	} = { headers: {} };
	return {
		state,
		response: {
			locals: {} as Record<string, unknown>,
			setHeader(name: string, value: string) {
				state.headers[name] = value;
				return this;
			},
			status(statusCode: number) {
				state.statusCode = statusCode;
				return this;
			},
			json(body: unknown) {
				state.body = body;
				return this;
			},
		},
	};
}

type Middleware = typeof security.rateLimitMiddleware;

async function hit(
	middleware: Middleware,
	options: { path?: string; ip?: string | undefined } = {},
): Promise<{ allowed: boolean; status?: number; retryAfter?: string }> {
	const { response, state } = createResponse();
	let nextCalls = 0;
	await middleware(createRequest(options) as never, response as never, () => {
		nextCalls += 1;
	});
	return {
		allowed: nextCalls === 1,
		status: state.statusCode,
		retryAfter: state.headers["Retry-After"],
	};
}

function useClock(start: number): { set(value: number): void } {
	let now = start;
	mock.method(Date, "now", () => now);
	return {
		set(value: number) {
			now = value;
		},
	};
}

const DEFAULT_ORIGINS = [
	"http://localhost",
	"https://localhost",
	"http://127.0.0.1",
	"https://127.0.0.1",
	"http://[::1]",
	"https://[::1]",
];

describe("allowed-origin resolution", () => {
	it("falls back to the defaults when ALLOWED_ORIGINS is empty, ignoring CORS_ORIGIN", async () => {
		await configure({
			ALLOWED_ORIGINS: "",
			CORS_ORIGIN: "http://corp.example",
		});
		assert.deepEqual(security.getAllowedOrigins(), DEFAULT_ORIGINS);
	});

	it("uses CORS_ORIGIN only when ALLOWED_ORIGINS is unset", async () => {
		await configure({ CORS_ORIGIN: "http://corp.example" });
		assert.deepEqual(security.getAllowedOrigins(), ["http://corp.example"]);
	});

	it("falls back to the defaults when the list has no usable entries", async () => {
		await configure({ ALLOWED_ORIGINS: " , ," });
		assert.deepEqual(security.getAllowedOrigins(), DEFAULT_ORIGINS);
	});

	it("trims entries and drops blanks", async () => {
		await configure({
			ALLOWED_ORIGINS: "  http://a.example , ,http://b.example  ",
		});
		assert.deepEqual(security.getAllowedOrigins(), [
			"http://a.example",
			"http://b.example",
		]);
	});
});

describe("Host header guards", () => {
	it("accepts ports 1 and 65535 and rejects 0 and 65536", async () => {
		await configure({ ALLOWED_ORIGINS: "http://localhost" });
		assert.equal(security.isAllowedHost("localhost:1"), true);
		assert.equal(security.isAllowedHost("localhost:65535"), true);
		assert.equal(security.isAllowedHost("localhost:0"), false);
		assert.equal(security.isAllowedHost("localhost:65536"), false);

		await configure({ ALLOWED_ORIGINS: "http://[::1]" });
		assert.equal(security.isAllowedHost("[::1]:0"), false);
		assert.equal(security.isAllowedHost("[::1]:65535"), true);
	});

	it("rejects control characters even when an unparsable allow-list entry carries them", async () => {
		await configure({ ALLOWED_ORIGINS: "ex\u0001ample.com" });
		assert.equal(security.isAllowedHost("ex\u0001ample.com"), false);
		assert.equal(security.isAllowedHost("ex\u0000ample.com"), false);
	});

	it("strips the port from allow-list entries that are not URLs", async () => {
		await configure({ ALLOWED_ORIGINS: "ex_ample.com:8080" });
		assert.equal(security.isAllowedHost("ex_ample.com"), true);
		assert.equal(security.isAllowedHost("ex_ample.com:9090"), true);
		assert.equal(security.isAllowedHost("other.com"), false);
	});

	it("only strips a bracketed IPv6 port when it is numeric, and lowercases the entry", async () => {
		await configure({ ALLOWED_ORIGINS: "[::1]:abc" });
		assert.equal(security.isAllowedHost("[::1]"), false);

		await configure({ ALLOWED_ORIGINS: "[::1]:8080" });
		assert.equal(security.isAllowedHost("[::1]"), true);

		await configure({ ALLOWED_ORIGINS: "[FE80::1]:9" });
		assert.equal(security.isAllowedHost("[fe80::1]"), true);
	});

	it("trims an entry pushed onto the live allow-list after it was parsed (MT37)", async () => {
		await configure({ ALLOWED_ORIGINS: "http://corp.example" });
		security.getAllowedOrigins().push(" [FE80::1]:8080 ");
		assert.equal(security.isAllowedHost("[fe80::1]"), true);
		assert.equal(security.isAllowedHost("[fe80::2]"), false);
	});
});

describe("rate-limit environment parsing", () => {
	it("rejects non-decimal numeric forms and zero, and trims valid values", async () => {
		await configure({
			RATE_LIMIT_MAX: "1e3",
			RATE_LIMIT_WINDOW_MS: "0x10",
			RATE_LIMIT_REFILL: "0",
			RATE_LIMIT_MAX_BUCKETS: " 7 ",
		});
		const config = security.getRateLimitConfig();
		assert.equal(config.maxTokens, 60);
		assert.equal(config.windowMs, 60000);
		assert.equal(config.refillRate, 60);
		assert.equal(config.maxBuckets, 7);
	});

	it("normalizes the store name and treats a blank one as memory", async () => {
		await configure({
			RATE_LIMIT_STORE: " REDIS ",
			RATE_LIMIT_REDIS_URL: "redis://cache.example:6379",
		});
		assert.equal(security.getRateLimitConfig().store, "redis");

		await configure({ RATE_LIMIT_STORE: "" });
		assert.equal(security.getRateLimitConfig().store, "memory");

		await configure({ RATE_LIMIT_STORE: "Memory" });
		assert.equal(security.getRateLimitConfig().store, "memory");

		await assert.rejects(
			configure({ RATE_LIMIT_STORE: "sqlite" }),
			/Invalid RATE_LIMIT_STORE value: sqlite/,
		);
	});

	it("picks the Redis URL in RATE_LIMIT, MCP, REDIS order and ignores blank values", async () => {
		const all = {
			RATE_LIMIT_STORE: "redis",
			RATE_LIMIT_REDIS_URL: "redis://first.example",
			MCP_REDIS_URL: "redis://second.example",
			REDIS_URL: "redis://third.example",
		};
		await configure(all);
		assert.equal(
			security.getRateLimitConfig().redisUrl,
			"redis://first.example",
		);

		await configure({ ...all, RATE_LIMIT_REDIS_URL: "   " });
		assert.equal(
			security.getRateLimitConfig().redisUrl,
			"redis://second.example",
		);

		await configure({
			...all,
			RATE_LIMIT_REDIS_URL: "",
			MCP_REDIS_URL: "  ",
		});
		assert.equal(
			security.getRateLimitConfig().redisUrl,
			"redis://third.example",
		);

		await configure({
			...all,
			RATE_LIMIT_REDIS_URL: "  redis://padded.example  ",
		});
		assert.equal(
			security.getRateLimitConfig().redisUrl,
			"redis://padded.example",
		);
	});

	it("requires rediss:// in production regardless of NODE_ENV case or padding", async () => {
		for (const nodeEnv of ["production", " production ", "PRODUCTION"]) {
			await assert.rejects(
				configure({
					NODE_ENV: nodeEnv,
					RATE_LIMIT_STORE: "redis",
					RATE_LIMIT_REDIS_URL: "redis://cache.example",
				}),
				/must use rediss:\/\/ in production/,
				nodeEnv,
			);
		}
		process.env.NODE_ENV = "production";
		await configure({
			NODE_ENV: "production",
			RATE_LIMIT_STORE: "redis",
			RATE_LIMIT_REDIS_URL: "rediss://cache.example",
		});
		assert.equal(
			security.getRateLimitConfig().redisUrl,
			"rediss://cache.example",
		);
	});

	it("requires explicit single-process opt-in for production memory limiting", async () => {
		for (const nodeEnv of ["production", " production ", "PRODUCTION"]) {
			await assert.rejects(
				configure({ NODE_ENV: nodeEnv }),
				/requires RATE_LIMIT_SINGLE_PROCESS=true/,
				nodeEnv,
			);
		}
		for (const optIn of ["true", " true ", "TRUE", "Yes", "1"]) {
			await configure({
				NODE_ENV: "production",
				RATE_LIMIT_SINGLE_PROCESS: optIn,
			});
		}
		for (const notOptIn of ["10", "untrue", "no1", "false", "0", ""]) {
			await assert.rejects(
				configure({
					NODE_ENV: "production",
					RATE_LIMIT_SINGLE_PROCESS: notOptIn,
				}),
				/requires RATE_LIMIT_SINGLE_PROCESS=true/,
				notOptIn,
			);
		}
	});

	it("does not demand the opt-in when rate limiting is disabled", async () => {
		await configure({ NODE_ENV: "production", RATE_LIMIT_ENABLED: "false" });
		assert.equal(security.getRateLimitConfig().enabled, false);
	});

	it("trims the Redis key prefix and falls back when it is blank", async () => {
		await configure({ RATE_LIMIT_REDIS_KEY_PREFIX: "   " });
		assert.equal(
			security.getRateLimitConfig().redisKeyPrefix,
			"mcp:rate-limit",
		);
		await configure({ RATE_LIMIT_REDIS_KEY_PREFIX: " custom " });
		assert.equal(security.getRateLimitConfig().redisKeyPrefix, "custom");
	});
});

describe("in-memory token bucket math", () => {
	it("caps refilled tokens at the burst size", async () => {
		await configure({
			RATE_LIMIT_MAX: "2",
			RATE_LIMIT_WINDOW_MS: "60000",
			RATE_LIMIT_REFILL: "60",
		});
		const clock = useClock(1_000_000);
		assert.equal((await hit(security.rateLimitMiddleware)).allowed, true);
		clock.set(1_010_000);
		assert.equal((await hit(security.rateLimitMiddleware)).allowed, true);
		assert.equal((await hit(security.rateLimitMiddleware)).allowed, true);
		assert.equal((await hit(security.rateLimitMiddleware)).allowed, false);
	});

	it("keeps sub-token elapsed time and floors fractional refills", async () => {
		await configure({
			RATE_LIMIT_MAX: "1",
			RATE_LIMIT_WINDOW_MS: "60000",
			RATE_LIMIT_REFILL: "1",
		});
		const clock = useClock(1_000_000);
		assert.equal((await hit(security.rateLimitMiddleware)).allowed, true);
		clock.set(1_040_000);
		assert.equal((await hit(security.rateLimitMiddleware)).allowed, false);
		clock.set(1_070_000);
		assert.equal((await hit(security.rateLimitMiddleware)).allowed, true);
	});

	it("rounds Retry-After up at both steps", async () => {
		await configure({
			RATE_LIMIT_MAX: "1",
			RATE_LIMIT_WINDOW_MS: "6001",
			RATE_LIMIT_REFILL: "3",
		});
		useClock(1_000_000);
		assert.equal((await hit(security.rateLimitMiddleware)).allowed, true);
		const rejected = await hit(security.rateLimitMiddleware);
		assert.equal(rejected.status, 429);
		assert.equal(rejected.retryAfter, "3");
	});

	it("keeps probes out of the principal limiter even when its bucket is spent", async () => {
		await configure({ RATE_LIMIT_MAX: "1" });
		useClock(1_000_000);
		assert.equal(
			(await hit(security.principalRateLimitMiddleware, { path: "/mcp" }))
				.allowed,
			true,
		);
		assert.equal(
			(await hit(security.principalRateLimitMiddleware, { path: "/mcp" }))
				.allowed,
			false,
		);
		for (const path of ["/ready", "/health", "/HEALTH/"]) {
			assert.equal(
				(await hit(security.principalRateLimitMiddleware, { path })).allowed,
				true,
				path,
			);
		}
	});

	it("limits the principal scope on non-MCP paths but not the authentication scope", async () => {
		await configure({ RATE_LIMIT_MAX: "1" });
		useClock(1_000_000);
		assert.equal(
			(await hit(security.principalRateLimitMiddleware, { path: "/status" }))
				.allowed,
			true,
		);
		assert.equal(
			(await hit(security.principalRateLimitMiddleware, { path: "/status" }))
				.status,
			429,
		);
		for (let i = 0; i < 3; i += 1) {
			assert.equal(
				(await hit(security.rateLimitMiddleware, { path: "/status" })).allowed,
				true,
			);
		}
	});

	it("buckets a missing and an empty client IP together", async () => {
		await configure({ RATE_LIMIT_MAX: "1" });
		useClock(1_000_000);
		assert.equal(
			(await hit(security.rateLimitMiddleware, { ip: undefined })).allowed,
			true,
		);
		const second = await hit(security.rateLimitMiddleware, { ip: "" });
		assert.equal(second.status, 429);
	});
});

describe("in-memory bucket table limits", () => {
	const tableEnv = {
		RATE_LIMIT_MAX: "1",
		RATE_LIMIT_WINDOW_MS: "60000",
		RATE_LIMIT_REFILL: "1",
		RATE_LIMIT_MAX_BUCKETS: "1",
	};

	it("keeps a bucket exactly at the stale threshold and evicts it one millisecond later", async () => {
		await configure(tableEnv);
		const clock = useClock(1_000_000);
		assert.equal(
			(await hit(security.rateLimitMiddleware, { ip: "192.0.2.10" })).allowed,
			true,
		);
		clock.set(1_000_000 + 120_000);
		assert.equal(
			(await hit(security.rateLimitMiddleware, { ip: "192.0.2.11" })).allowed,
			true,
		);
		// Not stale yet, so the second newcomer shares the spent overflow bucket.
		assert.equal(
			(await hit(security.rateLimitMiddleware, { ip: "192.0.2.12" })).status,
			429,
		);

		await configure(tableEnv);
		const later = useClock(2_000_000);
		assert.equal(
			(await hit(security.rateLimitMiddleware, { ip: "192.0.2.10" })).allowed,
			true,
		);
		later.set(2_000_000 + 120_001);
		assert.equal(
			(await hit(security.rateLimitMiddleware, { ip: "192.0.2.11" })).allowed,
			true,
		);
		assert.equal(
			(await hit(security.rateLimitMiddleware, { ip: "192.0.2.12" })).allowed,
			true,
		);
	});

	it("sweeps stale buckets from the unref'd five-minute cleanup timer", async () => {
		await configure(tableEnv);
		let sweep: (() => void) | undefined;
		let intervalMs: number | undefined;
		let unrefCalls = 0;
		const interval = mock.method(globalThis, "setInterval", ((
			callback: () => void,
			ms: number,
		) => {
			sweep = callback;
			intervalMs = ms;
			return {
				unref() {
					unrefCalls += 1;
				},
			};
		}) as never);
		// A cache-busting query loads a second copy of the module, whose
		// import-time timer is the one captured above.
		const freshSpecifier = "../src/lib/security.js?periodic-cleanup";
		const fresh = (await import(freshSpecifier)) as typeof security;
		interval.mock.restore();

		assert.equal(intervalMs, 5 * 60 * 1000);
		assert.equal(unrefCalls, 1, "the timer must not hold the process open");
		assert.ok(sweep, "the module registers a cleanup callback");

		const clock = useClock(1_000_000);
		assert.equal(
			(await hit(fresh.rateLimitMiddleware, { ip: "192.0.2.10" })).allowed,
			true,
		);
		assert.equal(fresh.getRateLimitBucketCountForTest(), 1);

		// Exactly at the threshold the bucket survives the sweep.
		clock.set(1_000_000 + 120_000);
		sweep?.();
		assert.equal(fresh.getRateLimitBucketCountForTest(), 1);

		clock.set(1_000_000 + 120_001);
		sweep?.();
		assert.equal(fresh.getRateLimitBucketCountForTest(), 0);
	});

	it("reclaims stale buckets as soon as the table is exactly full", async () => {
		await configure(tableEnv);
		const clock = useClock(1_000_000);
		await hit(security.rateLimitMiddleware, { ip: "192.0.2.10" });
		clock.set(1_000_000 + 120_001);
		await hit(security.rateLimitMiddleware, { ip: "192.0.2.11" });
		// 192.0.2.11 owns the freed slot, so the next newcomer gets a fresh
		// overflow bucket instead of inheriting a spent one.
		assert.equal(
			(await hit(security.rateLimitMiddleware, { ip: "192.0.2.12" })).allowed,
			true,
		);
		assert.equal(security.getRateLimitBucketCountForTest(), 1);
	});

	it("keeps a spent overflow bucket exactly at the stale threshold", async () => {
		await configure({
			RATE_LIMIT_MAX: "3",
			RATE_LIMIT_WINDOW_MS: "60000",
			RATE_LIMIT_REFILL: "1",
			RATE_LIMIT_MAX_BUCKETS: "1",
		});
		const clock = useClock(1_000_000);
		await hit(security.rateLimitMiddleware, { ip: "192.0.2.10" });
		clock.set(1_000_001);
		for (let i = 0; i < 3; i += 1) {
			assert.equal(
				(await hit(security.rateLimitMiddleware, { ip: "192.0.2.11" })).allowed,
				true,
			);
		}
		assert.equal(
			(await hit(security.rateLimitMiddleware, { ip: "192.0.2.11" })).allowed,
			false,
		);

		clock.set(1_000_001 + 120_000);
		// This one reclaims the stale first bucket and takes the freed slot.
		assert.equal(
			(await hit(security.rateLimitMiddleware, { ip: "192.0.2.12" })).allowed,
			true,
		);
		// The overflow bucket is exactly at the threshold, so it is kept and only
		// the two tokens earned over two windows are available.
		let allowed = 0;
		for (let i = 0; i < 4; i += 1) {
			if (
				(await hit(security.rateLimitMiddleware, { ip: "192.0.2.13" })).allowed
			) {
				allowed += 1;
			}
		}
		assert.equal(allowed, 2);
	});
});

describe("Redis rate-limit store guards", () => {
	const redisEnv = {
		RATE_LIMIT_STORE: "redis",
		RATE_LIMIT_REDIS_URL: "redis://cache.example:6379",
	};

	it("treats only an exact 1 from the script as allowed", async () => {
		const client = createFakeRedisClient();
		const options = {
			key: "k",
			maxTokens: 1,
			windowMs: 1000,
			refillRate: 1,
			now: 1,
		};
		for (const [value, allowed] of [
			[2, false],
			[1, true],
			[0, false],
			["1", true],
		] as const) {
			client.eval = async () => [value, 0];
			assert.deepEqual(
				await security.consumeRedisRateLimitToken(client, options),
				{ allowed },
				String(value),
			);
		}
	});

	it("waits for a slow script under the default timeout and clears its timer", async () => {
		const client = createFakeRedisClient();
		client.eval = async () => {
			await new Promise((resolve) => setTimeout(resolve, 40));
			return [1, 0];
		};
		const originalSetTimeout = globalThis.setTimeout;
		const commandTimers: unknown[] = [];
		const schedule = mock.method(
			globalThis,
			"setTimeout",
			(callback: () => void, delay?: number) => {
				const handle = originalSetTimeout(callback, delay);
				if (delay === 5_000) commandTimers.push(handle);
				return handle;
			},
		);
		const clear = mock.method(globalThis, "clearTimeout");
		let result: unknown;
		try {
			result = await security.consumeRedisRateLimitToken(client, {
				key: "k",
				maxTokens: 1,
				windowMs: 1000,
				refillRate: 1,
				now: 1,
			});
		} finally {
			schedule.mock.restore();
		}
		assert.deepEqual(result, { allowed: true });
		assert.equal(commandTimers.length, 1, "one command timer is scheduled");
		assert.ok(
			clear.mock.calls.some((call) => call.arguments[0] === commandTimers[0]),
			"the command timer handle should be cleared",
		);
	});

	it("fails closed with 503 when the configured Redis URL has gone missing", async () => {
		await configure(redisEnv);
		security.getRateLimitConfig().redisUrl = undefined;
		redisFactory = () => createFakeRedisClient();
		const { response, state } = createResponse();
		let nextCalls = 0;
		await security.rateLimitMiddleware(
			createRequest({}) as never,
			response as never,
			() => {
				nextCalls += 1;
			},
		);
		assert.equal(nextCalls, 0);
		assert.equal(state.statusCode, 503);
		assert.equal(redisFactoryCalls, 0);
	});

	it("does not reconnect a client that is already open", async () => {
		await configure(redisEnv);
		const client = createFakeRedisClient({ isOpen: true });
		redisFactory = () => client;
		assert.equal((await hit(security.rateLimitMiddleware)).allowed, true);
		assert.equal(client.connectCalls, 0);
		assert.equal(client.evalCalls, 1);
	});

	it("closes a client whose creation is still in flight", async () => {
		await configure(redisEnv);
		const client = createFakeRedisClient();
		redisFactory = () => client;
		const pending = hit(security.rateLimitMiddleware);
		await security.closeRateLimitStore();
		assert.equal(client.closeCalls, 1);
		assert.equal(client.isOpen, false);
		await pending;
	});

	it("waits for an in-flight connect before closing", async () => {
		await configure(redisEnv);
		const client = createFakeRedisClient({ connectDelayMs: 30 });
		redisFactory = () => client;
		const pending = hit(security.rateLimitMiddleware);
		const deadline = Date.now() + 2_000;
		while (client.connectCalls === 0) {
			if (Date.now() > deadline) {
				assert.fail("the rate limiter never attempted to connect");
			}
			await new Promise((resolve) => setImmediate(resolve));
		}
		await security.closeRateLimitStore();
		assert.equal(client.closeCalls, 1);
		assert.equal(client.isOpen, false);
		await pending;
	});

	it("swallows a failed in-flight connect while closing and leaves nothing to close", async () => {
		await configure(redisEnv);
		const client = createFakeRedisClient({
			connectDelayMs: 30,
			connectError: new Error("connect refused"),
		});
		redisFactory = () => client;
		const pending = hit(security.rateLimitMiddleware);
		const deadline = Date.now() + 2_000;
		while (client.connectCalls === 0) {
			if (Date.now() > deadline) {
				assert.fail("the rate limiter never attempted to connect");
			}
			await new Promise((resolve) => setImmediate(resolve));
		}
		await security.closeRateLimitStore();
		assert.equal(client.closeCalls, 0, "a never-opened client isn't closed");
		assert.equal(client.isOpen, false);
		assert.equal((await pending).status, 503, "the request fails closed");
	});
});

// ---------------------------------------------------------------------------
// FZ7 seeded corpus. Dependency-free (mulberry32), deterministic, and judged
// against small independent models instead of the implementation's own math.
// ---------------------------------------------------------------------------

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

// Token-bucket model, from the documented semantics. A bucket starts full at
// `maxTokens`. Elapsed time earns `refillRate` tokens per `windowMs`, only
// whole tokens count, and the clock only moves forward when at least one whole
// token was earned (so sub-token time is never lost). Tokens never exceed
// `maxTokens`. A request spends one token or is rejected with 429 and
// Retry-After = ceil(ceil(windowMs / refillRate) / 1000) seconds. The table
// holds `maxBuckets` clients; a newcomer arriving at a full table first
// evicts buckets idle for more than 2 * windowMs (strictly), and if the table
// is still full it shares one overflow bucket, which is evicted on the same
// rule. Integer arithmetic only, so float rounding can't hide a bug.
interface ModelConfig {
	maxTokens: number;
	windowMs: number;
	refillRate: number;
	maxBuckets: number;
}

interface ModelBucket {
	tokens: number;
	lastRefill: number;
}

function ceilDiv(a: number, b: number): number {
	return Math.floor((a + b - 1) / b);
}

class BucketModel {
	readonly buckets = new Map<string, ModelBucket>();
	overflow: ModelBucket | undefined;

	constructor(private readonly config: ModelConfig) {}

	request(key: string, now: number): { allowed: boolean; retryAfter?: string } {
		const { maxTokens, windowMs, refillRate, maxBuckets } = this.config;
		let bucket = this.buckets.get(key);
		if (!bucket) {
			if (this.buckets.size >= maxBuckets) {
				for (const [id, candidate] of [...this.buckets]) {
					if (now - candidate.lastRefill > 2 * windowMs) {
						this.buckets.delete(id);
					}
				}
				if (this.overflow && now - this.overflow.lastRefill > 2 * windowMs) {
					this.overflow = undefined;
				}
			}
			if (this.buckets.size >= maxBuckets) {
				this.overflow ??= { tokens: maxTokens, lastRefill: now };
				bucket = this.overflow;
			} else {
				bucket = { tokens: maxTokens, lastRefill: now };
				this.buckets.set(key, bucket);
			}
		}

		const elapsed = now - bucket.lastRefill;
		if (elapsed > 0) {
			const earned = (BigInt(elapsed) * BigInt(refillRate)) / BigInt(windowMs);
			if (earned > 0n) {
				const capped = earned > BigInt(maxTokens) ? maxTokens : Number(earned);
				bucket.tokens = Math.min(maxTokens, bucket.tokens + capped);
				bucket.lastRefill = now;
			}
		}

		if (bucket.tokens > 0) {
			bucket.tokens -= 1;
			return { allowed: true };
		}
		return {
			allowed: false,
			retryAfter: String(ceilDiv(ceilDiv(windowMs, refillRate), 1000)),
		};
	}
}

async function silenced<T>(run: () => Promise<T>): Promise<T> {
	const stderr = mock.method(process.stderr, "write", () => true);
	try {
		return await run();
	} finally {
		stderr.mock.restore();
	}
}

describe("seeded rate-limit corpus (FZ7)", () => {
	const SEQUENCES = 400;
	const BURST_CONFIGS = 150;
	const BASE_TIME = 1_700_000_000_000;

	it("matches the independent bucket model across seeded request sequences", async () => {
		const rng = mulberry32(0xf27_0001);
		const clock = useClock(BASE_TIME);
		const ips = Array.from({ length: 8 }, (_, i) => `192.0.2.${i + 1}`);
		let steps = 0;
		let denials = 0;
		let evictions = 0;

		await silenced(async () => {
			for (let sequence = 0; sequence < SEQUENCES; sequence += 1) {
				const config: ModelConfig = {
					maxTokens: pick(rng, [1, 1, 2, 3, 5, 8]),
					windowMs: pick(rng, [3, 1000, 1500, 6001, 60000]),
					refillRate: pick(rng, [1, 2, 3, 7, 60, 1000]),
					maxBuckets: pick(rng, [1, 2, 3, 5, 10000]),
				};
				await configure({
					RATE_LIMIT_MAX: String(config.maxTokens),
					RATE_LIMIT_WINDOW_MS: String(config.windowMs),
					RATE_LIMIT_REFILL: String(config.refillRate),
					RATE_LIMIT_MAX_BUCKETS: String(config.maxBuckets),
				});
				assert.deepEqual(
					{
						maxTokens: security.getRateLimitConfig().maxTokens,
						windowMs: security.getRateLimitConfig().windowMs,
						refillRate: security.getRateLimitConfig().refillRate,
						maxBuckets: security.getRateLimitConfig().maxBuckets,
					},
					config,
				);

				const model = new BucketModel(config);
				const unitMs = Math.max(
					1,
					Math.floor(config.windowMs / config.refillRate),
				);
				let now = BASE_TIME + between(rng, 0, 1000);
				clock.set(now);

				const stepCount = between(rng, 20, 60);
				for (let step = 0; step < stepCount; step += 1) {
					const advance = pick(rng, [
						0,
						0,
						0,
						1,
						between(rng, 1, 50),
						unitMs - 1,
						unitMs,
						unitMs + 1,
						config.windowMs - 1,
						config.windowMs,
						config.windowMs + 1,
						2 * config.windowMs,
						2 * config.windowMs + 1,
						between(rng, 1, 5 * config.windowMs),
						1_000_000_000_000,
					]);
					now += Math.max(0, advance);
					clock.set(now);

					const ip = pick(rng, ips);
					const scope = pick(rng, ["authentication", "principal"] as const);
					const path = pick(rng, [
						"/mcp",
						"/mcp",
						"/mcp",
						"/status",
						"/health",
					]);
					const middleware =
						scope === "authentication"
							? security.rateLimitMiddleware
							: security.principalRateLimitMiddleware;

					const { response, state } = createResponse();
					let nextCalls = 0;
					await middleware(
						createRequest({ ip, path }) as never,
						response as never,
						() => {
							nextCalls += 1;
						},
					);

					const exempt =
						path === "/health" ||
						(scope === "authentication" && path !== "/mcp");
					const sizeBefore = model.buckets.size;
					const expected = exempt
						? { allowed: true }
						: model.request(`${scope}|${ip}`, now);
					steps += 1;
					if (!expected.allowed) denials += 1;
					if (model.buckets.size < sizeBefore) evictions += 1;

					const label = `seq ${sequence} step ${step} ${JSON.stringify(config)} ${scope} ${path} ${ip} t=${now}`;
					assert.equal(nextCalls === 1, expected.allowed, `allow: ${label}`);
					assert.equal(
						state.statusCode,
						expected.allowed ? undefined : 429,
						`status: ${label}`,
					);
					assert.equal(
						state.headers["Retry-After"],
						expected.retryAfter,
						`Retry-After: ${label}`,
					);
					assert.equal(
						security.getRateLimitBucketCountForTest(),
						model.buckets.size,
						`bucket count: ${label}`,
					);
					assert.ok(
						security.getRateLimitBucketCountForTest() <= config.maxBuckets,
						`maxBuckets: ${label}`,
					);
				}
			}
		});

		// The corpus has to actually exercise the interesting paths.
		assert.ok(steps > 10_000, `steps: ${steps}`);
		assert.ok(denials > 200, `denials: ${denials}`);
		assert.ok(evictions > 20, `evictions: ${evictions}`);
	});

	it("never grants more than maxTokens in a zero-time burst", async () => {
		const rng = mulberry32(0xf27_0002);
		const clock = useClock(BASE_TIME);
		await silenced(async () => {
			for (let i = 0; i < BURST_CONFIGS; i += 1) {
				const maxTokens = between(rng, 1, 12);
				const refillRate = pick(rng, [1, 7, 60, 1000]);
				await configure({
					RATE_LIMIT_MAX: String(maxTokens),
					RATE_LIMIT_WINDOW_MS: pick(rng, ["1000", "60000", "6001"]),
					RATE_LIMIT_REFILL: String(refillRate),
				});
				clock.set(BASE_TIME + i);
				let allowed = 0;
				for (let n = 0; n < maxTokens + 5; n += 1) {
					if ((await hit(security.rateLimitMiddleware)).allowed) allowed += 1;
				}
				assert.equal(allowed, maxTokens, `burst config ${i}`);
			}
		});
	});
});

// Reference rule for the integer env parsers: surrounding JS whitespace is
// ignored, then the whole string must be ASCII decimal digits (no sign, no
// exponent, no radix prefix, no separators, no fraction, no non-ASCII digits),
// the value must be a safe integer, and it must be greater than zero.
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

function referenceParse(value: string): number | undefined {
	const trimmed = referenceTrim(value);
	if (trimmed.length === 0) return undefined;
	for (const char of trimmed) {
		if (char < "0" || char > "9") return undefined;
	}
	const exact = BigInt(trimmed);
	if (exact <= 0n || exact > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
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

	it("parsePositiveIntegerEnv never accepts what the reference rejects", async () => {
		const rng = mulberry32(0xf27_0003);
		const fallback = {
			maxTokens: 60,
			windowMs: 60000,
			refillRate: 60,
			maxBuckets: 10000,
		};
		let accepted = 0;
		let stricter = 0;
		await silenced(async () => {
			for (let i = 0; i < SAMPLES; i += 1) {
				const raw = generateEnvString(rng);
				await configure({
					RATE_LIMIT_MAX: raw,
					RATE_LIMIT_WINDOW_MS: raw,
					RATE_LIMIT_REFILL: raw,
					RATE_LIMIT_MAX_BUCKETS: raw,
				});
				const config = security.getRateLimitConfig();
				const reference = referenceParse(raw);
				const actual = [
					config.maxTokens,
					config.windowMs,
					config.refillRate,
					config.maxBuckets,
				];
				const fallbacks = [
					fallback.maxTokens,
					fallback.windowMs,
					fallback.refillRate,
					fallback.maxBuckets,
				];
				for (let field = 0; field < actual.length; field += 1) {
					const label = `${JSON.stringify(raw)} field ${field}`;
					if (reference === undefined) {
						assert.equal(actual[field], fallbacks[field], `accepted: ${label}`);
					} else if (actual[field] === reference) {
						accepted += 1;
					} else {
						// Stricter than the reference is tolerated, anything else is not.
						assert.equal(actual[field], fallbacks[field], `diverged: ${label}`);
						stricter += 1;
					}
				}
			}
		});
		assert.ok(accepted > 1_000, `accepted: ${accepted}`);
		assert.equal(stricter, 0, "implementation is stricter than the reference");
	});
});

// ---------------------------------------------------------------------------
// MT27: log output, the hashed client key, the Redis lifecycle and a few
// allow-list and environment edge cases that the suites above left unpinned.
// ---------------------------------------------------------------------------

function expectedClientId(
	scope: string,
	principalKey: string,
	ip: string,
): string {
	return createHash("sha256")
		.update(`${scope}\0${principalKey}\0${ip}`, "utf8")
		.digest("hex");
}

async function run(
	middleware: Middleware,
	req: Record<string, unknown>,
): Promise<{
	state: ReturnType<typeof createResponse>["state"];
	next: number;
}> {
	const { response, state } = createResponse();
	let next = 0;
	await middleware(req as never, response as never, () => {
		next += 1;
	});
	return { state, next };
}

async function waitForConnect(client: FakeRedisClient): Promise<void> {
	const deadline = Date.now() + 2_000;
	while (client.connectCalls === 0) {
		if (Date.now() > deadline) {
			assert.fail("the rate limiter never attempted to connect");
		}
		await new Promise((resolve) => setImmediate(resolve));
	}
}

const MT27_REDIS_ENV = {
	RATE_LIMIT_STORE: "redis",
	RATE_LIMIT_REDIS_URL: "redis://cache.example:6379",
} as const;

describe("allow-list entry normalization (MT27)", () => {
	it("strips a bracketed IPv6 port only when the whole remainder is :digits", async () => {
		await configure({ ALLOWED_ORIGINS: "[::1]x:8080" });
		assert.equal(security.isAllowedHost("[::1]"), false);

		await configure({ ALLOWED_ORIGINS: "[::1]:8080x" });
		assert.equal(security.isAllowedHost("[::1]"), false);

		await configure({ ALLOWED_ORIGINS: "[::1]:8080" });
		assert.equal(security.isAllowedHost("[::1]"), true);
	});
});

describe("rejection logging (MT27)", () => {
	it("logs the rejected Origin with its request context", async () => {
		await configure({ ALLOWED_ORIGINS: "http://good.example" });
		const warn = mock.method(Logger, "warn", () => {});
		const { state, next } = await run(security.originValidationMiddleware, {
			headers: { origin: "http://evil.example" },
			ip: "203.0.113.9",
			method: "POST",
			path: "/mcp",
		});
		assert.equal(next, 0);
		assert.equal(state.statusCode, 403);
		assert.deepEqual(state.body, { error: "Forbidden: Origin not allowed" });
		assert.deepEqual(
			warn.mock.calls.map((call) => call.arguments),
			[
				[
					"Origin validation failed",
					{
						path: "/mcp",
						method: "POST",
						metadata: { origin: "http://evil.example", ip: "203.0.113.9" },
					},
				],
			],
		);
	});

	it("logs the rejected Host with its request context", async () => {
		await configure({ ALLOWED_ORIGINS: "http://good.example" });
		const warn = mock.method(Logger, "warn", () => {});
		const { state, next } = await run(security.hostValidationMiddleware, {
			headers: { host: "evil.example" },
			ip: "203.0.113.9",
			method: "POST",
			path: "/mcp",
		});
		assert.equal(next, 0);
		assert.equal(state.statusCode, 403);
		assert.deepEqual(state.body, { error: "Forbidden: Host not allowed" });
		assert.deepEqual(
			warn.mock.calls.map((call) => call.arguments),
			[
				[
					"Host validation failed",
					{
						path: "/mcp",
						method: "POST",
						metadata: { host: "evil.example", ip: "203.0.113.9" },
					},
				],
			],
		);
	});

	it("logs a 16-character client fingerprint and the retry delay when the limit trips", async () => {
		await configure({
			RATE_LIMIT_MAX: "1",
			RATE_LIMIT_WINDOW_MS: "6001",
			RATE_LIMIT_REFILL: "3",
		});
		useClock(1_000_000);
		const req = {
			headers: {},
			ip: "192.0.2.7",
			method: "POST",
			path: "/mcp",
		};
		assert.equal((await run(security.rateLimitMiddleware, req)).next, 1);
		const warn = mock.method(Logger, "warn", () => {});
		const { state, next } = await run(security.rateLimitMiddleware, req);
		assert.equal(next, 0);
		assert.equal(state.statusCode, 429);
		assert.deepEqual(state.body, { error: "Too Many Requests" });
		const clientId = expectedClientId(
			"authentication",
			"authentication",
			"192.0.2.7",
		);
		assert.deepEqual(
			warn.mock.calls.map((call) => call.arguments),
			[
				[
					"Rate limit exceeded",
					{
						path: "/mcp",
						method: "POST",
						metadata: {
							clientFingerprint: clientId.slice(0, 16),
							retryAfterMs: 2001,
						},
					},
				],
			],
		);
	});

	it("logs the rejected value and its fallback for an invalid rate-limit setting", async () => {
		const warn = mock.method(Logger, "warn", () => {});
		await configure({ RATE_LIMIT_MAX: "abc" });
		assert.deepEqual(
			warn.mock.calls.map((call) => call.arguments),
			[
				[
					"Invalid rate limit configuration value; using fallback",
					{
						metadata: {
							variable: "RATE_LIMIT_MAX",
							value: "abc",
							fallback: 60,
						},
					},
				],
			],
		);
		assert.equal(security.getRateLimitConfig().maxTokens, 60);
	});
});

describe("rate-limit environment edge cases (MT27)", () => {
	it("trims REDIS_URL and treats a blank one as missing", async () => {
		await configure({
			RATE_LIMIT_STORE: "redis",
			REDIS_URL: "  redis://third.example  ",
		});
		assert.equal(
			security.getRateLimitConfig().redisUrl,
			"redis://third.example",
		);

		await assert.rejects(
			configure({ RATE_LIMIT_STORE: "redis", REDIS_URL: "   " }),
			/requires RATE_LIMIT_REDIS_URL, MCP_REDIS_URL, or REDIS_URL/,
		);
	});

	it("accepts a Redis store when NODE_ENV is not set at all", async () => {
		clearManagedEnv();
		process.env.RATE_LIMIT_STORE = "redis";
		process.env.RATE_LIMIT_REDIS_URL = "redis://cache.example:6379";
		assert.equal(process.env.NODE_ENV, undefined);
		await security.resetSecurityStateForTest();
		assert.equal(
			security.getRateLimitConfig().redisUrl,
			"redis://cache.example:6379",
		);
	});
});

describe("in-memory overflow bucket reset (MT27)", () => {
	it("hands a fresh overflow bucket to newcomers once the old one is stale and the table is still full", async () => {
		await configure({
			RATE_LIMIT_MAX: "10",
			RATE_LIMIT_WINDOW_MS: "60000",
			RATE_LIMIT_REFILL: "1",
			RATE_LIMIT_MAX_BUCKETS: "1",
		});
		const clock = useClock(1_000_000);
		const resident = { ip: "192.0.2.10" };
		assert.equal(
			(await hit(security.rateLimitMiddleware, resident)).allowed,
			true,
		);

		// A second client shares the overflow bucket and spends all of it.
		clock.set(1_000_001);
		for (let i = 0; i < 10; i += 1) {
			assert.equal(
				(await hit(security.rateLimitMiddleware, { ip: "192.0.2.11" })).allowed,
				true,
			);
		}
		assert.equal(
			(await hit(security.rateLimitMiddleware, { ip: "192.0.2.11" })).allowed,
			false,
		);

		// The resident refills, so its bucket stays fresh and keeps the table full.
		clock.set(1_060_000);
		assert.equal(
			(await hit(security.rateLimitMiddleware, resident)).allowed,
			true,
		);

		// The overflow bucket is now past two windows. A newcomer must get a
		// fresh one (10 tokens), not the spent one topped up by two windows.
		clock.set(1_120_002);
		let allowed = 0;
		for (let i = 0; i < 12; i += 1) {
			if (
				(await hit(security.rateLimitMiddleware, { ip: "192.0.2.12" })).allowed
			) {
				allowed += 1;
			}
		}
		assert.equal(allowed, 10);
		assert.equal(security.getRateLimitBucketCountForTest(), 1);
	});
});

describe("Redis rate-limit store (MT27)", () => {
	it("keys each client by a SHA-256 of scope, owner and trusted IP", async () => {
		await configure({
			...MT27_REDIS_ENV,
			RATE_LIMIT_REDIS_KEY_PREFIX: "pfx",
		});
		const client = createFakeRedisClient({ isOpen: true });
		const keys: string[] = [];
		client.eval = async (_script, options) => {
			keys.push(options.keys[0] ?? "");
			return [1, 0];
		};
		redisFactory = () => client;
		await hit(security.rateLimitMiddleware, { ip: "192.0.2.7" });
		await hit(security.rateLimitMiddleware, { ip: undefined });
		assert.deepEqual(keys, [
			`pfx:${expectedClientId("authentication", "authentication", "192.0.2.7")}`,
			`pfx:${expectedClientId("authentication", "authentication", "unknown")}`,
		]);
	});

	it("logs errors the Redis client emits, whether or not they are Error objects", async () => {
		await configure(MT27_REDIS_ENV);
		const client = createFakeRedisClient({ isOpen: true });
		const registrations: Array<[string, (error: unknown) => void]> = [];
		client.on = (event, listener) => {
			registrations.push([event, listener]);
			return client;
		};
		redisFactory = () => client;
		await hit(security.rateLimitMiddleware);
		assert.equal(registrations.length, 1);
		const [event, listener] = registrations[0] ?? ["", () => {}];
		assert.equal(event, "error");

		const errors = mock.method(Logger, "error", () => {});
		listener(new Error("socket reset"));
		listener("plain failure");
		assert.deepEqual(
			errors.mock.calls.map((call) => call.arguments),
			[
				[
					"Redis rate-limit store error",
					{ metadata: { error: "socket reset" } },
				],
				[
					"Redis rate-limit store error",
					{ metadata: { error: "plain failure" } },
				],
			],
		);
	});

	it("answers 503 with a body and logs the cause when the store is unavailable", async () => {
		await configure(MT27_REDIS_ENV);
		security.getRateLimitConfig().redisUrl = undefined;
		const errors = mock.method(Logger, "error", () => {});
		const { state, next } = await run(security.rateLimitMiddleware, {
			headers: {},
			ip: "192.0.2.1",
			method: "POST",
			path: "/mcp",
		});
		assert.equal(next, 0);
		assert.equal(state.statusCode, 503);
		assert.deepEqual(state.body, { error: "Rate limit service unavailable" });
		assert.deepEqual(
			errors.mock.calls.map((call) => call.arguments),
			[
				[
					"Rate-limit store unavailable",
					{
						path: "/mcp",
						method: "POST",
						metadata: { error: "Rate-limit Redis URL is not configured" },
					},
				],
			],
		);
	});

	it("rejects with a timeout message when the script never answers", async () => {
		const client = createFakeRedisClient();
		client.eval = () => new Promise<unknown>(() => {});
		await assert.rejects(
			security.consumeRedisRateLimitToken(client, {
				key: "k",
				maxTokens: 1,
				windowMs: 1000,
				refillRate: 1,
				now: 1,
				timeoutMs: 5,
			}),
			{ message: "Redis rate-limit command timed out" },
		);
	});

	it("accepts a one-element script reply and rejects an empty one", async () => {
		const client = createFakeRedisClient();
		const options = {
			key: "k",
			maxTokens: 1,
			windowMs: 1000,
			refillRate: 1,
			now: 1,
		};
		client.eval = async () => [1];
		assert.deepEqual(
			await security.consumeRedisRateLimitToken(client, options),
			{ allowed: true },
		);
		client.eval = async () => [0];
		assert.deepEqual(
			await security.consumeRedisRateLimitToken(client, options),
			{ allowed: false },
		);
		client.eval = async () => [];
		await assert.rejects(
			security.consumeRedisRateLimitToken(client, options),
			/Invalid response from Redis rate-limit script/,
		);
	});

	it("closes an already-open client without waiting for its connect to finish", async () => {
		await configure(MT27_REDIS_ENV);
		const client = createFakeRedisClient();
		let finishConnect: () => void = () => {};
		client.connect = async () => {
			client.connectCalls += 1;
			// node-redis reports isOpen as soon as the socket is up, before the
			// connect promise settles.
			client.isOpen = true;
			await new Promise<void>((resolve) => {
				finishConnect = resolve;
			});
		};
		redisFactory = () => client;
		// Closing mid-connect leaves the request without a client, which it
		// reports as a logged 503. That log line is expected noise here.
		mock.method(Logger, "error", () => {});
		const pending = hit(security.rateLimitMiddleware);
		try {
			await waitForConnect(client);
			const closing = security.closeRateLimitStore();
			await new Promise((resolve) => setImmediate(resolve));
			assert.equal(
				client.closeCalls,
				1,
				"close must not wait on a connect that already opened the socket",
			);
			finishConnect();
			await closing;
		} finally {
			finishConnect();
		}
		await pending;
	});

	it("returns from close when client creation fails in flight and lets the next request retry", async () => {
		await configure(MT27_REDIS_ENV);
		redisFactory = () => {
			throw new Error("create failed");
		};
		const pending = hit(security.rateLimitMiddleware);
		await security.closeRateLimitStore();
		assert.equal((await pending).status, 503);
		assert.equal(redisFactoryCalls, 1);

		const client = createFakeRedisClient({ isOpen: true });
		redisFactory = () => client;
		assert.equal((await hit(security.rateLimitMiddleware)).allowed, true);
		assert.equal(redisFactoryCalls, 2);
	});
});
