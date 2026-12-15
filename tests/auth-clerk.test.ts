/**
 * Unit tests for MCP_AUTH_MODE=clerk code paths in src/lib/auth.ts
 *
 * Covers:
 * - getHttpAuthConfig / getHttpAuthConfigFromEnv under clerk mode
 *   - valid full configuration
 *   - missing CLERK_ISSUER error
 *   - missing CLERK_AUDIENCE error
 *   - JWKS URL auto-derived from CLERK_ISSUER when CLERK_JWKS_URL is absent
 * - mcpAuthMiddleware clerk path
 *   - jwtVerify resolves → request passes (next called)
 *   - jwtVerify rejects  → 401 returned
 */

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import {
	assertSafeHttpAuthConfig,
	authorizeClerkClaims,
	getHttpAuthConfig,
	getPrincipalOwnerKey,
	mcpAuthMiddleware,
	resetHttpAuthStateForTest,
	warnIfDeprecatedAuthMode,
} from "../src/lib/auth.js";
import { Logger } from "../src/lib/logger.js";

const ORIGINAL_ENV = { ...process.env };

function resetEnv(): void {
	// Restore only the keys we touch so other env vars are left alone
	for (const key of [
		"MCP_AUTH_MODE",
		"MCP_AUTH_TOKEN",
		"MCP_ALLOW_UNAUTHENTICATED_HTTP",
		"CLERK_ISSUER",
		"CLERK_AUDIENCE",
		"CLERK_JWKS_URL",
		"CLERK_ALLOWED_SUBJECTS",
		"CLERK_ALLOWED_ORGANIZATION_IDS",
		"CLERK_ALLOWED_ROLES",
		"CLERK_REQUIRED_PERMISSIONS",
	]) {
		if (key in ORIGINAL_ENV) {
			process.env[key] = ORIGINAL_ENV[key];
		} else {
			delete process.env[key];
		}
	}
}

function allowTestClerkSubject(): void {
	process.env.CLERK_ALLOWED_SUBJECTS = "user_test";
}

function createMockRequest(options?: {
	authorization?: string;
	path?: string;
	method?: string;
	headers?: Record<string, string>;
}) {
	return {
		headers: {
			...(options?.headers ?? {}),
			...(options?.authorization
				? { authorization: options.authorization }
				: {}),
		},
		method: options?.method ?? "POST",
		path: options?.path ?? "/mcp",
	} as const;
}

function createMockResponse() {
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
			status(code: number) {
				state.statusCode = code;
				return this;
			},
			json(body: unknown) {
				state.body = body;
				return this;
			},
		},
	};
}

/**
 * Stubs globalThis.fetch for the duration of `fn`, serving `jwks` as a JSON
 * response for requests to `jwksUrl` and delegating everything else to the
 * real fetch. This is the seam jose's createRemoteJWKSet actually uses: it
 * calls the ambient `fetch` global with no override (auth.ts does not pass a
 * `[customFetch]` option), so stubbing here lets jwtVerify perform a genuine
 * signature/claims verification against a real JWKS response without any
 * network access or a throwaway HTTP server.
 */
async function withStubbedJwksFetch<T>(
	jwksUrl: string,
	jwks: unknown,
	fn: () => Promise<T>,
): Promise<T> {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url;
		if (url === jwksUrl) {
			return new Response(JSON.stringify(jwks), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		return originalFetch(input as never, init);
	}) as typeof fetch;

	try {
		return await fn();
	} finally {
		globalThis.fetch = originalFetch;
	}
}

// ---------------------------------------------------------------------------
// getHttpAuthConfig — clerk configuration validation
// ---------------------------------------------------------------------------

describe("getHttpAuthConfig under clerk mode", () => {
	afterEach(() => {
		resetEnv();
		resetHttpAuthStateForTest();
	});

	it("accepts a valid clerk configuration with explicit JWKS URL", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		process.env.CLERK_AUDIENCE = "my-audience";
		process.env.CLERK_JWKS_URL =
			"https://clerk.example.com/.well-known/jwks.json";

		resetHttpAuthStateForTest();
		const config = getHttpAuthConfig();

		assert.equal(config.mode, "clerk");
		assert.equal(config.issuer, "https://clerk.example.com");
		assert.deepEqual(config.audience, ["my-audience"]);
		assert.equal(
			config.jwksUrl,
			"https://clerk.example.com/.well-known/jwks.json",
		);
	});

	it("rejects clerk mode without an identity-bound authorization policy", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		process.env.CLERK_AUDIENCE = "my-audience";
		process.env.CLERK_JWKS_URL =
			"https://clerk.example.com/.well-known/jwks.json";

		assert.throws(
			() => resetHttpAuthStateForTest(),
			/MCP_AUTH_MODE=clerk requires an identity-bound authorization policy/,
		);
	});

	it("denies verified claims whose subject is outside the allowlist", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		process.env.CLERK_AUDIENCE = "my-audience";
		process.env.CLERK_JWKS_URL =
			"https://clerk.example.com/.well-known/jwks.json";
		process.env.CLERK_ALLOWED_SUBJECTS = "user_admin";
		resetHttpAuthStateForTest();

		assert.throws(
			() => authorizeClerkClaims({ sub: "user_member" }, getHttpAuthConfig()),
			/subject is not authorized/i,
		);
	});

	it("authorizes claims that satisfy every configured constraint", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		process.env.CLERK_AUDIENCE = "my-audience";
		process.env.CLERK_ALLOWED_SUBJECTS = "user_admin,user_service";
		process.env.CLERK_ALLOWED_ORGANIZATION_IDS = "org_primary";
		process.env.CLERK_ALLOWED_ROLES = "org:admin";
		process.env.CLERK_REQUIRED_PERMISSIONS =
			"org:sys_memberships:manage,org:sys_domains:manage";
		resetHttpAuthStateForTest();

		const principal = authorizeClerkClaims(
			{
				sub: "user_admin",
				v: 2,
				fea: "o:sys_memberships,o:sys_domains",
				o: { id: "org_primary", rol: "admin", per: "manage", fpm: "1,1" },
			},
			getHttpAuthConfig(),
		);

		assert.deepEqual(principal, {
			id: "clerk:https://clerk.example.com:user_admin",
			mode: "clerk",
			subject: "user_admin",
			organizationId: "org_primary",
			roles: ["org:admin"],
			permissions: ["org:sys_memberships:manage", "org:sys_domains:manage"],
		});
	});

	it("throws a descriptive error when CLERK_ISSUER is missing", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		delete process.env.CLERK_ISSUER;
		process.env.CLERK_AUDIENCE = "my-audience";
		process.env.CLERK_JWKS_URL =
			"https://clerk.example.com/.well-known/jwks.json";

		assert.throws(
			() => resetHttpAuthStateForTest(),
			(err: unknown) => {
				assert.ok(err instanceof Error);
				assert.match(err.message, /MCP_AUTH_MODE=clerk configuration error/);
				assert.match(err.message, /missing: CLERK_ISSUER/);
				return true;
			},
		);
	});

	it("throws a descriptive error when CLERK_AUDIENCE is missing", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		delete process.env.CLERK_AUDIENCE;
		process.env.CLERK_JWKS_URL =
			"https://clerk.example.com/.well-known/jwks.json";

		assert.throws(
			() => resetHttpAuthStateForTest(),
			(err: unknown) => {
				assert.ok(err instanceof Error);
				assert.match(err.message, /MCP_AUTH_MODE=clerk configuration error/);
				assert.match(err.message, /missing: CLERK_AUDIENCE/);
				return true;
			},
		);
	});

	it("auto-derives JWKS URL from CLERK_ISSUER when CLERK_JWKS_URL is absent", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		process.env.CLERK_AUDIENCE = "my-audience";
		delete process.env.CLERK_JWKS_URL;
		resetHttpAuthStateForTest();

		assert.equal(
			getHttpAuthConfig().jwksUrl,
			"https://clerk.example.com/.well-known/jwks.json",
		);
	});

	it("strips trailing slash from CLERK_ISSUER when auto-deriving JWKS URL", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "https://clerk.example.com/";
		process.env.CLERK_AUDIENCE = "my-audience";
		delete process.env.CLERK_JWKS_URL;

		resetHttpAuthStateForTest();
		const config = getHttpAuthConfig();

		assert.equal(
			config.jwksUrl,
			"https://clerk.example.com/.well-known/jwks.json",
		);
	});

	it("parses a comma-separated CLERK_AUDIENCE into an array", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		process.env.CLERK_AUDIENCE = "audience-one, audience-two, audience-three";
		delete process.env.CLERK_JWKS_URL;
		resetHttpAuthStateForTest();

		assert.deepEqual(getHttpAuthConfig().audience, [
			"audience-one",
			"audience-two",
			"audience-three",
		]);
	});

	it("throws when CLERK_ISSUER is not a valid https URL", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "http://insecure.example.com";
		process.env.CLERK_AUDIENCE = "my-audience";
		process.env.CLERK_JWKS_URL =
			"https://clerk.example.com/.well-known/jwks.json";

		assert.throws(
			() => resetHttpAuthStateForTest(),
			(err: unknown) => {
				assert.ok(err instanceof Error);
				assert.match(err.message, /invalid https URL: CLERK_ISSUER/);
				return true;
			},
		);
	});

	it("throws for CLERK_ISSUER and CLERK_JWKS_URL values that don't parse as URLs", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "not a url";
		process.env.CLERK_AUDIENCE = "my-audience";
		process.env.CLERK_JWKS_URL = "::::";

		assert.throws(
			() => resetHttpAuthStateForTest(),
			(err: unknown) => {
				assert.ok(err instanceof Error);
				assert.match(
					err.message,
					/invalid https URL: CLERK_ISSUER, CLERK_JWKS_URL/,
				);
				return true;
			},
		);
	});

	it("treats a comma-only list as unset, so clerk mode reports it missing", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		process.env.CLERK_AUDIENCE = " , ,";
		delete process.env.CLERK_JWKS_URL;

		assert.throws(
			() => resetHttpAuthStateForTest(),
			(err: unknown) => {
				assert.ok(err instanceof Error);
				assert.match(err.message, /missing: CLERK_AUDIENCE/);
				return true;
			},
		);
	});
});

// ---------------------------------------------------------------------------
// mcpAuthMiddleware — clerk JWT verification path
//
// jose's named exports (jwtVerify, createRemoteJWKSet) are live ESM bindings
// and cannot be monkey-patched after the module resolves. But
// createRemoteJWKSet delegates HTTP fetches to the ambient `fetch` global
// (see node_modules/jose/dist/webapi/jwks/remote.js: `fetchImpl = fetch`),
// and auth.ts constructs it with no `[customFetch]` override. That makes
// `globalThis.fetch` the narrowest real seam available: stubbing it lets us
// serve a real JWKS document to a real jose verifier without a live Clerk
// tenant or a throwaway HTTP server. See withStubbedJwksFetch above.
//
// Covered here:
//  • Missing Bearer token     → 401 before jwtVerify is ever called
//  • Non-/mcp path            → next() called, no auth attempted
//  • Structurally invalid JWT → jwtVerify throws, 401 returned
//  • JWKS fetch fails         → jwtVerify throws, 401 returned
//  • Valid signed JWT         → next() called, res.locals.authPrincipal is
//                                populated from org claims
// ---------------------------------------------------------------------------

describe("mcpAuthMiddleware clerk JWT verification", () => {
	afterEach(() => {
		resetEnv();
		resetHttpAuthStateForTest();
	});

	it("returns 401 when Authorization header is missing in clerk mode", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		process.env.CLERK_AUDIENCE = "test-audience";
		delete process.env.CLERK_JWKS_URL;
		resetHttpAuthStateForTest();

		const { response, state } = createMockResponse();
		let nextCalled = false;
		await mcpAuthMiddleware(
			createMockRequest({ path: "/mcp" }) as never,
			response as never,
			() => {
				nextCalled = true;
			},
		);

		assert.equal(nextCalled, false);
		assert.equal(state.statusCode, 401);
		assert.deepEqual(state.body, {
			error: "Unauthorized: Missing or invalid Authorization Bearer token",
		});
	});

	it("skips auth for non-/mcp paths in clerk mode", async () => {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		process.env.CLERK_AUDIENCE = "test-audience";
		delete process.env.CLERK_JWKS_URL;
		resetHttpAuthStateForTest();

		const { response, state } = createMockResponse();
		let nextCalled = false;
		await mcpAuthMiddleware(
			createMockRequest({ path: "/health" }) as never,
			response as never,
			() => {
				nextCalled = true;
			},
		);

		assert.equal(nextCalled, true);
		assert.equal(state.statusCode, undefined);
	});

	it("returns 401 for a structurally invalid JWT in clerk mode (jwtVerify rejects)", async () => {
		// jose's jwtVerify will reject immediately for a token that is not
		// a valid compact JWS/JWE (three dot-separated base64url segments).
		// This exercises the catch → 401 branch in mcpAuthMiddleware without
		// needing a live JWKS endpoint or any ESM stub.
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		process.env.CLERK_AUDIENCE = "test-audience";
		delete process.env.CLERK_JWKS_URL;
		resetHttpAuthStateForTest();

		const { response, state } = createMockResponse();
		let nextCalled = false;
		await mcpAuthMiddleware(
			// "not.a.valid.jwt.at.all" has more than 3 segments → jose rejects
			createMockRequest({
				authorization: "Bearer not.a.valid.jwt.at.all",
			}) as never,
			response as never,
			() => {
				nextCalled = true;
			},
		);

		assert.equal(
			nextCalled,
			false,
			"next() must not be called when jwtVerify rejects",
		);
		assert.equal(state.statusCode, 401);
		assert.deepEqual(state.body, {
			error: "Unauthorized: Token validation failed",
		});
	});

	it("returns 401 when JWKS fetch fails (network-unreachable JWKS URL)", async () => {
		// A valid-looking JWT structure (three base64url segments) but with a JWKS
		// URL that will not resolve → createRemoteJWKSet defers the fetch until
		// jwtVerify calls it, which then rejects → 401.
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "https://clerk.example.test";
		process.env.CLERK_AUDIENCE = "test-audience";
		process.env.CLERK_JWKS_URL =
			"https://clerk.example.test/.well-known/jwks.json";

		resetHttpAuthStateForTest();
		const { response, state } = createMockResponse();
		let nextCalled = false;

		// eyJhbGciOiJSUzI1NiJ9 = {"alg":"RS256"}, the rest is filler
		const fakeJwt =
			"eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEyMyJ9.fakesignature";

		await mcpAuthMiddleware(
			createMockRequest({ authorization: `Bearer ${fakeJwt}` }) as never,
			response as never,
			() => {
				nextCalled = true;
			},
		);

		assert.equal(
			nextCalled,
			false,
			"next() must not be called when JWKS fetch fails",
		);
		assert.equal(state.statusCode, 401);
		assert.deepEqual(state.body, {
			error: "Unauthorized: Token validation failed",
		});
	});

	it("clears cached JWKS providers when an auth reset rejects invalid config", async () => {
		const issuer = "https://clerk.example.com";
		const jwksUrl = `${issuer}/.well-known/jwks.json`;
		process.env.MCP_AUTH_MODE = "clerk";
		process.env.CLERK_ISSUER = issuer;
		process.env.CLERK_AUDIENCE = "test-audience";
		process.env.CLERK_ALLOWED_SUBJECTS = "user_test";

		const { publicKey, privateKey } = await generateKeyPair("RS256", {
			extractable: true,
		});
		const publicJwk = await exportJWK(publicKey);
		publicJwk.kid = "cache-reset-key";
		publicJwk.alg = "RS256";
		publicJwk.use = "sig";
		const token = await new SignJWT({})
			.setProtectedHeader({ alg: "RS256", kid: publicJwk.kid })
			.setSubject("user_test")
			.setIssuer(issuer)
			.setAudience("test-audience")
			.setIssuedAt()
			.setExpirationTime("5m")
			.sign(privateKey);

		await withStubbedJwksFetch(jwksUrl, { keys: [publicJwk] }, async () => {
			const jwksFetch = globalThis.fetch;
			let jwksFetches = 0;
			globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
				jwksFetches += 1;
				return jwksFetch(...args);
			}) as typeof fetch;
			try {
				resetHttpAuthStateForTest();
				await mcpAuthMiddleware(
					createMockRequest({ authorization: `Bearer ${token}` }) as never,
					createMockResponse().response as never,
					() => undefined,
				);
				assert.equal(jwksFetches, 1);

				delete process.env.CLERK_ALLOWED_SUBJECTS;
				assert.throws(
					() => resetHttpAuthStateForTest(),
					/requires an identity-bound authorization policy/,
				);
				await mcpAuthMiddleware(
					createMockRequest({ authorization: `Bearer ${token}` }) as never,
					createMockResponse().response as never,
					() => undefined,
				);
				assert.equal(jwksFetches, 2);
			} finally {
				globalThis.fetch = jwksFetch;
			}
		});
	});

	it("calls next() and populates res.locals.authPrincipal when jwtVerify resolves", async () => {
		const issuer = "https://clerk.example.com";
		const jwksUrl = "https://clerk.example.com/.well-known/jwks.json";

		process.env.MCP_AUTH_MODE = "clerk";
		process.env.CLERK_ISSUER = issuer;
		process.env.CLERK_AUDIENCE = "test-audience";
		delete process.env.CLERK_JWKS_URL;
		process.env.CLERK_ALLOWED_ORGANIZATION_IDS = "org_primary";
		process.env.CLERK_ALLOWED_ROLES = "org:admin";
		process.env.CLERK_REQUIRED_PERMISSIONS = "org:sys_memberships:manage";

		// Mint a real RSA keypair and sign a real JWT with it.
		const { publicKey, privateKey } = await generateKeyPair("RS256", {
			extractable: true,
		});
		const kid = "test-key-1";
		const publicJwk = await exportJWK(publicKey);
		publicJwk.kid = kid;
		publicJwk.alg = "RS256";
		publicJwk.use = "sig";
		const jwks = { keys: [publicJwk] };

		const token = await new SignJWT({
			org_id: "org_primary",
			org_role: "org:admin",
			org_permissions: ["org:sys_memberships:manage"],
		})
			.setProtectedHeader({ alg: "RS256", kid })
			.setSubject("user_test")
			.setIssuer(issuer)
			.setAudience("test-audience")
			.setIssuedAt()
			.setExpirationTime("5m")
			.sign(privateKey);
		const forbiddenToken = await new SignJWT({
			org_id: "org_other",
			org_role: "org:admin",
			org_permissions: ["org:sys_memberships:manage"],
		})
			.setProtectedHeader({ alg: "RS256", kid })
			.setSubject("user_test")
			.setIssuer(issuer)
			.setAudience("test-audience")
			.setIssuedAt()
			.setExpirationTime("5m")
			.sign(privateKey);

		await withStubbedJwksFetch(jwksUrl, jwks, async () => {
			resetHttpAuthStateForTest();
			const config = getHttpAuthConfig();
			assert.doesNotThrow(() => assertSafeHttpAuthConfig());
			assert.deepEqual(config, {
				mode: "clerk",
				bearerToken: undefined,
				jwksUrl,
				issuer,
				audience: ["test-audience"],
				allowedSubjects: undefined,
				allowedOrganizationIds: ["org_primary"],
				allowedRoles: ["org:admin"],
				requiredPermissions: ["org:sys_memberships:manage"],
			});
			const { response, state } = createMockResponse();
			let nextCalled = false;

			await mcpAuthMiddleware(
				createMockRequest({ authorization: `Bearer ${token}` }) as never,
				response as never,
				() => {
					nextCalled = true;
				},
			);

			assert.equal(
				nextCalled,
				true,
				"next() must be called when jwtVerify resolves",
			);
			assert.equal(state.statusCode, undefined);
			assert.deepEqual(response.locals.authPrincipal, {
				id: `clerk:${issuer}:user_test`,
				mode: "clerk",
				subject: "user_test",
				organizationId: "org_primary",
				roles: ["org:admin"],
				permissions: ["org:sys_memberships:manage"],
			});
			assert.match(
				getPrincipalOwnerKey(response.locals.authPrincipal as never),
				/^[a-f0-9]{64}$/,
			);

			const publicRoute = createMockResponse();
			let publicRouteNext = false;
			await mcpAuthMiddleware(
				createMockRequest({ path: "/ready" }) as never,
				publicRoute.response as never,
				() => {
					publicRouteNext = true;
				},
			);
			assert.equal(publicRouteNext, true);

			for (const authorization of [
				undefined,
				"Basic credential",
				"Bearer token with extra fields",
			]) {
				const rejected = createMockResponse();
				await mcpAuthMiddleware(
					createMockRequest({ authorization }) as never,
					rejected.response as never,
					() => assert.fail("invalid authorization headers must not pass"),
				);
				assert.equal(rejected.state.statusCode, 401);
				assert.deepEqual(rejected.state.body, {
					error: "Unauthorized: Missing or invalid Authorization Bearer token",
				});
			}

			const invalidJwt = createMockResponse();
			await mcpAuthMiddleware(
				createMockRequest({ authorization: "Bearer not.a.jwt" }) as never,
				invalidJwt.response as never,
				() => assert.fail("invalid JWTs must not pass"),
			);
			assert.equal(invalidJwt.state.statusCode, 401);
			assert.deepEqual(invalidJwt.state.body, {
				error: "Unauthorized: Token validation failed",
			});

			const forbidden = createMockResponse();
			await mcpAuthMiddleware(
				createMockRequest({
					authorization: `Bearer ${forbiddenToken}`,
				}) as never,
				forbidden.response as never,
				() => assert.fail("disallowed organizations must not pass"),
			);
			assert.equal(forbidden.state.statusCode, 403);
			assert.deepEqual(forbidden.state.body, {
				error: "Forbidden: Principal is not authorized",
			});

			const policy = {
				mode: "clerk" as const,
				issuer,
				allowedSubjects: ["user_test"],
				allowedOrganizationIds: ["org_primary"],
				allowedRoles: ["org:admin"],
				requiredPermissions: ["org:read", "org:write"],
			};
			const nestedPrincipal = authorizeClerkClaims(
				{
					sub: " user_test ",
					org_id: "org_primary",
					org_role: "org:admin",
					org_permissions: ["org:read", "org:write", "org:read", null],
					roles: ["org:admin", "org:viewer", "", 7],
					permissions: ["org:write"],
				},
				policy,
			);
			assert.deepEqual(nestedPrincipal, {
				id: `clerk:${issuer}:user_test`,
				mode: "clerk",
				subject: "user_test",
				organizationId: "org_primary",
				roles: ["org:admin", "org:viewer"],
				permissions: ["org:read", "org:write"],
			});

			for (const [claims, message] of [
				[{}, /missing a subject/],
				[{ sub: "other" }, /subject is not authorized/],
				[{ sub: "user_test" }, /organization is not authorized/],
				[
					{
						sub: "user_test",
						org_id: "org_primary",
						org_role: "org:viewer",
					},
					/role is not authorized/,
				],
				[
					{
						sub: "user_test",
						org_id: "org_primary",
						org_role: "org:admin",
						org_permissions: ["org:read"],
					},
					/missing a required permission/,
				],
			] as const) {
				assert.throws(() => authorizeClerkClaims(claims, policy), message);
			}
		});
	});
});

describe("clerk identity-bound policy", () => {
	const issuer = "https://clerk.example.com";
	const jwksUrl = `${issuer}/.well-known/jwks.json`;

	afterEach(() => {
		resetEnv();
		resetHttpAuthStateForTest();
	});

	function configureClerk(extra: Record<string, string>): void {
		process.env.MCP_AUTH_MODE = "clerk";
		process.env.CLERK_ISSUER = issuer;
		process.env.CLERK_AUDIENCE = "test-audience";
		process.env.CLERK_JWKS_URL = jwksUrl;
		for (const key of [
			"CLERK_ALLOWED_SUBJECTS",
			"CLERK_ALLOWED_ORGANIZATION_IDS",
			"CLERK_ALLOWED_ROLES",
			"CLERK_REQUIRED_PERMISSIONS",
		]) {
			delete process.env[key];
		}
		Object.assign(process.env, extra);
	}

	for (const [label, extra] of [
		["roles only", { CLERK_ALLOWED_ROLES: "org:admin" }],
		["permissions only", { CLERK_REQUIRED_PERMISSIONS: "org:billing:read" }],
		[
			"roles and permissions",
			{
				CLERK_ALLOWED_ROLES: "org:admin",
				CLERK_REQUIRED_PERMISSIONS: "org:billing:read",
			},
		],
	] as const) {
		it(`rejects a ${label} policy at startup`, () => {
			configureClerk(extra);
			assert.throws(
				() => resetHttpAuthStateForTest(),
				/requires an identity-bound authorization policy/,
			);
		});
	}

	it("accepts a subject-only or organization-only policy", () => {
		configureClerk({ CLERK_ALLOWED_SUBJECTS: "user_a" });
		assert.doesNotThrow(() => resetHttpAuthStateForTest());
		configureClerk({ CLERK_ALLOWED_ORGANIZATION_IDS: "org_a" });
		assert.doesNotThrow(() => resetHttpAuthStateForTest());
	});

	it("keeps extra constraints conjunctive with the identity allowlist", () => {
		configureClerk({
			CLERK_ALLOWED_ORGANIZATION_IDS: "org_a",
			CLERK_ALLOWED_ROLES: "org:admin",
		});
		resetHttpAuthStateForTest();
		const config = getHttpAuthConfig();
		assert.throws(
			() =>
				authorizeClerkClaims(
					{ sub: "user_a", org_id: "org_a", org_role: "org:member" },
					config,
				),
			/role is not authorized/,
		);
		assert.throws(
			() =>
				authorizeClerkClaims(
					{ sub: "user_a", org_id: "org_b", org_role: "org:admin" },
					config,
				),
			/organization is not authorized/,
		);
	});

	it("rejects signed v1 and v2 tokens from another organization", async () => {
		configureClerk({
			CLERK_ALLOWED_ORGANIZATION_IDS: "org_primary",
			CLERK_ALLOWED_ROLES: "org:admin",
		});
		const { publicKey, privateKey } = await generateKeyPair("RS256", {
			extractable: true,
		});
		const publicJwk = await exportJWK(publicKey);
		publicJwk.kid = "org-bound-key";
		publicJwk.alg = "RS256";
		publicJwk.use = "sig";
		const sign = (claims: Record<string, unknown>) =>
			new SignJWT(claims)
				.setProtectedHeader({ alg: "RS256", kid: "org-bound-key" })
				.setSubject("user_test")
				.setIssuer(issuer)
				.setAudience("test-audience")
				.setIssuedAt()
				.setExpirationTime("5m")
				.sign(privateKey);
		const v1 = await sign({ org_id: "org_other", org_role: "org:admin" });
		const v2 = await sign({ v: 2, o: { id: "org_other", rol: "admin" } });

		await withStubbedJwksFetch(jwksUrl, { keys: [publicJwk] }, async () => {
			resetHttpAuthStateForTest();
			for (const token of [v1, v2]) {
				const { response, state } = createMockResponse();
				await mcpAuthMiddleware(
					createMockRequest({ authorization: `Bearer ${token}` }) as never,
					response as never,
					() => assert.fail("another organization must not pass"),
				);
				assert.equal(state.statusCode, 403);
			}
		});
	});
});

describe("clerk session and claim validation", () => {
	const issuer = "https://clerk.example.com";
	const jwksUrl = `${issuer}/.well-known/jwks.json`;

	afterEach(() => {
		resetEnv();
		resetHttpAuthStateForTest();
	});

	async function setup() {
		process.env.MCP_AUTH_MODE = "clerk";
		process.env.CLERK_ISSUER = issuer;
		process.env.CLERK_AUDIENCE = "test-audience";
		process.env.CLERK_JWKS_URL = jwksUrl;
		for (const key of [
			"CLERK_ALLOWED_SUBJECTS",
			"CLERK_ALLOWED_ORGANIZATION_IDS",
			"CLERK_ALLOWED_ROLES",
			"CLERK_REQUIRED_PERMISSIONS",
		]) {
			delete process.env[key];
		}
		process.env.CLERK_ALLOWED_SUBJECTS = "user_test";
		const { publicKey, privateKey } = await generateKeyPair("RS256", {
			extractable: true,
		});
		const publicJwk = await exportJWK(publicKey);
		publicJwk.kid = "session-key";
		publicJwk.alg = "RS256";
		publicJwk.use = "sig";
		const sign = (
			claims: Record<string, unknown>,
			overrides: {
				issuer?: string;
				audience?: string;
				exp?: string | number;
			} = {},
		) =>
			new SignJWT(claims)
				.setProtectedHeader({ alg: "RS256", kid: "session-key" })
				.setSubject("user_test")
				.setIssuer(overrides.issuer ?? issuer)
				.setAudience(overrides.audience ?? "test-audience")
				.setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
				.setExpirationTime(overrides.exp ?? "5m")
				.sign(privateKey);
		return { jwks: { keys: [publicJwk] }, sign };
	}

	async function run(token: string) {
		resetHttpAuthStateForTest();
		const { response, state } = createMockResponse();
		let nextCalled = false;
		await mcpAuthMiddleware(
			createMockRequest({ authorization: `Bearer ${token}` }) as never,
			response as never,
			() => {
				nextCalled = true;
			},
		);
		return { state, nextCalled };
	}

	it("rejects pending sessions with a generic 401", async () => {
		const { jwks, sign } = await setup();
		const token = await sign({ sts: "pending" });
		await withStubbedJwksFetch(jwksUrl, jwks, async () => {
			const { state, nextCalled } = await run(token);
			assert.equal(nextCalled, false);
			assert.equal(state.statusCode, 401);
			assert.deepEqual(state.body, {
				error: "Unauthorized: Token validation failed",
			});
		});
	});

	it("accepts active sessions and sessions with no sts", async () => {
		const { jwks, sign } = await setup();
		const active = await sign({ sts: "active" });
		const bare = await sign({});
		await withStubbedJwksFetch(jwksUrl, jwks, async () => {
			assert.equal((await run(active)).nextCalled, true);
			assert.equal((await run(bare)).nextCalled, true);
		});
	});

	it("rejects tokens with the wrong audience, wrong issuer or an expired exp", async () => {
		const { jwks, sign } = await setup();
		const tokens = [
			await sign({}, { audience: "someone-else" }),
			await sign({}, { issuer: "https://evil.example.com" }),
			await sign({}, { exp: Math.floor(Date.now() / 1000) - 600 }),
		];
		await withStubbedJwksFetch(jwksUrl, jwks, async () => {
			for (const token of tokens) {
				const { state, nextCalled } = await run(token);
				assert.equal(nextCalled, false);
				assert.equal(state.statusCode, 401);
			}
		});
	});
});

describe("clerk v2 session token decoding", () => {
	const issuer = "https://clerk.example.com";
	const policy = { mode: "clerk" as const, issuer };

	it("reads the organization and role from the compact o claim", () => {
		const principal = authorizeClerkClaims(
			{ sub: "user_a", v: 2, o: { id: "org_a", rol: "admin" } },
			policy,
		);
		assert.equal(principal.organizationId, "org_a");
		assert.deepEqual(principal.roles, ["org:admin"]);
		assert.deepEqual(principal.permissions, []);
	});

	it("keeps v1 flat claims working", () => {
		const principal = authorizeClerkClaims(
			{
				sub: "user_a",
				v: 1,
				org_id: "org_a",
				org_role: "org:admin",
				org_permissions: ["org:billing:read"],
			},
			policy,
		);
		assert.equal(principal.organizationId, "org_a");
		assert.deepEqual(principal.roles, ["org:admin"]);
		assert.deepEqual(principal.permissions, ["org:billing:read"]);
	});

	it("does not trust flat org claims on a v2 token", () => {
		const principal = authorizeClerkClaims(
			{
				sub: "user_a",
				v: 2,
				org_id: "org_flat",
				org_role: "org:admin",
				org_permissions: ["org:billing:read"],
			},
			policy,
		);
		assert.equal(principal.organizationId, undefined);
		assert.deepEqual(principal.roles, []);
		assert.deepEqual(principal.permissions, []);
	});

	it("rebuilds permissions from fea, o.per and o.fpm (Clerk docs example)", () => {
		const principal = authorizeClerkClaims(
			{
				sub: "user_a",
				v: 2,
				fea: "o:dashboard,o:teams",
				o: { id: "org_a", rol: "admin", per: "manage,read", fpm: "3,2" },
			},
			policy,
		);
		assert.deepEqual(principal.permissions, [
			"org:dashboard:manage",
			"org:dashboard:read",
			"org:teams:read",
		]);
	});

	it("skips zero and missing masks", () => {
		const principal = authorizeClerkClaims(
			{
				sub: "user_a",
				v: 2,
				fea: "o:a,o:b,o:c",
				o: { id: "org_a", per: "read,write", fpm: "0,2" },
			},
			policy,
		);
		assert.deepEqual(principal.permissions, ["org:b:write"]);
	});

	it("skips an invalid mask but still grants from a valid one", () => {
		const config = { ...policy, requiredPermissions: ["org:b:read"] };
		const principal = authorizeClerkClaims(
			{
				sub: "user_a",
				v: 2,
				fea: "o:a,o:b",
				o: { id: "org_a", per: "read", fpm: "abc,1" },
			},
			config,
		);
		assert.deepEqual(principal.permissions, ["org:b:read"]);
	});

	it("merges top-level permissions and roles on a v2 token", () => {
		const config = {
			...policy,
			allowedRoles: ["custom_role"],
			requiredPermissions: ["mcp:invoke"],
		};
		const principal = authorizeClerkClaims(
			{
				sub: "user_a",
				v: 2,
				permissions: ["mcp:invoke"],
				roles: ["custom_role"],
				o: { id: "org_a" },
			},
			config,
		);
		assert.deepEqual(principal.permissions, ["mcp:invoke"]);
		assert.deepEqual(principal.roles, ["custom_role"]);
	});

	it("only counts org-scoped features and keeps their order", () => {
		const principal = authorizeClerkClaims(
			{
				sub: "user_a",
				v: 2,
				fea: "u:personal,o:teams,ou:shared",
				o: { id: "org_a", per: "read", fpm: "1,1" },
			},
			policy,
		);
		assert.deepEqual(principal.permissions, [
			"org:teams:read",
			"org:shared:read",
		]);
	});

	it("decodes masks wider than 32 bits", () => {
		const names = Array.from({ length: 40 }, (_, i) => `p${i}`).join(",");
		const principal = authorizeClerkClaims(
			{
				sub: "user_a",
				v: 2,
				fea: "o:wide",
				// bits 0 and 35
				o: { id: "org_a", per: names, fpm: String((1n << 35n) | 1n) },
			},
			policy,
		);
		assert.deepEqual(principal.permissions, ["org:wide:p0", "org:wide:p35"]);
	});

	it("ignores mask bits beyond the permission list", () => {
		const principal = authorizeClerkClaims(
			{
				sub: "user_a",
				v: 2,
				fea: "o:f",
				o: { id: "org_a", per: "read", fpm: "7" },
			},
			policy,
		);
		assert.deepEqual(principal.permissions, ["org:f:read"]);
	});

	it("grants nothing for malformed mappings", () => {
		for (const claims of [
			{ fea: "o:f", o: { id: "org_a", per: "read", fpm: "abc" } },
			{ fea: "o:f", o: { id: "org_a", per: "read", fpm: "-1" } },
			{ fea: "o:f", o: { id: "org_a", per: "read", fpm: "1.5" } },
			{ fea: "nocolon", o: { id: "org_a", per: "read", fpm: "1" } },
			{ fea: "o:f", o: { id: "org_a", per: ["read"], fpm: "1" } },
			{ fea: "o:f", o: { id: "org_a", per: "read" } },
			{ fea: ["o:f"], o: { id: "org_a", per: "read", fpm: "1" } },
			{ o: { id: "org_a", per: "read", fpm: "1" } },
		]) {
			const principal = authorizeClerkClaims(
				{ sub: "user_a", v: 2, ...claims },
				policy,
			);
			assert.deepEqual(principal.permissions, [], JSON.stringify(claims));
		}
	});

	it("authorizes a v2 token against role and permission constraints", () => {
		const config = {
			...policy,
			allowedOrganizationIds: ["org_a"],
			allowedRoles: ["org:admin"],
			requiredPermissions: ["org:billing:read"],
		};
		const claims = {
			sub: "user_a",
			v: 2,
			fea: "o:billing",
			o: { id: "org_a", rol: "admin", per: "read", fpm: "1" },
		};
		assert.doesNotThrow(() => authorizeClerkClaims(claims, config));
		assert.throws(
			() =>
				authorizeClerkClaims(
					{ ...claims, o: { ...claims.o, rol: "member" } },
					config,
				),
			/role is not authorized/,
		);
		assert.throws(
			() =>
				authorizeClerkClaims(
					{ ...claims, o: { ...claims.o, fpm: "0" } },
					config,
				),
			/missing a required permission/,
		);
	});
});

describe("clerk auth mode deprecation warning", () => {
	afterEach(() => {
		mock.restoreAll();
	});

	function captureStderr(): string[] {
		const lines: string[] = [];
		mock.method(process.stderr, "write", (chunk: string | Uint8Array) => {
			lines.push(String(chunk));
			return true;
		});
		return lines;
	}

	function baseConfig(mode: "none" | "bearer" | "clerk") {
		return {
			mode,
			allowedSubjects: [],
			allowedOrganizationIds: [],
			allowedRoles: [],
			requiredPermissions: [],
		} as unknown as Parameters<typeof warnIfDeprecatedAuthMode>[0];
	}

	it("logs one warn entry for clerk mode", () => {
		const lines = captureStderr();
		warnIfDeprecatedAuthMode(baseConfig("clerk"));
		const warnings = lines
			.map((line) => JSON.parse(line) as { level: string; message: string })
			.filter((entry) => entry.message.includes("MCP_AUTH_MODE=clerk"));
		assert.equal(warnings.length, 1);
		assert.equal(warnings[0]?.level, "warn");
		assert.match(warnings[0]?.message ?? "", /0\.17\.0/);
		assert.match(warnings[0]?.message ?? "", /2027-01-31/);
	});

	it("stays quiet for bearer and none", () => {
		const lines = captureStderr();
		warnIfDeprecatedAuthMode(baseConfig("bearer"));
		warnIfDeprecatedAuthMode(baseConfig("none"));
		assert.equal(lines.length, 0);
	});
});

// verifyClerkToken re-checks the JWKS URL, issuer and audience before it builds
// a verifier. Env parsing already refuses a clerk config without them, so only
// a config object altered after load reaches these checks. getHttpAuthConfig
// hands out the live object, which is how a test gets one there.
describe("clerk verification with an incomplete config", () => {
	afterEach(() => {
		mock.restoreAll();
		resetEnv();
		resetHttpAuthStateForTest();
	});

	async function rejectionReason(
		strip: (config: ReturnType<typeof getHttpAuthConfig>) => void,
	): Promise<{ status?: number; body?: unknown; reason?: unknown }> {
		process.env.MCP_AUTH_MODE = "clerk";
		allowTestClerkSubject();
		process.env.CLERK_ISSUER = "https://clerk.example.com";
		process.env.CLERK_AUDIENCE = "test-audience";
		delete process.env.CLERK_JWKS_URL;
		resetHttpAuthStateForTest();
		strip(getHttpAuthConfig());

		const warnings: Array<{ metadata?: { reason?: unknown } }> = [];
		mock.method(Logger, "warn", (_message: string, extra?: object) => {
			warnings.push(extra as { metadata?: { reason?: unknown } });
		});

		const { response, state } = createMockResponse();
		let nextCalled = false;
		await mcpAuthMiddleware(
			createMockRequest({
				authorization:
					"Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEyMyJ9.sig",
			}) as never,
			response as never,
			() => {
				nextCalled = true;
			},
		);

		assert.equal(nextCalled, false);
		assert.equal(warnings.length, 1);
		return {
			status: state.statusCode,
			body: state.body,
			reason: warnings[0]?.metadata?.reason,
		};
	}

	it("answers 401 when the JWKS URL is missing", async () => {
		const outcome = await rejectionReason((config) => {
			config.jwksUrl = undefined;
		});
		assert.equal(outcome.status, 401);
		assert.deepEqual(outcome.body, {
			error: "Unauthorized: Token validation failed",
		});
		assert.equal(outcome.reason, "Missing Clerk JWKS URL configuration");
	});

	it("answers 401 when the issuer is missing", async () => {
		const outcome = await rejectionReason((config) => {
			config.issuer = undefined;
		});
		assert.equal(outcome.status, 401);
		assert.equal(outcome.reason, "Missing Clerk issuer configuration");
	});

	it("answers 401 when the audience is missing or empty", async () => {
		const missing = await rejectionReason((config) => {
			config.audience = undefined;
		});
		assert.equal(missing.status, 401);
		assert.equal(missing.reason, "Missing Clerk audience configuration");

		mock.restoreAll();
		const empty = await rejectionReason((config) => {
			config.audience = [];
		});
		assert.equal(empty.status, 401);
		assert.equal(empty.reason, "Missing Clerk audience configuration");
	});
});

// ---------------------------------------------------------------------------
// Seeded corpus: Clerk claim decoding and bearer header parsing (FZ5)
//
// A fixed-seed PRNG drives a few thousand generated claim payloads and
// Authorization headers through the exported entry points. An independent
// reference, written from the documented session token v2 rules, says what
// each input may grant. The implementation may be stricter than the reference
// (subset) but must never grant a permission, role or organization the
// reference doesn't. Where the reference is confident, the two must be equal.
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

// Reference decoder. Rules, from Clerk's session token v2 documentation
// (https://clerk.com/docs/guides/sessions/session-tokens) and jwtPayloadParser:
//  - v === 2 tokens carry the org in `o` ({ id, rol, per, fpm, slg }); flat
//    org_* claims are v1 only and are ignored on v2.
//  - `fea` lists `<scope>:<feature>`; a feature is organization-scoped when
//    its scope is o, ou or uo. User-only (`u`) features have no org mask.
//  - `o.per` lists permission names; `o.fpm` holds one decimal bitmask per
//    org-scoped feature, in `fea` order. Bit i of a feature's mask grants
//    `org:<feature>:<per[i]>`. A mask that isn't plain decimal skips only its
//    own feature, and a missing mask grants nothing.
//  - `o.rol` becomes the role `org:<rol>`. Top-level `roles` and `permissions`
//    arrays are custom template claims and add to the decoded ones.
//  - Masks are read as arbitrary-width integers. Clerk's own parser uses JS
//    32-bit ops, so masks at or above 2^32 are flagged unconfident.
const REF_ORG_SCOPES = new Set(["o", "ou", "uo"]);

interface Reference {
	subject: string | undefined;
	organizationId: string | undefined;
	roles: Set<string>;
	permissions: Set<string>;
	confident: boolean;
}

function refText(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const text = value.trim();
	return text === "" ? undefined : text;
}

function refTextList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	for (const item of value) {
		const text = refText(item);
		if (text !== undefined) out.push(text);
	}
	return out;
}

function refIsDecimal(text: string): boolean {
	if (text.length === 0) return false;
	for (const ch of text) {
		if (ch < "0" || ch > "9") return false;
	}
	return true;
}

function refCompactPermissions(
	fea: unknown,
	per: unknown,
	fpm: unknown,
): { granted: string[]; confident: boolean } {
	if (
		typeof fea !== "string" ||
		typeof per !== "string" ||
		typeof fpm !== "string"
	) {
		return { granted: [], confident: true };
	}
	const orgFeatures: string[] = [];
	for (const rawEntry of fea.split(",")) {
		const entry = rawEntry.trim();
		const at = entry.indexOf(":");
		if (at < 0) {
			// Malformed feature list: the reference isn't sure how Clerk would
			// treat it, so only the "no over-grant" half is asserted.
			return { granted: [], confident: false };
		}
		if (REF_ORG_SCOPES.has(entry.slice(0, at))) {
			orgFeatures.push(entry.slice(at + 1));
		}
	}
	const names = per.split(",").map((name) => name.trim());
	const masks = fpm.split(",").map((mask) => mask.trim());
	let confident = true;
	const granted: string[] = [];
	orgFeatures.forEach((feature, featureIndex) => {
		const mask = masks[featureIndex];
		if (feature === "" || mask === undefined || !refIsDecimal(mask)) return;
		const value = BigInt(mask);
		if (value >= 2n ** 32n) confident = false;
		names.forEach((name, bit) => {
			if (name !== "" && (value / 2n ** BigInt(bit)) % 2n === 1n) {
				granted.push(`org:${feature}:${name}`);
			}
		});
	});
	return { granted, confident };
}

function referenceDecode(claims: Record<string, unknown>): Reference {
	const subject = refText(claims.sub);
	const roles = new Set<string>();
	const permissions = new Set<string>();
	let organizationId: string | undefined;
	let confident = true;
	if (claims.v === 2) {
		const org =
			typeof claims.o === "object" &&
			claims.o !== null &&
			!Array.isArray(claims.o)
				? (claims.o as Record<string, unknown>)
				: {};
		organizationId = refText(org.id);
		const rol = refText(org.rol);
		if (rol !== undefined) roles.add(`org:${rol}`);
		const compact = refCompactPermissions(claims.fea, org.per, org.fpm);
		confident = compact.confident;
		for (const granted of compact.granted) permissions.add(granted);
	} else {
		organizationId = refText(claims.org_id);
		const role = refText(claims.org_role);
		if (role !== undefined) roles.add(role);
		for (const p of refTextList(claims.org_permissions)) permissions.add(p);
	}
	for (const role of refTextList(claims.roles)) roles.add(role);
	for (const p of refTextList(claims.permissions)) permissions.add(p);
	return { subject, organizationId, roles, permissions, confident };
}

function referenceAuthorizes(
	ref: Reference,
	config: {
		allowedSubjects?: string[];
		allowedOrganizationIds?: string[];
		allowedRoles?: string[];
		requiredPermissions?: string[];
	},
): boolean {
	if (ref.subject === undefined) return false;
	if (config.allowedSubjects && !config.allowedSubjects.includes(ref.subject)) {
		return false;
	}
	if (config.allowedOrganizationIds) {
		if (
			ref.organizationId === undefined ||
			!config.allowedOrganizationIds.includes(ref.organizationId)
		) {
			return false;
		}
	}
	if (config.allowedRoles) {
		if (!config.allowedRoles.some((role) => ref.roles.has(role))) return false;
	}
	if (config.requiredPermissions) {
		if (!config.requiredPermissions.every((p) => ref.permissions.has(p))) {
			return false;
		}
	}
	return true;
}

const CORPUS_FEATURES = [
	"billing",
	"team",
	"reports",
	"",
	"  spaced ",
	"billing",
];
const CORPUS_PERMS = ["read", "write", "manage", "", " pad ", "read"];
const CORPUS_SCOPES = ["o", "u", "ou", "uo", "", "x", "O", "oo", " o"];
const CORPUS_MASKS = [
	"-1",
	"1.5",
	"abc",
	"",
	"0x1",
	"+1",
	"1e3",
	"4294967296",
	"1099511627776",
	"18446744073709551616",
	"4294967295",
	"007",
	" 3 ",
	"٣",
];
const CORPUS_JUNK: unknown[] = [
	0,
	7,
	true,
	null,
	[],
	["o:billing"],
	{},
	{ a: 1 },
	"",
	"   ",
];

function junkOr(rng: Rng, value: unknown, junkRate: number): unknown {
	return rng.chance(junkRate) ? rng.pick(CORPUS_JUNK) : value;
}

function genOrgFeatureCount(entries: string[]): number {
	return entries.filter((entry) => {
		const scope = entry.trim().split(":")[0] ?? "";
		return scope === "o" || scope === "ou" || scope === "uo";
	}).length;
}

function genFlatList(rng: Rng): unknown {
	if (rng.chance(0.4)) return undefined;
	if (rng.chance(0.1)) return rng.pick(CORPUS_JUNK);
	const out: unknown[] = [];
	for (let i = rng.int(4); i > 0; i--) {
		out.push(
			rng.pick([
				"org:billing:read",
				"org:team:write",
				"org:admin",
				" org:billing:read ",
				"",
				"  ",
				7,
				null,
				["org:billing:read"],
			]),
		);
	}
	return out;
}

function genClaims(rng: Rng): Record<string, unknown> {
	const claims: Record<string, unknown> = {};
	if (!rng.chance(0.03)) {
		claims.sub = junkOr(rng, rng.pick(["user_a", "user_b", " user_a "]), 0.04);
	}
	const v = rng.pick([2, 2, 2, 2, 2, 1, 1, undefined, "2", 3, null]);
	if (v !== undefined) claims.v = v;

	const entries: string[] = [];
	for (let i = rng.int(5); i > 0; i--) {
		const scope = rng.pick(CORPUS_SCOPES);
		const name = rng.pick(CORPUS_FEATURES);
		entries.push(
			rng.chance(0.04)
				? name
				: `${scope}:${name}`.replace(/^/, rng.chance(0.1) ? " " : ""),
		);
	}
	const orgCount = genOrgFeatureCount(entries);

	const permNames: string[] = [];
	for (let i = rng.int(6); i > 0; i--) permNames.push(rng.pick(CORPUS_PERMS));

	let maskCount = orgCount;
	if (rng.chance(0.2))
		maskCount = Math.max(0, maskCount + rng.pick([-2, -1, 1, 2]));
	const masks: string[] = [];
	for (let i = 0; i < maskCount; i++) {
		masks.push(
			rng.chance(0.15)
				? rng.pick(CORPUS_MASKS)
				: String(rng.int(2 ** Math.max(1, permNames.length))),
		);
	}

	const joiner = (items: string[]) => items.join(rng.chance(0.1) ? " , " : ",");
	const org: Record<string, unknown> = {};
	if (!rng.chance(0.1))
		org.id = junkOr(rng, rng.pick(["org_a", "org_b", " org_a "]), 0.08);
	if (!rng.chance(0.2))
		org.rol = junkOr(rng, rng.pick(["admin", "member", " admin "]), 0.1);
	if (rng.chance(0.5)) org.slg = rng.pick(["acme", "org_zzz", 5]);
	if (!rng.chance(0.06)) org.per = junkOr(rng, joiner(permNames), 0.06);
	if (!rng.chance(0.08)) org.fpm = junkOr(rng, joiner(masks), 0.06);
	claims.o = rng.chance(0.05) ? rng.pick(CORPUS_JUNK) : org;
	if (!rng.chance(0.05)) claims.fea = junkOr(rng, joiner(entries), 0.06);

	if (rng.chance(0.35)) claims.org_id = rng.pick(["org_a", "org_b", 5]);
	if (rng.chance(0.35))
		claims.org_role = rng.pick(["org:admin", "org:member", 5]);
	const flatPerms = genFlatList(rng);
	if (flatPerms !== undefined) claims.org_permissions = flatPerms;
	const roles = genFlatList(rng);
	if (roles !== undefined) claims.roles = roles;
	const permissions = genFlatList(rng);
	if (permissions !== undefined) claims.permissions = permissions;
	return claims;
}

function genPolicyList(
	rng: Rng,
	pool: readonly string[],
): string[] | undefined {
	if (rng.chance(0.45)) return undefined;
	if (rng.chance(0.08)) return [];
	const out: string[] = [];
	for (let i = 1 + rng.int(2); i > 0; i--) out.push(rng.pick(pool));
	return out;
}

const CORPUS_ISSUER = "https://clerk.example.com";
const CLAIM_CORPUS_SIZE = 4000;
const POLICY_CORPUS_SIZE = 4000;

describe("seeded corpus: clerk claim decoding against the reference", () => {
	it("never grants a permission, role or organization the reference doesn't", () => {
		const rng = new Rng(0xc1e4f25);
		const policy = { mode: "clerk" as const, issuer: CORPUS_ISSUER };
		let granting = 0;
		let compactGrants = 0;
		let confident = 0;
		let rejected = 0;
		for (let i = 0; i < CLAIM_CORPUS_SIZE; i++) {
			const claims = genClaims(rng);
			const label = `#${i} ${JSON.stringify(claims)}`;
			const ref = referenceDecode(claims);
			let principal: ReturnType<typeof authorizeClerkClaims>;
			try {
				principal = authorizeClerkClaims(claims, policy);
			} catch {
				rejected++;
				assert.equal(
					ref.subject,
					undefined,
					`rejected with a subject ${label}`,
				);
				continue;
			}
			assert.notEqual(
				ref.subject,
				undefined,
				`accepted without subject ${label}`,
			);
			assert.equal(principal.subject, ref.subject, label);
			if (principal.organizationId !== undefined) {
				assert.equal(principal.organizationId, ref.organizationId, label);
			}
			for (const role of principal.roles) {
				assert.ok(ref.roles.has(role), `over-granted role ${role} ${label}`);
			}
			for (const permission of principal.permissions) {
				assert.ok(
					ref.permissions.has(permission),
					`over-granted permission ${permission} ${label}`,
				);
			}
			if (ref.confident) {
				confident++;
				assert.equal(principal.organizationId, ref.organizationId, label);
				assert.deepEqual(
					[...principal.roles].sort(),
					[...ref.roles].sort(),
					label,
				);
				assert.deepEqual(
					[...principal.permissions].sort(),
					[...ref.permissions].sort(),
					label,
				);
			}
			if (principal.permissions.length > 0) granting++;
			if (principal.permissions.some((p) => p.split(":").length === 3)) {
				compactGrants++;
			}
		}
		// Guard against a vacuous corpus.
		assert.ok(
			rejected > 20 && rejected < CLAIM_CORPUS_SIZE / 4,
			`rejected ${rejected}`,
		);
		assert.ok(granting > 1000, `granting ${granting}`);
		assert.ok(compactGrants > 800, `compactGrants ${compactGrants}`);
		assert.ok(confident > 2500, `confident ${confident}`);
	});

	it("never authorizes a principal the reference would reject", () => {
		const rng = new Rng(0x5eed0a7);
		let authorized = 0;
		let denied = 0;
		for (let i = 0; i < POLICY_CORPUS_SIZE; i++) {
			const claims = genClaims(rng);
			const config = {
				mode: "clerk" as const,
				issuer: CORPUS_ISSUER,
				allowedSubjects: genPolicyList(rng, ["user_a", "user_b"]),
				allowedOrganizationIds: genPolicyList(rng, ["org_a", "org_b"]),
				allowedRoles: genPolicyList(rng, ["org:admin", "org:member", "admin"]),
				requiredPermissions: genPolicyList(rng, [
					"org:billing:read",
					"org:billing:write",
					"org:team:read",
					"org:team:manage",
					"org:reports:read",
				]),
			};
			const label = `#${i} ${JSON.stringify({ claims, config })}`;
			const ref = referenceDecode(claims);
			const expected = referenceAuthorizes(ref, config);
			let actual = true;
			try {
				authorizeClerkClaims(claims, config);
			} catch {
				actual = false;
			}
			if (actual) {
				assert.ok(expected, `authorized what the reference rejects ${label}`);
				authorized++;
			} else {
				denied++;
			}
			if (ref.confident) {
				assert.equal(actual, expected, label);
			}
		}
		assert.ok(authorized > 200, `authorized ${authorized}`);
		assert.ok(denied > 200, `denied ${denied}`);
	});
});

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
			resetEnv();
			resetHttpAuthStateForTest();
		}
	});
});
