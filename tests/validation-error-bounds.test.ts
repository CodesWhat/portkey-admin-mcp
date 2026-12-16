/**
 * SR6 S6-9. The SDK validates a tool's input and output outside the wrapped
 * callback, so its error text skipped both the request scrubber and the size
 * cap. These tests drive a real server in full and discover mode and check
 * what the client gets back.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer, ProtocolError } from "@modelcontextprotocol/server";
import { createMcpServer } from "../src/lib/mcp-server.js";
import {
	guardValidationErrors,
	MAX_VALIDATION_ERROR_CHARS,
	MAX_VALIDATION_ISSUES,
} from "../src/lib/validation-errors.js";

const ORIGINAL_ENV = { ...process.env };
const OPERATOR_KEY = "pk-sr6b-operator-key-value-0123456789";
const ROW_COUNT = 5000;
const MAX_ERROR_CHARS = 4000;

let originalFetch: typeof globalThis.fetch;
let upstreamBody: unknown;

beforeEach(() => {
	process.env = { ...ORIGINAL_ENV };
	process.env.PORTKEY_API_KEY = OPERATOR_KEY;
	delete process.env.PORTKEY_TOOL_DOMAINS;
	originalFetch = globalThis.fetch;
	globalThis.fetch = (async () =>
		new Response(JSON.stringify(upstreamBody), {
			status: 200,
			headers: { "content-type": "application/json" },
		})) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
	process.env = { ...ORIGINAL_ENV };
});

type Mode = "full" | "discover";

async function callTool(
	mode: Mode,
	name: string,
	args: Record<string, unknown>,
): Promise<{ isError?: boolean; text: string }> {
	process.env.PORTKEY_TOOL_MODE = mode;
	const { server } = createMcpServer({ toolDomains: ["secret-references"] });
	const client = new Client({ name: "sr6b-test", version: "1.0.0" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		const request =
			mode === "full"
				? { name, arguments: args }
				: { name: "call_tool", arguments: { name, arguments: args } };
		// A definition with no outputSchema keeps the client from re-checking
		// structuredContent, so only the server's own validation is in play.
		const result = (await client.callTool(request, {
			toolDefinition: { name: request.name, inputSchema: { type: "object" } },
		})) as {
			isError?: boolean;
			content: Array<{ type: string; text?: string }>;
		};
		return {
			isError: result.isError,
			text: result.content.map((item) => item.text ?? "").join("\n"),
		};
	} finally {
		await Promise.allSettled([client.close(), server.close()]);
	}
}

describe("validation hooks the guard depends on", () => {
	it("exist on McpServer.prototype", () => {
		const prototype = McpServer.prototype as unknown as Record<string, unknown>;
		assert.equal(typeof prototype.validateToolInput, "function");
		assert.equal(typeof prototype.validateToolOutput, "function");
	});

	it("throws at registration when the SDK no longer has one", () => {
		for (const name of ["validateToolInput", "validateToolOutput"]) {
			const server = Object.create(McpServer.prototype) as McpServer;
			Object.defineProperty(server, name, { value: undefined });
			assert.throws(
				() => guardValidationErrors(server),
				new RegExp(`no ${name} method`),
			);
		}
	});

	it("leaves a plain recording stub alone", () => {
		assert.doesNotThrow(() => guardValidationErrors({} as McpServer));
	});
});

describe("two callers with their own keys", () => {
	it("each scrubs only its own key", async () => {
		const keyA = "pk-sr6b-caller-a-key-value-0123456789";
		const keyB = "pk-sr6b-caller-b-key-value-9876543210";
		process.env.PORTKEY_TOOL_MODE = "full";
		const call = async (portkeyApiKey: string) => {
			const { server } = createMcpServer({
				toolDomains: ["secret-references"],
				portkeyApiKey,
			});
			const client = new Client({ name: "sr6b-test", version: "1.0.0" });
			const [clientTransport, serverTransport] =
				InMemoryTransport.createLinkedPair();
			try {
				await server.connect(serverTransport);
				await client.connect(clientTransport);
				const result = (await client.callTool({
					name: "list_secret_references",
					arguments: { tags: { [keyA]: 1, [keyB]: 1 } },
				})) as { content: Array<{ text?: string }> };
				return result.content.map((item) => item.text ?? "").join("\n");
			} finally {
				await Promise.allSettled([client.close(), server.close()]);
			}
		};
		const forA = await call(keyA);
		const forB = await call(keyB);
		assert.ok(!forA.includes(keyA), forA);
		assert.ok(forA.includes(keyB), forA);
		assert.ok(!forB.includes(keyB), forB);
		assert.ok(forB.includes(keyA), forB);
	});
});

for (const mode of ["full", "discover"] as const) {
	describe(`validation errors in ${mode} mode`, () => {
		it("bounds the error for a large invalid output", async () => {
			upstreamBody = {
				total: ROW_COUNT,
				object: "list",
				data: Array.from({ length: ROW_COUNT }, () => ({})),
			};
			const result = await callTool(mode, "list_secret_references", {});
			assert.equal(result.isError, true);
			assert.ok(
				result.text.length <= MAX_ERROR_CHARS,
				`${result.text.length} characters`,
			);
			assert.match(result.text, /\+\d+ more/);
			assert.match(result.text, /Output validation error/);
		});

		it("scrubs the key from an input validation error", async () => {
			const result = await callTool(mode, "list_secret_references", {
				tags: { [OPERATOR_KEY]: 1 },
			});
			assert.equal(result.isError, true);
			assert.match(result.text, /Input validation error/);
			assert.ok(!result.text.includes(OPERATOR_KEY), result.text);
			assert.ok(result.text.includes("[REDACTED]"), result.text);
		});

		it("keeps a short input validation error whole", async () => {
			const result = await callTool(mode, "list_secret_references", {
				page_size: "many",
			});
			assert.equal(result.isError, true);
			assert.match(result.text, /Input validation error/);
			assert.doesNotMatch(result.text, /\+\d+ more/);
		});
	});
}

// MT43: the guard driven directly, with a stub validator that throws a chosen
// error, so the issue list, the clip and the schema checks are each pinned.
//
// Equivalent mutants (stryker, validation-errors.ts, MT43), none killable. Each
// was patched into a /tmp copy and probed against the original.
//   55:3 ConditionalExpression -> true. A schema whose "~standard" has no
//     validate function then reaches the call inside issuesOf's try, which
//     throws and returns [], the same as the guard returning [] first.
//   64:6 ConditionalExpression -> false. Same: a non-standard schema falls
//     through to the try, where reading or calling ~standard.validate throws
//     and the catch returns [].
//   64:40, 69:27 and 71:10 ArrayDeclaration -> ["Stryker was here"]. Each
//     makes issuesOf report one issue instead of none, and one issue is never
//     over MAX_VALIDATION_ISSUES, so boundMessage leaves the message alone
//     either way.
//   163:6 ConditionalExpression -> false. The loop above it already threw for
//     any validator that isn't a function, so `original` always is one here.
//   99:6 EqualityOperator -> `at > 0`. The message has to start with "Input"
//     or "Output" for the next test, so the marker "tool <name>: " can't sit at
//     index 0.
const NAME = "get_thing";
const PREFIX = `Input validation error: Invalid arguments for tool ${NAME}: `;

interface StubIssue {
	message: string;
	path?: ReadonlyArray<PropertyKey | { key: PropertyKey }>;
}

function schemaOf(issues: readonly StubIssue[]): unknown {
	return { "~standard": { validate: async () => ({ issues }) } };
}

function manyIssues(count: number): StubIssue[] {
	return Array.from({ length: count }, (_, index) => ({
		message: `m${index}`,
		path: [`p${index}`],
	}));
}

async function guarded(options: {
	message: string;
	schema?: unknown;
	output?: boolean;
	redactValues?: readonly string[];
	received?: unknown[];
}): Promise<string> {
	const server = Object.create(McpServer.prototype) as McpServer;
	const target = server as unknown as Record<string, unknown>;
	const throwing = async () => {
		throw new ProtocolError(-32602, options.message);
	};
	target.validateToolInput = throwing;
	target.validateToolOutput = throwing;
	if (options.redactValues === undefined) guardValidationErrors(server);
	else guardValidationErrors(server, options.redactValues);
	const schema = options.schema;
	const run = options.output
		? (target.validateToolOutput as (...args: unknown[]) => Promise<unknown>)(
				{ outputSchema: schema },
				{ structuredContent: { sc: 1 } },
				NAME,
			)
		: (target.validateToolInput as (...args: unknown[]) => Promise<unknown>)(
				{ inputSchema: schema },
				undefined,
				NAME,
			);
	try {
		await run;
	} catch (error) {
		assert.ok(error instanceof ProtocolError);
		return error.message;
	}
	throw new Error("expected the guard to throw");
}

describe("MT43 the issue list", () => {
	it("shows the first issues formatted as the SDK does, then the count", async () => {
		const issues: StubIssue[] = [
			{ message: "m0", path: ["a", 0, { key: "b" }] },
			{ message: "m1" },
			{ message: "m2", path: [] },
			...manyIssues(25).slice(3),
		];
		const shown = [
			"a.0.b: m0",
			"m1",
			"m2",
			...manyIssues(25)
				.slice(3, MAX_VALIDATION_ISSUES)
				.map((issue) => `${String(issue.path?.[0])}: ${issue.message}`),
		];
		assert.equal(shown.length, MAX_VALIDATION_ISSUES);
		const message = await guarded({
			message: `${PREFIX}ORIGINAL BODY`,
			schema: schemaOf(issues),
		});
		assert.equal(message, `${PREFIX}${shown.join(", ")}, +5 more`);
	});

	it("leaves exactly the maximum alone and counts one over", async () => {
		const body = `${PREFIX}ORIGINAL BODY`;
		assert.equal(
			await guarded({
				message: body,
				schema: schemaOf(manyIssues(MAX_VALIDATION_ISSUES)),
			}),
			body,
		);
		const over = await guarded({
			message: body,
			schema: schemaOf(manyIssues(MAX_VALIDATION_ISSUES + 1)),
		});
		assert.ok(over.endsWith(", +1 more"), over);
		assert.ok(!over.includes("ORIGINAL BODY"), over);
	});

	it("bounds an output validation error from the output schema", async () => {
		const message = await guarded({
			message: `Output validation error: Invalid structured content for tool ${NAME}: BODY`,
			schema: schemaOf(manyIssues(MAX_VALIDATION_ISSUES + 2)),
			output: true,
		});
		assert.ok(
			message.startsWith(
				`Output validation error: Invalid structured content for tool ${NAME}: p0: m0, `,
			),
			message,
		);
		assert.ok(message.endsWith(", +2 more"), message);
	});

	it("only rewrites a message of the SDK's own shape", async () => {
		const schema = schemaOf(manyIssues(MAX_VALIDATION_ISSUES + 5));
		for (const message of [
			`Input validation error: no marker in this one`,
			`Other error for tool ${NAME}: BODY`,
			`Not the Input validation error: Invalid arguments for tool ${NAME}: BODY`,
		]) {
			assert.equal(await guarded({ message, schema }), message);
		}
	});

	it("keeps the message when the schema can't report issues", async () => {
		const message = `${PREFIX}BODY`;
		const many = manyIssues(MAX_VALIDATION_ISSUES + 5);
		const schemas: unknown[] = [
			undefined,
			null,
			{},
			{ "~standard": undefined },
			{ "~standard": { validate: "not a function" } },
			Object.assign(async () => undefined, schemaOf(many) as object),
			{
				"~standard": {
					validate: async () => {
						throw new Error("validate failed");
					},
				},
			},
			{ "~standard": { validate: async () => ({}) } },
		];
		for (const schema of schemas) {
			assert.equal(await guarded({ message, schema }), message);
		}
	});
});

describe("MT43 the clip", () => {
	const cut = MAX_VALIDATION_ERROR_CHARS;

	it("keeps text up to the limit and cuts one past it", async () => {
		const exact = "x".repeat(cut);
		assert.equal(await guarded({ message: exact }), exact);
		assert.equal(await guarded({ message: "x" }), "x");
		assert.equal(
			await guarded({ message: `${exact}y` }),
			`${"x".repeat(cut)}...`,
		);
	});

	it("drops a high surrogate left at the cut, whichever one it is", async () => {
		const head = "a".repeat(cut - 1);
		for (const high of ["\uD83D", "\uD800", "\uDBFF"]) {
			assert.equal(
				await guarded({ message: `${head}${high}\uDE00bbbb` }),
				`${head}...`,
			);
		}
	});

	it("keeps a character at the cut that isn't a high surrogate", async () => {
		const head = "a".repeat(cut - 1);
		for (const last of [String.fromCharCode(0xd7ff), "\uDC00", "z"]) {
			assert.equal(
				await guarded({ message: `${head}${last}bbbb` }),
				`${head}${last}...`,
			);
		}
	});
});

describe("MT43 the guard's state", () => {
	it("scrubs nothing when no values are given", async () => {
		assert.equal(
			await guarded({ message: "mentions Stryker was here" }),
			"mentions Stryker was here",
		);
	});

	it("wraps a server once, so only the first call's values apply", async () => {
		const server = Object.create(McpServer.prototype) as McpServer;
		const target = server as unknown as Record<string, unknown>;
		target.validateToolInput = async () => {
			throw new ProtocolError(-32602, "has FIRST-VALUE and SECOND-VALUE");
		};
		target.validateToolOutput = target.validateToolInput;
		guardValidationErrors(server, ["FIRST-VALUE"]);
		guardValidationErrors(server, ["SECOND-VALUE"]);
		await assert.rejects(
			(target.validateToolInput as (...args: unknown[]) => Promise<unknown>)(
				{},
				{},
				NAME,
			),
			(error: Error) => {
				assert.equal(error.message, "has [REDACTED] and SECOND-VALUE");
				return true;
			},
		);
	});

	it("rethrows an error that isn't a protocol error as it was", async () => {
		const server = Object.create(McpServer.prototype) as McpServer;
		const target = server as unknown as Record<string, unknown>;
		const failure = new TypeError("not a protocol error");
		target.validateToolInput = async () => {
			throw failure;
		};
		target.validateToolOutput = target.validateToolInput;
		guardValidationErrors(server);
		await assert.rejects(
			(target.validateToolInput as (...args: unknown[]) => Promise<unknown>)(
				{},
				{},
				NAME,
			),
			(error: unknown) => error === failure,
		);
	});
});
