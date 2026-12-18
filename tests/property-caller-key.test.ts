import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer as createHttpServer, type Server } from "node:http";
import { after, afterEach, before, describe, it, mock } from "node:test";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import fc from "fast-check";

// The logger reads LOG_LEVEL once at load. Debug level makes the log capture
// below see every line the server can write.
process.env.LOG_LEVEL = "debug";

const { resetHttpAuthStateForTest } = await import("../src/lib/auth.js");
const { CALLER_KEY_HEADER, parseCallerKeyHeader } = await import(
	"../src/lib/caller-key.js"
);
const { parseCallerKeysFlag } = await import("../src/lib/config.js");
const { createHttpAppRuntime } = await import("../src/lib/http-app.js");
const { parseReadOnlyMode } = await import("../src/lib/mcp-server.js");
const { REDACTED_VALUE, redactResultValues, scrubPayload } = await import(
	"../src/lib/redact-values.js"
);
const { resetSecurityStateForTest } = await import("../src/lib/security.js");
const { MISSING_API_KEY_PLACEHOLDER } = await import(
	"../src/services/base.service.js"
);
const { registerAllTools } = await import("../src/tools/index.js");

// Property-based tests for per-caller Portkey keys and their redaction. The
// example tests in caller-key.test.ts pin the cases we thought of; these let
// fast-check generate the rest and shrink any failure.
//
// The seed is fixed so CI is deterministic. A failing property prints the seed,
// the shrunk counterexample and its path. Replay it with
// `fc.assert(prop, { seed, path })`.

const SEED = 0xca11_5eed;
const NUM_RUNS = 200;
// The isolation property boots real requests through the HTTP app, so it
// runs fewer times than the pure ones.
const ISOLATION_RUNS = 50;
fc.configureGlobal({ seed: SEED, numRuns: NUM_RUNS });

// ---------------------------------------------------------------------------
// Generators and oracles
// ---------------------------------------------------------------------------

const printableChar = fc
	.integer({ min: 0x21, max: 0x7e })
	.map((code) => String.fromCharCode(code));

const oddChar = fc.oneof(
	fc.constantFrom(
		" ",
		"\t",
		"\n",
		"\r",
		"\v",
		"\f",
		"\u0000",
		"\u001f",
		"\u007f",
		"\u0080",
		" ",
		"é",
		"中",
		"\u{1F600}",
		" ",
		"﻿",
	),
	fc.integer({ min: 0, max: 0xffff }).map((code) => String.fromCharCode(code)),
);

const anyChar = fc.oneof(
	{ weight: 6, arbitrary: printableChar },
	{ weight: 1, arbitrary: oddChar },
);

const BOUNDARY_LENGTHS = [0, 1, 14, 15, 16, 17, 18, 510, 511, 512, 513, 514];

function printableOfLength(length: number): fc.Arbitrary<string> {
	return fc
		.array(printableChar, { minLength: length, maxLength: length })
		.map((chars) => chars.join(""));
}

const boundaryPrintable = fc
	.constantFrom(...BOUNDARY_LENGTHS)
	.chain(printableOfLength);

/** One position of an otherwise valid string swapped for a hostile character. */
const boundaryWithOddChar = fc
	.tuple(boundaryPrintable, oddChar, fc.nat())
	.map(([text, odd, index]) => {
		if (text.length === 0) return odd;
		const at = index % text.length;
		return `${text.slice(0, at)}${odd}${text.slice(at + 1)}`;
	});

const mutatedSentinel = fc
	.tuple(fc.constantFrom("prepend", "append", "drop"), anyChar)
	.map(([how, char]) =>
		how === "prepend"
			? char + MISSING_API_KEY_PLACEHOLDER
			: how === "append"
				? MISSING_API_KEY_PLACEHOLDER + char
				: MISSING_API_KEY_PLACEHOLDER.slice(1),
	);

const headerValue = fc.oneof(
	boundaryPrintable,
	boundaryWithOddChar,
	fc.constant(MISSING_API_KEY_PLACEHOLDER),
	mutatedSentinel,
	fc.string({ unit: "binary", maxLength: 40 }),
	fc.string({ unit: anyChar, minLength: 16, maxLength: 30 }),
);

/** Independent oracle for the header validator: no code shared with the parser. */
function referenceAcceptsKey(value: string): boolean {
	if (value === "__PORTKEY_API_KEY_NOT_CONFIGURED__") return false;
	if (value.length < 16 || value.length > 512) return false;
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code < 0x21 || code > 0x7e) return false;
	}
	return true;
}

/** True when `text` has a proper prefix that is also its suffix. */
function hasBorder(text: string): boolean {
	for (let length = 1; length < text.length; length += 1) {
		if (text.slice(0, length) === text.slice(text.length - length)) {
			return true;
		}
	}
	return false;
}

/**
 * A key the scrub can be judged against by position: no "REDACTED" in it, so
 * a replacement can't help spell it, and no border, so two occurrences can't
 * overlap and a planted copy can't start early inside its neighbour.
 */
const callerKey = fc
	.string({ unit: printableChar, minLength: 16, maxLength: 48 })
	.filter(
		(key) =>
			!key.includes("REDACTED") &&
			key !== MISSING_API_KEY_PLACEHOLDER &&
			!hasBorder(key),
	);

function escapedSpelling(value: string): string {
	return JSON.stringify(value).slice(1, -1);
}

function mentions(node: unknown, value: string): boolean {
	const text = JSON.stringify(node) ?? "";
	return text.includes(value) || text.includes(escapedSpelling(value));
}

/** Put `insertion` into `text` at each position, all measured on the original. */
function insertAt(
	text: string,
	positions: readonly number[],
	insertion: string,
): string {
	let result = "";
	let previous = 0;
	for (const position of [...positions].sort((a, b) => a - b)) {
		result += text.slice(previous, position) + insertion;
		previous = position;
	}
	return result + text.slice(previous);
}

/**
 * Walks a payload making the same choices from the same `picks` whatever it
 * inserts, so planting the key and planting "[REDACTED]" give a payload and
 * the exact result scrubbing it should produce.
 */
function plant(
	node: unknown,
	insertion: string,
	picks: readonly number[],
	cursor: { index: number },
): unknown {
	const next = (): number => {
		const value = picks[cursor.index % picks.length] as number;
		cursor.index += 1;
		return value;
	};
	const positionsIn = (text: string, limit: number): number[] =>
		Array.from({ length: next() % limit }, () => next() % (text.length + 1));
	const plantInto = (text: string): string =>
		insertAt(text, positionsIn(text, 4), insertion);

	if (typeof node === "string") {
		return plantInto(node);
	}
	if (Array.isArray(node)) {
		const items = node.map((item) => plant(item, insertion, picks, cursor));
		if (next() % 5 === 0) {
			items.splice(next() % (items.length + 1), 0, insertion);
		}
		return items;
	}
	if (typeof node === "object" && node !== null) {
		const entries = Object.entries(node);
		// Decide on the key plan against the expected names so both calls agree.
		const plans = entries.map(([name]) => {
			const positions = positionsIn(name, 3);
			return { positions, probe: insertAt(name, positions, REDACTED_VALUE) };
		});
		const unique =
			new Set(plans.map((plan) => plan.probe)).size === entries.length;
		return Object.fromEntries(
			entries.map(([name, inner], position) => {
				const planted = unique
					? insertAt(
							name,
							(plans[position] as { positions: number[] }).positions,
							insertion,
						)
					: name;
				return [planted, plant(inner, insertion, picks, cursor)];
			}),
		);
	}
	return node;
}

const picksArb = fc.array(fc.nat({ max: 10_000 }), {
	minLength: 8,
	maxLength: 64,
});
const payloadArb = fc.jsonValue({ maxDepth: 4 });

/** Wrap a payload so the key is always present as a name and as a value. */
function withGuaranteedKey(payload: unknown, insertion: string): unknown {
	return { top: payload, [`name-${insertion}`]: `value-${insertion}` };
}

function plantedPair(
	key: string,
	base: unknown,
	picks: readonly number[],
): { planted: unknown; expected: unknown } {
	return {
		planted: withGuaranteedKey(plant(base, key, picks, { index: 0 }), key),
		expected: withGuaranteedKey(
			plant(base, REDACTED_VALUE, picks, { index: 0 }),
			REDACTED_VALUE,
		),
	};
}

function successResult(data: unknown, isError?: boolean): CallToolResult {
	const envelope = { ok: true, data };
	return {
		content: [{ type: "text", text: JSON.stringify(envelope) }],
		structuredContent: envelope,
		_meta: { source: "property-test" },
		...(isError === undefined ? {} : { isError }),
	};
}

function errorResult(message: string, details: unknown): CallToolResult {
	const envelope = { ok: false, error: { message, details } };
	return {
		content: [{ type: "text", text: JSON.stringify(envelope) }],
		structuredContent: envelope,
		isError: true,
	};
}

// ---------------------------------------------------------------------------
// Validator
// ---------------------------------------------------------------------------

describe("caller key header validator", () => {
	it("accepts a string exactly when the reference predicate does", () => {
		let accepted = 0;
		let rejected = 0;
		fc.assert(
			fc.property(headerValue, (value) => {
				const result = parseCallerKeyHeader(value);
				if (referenceAcceptsKey(value)) {
					accepted += 1;
					assert.deepEqual(result, { status: "valid", key: value });
				} else {
					rejected += 1;
					assert.deepEqual(result, { status: "invalid" });
				}
			}),
		);
		// Guard against a generator that only ever feeds one side of the oracle.
		assert.ok(accepted >= 20, `only ${accepted} accepted values`);
		assert.ok(rejected >= 20, `only ${rejected} rejected values`);
	});

	it("treats an absent header as absent and a repeated one as invalid", () => {
		assert.deepEqual(parseCallerKeyHeader(undefined), { status: "absent" });
		fc.assert(
			fc.property(
				fc.array(boundaryPrintable, { minLength: 0, maxLength: 3 }),
				(values) => {
					assert.deepEqual(parseCallerKeyHeader(values), {
						status: "invalid",
					});
				},
			),
		);
	});
});

// ---------------------------------------------------------------------------
// Scrub
// ---------------------------------------------------------------------------

describe("scrubbing a payload", () => {
	it("removes the key everywhere and keeps everything else", () => {
		fc.assert(
			fc.property(callerKey, payloadArb, picksArb, (key, base, picks) => {
				fc.pre(!mentions(base, key));
				const { planted, expected } = plantedPair(key, base, picks);
				const scrubbed = scrubPayload(planted, [key]);
				assert.ok(
					!mentions(scrubbed, key),
					`key survived in ${JSON.stringify(scrubbed)}`,
				);
				assert.deepStrictEqual(scrubbed, expected);
			}),
		);
	});

	it("keeps a valid envelope with the same content types and the scrubbed payload", () => {
		fc.assert(
			fc.property(
				callerKey,
				payloadArb,
				picksArb,
				fc.boolean(),
				(key, base, picks, failed) => {
					fc.pre(!mentions(base, key));
					const { planted, expected } = plantedPair(key, base, picks);
					const input = failed
						? errorResult(`failed with ${key}`, planted)
						: successResult(planted, false);
					const output = redactResultValues(input, [key]);

					assert.ok(!mentions(output, key), "key survived in the result");
					assert.deepEqual(
						output.content.map((item) => item.type),
						input.content.map((item) => item.type),
					);
					assert.equal(output.isError, input.isError);
					assert.deepEqual(output._meta, input._meta);

					const structured = output.structuredContent as Record<
						string,
						unknown
					>;
					const text = (output.content[0] as { text: string }).text;
					assert.deepStrictEqual(JSON.parse(text), structured);
					if (failed) {
						assert.deepStrictEqual(structured, {
							ok: false,
							error: {
								message: `failed with ${REDACTED_VALUE}`,
								details: expected,
							},
						});
					} else {
						assert.deepStrictEqual(structured, { ok: true, data: expected });
					}
				},
			),
		);
	});

	it("never rewrites an envelope field, whatever value is being scrubbed", () => {
		const envelopeWords = [
			"text",
			"type",
			"ok",
			"data",
			"error",
			"message",
			"details",
			"isError",
			"content",
			"structuredContent",
			"_meta",
		];
		fc.assert(
			fc.property(
				fc.constantFrom(...envelopeWords),
				payloadArb,
				fc.boolean(),
				(word, payload, failed) => {
					const input = failed
						? errorResult("plain message", payload)
						: successResult(payload, false);
					const output = redactResultValues(input, [word]);
					assert.deepEqual(
						output.content.map((item) => item.type),
						["text"],
					);
					assert.equal(output.isError, input.isError);
					assert.deepEqual(output._meta, input._meta);
					const structured = output.structuredContent as Record<
						string,
						unknown
					>;
					assert.equal(structured.ok, !failed);
					assert.ok(failed ? "error" in structured : "data" in structured);
					if (failed) {
						const error = structured.error as Record<string, unknown>;
						assert.equal(typeof error.message, "string");
						assert.ok("details" in error);
					}
					assert.deepStrictEqual(
						JSON.parse((output.content[0] as { text: string }).text),
						structured,
					);
				},
			),
		);
	});

	it("keeps every value when two scrubbed names collide", () => {
		fc.assert(
			fc.property(
				fc.uniqueArray(callerKey, { minLength: 2, maxLength: 4 }),
				fc.array(fc.nat({ max: 99 }), { minLength: 4, maxLength: 4 }),
				fc.boolean(),
				(keys, numbers, literal) => {
					fc.pre(
						keys.every((a) =>
							keys.every((b) => a === b || (!a.includes(b) && !b.includes(a))),
						),
					);
					const payload: Record<string, unknown> = {};
					keys.forEach((key, index) => {
						payload[key] = numbers[index];
					});
					if (literal) payload[REDACTED_VALUE] = "literal";
					const scrubbed = scrubPayload(payload, keys) as Record<
						string,
						unknown
					>;
					const names = Object.keys(scrubbed);
					assert.equal(names.length, Object.keys(payload).length);
					assert.deepEqual(
						Object.values(scrubbed).sort(),
						Object.values(payload).sort(),
					);
					for (const key of keys) {
						assert.ok(!names.includes(key));
					}
					if (literal) assert.equal(scrubbed[REDACTED_VALUE], "literal");
					// Same input, same output, in the same order.
					assert.deepEqual(
						Object.entries(scrubPayload(payload, keys) as object),
						Object.entries(scrubbed),
					);
				},
			),
		);
	});
});

// ---------------------------------------------------------------------------
// Cap
// ---------------------------------------------------------------------------

const RESULT_LIMIT_ENV = "PORTKEY_MAX_TOOL_RESULT_BYTES";
const INHERITED_RESULT_LIMIT = process.env[RESULT_LIMIT_ENV];

type ToolHandler = (args: unknown, extra: unknown) => Promise<CallToolResult>;

function toolWith(
	redactValues: readonly string[],
	payload: unknown,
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
		egressAllowlist: { getEgressAllowlistEntry: async () => payload },
	};
	registerAllTools(server, service as never, { redactValues });
	assert.ok(handler, "get_egress_allowlist_entry was not registered");
	return handler;
}

/** Bytes the response cap counts for a result, measured the way it measures. */
function capBytes(result: CallToolResult): number {
	const first = result.content[0];
	const text = first?.type === "text" ? first.text : "";
	return Buffer.byteLength(JSON.stringify(text)) + Buffer.byteLength(text);
}

describe("the response cap with redaction", () => {
	afterEach(() => {
		if (INHERITED_RESULT_LIMIT === undefined) {
			delete process.env[RESULT_LIMIT_ENV];
		} else {
			process.env[RESULT_LIMIT_ENV] = INHERITED_RESULT_LIMIT;
		}
	});

	const shortValue = fc.string({
		unit: fc.constantFrom("a", "e", "k", "t", "x", "1", "d"),
		minLength: 1,
		maxLength: 3,
	});

	it("returns a result at or under the cap after redaction, or the cap error", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.oneof(callerKey, shortValue),
				payloadArb,
				picksArb,
				fc.integer({ min: 0, max: 160 }),
				async (value, base, picks, ratio) => {
					fc.pre(!mentions(base, value));
					const planted = {
						data: withGuaranteedKey(
							plant(base, value, picks, { index: 0 }),
							value,
						),
					};
					delete process.env[RESULT_LIMIT_ENV];
					const original = await toolWith([], planted)({ id: "e" }, {});
					const baseline = capBytes(original);
					const limit = Math.max(1, Math.floor((baseline * ratio) / 100));
					process.env[RESULT_LIMIT_ENV] = String(limit);

					const result = await toolWith([value], planted)({ id: "e" }, {});
					if (result.isError === true) {
						assert.match(
							(result.content[0] as { text: string }).text,
							new RegExp(`over the ${limit}-byte limit`),
						);
					} else {
						assert.ok(
							capBytes(result) <= limit,
							`returned ${capBytes(result)} bytes against a ${limit}-byte cap`,
						);
						if (value.length >= 16) {
							assert.ok(!mentions(result, value), "key survived");
						}
					}
				},
			),
		);
	});
});

// ---------------------------------------------------------------------------
// Isolation, end to end
// ---------------------------------------------------------------------------

const AUTH_SECRET = "property-caller-key-bearer-secret";
const ENV_KEY = "property-env-key-shared-by-server";
const STUB_BASE = "http://127.0.0.1:9/v1";

const MODERN_META = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientInfo": {
		name: "property-caller-key-test",
		version: "1.0.0",
	},
	"io.modelcontextprotocol/clientCapabilities": {},
};

const MANAGED_ENV_KEYS = [
	"ALLOWED_ORIGINS",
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
	"PORTKEY_TOOL_DOMAINS",
	"RATE_LIMIT_ENABLED",
] as const;

function label(key: string): string {
	return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

describe("isolation through the HTTP app", { concurrency: false }, () => {
	const previousEnv = new Map<string, string | undefined>();
	const realFetch = globalThis.fetch;
	let upstreamKeys: string[] = [];
	let runtime: ReturnType<typeof createHttpAppRuntime>;
	let listener: Server;
	let baseUrl = "";
	let nextId = 1;
	let stderr: string[] = [];

	before(async () => {
		for (const key of MANAGED_ENV_KEYS) {
			previousEnv.set(key, process.env[key]);
			delete process.env[key];
		}
		Object.assign(process.env, {
			ALLOWED_ORIGINS: "http://127.0.0.1",
			MCP_AUTH_MODE: "bearer",
			MCP_AUTH_TOKEN: AUTH_SECRET,
			MCP_HOST: "127.0.0.1",
			MCP_TRANSPORT: "http",
			PORT: "32190",
			RATE_LIMIT_ENABLED: "false",
			PORTKEY_ALLOW_INSECURE_HTTP: "true",
			PORTKEY_ALLOW_PRIVATE_BASE_URL: "true",
			PORTKEY_API_KEY: ENV_KEY,
			PORTKEY_BASE_URL: STUB_BASE,
			PORTKEY_CALLER_KEYS: "true",
		});
		resetHttpAuthStateForTest();
		await resetSecurityStateForTest();

		// The recording fetch stub stands in for Portkey. Anything else, which is
		// only the test's own calls into the app, goes to the real fetch.
		globalThis.fetch = (async (
			input: Parameters<typeof fetch>[0],
			init?: Parameters<typeof fetch>[1],
		) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url;
			if (!url.startsWith(STUB_BASE)) {
				return realFetch(input, init);
			}
			const key = new Headers(init?.headers).get("x-portkey-api-key") ?? "";
			upstreamKeys.push(key);
			await new Promise((resolve) => setTimeout(resolve, Math.random() * 6));
			return new Response(
				JSON.stringify({
					total: 1,
					object: "list",
					data: [
						{
							id: "w1",
							name: `ws-${key}-${label(key)}`,
							slug: "w1",
							description: null,
							created_at: "2026-01-01T00:00:00Z",
							last_updated_at: "2026-01-01T00:00:00Z",
						},
					],
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		runtime = createHttpAppRuntime();
		listener = createHttpServer(runtime.app);
		await new Promise<void>((resolve) =>
			listener.listen(0, "127.0.0.1", resolve),
		);
		const address = listener.address();
		assert.ok(address && typeof address !== "string");
		baseUrl = `http://127.0.0.1:${address.port}`;
	});

	after(async () => {
		globalThis.fetch = realFetch;
		await runtime?.closeHttpApp().catch(() => {});
		await new Promise<void>((resolve) => {
			if (!listener) return resolve();
			listener.closeAllConnections();
			listener.close(() => resolve());
		});
		for (const [key, value] of previousEnv) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		resetHttpAuthStateForTest();
		await resetSecurityStateForTest();
	});

	afterEach(() => {
		mock.restoreAll();
	});

	async function callTool(callerKey: string | undefined): Promise<string> {
		const headers: Record<string, string> = {
			accept: "application/json, text/event-stream",
			"content-type": "application/json",
			"mcp-protocol-version": "2026-07-28",
			"mcp-method": "tools/call",
			"mcp-name": "list_workspaces",
			authorization: `Bearer ${AUTH_SECRET}`,
		};
		if (callerKey !== undefined) {
			headers[CALLER_KEY_HEADER] = callerKey;
		}
		const response = await realFetch(`${baseUrl}/mcp`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: nextId++,
				method: "tools/call",
				params: { name: "list_workspaces", arguments: {}, _meta: MODERN_META },
			}),
			signal: AbortSignal.timeout(10_000),
		});
		return response.text();
	}

	// Distinct keys that don't occur inside each other or in the server's own
	// text, so a hit in a response or log can only be a leak.
	const requestKeys = fc
		.array(
			fc.option(
				fc.string({ unit: printableChar, minLength: 16, maxLength: 40 }),
				{ nil: undefined },
			),
			{ minLength: 2, maxLength: 6 },
		)
		.map((bodies) =>
			bodies.map((body, index) =>
				body === undefined ? undefined : `${body}~${index}`,
			),
		);

	it("sends each concurrent request only its own key and leaks no other", async () => {
		await fc.assert(
			fc.asyncProperty(requestKeys, async (keys) => {
				const present = keys.filter((key): key is string => key !== undefined);
				fc.pre(
					present.every((a) =>
						[...present, ENV_KEY, "ws-", "total", "[REDACTED]"].every(
							(b) => a === b || (!a.includes(b) && !b.includes(a)),
						),
					),
				);
				upstreamKeys = [];
				stderr = [];
				const spy = mock.method(process.stderr, "write", ((chunk: unknown) => {
					stderr.push(typeof chunk === "string" ? chunk : String(chunk));
					return true;
				}) as typeof process.stderr.write);
				let replies: string[];
				try {
					replies = await Promise.all(keys.map((key) => callTool(key)));
					await new Promise((resolve) => setTimeout(resolve, 5));
				} finally {
					spy.mock.restore();
				}

				const expected = keys.map((key) => key ?? ENV_KEY);
				assert.deepEqual([...upstreamKeys].sort(), [...expected].sort());
				const logs = stderr.join("");
				replies.forEach((reply, index) => {
					const own = expected[index] as string;
					assert.ok(
						reply.includes(label(own)),
						`request ${index} did not reach upstream with its own key: ${reply}`,
					);
					for (const key of present) {
						assert.ok(!reply.includes(key), `response ${index} leaked a key`);
					}
				});
				for (const key of present) {
					assert.ok(!logs.includes(key), "a log line leaked a caller key");
				}
			}),
			{ numRuns: ISOLATION_RUNS },
		);
	});
});

// ---------------------------------------------------------------------------
// Flag
// ---------------------------------------------------------------------------

describe("the strict boolean flag parser", () => {
	const caseMask = fc.array(fc.boolean(), { minLength: 1, maxLength: 8 });
	const spacing = fc.string({
		unit: fc.constantFrom(" ", "\t", "\n", "\r"),
		maxLength: 3,
	});

	function applyCase(text: string, mask: readonly boolean[]): string {
		return [...text]
			.map((char, index) =>
				mask[index % mask.length] ? char.toUpperCase() : char,
			)
			.join("");
	}

	/** Independent oracle: ASCII case folding and a whitespace-only blank. */
	function reference(raw: string): boolean | "throws" {
		const folded = raw
			.replace(/^\s+|\s+$/g, "")
			.replace(/[A-Z]/g, (char) => char.toLowerCase());
		if (folded === "") return false;
		if (folded === "true" || folded === "1") return true;
		if (folded === "false" || folded === "0") return false;
		return "throws";
	}

	const parsers: Array<
		[string, (raw: string | undefined) => boolean | "required"]
	> = [
		["PORTKEY_CALLER_KEYS", parseCallerKeysFlag],
		["PORTKEY_READ_ONLY", parseReadOnlyMode],
	];

	for (const [name, parse] of parsers) {
		it(`${name} accepts exactly the documented values, case-insensitive and trimmed`, () => {
			fc.assert(
				fc.property(
					fc.constantFrom("true", "false", "1", "0"),
					caseMask,
					spacing,
					spacing,
					(word, mask, before, after) => {
						const raw = `${before}${applyCase(word, mask)}${after}`;
						assert.equal(parse(raw), word === "true" || word === "1", raw);
					},
				),
			);
			assert.equal(parse(""), false);
		});

		it(`${name} throws on everything else, naming its own variable`, () => {
			let threw = 0;
			fc.assert(
				fc.property(
					fc.oneof(
						fc.string({ unit: "binary", maxLength: 12 }),
						fc.string({ unit: anyChar, maxLength: 8 }),
						fc.constantFrom(
							"yes",
							"no",
							"on",
							"off",
							"2",
							"-1",
							"truee",
							"t",
							"y",
							"enabled",
							"True1",
							"tru e",
						),
					),
					(raw) => {
						const expected = reference(raw);
						if (expected === "throws") {
							threw += 1;
							assert.throws(
								() => parse(raw),
								(error: unknown) =>
									error instanceof Error &&
									error.message.startsWith(`Invalid ${name} value`),
								JSON.stringify(raw),
							);
						} else {
							assert.equal(parse(raw), expected, JSON.stringify(raw));
						}
					},
				),
			);
			assert.ok(threw >= 20, `only ${threw} rejected values`);
		});
	}
});
