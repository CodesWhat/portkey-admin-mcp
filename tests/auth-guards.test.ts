/**
 * Guards in src/lib/auth.ts on the bearer and none paths that the broader
 * suites let through when mutated: env normalization, the explicit-override
 * parser, a bare "Bearer" header, and a mismatched credential whose rejection
 * the older test only checked from inside next() (where the throw is swallowed
 * by the middleware's own try/catch).
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	assertSafeHttpAuthConfig,
	getHttpAuthConfig,
	mcpAuthMiddleware,
	resetHttpAuthStateForTest,
} from "../src/lib/auth.js";

const ORIGINAL_ENV = { ...process.env };
const AUTH_KEYS = [
	"MCP_AUTH_MODE",
	"MCP_AUTH_TOKEN",
	"MCP_ALLOW_UNAUTHENTICATED_HTTP",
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

async function runMiddleware(authorization: string | undefined): Promise<{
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
});
