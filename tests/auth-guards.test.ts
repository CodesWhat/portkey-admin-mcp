/**
 * Guards in src/lib/auth.ts on the bearer and none paths that the broader
 * suites let through when mutated: env normalization, the explicit-override
 * parser, a bare "Bearer" header, and a mismatched credential whose rejection
 * the older test only checked from inside next() (where the throw is swallowed
 * by the middleware's own try/catch).
 *
 * MT37 (first sharded run 49544165726 on dev/0.16 at ea88621) left 7 survivors
 * here that cannot change observable behaviour, so they have no test. Line
 * numbers are those of that run.
 *
 * - 31, 207, 208 and 470 the `"utf8"` argument of a hash update to "":
 *   getPrincipalOwnerKey, both digests in timingSafeEqual and the bearer
 *   principal id. An empty input encoding falls back to utf8, and a scratch
 *   comparison on ASCII and non-ASCII strings gave equal digests.
 * - 196 `scheme?.toLowerCase` to `scheme.toLowerCase` in extractBearerToken:
 *   `"".split(/\s+/)` is `[""]`, so the split of a trimmed header always has a
 *   first element and `scheme` is never undefined.
 * - 197 `token?.trim()` to `token` and 202 `token.trim()` to `token`: the header
 *   was trimmed and split on `\s+`, which is the whitespace `trim()` strips, so
 *   `token` is either undefined or a run with no whitespace in it. Trimming it
 *   again changes nothing, and `!token` and `!token?.trim()` agree.
 *
 * The seeded Authorization header corpus at the end is FZ5.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import {
	assertSafeHttpAuthConfig,
	getHttpAuthConfig,
	mcpAuthMiddleware,
	resetHttpAuthStateForTest,
} from "../src/lib/auth.js";
import { Logger } from "../src/lib/logger.js";

const ORIGINAL_ENV = { ...process.env };
const AUTH_KEYS = [
	"MCP_AUTH_MODE",
	"MCP_AUTH_TOKEN",
	"MCP_ALLOW_UNAUTHENTICATED_HTTP",
	"CLERK_ISSUER",
];

beforeEach(() => {
	for (const key of AUTH_KEYS) delete process.env[key];
});

afterEach(() => {
	for (const key of AUTH_KEYS) delete process.env[key];
	resetHttpAuthStateForTest();
	process.env = { ...ORIGINAL_ENV };
});

interface MockState {
	statusCode?: number;
	body?: unknown;
	nextCalled: boolean;
}

async function runMiddleware(
	authorization: string | undefined,
	onNext: () => void = () => {},
): Promise<{
	state: MockState;
	locals: Record<string, unknown>;
}> {
	const state: MockState = { nextCalled: false };
	const locals: Record<string, unknown> = {};
	const res = {
		locals,
		status(code: number) {
			state.statusCode = code;
			return res;
		},
		json(body: unknown) {
			state.body = body;
			return res;
		},
	};
	const req = {
		path: "/mcp",
		method: "POST",
		headers: authorization === undefined ? {} : { authorization },
	};
	await mcpAuthMiddleware(req as never, res as never, () => {
		state.nextCalled = true;
		onNext();
	});
	return { state, locals };
}

describe("MCP_AUTH_MODE normalization", () => {
	it("trims surrounding whitespace from the mode", () => {
		process.env.MCP_AUTH_MODE = "  bearer  ";
		process.env.MCP_AUTH_TOKEN = "secret-value";
		resetHttpAuthStateForTest();
		assert.equal(getHttpAuthConfig().mode, "bearer");
	});

	it("lowercases the mode", () => {
		process.env.MCP_AUTH_MODE = "BEARER";
		process.env.MCP_AUTH_TOKEN = "secret-value";
		resetHttpAuthStateForTest();
		assert.equal(getHttpAuthConfig().mode, "bearer");
	});

	it("treats a whitespace-only mode as the default none mode", () => {
		process.env.MCP_AUTH_MODE = "   ";
		resetHttpAuthStateForTest();
		assert.equal(getHttpAuthConfig().mode, "none");
	});
});

describe("removed clerk mode", () => {
	it("refuses to start and never falls back to another mode", () => {
		// A usable bearer secret and the unauthenticated override must not
		// rescue a server that still asks for Clerk.
		process.env.MCP_AUTH_TOKEN = "secret-value";
		process.env.MCP_ALLOW_UNAUTHENTICATED_HTTP = "true";
		for (const mode of ["clerk", " CLERK "]) {
			process.env.MCP_AUTH_MODE = mode;
			assert.throws(
				() => resetHttpAuthStateForTest(),
				/MCP_AUTH_MODE=clerk was removed in 0\.18\.0\. Set MCP_AUTH_MODE=bearer/,
			);
		}
	});

	it("ignores leftover CLERK_ settings under another mode", () => {
		process.env.MCP_AUTH_MODE = "bearer";
		process.env.MCP_AUTH_TOKEN = "secret-value";
		process.env.CLERK_ISSUER = "not a URL";
		resetHttpAuthStateForTest();
		assert.deepEqual(getHttpAuthConfig(), {
			mode: "bearer",
			bearerToken: "secret-value",
		});
	});
});

describe("MCP_ALLOW_UNAUTHENTICATED_HTTP parsing", () => {
	function allowed(value: string): boolean {
		process.env.MCP_ALLOW_UNAUTHENTICATED_HTTP = value;
		try {
			assertSafeHttpAuthConfig({ mode: "none" });
			return true;
		} catch {
			return false;
		}
	}

	it("accepts true and 1, ignoring case and surrounding whitespace", () => {
		assert.equal(allowed("true"), true);
		assert.equal(allowed("TRUE"), true);
		assert.equal(allowed("  true  "), true);
		assert.equal(allowed("1"), true);
		assert.equal(allowed(" 1 "), true);
	});

	it("rejects every other value", () => {
		for (const value of ["", "0", "false", "yes", "on", "truee", "11"]) {
			assert.equal(allowed(value), false, `value ${JSON.stringify(value)}`);
		}
	});

	it("never throws for bearer mode regardless of the override", () => {
		assert.doesNotThrow(() => assertSafeHttpAuthConfig({ mode: "bearer" }));
	});
});

describe("bearer middleware rejections", () => {
	beforeEach(() => {
		process.env.MCP_AUTH_MODE = "bearer";
		process.env.MCP_AUTH_TOKEN = "expected-secret-token";
		resetHttpAuthStateForTest();
	});

	it("answers 401 for a scheme with no credential instead of throwing", async () => {
		for (const header of ["Bearer", "Bearer ", "  Bearer  "]) {
			const { state } = await runMiddleware(header);
			assert.equal(state.nextCalled, false, header);
			assert.equal(state.statusCode, 401, header);
			assert.deepEqual(state.body, {
				error: "Unauthorized: Missing or invalid Authorization Bearer token",
			});
		}
	});

	it("never calls next() for a mismatched credential", async () => {
		for (const header of [
			"Bearer wrong-secret-token",
			"Bearer expected-secret-toke",
			"Bearer expected-secret-token-extra",
		]) {
			const { state, locals } = await runMiddleware(header);
			assert.equal(state.nextCalled, false, header);
			assert.equal(state.statusCode, 401, header);
			assert.deepEqual(state.body, {
				error: "Unauthorized: Token validation failed",
			});
			assert.equal(locals.authPrincipal, undefined);
		}
	});

	it("accepts the matching credential and calls next()", async () => {
		const { state, locals } = await runMiddleware(
			"Bearer expected-secret-token",
		);
		assert.equal(state.nextCalled, true);
		assert.equal(state.statusCode, undefined);
		assert.equal((locals.authPrincipal as { mode: string }).mode, "bearer");
	});

	it("builds the bearer principal with a hashed id and no roles or permissions", async () => {
		const credential = "expected-secret-token";
		const { locals } = await runMiddleware(`Bearer ${credential}`);
		assert.deepEqual(locals.authPrincipal, {
			id: `bearer:${crypto.createHash("sha256").update(credential, "utf8").digest("hex")}`,
			mode: "bearer",
			roles: [],
			permissions: [],
		});
	});
});

describe("bearer middleware failure logging", () => {
	beforeEach(() => {
		process.env.MCP_AUTH_MODE = "bearer";
		process.env.MCP_AUTH_TOKEN = "expected-secret-token";
		resetHttpAuthStateForTest();
	});

	afterEach(() => {
		mock.restoreAll();
	});

	// Mock Logger.warn rather than stderr: the logger caches LOG_LEVEL at
	// import, so a run with LOG_LEVEL=error would drop the entries under test.
	function captureWarnings(): Array<Record<string, unknown>> {
		const entries: Array<Record<string, unknown>> = [];
		mock.method(Logger, "warn", (message: string, extra?: object) => {
			if (message === "MCP auth failed") {
				entries.push({ level: "warn", message, ...extra });
			}
		});
		return entries;
	}

	it("logs one warn entry with the request and the mismatch reason", async () => {
		const entries = captureWarnings();
		await runMiddleware("Bearer wrong-secret-token");
		assert.equal(entries.length, 1);
		const [entry] = entries;
		assert.equal(entry?.level, "warn");
		assert.equal(entry?.method, "POST");
		assert.equal(entry?.path, "/mcp");
		assert.deepEqual(entry?.metadata, {
			mode: "bearer",
			reason: "Bearer token mismatch",
		});
	});

	it("reports an unknown reason when a non-Error is thrown", async () => {
		const entries = captureWarnings();
		const { state } = await runMiddleware(
			"Bearer expected-secret-token",
			() => {
				throw "downstream failure";
			},
		);
		assert.equal(state.statusCode, 401);
		assert.deepEqual(state.body, {
			error: "Unauthorized: Token validation failed",
		});
		assert.equal(entries.length, 1);
		assert.deepEqual(entries[0]?.metadata, {
			mode: "bearer",
			reason: "Unknown error",
		});
	});

	it("logs the message of a thrown Error as the reason", async () => {
		const entries = captureWarnings();
		await runMiddleware("Bearer expected-secret-token", () => {
			throw new Error("downstream failure");
		});
		assert.equal(entries.length, 1);
		assert.deepEqual(entries[0]?.metadata, {
			mode: "bearer",
			reason: "downstream failure",
		});
	});

	it("does not log when the credential is accepted", async () => {
		const entries = captureWarnings();
		await runMiddleware("Bearer expected-secret-token");
		assert.equal(entries.length, 0);
	});
});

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

class Rng {
	private readonly raw: () => number;
	constructor(seed: number) {
		this.raw = mulberry32(seed);
	}
	chance(p: number): boolean {
		return this.raw() < p;
	}
	int(maxExclusive: number): number {
		return Math.floor(this.raw() * maxExclusive);
	}
	pick<T>(items: readonly T[]): T {
		return items[this.int(items.length)] as T;
	}
}

const CORPUS_SECRET = "expected-secret-token";
const HEADER_CORPUS_SIZE = 4000;
const REF_WS =
	"[ \\t\\n\\v\\f\\r\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]";
const REF_HEADER = new RegExp(
	`^${REF_WS}*([^ \\t\\n\\v\\f\\r\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+)${REF_WS}+([^ \\t\\n\\v\\f\\r\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+)${REF_WS}*$`,
);

// A header may reach next() only when it is exactly two whitespace separated
// words: the scheme "bearer" in any case, then the configured secret verbatim.
function referenceAcceptsHeader(header: unknown): boolean {
	if (typeof header !== "string") return false;
	const match = REF_HEADER.exec(header);
	return (
		match !== null &&
		match[1]?.toLowerCase() === "bearer" &&
		match[2] === CORPUS_SECRET
	);
}

function genHeader(rng: Rng): unknown {
	const shape = rng.int(20);
	if (shape === 0)
		return rng.pick([undefined, "", " ", "\t", "\u0000", 5, null, {}]);
	const scheme = rng.pick([
		"Bearer",
		"Bearer",
		"bearer",
		"BEARER",
		"bEaReR",
		"Basic",
		"Token",
		"Digest",
		"Bearer:",
		"Bearerx",
		"xBearer",
		"Bear er",
		"",
	]);
	const sep = rng.pick([
		" ",
		" ",
		"  ",
		"\t",
		" \t ",
		"",
		" ",
		" ",
		"\v",
		"\f",
		"\r\n",
		",",
		"=",
	]);
	const token = rng.pick([
		CORPUS_SECRET,
		CORPUS_SECRET,
		CORPUS_SECRET,
		CORPUS_SECRET.toUpperCase(),
		`${CORPUS_SECRET}x`,
		CORPUS_SECRET.slice(1),
		"",
		`${CORPUS_SECRET} ${CORPUS_SECRET}`,
		`${CORPUS_SECRET},`,
		`"${CORPUS_SECRET}"`,
		`${CORPUS_SECRET}\u0000`,
		`\u0000${CORPUS_SECRET}`,
		`${CORPUS_SECRET}\u007f`,
		`${CORPUS_SECRET} `,
		"A".repeat(100_000),
		CORPUS_SECRET.repeat(300),
		`${CORPUS_SECRET}\r\nX-Evil: 1`,
		`${CORPUS_SECRET}​`,
	]);
	const extra = rng.chance(0.2)
		? rng.pick([" extra", `\t${CORPUS_SECRET}`, " ", ",", " Bearer x"])
		: "";
	const lead = rng.chance(0.2) ? rng.pick([" ", "\t", "\n", "  "]) : "";
	const trail = rng.chance(0.2) ? rng.pick([" ", "\t", "\n", " "]) : "";
	const header = `${lead}${scheme}${sep}${token}${extra}${trail}`;
	if (rng.chance(0.08)) return [header];
	if (rng.chance(0.08)) return [header, header];
	if (rng.chance(0.04)) return [];
	return header;
}

describe("seeded corpus: bearer Authorization header parsing", () => {
	it("never reaches next() for a malformed header", async () => {
		process.env.MCP_AUTH_MODE = "bearer";
		process.env.MCP_AUTH_TOKEN = CORPUS_SECRET;
		resetHttpAuthStateForTest();
		// Every rejection logs a warning; keep thousands of lines out of the run.
		mock.method(process.stderr, "write", () => true);
		try {
			const rng = new Rng(0xbea4e45);
			let accepted = 0;
			let rejected = 0;
			for (let i = 0; i < HEADER_CORPUS_SIZE; i++) {
				const header = genHeader(rng);
				const label = `#${i} ${JSON.stringify(header)?.slice(0, 120)}`;
				const state: { nextCalled: boolean; statusCode?: number } = {
					nextCalled: false,
				};
				const res = {
					locals: {} as Record<string, unknown>,
					status(code: number) {
						state.statusCode = code;
						return res;
					},
					json() {
						return res;
					},
				};
				const req = {
					path: "/mcp",
					method: "POST",
					headers: header === undefined ? {} : { authorization: header },
				};
				try {
					await mcpAuthMiddleware(req as never, res as never, () => {
						state.nextCalled = true;
					});
				} catch {
					// A rejected promise (a header Node itself never delivers) still
					// must not have admitted the request.
				}
				if (state.nextCalled) {
					accepted++;
					assert.ok(referenceAcceptsHeader(header), `admitted ${label}`);
				} else {
					rejected++;
					assert.equal(res.locals.authPrincipal, undefined, label);
				}
				if (referenceAcceptsHeader(header)) {
					assert.equal(
						state.nextCalled,
						true,
						`refused a valid header ${label}`,
					);
				}
			}
			assert.ok(accepted > 100, `accepted ${accepted}`);
			assert.ok(rejected > 2000, `rejected ${rejected}`);
		} finally {
			mock.restoreAll();
		}
	});
});
