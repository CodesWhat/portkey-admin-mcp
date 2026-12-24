import assert from "node:assert/strict";
import { once } from "node:events";
import {
	createServer as createHttpServer,
	type Server as HttpServer,
	request as httpRequest,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import net from "node:net";
import { describe, it, mock } from "node:test";
import { McpServer } from "@modelcontextprotocol/server";
import { Logger } from "../src/lib/logger.js";
import { parseConfiguredToolDomains } from "../src/lib/mcp-server.js";
import { getSharedPortkeyService } from "../src/services/index.js";
import { TOOL_DOMAIN_NAMES } from "../src/tools/index.js";
import {
	OPENSSL_AVAILABLE,
	writeSelfSignedCertFiles,
} from "./helpers/tls-cert.js";

const AUTH_TOKEN = "http-app-guards-secret";
const CALLER_KEY_HEADER = "x-portkey-api-key";

const MANAGED_ENV_KEYS = [
	"ALLOWED_ORIGINS",
	"CLERK_ALLOWED_SUBJECTS",
	"CLERK_AUDIENCE",
	"CLERK_ISSUER",
	"CLERK_JWKS_URL",
	"MCP_ALLOW_UNAUTHENTICATED_HTTP",
	"MCP_AUTH_MODE",
	"MCP_AUTH_TOKEN",
	"MCP_HOST",
	"MCP_MAX_REQUEST_SIZE",
	"MCP_MAX_SESSIONS",
	"MCP_PUBLIC_BASE_URL",
	"MCP_READY_CHECK_MODE",
	"MCP_SHUTDOWN_TIMEOUT_MS",
	"MCP_TLS_CA_PATH",
	"MCP_TLS_CERT_PATH",
	"MCP_TLS_KEY_PATH",
	"MCP_TRANSPORT",
	"MCP_TRUST_PROXY",
	"PORT",
	"PORTKEY_API_KEY",
	"PORTKEY_CALLER_KEYS",
	"PORTKEY_MAX_TOOL_RESULT_BYTES",
	"PORTKEY_MAX_UPSTREAM_BODY_BYTES",
	"PORTKEY_READ_ONLY",
	"PORTKEY_TOOL_DOMAINS",
	"PORTKEY_TOOLS",
	"PORTKEY_TOOLS_EXCLUDE",
	"RATE_LIMIT_ENABLED",
	"RATE_LIMIT_MAX",
	"RATE_LIMIT_REFILL",
	"RATE_LIMIT_WINDOW_MS",
] as const;

const moduleLoadEnvironment = new Map(
	MANAGED_ENV_KEYS.map((key) => [key, process.env[key]]),
);
process.env.MCP_AUTH_MODE = "bearer";
process.env.MCP_AUTH_TOKEN = AUTH_TOKEN;
const { createHttpAppRuntime } = await import("../src/lib/http-app.js");
const { resetHttpAuthStateForTest } = await import("../src/lib/auth.js");
const { resetSecurityStateForTest } = await import("../src/lib/security.js");
for (const [key, value] of moduleLoadEnvironment) {
	if (value === undefined) {
		delete process.env[key];
	} else {
		process.env[key] = value;
	}
}

type Runtime = ReturnType<typeof createHttpAppRuntime>;

const INITIALIZE_BODY = JSON.stringify({
	jsonrpc: "2.0",
	id: 1,
	method: "initialize",
	params: {
		protocolVersion: "2025-11-25",
		capabilities: {},
		clientInfo: { name: "http-app-guards-test", version: "1.0.0" },
	},
});

function setEnvironment(overrides: Record<string, string> = {}): () => void {
	const previous = new Map(
		MANAGED_ENV_KEYS.map((key) => [key, process.env[key]]),
	);
	for (const key of MANAGED_ENV_KEYS) {
		delete process.env[key];
	}
	Object.assign(process.env, {
		ALLOWED_ORIGINS: "http://127.0.0.1",
		MCP_AUTH_MODE: "bearer",
		MCP_AUTH_TOKEN: AUTH_TOKEN,
		MCP_HOST: "127.0.0.1",
		MCP_TRANSPORT: "http",
		PORT: "32125",
		RATE_LIMIT_ENABLED: "false",
		...overrides,
	});

	return () => {
		for (const key of MANAGED_ENV_KEYS) {
			const value = previous.get(key);
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
	};
}

const NO_AUTH_ENV = {
	MCP_ALLOW_UNAUTHENTICATED_HTTP: "true",
	MCP_AUTH_MODE: "none",
};

async function withEnvironment<T>(
	overrides: Record<string, string>,
	run: () => Promise<T> | T,
): Promise<T> {
	const restore = setEnvironment(overrides);
	try {
		resetHttpAuthStateForTest();
		await resetSecurityStateForTest();
		return await run();
	} finally {
		restore();
		resetHttpAuthStateForTest();
		await resetSecurityStateForTest();
	}
}

async function closeServer(server: HttpServer): Promise<void> {
	if (!server.listening) {
		return;
	}
	await new Promise<void>((resolveClose, reject) => {
		server.close((error) => (error ? reject(error) : resolveClose()));
	});
}

async function withListeningApp(
	overrides: Record<string, string>,
	run: (context: { baseUrl: string; runtime: Runtime }) => Promise<void>,
): Promise<void> {
	await withEnvironment(overrides, async () => {
		const runtime = createHttpAppRuntime();
		const server = createHttpServer(runtime.app);
		await new Promise<void>((resolveListen, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", resolveListen);
		});
		const address = server.address();
		assert.ok(address && typeof address !== "string");

		try {
			await run({ baseUrl: `http://127.0.0.1:${address.port}`, runtime });
		} finally {
			await runtime.closeHttpApp().catch(() => {});
			await closeServer(server);
		}
	});
}

async function probeFreePort(): Promise<number> {
	const server = net.createServer();
	await new Promise<void>((resolveListen, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolveListen);
	});
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const { port } = address;
	await new Promise<void>((resolveClose, reject) => {
		server.close((error) => (error ? reject(error) : resolveClose()));
	});
	return port;
}

/**
 * The runtime reads PORT before it listens and config rejects PORT=0, so these
 * tests cannot bind port 0 and read the port back. Instead the candidate is
 * bound a second time right before it is handed out, and a port that was
 * taken in between (EADDRINUSE) is replaced by a fresh one.
 */
async function getFreePort(): Promise<number> {
	for (let attempt = 0; attempt < 10; attempt++) {
		const port = await probeFreePort();
		const confirm = net.createServer();
		try {
			await new Promise<void>((resolveListen, reject) => {
				confirm.once("error", reject);
				confirm.listen(port, "127.0.0.1", resolveListen);
			});
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
				continue;
			}
			throw error;
		}
		await new Promise<void>((resolveClose, reject) => {
			confirm.close((error) => (error ? reject(error) : resolveClose()));
		});
		return port;
	}
	assert.fail("no free port found after 10 attempts");
}

async function waitUntilListening(server: HttpServer): Promise<void> {
	if (!server.listening) {
		await once(server, "listening");
	}
}

function replaceProcessExit(
	onExit: (code: string | number | null | undefined) => never,
): () => void {
	const originalExit = process.exit;
	process.exit = ((code) => onExit(code)) as typeof process.exit;
	return () => {
		process.exit = originalExit;
	};
}

function mcpHeaders(
	extra: Record<string, string> = {},
): Record<string, string> {
	return {
		authorization: `Bearer ${AUTH_TOKEN}`,
		accept: "application/json, text/event-stream",
		"content-type": "application/json",
		...extra,
	};
}

async function waitFor(
	condition: () => boolean,
	description: string,
	signal?: AbortSignal,
): Promise<void> {
	const deadline = Date.now() + 3_000;
	while (!condition()) {
		// An aborted wait stops polling so no timer outlives its test.
		if (signal?.aborted) {
			return;
		}
		if (Date.now() > deadline) {
			assert.fail(`timed out waiting for ${description}`);
		}
		await new Promise((resolveWait) => setTimeout(resolveWait, 10));
	}
}

type AppInterceptor = (
	req: IncomingMessage,
	res: ServerResponse,
	app: (req: IncomingMessage, res: ServerResponse) => void,
) => void;

/** Serves the app behind a hook that can tamper with the raw response. */
async function withInterceptedApp(
	intercept: AppInterceptor,
	run: (baseUrl: string) => Promise<void>,
	env: Record<string, string> = {},
): Promise<void> {
	await withEnvironment(env, async () => {
		const runtime = createHttpAppRuntime();
		const server = createHttpServer((req, res) =>
			intercept(req, res, runtime.app as never),
		);
		await new Promise<void>((resolveListen, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", resolveListen);
		});
		const address = server.address();
		assert.ok(address && typeof address !== "string");
		try {
			await run(`http://127.0.0.1:${address.port}`);
		} finally {
			await runtime.closeHttpApp().catch(() => {});
			await closeServer(server);
		}
	});
}

/** POST with a Host header that fetch() would refuse to send. */
function postWithHost(
	baseUrl: string,
	host: string,
	body: string,
): Promise<{ status: number; body: string }> {
	return new Promise((resolveRequest, reject) => {
		const req = httpRequest(
			`${baseUrl}/mcp`,
			{ method: "POST", headers: mcpHeaders({ host }) },
			(res) => {
				let received = "";
				res.setEncoding("utf8");
				res.on("data", (chunk: string) => {
					received += chunk;
				});
				res.on("end", () =>
					resolveRequest({ status: res.statusCode ?? 0, body: received }),
				);
			},
		);
		req.once("error", reject);
		req.end(body);
	});
}

// MT30 (Stryker run 49460719673 on dev/0.16) left 20 survivors in
// src/lib/http-app.ts. The tests named "scrubs only a valid caller key",
// "escapes double quotes", "doubled root slash" and the `[]` host case in
// "advertises the configured host" kill the ones that can change behaviour.
// These cannot. Line numbers are those of that run.
//
// - 119 (three mutants) in normalizeBaseUrlPath: `trimmed` has had every
//   trailing slash stripped, so it is never "/", and when it is "" the other
//   branch returns the same "". Both conditions and the "/" literal are dead.
// - 158 and 160 (the condition, the block and the message): the guard for an
//   empty hostname after the protocol check. The URL parser rejects an empty
//   host for http and https, so `new URL` throws before it can be reached.
//   Checked "http://", "https:///", "http://:80", "http://@/" and others.
// - 187, 189, 196 and 579, the `[]` to `["Stryker was here"]` mutants: the
//   list is only used to scrub values from an error message, so it differs
//   only for a message that contains that sentinel. The 196 default is also
//   never used, because both callers pass their own list.
// - 659 `{ maxAge, includeSubDomains }` to `{}`: helmet's defaults are
//   `max-age=31536000; includeSubDomains`, the same header.
// - 696 the type check to true: Express only calls an error handler with a
//   truthy value, and reading `.type` off a truthy non-object is undefined,
//   the same as the guarded path.
// - 797 `listener.closeIdleConnections()` removed: since Node 19
//   `server.close()` closes idle connections itself, and the package needs
//   Node 24. Timed a keep-alive connection closing with and without the
//   call: no difference. A connection that is busy at that moment is not idle
//   yet, so the call would not touch it either.
// - 959 and 966 `!sigintHandler` and `!sigtermHandler` to true: both handlers
//   are cleared in the same place `server` is, so they are always unset once
//   startHttpServer gets past its `if (server)` check.
//
// MT37 (first sharded run 49544165726 on dev/0.16 at ea88621) left 17
// survivors in src/lib/http-app.ts. 16 are the MT30 ones above, still
// equivalent: all five at 119, 158 and 160, 187, 189, 196 and 579, 665, 702,
// 803, 965 and 972. #377 moved `getServerConfig("http")` into
// createHttpAppRuntime after that run, so its mutants were applied by hand
// (the argument emptied, dropped or set to "stdio"), and the suite kills all
// three. This 1 is new:
//
// - 123 `host.trim()` to `host` in normalizeAdvertisedHost: the only caller
//   passes config.host, and getServerConfig has already trimmed MCP_HOST (and
//   rejects a blank one), so trimming it again is a no-op.
//
// MT39 (full four-shard run 49597134219 on dev/0.16 at 5cb38c2) left 18 here:
// the 17 above plus one more at 119, the whole condition in
// normalizeBaseUrlPath set to false. It's equivalent for the same reason as
// the other five there: the regex has already stripped every trailing slash,
// so `trimmed` is never "/", and when it's "" returning `trimmed` is the same
// as returning "".

describe("http-app guard behavior", { concurrency: false }, () => {
	it("treats a zero hop count as a numeric trust proxy setting", async () => {
		const expectations: Array<[string, boolean | number | string]> = [
			["0", 0],
			["2", 2],
			["false", false],
			[" 2 ", 2],
			["   ", "loopback"],
			["10.0.0.0/8", "10.0.0.0/8"],
		];
		for (const [raw, expected] of expectations) {
			await withEnvironment({ MCP_TRUST_PROXY: raw }, async () => {
				const runtime = createHttpAppRuntime();
				try {
					assert.strictEqual(runtime.app.get("trust proxy"), expected);
				} finally {
					await runtime.closeHttpApp();
				}
			});
		}
	});

	it("does not accept a negative hop count as a trust proxy setting", async () => {
		// A negative count is not a hop count, so it reaches Express as an address
		// string, which Express rejects.
		await withEnvironment({ MCP_TRUST_PROXY: "-1" }, async () => {
			assert.throws(() => createHttpAppRuntime(), /invalid IP address: -1/);
		});
	});

	it("advertises the configured host unless it is a wildcard or malformed", async () => {
		const expectations: Array<[string, string]> = [
			["localhost", "http://localhost:32125/mcp"],
			["[::1]", "http://[::1]:32125/mcp"],
			["0.0.0.0", "http://127.0.0.1:32125/mcp"],
			["[::]", "http://127.0.0.1:32125/mcp"],
			// Brackets around nothing leave an empty host, which the URL setter would
			// ignore and leave as localhost.
			["[]", "http://127.0.0.1:32125/mcp"],
			// A lone bracket is not an IPv6 literal, so it must not be unwrapped.
			["[::1", "http://localhost:32125/mcp"],
			["::1]", "http://localhost:32125/mcp"],
			// Not wrapped in brackets, so nothing is unwrapped before the URL parser
			// rejects the host.
			["host]", "http://localhost:32125/mcp"],
		];
		for (const [host, expected] of expectations) {
			await withListeningApp(
				{ ...NO_AUTH_ENV, MCP_HOST: host },
				async ({ baseUrl }) => {
					const response = await fetch(`${baseUrl}/auth/info`);
					const info = (await response.json()) as { mcpEndpoint: string };
					assert.equal(info.mcpEndpoint, expected, `MCP_HOST=${host}`);
				},
			);
		}
	});

	it("answers GET /mcp with 405 and an Allow: POST header", async () => {
		await withListeningApp({}, async ({ baseUrl }) => {
			const response = await fetch(`${baseUrl}/mcp`, {
				method: "GET",
				headers: mcpHeaders(),
			});
			assert.equal(response.status, 405);
			assert.equal(response.headers.get("allow"), "POST");
		});
	});

	it("writes no JSON-RPC client error once the response headers are already sent", async () => {
		const abort = new AbortController();
		let guardDecided: Promise<void> | undefined;
		let pollFailure: unknown;
		try {
			await withInterceptedApp(
				(req, res, app) => {
					Object.defineProperty(res, "headersSent", { value: true });
					app(req, res);
					// Allow is set immediately before the 405 would be written, so once it
					// is visible the guard has already decided.
					guardDecided = waitFor(
						() => res.getHeader("allow") === "POST",
						"the 405 branch to run",
						abort.signal,
					).then(
						() => {
							if (!abort.signal.aborted) {
								res.end();
							}
						},
						(error: unknown) => {
							// End the response so fetch fails now, not at the test timeout.
							pollFailure = error;
							res.destroy();
						},
					);
				},
				async (baseUrl) => {
					const response = await fetch(`${baseUrl}/mcp`, {
						method: "GET",
						headers: mcpHeaders(),
					});
					assert.equal(response.status, 200, "the status was never set to 405");
					assert.equal(response.headers.get("allow"), "POST");
					assert.equal(
						await response.text(),
						"",
						"no JSON-RPC body was written",
					);
				},
			);
		} catch (error) {
			// The poll times out before res.destroy() fails the fetch, so its error
			// explains the failure better than the fetch error does.
			throw pollFailure ?? error;
		} finally {
			// Stop the poll and wait for it, so no timer outlives the test.
			abort.abort();
			await guardDecided;
		}
	});

	it("logs and answers 500 when the MCP adapter cannot build the web request", async () => {
		await withListeningApp({}, async ({ baseUrl }) => {
			const errors = mock.method(Logger, "error", () => {});
			try {
				const response = await postWithHost(
					baseUrl,
					"not a valid host",
					INITIALIZE_BODY,
				);
				assert.equal(response.status, 500);
				const body = JSON.parse(response.body) as {
					error: { code: number };
				};
				assert.equal(body.error.code, -32603);
				const logged = errors.mock.calls.find(
					(call) => call.arguments[0] === "MCP HTTP adapter failed",
				);
				assert.ok(logged, "the adapter error should be logged");
				assert.match(
					String(
						(logged.arguments[1] as { metadata?: { error?: string } }).metadata
							?.error,
					),
					/failed to parse url/i,
				);
			} finally {
				errors.mock.restore();
			}
		});
	});

	it("answers a JSON-RPC 500 when writing the adapter response throws", async () => {
		await withInterceptedApp(
			(req, res, app) => {
				const originalWriteHead = res.writeHead.bind(res);
				let failed = false;
				res.writeHead = ((...args: unknown[]) => {
					if (!failed) {
						failed = true;
						throw new Error("writeHead failed");
					}
					return (originalWriteHead as (...a: unknown[]) => ServerResponse)(
						...args,
					);
				}) as typeof res.writeHead;
				app(req, res);
			},
			async (baseUrl) => {
				const errors = mock.method(Logger, "error", () => {});
				try {
					const response = await fetch(`${baseUrl}/mcp`, {
						method: "POST",
						headers: mcpHeaders(),
						body: INITIALIZE_BODY,
					});
					assert.equal(response.status, 500);
					assert.deepEqual(await response.json(), {
						jsonrpc: "2.0",
						error: {
							code: -32603,
							message: "Internal server error (POST /mcp)",
						},
						id: null,
					});
					const logged = errors.mock.calls.find(
						(call) =>
							call.arguments[0] === "MCP transport request handling failed",
					);
					assert.deepEqual(logged?.arguments[1], {
						metadata: { context: "POST /mcp", error: "writeHead failed" },
					});
				} finally {
					errors.mock.restore();
				}
			},
		);
	});

	it("ignores empty entries in the tools query list", async () => {
		const [domain] = TOOL_DOMAIN_NAMES;
		await withListeningApp({}, async ({ baseUrl }) => {
			for (const query of [
				`${domain},`,
				`,${domain}`,
				`${domain},,${domain}`,
			]) {
				const response = await fetch(`${baseUrl}/mcp?tools=${query}`, {
					method: "POST",
					headers: mcpHeaders(),
					body: INITIALIZE_BODY,
				});
				assert.equal(response.status, 200, `tools=${query}`);
				await response.text();
			}
		});
	});

	it("lists only read tools over HTTP when PORTKEY_READ_ONLY is on and intersects it with ?tools=", async () => {
		type ListedTool = {
			name: string;
			annotations?: { readOnlyHint?: boolean };
		};
		const listTools = async (
			baseUrl: string,
			query = "",
		): Promise<ListedTool[]> => {
			const response = await fetch(`${baseUrl}/mcp${query}`, {
				method: "POST",
				headers: mcpHeaders(),
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/list",
					params: {},
				}),
			});
			assert.equal(response.status, 200, `tools/list${query}`);
			const line = (await response.text())
				.split("\n")
				.find((entry) => entry.startsWith("data: "));
			assert.ok(line, "no SSE data line in tools/list response");
			return JSON.parse(line.slice("data: ".length)).result.tools;
		};

		const info = mock.method(Logger, "info", () => {});
		try {
			await withListeningApp(
				{ PORTKEY_API_KEY: "test-dummy-key", PORTKEY_READ_ONLY: " TRUE " },
				async ({ baseUrl }) => {
					const readOnly = await listTools(baseUrl);
					assert.ok(readOnly.length > 0);
					assert.ok(
						readOnly.every((tool) => tool.annotations?.readOnlyHint === true),
						"a tool without readOnlyHint=true was listed",
					);

					const startupLine = info.mock.calls
						.map((call) => call.arguments)
						.find(([message]) => /^Read-only mode is on/.test(String(message)));
					assert.ok(startupLine, "no read-only startup log line");
					assert.match(
						String(startupLine[0]),
						new RegExp(`${readOnly.length} read`),
					);
					assert.deepEqual(startupLine[1], {
						metadata: { toolCount: readOnly.length },
					});

					const [domain] = TOOL_DOMAIN_NAMES;
					const narrowed = await listTools(baseUrl, `?tools=${domain}`);
					assert.ok(
						narrowed.every((tool) => tool.annotations?.readOnlyHint === true),
					);
					assert.ok(narrowed.length <= readOnly.length);
					const readOnlyNames = new Set(readOnly.map((tool) => tool.name));
					assert.ok(narrowed.every((tool) => readOnlyNames.has(tool.name)));

					process.env.PORTKEY_READ_ONLY = "false";
					const full = await listTools(baseUrl);
					assert.ok(full.length > readOnly.length);
					assert.ok(
						full.some((tool) => tool.annotations?.readOnlyHint !== true),
						"expected write tools with the flag off",
					);
				},
			);
		} finally {
			info.mock.restore();
		}
	});

	it("refuses to start the HTTP runtime on an invalid PORTKEY_READ_ONLY value", async () => {
		await withEnvironment({ PORTKEY_READ_ONLY: "yes" }, () => {
			assert.throws(
				() => createHttpAppRuntime(),
				/Invalid PORTKEY_READ_ONLY value: yes\. Must be 'true', 'false', '1' or '0'/,
			);
		});
	});

	it("applies PORTKEY_TOOLS and PORTKEY_TOOLS_EXCLUDE to HTTP tools/list on top of ?tools=", async () => {
		const listTools = async (
			baseUrl: string,
			query = "",
		): Promise<string[]> => {
			const response = await fetch(`${baseUrl}/mcp${query}`, {
				method: "POST",
				headers: mcpHeaders(),
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/list",
					params: {},
				}),
			});
			assert.equal(response.status, 200, `tools/list${query}`);
			const line = (await response.text())
				.split("\n")
				.find((entry) => entry.startsWith("data: "));
			assert.ok(line, "no SSE data line in tools/list response");
			return (
				JSON.parse(line.slice("data: ".length)).result.tools as {
					name: string;
				}[]
			)
				.map((tool) => tool.name)
				.sort();
		};

		const info = mock.method(Logger, "info", () => {});
		try {
			await withListeningApp(
				{
					PORTKEY_API_KEY: "test-dummy-key",
					PORTKEY_TOOLS: " list_prompts, get_prompt ,list_workspaces,",
					PORTKEY_TOOLS_EXCLUDE: "get_prompt",
				},
				async ({ baseUrl }) => {
					assert.deepEqual(await listTools(baseUrl), [
						"list_prompts",
						"list_workspaces",
					]);
					// ?tools= still selects domains, and the lists apply on top of it.
					assert.deepEqual(await listTools(baseUrl, "?tools=prompts"), [
						"list_prompts",
					]);
					assert.deepEqual(await listTools(baseUrl, "?tools=keys"), []);

					const startupLine = info.mock.calls
						.map((call) => call.arguments)
						.find(([message]) => /^Tool filter is on/.test(String(message)));
					assert.ok(startupLine, "no tool filter startup log line");
					assert.match(
						String(startupLine[0]),
						/\(PORTKEY_TOOLS, PORTKEY_TOOLS_EXCLUDE\): 2 tools registered/,
					);
				},
			);
		} finally {
			info.mock.restore();
		}
	});

	it("refuses to start the HTTP runtime on unknown tool names or lists that leave no tools", async () => {
		await withEnvironment({ PORTKEY_TOOLS: "list_prompts,not_a_tool" }, () => {
			assert.throws(
				() => createHttpAppRuntime(),
				/Unknown tool names in PORTKEY_TOOLS: not_a_tool/,
			);
		});
		await withEnvironment({ PORTKEY_TOOLS_EXCLUDE: "not_a_tool" }, () => {
			assert.throws(
				() => createHttpAppRuntime(),
				/Unknown tool names in PORTKEY_TOOLS_EXCLUDE: not_a_tool/,
			);
		});
		await withEnvironment(
			{ PORTKEY_TOOLS: "list_prompts", PORTKEY_TOOLS_EXCLUDE: "list_prompts" },
			() => {
				assert.throws(
					() => createHttpAppRuntime(),
					/PORTKEY_TOOLS and PORTKEY_TOOLS_EXCLUDE leave no tools registered/,
				);
			},
		);
	});

	it("routes unhandled body-parser errors to a JSON-RPC 500 on /mcp only", async () => {
		await withListeningApp({}, async ({ baseUrl }) => {
			const errors = mock.method(Logger, "error", () => {});
			try {
				const headers = mcpHeaders({
					"content-type": "application/json; charset=iso-8859-1",
				});
				const mcp = await fetch(`${baseUrl}/mcp`, {
					method: "POST",
					headers,
					body: INITIALIZE_BODY,
				});
				assert.equal(mcp.status, 500);
				assert.deepEqual(await mcp.json(), {
					jsonrpc: "2.0",
					error: { code: -32603, message: "Internal server error (POST /mcp)" },
					id: null,
				});

				const other = await fetch(`${baseUrl}/health`, {
					method: "POST",
					headers,
					body: INITIALIZE_BODY,
				});
				assert.equal(other.status, 415);
				assert.doesNotMatch(await other.text(), /jsonrpc/);
			} finally {
				errors.mock.restore();
			}
		});
	});

	it("defaults the request body limit to 1mb", async () => {
		await withListeningApp({}, async ({ baseUrl }) => {
			const send = (size: number) =>
				fetch(`${baseUrl}/mcp`, {
					method: "POST",
					headers: mcpHeaders(),
					body: JSON.stringify({ padding: "x".repeat(size) }),
				});

			const accepted = await send(900_000);
			assert.notEqual(accepted.status, 413);
			await accepted.text();

			const rejected = await send(1_200_000);
			assert.equal(rejected.status, 413);
			await rejected.text();
		});
	});

	it("warns about a CORS wildcard only when it is combined with no auth", async () => {
		const cases: Array<[Record<string, string>, boolean]> = [
			[{ ...NO_AUTH_ENV, ALLOWED_ORIGINS: "*" }, true],
			[{ ALLOWED_ORIGINS: "*" }, false],
			[{ ...NO_AUTH_ENV, ALLOWED_ORIGINS: "http://127.0.0.1" }, false],
		];
		for (const [env, expectWarning] of cases) {
			const warnings = mock.method(Logger, "warn", () => {});
			try {
				await withEnvironment(env, async () => {
					const runtime = createHttpAppRuntime();
					try {
						const warned = warnings.mock.calls.some((call) =>
							String(call.arguments[0]).includes("CORS wildcard"),
						);
						assert.equal(warned, expectWarning, JSON.stringify(env));
					} finally {
						await runtime.closeHttpApp();
					}
				});
			} finally {
				warnings.mock.restore();
			}
		}
	});

	it("reports not ready once the runtime has been closed", async () => {
		await withListeningApp({}, async ({ baseUrl, runtime }) => {
			runtime.setServerReady(true);
			assert.equal((await fetch(`${baseUrl}/ready`)).status, 200);

			await runtime.closeHttpApp();
			assert.equal((await fetch(`${baseUrl}/ready`)).status, 503);

			// A second close reuses the first shutdown instead of running it again.
			runtime.setServerReady(true);
			await runtime.closeHttpApp();
			assert.equal((await fetch(`${baseUrl}/ready`)).status, 200);
		});
	});

	it("reads MCP_READY_CHECK_MODE case-insensitively and trims it", async () => {
		await withListeningApp(
			{ MCP_READY_CHECK_MODE: "  PortKey " },
			async ({ baseUrl, runtime }) => {
				runtime.setServerReady(true);
				const response = await fetch(`${baseUrl}/ready`);
				assert.equal(response.status, 503);
				const body = (await response.json()) as {
					reason?: string;
					status?: string;
				};
				assert.equal(body.status, "not_ready");
				assert.equal(body.reason, "PORTKEY_API_KEY is not configured");
			},
		);
	});

	it("logs the address-in-use message only for EADDRINUSE", async () => {
		const port = await getFreePort();
		await withEnvironment({ PORT: String(port) }, async () => {
			const runtime = createHttpAppRuntime();
			const originalConsoleError = console.error;
			const errors: unknown[][] = [];
			const restoreExit = replaceProcessExit(() => undefined as never);
			console.error = (...args: unknown[]) => {
				errors.push(args);
			};
			try {
				const server = runtime.startHttpServer();
				await waitUntilListening(server);

				server.emit(
					"error",
					Object.assign(new Error("occupied"), { code: "EADDRINUSE" }),
				);
				assert.equal(errors.length, 1);
				assert.match(String(errors[0]?.[0]), /already in use/);

				server.emit("error", new Error("unexpected server failure"));
				assert.equal(errors.length, 2);
				assert.equal(errors[1]?.[0], "[MCP] Server error:");
			} finally {
				console.error = originalConsoleError;
				restoreExit();
				await runtime.closeHttpApp();
			}
		});
	});

	it("rejects closeHttpApp with the listener's close failure", async () => {
		const port = await getFreePort();
		await withEnvironment({ PORT: String(port) }, async () => {
			const runtime = createHttpAppRuntime();
			const server = runtime.startHttpServer();
			await waitUntilListening(server);
			const originalClose = server.close;
			server.close = ((callback?: (error?: Error) => void) => {
				callback?.(new Error("listener close failed"));
				return server;
			}) as typeof server.close;
			try {
				let timer: NodeJS.Timeout | undefined;
				const timedOut = new Promise<never>((_, reject) => {
					timer = setTimeout(
						() => reject(new Error("closeHttpApp did not settle")),
						2_000,
					);
				});
				try {
					await assert.rejects(
						Promise.race([runtime.closeHttpApp(), timedOut]),
						/listener close failed/,
					);
				} finally {
					clearTimeout(timer);
				}
			} finally {
				server.close = originalClose;
				await closeServer(server);
			}
		});
	});

	it("exits non-zero when shutdown cannot close the listener", async () => {
		const port = await getFreePort();
		await withEnvironment({ PORT: String(port) }, async () => {
			const runtime = createHttpAppRuntime();
			const server = runtime.startHttpServer();
			await waitUntilListening(server);
			const originalClose = server.close;
			server.close = ((callback?: (error?: Error) => void) => {
				callback?.(new Error("listener close failed"));
				return server;
			}) as typeof server.close;
			const originalConsoleError = console.error;
			const originalConsoleLog = console.log;
			console.error = () => {};
			console.log = () => {};
			let resolveExit: ((code: number) => void) | undefined;
			const exited = new Promise<number>((resolve) => {
				resolveExit = resolve;
			});
			const restoreExit = replaceProcessExit((code) => {
				resolveExit?.(Number(code));
				return undefined as never;
			});
			try {
				process.emit("SIGTERM", "SIGTERM");
				assert.equal(await exited, 1);
			} finally {
				console.error = originalConsoleError;
				console.log = originalConsoleLog;
				restoreExit();
				server.close = originalClose;
				await closeServer(server);
				await runtime.closeHttpApp().catch(() => {});
			}
		});
	});

	it("reports a non-Error shutdown failure as a string and still exits non-zero", async () => {
		const port = await getFreePort();
		await withEnvironment({ PORT: String(port) }, async () => {
			const runtime = createHttpAppRuntime();
			const server = runtime.startHttpServer();
			await waitUntilListening(server);
			const originalClose = server.close;
			server.close = ((callback?: (error?: unknown) => void) => {
				callback?.("listener close failed");
				return server;
			}) as typeof server.close;
			const originalConsoleError = console.error;
			const originalConsoleLog = console.log;
			const errorCalls: unknown[][] = [];
			console.error = (...args: unknown[]) => {
				errorCalls.push(args);
			};
			console.log = () => {};
			let resolveExit: ((code: number) => void) | undefined;
			const exited = new Promise<number>((resolve) => {
				resolveExit = resolve;
			});
			const restoreExit = replaceProcessExit((code) => {
				resolveExit?.(Number(code));
				return undefined as never;
			});
			try {
				process.emit("SIGTERM", "SIGTERM");
				assert.equal(await exited, 1);
				assert.deepEqual(errorCalls, [
					[
						"[MCP] Error while closing runtime resources:",
						"listener close failed",
					],
				]);
			} finally {
				console.error = originalConsoleError;
				console.log = originalConsoleLog;
				restoreExit();
				server.close = originalClose;
				await closeServer(server);
				await runtime.closeHttpApp().catch(() => {});
			}
		});
	});

	it("logs a failure to close the per-request MCP server", async () => {
		await withListeningApp({}, async ({ baseUrl }) => {
			const closeFailure = mock.method(McpServer.prototype, "close", () =>
				Promise.reject(new Error("mcp server close failed")),
			);
			const errors = mock.method(Logger, "error", () => {});
			try {
				const response = await fetch(`${baseUrl}/mcp`, {
					method: "POST",
					headers: mcpHeaders(),
					body: INITIALIZE_BODY,
				});
				await response.text();
				await waitFor(
					() =>
						errors.mock.calls.some((call) => {
							const [message, extra] = call.arguments;
							return (
								message === "MCP transport request handling failed" &&
								(extra as { metadata?: { error?: string } } | undefined)
									?.metadata?.error === "mcp server close failed"
							);
						}),
					"the close failure to be logged",
				);
			} finally {
				errors.mock.restore();
				closeFailure.mock.restore();
			}
		});
	});

	it("closes each in-flight request once and surfaces its close failure", async () => {
		await withListeningApp({}, async ({ baseUrl, runtime }) => {
			runtime.setServerReady(true);
			let failClose: ((error: Error) => void) | undefined;
			const closeGate = new Promise<void>((_, reject) => {
				failClose = reject;
			});
			const serverClose = mock.method(
				McpServer.prototype,
				"close",
				() => closeGate,
			);
			const errors = mock.method(Logger, "error", () => {});
			try {
				const response = await fetch(`${baseUrl}/mcp`, {
					method: "POST",
					headers: mcpHeaders(),
					body: INITIALIZE_BODY,
				});
				await response.text();

				// The request is still registered while its close is pending.
				let activeRequests = 0;
				for (
					let attempt = 0;
					attempt < 100 && activeRequests !== 1;
					attempt++
				) {
					const ready = await fetch(`${baseUrl}/ready`);
					activeRequests = ((await ready.json()) as { activeRequests: number })
						.activeRequests;
					if (activeRequests !== 1) {
						await new Promise((resolveWait) => setTimeout(resolveWait, 10));
					}
				}
				assert.equal(activeRequests, 1);

				const closing = runtime.closeHttpApp();
				const failure = assert.rejects(closing, /gated close failed/);
				failClose?.(new Error("gated close failed"));
				await failure;

				// One close attempt reaches the server twice (handler.close() and the
				// explicit server.close()). A second, unmemoized attempt would double it.
				assert.equal(serverClose.mock.callCount(), 2);
			} finally {
				failClose?.(new Error("gated close failed"));
				errors.mock.restore();
				serverClose.mock.restore();
			}
		});
	});

	it("passes the configured CA file to the native TLS server", {
		skip: OPENSSL_AVAILABLE ? false : "openssl binary not available",
	}, async () => {
		const { certPath, keyPath, cleanup } = writeSelfSignedCertFiles();
		try {
			await withEnvironment(
				{
					MCP_TLS_CA_PATH: "/tmp/portkey-missing-ca.pem",
					MCP_TLS_CERT_PATH: certPath,
					MCP_TLS_KEY_PATH: keyPath,
				},
				async () => {
					const runtime = createHttpAppRuntime();
					const sentinel = new Error("process exit intercepted");
					const originalConsoleError = console.error;
					const errors: unknown[][] = [];
					const restoreExit = replaceProcessExit(() => {
						throw sentinel;
					});
					console.error = (...args: unknown[]) => {
						errors.push(args);
					};
					try {
						assert.throws(() => runtime.startHttpServer(), sentinel);
						assert.ok(
							errors.some(([message]) =>
								String(message).includes("Failed to create HTTP(S) server"),
							),
						);
					} finally {
						console.error = originalConsoleError;
						restoreExit();
						await runtime.closeHttpApp();
					}
				},
			);
		} finally {
			cleanup();
		}
	});
});

// ---------------------------------------------------------------------------
// FZ8: seeded corpus for the public base URL and tool-domain parsers.
//
// parsePublicBaseUrl and parseRequestedToolDomains are not exported, so they
// are driven through their entry points: MCP_PUBLIC_BASE_URL read by
// createHttpAppRuntime (observed through the mcpEndpoint /auth/info
// advertises) and the ?tools= query on POST /mcp (observed through the tools
// tools/list returns). parseConfiguredToolDomains is exported and called
// directly. Each parser has an independent reference below, and the corpus is
// built from a seeded mulberry32 so every run sees the same inputs.
//
// Reference rules.
// Base URL (after the env value is trimmed):
//   - the scheme must be http or https, any case; everything else is rejected;
//   - a host is required, and must be a valid WHATWG host;
//   - the port must be all digits and <= 65535; an empty port is allowed and
//     the scheme's default port (80 / 443) is dropped, port 0 is kept;
//   - userinfo, query and fragment are accepted but never advertised, so they
//     are stripped rather than rejected (the implementation does the same);
//   - the host is lowercased and IDNA / IPv4 / IPv6 normalised, the path has
//     dot segments resolved and trailing slashes removed.
// Tool domains (configured list and ?tools= query):
//   - split on commas only, trim, lowercase, drop empty entries, so duplicates
//     collapse and the result comes back in registry order;
//   - no usable entry is an error, and so is any entry that is not a known
//     domain (nothing is silently ignored);
//   - a request may only narrow the configured list: any domain outside it is
//     an error, and with no ?tools= the configured list applies as-is.
// Where the implementation is stricter than a reference it would be counted
// and reported; the reference is never stricter than the implementation.
// ---------------------------------------------------------------------------

const FZ8_URL_SEED = 0x0f08_ba5e;
const FZ8_URL_JUNK_SEED = 0x0f08_1a2b;
const FZ8_CONFIG_SEED = 0x0f08_d031;
const FZ8_REQUEST_SEED = 0x0f08_5eed;
const FZ8_STRUCTURED_URLS = 1800;
const FZ8_JUNK_URLS = 700;
const FZ8_CONFIG_VALUES = 4000;
const FZ8_REQUESTS = 2400;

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
const int = (rng: Rng, max: number): number => Math.floor(rng() * max);
const pick = <T>(rng: Rng, items: readonly T[]): T =>
	items[int(rng, items.length)] as T;

interface UrlCase {
	raw: string;
	// null means the value must be rejected.
	expected: string | null;
}

const URL_SCHEMES: ReadonlyArray<readonly [string, string | null]> = [
	["http", "http"],
	["http", "http"],
	["https", "https"],
	["https", "https"],
	["HTTP", "http"],
	["Https", "https"],
	["hTtPs", "https"],
	["ftp", null],
	["ws", null],
	["wss", null],
	["file", null],
	["javascript", null],
	["data", null],
	["mailto", null],
	["blob", null],
	["ssh", null],
	["htp", null],
	["http+x", null],
	["gopher", null],
	["", null],
];

const URL_HOSTS: ReadonlyArray<readonly [string, string | null]> = [
	["example.com", "example.com"],
	["EXAMPLE.com", "example.com"],
	["Api.Example.COM", "api.example.com"],
	["localhost", "localhost"],
	["a-b.example.org", "a-b.example.org"],
	["example.com.", "example.com."],
	["127.0.0.1", "127.0.0.1"],
	["10.0.0.1", "10.0.0.1"],
	["0x7f.0.0.1", "127.0.0.1"],
	["2130706433", "127.0.0.1"],
	["[::1]", "[::1]"],
	["[0:0:0:0:0:0:0:1]", "[::1]"],
	["[2001:DB8::1]", "[2001:db8::1]"],
	["[2001:db8:0:0:0:0:0:1]", "[2001:db8::1]"],
	["[::ffff:1.2.3.4]", "[::ffff:102:304]"],
	["bücher.example", "xn--bcher-kva.example"],
	["", null],
	["exa mple.com", null],
	["exa<mple.com", null],
	["exa|mple.com", null],
	["exa^mple.com", null],
	["[::1", null],
	["[zzz]", null],
	["256.1.1.1", null],
	["999.999.999.999", null],
];

const URL_USERINFO = [
	"",
	"",
	"",
	"user@",
	"user:pass@",
	"us%40er:p%3Aw@",
	":@",
	"@",
	"admin:s3cret@",
] as const;

// null means no ":" at all, "" is a bare ":".
const URL_PORTS: ReadonlyArray<string | null> = [
	null,
	null,
	null,
	"",
	"0",
	"1",
	"80",
	"443",
	"8080",
	"65535",
	"0080",
	"00443",
	"65536",
	"99999",
	"99999999999999999999",
	"-1",
	"abc",
	"80a",
	"1e3",
	"0x50",
	" 80",
];

const URL_PATHS: ReadonlyArray<readonly [string, string]> = [
	["", ""],
	["/", ""],
	["//", ""],
	["///", ""],
	["/mcp", "/mcp"],
	["/mcp/", "/mcp"],
	["/mcp///", "/mcp"],
	["/mcp/.", "/mcp"],
	["/a/b/", "/a/b"],
	["/a//b", "/a//b"],
	["/a//b//", "/a//b"],
	["/A/B", "/A/B"],
	["/a b", "/a%20b"],
	["/ü", "/%C3%BC"],
	["/a/./b", "/a/b"],
	["/a/../b", "/b"],
	["/a/b/../", "/a"],
	["/..", ""],
	["/a/b/..", "/a"],
	["/%2e%2e/x", "/x"],
	["/a\\b", "/a/b"],
];

const URL_QUERIES = [
	"",
	"",
	"?",
	"?x=1",
	"?a=b&c=d",
	"?next=/a/",
	"?key=s3cret",
] as const;
const URL_FRAGMENTS = ["", "", "#", "#frag", "#/a/b/"] as const;
const URL_PADDING = ["", "", "", " ", "\t", "\n", "  \r\n", " \t "] as const;

function expectedPort(scheme: string, port: string | null): string | null {
	if (port === null || port === "") {
		return "";
	}
	if (!/^[0-9]+$/.test(port)) {
		return null;
	}
	const value = Number(port);
	if (value > 65535) {
		return null;
	}
	const isDefault =
		(scheme === "http" && value === 80) ||
		(scheme === "https" && value === 443);
	return isDefault ? "" : `:${value}`;
}

function structuredUrlCase(rng: Rng): UrlCase {
	const [schemeRaw, schemeNorm] = pick(rng, URL_SCHEMES);
	const [hostRaw, hostNorm] = pick(rng, URL_HOSTS);
	let userinfo: string = pick(rng, URL_USERINFO);
	const portRaw = pick(rng, URL_PORTS);
	const [pathRaw, pathNorm] = pick(rng, URL_PATHS);
	const query = pick(rng, URL_QUERIES);
	const fragment = pick(rng, URL_FRAGMENTS);
	// "http:///x" is a valid URL whose host is "x", so an empty host is only a
	// reliable rejection when something else sits in the authority.
	if (hostRaw === "" && userinfo === "" && portRaw === null) {
		userinfo = "u@";
	}

	const port = schemeNorm === null ? "" : expectedPort(schemeNorm, portRaw);
	const prefix = schemeRaw === "" ? "//" : `${schemeRaw}://`;
	const core = `${prefix}${userinfo}${hostRaw}${portRaw === null ? "" : `:${portRaw}`}${pathRaw}${query}${fragment}`;
	const raw = `${pick(rng, URL_PADDING)}${core}${pick(rng, URL_PADDING)}`;
	const expected =
		schemeNorm === null || hostNorm === null || port === null
			? null
			: `${schemeNorm}://${hostNorm}${port}${pathNorm}`;
	return { raw, expected };
}

// Raw, mostly malformed strings. WHATWG URL is the oracle for these: accepted
// when it parses, the protocol is http(s) and the hostname is not empty.
const JUNK_PREFIXES = [
	"http://",
	"https://",
	"HTTP://",
	"http:",
	"https:/",
	"http:\\\\",
	"ftp://",
	"",
	"//",
	"http:///",
	"http://@",
	"https://u:p@",
	"javascript:",
	"data:text/plain,",
] as const;
const JUNK_ALPHABET = ".:/?#@[]\\ %0123456789abcXYZ-_\t~!$&'()*+,;=";

function oracleBaseUrl(raw: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		return null;
	}
	if (
		(parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
		parsed.hostname === ""
	) {
		return null;
	}
	return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}`;
}

function junkUrlCase(rng: Rng): UrlCase {
	let core = pick(rng, JUNK_PREFIXES);
	if (rng() < 0.7) {
		core += pick(rng, URL_HOSTS)[0];
	}
	const tail = int(rng, 12);
	for (let i = 0; i < tail; i++) {
		core += JUNK_ALPHABET[int(rng, JUNK_ALPHABET.length)];
	}
	const raw = `${pick(rng, URL_PADDING)}${core}${pick(rng, URL_PADDING)}`;
	// MCP_PUBLIC_BASE_URL is trimmed before it is parsed.
	return { raw, expected: oracleBaseUrl(raw.trim()) };
}

// Mirrors MCP_PUBLIC_BASE_URL handling: runtime creation either throws the
// invalid-value error or advertises the base URL through /auth/info. Returns
// the advertised base URL, or null when the value was rejected.
async function advertisedBaseUrl(raw: string): Promise<string | null> {
	let advertised: string | null = null;
	await withEnvironment(
		{ ...NO_AUTH_ENV, MCP_PUBLIC_BASE_URL: raw },
		async () => {
			let runtime: Runtime;
			try {
				runtime = createHttpAppRuntime();
			} catch (error) {
				assert.match(
					error instanceof Error ? error.message : String(error),
					/^Invalid MCP_PUBLIC_BASE_URL value: /,
					`unexpected failure for ${JSON.stringify(raw)}`,
				);
				return;
			}
			const server = createHttpServer(runtime.app);
			try {
				await new Promise<void>((resolveListen, reject) => {
					server.once("error", reject);
					server.listen(0, "127.0.0.1", resolveListen);
				});
				const address = server.address();
				assert.ok(address && typeof address !== "string");
				const response = await fetch(
					`http://127.0.0.1:${address.port}/auth/info`,
				);
				const info = (await response.json()) as { mcpEndpoint: string };
				assert.ok(info.mcpEndpoint.endsWith("/mcp"));
				advertised = info.mcpEndpoint.slice(0, -"/mcp".length);
			} finally {
				await runtime.closeHttpApp().catch(() => {});
				await closeServer(server);
			}
		},
	);
	return advertised;
}

function assertSafeAdvertisedUrl(url: string, raw: string): void {
	const label = JSON.stringify(raw);
	const parsed = new URL(url);
	assert.ok(
		parsed.protocol === "http:" || parsed.protocol === "https:",
		`scheme leaked for ${label}: ${url}`,
	);
	assert.equal(parsed.username, "", `userinfo leaked for ${label}: ${url}`);
	assert.equal(parsed.password, "", `password leaked for ${label}: ${url}`);
	assert.equal(parsed.search, "", `query leaked for ${label}: ${url}`);
	assert.equal(parsed.hash, "", `fragment leaked for ${label}: ${url}`);
	assert.ok(!url.endsWith("/"), `trailing slash kept for ${label}: ${url}`);
}

const DOMAIN_NAMES: readonly string[] = TOOL_DOMAIN_NAMES;

type DomainOutcome =
	| { kind: "ok"; domains: string[] }
	| { kind: "invalid" }
	| { kind: "disallowed" };

// Comma-separated list rule shared by the configured list and ?tools=.
function referenceDomainTokens(values: readonly string[]): string[] | null {
	const tokens: string[] = [];
	for (const value of values) {
		for (const part of value.split(",")) {
			const token = part.trim().toLowerCase();
			if (token !== "") {
				tokens.push(token);
			}
		}
	}
	if (tokens.length === 0 || tokens.some((t) => !DOMAIN_NAMES.includes(t))) {
		return null;
	}
	return tokens;
}

function inRegistryOrder(tokens: readonly string[]): string[] {
	return DOMAIN_NAMES.filter((name) => tokens.includes(name));
}

function referenceConfigured(raw: string): string[] | undefined | null {
	if (raw === "") {
		return undefined;
	}
	const tokens = referenceDomainTokens([raw]);
	return tokens === null ? null : inRegistryOrder(tokens);
}

function referenceRequest(
	configured: readonly string[] | undefined,
	query: readonly string[] | undefined,
): DomainOutcome {
	if (query === undefined) {
		return { kind: "ok", domains: [...(configured ?? DOMAIN_NAMES)] };
	}
	const tokens = referenceDomainTokens(query);
	if (tokens === null) {
		return { kind: "invalid" };
	}
	if (configured && tokens.some((token) => !configured.includes(token))) {
		return { kind: "disallowed" };
	}
	return { kind: "ok", domains: inRegistryOrder(tokens) };
}

const DOMAIN_PADDING = ["", "", "", " ", "\t", "\n", " \t ", "\r\n"] as const;
const UNKNOWN_DOMAINS = [
	"bogus",
	"key",
	"keys2",
	"prompt",
	"not-a-domain",
	"all",
	"*",
	"mcp_servers",
	"keys;users",
	"keys users",
	"keys|users",
	"keys，users",
] as const;

function scrambleCase(rng: Rng, value: string): string {
	const roll = rng();
	if (roll < 0.5) {
		return value;
	}
	if (roll < 0.7) {
		return value.toUpperCase();
	}
	let out = "";
	for (const char of value) {
		out += rng() < 0.5 ? char.toUpperCase() : char;
	}
	return out;
}

function domainToken(
	rng: Rng,
	pool: readonly string[],
	unknown: number,
): string {
	const roll = rng();
	let word: string;
	if (roll < unknown) {
		word = pick(rng, UNKNOWN_DOMAINS);
	} else if (roll < unknown + 0.08) {
		word = "";
	} else {
		word = scrambleCase(rng, pick(rng, pool));
	}
	return `${pick(rng, DOMAIN_PADDING)}${word}${pick(rng, DOMAIN_PADDING)}`;
}

function domainList(
	rng: Rng,
	pool: readonly string[],
	unknown: number,
	maxTokens: number,
): string {
	const count = int(rng, maxTokens + 1);
	const tokens: string[] = [];
	for (let i = 0; i < count; i++) {
		// Duplicates come for free: the pool is small relative to the count.
		tokens.push(domainToken(rng, pool, unknown));
	}
	return tokens.join(rng() < 0.9 ? "," : pick(rng, [", ", " , ", ",,", ",;"]));
}

function parseSseJson(text: string): {
	result?: { tools?: Array<{ name: string }> };
} {
	const line = text.split("\n").find((entry) => entry.startsWith("data: "));
	assert.ok(line, `no SSE data line in ${text.slice(0, 200)}`);
	return JSON.parse(line.slice("data: ".length));
}

describe("FZ8 seeded base URL and tool-domain corpus", {
	concurrency: false,
}, () => {
	it("advertises exactly the reference base URL for generated MCP_PUBLIC_BASE_URL values", async () => {
		const rng = mulberry32(FZ8_URL_SEED);
		const junkRng = mulberry32(FZ8_URL_JUNK_SEED);
		const cases: UrlCase[] = [];
		for (let i = 0; i < FZ8_STRUCTURED_URLS; i++) {
			cases.push(structuredUrlCase(rng));
		}
		for (let i = 0; i < FZ8_JUNK_URLS; i++) {
			cases.push(junkUrlCase(junkRng));
		}

		const errors = mock.method(Logger, "error", () => {});
		const warns = mock.method(Logger, "warn", () => {});
		let accepted = 0;
		let rejected = 0;
		let stricter = 0;
		try {
			for (const { raw, expected } of cases) {
				const actual = await advertisedBaseUrl(raw);
				if (actual !== null) {
					assertSafeAdvertisedUrl(actual, raw);
					accepted++;
					assert.equal(
						actual,
						expected,
						`advertised ${actual} for ${JSON.stringify(raw)}, reference says ${expected}`,
					);
				} else {
					rejected++;
					if (expected !== null) {
						stricter++;
					}
				}
			}
		} finally {
			errors.mock.restore();
			warns.mock.restore();
		}

		assert.equal(stricter, 0, "implementation stricter than the reference");
		assert.ok(accepted > 400, `only ${accepted} accepted values`);
		assert.ok(rejected > 400, `only ${rejected} rejected values`);
	});

	it("matches the reference when parsing generated configured tool-domain lists", () => {
		const rng = mulberry32(FZ8_CONFIG_SEED);
		let accepted = 0;
		let rejected = 0;
		let unset = 0;
		for (let i = 0; i < FZ8_CONFIG_VALUES; i++) {
			const raw = domainList(rng, DOMAIN_NAMES, 0.12, 7);
			const expected = referenceConfigured(raw);
			if (expected === null) {
				rejected++;
				assert.throws(
					() => parseConfiguredToolDomains(raw),
					/^Error: (Unknown tool domains in PORTKEY_TOOL_DOMAINS|Invalid PORTKEY_TOOL_DOMAINS value)/,
					JSON.stringify(raw),
				);
				continue;
			}
			if (expected === undefined) {
				unset++;
			} else {
				accepted++;
			}
			assert.deepEqual(
				parseConfiguredToolDomains(raw),
				expected,
				JSON.stringify(raw),
			);
		}
		assert.ok(accepted > 1000, `only ${accepted} accepted lists`);
		assert.ok(rejected > 500, `only ${rejected} rejected lists`);
		assert.ok(unset > 0, "no empty value reached the unset path");
	});

	it("never widens the tools a request exposes beyond the reference set", async () => {
		const priorLegacy = process.env.MCP_TOOL_DOMAINS;
		delete process.env.MCP_TOOL_DOMAINS;
		const warns = mock.method(Logger, "warn", () => {});
		try {
			await withListeningApp(
				{ ...NO_AUTH_ENV, PORTKEY_API_KEY: "test-dummy-key" },
				async ({ baseUrl }) => {
					const listTools = async (
						query: string,
					): Promise<{ status: number; body: string; names: string[] }> => {
						const response = await fetch(`${baseUrl}/mcp${query}`, {
							method: "POST",
							headers: {
								accept: "application/json, text/event-stream",
								"content-type": "application/json",
							},
							body: JSON.stringify({
								jsonrpc: "2.0",
								id: 1,
								method: "tools/list",
								params: {},
							}),
						});
						const body = await response.text();
						const names =
							response.status === 200
								? (parseSseJson(body).result?.tools ?? []).map(
										(tool) => tool.name,
									)
								: [];
						return { status: response.status, body, names };
					};

					// What each domain exposes on its own, with no configured list.
					delete process.env.PORTKEY_TOOL_DOMAINS;
					const toolsByDomain = new Map<string, Set<string>>();
					for (const domain of DOMAIN_NAMES) {
						const { names } = await listTools(`?tools=${domain}`);
						assert.ok(names.length > 0, `${domain} exposes no tools`);
						toolsByDomain.set(domain, new Set(names));
					}
					const toolsFor = (domains: readonly string[]): string[] =>
						[
							...new Set(
								domains.flatMap((d) => [...(toolsByDomain.get(d) ?? [])]),
							),
						].sort();

					const rng = mulberry32(FZ8_REQUEST_SEED);
					const counts = { ok: 0, invalid: 0, disallowed: 0, narrowed: 0 };
					for (let i = 0; i < FZ8_REQUESTS; i++) {
						let configuredRaw: string | undefined;
						let configured: string[] | undefined;
						if (rng() < 0.75) {
							// A valid, non-empty configured list.
							do {
								configuredRaw = domainList(rng, DOMAIN_NAMES, 0, 6);
								configured = referenceConfigured(configuredRaw) ?? undefined;
							} while (configured === undefined);
						}
						if (configuredRaw === undefined) {
							delete process.env.PORTKEY_TOOL_DOMAINS;
						} else {
							process.env.PORTKEY_TOOL_DOMAINS = configuredRaw;
						}

						let values: string[] | undefined;
						if (rng() < 0.85) {
							values = [];
							const params = 1 + int(rng, 3);
							for (let p = 0; p < params; p++) {
								// Half the values draw from the configured pool so a
								// good share of requests are narrowings, not rejections.
								const pool =
									configured && rng() < 0.5 ? configured : DOMAIN_NAMES;
								values.push(domainList(rng, pool, 0.06, 4));
							}
						}
						const query =
							values === undefined
								? rng() < 0.5
									? ""
									: "?other=1"
								: `?${values
										.map((value) => {
											const encoded = encodeURIComponent(value);
											return `tools=${rng() < 0.5 ? encoded.replace(/%2C/g, ",") : encoded}`;
										})
										.join("&")}`;

						const label = `PORTKEY_TOOL_DOMAINS=${JSON.stringify(configuredRaw)} ${query}`;
						const expected = referenceRequest(configured, values);
						const actual = await listTools(query);
						if (expected.kind === "ok") {
							counts.ok++;
							if (values !== undefined && configured !== undefined) {
								counts.narrowed++;
							}
							assert.equal(actual.status, 200, `${label}: ${actual.body}`);
							const exposed = [...new Set(actual.names)].sort();
							const allowed = toolsFor(expected.domains);
							const extra = exposed.filter((name) => !allowed.includes(name));
							assert.deepEqual(extra, [], `${label} widened the tool set`);
							assert.deepEqual(exposed, allowed, label);
						} else {
							counts[expected.kind]++;
							assert.equal(actual.status, 400, `${label}: ${actual.body}`);
							assert.deepEqual(actual.names, [], label);
							assert.match(
								actual.body,
								expected.kind === "disallowed"
									? /not allowed by PORTKEY_TOOL_DOMAINS/
									: /Unknown tool domains|Invalid tools query parameter/,
								label,
							);
						}
					}
					assert.ok(counts.ok > 600, `only ${counts.ok} accepted requests`);
					assert.ok(
						counts.narrowed > 300,
						`only ${counts.narrowed} narrowings`,
					);
					assert.ok(counts.invalid > 100, `only ${counts.invalid} invalid`);
					assert.ok(
						counts.disallowed > 100,
						`only ${counts.disallowed} disallowed`,
					);
				},
			);
		} finally {
			warns.mock.restore();
			if (priorLegacy === undefined) {
				delete process.env.MCP_TOOL_DOMAINS;
			} else {
				process.env.MCP_TOOL_DOMAINS = priorLegacy;
			}
		}
	});
});

// ---------------------------------------------------------------------------
// MT26: assertions that pin the response bodies, log calls and startup checks
// Stryker showed no test was reading.
// ---------------------------------------------------------------------------

const CLERK_ENV = {
	MCP_AUTH_MODE: "clerk",
	CLERK_ALLOWED_SUBJECTS: "user_mt26",
	CLERK_AUDIENCE: "mt26-audience",
	CLERK_ISSUER: "https://clerk.example.com",
};

async function assertJsonRpcError(
	response: Response,
	expected: { status: number; code: number; message: string },
): Promise<void> {
	assert.equal(response.status, expected.status);
	assert.deepEqual(await response.json(), {
		jsonrpc: "2.0",
		error: { code: expected.code, message: expected.message },
		id: null,
	});
}

function postInitialize(
	baseUrl: string,
	query = "",
	headers: Record<string, string> = mcpHeaders(),
): Promise<Response> {
	return fetch(`${baseUrl}/mcp${query}`, {
		method: "POST",
		headers,
		body: INITIALIZE_BODY,
	});
}

/**
 * Makes the security-header middleware throw `thrown` for this response. It
 * throws once, so Express's own fallback error page, which sets the same
 * header, can still answer if the app's error handler breaks.
 */
function throwFromSecurityHeaders(res: ServerResponse, thrown: unknown): void {
	const originalSetHeader = res.setHeader.bind(res);
	let thrownAlready = false;
	res.setHeader = ((name: string, value: string | number | string[]) => {
		if (name.toLowerCase() === "x-content-type-options" && !thrownAlready) {
			thrownAlready = true;
			throw thrown;
		}
		return originalSetHeader(name, value);
	}) as typeof res.setHeader;
}

describe("MT26 http-app response and startup guards", {
	concurrency: false,
}, () => {
	it("falls back to the listen address when MCP_PUBLIC_BASE_URL is blank", async () => {
		await withListeningApp(
			{ MCP_PUBLIC_BASE_URL: "   " },
			async ({ baseUrl }) => {
				const info = (await (await fetch(`${baseUrl}/auth/info`)).json()) as {
					mcpEndpoint: string;
				};
				assert.equal(info.mcpEndpoint, "http://127.0.0.1:32125/mcp");
			},
		);
	});

	it("describes transport, session and auth state on the status page and escapes apostrophes", async () => {
		await withListeningApp(
			{ ...NO_AUTH_ENV, MCP_PUBLIC_BASE_URL: "http://example.com/a&b'c" },
			async ({ baseUrl }) => {
				const response = await fetch(`${baseUrl}/`);
				assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
				assert.equal(
					response.headers.get("content-security-policy"),
					"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
				);
				const html = await response.text();
				for (const fragment of [
					"<code>http://example.com/a&amp;b&#39;c/mcp</code>",
					"<code>HTTP in app (use proxy/platform HTTPS in production)</code>",
					"<strong>Session mode:</strong> <code>stateless</code>",
					"<strong>Event store mode:</strong> <code>retired</code>",
					"<strong>Auth mode:</strong> <code>none</code>",
				]) {
					assert.ok(html.includes(fragment), fragment);
				}
			},
		);
	});

	it("tells Clerk deployments to send a Clerk JWT", async () => {
		await withListeningApp(CLERK_ENV, async ({ baseUrl }) => {
			const html = await (await fetch(`${baseUrl}/`)).text();
			assert.ok(
				html.includes(
					"Send Authorization: Bearer &lt;Clerk JWT&gt; (verified via CLERK_ISSUER/JWKS).",
				),
			);
			assert.ok(html.includes("<code>clerk</code>"));
		});
	});

	it("answers wrong-method and wrong-content-type /mcp requests with JSON-RPC errors", async () => {
		await withListeningApp({}, async ({ baseUrl }) => {
			await assertJsonRpcError(
				await fetch(`${baseUrl}/mcp`, { method: "GET", headers: mcpHeaders() }),
				{ status: 405, code: -32000, message: "Method not allowed." },
			);
			await assertJsonRpcError(
				await postInitialize(
					baseUrl,
					"",
					mcpHeaders({ "content-type": "text/plain" }),
				),
				{
					status: 415,
					code: -32000,
					message: "Content-Type must be application/json",
				},
			);
		});
	});

	it("answers a /mcp POST with no content-type header with the same 415", async () => {
		await withListeningApp({}, async ({ baseUrl }) => {
			// A string body would make fetch add a text/plain content-type, so send
			// bytes and leave the header out.
			const { authorization, accept } = mcpHeaders();
			const response = await fetch(`${baseUrl}/mcp`, {
				method: "POST",
				headers: { authorization, accept },
				body: Buffer.from(INITIALIZE_BODY),
			});
			await assertJsonRpcError(response, {
				status: 415,
				code: -32000,
				message: "Content-Type must be application/json",
			});
		});
	});

	// CV35: the "Hostname is required" throw for MCP_PUBLIC_BASE_URL has no test
	// because no input reaches it. The check above it limits the scheme to http
	// and https, and the WHATWG URL parser rejects an http(s) URL with an empty
	// host (new URL("http://") and new URL("https:///") throw, and "http:///x"
	// takes x as the host), so a parsed URL here always has a hostname.
	it("rejects requests beyond MCP_MAX_SESSIONS with a 503 JSON-RPC error", async () => {
		await withListeningApp({ MCP_MAX_SESSIONS: "1" }, async ({ baseUrl }) => {
			let release: (() => void) | undefined;
			const gate = new Promise<void>((resolveGate) => {
				release = resolveGate;
			});
			const serverClose = mock.method(McpServer.prototype, "close", () => gate);
			try {
				const first = await postInitialize(baseUrl);
				await first.text();
				// The first request is still registered while its close is pending.
				await assertJsonRpcError(await postInitialize(baseUrl), {
					status: 503,
					code: -32000,
					message: "Maximum active request limit reached (1)",
				});
			} finally {
				release?.();
				serverClose.mock.restore();
			}
		});
	});

	it("explains why a tools query is rejected", async () => {
		const domains = TOOL_DOMAIN_NAMES.join(", ");
		await withListeningApp({}, async ({ baseUrl, runtime }) => {
			await assertJsonRpcError(
				await postInitialize(baseUrl, "?tools=bogus,foo"),
				{
					status: 400,
					code: -32602,
					message: `Unknown tool domains: bogus, foo. Valid domains: ${domains}`,
				},
			);
			await assertJsonRpcError(await postInitialize(baseUrl, "?tools=,"), {
				status: 400,
				code: -32602,
				message: `Invalid tools query parameter. Expected one or more tool domains from: ${domains}`,
			});

			// Express's default "simple" query parser only yields strings and string
			// arrays. A deployment that switches to a nested parser must still be
			// refused instead of passing an object on.
			runtime.app.set("query parser", "extended");
			await assertJsonRpcError(await postInitialize(baseUrl, "?tools[a]=b"), {
				status: 400,
				code: -32602,
				message:
					"Invalid tools query parameter. Expected a comma-separated list of tool domains.",
			});
		});
	});

	it("hides upstream detail from /ready and logs it when the Portkey ping fails", async () => {
		const failures: Array<[unknown, string]> = [
			[new Error("upstream secret detail"), "upstream secret detail"],
			["plain failure", "Unknown error"],
		];
		for (const [failure, loggedError] of failures) {
			await withListeningApp(
				{
					MCP_READY_CHECK_MODE: "portkey",
					PORTKEY_API_KEY: "mt26-readiness-key",
				},
				async ({ baseUrl, runtime }) => {
					const ping = mock.method(
						getSharedPortkeyService().health,
						"ping",
						() => Promise.reject(failure),
					);
					const errors = mock.method(Logger, "error", () => {});
					try {
						runtime.setServerReady(true);
						const response = await fetch(`${baseUrl}/ready`);
						assert.equal(response.status, 503);
						const { timestamp, ...body } = (await response.json()) as {
							timestamp: unknown;
						};
						assert.equal(typeof timestamp, "string");
						assert.deepEqual(body, {
							status: "not_ready",
							activeRequests: 0,
							sessionMode: "stateless",
							portkey: {
								status: "error",
								error: "Upstream readiness check failed",
							},
						});
						const logged = errors.mock.calls.filter(
							(call) => call.arguments[0] === "Portkey readiness check failed",
						);
						assert.equal(logged.length, 1);
						assert.deepEqual(logged[0]?.arguments[1], {
							metadata: { error: loggedError },
						});
					} finally {
						errors.mock.restore();
						ping.mock.restore();
					}
				},
			);
		}
	});

	it("sends Strict-Transport-Security only when native TLS is configured", async () => {
		await withListeningApp(
			{
				MCP_TLS_CERT_PATH: "/tmp/mt26-cert.pem",
				MCP_TLS_KEY_PATH: "/tmp/mt26-key.pem",
			},
			async ({ baseUrl }) => {
				const response = await fetch(`${baseUrl}/health`);
				assert.equal(
					response.headers.get("strict-transport-security"),
					"max-age=31536000; includeSubDomains",
				);
				await response.text();
			},
		);
		await withListeningApp({}, async ({ baseUrl }) => {
			const response = await fetch(`${baseUrl}/health`);
			assert.equal(response.headers.get("strict-transport-security"), null);
			await response.text();
		});
	});

	it("refuses to start unauthenticated HTTP without the explicit override", async () => {
		await withEnvironment({ MCP_AUTH_MODE: "none" }, async () => {
			assert.throws(
				() => createHttpAppRuntime(),
				/MCP_AUTH_MODE=none is not allowed for HTTP transport/,
			);
		});
	});

	it("fails at startup on a malformed byte limit", async () => {
		for (const key of [
			"PORTKEY_MAX_UPSTREAM_BODY_BYTES",
			"PORTKEY_MAX_TOOL_RESULT_BYTES",
		]) {
			await withEnvironment({ [key]: "not-a-number" }, async () => {
				assert.throws(
					() => createHttpAppRuntime(),
					new RegExp(`Invalid ${key} value: not-a-number`),
				);
			});
		}
	});

	it("warns about the deprecated Clerk mode at startup and not for bearer", async () => {
		for (const [env, expected] of [
			[CLERK_ENV, 1],
			[{}, 0],
		] as const) {
			const warnings = mock.method(Logger, "warn", () => {});
			try {
				await withEnvironment({ ...env }, async () => {
					const runtime = createHttpAppRuntime();
					try {
						const deprecations = warnings.mock.calls.filter((call) =>
							String(call.arguments[0]).includes(
								"MCP_AUTH_MODE=clerk is deprecated",
							),
						);
						assert.equal(deprecations.length, expected, JSON.stringify(env));
					} finally {
						await runtime.closeHttpApp();
					}
				});
			} finally {
				warnings.mock.restore();
			}
		}
	});

	it("trims MCP_MAX_REQUEST_SIZE before applying it", async () => {
		await withListeningApp(
			{ MCP_MAX_REQUEST_SIZE: " 1kb " },
			async ({ baseUrl }) => {
				const send = (size: number) =>
					fetch(`${baseUrl}/mcp`, {
						method: "POST",
						headers: mcpHeaders(),
						body: JSON.stringify({ padding: "x".repeat(size) }),
					});
				const rejected = await send(2_000);
				assert.equal(rejected.status, 413);
				await rejected.text();
				const accepted = await send(100);
				assert.notEqual(accepted.status, 413);
				await accepted.text();
			},
		);
	});

	it("passes a non-object thrown by middleware to the /mcp error handler unchanged", async () => {
		await withInterceptedApp(
			(req, res, app) => {
				throwFromSecurityHeaders(res, "boom");
				app(req, res);
			},
			async (baseUrl) => {
				const errors = mock.method(Logger, "error", () => {});
				try {
					await assertJsonRpcError(await postInitialize(baseUrl), {
						status: 500,
						code: -32603,
						message: "Internal server error (POST /mcp)",
					});
					const logged = errors.mock.calls.find(
						(call) =>
							call.arguments[0] === "MCP transport request handling failed",
					);
					assert.deepEqual(logged?.arguments[1], {
						metadata: { context: "POST /mcp", error: "boom" },
					});
				} finally {
					errors.mock.restore();
				}
			},
		);
	});

	it("scrubs only a valid caller key from the error log of a failed /mcp request", async () => {
		const key = "caller-key-0123456789abcdef";
		const message = `middleware failed for ${key}`;
		const cases: Array<{
			name: string;
			env: Record<string, string>;
			header: string | undefined;
			logged: string;
		}> = [
			{
				name: "a valid key",
				env: { PORTKEY_CALLER_KEYS: "true" },
				header: key,
				logged: "middleware failed for [REDACTED]",
			},
			// Nothing to scrub: the message is logged as it came.
			{
				name: "no key header",
				env: { PORTKEY_CALLER_KEYS: "true" },
				header: undefined,
				logged: message,
			},
			{
				name: "an invalid key",
				env: { PORTKEY_CALLER_KEYS: "true" },
				header: "short",
				logged: message,
			},
			// The header means nothing while per-caller keys are off, so the value
			// is not one of the server's secrets.
			{
				name: "a key header while per-caller keys are off",
				env: {},
				header: key,
				logged: message,
			},
		];
		for (const { name, env, header, logged } of cases) {
			await withInterceptedApp(
				(req, res, app) => {
					throwFromSecurityHeaders(res, new Error(message));
					app(req, res);
				},
				async (baseUrl) => {
					const errors = mock.method(Logger, "error", () => {});
					try {
						await assertJsonRpcError(
							await postInitialize(
								baseUrl,
								"",
								mcpHeaders(
									header === undefined ? {} : { [CALLER_KEY_HEADER]: header },
								),
							),
							{
								status: 500,
								code: -32603,
								message: "Internal server error (POST /mcp)",
							},
						);
						const entry = errors.mock.calls.find(
							(call) =>
								call.arguments[0] === "MCP transport request handling failed",
						);
						assert.deepEqual(
							entry?.arguments[1],
							{ metadata: { context: "POST /mcp", error: logged } },
							name,
						);
					} finally {
						errors.mock.restore();
					}
				},
				env,
			);
		}
	});

	it("escapes double quotes in the advertised address on the status page", async () => {
		await withListeningApp(
			{ ...NO_AUTH_ENV, MCP_HOST: 'a"b' },
			async ({ baseUrl }) => {
				const html = await (await fetch(`${baseUrl}/`)).text();
				assert.ok(html.includes("a&quot;b"), html);
				assert.ok(!html.includes('a"b'), "the host reached the page unescaped");
			},
		);
	});

	it("serves the status page for a doubled root slash", async () => {
		// The route is the literal "/", which Express also matches with an extra
		// slash. An empty route string would answer 404 here.
		await withListeningApp(NO_AUTH_ENV, async ({ baseUrl }) => {
			const response = await fetch(`${baseUrl}//`);
			assert.equal(response.status, 200);
			assert.match(await response.text(), /Portkey Admin MCP Server/);
		});
	});

	it("writes no JSON-RPC internal error once the response headers are already sent", async () => {
		const errors = mock.method(Logger, "error", () => {});
		const abort = new AbortController();
		let handlerRan: Promise<void> | undefined;
		let pollFailure: unknown;
		try {
			await withInterceptedApp(
				(req, res, app) => {
					Object.defineProperty(res, "headersSent", { value: true });
					throwFromSecurityHeaders(res, "boom");
					app(req, res);
					// The handler logs and then checks headersSent in the same synchronous
					// run, so the poll can only observe the log after that check has
					// finished. A write it should have skipped is already on the response.
					handlerRan = waitFor(
						() =>
							errors.mock.calls.some(
								(call) =>
									call.arguments[0] === "MCP transport request handling failed",
							),
						"the error handler to run",
						abort.signal,
					).then(
						() => {
							if (!abort.signal.aborted) {
								res.statusCode = 418;
								res.end("ended by the test");
							}
						},
						(error: unknown) => {
							// End the response so fetch fails now, not at the test timeout.
							pollFailure = error;
							res.destroy();
						},
					);
				},
				async (baseUrl) => {
					const response = await postInitialize(baseUrl);
					assert.equal(response.status, 418);
					assert.equal(await response.text(), "ended by the test");
				},
			);
		} catch (error) {
			// The poll times out before res.destroy() fails the fetch, so its error
			// explains the failure better than the fetch error does.
			throw pollFailure ?? error;
		} finally {
			abort.abort();
			await handlerRan;
			errors.mock.restore();
		}
	});

	it("closes a request whose MCP server was never created without a second error", async () => {
		await withListeningApp({}, async ({ baseUrl, runtime }) => {
			const errors = mock.method(Logger, "error", () => {});
			try {
				const response = await postWithHost(
					baseUrl,
					"not a valid host",
					INITIALIZE_BODY,
				);
				assert.equal(response.status, 500);
				runtime.setServerReady(true);
				await waitFor(
					() =>
						errors.mock.calls.some(
							(call) => call.arguments[0] === "MCP HTTP adapter failed",
						),
					"the adapter failure to be logged",
				);
				// The request leaves the active set only once its close has finished,
				// which is the last thing the handler does. Wait for that instead of
				// sleeping, then assert nothing else was logged on the way.
				const deadline = Date.now() + 3_000;
				let activeRequests = -1;
				while (activeRequests !== 0) {
					const ready = await fetch(`${baseUrl}/ready`);
					activeRequests = ((await ready.json()) as { activeRequests: number })
						.activeRequests;
					if (activeRequests !== 0) {
						assert.ok(Date.now() < deadline, "the request never closed");
						await new Promise((resolveWait) => setTimeout(resolveWait, 10));
					}
				}
				assert.deepEqual(
					errors.mock.calls.map((call) => call.arguments[0]),
					["MCP HTTP adapter failed"],
				);
			} finally {
				errors.mock.restore();
			}
		});
	});

	it("reports the Portkey ping result once the upstream check passes", async () => {
		await withListeningApp(
			{
				MCP_READY_CHECK_MODE: "portkey",
				PORTKEY_API_KEY: "mt26-readiness-key",
			},
			async ({ baseUrl, runtime }) => {
				const ping = mock.method(getSharedPortkeyService().health, "ping", () =>
					Promise.resolve({ status: "ok" as const, latencyMs: 12 }),
				);
				try {
					runtime.setServerReady(true);
					const response = await fetch(`${baseUrl}/ready`);
					assert.equal(response.status, 200);
					const { timestamp, ...body } = (await response.json()) as {
						timestamp: unknown;
					};
					assert.equal(typeof timestamp, "string");
					assert.deepEqual(body, {
						status: "ready",
						activeRequests: 0,
						sessionMode: "stateless",
						portkey: { status: "ok", latencyMs: 12 },
					});
				} finally {
					ping.mock.restore();
				}
			},
		);
	});

	it("answers oversized and malformed JSON bodies with controlled JSON errors", async () => {
		await withListeningApp(
			{ MCP_MAX_REQUEST_SIZE: "1kb" },
			async ({ baseUrl }) => {
				const oversized = await fetch(`${baseUrl}/mcp`, {
					method: "POST",
					headers: mcpHeaders(),
					body: JSON.stringify({ padding: "x".repeat(2_000) }),
				});
				assert.equal(oversized.status, 413);
				assert.deepEqual(await oversized.json(), {
					error: "Payload too large",
				});

				const malformed = await fetch(`${baseUrl}/mcp`, {
					method: "POST",
					headers: mcpHeaders(),
					body: "{not json",
				});
				assert.equal(malformed.status, 400);
				assert.deepEqual(await malformed.json(), {
					error: "Malformed JSON request body",
				});
			},
		);
	});

	it("only allows listed origins through CORS and denies framing", async () => {
		await withListeningApp({}, async ({ baseUrl }) => {
			const allowed = await fetch(`${baseUrl}/auth/info`, {
				headers: { origin: "http://127.0.0.1" },
			});
			assert.equal(allowed.status, 200);
			assert.equal(
				allowed.headers.get("access-control-allow-origin"),
				"http://127.0.0.1",
			);
			assert.equal(allowed.headers.get("x-frame-options"), "DENY");
			await allowed.text();

			const rejected = await fetch(`${baseUrl}/auth/info`, {
				headers: { origin: "http://attacker.example" },
			});
			assert.equal(rejected.status, 403);
			assert.equal(rejected.headers.get("access-control-allow-origin"), null);
			await rejected.text();
		});
	});

	it("rate limits unauthenticated /mcp attempts and unauthenticated page requests separately", async () => {
		const limits = {
			RATE_LIMIT_ENABLED: "true",
			RATE_LIMIT_MAX: "2",
			RATE_LIMIT_REFILL: "1",
			RATE_LIMIT_WINDOW_MS: "3600000",
		};

		// The authentication limiter runs before credentials are checked, so
		// repeated bad attempts hit 429 instead of 401.
		await withListeningApp(limits, async ({ baseUrl }) => {
			const statuses: number[] = [];
			for (let attempt = 0; attempt < 4; attempt++) {
				const response = await postInitialize(baseUrl, "", {
					"content-type": "application/json",
				});
				statuses.push(response.status);
				await response.text();
			}
			assert.deepEqual(statuses, [401, 401, 429, 429]);
		});

		// The principal limiter also covers paths the authentication limiter skips.
		await withListeningApp(limits, async ({ baseUrl }) => {
			const statuses: number[] = [];
			for (let attempt = 0; attempt < 4; attempt++) {
				const response = await fetch(`${baseUrl}/auth/info`);
				statuses.push(response.status);
				await response.text();
			}
			assert.deepEqual(statuses, [200, 200, 429, 429]);
		});
	});
});

describe("MT26 http-app server lifecycle", { concurrency: false }, () => {
	function exitRecorder(): {
		exited: Promise<number>;
		restore: () => void;
	} {
		let resolveExit: ((code: number) => void) | undefined;
		const exited = new Promise<number>((resolve) => {
			resolveExit = resolve;
		});
		const restore = replaceProcessExit((code) => {
			resolveExit?.(Number(code));
			return undefined as never;
		});
		return { exited, restore };
	}

	it("logs the effective configuration and the endpoint list once listening", async () => {
		const port = await getFreePort();
		await withEnvironment({ PORT: String(port) }, async () => {
			const info = mock.method(Logger, "info", () => {});
			const log = mock.method(console, "log", () => {});
			const runtime = createHttpAppRuntime();
			try {
				await waitUntilListening(runtime.startHttpServer());
				const advertised = `http://127.0.0.1:${port}`;
				// Listening is what flips the server to ready.
				const ready = await fetch(`${advertised}/ready`);
				assert.equal(ready.status, 200);
				await ready.text();
				assert.deepEqual(
					log.mock.calls.map((call) => call.arguments),
					[
						[`[MCP] Portkey MCP server running on ${advertised}`],
						[`[MCP] Advertised base URL: ${advertised}`],
						["[MCP] Endpoints:"],
						["  GET  /       - Web status/auth page"],
						["  GET  /auth/info - Auth metadata"],
						["  GET  /health - Health check"],
						["  GET  /ready  - Readiness check"],
						["  POST /mcp    - MCP requests"],
						["  GET/DELETE /mcp - Method not allowed (no sessions or replay)"],
						["[MCP] Max active requests: 100"],
						["[MCP] Auth mode: bearer"],
						["[MCP] Ready check: local"],
					],
				);
				const configured = info.mock.calls.filter(
					(call) => call.arguments[0] === "HTTP(S) server configuration",
				);
				assert.equal(configured.length, 1);
				assert.deepEqual(configured[0]?.arguments[1], {
					metadata: {
						host: "127.0.0.1",
						port,
						protocol: "http",
						sessionMode: "stateless",
						requestBodyLimit: "1mb",
						allowedOrigins: ["http://127.0.0.1"],
						authMode: "bearer",
						readyCheckMode: "local",
						rateLimitEnabled: false,
						maxSessions: 100,
						publicBaseUrl: advertised,
						callerKeys: false,
					},
				});
			} finally {
				info.mock.restore();
				log.mock.restore();
				await runtime.closeHttpApp();
			}
		});
	});

	it("resolves closeHttpApp when the listener's close callback reports no error", async () => {
		const port = await getFreePort();
		await withEnvironment({ PORT: String(port) }, async () => {
			const runtime = createHttpAppRuntime();
			const server = runtime.startHttpServer();
			await waitUntilListening(server);
			const originalClose = server.close;
			server.close = ((callback?: (error?: Error) => void) => {
				callback?.();
				setImmediate(() => server.emit("close"));
				return server;
			}) as typeof server.close;
			try {
				await runtime.closeHttpApp();
			} finally {
				server.close = originalClose;
				await closeServer(server);
			}
		});
	});

	it("removes its signal handlers when the server closes, even before it was listening", async () => {
		const port = await getFreePort();
		await withEnvironment({ PORT: String(port) }, async () => {
			const baseline = {
				SIGINT: process.listenerCount("SIGINT"),
				SIGTERM: process.listenerCount("SIGTERM"),
			};
			const runtime = createHttpAppRuntime();

			// The server closing by itself detaches them.
			const first = runtime.startHttpServer();
			await waitUntilListening(first);
			assert.equal(process.listenerCount("SIGINT"), baseline.SIGINT + 1);
			assert.equal(process.listenerCount("SIGTERM"), baseline.SIGTERM + 1);
			await closeServer(first);
			assert.equal(process.listenerCount("SIGINT"), baseline.SIGINT);
			assert.equal(process.listenerCount("SIGTERM"), baseline.SIGTERM);

			// closeHttpApp detaches them even when there is no listening socket to
			// close yet, so no 'close' event will follow.
			const second = runtime.startHttpServer();
			try {
				assert.equal(second.listening, false);
				assert.equal(process.listenerCount("SIGINT"), baseline.SIGINT + 1);
				assert.equal(process.listenerCount("SIGTERM"), baseline.SIGTERM + 1);
				await runtime.closeHttpApp();
				assert.equal(process.listenerCount("SIGINT"), baseline.SIGINT);
				assert.equal(process.listenerCount("SIGTERM"), baseline.SIGTERM);
			} finally {
				await waitUntilListening(second);
				await closeServer(second);
			}
		});
	});

	it("announces the signal, disarms the forced-exit timer and exits 0 after a clean close", async () => {
		const port = await getFreePort();
		await withEnvironment(
			{ MCP_SHUTDOWN_TIMEOUT_MS: "60", PORT: String(port) },
			async () => {
				const runtime = createHttpAppRuntime();
				const server = runtime.startHttpServer();
				await waitUntilListening(server);
				const log = mock.method(console, "log", () => {});
				const error = mock.method(console, "error", () => {});
				const { exited, restore: restoreExit } = exitRecorder();
				const realSetTimeout = globalThis.setTimeout;
				let unrefCalls = 0;
				globalThis.setTimeout = ((
					handler: () => void,
					delay?: number,
				): NodeJS.Timeout => {
					const timer = realSetTimeout(handler, delay);
					if (delay === 60) {
						const realUnref = timer.unref.bind(timer);
						timer.unref = () => {
							unrefCalls++;
							return realUnref();
						};
					}
					return timer;
				}) as typeof setTimeout;
				try {
					process.emit("SIGTERM", "SIGTERM");
					assert.equal(await exited, 0);
					// A timer that was not cleared has no completion event, since the
					// thing under test is that nothing fires. The wait is safe because
					// timers run in expiry order: an uncleared 60ms timer, created
					// earlier, always fires before this 200ms one resolves.
					await new Promise((resolveWait) => realSetTimeout(resolveWait, 200));
					assert.deepEqual(
						log.mock.calls.map((call) => call.arguments),
						[["\n[MCP] Received SIGTERM, shutting down gracefully..."]],
					);
					assert.deepEqual(error.mock.calls, []);
					assert.equal(unrefCalls, 1);
				} finally {
					globalThis.setTimeout = realSetTimeout;
					restoreExit();
					log.mock.restore();
					error.mock.restore();
					await closeServer(server);
					await runtime.closeHttpApp();
				}
			},
		);
	});

	it("reports when it is finished closing after a failed shutdown", async () => {
		const port = await getFreePort();
		const env = { MCP_SHUTDOWN_TIMEOUT_MS: "50", PORT: String(port) };
		await withEnvironment(env, async () => {
			const runtime = createHttpAppRuntime();
			const server = runtime.startHttpServer();
			await waitUntilListening(server);
			const originalClose = server.close;
			server.close = ((callback?: (error?: Error) => void) => {
				callback?.(new Error("listener close failed"));
				return server;
			}) as typeof server.close;
			const log = mock.method(console, "log", () => {});
			const error = mock.method(console, "error", () => {});
			const { exited, restore: restoreExit } = exitRecorder();
			try {
				process.emit("SIGINT", "SIGINT");
				assert.equal(await exited, 1);
				// A timer that was not cleared has no completion event, since the
				// thing under test is that nothing fires. The wait is safe because
				// timers run in expiry order: an uncleared 50ms timer, created
				// earlier, always fires before this 200ms one resolves.
				await new Promise((resolveWait) => setTimeout(resolveWait, 200));
				assert.deepEqual(
					log.mock.calls.map((call) => call.arguments),
					[
						["\n[MCP] Received SIGINT, shutting down gracefully..."],
						["[MCP] All requests closed, exiting..."],
					],
				);
				assert.deepEqual(
					error.mock.calls.map((call) => call.arguments),
					[
						[
							"[MCP] Error while closing runtime resources:",
							"listener close failed",
						],
					],
				);
			} finally {
				restoreExit();
				log.mock.restore();
				error.mock.restore();
				server.close = originalClose;
				await closeServer(server);
				await runtime.closeHttpApp().catch(() => {});
			}
		});
	});

	it("names the timeout when a shutdown has to be forced", async () => {
		const port = await getFreePort();
		await withEnvironment(
			{ MCP_SHUTDOWN_TIMEOUT_MS: "20", PORT: String(port) },
			async () => {
				const runtime = createHttpAppRuntime();
				const server = runtime.startHttpServer();
				await waitUntilListening(server);
				const originalClose = server.close;
				server.close = (() => server) as typeof server.close;
				const log = mock.method(console, "log", () => {});
				const error = mock.method(console, "error", () => {});
				const { exited, restore: restoreExit } = exitRecorder();
				try {
					process.emit("SIGINT", "SIGINT");
					assert.equal(await exited, 1);
					assert.deepEqual(
						log.mock.calls.map((call) => call.arguments),
						[["\n[MCP] Received SIGINT, shutting down gracefully..."]],
					);
					assert.deepEqual(
						error.mock.calls.map((call) => call.arguments),
						[["[MCP] Forced shutdown after 20ms timeout"]],
					);
				} finally {
					restoreExit();
					log.mock.restore();
					error.mock.restore();
					server.close = originalClose;
					await closeServer(server);
					await runtime.closeHttpApp();
				}
			},
		);
	});
});
