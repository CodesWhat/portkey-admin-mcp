import assert from "node:assert/strict";
import { once } from "node:events";
import {
	createServer as createHttpServer,
	type Server as HttpServer,
} from "node:http";
import net from "node:net";
import { describe, it, mock } from "node:test";
import { McpServer } from "@modelcontextprotocol/server";
import { Logger } from "../src/lib/logger.js";
import { TOOL_DOMAIN_NAMES } from "../src/tools/index.js";
import {
	OPENSSL_AVAILABLE,
	writeSelfSignedCertFiles,
} from "./helpers/tls-cert.js";

const AUTH_TOKEN = "http-app-guards-secret";

const MANAGED_ENV_KEYS = [
	"ALLOWED_ORIGINS",
	"MCP_ALLOW_UNAUTHENTICATED_HTTP",
	"MCP_AUTH_MODE",
	"MCP_AUTH_TOKEN",
	"MCP_HOST",
	"MCP_MAX_REQUEST_SIZE",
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
	"PORTKEY_TOOL_DOMAINS",
	"RATE_LIMIT_ENABLED",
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

async function getFreePort(): Promise<number> {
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
): Promise<void> {
	const deadline = Date.now() + 3_000;
	while (!condition()) {
		if (Date.now() > deadline) {
			assert.fail(`timed out waiting for ${description}`);
		}
		await new Promise((resolveWait) => setTimeout(resolveWait, 10));
	}
}

describe("http-app guard behavior", { concurrency: false }, () => {
	it("treats a zero hop count as a numeric trust proxy setting", async () => {
		const expectations: Array<[string, boolean | number | string]> = [
			["0", 0],
			["2", 2],
			["false", false],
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

	it("advertises the configured host unless it is a wildcard or malformed", async () => {
		const expectations: Array<[string, string]> = [
			["localhost", "http://localhost:32125/mcp"],
			["[::1]", "http://[::1]:32125/mcp"],
			["0.0.0.0", "http://127.0.0.1:32125/mcp"],
			["[::]", "http://127.0.0.1:32125/mcp"],
			// A lone bracket is not an IPv6 literal, so it must not be unwrapped.
			["[::1", "http://localhost:32125/mcp"],
			["::1]", "http://localhost:32125/mcp"],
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
				const body = (await response.json()) as { reason?: string };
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
