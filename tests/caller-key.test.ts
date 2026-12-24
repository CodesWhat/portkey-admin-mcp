import assert from "node:assert/strict";
import { createHash, randomInt } from "node:crypto";
import {
	createServer as createHttpServer,
	type Server as HttpServer,
	request as httpRequest,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import net from "node:net";
import { afterEach, describe, it, mock } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { type CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { withStubbedJwksFetch } from "./helpers/jwks-stub.js";

// The logger reads LOG_LEVEL once at load. Debug level makes the log capture
// below see every line the server can write, not only warnings and errors.
process.env.LOG_LEVEL = "debug";

const { resetHttpAuthStateForTest } = await import("../src/lib/auth.js");
const { CALLER_KEY_HEADER, parseCallerKeyHeader } = await import(
	"../src/lib/caller-key.js"
);
const { getServerConfig, parseCallerKeysFlag, resolveCallerKeys } =
	await import("../src/lib/config.js");
const { redactCredentials } = await import(
	"../src/lib/credential-redaction.js"
);
const { createHttpAppRuntime } = await import("../src/lib/http-app.js");
const { Logger } = await import("../src/lib/logger.js");
const { createMcpServer } = await import("../src/lib/mcp-server.js");
const { redactResultValues, redactStringValues } = await import(
	"../src/lib/redact-values.js"
);
const { resetSecurityStateForTest } = await import("../src/lib/security.js");
const { getSharedPortkeyService } = await import("../src/services/index.js");
const { registerAllTools } = await import("../src/tools/index.js");
const { MISSING_API_KEY_PLACEHOLDER } = await import(
	"../src/services/base.service.js"
);

const AUTH_SECRET = "caller-key-test-bearer-secret";
const ENV_KEY = "env-key-shared-by-the-server";

const MANAGED_ENV_KEYS = [
	"ALLOWED_ORIGINS",
	"CLERK_ALLOWED_ORGANIZATION_IDS",
	"CLERK_ALLOWED_ROLES",
	"CLERK_ALLOWED_SUBJECTS",
	"CLERK_AUDIENCE",
	"CLERK_ISSUER",
	"CLERK_JWKS_URL",
	"CLERK_REQUIRED_PERMISSIONS",
	"MCP_ALLOW_UNAUTHENTICATED_HTTP",
	"MCP_AUTH_MODE",
	"MCP_AUTH_TOKEN",
	"MCP_HOST",
	"MCP_TRANSPORT",
	"MCP_TRUST_PROXY",
	"PORT",
	"PORTKEY_ALLOW_INSECURE_HTTP",
	"PORTKEY_ALLOW_PRIVATE_BASE_URL",
	"PORTKEY_API_KEY",
	"PORTKEY_BASE_URL",
	"PORTKEY_CALLER_KEYS",
	"PORTKEY_READ_ONLY",
	"PORTKEY_TOOL_DOMAINS",
	"PORTKEY_TOOL_MODE",
	"RATE_LIMIT_ENABLED",
] as const;

type UpstreamMode =
	| "ok"
	| "echo-401"
	| "echo-200"
	| "echo-operator"
	| "echo-operator-401";

interface UpstreamCall {
	path: string;
	key: string | undefined;
	authorization: string | undefined;
}

interface Upstream {
	calls: UpstreamCall[];
	mode: UpstreamMode;
	maxDelayMs: number;
	baseUrl: string;
	close(): Promise<void>;
}

/** Short stable label for a key, so a response can prove which key reached upstream. */
function label(key: string | undefined): string {
	return createHash("sha256")
		.update(key ?? "none")
		.digest("hex")
		.slice(0, 12);
}

async function startUpstream(): Promise<Upstream> {
	const state: Upstream = {
		calls: [],
		mode: "ok",
		maxDelayMs: 0,
		baseUrl: "",
		close: async () => {},
	};
	const server: HttpServer = createHttpServer(
		(req: IncomingMessage, res: ServerResponse) => {
			const header = req.headers["x-portkey-api-key"];
			const key = typeof header === "string" ? header : undefined;
			state.calls.push({
				path: req.url ?? "",
				key,
				authorization: req.headers.authorization,
			});
			const reply = () => {
				if (state.mode === "echo-401") {
					res.writeHead(401, { "content-type": "application/json" });
					res.end(
						JSON.stringify({
							error: { message: `Invalid API key ${key} was rejected` },
						}),
					);
					return;
				}
				if (state.mode === "echo-operator-401") {
					res.writeHead(401, { "content-type": "application/json" });
					res.end(
						JSON.stringify({
							error: { message: `Rejected ${key}, expected ${ENV_KEY}` },
						}),
					);
					return;
				}
				// echo-operator plays an upstream record that carries the operator's
				// key even though the request used a caller's key.
				const name =
					state.mode === "echo-200"
						? `ws-${key}`
						: state.mode === "echo-operator"
							? `ws-${ENV_KEY}`
							: `ws-${label(key)}`;
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						total: 1,
						object: "list",
						data: [
							{
								id: "w1",
								name,
								slug: "w1",
								description: null,
								created_at: "2026-01-01T00:00:00Z",
								last_updated_at: "2026-01-01T00:00:00Z",
							},
						],
					}),
				);
			};
			const delay =
				state.maxDelayMs > 0 ? randomInt(0, state.maxDelayMs + 1) : 0;
			setTimeout(reply, delay);
		},
	);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	state.baseUrl = `http://127.0.0.1:${address.port}/v1`;
	state.close = () =>
		new Promise<void>((resolve) => {
			server.closeAllConnections();
			server.close(() => resolve());
		});
	return state;
}

const MODERN_META = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientInfo": {
		name: "caller-key-test",
		version: "1.0.0",
	},
	"io.modelcontextprotocol/clientCapabilities": {},
};

interface McpReply {
	status: number;
	text: string;
	body: {
		error?: { code: number; message: string };
		result?: { isError?: boolean; content?: Array<{ text?: string }> };
	};
}

function parseReplyBody(text: string, contentType: string): McpReply["body"] {
	if (contentType.includes("text/event-stream")) {
		const data = text.split("\n").find((line) => line.startsWith("data: "));
		assert.ok(data, text);
		return JSON.parse(data.slice(6));
	}
	return JSON.parse(text);
}

interface RuntimeContext {
	baseUrl: string;
	upstream: Upstream;
	callTool(options?: {
		callerKey?: string;
		/** false sends no Authorization header, a string replaces the bearer secret. */
		bearer?: boolean | string;
		tool?: string;
		args?: Record<string, unknown>;
	}): Promise<McpReply>;
}

function applyEnvironment(
	overrides: Record<string, string | undefined>,
): () => void {
	const previous = new Map(
		MANAGED_ENV_KEYS.map((key) => [key, process.env[key]]),
	);
	for (const key of MANAGED_ENV_KEYS) {
		delete process.env[key];
	}
	Object.assign(process.env, {
		ALLOWED_ORIGINS: "http://127.0.0.1",
		MCP_AUTH_MODE: "bearer",
		MCP_AUTH_TOKEN: AUTH_SECRET,
		MCP_HOST: "127.0.0.1",
		MCP_TRANSPORT: "http",
		PORT: "32189",
		RATE_LIMIT_ENABLED: "false",
		PORTKEY_ALLOW_INSECURE_HTTP: "true",
		PORTKEY_ALLOW_PRIVATE_BASE_URL: "true",
	});
	for (const [key, value] of Object.entries(overrides)) {
		if (value === undefined) {
			delete process.env[key];
		} else {
			process.env[key] = value;
		}
	}
	resetHttpAuthStateForTest();
	return () => {
		for (const key of MANAGED_ENV_KEYS) {
			const value = previous.get(key);
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
		resetHttpAuthStateForTest();
	};
}

async function withApp(
	overrides: Record<string, string | undefined>,
	run: (context: RuntimeContext) => Promise<void>,
): Promise<void> {
	const upstream = await startUpstream();
	const restore = applyEnvironment({
		PORTKEY_BASE_URL: upstream.baseUrl,
		...overrides,
	});
	await resetSecurityStateForTest();
	const runtime = createHttpAppRuntime();
	const listener = createHttpServer(runtime.app);
	await new Promise<void>((resolve) =>
		listener.listen(0, "127.0.0.1", resolve),
	);
	const address = listener.address();
	assert.ok(address && typeof address !== "string");
	const baseUrl = `http://127.0.0.1:${address.port}`;

	let nextId = 1;
	const callTool: RuntimeContext["callTool"] = async (options = {}) => {
		const headers: Record<string, string> = {
			accept: "application/json, text/event-stream",
			"content-type": "application/json",
			"mcp-protocol-version": "2026-07-28",
			"mcp-method": "tools/call",
			"mcp-name": options.tool ?? "list_workspaces",
		};
		if (options.bearer !== false) {
			headers.authorization = `Bearer ${
				typeof options.bearer === "string" ? options.bearer : AUTH_SECRET
			}`;
		}
		if (options.callerKey !== undefined) {
			headers[CALLER_KEY_HEADER] = options.callerKey;
		}
		const response = await fetch(`${baseUrl}/mcp`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: nextId++,
				method: "tools/call",
				params: {
					name: options.tool ?? "list_workspaces",
					arguments: options.args ?? {},
					_meta: MODERN_META,
				},
			}),
			signal: AbortSignal.timeout(10_000),
		});
		const text = await response.text();
		let body: McpReply["body"] = {};
		try {
			body = parseReplyBody(text, response.headers.get("content-type") ?? "");
		} catch {
			// Auth failures answer with a plain JSON body; the raw text still counts.
		}
		return { status: response.status, text, body };
	};

	try {
		await run({ baseUrl, upstream, callTool });
	} finally {
		await runtime.closeHttpApp().catch(() => {});
		await new Promise<void>((resolve) => listener.close(() => resolve()));
		await upstream.close();
		restore();
		await resetSecurityStateForTest();
	}
}

function resultText(reply: McpReply): string {
	return reply.body.result?.content?.[0]?.text ?? "";
}

function captureStderr(): { lines: () => string; stop: () => void } {
	const written: string[] = [];
	const spy = mock.method(process.stderr, "write", ((chunk: unknown) => {
		written.push(typeof chunk === "string" ? chunk : String(chunk));
		return true;
	}) as typeof process.stderr.write);
	return {
		lines: () => written.join(""),
		stop: () => spy.mock.restore(),
	};
}

function randomKey(prefix: string): string {
	// Padded so every key clears the 16-character minimum.
	const part = () =>
		randomInt(0, 2 ** 31)
			.toString(36)
			.padStart(6, "0");
	return `${prefix}-${part()}${part()}`;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
	mock.restoreAll();
});

describe("per-caller Portkey key (HTTP)", { concurrency: false }, () => {
	describe("isolation", () => {
		it("sends each concurrent request only its own key, 20 interleaved rounds", async () => {
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ upstream, callTool }) => {
					upstream.maxDelayMs = 25;
					for (let round = 0; round < 20; round++) {
						const keyA = randomKey(`caller-a-${round}`);
						const keyB = randomKey(`caller-b-${round}`);
						upstream.calls.length = 0;
						const starts = [
							randomInt(0, 15),
							randomInt(0, 15),
							randomInt(0, 15),
						];
						const run = async (
							delayMs: number,
							callerKey: string | undefined,
						) => {
							await sleep(delayMs);
							return callTool({ callerKey });
						};
						const [a, b, env] = await Promise.all([
							run(starts[0], keyA),
							run(starts[1], keyB),
							run(starts[2], undefined),
						]);
						assert.equal(a.status, 200, a.text);
						assert.equal(b.status, 200, b.text);
						assert.equal(env.status, 200, env.text);
						assert.match(resultText(a), new RegExp(`ws-${label(keyA)}`));
						assert.match(resultText(b), new RegExp(`ws-${label(keyB)}`));
						assert.match(resultText(env), new RegExp(`ws-${label(ENV_KEY)}`));
						assert.deepEqual(
							upstream.calls.map((call) => call.key).sort(),
							[ENV_KEY, keyA, keyB].sort(),
						);
						for (const [reply, own, others] of [
							[a, keyA, [keyB, ENV_KEY]],
							[b, keyB, [keyA, ENV_KEY]],
						] as const) {
							for (const other of others) {
								assert.ok(
									!reply.text.includes(label(other)),
									`reply for ${own} carried another key's label`,
								);
							}
						}
					}
				},
			);
		});

		it("falls back to the env key after a caller-key request, not the earlier key", async () => {
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ upstream, callTool }) => {
					const callerKey = "caller-key-first-request";
					const first = await callTool({ callerKey });
					assert.equal(first.status, 200, first.text);
					const second = await callTool();
					assert.equal(second.status, 200, second.text);
					assert.deepEqual(
						upstream.calls.map((call) => call.key),
						[callerKey, ENV_KEY],
					);
				},
			);
		});

		it("runs call_tool in discover mode with the caller's key, not the shared one", async () => {
			await withApp(
				{
					PORTKEY_CALLER_KEYS: "true",
					PORTKEY_API_KEY: ENV_KEY,
					PORTKEY_TOOL_MODE: "discover",
				},
				async ({ upstream, callTool }) => {
					upstream.maxDelayMs = 20;
					const keyA = randomKey("discover-a");
					const keyB = randomKey("discover-b");
					const viaCallTool = (callerKey: string | undefined) =>
						callTool({
							callerKey,
							tool: "call_tool",
							args: { name: "list_workspaces", arguments: {} },
						});
					const [a, b, env] = await Promise.all([
						viaCallTool(keyA),
						viaCallTool(keyB),
						viaCallTool(undefined),
					]);
					for (const reply of [a, b, env]) {
						assert.equal(reply.status, 200, reply.text);
						assert.notEqual(reply.body.result?.isError, true, reply.text);
					}
					assert.match(resultText(a), new RegExp(`ws-${label(keyA)}`));
					assert.match(resultText(b), new RegExp(`ws-${label(keyB)}`));
					assert.match(resultText(env), new RegExp(`ws-${label(ENV_KEY)}`));
					assert.deepEqual(
						upstream.calls.map((call) => call.key).sort(),
						[ENV_KEY, keyA, keyB].sort(),
					);
					// A caller's result never carries the shared key's label.
					assert.ok(!a.text.includes(label(ENV_KEY)));
					assert.ok(!b.text.includes(label(ENV_KEY)));
				},
			);
		});

		it("builds a separate, uncached service per caller-key server", () => {
			const restore = applyEnvironment({ PORTKEY_API_KEY: ENV_KEY });
			try {
				const shared = getSharedPortkeyService();
				const first = createMcpServer({ portkeyApiKey: "caller-one" });
				const second = createMcpServer({ portkeyApiKey: "caller-one" });
				const plain = createMcpServer();
				assert.notEqual(first.service, second.service);
				assert.notEqual(first.service, shared);
				assert.equal(plain.service, shared);
				assert.equal(getSharedPortkeyService(), shared);
				assert.notEqual(getSharedPortkeyService("caller-one"), first.service);
			} finally {
				restore();
			}
		});

		it("refuses the sentinel and an empty key at the server factory", () => {
			assert.throws(
				() => createMcpServer({ portkeyApiKey: MISSING_API_KEY_PLACEHOLDER }),
				/valid Portkey API key/,
			);
			assert.throws(
				() => createMcpServer({ portkeyApiKey: "" }),
				/valid Portkey API key/,
			);
		});
	});

	describe("header handling", () => {
		it("answers a key-required error with zero upstream calls when no key is available", async () => {
			await withApp({ PORTKEY_CALLER_KEYS: "true" }, async (context) => {
				const reply = await context.callTool();
				assert.equal(reply.status, 401);
				assert.equal(reply.body.error?.code, -32001);
				assert.match(reply.body.error?.message ?? "", /API key is required/);
				assert.equal(context.upstream.calls.length, 0);

				const withKey = await context.callTool({
					callerKey: "caller-only-key-0001",
				});
				assert.equal(withKey.status, 200, withKey.text);
				assert.deepEqual(
					context.upstream.calls.map((call) => call.key),
					["caller-only-key-0001"],
				);
			});
		});

		it("answers true with the operator key when the header is left out", async () => {
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ upstream, callTool }) => {
					const reply = await callTool();
					assert.equal(reply.status, 200, reply.text);
					assert.deepEqual(
						upstream.calls.map((call) => call.key),
						[ENV_KEY],
					);
				},
			);
		});

		it("sends and scrubs the trimmed operator key when PORTKEY_API_KEY carries padding", async () => {
			// fetch strips leading and trailing whitespace from a header value, so
			// upstream sees and echoes the bare key. The scrubbers must hold the
			// same bare key, not the padded env string.
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: `  ${ENV_KEY}\n` },
				async ({ upstream, callTool }) => {
					upstream.mode = "echo-200";
					const echoed = await callTool();
					assert.equal(echoed.status, 200, echoed.text);
					assert.deepEqual(
						upstream.calls.map((call) => call.key),
						[ENV_KEY],
					);
					assert.match(resultText(echoed), /ws-\[REDACTED\]/);
					assert.ok(
						!echoed.text.includes(ENV_KEY),
						"the result leaked the key",
					);

					upstream.mode = "echo-401";
					const rejected = await callTool();
					assert.equal(rejected.body.result?.isError, true, rejected.text);
					assert.match(resultText(rejected), /\[REDACTED\]/);
					assert.ok(
						!rejected.text.includes(ENV_KEY),
						"the error leaked the key",
					);
				},
			);
		});

		it("scrubs the operator key from results when true falls back to it", async () => {
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ upstream, callTool }) => {
					upstream.mode = "echo-200";
					const echoed = await callTool();
					assert.equal(echoed.status, 200, echoed.text);
					assert.match(resultText(echoed), /ws-\[REDACTED\]/);
					assert.ok(
						!echoed.text.includes(ENV_KEY),
						"the result leaked the key",
					);

					upstream.mode = "echo-401";
					const rejected = await callTool();
					assert.equal(rejected.body.result?.isError, true, rejected.text);
					assert.match(resultText(rejected), /\[REDACTED\]/);
					assert.ok(
						!rejected.text.includes(ENV_KEY),
						"the error leaked the key",
					);
				},
			);
		});

		it("scrubs the operator key from a caller-key result when an upstream record carries it", async () => {
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ upstream, callTool }) => {
					upstream.mode = "echo-operator";
					const reply = await callTool({ callerKey: "caller-only-key-0009" });
					assert.equal(reply.status, 200, reply.text);
					assert.deepEqual(
						upstream.calls.map((call) => call.key),
						["caller-only-key-0009"],
					);
					assert.match(resultText(reply), /ws-\[REDACTED\]/);
					assert.ok(
						!reply.text.includes(ENV_KEY),
						"the result leaked the operator key to a caller",
					);
				},
			);
		});

		it("masks the operator key in the log and error when a caller-key request fails", async () => {
			const callerKey = "caller-only-key-0010";
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ upstream, callTool }) => {
					upstream.mode = "echo-operator-401";
					const capture = captureStderr();
					try {
						const reply = await callTool({ callerKey });
						assert.equal(reply.status, 200, reply.text);
						assert.equal(reply.body.result?.isError, true, reply.text);
						assert.deepEqual(
							upstream.calls.map((call) => call.key),
							[callerKey],
						);
						const logs = capture.lines();
						const failed = logs
							.split("\n")
							.filter((line) => line.includes("HTTP request failed"));
						assert.equal(failed.length, 1, logs);
						assert.match(
							failed[0] ?? "",
							/Rejected \[REDACTED\], expected \[REDACTED\]/,
						);
						for (const secret of [ENV_KEY, callerKey]) {
							assert.ok(!logs.includes(secret), "a log line leaked a key");
							assert.ok(
								!reply.text.includes(secret),
								"the response leaked a key",
							);
						}
					} finally {
						capture.stop();
					}
				},
			);
		});

		it("takes a Clerk JWT and a caller key together when the flag is required", async () => {
			const issuer = "https://clerk.example.com";
			const jwksUrl = `${issuer}/.well-known/jwks.json`;
			const { publicKey, privateKey } = await generateKeyPair("RS256", {
				extractable: true,
			});
			const publicJwk = await exportJWK(publicKey);
			publicJwk.kid = "caller-key-clerk";
			publicJwk.alg = "RS256";
			publicJwk.use = "sig";
			const jwt = await new SignJWT({})
				.setProtectedHeader({ alg: "RS256", kid: publicJwk.kid })
				.setSubject("user_test")
				.setIssuer(issuer)
				.setAudience("test-audience")
				.setIssuedAt()
				.setExpirationTime("5m")
				.sign(privateKey);
			const callerKey = "caller-only-key-0011";
			await withStubbedJwksFetch(jwksUrl, { keys: [publicJwk] }, () =>
				withApp(
					{
						MCP_AUTH_MODE: "clerk",
						MCP_AUTH_TOKEN: undefined,
						CLERK_ISSUER: issuer,
						CLERK_AUDIENCE: "test-audience",
						CLERK_ALLOWED_SUBJECTS: "user_test",
						PORTKEY_CALLER_KEYS: "required",
						PORTKEY_API_KEY: ENV_KEY,
					},
					async ({ upstream, callTool }) => {
						const anonymous = await callTool({ callerKey, bearer: false });
						assert.equal(anonymous.status, 401, anonymous.text);
						assert.equal(upstream.calls.length, 0);

						const reply = await callTool({ callerKey, bearer: jwt });
						assert.equal(reply.status, 200, reply.text);
						assert.match(
							resultText(reply),
							new RegExp(`ws-${label(callerKey)}`),
						);
						assert.deepEqual(
							upstream.calls.map(({ key, authorization }) => ({
								key,
								authorization,
							})),
							[{ key: callerKey, authorization: undefined }],
						);
					},
				),
			);
		});

		for (const flag of ["required", "REQUIRED", " Required "]) {
			it(`refuses a request without the header when the flag is ${JSON.stringify(flag)}, even with PORTKEY_API_KEY set`, async () => {
				await withApp(
					{ PORTKEY_CALLER_KEYS: flag, PORTKEY_API_KEY: ENV_KEY },
					async ({ upstream, callTool }) => {
						const reply = await callTool();
						assert.equal(reply.status, 401, reply.text);
						assert.equal(reply.body.error?.code, -32001);
						assert.match(
							reply.body.error?.message ?? "",
							/API key is required/,
						);
						assert.ok(!reply.text.includes(ENV_KEY), "response echoed the key");
						assert.equal(upstream.calls.length, 0);

						// The refusal matches the one for having neither key.
						await withApp({ PORTKEY_CALLER_KEYS: "true" }, async (neither) => {
							const without = await neither.callTool();
							assert.equal(without.status, reply.status);
							assert.deepEqual(without.body, reply.body);
						});
					},
				);
			});
		}

		describe("when MCP_TRANSPORT is not set", () => {
			// start:http, the portkey-admin-mcp-http bin and the Vercel handler all
			// build the HTTP app without MCP_TRANSPORT. The flag must still apply,
			// or every request quietly runs on the operator key.
			const required = {
				MCP_TRANSPORT: undefined,
				PORTKEY_CALLER_KEYS: "required",
				PORTKEY_API_KEY: ENV_KEY,
			} as const;

			it("resolves the flag as HTTP in the server config", () => {
				const restore = applyEnvironment(required);
				try {
					assert.equal(process.env.MCP_TRANSPORT, undefined);
					assert.equal(getServerConfig().callerKeys, false);
					const config = getServerConfig("http");
					assert.equal(config.callerKeys, "required");
					assert.equal(config.transport, "http");
				} finally {
					restore();
				}
			});

			it("refuses a request with no header and never reaches upstream", async () => {
				await withApp(required, async ({ upstream, callTool }) => {
					const reply = await callTool();
					assert.equal(reply.status, 401, reply.text);
					assert.equal(reply.body.error?.code, -32001);
					assert.ok(!reply.text.includes(ENV_KEY), "response echoed the key");
					assert.equal(upstream.calls.length, 0);
				});
			});

			it("refuses a short header with 400 and never reaches upstream", async () => {
				await withApp(required, async ({ upstream, callTool }) => {
					const reply = await callTool({ callerKey: "short" });
					assert.equal(reply.status, 400, reply.text);
					assert.equal(upstream.calls.length, 0);
				});
			});

			it("sends a valid caller key upstream as that caller's key, not the operator's", async () => {
				await withApp(required, async ({ upstream, callTool }) => {
					const callerKey = "caller-only-key-0003";
					const reply = await callTool({ callerKey });
					assert.equal(reply.status, 200, reply.text);
					assert.notEqual(reply.body.result?.isError, true, reply.text);
					assert.deepEqual(
						upstream.calls.map((call) => call.key),
						[callerKey],
					);
					assert.match(resultText(reply), new RegExp(`ws-${label(callerKey)}`));
					assert.ok(!reply.text.includes(label(ENV_KEY)));
				});
			});
		});

		it("serves a request that sends its own key when the flag is required", async () => {
			await withApp(
				{ PORTKEY_CALLER_KEYS: "required", PORTKEY_API_KEY: ENV_KEY },
				async ({ upstream, callTool }) => {
					const reply = await callTool({ callerKey: "caller-only-key-0002" });
					assert.equal(reply.status, 200, reply.text);
					assert.deepEqual(
						upstream.calls.map((call) => call.key),
						["caller-only-key-0002"],
					);
					assert.notEqual(reply.body.result?.isError, true, reply.text);

					const missing = await callTool();
					assert.equal(missing.status, 401, missing.text);
					assert.equal(upstream.calls.length, 1);
				},
			);
		});

		it("still rejects a malformed key with 400 when the flag is required", async () => {
			await withApp(
				{ PORTKEY_CALLER_KEYS: "required", PORTKEY_API_KEY: ENV_KEY },
				async ({ upstream, callTool }) => {
					const reply = await callTool({ callerKey: "short" });
					assert.equal(reply.status, 400, reply.text);
					assert.equal(upstream.calls.length, 0);
				},
			);
		});

		const invalidValues: Array<[string, string]> = [
			["empty", ""],
			["too long", "k".repeat(513)],
			["a space", "SECRETPART with a space"],
			["non-ASCII", "SECRETPART-café"],
			["the sentinel", MISSING_API_KEY_PLACEHOLDER],
		];
		for (const [name, value] of invalidValues) {
			it(`rejects ${name} with 400, no echo and zero upstream calls`, async () => {
				await withApp(
					{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
					async ({ upstream, callTool }) => {
						const reply = await callTool({ callerKey: value });
						assert.equal(reply.status, 400, reply.text);
						assert.equal(reply.body.error?.code, -32602);
						assert.match(
							reply.body.error?.message ?? "",
							/Invalid x-portkey-api-key header/,
						);
						if (value.length > 0) {
							assert.ok(
								!reply.text.includes(value),
								"response echoed the value",
							);
							assert.ok(!reply.text.includes("SECRETPART"));
						}
						assert.equal(upstream.calls.length, 0);
					},
				);
			});
		}

		it("accepts a 512-character key", async () => {
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ upstream, callTool }) => {
					const callerKey = "k".repeat(512);
					const reply = await callTool({ callerKey });
					assert.equal(reply.status, 200, reply.text);
					assert.equal(upstream.calls[0]?.key, callerKey);
				},
			);
		});

		it("stops a control character at the HTTP parser, before any handler or upstream call", async () => {
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ baseUrl, upstream }) => {
					const { port } = new URL(baseUrl);
					const body = "{}";
					const raw = await new Promise<string>((resolve) => {
						const socket = net.connect(Number(port), "127.0.0.1");
						let received = "";
						socket.on("data", (chunk) => {
							received += chunk.toString("latin1");
						});
						socket.on("close", () => resolve(received));
						socket.on("error", () => resolve(received));
						socket.write(
							`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${AUTH_SECRET}\r\nContent-Type: application/json\r\n${CALLER_KEY_HEADER}: SECRETPART\u0001ctl\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
							"latin1",
						);
						setTimeout(() => socket.destroy(), 2_000).unref();
					});
					if (raw.length > 0) {
						assert.match(raw, /^HTTP\/1\.1 400/);
					}
					assert.ok(!raw.includes("SECRETPART"));
					assert.equal(upstream.calls.length, 0);
				},
			);
		});

		it("validates header values directly, including control characters", () => {
			assert.deepEqual(parseCallerKeyHeader(undefined), { status: "absent" });
			assert.deepEqual(parseCallerKeyHeader("k".repeat(16)), {
				status: "valid",
				key: "k".repeat(16),
			});
			assert.deepEqual(parseCallerKeyHeader("pk-AbC123_-.~!@#$%^&*()"), {
				status: "valid",
				key: "pk-AbC123_-.~!@#$%^&*()",
			});
			for (const value of [
				"",
				" ",
				"a b",
				"a\tb",
				"a\nb",
				"a\u0000b",
				"a\u001fb",
				"a\u007fb",
				"café",
				"中文",
				"x".repeat(513),
				MISSING_API_KEY_PLACEHOLDER,
				["a", "b"],
			]) {
				assert.deepEqual(
					parseCallerKeyHeader(value),
					{ status: "invalid" },
					JSON.stringify(value),
				);
			}
		});

		it("rejects a repeated header array even when its length and joined text would pass as a key", () => {
			// Without the typeof check an array of 16 or more short strings clears
			// the length bounds, and its comma-joined text clears the character
			// pattern, so it would come back as a valid key that is not a string.
			for (const count of [16, 20, 512]) {
				const value = Array.from({ length: count }, () => "k");
				assert.deepEqual(
					parseCallerKeyHeader(value),
					{ status: "invalid" },
					`${count} elements`,
				);
			}
		});

		for (const flag of [undefined, "false", "0"]) {
			it(`ignores the header while PORTKEY_CALLER_KEYS is ${flag ?? "unset"}`, async () => {
				await withApp(
					{ PORTKEY_CALLER_KEYS: flag, PORTKEY_API_KEY: ENV_KEY },
					async ({ upstream, callTool }) => {
						const valid = await callTool({ callerKey: "ignored-caller-key" });
						assert.equal(valid.status, 200, valid.text);
						// Even a value that would be invalid is ignored, not rejected.
						const invalid = await callTool({ callerKey: "has a space" });
						assert.equal(invalid.status, 200, invalid.text);
						assert.deepEqual(
							upstream.calls.map((call) => call.key),
							[ENV_KEY, ENV_KEY],
						);
					},
				);
			});
		}

		it("still requires the server's own MCP auth with a caller key", async () => {
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ upstream, callTool }) => {
					const reply = await callTool({
						callerKey: "caller-without-bearer",
						bearer: false,
					});
					assert.equal(reply.status, 401);
					assert.equal(upstream.calls.length, 0);
				},
			);
		});
	});

	describe("the key is never logged or returned", () => {
		it("keeps the key out of logs, responses and status pages", async () => {
			const successKey = randomKey("success-key");
			const echo401Key = randomKey("echo401-key");
			const echo200Key = randomKey("echo200-key");
			const invalidKey = "SECRETPART invalid value";
			const secrets = [successKey, echo401Key, echo200Key, "SECRETPART"];
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ baseUrl, upstream, callTool }) => {
					const capture = captureStderr();
					const replies: McpReply[] = [];
					try {
						upstream.mode = "ok";
						replies.push(await callTool({ callerKey: successKey }));

						upstream.mode = "echo-401";
						const rejected = await callTool({ callerKey: echo401Key });
						replies.push(rejected);
						assert.equal(rejected.body.result?.isError, true, rejected.text);
						assert.match(resultText(rejected), /\[REDACTED\]/);

						upstream.mode = "echo-200";
						const echoed = await callTool({ callerKey: echo200Key });
						replies.push(echoed);
						assert.equal(echoed.status, 200, echoed.text);
						assert.match(resultText(echoed), /ws-\[REDACTED\]/);

						replies.push(await callTool({ callerKey: invalidKey }));
						replies.push(
							await callTool({
								callerKey: successKey,
								args: { page_size: "not-a-number" },
							}),
						);

						const pages: string[] = [];
						for (const path of ["/health", "/ready", "/auth/info", "/"]) {
							const page = await fetch(`${baseUrl}${path}`);
							pages.push(await page.text());
						}
						await sleep(20);
						const logs = capture.lines();
						assert.match(logs, /HTTP request failed/, "the 401 was not logged");
						assert.match(logs, /\[REDACTED\]/);
						for (const secret of secrets) {
							assert.ok(!logs.includes(secret), `logs leaked ${secret}`);
							for (const reply of replies) {
								assert.ok(
									!reply.text.includes(secret),
									`a response leaked ${secret}`,
								);
							}
							for (const page of pages) {
								assert.ok(!page.includes(secret), `a page leaked ${secret}`);
							}
						}
					} finally {
						capture.stop();
					}
				},
			);
		});

		it("scrubs the key from the logged error when handling fails after the response", async () => {
			const key = randomKey("close-key");
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ callTool }) => {
					const closeFailure = mock.method(McpServer.prototype, "close", () =>
						Promise.reject(new Error(`close failed for ${key}`)),
					);
					const errors = mock.method(Logger, "error", () => {});
					try {
						await callTool({ callerKey: key });
						await sleep(20);
						const logged = errors.mock.calls.find(
							(call) =>
								call.arguments[0] === "MCP transport request handling failed",
						);
						assert.deepEqual(logged?.arguments[1], {
							metadata: {
								context: "POST /mcp",
								error: "close failed for [REDACTED]",
							},
						});
						assert.ok(
							!JSON.stringify(
								errors.mock.calls.map((call) => call.arguments),
							).includes(key),
							"an error log leaked the key",
						);
					} finally {
						errors.mock.restore();
						closeFailure.mock.restore();
					}
				},
			);
		});

		it("scrubs the key from the logged MCP adapter error", async () => {
			// The adapter can't build a URL from this Host, and its error quotes it.
			const key = "caller^host|0123456789abcdef";
			await withApp(
				{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY },
				async ({ baseUrl }) => {
					const errors = mock.method(Logger, "error", () => {});
					try {
						const status = await new Promise<number>((resolve, reject) => {
							const req = httpRequest(
								`${baseUrl}/mcp`,
								{
									method: "POST",
									headers: {
										accept: "application/json, text/event-stream",
										authorization: `Bearer ${AUTH_SECRET}`,
										"content-type": "application/json",
										host: key,
										[CALLER_KEY_HEADER]: key,
									},
								},
								(res) => {
									res.resume();
									res.on("end", () => resolve(res.statusCode ?? 0));
								},
							);
							req.once("error", reject);
							req.end("{}");
						});
						assert.equal(status, 500);
						const logged = errors.mock.calls.find(
							(call) => call.arguments[0] === "MCP HTTP adapter failed",
						);
						assert.ok(logged, "the adapter error should be logged");
						const message = (
							logged.arguments[1] as { metadata?: { error?: string } }
						).metadata?.error;
						assert.match(String(message), /failed to parse url/i);
						assert.match(String(message), /\[REDACTED\]/);
						assert.ok(
							!JSON.stringify(
								errors.mock.calls.map((call) => call.arguments),
							).includes(key),
							"an error log leaked the key",
						);
					} finally {
						errors.mock.restore();
					}
				},
			);
		});

		it("masks the header name in structured credential redaction", () => {
			for (const key of [
				"x-portkey-api-key",
				"X-Portkey-Api-Key",
				"x_portkey_api_key",
			]) {
				assert.deepEqual(redactCredentials({ [key]: "secret-value" }), {
					[key]: "[REDACTED]",
				});
				assert.deepEqual(
					redactCredentials({
						headers: { [key]: "secret-value", accept: "a" },
					}),
					// Every value under a `headers` map is masked, not only the
					// credential-named ones.
					{ headers: { [key]: "[REDACTED]", accept: "[REDACTED]" } },
				);
			}
		});
	});

	describe("configuration", () => {
		it("parses PORTKEY_CALLER_KEYS strictly", () => {
			for (const [raw, expected] of [
				[undefined, false],
				["", false],
				["  ", false],
				["true", true],
				["TRUE", true],
				["1", true],
				["false", false],
				["0", false],
				[" true ", true],
				["required", "required"],
				["REQUIRED", "required"],
				[" Required\n", "required"],
			] as const) {
				assert.equal(parseCallerKeysFlag(raw), expected, String(raw));
			}
			for (const raw of [
				"yes",
				"on",
				"2",
				"truee",
				"-1",
				"enabled",
				"require",
				"requires",
				"required!",
				"not required",
			]) {
				assert.throws(
					() => parseCallerKeysFlag(raw),
					/Invalid PORTKEY_CALLER_KEYS value: .*'required'/,
					raw,
				);
			}
		});

		it("throws at runtime creation for an invalid flag value", () => {
			for (const raw of ["yes", "2", "maybe", "requires"]) {
				const restore = applyEnvironment({ PORTKEY_CALLER_KEYS: raw });
				try {
					assert.throws(
						() => createHttpAppRuntime(),
						/Invalid PORTKEY_CALLER_KEYS value/,
						raw,
					);
				} finally {
					restore();
				}
			}
		});

		it("turns the flag on for HTTP and off by default", () => {
			let restore = applyEnvironment({ PORTKEY_CALLER_KEYS: "true" });
			try {
				assert.equal(getServerConfig().callerKeys, true);
			} finally {
				restore();
			}
			restore = applyEnvironment({});
			try {
				assert.equal(getServerConfig().callerKeys, false);
			} finally {
				restore();
			}
			restore = applyEnvironment({ PORTKEY_CALLER_KEYS: "Required" });
			try {
				assert.equal(getServerConfig().callerKeys, "required");
			} finally {
				restore();
			}
		});

		it("starts HTTP mode without PORTKEY_API_KEY when the flag is on", async () => {
			await withApp({ PORTKEY_CALLER_KEYS: "true" }, async ({ baseUrl }) => {
				const response = await fetch(`${baseUrl}/health`);
				assert.equal(response.status, 200);
			});
		});

		it("starts HTTP mode without PORTKEY_API_KEY when the flag is required", async () => {
			await withApp(
				{ PORTKEY_CALLER_KEYS: "required" },
				async ({ baseUrl }) => {
					const response = await fetch(`${baseUrl}/health`);
					assert.equal(response.status, 200);
				},
			);
		});

		it("warns at startup only when true can fall back to the operator key", async () => {
			for (const [env, expected] of [
				[{ PORTKEY_CALLER_KEYS: "true", PORTKEY_API_KEY: ENV_KEY }, 1],
				[{ PORTKEY_CALLER_KEYS: "true" }, 0],
				[{ PORTKEY_CALLER_KEYS: "required", PORTKEY_API_KEY: ENV_KEY }, 0],
				[{ PORTKEY_CALLER_KEYS: "false", PORTKEY_API_KEY: ENV_KEY }, 0],
				[{ PORTKEY_API_KEY: ENV_KEY }, 0],
			] as const) {
				const restore = applyEnvironment({ ...env });
				const warn = mock.method(Logger, "warn", () => {});
				const runtime = createHttpAppRuntime();
				try {
					const fallbackWarnings = warn.mock.calls.filter((call) =>
						String(call.arguments[0]).includes("PORTKEY_CALLER_KEYS=required"),
					);
					assert.equal(fallbackWarnings.length, expected, JSON.stringify(env));
					for (const call of warn.mock.calls) {
						assert.ok(!String(call.arguments[0]).includes(ENV_KEY));
					}
				} finally {
					warn.mock.restore();
					await runtime.closeHttpApp();
					restore();
				}
			}
		});

		it("warns once at HTTP startup when the selection leaves no tools", async () => {
			for (const [env, expected] of [
				[{ PORTKEY_TOOL_DOMAINS: "tracing", PORTKEY_READ_ONLY: "true" }, 1],
				[{ PORTKEY_TOOL_DOMAINS: "prompts", PORTKEY_READ_ONLY: "true" }, 0],
				[{ PORTKEY_TOOL_DOMAINS: "tracing" }, 0],
				[{}, 0],
			] as const) {
				const restore = applyEnvironment({ ...env });
				const warn = mock.method(Logger, "warn", () => {});
				const runtime = createHttpAppRuntime();
				try {
					const noTools = warn.mock.calls.filter((call) =>
						String(call.arguments[0]).includes("exposes no tools"),
					);
					assert.equal(noTools.length, expected, JSON.stringify(env));
				} finally {
					warn.mock.restore();
					await runtime.closeHttpApp();
					restore();
				}
			}
		});

		it("logs the mode at startup", async () => {
			for (const [flag, logged] of [
				["required", "required"],
				["true", true],
			] as const) {
				const probe = net.createServer();
				await new Promise<void>((resolve) =>
					probe.listen(0, "127.0.0.1", resolve),
				);
				const { port } = probe.address() as net.AddressInfo;
				await new Promise<void>((resolve) => probe.close(() => resolve()));
				const restore = applyEnvironment({
					PORTKEY_CALLER_KEYS: flag,
					PORT: String(port),
				});
				const info = mock.method(Logger, "info", () => {});
				const log = mock.method(console, "log", () => {});
				const runtime = createHttpAppRuntime();
				try {
					const server = runtime.startHttpServer();
					await new Promise<void>((resolve, reject) => {
						server.once("error", reject);
						server.once("listening", resolve);
					});
					const configured = info.mock.calls.find(
						(call) => call.arguments[0] === "HTTP(S) server configuration",
					);
					assert.ok(configured, "no startup configuration log");
					const { metadata } = configured.arguments[1] as {
						metadata: Record<string, unknown>;
					};
					assert.equal(metadata.callerKeys, logged, flag);
				} finally {
					info.mock.restore();
					log.mock.restore();
					await runtime.closeHttpApp();
					restore();
				}
			}
		});
	});

	describe("stdio", () => {
		it("ignores the flag with a warning and still requires PORTKEY_API_KEY", async () => {
			const upstream = await startUpstream();
			const restore = applyEnvironment({
				MCP_TRANSPORT: "stdio",
				PORTKEY_CALLER_KEYS: "true",
				PORTKEY_BASE_URL: upstream.baseUrl,
			});
			try {
				const warn = mock.method(Logger, "warn", () => {});
				assert.equal(resolveCallerKeys("stdio"), false);
				assert.equal(getServerConfig().callerKeys, false);
				assert.ok(
					warn.mock.calls.some((call) =>
						/PORTKEY_CALLER_KEYS only applies to the HTTP server/.test(
							String(call.arguments[0]),
						),
					),
				);

				const { server } = createMcpServer();
				const client = new Client({
					name: "stdio-caller-key",
					version: "1.0.0",
				});
				const [clientTransport, serverTransport] =
					InMemoryTransport.createLinkedPair();
				try {
					await server.connect(serverTransport);
					await client.connect(clientTransport);
					const result = await client.callTool({
						name: "list_workspaces",
						arguments: {},
					});
					assert.equal(result.isError, true);
					assert.match(
						JSON.stringify(result.content),
						/PORTKEY_API_KEY is not configured/,
					);
					assert.equal(upstream.calls.length, 0);
				} finally {
					await Promise.allSettled([client.close(), server.close()]);
				}
			} finally {
				restore();
				await upstream.close();
			}
		});

		it("scrubs the operator key from results when the server runs on PORTKEY_API_KEY", async () => {
			const upstream = await startUpstream();
			const restore = applyEnvironment({
				MCP_TRANSPORT: "stdio",
				PORTKEY_API_KEY: ENV_KEY,
				PORTKEY_BASE_URL: upstream.baseUrl,
			});
			try {
				const { server } = createMcpServer();
				const client = new Client({
					name: "stdio-operator-key",
					version: "1.0.0",
				});
				const [clientTransport, serverTransport] =
					InMemoryTransport.createLinkedPair();
				try {
					await server.connect(serverTransport);
					await client.connect(clientTransport);
					for (const mode of ["echo-200", "echo-401"] as const) {
						upstream.mode = mode;
						const result = await client.callTool({
							name: "list_workspaces",
							arguments: {},
						});
						const text = JSON.stringify(result);
						assert.equal(result.isError === true, mode === "echo-401", text);
						assert.match(text, /\[REDACTED\]/, mode);
						assert.ok(!text.includes(ENV_KEY), `${mode} leaked the key`);
					}
					assert.equal(upstream.calls.length, 2);
				} finally {
					await Promise.allSettled([client.close(), server.close()]);
				}
			} finally {
				restore();
				await upstream.close();
			}
		});

		it("warns, not debug-logs, when the flag is on under stdio and stays quiet when it is off", () => {
			for (const [flag, expected] of [
				["true", 1],
				["1", 1],
				["required", 1],
				["false", 0],
				["0", 0],
				[undefined, 0],
			] as const) {
				const restore = applyEnvironment({
					MCP_TRANSPORT: "stdio",
					PORTKEY_CALLER_KEYS: flag,
				});
				try {
					const warn = mock.method(Logger, "warn", () => {});
					const debug = mock.method(Logger, "debug", () => {});
					assert.equal(resolveCallerKeys("stdio"), false, String(flag));
					const warnings = warn.mock.calls.filter((call) =>
						/only applies to the HTTP server/.test(String(call.arguments[0])),
					);
					assert.equal(warnings.length, expected, String(flag));
					assert.equal(
						debug.mock.calls.filter((call) =>
							String(call.arguments[0]).includes("PORTKEY_CALLER_KEYS"),
						).length,
						0,
						String(flag),
					);
				} finally {
					mock.restoreAll();
					restore();
				}
			}
		});

		it("rejects an invalid flag value for stdio too", () => {
			const restore = applyEnvironment({
				MCP_TRANSPORT: "stdio",
				PORTKEY_CALLER_KEYS: "sometimes",
			});
			try {
				assert.throws(
					() => resolveCallerKeys("stdio"),
					/Invalid PORTKEY_CALLER_KEYS value/,
				);
			} finally {
				restore();
			}
		});
	});
});

type ToolHandler = (args: unknown, extra: unknown) => Promise<CallToolResult>;

const RESULT_LIMIT_ENV = "PORTKEY_MAX_TOOL_RESULT_BYTES";
const INHERITED_RESULT_LIMIT = process.env[RESULT_LIMIT_ENV];

/**
 * Register the real tool wrappers against a recording server, with the given
 * values scrubbed from results, and return the egress-entry handler. The
 * service stub hands back `payload`, or throws `failure` when one is given.
 */
function redactingTool(
	redactValues: readonly string[],
	payload: unknown,
	failure?: Error,
): ToolHandler {
	let handler: ToolHandler | undefined;
	const server = {
		registerTool(name: string, _config: unknown, callback: ToolHandler) {
			if (name === "get_egress_allowlist_entry") {
				handler = callback;
			}
			return {};
		},
	} as unknown as McpServer;
	const service = {
		egressAllowlist: {
			getEgressAllowlistEntry: async () => {
				if (failure) {
					throw failure;
				}
				return payload;
			},
		},
	};
	registerAllTools(server, service as never, { redactValues });
	assert.ok(handler, "get_egress_allowlist_entry was not registered");
	return handler;
}

/** Bytes the response cap counts for a result, the way it counts them. */
function capBytes(result: CallToolResult): number {
	const first = result.content[0];
	const text = first?.type === "text" ? first.text : "";
	return Buffer.byteLength(JSON.stringify(text)) + Buffer.byteLength(text);
}

describe("redaction of tool results", { concurrency: false }, () => {
	afterEach(() => {
		if (INHERITED_RESULT_LIMIT === undefined) {
			delete process.env[RESULT_LIMIT_ENV];
		} else {
			process.env[RESULT_LIMIT_ENV] = INHERITED_RESULT_LIMIT;
		}
	});

	it("enforces the response cap on the redacted result, not the original", async () => {
		// "[REDACTED]" is longer than a one-character value, so scrubbing can grow
		// a result that sat exactly at the cap.
		delete process.env[RESULT_LIMIT_ENV];
		const payload = { id: "kkkkkkkkkk" };
		const original = await redactingTool([], payload)({ id: "e" }, {});
		const limit = capBytes(original);

		process.env[RESULT_LIMIT_ENV] = String(limit);
		const redacted = await redactingTool(["k"], payload)({ id: "e" }, {});
		if (redacted.isError !== true) {
			assert.ok(
				capBytes(redacted) <= limit,
				`returned ${capBytes(redacted)} bytes against a ${limit}-byte cap`,
			);
		} else {
			assert.match(
				(redacted.content[0] as { text: string }).text,
				/over the \d+-byte limit/,
			);
		}
	});

	it("leaves the MCP envelope fields alone when the value matches one", async () => {
		for (const value of ["text", "type", "ok", "data", "error", "message"]) {
			const result = await redactingTool([value], {
				note: `a ${value} here`,
				other: 1,
			})({ id: "e" }, {});
			assert.equal(result.isError, undefined, value);
			assert.deepEqual(
				result.content.map((item) => item.type),
				["text"],
				value,
			);
			const structured = result.structuredContent as {
				ok: boolean;
				data: { note: string; other: number };
			};
			assert.equal(structured.ok, true, value);
			assert.equal(structured.data.note, "a [REDACTED] here", value);
			assert.equal(structured.data.other, 1, value);
			const text = (result.content[0] as { text: string }).text;
			assert.deepEqual(JSON.parse(text), structured, value);
		}
	});

	it("keeps an error result's shape when the message holds the value", async () => {
		const result = await redactingTool(
			["text"],
			undefined,
			new Error("upstream said text is wrong"),
		)({ id: "e" }, {});
		assert.equal(result.isError, true);
		assert.deepEqual(
			result.content.map((item) => item.type),
			["text"],
		);
		const structured = result.structuredContent as {
			ok: boolean;
			error: { message: string };
		};
		assert.equal(structured.ok, false);
		assert.match(
			structured.error.message,
			/upstream said \[REDACTED\] is wrong/,
		);
	});

	it("scrubs the value from property names beside ok and data in an envelope-shaped payload", async () => {
		const secret = "secret-key-0123456789";
		const result = await redactingTool([secret], {
			ok: true,
			data: [],
			[secret]: "x",
			[`prefix-${secret}`]: "y",
			"[REDACTED]": "z",
		})({ id: "e" }, {});
		const text = (result.content[0] as { text: string }).text;
		assert.ok(!text.includes(secret), text);
		assert.ok(!JSON.stringify(result.structuredContent).includes(secret));
		// Names that scrub to the same text stay apart, and the literal envelope
		// names stay where they are.
		assert.deepEqual(result.structuredContent, {
			ok: true,
			data: [],
			"[REDACTED]#2": "x",
			"prefix-[REDACTED]": "y",
			"[REDACTED]": "z",
		});
		assert.deepEqual(JSON.parse(text), result.structuredContent);
	});

	it("scrubs the value from extra names in an error envelope but keeps message and details", async () => {
		const secret = "secret-key-0123456789";
		const result = await redactingTool([secret], {
			ok: false,
			error: {
				message: `bad ${secret}`,
				details: { [secret]: 1 },
				[secret]: "extra",
			},
		})({ id: "e" }, {});
		const text = (result.content[0] as { text: string }).text;
		assert.ok(!text.includes(secret), text);
		assert.deepEqual(result.structuredContent, {
			ok: false,
			error: {
				message: "bad [REDACTED]",
				details: { "[REDACTED]": 1 },
				"[REDACTED]": "extra",
			},
		});
	});

	it("scrubs the value from object keys at any depth", async () => {
		const secret = "secret-key-0123456789";
		const result = await redactingTool([secret], {
			[secret]: 1,
			nested: { [`prefix-${secret}-suffix`]: [{ [secret]: secret }] },
		})({ id: "e" }, {});
		const text = (result.content[0] as { text: string }).text;
		assert.ok(!text.includes(secret), text);
		assert.ok(!JSON.stringify(result).includes(secret));
		assert.deepEqual((result.structuredContent as { data: unknown }).data, {
			"[REDACTED]": 1,
			nested: { "prefix-[REDACTED]-suffix": [{ "[REDACTED]": "[REDACTED]" }] },
		});
		assert.deepEqual(JSON.parse(text), result.structuredContent);
	});

	it("scrubs the percent-encoded key from text and from error text", async () => {
		// Characters that encodeURIComponent rewrites, so the encoded spelling
		// differs from the raw key.
		const secret = "pk/live+key=0123:abcd";
		const encoded = encodeURIComponent(secret);
		assert.notEqual(encoded, secret);

		const ok = await redactingTool([secret], {
			echoed: `https://api.example.com/v1/x?api_key=${encoded}&page=1`,
			raw: `raw ${secret}`,
		})({ id: "e" }, {});
		const okText = (ok.content[0] as { text: string }).text;
		assert.ok(!okText.includes(encoded), okText);
		assert.ok(!okText.includes(secret), okText);
		assert.ok(!JSON.stringify(ok).includes(encoded));
		assert.deepEqual((ok.structuredContent as { data: unknown }).data, {
			echoed: "https://api.example.com/v1/x?api_key=[REDACTED]&page=1",
			raw: "raw [REDACTED]",
		});

		const failed = await redactingTool(
			[secret],
			undefined,
			new Error(`upstream rejected /v1/x?api_key=${encoded}`),
		)({ id: "e" }, {});
		assert.equal(failed.isError, true);
		const failedText = (failed.content[0] as { text: string }).text;
		assert.ok(!failedText.includes(encoded), failedText);
		assert.match(failedText, /api_key=\[REDACTED\]/);
		assert.ok(!JSON.stringify(failed).includes(encoded));
	});

	it("scrubs the lowercase-hex percent-encoded key from text, names and error text", async () => {
		const secret = "caller+key/ABCD=EFGH~1234";
		const encoded = encodeURIComponent(secret);
		const lowerHex = encoded.replace(/%[0-9A-F]{2}/g, (hex) =>
			hex.toLowerCase(),
		);
		assert.equal(lowerHex, "caller%2bkey%2fABCD%3dEFGH~1234");

		const ok = await redactingTool([secret], {
			echoed: `https://api.example.com/v1/x?api_key=${lowerHex}&page=1`,
			upper: `?k=${encoded}`,
			[lowerHex]: "named",
		})({ id: "e" }, {});
		const okText = JSON.stringify(ok);
		assert.ok(!okText.includes(lowerHex), okText);
		assert.ok(!okText.includes(encoded), okText);
		assert.deepEqual((ok.structuredContent as { data: unknown }).data, {
			echoed: "https://api.example.com/v1/x?api_key=[REDACTED]&page=1",
			upper: "?k=[REDACTED]",
			"[REDACTED]": "named",
		});

		const failed = await redactingTool(
			[secret],
			undefined,
			new Error(`upstream rejected /v1/x?api_key=${lowerHex}`),
		)({ id: "e" }, {});
		assert.equal(failed.isError, true);
		assert.ok(!JSON.stringify(failed).includes(lowerHex));
		assert.match(JSON.stringify(failed), /api_key=\[REDACTED\]/);
	});

	it("scrubs a key echoed with mixed-case percent escapes in one string", async () => {
		const secret = "caller+key/ABCD=EFGH~1234";
		// %2B stays uppercase while %2f and %3d go lowercase: neither the
		// all-uppercase nor the all-lowercase spelling matches this echo.
		const mixed = "caller%2Bkey%2fABCD%3dEFGH~1234";
		assert.notEqual(mixed, encodeURIComponent(secret));

		const ok = await redactingTool([secret], {
			echoed: `https://api.example.com/v1/x?api_key=${mixed}&page=1`,
			twice: `${mixed} and ${mixed}`,
			[mixed]: "named",
		})({ id: "e" }, {});
		const okText = JSON.stringify(ok);
		assert.ok(!okText.includes(mixed), okText);
		assert.deepEqual((ok.structuredContent as { data: unknown }).data, {
			echoed: "https://api.example.com/v1/x?api_key=[REDACTED]&page=1",
			twice: "[REDACTED] and [REDACTED]",
			"[REDACTED]": "named",
		});

		// Text that only looks like an escape, and other hex, is left alone.
		assert.equal(
			redactStringValues("%zz %2 100%25 %2b", [secret]),
			"%zz %2 100%25 %2b",
		);
	});

	it("leaves a key alone that has no percent-encoded spelling of its own", () => {
		const plain = "plain-key-0123456789";
		assert.equal(encodeURIComponent(plain), plain);
		const result = redactResultValues(
			{ content: [{ type: "text", text: `a ${plain} b` }] },
			[plain],
		);
		assert.deepEqual(result.content, [
			{ type: "text", text: "a [REDACTED] b" },
		]);
	});

	it("scrubs the key from _meta and from non-text content blocks", () => {
		const secret = "meta-key/0123+456789";
		const encoded = encodeURIComponent(secret);
		const base64 = `AAAA${secret}AAAA`;
		const result = redactResultValues(
			{
				content: [
					{ type: "text", text: "ok", _meta: { note: `n ${secret}` } },
					{
						type: "resource",
						resource: {
							uri: `file:///a?k=${encoded}`,
							mimeType: "text/plain",
							text: `body with ${secret}`,
							_meta: { origin: secret },
						},
					},
					{
						type: "resource",
						resource: { uri: "file:///b", blob: base64 },
					},
					{
						type: "resource_link",
						uri: `https://x.example/?k=${encoded}`,
						name: secret,
						description: `link ${secret}`,
					},
					{ type: "image", data: base64, mimeType: "image/png" },
				],
				_meta: {
					top: `t ${secret}`,
					nested: { list: [secret, { deeper: `d ${encoded}` }], count: 3 },
				},
			} as CallToolResult,
			[secret],
		);

		assert.deepEqual(result._meta, {
			top: "t [REDACTED]",
			nested: { list: ["[REDACTED]", { deeper: "d [REDACTED]" }], count: 3 },
		});
		assert.deepEqual(result.content, [
			{ type: "text", text: "ok", _meta: { note: "n [REDACTED]" } },
			{
				type: "resource",
				resource: {
					uri: "file:///a?k=[REDACTED]",
					mimeType: "text/plain",
					text: "body with [REDACTED]",
					_meta: { origin: "[REDACTED]" },
				},
			},
			// Binary fields are left exactly as they came.
			{ type: "resource", resource: { uri: "file:///b", blob: base64 } },
			{
				type: "resource_link",
				uri: "https://x.example/?k=[REDACTED]",
				name: "[REDACTED]",
				description: "link [REDACTED]",
			},
			{ type: "image", data: base64, mimeType: "image/png" },
		]);
	});

	it("scrubs a `data` string inside _meta, which isn't a binary field there", () => {
		const secret = "meta-key-0123456789";
		const result = redactResultValues(
			{
				content: [{ type: "text", text: "ok" }],
				_meta: { data: secret },
			},
			[secret],
		);
		assert.deepEqual(result._meta, { data: "[REDACTED]" });
	});

	it("drops a block or _meta subtree nested past the depth cap instead of leaking it", () => {
		const secret = "deep-key-0123456789";
		let deep: unknown = { leaf: secret };
		for (let level = 0; level < 100; level += 1) {
			deep = { next: deep };
		}
		const result = redactResultValues(
			{
				content: [
					{ type: "text", text: "ok" },
					{ type: "resource", resource: { uri: "file:///c", deep } },
				],
				_meta: { deep },
			} as CallToolResult,
			[secret],
		);
		assert.ok(!JSON.stringify(result).includes(secret));
		assert.ok(JSON.stringify(result).includes("[REDACTED]"));
		assert.ok(JSON.stringify(result).length < 2_000);
	});

	it("scrubs a structuredContent nested 20,000 deep instead of overflowing the stack", () => {
		const secret = "deep-structured-key-0123";
		let deep: unknown = { leaf: secret };
		for (let level = 0; level < 20_000; level += 1) {
			deep = { next: deep };
		}
		const result = redactResultValues(
			{
				content: [{ type: "text", text: "placeholder" }],
				structuredContent: {
					ok: true,
					data: { note: `shallow ${secret}`, [secret]: 1, deep },
				},
			} as CallToolResult,
			[secret],
		);
		const structured = result.structuredContent as {
			data: { note: string; deep: unknown } & Record<string, unknown>;
		};
		assert.equal(structured.data.note, "shallow [REDACTED]");
		assert.equal(structured.data["[REDACTED]"], 1);
		// The text block is rebuilt from the scrubbed envelope, so it can't carry
		// the key either, and the whole result serializes.
		const text = (result.content[0] as { text: string }).text;
		assert.ok(!text.includes(secret));
		assert.ok(!JSON.stringify(result).includes(secret));
		let node = structured.data.deep as Record<string, unknown> | string;
		let levels = 0;
		while (typeof node === "object") {
			node = node.next as Record<string, unknown> | string;
			levels += 1;
		}
		assert.equal(node, "[REDACTED]");
		assert.ok(levels < 100, `${levels} levels survived`);
	});

	it("leaves a 30-level structuredContent unchanged and still scrubs its leaf", () => {
		const secret = "thirty-deep-key-01234";
		const build = (leaf: string): Record<string, unknown> => {
			let deep: unknown = { leaf };
			for (let level = 0; level < 30; level += 1) {
				deep = { next: deep };
			}
			return { ok: true, data: { deep } };
		};
		const clean = build("nothing to scrub");
		const unchanged = redactResultValues(
			{
				content: [{ type: "text", text: JSON.stringify(clean) }],
				structuredContent: clean,
			} as CallToolResult,
			[secret],
		);
		assert.deepEqual(unchanged.structuredContent, clean);

		const scrubbed = redactResultValues(
			{
				content: [{ type: "text", text: "placeholder" }],
				structuredContent: build(`has ${secret}`),
			} as CallToolResult,
			[secret],
		);
		assert.deepEqual(scrubbed.structuredContent, build("has [REDACTED]"));
	});

	it("scrubs structuredContent that isn't a record envelope, and rebuilds the text from it", () => {
		const secret = "shape-key-0123456789";
		const arrayResult = redactResultValues(
			{
				content: [{ type: "text", text: "unused" }],
				structuredContent: [secret, { error: secret }] as never,
			},
			[secret],
		);
		assert.deepEqual(arrayResult.structuredContent, [
			"[REDACTED]",
			{ error: "[REDACTED]" },
		]);
		assert.equal(
			(arrayResult.content[0] as { text: string }).text,
			JSON.stringify(["[REDACTED]", { error: "[REDACTED]" }]),
		);

		const stringResult = redactResultValues(
			{
				content: [{ type: "text", text: "unused" }],
				structuredContent: `raw ${secret}` as never,
			},
			[secret],
		);
		assert.equal(stringResult.structuredContent as unknown, "raw [REDACTED]");
		assert.equal(
			(stringResult.content[0] as { text: string }).text,
			JSON.stringify("raw [REDACTED]"),
		);
	});

	it("keeps colliding scrubbed keys apart with a numbered suffix", async () => {
		const first = "first-secret-key-0001";
		const second = "second-secret-key-02";
		const result = await redactingTool([first, second], {
			[first]: "a",
			[second]: "b",
			"[REDACTED]": "c",
			[`${first}${second}`]: "d",
		})({ id: "e" }, {});
		const data = (result.structuredContent as { data: Record<string, string> })
			.data;
		// The key that already reads "[REDACTED]" keeps its name; the scrubbed
		// ones take #2, #3 and so on in their original order. Nothing is dropped.
		assert.deepEqual(data, {
			"[REDACTED]#2": "a",
			"[REDACTED]#3": "b",
			"[REDACTED]": "c",
			"[REDACTED][REDACTED]": "d",
		});
		assert.deepEqual(
			JSON.parse((result.content[0] as { text: string }).text),
			result.structuredContent,
		);
	});

	it("rejects a caller key shorter than the minimum", () => {
		for (const value of ["k", "text", "caller-only", "k".repeat(15)]) {
			assert.deepEqual(
				parseCallerKeyHeader(value),
				{ status: "invalid" },
				value,
			);
		}
		assert.deepEqual(parseCallerKeyHeader("k".repeat(16)), {
			status: "valid",
			key: "k".repeat(16),
		});
	});
});
