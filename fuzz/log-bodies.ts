import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import { omitLogBodies } from "../src/lib/log-bodies.js";

// Coverage-guided fuzz target for omitLogBodies in src/lib/log-bodies.ts, which
// replaces the request and response bodies of a gateway log (or of every log in
// an array) with `{ omitted: true, bytes }` before the tool result size check.
// The input is a log-shaped record built from the five body carriers plus
// headers, metrics and unknown fields, with JSON bodies of random shape and
// depth, nested arrays up to a few hundred deep, bodies that are absent,
// undefined or null, and cycles in the parts the function never serialises.
//
// Invariants:
//   - It never throws on JSON data, however deep the arrays nest or odd the
//     keys (including an own "__proto__" key).
//   - Anything that is not an array or a plain record comes back as the same
//     value. An array gives an array of the same length whose elements follow
//     the same rules, nested arrays included.
//   - A record gives a new record with the same keys in the same order. A
//     carrier (request, response, finalUntransformedRequest, originalResponse,
//     transformedRequest) that is a record with a body other than undefined
//     becomes a new record with the same keys in the same order, every field
//     but body the same reference, and body `{ omitted: true, bytes }` where
//     bytes is the UTF-8 length of the body's JSON text (counted here by hand).
//     Every other field is the same reference as before. Only those five
//     carriers are touched: a body one level deeper, or on any other field, is
//     left alone.
//   - The input is not mutated (deep-compared against a structuredClone taken
//     first), and the same input gives the same output.
//   - The result is JSON-serialisable.
//
// A cyclic array or a cyclic body is not JSON and not covered: the function
// recurses through arrays and serialises bodies, so those throw. Non-ASCII text
// is built from code points, so the source stays plain ASCII.

const CARRIERS = [
	"request",
	"response",
	"finalUntransformedRequest",
	"originalResponse",
	"transformedRequest",
] as const;

const OTHER_KEYS = [
	"id",
	"headers",
	"metrics",
	"body",
	"metadata",
	"__proto__",
	"constructor",
	"toString",
	"hasOwnProperty",
	"requests",
	"Request",
	"response ",
	"omitted",
	"bytes",
	"",
];

function u(...codes: number[]): string {
	return String.fromCodePoint(...codes);
}

const STRINGS = [
	"",
	"x",
	"hello world",
	"line\nbreak",
	'quote"back\\slash',
	u(0xe9),
	u(0x65e5, 0x672c, 0x8a9e),
	u(0x1f600),
	u(0xd800),
	u(0xdc00),
	`a${u(0xd83d)}b`,
	u(0x2028, 0x2029),
	u(0x7f),
	"\x00\x01\x1f",
	"x".repeat(300),
];

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Rec = Record<string, unknown>;

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

// An own property written the way JSON.parse writes it, so "__proto__" is data.
function set(target: Rec, key: string, value: unknown): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

class Budget {
	nodes = 0;
}

function json(input: FuzzedDataProvider, depth: number, budget: Budget): Json {
	budget.nodes += 1;
	const kind =
		depth <= 0 || budget.nodes > 120
			? input.consumeIntegralInRange(0, 5)
			: input.consumeIntegralInRange(0, 8);
	switch (kind) {
		case 0:
			return null;
		case 1:
			return input.consumeBoolean();
		case 2:
			return input.consumeIntegralInRange(-1000, 1000);
		case 3:
			return pick(STRINGS, input);
		case 4:
			return input.consumeIntegralInRange(0, 1) === 0 ? 1.5e300 : -0;
		case 5:
			return input.consumeString(6);
		case 6:
		case 7: {
			const out: Json[] = [];
			const count = input.consumeIntegralInRange(0, 4);
			for (let i = 0; i < count; i++) out.push(json(input, depth - 1, budget));
			return out;
		}
		default: {
			const out: Rec = {};
			const count = input.consumeIntegralInRange(0, 4);
			for (let i = 0; i < count; i++) {
				set(out, pick(OTHER_KEYS, input), json(input, depth - 1, budget));
			}
			return out as { [key: string]: Json };
		}
	}
}

function body(input: FuzzedDataProvider): unknown {
	const mode = input.consumeIntegralInRange(0, 9);
	if (mode === 0) return undefined;
	if (mode === 1) return null;
	if (mode === 2) return "";
	return json(input, input.consumeIntegralInRange(0, 6), new Budget());
}

function carrier(input: FuzzedDataProvider): unknown {
	const mode = input.consumeIntegralInRange(0, 9);
	if (mode === 0) return undefined;
	if (mode === 1) return null;
	if (mode === 2) return pick(STRINGS, input);
	if (mode === 3) return [body(input)];
	const out: Rec = {};
	const count = input.consumeIntegralInRange(0, 4);
	for (let i = 0; i < count; i++) {
		const key = pick(["headers", "url", "method", "body", "status"], input);
		set(out, key, key === "body" ? body(input) : json(input, 2, new Budget()));
	}
	if (input.consumeIntegralInRange(0, 5) > 0 && !("body" in out)) {
		set(out, "body", body(input));
	}
	if (input.consumeIntegralInRange(0, 7) === 0) {
		// Cycle in a field the function never serialises.
		set(out, "headers", out);
	}
	return out;
}

function log(input: FuzzedDataProvider): Rec {
	const out: Rec = {};
	const order = [...CARRIERS, ...OTHER_KEYS];
	const count = input.consumeIntegralInRange(0, 10);
	for (let i = 0; i < count; i++) {
		const key = pick(order, input);
		if ((CARRIERS as readonly string[]).includes(key)) {
			set(out, key, carrier(input));
		} else if (key === "body") {
			set(out, key, body(input));
		} else {
			set(out, key, json(input, 3, new Budget()));
		}
	}
	if (input.consumeIntegralInRange(0, 9) === 0) set(out, "self", out);
	return out;
}

function deepArray(input: FuzzedDataProvider): unknown {
	let value: unknown = input.consumeBoolean()
		? log(input)
		: pick(STRINGS, input);
	const depth = input.consumeIntegralInRange(0, 400);
	for (let i = 0; i < depth; i++) value = [value];
	return value;
}

function subject(input: FuzzedDataProvider): unknown {
	const mode = input.consumeIntegralInRange(0, 7);
	switch (mode) {
		case 0:
			return json(input, 4, new Budget());
		case 1: {
			const out: unknown[] = [];
			const count = input.consumeIntegralInRange(0, 5);
			for (let i = 0; i < count; i++) {
				out.push(
					input.consumeBoolean() ? log(input) : json(input, 2, new Budget()),
				);
			}
			return out;
		}
		case 2:
			return deepArray(input);
		default:
			return log(input);
	}
}

function isRecord(value: unknown): value is Rec {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// UTF-8 length of a string, counted by code point. JSON.stringify escapes lone
// surrogates, so the text it returns has none, but count one as three bytes
// (U+FFFD) anyway.
function utf8Length(text: string): number {
	let bytes = 0;
	for (const char of text) {
		const code = char.codePointAt(0) as number;
		if (code < 0x80) bytes += 1;
		else if (code < 0x800) bytes += 2;
		else if (code < 0x10000) bytes += 3;
		else bytes += 4;
	}
	return bytes;
}

function expectedBytes(value: unknown): number {
	return utf8Length(JSON.stringify(value) ?? "null");
}

function checkRecord(before: Rec, after: unknown): void {
	assert.ok(isRecord(after), "record did not stay a record");
	assert.notEqual(after, before, "record was returned as is");
	assert.deepEqual(
		Object.keys(after),
		Object.keys(before),
		"keys or key order changed",
	);
	for (const key of Object.keys(before)) {
		const original: unknown = Object.getOwnPropertyDescriptor(
			before,
			key,
		)?.value;
		const result: unknown = Object.getOwnPropertyDescriptor(after, key)?.value;
		const isCarrier = (CARRIERS as readonly string[]).includes(key);
		if (!(isCarrier && isRecord(original) && original.body !== undefined)) {
			assert.ok(Object.is(result, original), `field ${key} was changed`);
			continue;
		}
		assert.ok(isRecord(result), `carrier ${key} is not a record`);
		assert.notEqual(result, original, `carrier ${key} was not copied`);
		assert.deepEqual(Object.keys(result), Object.keys(original));
		for (const inner of Object.keys(original)) {
			const innerOriginal = Object.getOwnPropertyDescriptor(
				original,
				inner,
			)?.value;
			const innerResult = Object.getOwnPropertyDescriptor(result, inner)?.value;
			if (inner === "body") continue;
			assert.ok(
				Object.is(innerResult, innerOriginal),
				`${key}.${inner} was changed`,
			);
		}
		const marker = Object.getOwnPropertyDescriptor(result, "body")?.value;
		assert.deepEqual(
			marker,
			{ omitted: true, bytes: expectedBytes(original.body) },
			`${key}.body is not the omitted marker`,
		);
		assert.deepEqual(Object.keys(marker as Rec), ["omitted", "bytes"]);
		assert.ok(Number.isSafeInteger((marker as { bytes: number }).bytes));
	}
}

function check(before: unknown, after: unknown): void {
	if (Array.isArray(before)) {
		assert.ok(Array.isArray(after), "array did not stay an array");
		assert.equal(after.length, before.length, "array length changed");
		assert.notEqual(after, before, "array was returned as is");
		for (let i = 0; i < before.length; i++) check(before[i], after[i]);
		return;
	}
	if (!isRecord(before)) {
		assert.ok(Object.is(after, before), "non-record was changed");
		return;
	}
	checkRecord(before, after);
}

function checkAll(value: unknown): void {
	const snapshot = structuredClone(value);
	const first = omitLogBodies(value);
	assert.deepStrictEqual(value, snapshot, "input was mutated");
	check(value, first);

	const second = omitLogBodies(value);
	assert.deepStrictEqual(second, first, "not deterministic");
	assert.deepStrictEqual(value, snapshot, "input was mutated by a second call");

	// The result has to survive serialisation.
	try {
		JSON.stringify(first);
	} catch (error) {
		// Only the cycles this target plants in untouched fields may stop it.
		assert.ok(
			error instanceof TypeError && /circular/i.test(error.message),
			`result is not serialisable: ${String(error)}`,
		);
	}
}

// Known-good logs, so a function that returned its input untouched would not
// pass. The second body is two bytes of UTF-8 plus the quotes.
function checkKnownGood(): void {
	const result = omitLogBodies({
		id: "a",
		request: { url: "u", body: { a: 1 } },
		response: { body: u(0xe9) },
		metrics: { body: [1, 2, 3] },
	}) as Rec;
	assert.deepEqual(result, {
		id: "a",
		request: { url: "u", body: { omitted: true, bytes: 7 } },
		response: { body: { omitted: true, bytes: 4 } },
		metrics: { body: [1, 2, 3] },
	});
	assert.equal(omitLogBodies(5), 5);
	assert.equal(omitLogBodies(null), null);
	assert.deepEqual(omitLogBodies([{ request: { body: "ab" } }]), [
		{ request: { body: { omitted: true, bytes: 4 } } },
	]);
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	checkKnownGood();
	checkAll(subject(input));
}
