import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { PortkeyService } from "../src/services/index.js";
import { registerAllTools } from "../src/tools/index.js";

// Coverage-guided fuzz target for the tool wrapper in src/tools/index.ts
// (wrapToolCallback), which every registered tool goes through. All the tools
// are registered once, at module load, on a recording server that keeps each
// handler as the wrapper built it, with a real PortkeyService whose global
// fetch is stubbed to answer every request with a small JSON success, so no
// run touches the network. A run picks a tool by index and calls its handler
// with a fuzzed argument object: keys that are sometimes the tool's own input
// fields (read from its schema shape), sometimes common Portkey field names,
// sometimes odd (an own "__proto__", an empty string) or random; values of
// every JSON type, nested a few levels, with long strings and with the
// operator's API key in the raw, percent-encoded and lowercase-percent-encoded
// spellings. The recording server skips the schema validation the MCP SDK does
// before calling a handler, so most calls reach service code with arguments
// the schema would have refused, which is what the wrapper has to survive.
//
// Invariants:
//   - The handler never throws or rejects, and always resolves to a result
//     whose content[0] is a text block.
//   - That text parses as a standard envelope: an object with a boolean `ok`.
//     A result with isError set has ok false, and any envelope with ok false
//     is `{ ok: false, error: { message } }` with a non-empty string message.
//   - The serialised result stays under the configured cap
//     (PORTKEY_MAX_TOOL_RESULT_BYTES, set to 8192 here so a long string that
//     comes back in a dry-run or error result reaches the truncation and
//     oversize-error paths) plus a margin for the envelope keys.
//   - PORTKEY_API_KEY, set to a known 32-character value, never appears in the
//     serialised result, raw or percent-encoded in either hex case.
//
// The target is async, so scripts/fuzz.mjs runs it without --sync. The
// wrapper logs every call to stderr, so lines that start with the logger's
// JSON prefix are dropped here and nothing else is. Non-ASCII text is built
// from code points, so the source stays plain ASCII.

const API_KEY = "Zk3/fuzz+Key=value_Q9x8w7v6u5t4s";
const RESULT_CAP = 8192;
const MARGIN = 1024;

assert.equal(API_KEY.length, 32);
process.env.PORTKEY_API_KEY = API_KEY;
process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = String(RESULT_CAP);

const writeStderr = process.stderr.write.bind(process.stderr) as (
	...args: unknown[]
) => boolean;
process.stderr.write = ((chunk: unknown, ...rest: unknown[]) =>
	typeof chunk === "string" && chunk.startsWith('{"timestamp":')
		? true
		: writeStderr(chunk, ...rest)) as typeof process.stderr.write;

globalThis.fetch = (async () =>
	new Response(JSON.stringify({ data: [], total: 0 }), {
		status: 200,
		headers: { "content-type": "application/json" },
	})) as typeof fetch;

type Handler = (args: unknown, extra: unknown) => Promise<CallToolResult>;

interface Tool {
	name: string;
	handler: Handler;
	fields: string[];
}

const TOOLS: Tool[] = [];
const recorder = {
	registerTool(
		name: string,
		config: Record<string, unknown>,
		handler: Handler,
	) {
		const schema = config.inputSchema as { shape?: object } | undefined;
		TOOLS.push({
			name,
			handler,
			fields: Object.keys(schema?.shape ?? {}),
		});
		return {};
	},
} as unknown as McpServer;
registerAllTools(recorder, new PortkeyService(), { redactValues: [API_KEY] });
assert.ok(TOOLS.length > 100, "the catalog registered too few tools");

const KEY_SPELLINGS = [
	API_KEY,
	encodeURIComponent(API_KEY),
	encodeURIComponent(API_KEY).replace(/%[0-9A-F]{2}/g, (hex) =>
		hex.toLowerCase(),
	),
];

function u(...codes: number[]): string {
	return String.fromCodePoint(...codes);
}

const COMMON_KEYS = [
	"workspace_id",
	"page_size",
	"current_page",
	"id",
	"name",
	"config",
	"slug",
	"dry_run",
	"include_bodies",
	"limit",
	"offset",
	"time_of_generation_min",
	"time_of_generation_max",
	"prompt_id",
	"config_id",
	"version",
	"status",
	"description",
	"metadata",
	"role",
	"email",
	"user_id",
	"key",
	"value",
	"template",
	"parameters",
	"checks",
	"actions",
	"targets",
	"strategy",
];

const ODD_KEYS = [
	"__proto__",
	"constructor",
	"toString",
	"hasOwnProperty",
	"",
	" ",
	"a.b",
	"x".repeat(300),
	u(0xe9),
	u(0x65e5, 0x672c),
];

const STRINGS = [
	"",
	" ",
	"x",
	".",
	"..",
	"../x",
	"a/b",
	"%2e%2e",
	"%00",
	"ws-1",
	"3fa85f64-5717-4562-b3fc-2c963f66afa6",
	"true",
	"false",
	"null",
	"asc",
	"2026-12-15T00:00:00Z",
	"last 6 hours",
	'q"b\\s',
	"line\nbreak",
	"\x00\x01\x1f",
	u(0xe9),
	u(0x65e5, 0x672c, 0x8a9e),
	u(0x1f600),
	u(0xd800),
	u(0x2028, 0x2029),
	"https://u:p@example.com/x?k=v",
];

const KEY_WRAPPERS = ["", "Bearer ", "?k=", "/", "x-portkey-api-key: "];

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

function text(input: FuzzedDataProvider): string {
	switch (input.consumeIntegralInRange(0, 5)) {
		case 0:
			return pick(STRINGS, input);
		case 1:
			return input.consumeString(input.consumeIntegralInRange(0, 24));
		case 2: {
			const spelling = pick(KEY_SPELLINGS, input);
			return `${pick(KEY_WRAPPERS, input)}${spelling}${input.consumeString(3)}`;
		}
		case 3:
			return pick(STRINGS, input).repeat(input.consumeIntegralInRange(1, 400));
		case 4:
			return "x".repeat(input.consumeIntegralInRange(100, 12000));
		default:
			return pick(COMMON_KEYS, input);
	}
}

// An own property written the way JSON.parse writes it, so "__proto__" is data.
function set(target: Record<string, Json>, key: string, value: Json): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

function keyFor(input: FuzzedDataProvider, fields: readonly string[]): string {
	switch (input.consumeIntegralInRange(0, 5)) {
		case 0:
		case 1:
		case 2:
			return fields.length > 0 ? pick(fields, input) : pick(COMMON_KEYS, input);
		case 3:
			return pick(COMMON_KEYS, input);
		case 4:
			return pick(ODD_KEYS, input);
		default:
			return input.consumeString(10);
	}
}

class Budget {
	nodes = 0;
}

function json(input: FuzzedDataProvider, depth: number, budget: Budget): Json {
	budget.nodes += 1;
	const kind =
		depth <= 0 || budget.nodes > 40
			? input.consumeIntegralInRange(0, 5)
			: input.consumeIntegralInRange(0, 8);
	switch (kind) {
		case 0:
			return null;
		case 1:
			return input.consumeBoolean();
		case 2:
			return input.consumeIntegralInRange(-5, 1200);
		case 3:
			return pick(
				[0, -0, 0.5, 1e21, -1e21, 1.5e300, Number.MAX_SAFE_INTEGER, 2 ** 53],
				input,
			);
		case 4:
		case 5:
			return text(input);
		case 6:
		case 7: {
			const out: Json[] = [];
			const count = input.consumeIntegralInRange(0, 4);
			for (let i = 0; i < count; i++) out.push(json(input, depth - 1, budget));
			return out;
		}
		default: {
			const out: Record<string, Json> = {};
			const count = input.consumeIntegralInRange(0, 4);
			for (let i = 0; i < count; i++) {
				set(out, keyFor(input, []), json(input, depth - 1, budget));
			}
			return out;
		}
	}
}

function argsFor(input: FuzzedDataProvider, tool: Tool): Record<string, Json> {
	const out: Record<string, Json> = {};
	const budget = new Budget();
	const count = input.consumeIntegralInRange(0, 8);
	for (let i = 0; i < count; i++) {
		set(
			out,
			keyFor(input, tool.fields),
			json(input, input.consumeIntegralInRange(0, 4), budget),
		);
	}
	return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function check(name: string, result: unknown): void {
	assert.ok(isRecord(result), `${name} did not resolve to an object`);
	const content = result.content;
	assert.ok(
		Array.isArray(content) && content.length > 0,
		`${name} has no content`,
	);
	const first: unknown = content[0];
	assert.ok(
		isRecord(first) && first.type === "text" && typeof first.text === "string",
		`${name} content[0] is not a text block`,
	);

	const envelope: unknown = JSON.parse(first.text as string);
	assert.ok(
		isRecord(envelope) && typeof envelope.ok === "boolean",
		`${name} text is not an envelope`,
	);
	if (result.isError === true) {
		assert.equal(envelope.ok, false, `${name} isError result has ok true`);
	}
	if (envelope.ok === false) {
		const error = envelope.error;
		assert.ok(
			isRecord(error) &&
				typeof error.message === "string" &&
				error.message.length > 0,
			`${name} error envelope has no message`,
		);
	}

	const serialised = JSON.stringify(result);
	assert.ok(
		Buffer.byteLength(serialised) <= RESULT_CAP + MARGIN,
		`${name} result is ${Buffer.byteLength(serialised)} bytes, over the ${RESULT_CAP}-byte cap`,
	);
	for (const spelling of KEY_SPELLINGS) {
		assert.ok(!serialised.includes(spelling), `${name} leaked the API key`);
	}
}

// A call the stub answers well enough for the tool to succeed, so a wrapper
// that turned every call into an error would not pass.
async function checkKnownGood(): Promise<void> {
	const tool = TOOLS.find((candidate) => candidate.name === "list_workspaces");
	assert.ok(tool, "list_workspaces is not registered");
	const result = await tool.handler({}, {});
	check(tool.name, result);
	assert.notEqual(
		result.isError,
		true,
		"list_workspaces failed on a good call",
	);
}

let verified: Promise<void> | undefined;

export async function fuzz(data: Buffer): Promise<void> {
	verified ??= checkKnownGood();
	await verified;
	const input = new FuzzedDataProvider(data);
	const tool = TOOLS[input.consumeIntegralInRange(0, TOOLS.length - 1)] as Tool;
	const args = argsFor(input, tool);
	let result: CallToolResult;
	try {
		result = await tool.handler(args, {});
	} catch (error) {
		assert.fail(`${tool.name} threw: ${String(error)}`);
	}
	check(tool.name, result);
}
