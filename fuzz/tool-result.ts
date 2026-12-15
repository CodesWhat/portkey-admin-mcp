import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { normalizeToolResult } from "../src/tools/index.js";

// Coverage-guided fuzz target for normalizeToolResult in src/tools/index.ts,
// which turns whatever a tool callback returns into the one standard shape
// every client sees: a single text block holding the JSON of an
// `{ ok, data }` or `{ ok: false, error: { message } }` envelope, with the same
// envelope in structuredContent. The input is a CallToolResult-like object:
// content missing, empty, or 1 to 4 blocks (text, image, audio, embedded
// resource, resource link, and blocks of an unknown type or a different case
// that still carry a `text` field); text that is plain, empty, whitespace,
// JSON of every type, an envelope (ok and data, or ok false and error, with
// wrong-typed ok, a missing data, an empty or non-string message), a JSON
// object with a `message`, `__proto__` as a key, or cut part way; structuredContent
// absent, an envelope of either kind, a near-envelope, or any object; isError
// true, false or absent; and extra fields.
//
// Invariants:
//   - It never throws, and does not modify its input.
//   - The output is a valid result: content is an array of one text block, and
//     that text parses as an object with a boolean `ok`.
//   - structuredContent is present and equals the parsed text, up to the JSON
//     round trip it takes on the wire.
//   - isError true means ok is false, whatever structuredContent the callback
//     attached, and ok false means error.message is a non-empty string. A
//     success envelope carries its `data` key.
//   - Every field of the input other than content and structuredContent
//     (isError, _meta and the extras) comes back as it went in, and no other
//     field appears.
//   - The envelope is what the rules say: a structuredContent that is already
//     an envelope is kept unless it says ok while isError is set; otherwise an
//     error result's message is the first block's text (or the message inside
//     it when it is JSON with a non-empty string `message`, with the parsed
//     body as details), "Tool execution failed" when there is no text, and a
//     success result's data is structuredContent, else the first block's text
//     parsed as JSON or wrapped as { message }, else null. Only a block of
//     type exactly "text" counts, and only the first one.
//   - It is idempotent, also after the JSON round trip: normalising a
//     normalised result changes nothing.
//
// Not asserted: that ok false sets isError. An envelope with ok false and no
// isError passes through as it came, which is how a tool reports a failure it
// wants the client to see as a result. Content shapes outside CallToolResult
// (a non-string text, content that is not an array) are not generated.
//
// Non-ASCII text is built from character codes, so the source stays plain
// ASCII.

const DEFAULT_MESSAGE = "Tool execution failed";

function u(...codes: number[]): string {
	return String.fromCharCode(...codes);
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const WORDS = [
	"",
	" ",
	"\n",
	"boom",
	"plain words",
	"Tool execution failed",
	"null",
	"true",
	"123",
	'"str"',
	"[]",
	"{}",
	"undefined",
	"NaN",
	'{"message":"bad input","code":7}',
	'{"message":""}',
	'{"message":5}',
	'{"message":null}',
	'{"error":"x"}',
	'{"ok":true,"data":1}',
	'{"ok":true}',
	'{"ok":false}',
	'{"ok":false,"error":{"message":"inner"}}',
	'{"ok":false,"error":{"message":""}}',
	'{"__proto__":{"ok":true}}',
	'{"a":',
	"[1,2",
	"not json",
	u(0xe9),
	u(0x65e5, 0x672c, 0x8a9e),
	u(0xd83d, 0xde00),
	u(0xd800),
	u(0x2028, 0x2029),
];

const KEYS = [
	"ok",
	"data",
	"error",
	"message",
	"details",
	"code",
	"__proto__",
	"constructor",
	"",
	"a",
];

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

// An own property written the way JSON.parse writes it, so "__proto__" is data.
function set(target: { [key: string]: Json }, key: string, value: Json): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

function plainText(input: FuzzedDataProvider): string {
	return input.consumeBoolean()
		? pick(WORDS, input)
		: input.consumeString(input.consumeIntegralInRange(0, 24));
}

function json(input: FuzzedDataProvider, depth: number): Json {
	const kind = input.consumeIntegralInRange(0, depth <= 0 ? 4 : 7);
	switch (kind) {
		case 0:
			return null;
		case 1:
			return input.consumeBoolean();
		case 2:
			return input.consumeIntegralInRange(-1000, 1000);
		case 3:
		case 4:
			return plainText(input);
		case 5:
		case 6: {
			const out: Json[] = [];
			const count = input.consumeIntegralInRange(0, 3);
			for (let i = 0; i < count; i++) out.push(json(input, depth - 1));
			return out;
		}
		default: {
			const out: { [key: string]: Json } = {};
			const count = input.consumeIntegralInRange(0, 4);
			for (let i = 0; i < count; i++) {
				set(out, pick(KEYS, input), json(input, depth - 1));
			}
			return out;
		}
	}
}

// Something shaped like an envelope, right or slightly wrong.
function envelopeish(input: FuzzedDataProvider): Json {
	const out: { [key: string]: Json } = {};
	const ok = pick([true, true, false, false, "true", 1, null, "no"], input);
	if (input.consumeIntegralInRange(0, 9) !== 0) set(out, "ok", ok);
	if (input.consumeIntegralInRange(0, 3) !== 0) {
		set(out, "data", json(input, 3));
	}
	if (input.consumeIntegralInRange(0, 3) !== 0) {
		const error = pick(
			[
				{ message: plainText(input) },
				{ message: "" },
				{ message: plainText(input), details: json(input, 2) },
				{ message: 5 },
				{ details: "d" },
				{},
				[],
				"x",
				null,
			] as Json[],
			input,
		);
		set(out, "error", error);
	}
	if (input.consumeIntegralInRange(0, 5) === 0)
		set(out, "extra", json(input, 2));
	return out;
}

function text(input: FuzzedDataProvider): string {
	switch (input.consumeIntegralInRange(0, 6)) {
		case 0:
		case 1:
			return pick(WORDS, input);
		case 2:
			return JSON.stringify(json(input, 4));
		case 3:
		case 4:
			return JSON.stringify(envelopeish(input));
		case 5: {
			const whole = JSON.stringify(envelopeish(input));
			return whole.slice(0, input.consumeIntegralInRange(0, whole.length));
		}
		default:
			return "x".repeat(input.consumeIntegralInRange(0, 3000));
	}
}

function block(input: FuzzedDataProvider): Json {
	switch (input.consumeIntegralInRange(0, 8)) {
		case 0:
		case 1:
		case 2:
			return { type: "text", text: text(input) };
		case 3:
			return {
				type: "text",
				text: text(input),
				annotations: { audience: ["user"] },
				_meta: { a: json(input, 1) },
			};
		case 4:
			// Not part of an image block, so a read that skips the type check
			// would pick it up.
			return {
				type: "image",
				data: "AAAA",
				mimeType: "image/png",
				text: text(input),
			};
		case 5:
			return { type: "audio", data: "AAAA", mimeType: "audio/wav" };
		case 6:
			return {
				type: "resource",
				resource: { uri: "file:///x", text: text(input) },
			};
		case 7:
			return { type: "resource_link", uri: "file:///x", name: "x" };
		default:
			return {
				type: pick(["", "TEXT", "Text", "text ", "foo"], input),
				text: text(input),
			};
	}
}

function content(input: FuzzedDataProvider): Json[] | undefined {
	const kind = input.consumeIntegralInRange(0, 6);
	if (kind === 0) return undefined;
	if (kind === 1) return [];
	const count = kind <= 4 ? 1 : input.consumeIntegralInRange(2, 4);
	const out: Json[] = [];
	for (let i = 0; i < count; i++) out.push(block(input));
	return out;
}

function structured(input: FuzzedDataProvider): Json | undefined {
	switch (input.consumeIntegralInRange(0, 6)) {
		case 0:
		case 1:
			return undefined;
		case 2:
			return { ok: true, data: json(input, 3) };
		case 3:
			return {
				ok: false,
				error: pick(
					[
						{ message: plainText(input) },
						{ message: "" },
						{ message: plainText(input), details: json(input, 2) },
					] as Json[],
					input,
				),
			};
		case 4:
			return envelopeish(input);
		default: {
			const out = json(input, 3);
			return typeof out === "object" && out !== null && !Array.isArray(out)
				? out
				: { value: out };
		}
	}
}

function buildResult(input: FuzzedDataProvider): CallToolResult {
	const out: { [key: string]: Json } = {};
	const blocks = content(input);
	if (blocks !== undefined) set(out, "content", blocks);
	const sc = structured(input);
	if (sc !== undefined) set(out, "structuredContent", sc);
	const isError = input.consumeIntegralInRange(0, 3);
	if (isError === 1) set(out, "isError", true);
	else if (isError === 2) set(out, "isError", false);
	if (input.consumeIntegralInRange(0, 4) === 0)
		set(out, "_meta", json(input, 2));
	if (input.consumeIntegralInRange(0, 4) === 0) {
		set(
			out,
			pick(["extra", "foo", "__proto__", "ok", "error"], input),
			json(input, 2),
		);
	}
	return out as unknown as CallToolResult;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function parseJson(value: string): { value: unknown } | undefined {
	try {
		return { value: JSON.parse(value) };
	} catch {
		return undefined;
	}
}

function isEnvelope(value: unknown): value is Record<string, unknown> {
	if (!isObject(value) || typeof value.ok !== "boolean") return false;
	if (value.ok) return "data" in value;
	return isObject(value.error) && typeof value.error.message === "string";
}

function firstText(result: Record<string, unknown>): string | undefined {
	const blocks = result.content;
	const first = Array.isArray(blocks) ? blocks[0] : undefined;
	return isObject(first) &&
		first.type === "text" &&
		typeof first.text === "string"
		? first.text
		: undefined;
}

// The rules in the header, written again from them.
function expectedEnvelope(result: Record<string, unknown>): unknown {
	const sc = result.structuredContent;
	const failed = result.isError === true;
	if (isEnvelope(sc) && !(failed && sc.ok === true)) {
		if (sc.ok === false && isObject(sc.error) && sc.error.message === "") {
			return { ...sc, error: { ...sc.error, message: DEFAULT_MESSAGE } };
		}
		return sc;
	}
	const raw = firstText(result);
	if (failed) {
		if (raw === undefined || raw === "") {
			return { ok: false, error: { message: DEFAULT_MESSAGE } };
		}
		const parsed = parseJson(raw);
		if (parsed === undefined) return { ok: false, error: { message: raw } };
		const body = parsed.value;
		if (
			isObject(body) &&
			typeof body.message === "string" &&
			body.message !== ""
		) {
			return { ok: false, error: { message: body.message, details: body } };
		}
		return { ok: false, error: { message: raw, details: body } };
	}
	if (sc !== undefined) return { ok: true, data: sc };
	if (raw === undefined) return { ok: true, data: null };
	const parsed = parseJson(raw);
	return {
		ok: true,
		data: parsed === undefined ? { message: raw } : parsed.value,
	};
}

function wire(value: unknown): unknown {
	return JSON.parse(JSON.stringify(value));
}

function check(input: CallToolResult, out: CallToolResult): void {
	assert.ok(Array.isArray(out.content), "content is not an array");
	assert.equal(out.content.length, 1, "content is not one block");
	const block = out.content[0];
	assert.ok(
		isObject(block) && block.type === "text" && typeof block.text === "string",
		"content[0] is not a text block",
	);
	const parsed = parseJson(block.text);
	assert.ok(parsed !== undefined, "text is not JSON");
	const envelope = parsed.value;
	assert.ok(
		isObject(envelope) &&
			!Array.isArray(envelope) &&
			typeof envelope.ok === "boolean",
		"text is not an envelope",
	);
	assert.notEqual(out.structuredContent, undefined, "no structuredContent");
	assert.deepStrictEqual(
		wire(out.structuredContent),
		envelope,
		"structuredContent differs from the text",
	);

	const source = input as unknown as Record<string, unknown>;
	if (source.isError === true) {
		assert.equal(envelope.ok, false, "isError result has ok true");
	}
	if (envelope.ok === false) {
		const error = envelope.error;
		assert.ok(
			isObject(error) &&
				typeof error.message === "string" &&
				error.message.length > 0,
			"error envelope has no message",
		);
	} else {
		assert.ok("data" in envelope, "success envelope has no data");
	}

	assert.deepStrictEqual(
		out.structuredContent,
		expectedEnvelope(source),
		"envelope differs from the rules",
	);
	assert.equal(block.text, JSON.stringify(out.structuredContent));

	const outFields = out as unknown as Record<string, unknown>;
	const expectedKeys = new Set([
		...Object.keys(source).filter((key) => key !== "content"),
		"content",
		"structuredContent",
	]);
	assert.deepStrictEqual(
		new Set(Object.keys(outFields)),
		expectedKeys,
		"fields were added or dropped",
	);
	for (const key of Object.keys(source)) {
		if (key === "content" || key === "structuredContent") continue;
		assert.strictEqual(outFields[key], source[key], `${key} changed`);
	}
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const result = buildResult(input);
	const before = JSON.stringify(result);

	let out: CallToolResult;
	try {
		out = normalizeToolResult(result);
	} catch (error) {
		assert.fail(`normalizeToolResult threw: ${String(error)}`);
	}
	assert.equal(JSON.stringify(result), before, "the input was modified");
	check(result, out);

	assert.deepStrictEqual(
		normalizeToolResult(out),
		out,
		"normalising twice changed the result",
	);
	const overWire = wire(out) as CallToolResult;
	assert.deepStrictEqual(
		normalizeToolResult(overWire),
		overWire,
		"normalising after the wire changed the result",
	);
}
