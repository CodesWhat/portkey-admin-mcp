import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, afterEach, beforeEach, describe, it, mock } from "node:test";

// Hand-mutation (MT2) regression tests for the guards in src/lib/security.ts.
// Each test pins a branch, boundary or normalization that the other security
// suites let a mutant slip past.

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
});
