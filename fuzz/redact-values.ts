import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import type { CallToolResult } from "@modelcontextprotocol/server";
import {
	REDACTED_VALUE,
	redactResultValues,
	redactStringValues,
	scrubPayload,
} from "../src/lib/redact-values.js";

// Coverage-guided fuzz target for the exact-value scrubbing in
// src/lib/redact-values.ts: redactStringValues, scrubPayload and
// redactResultValues. The per-caller Portkey key is the value being scrubbed,
// so the key is at least 16 characters (the floor parseCallerKeyHeader
// enforces). The fuzz input plants it, raw, JSON-escaped and in its
// encodeURIComponent form (with the hex escapes in upper case, in lower case or
// mixed within one string), in random text, and in every place a tool result
// carries a string: the
// envelope's data, property names, nested arrays and objects, the text block,
// `_meta`, and the fields of non-text content blocks. Base64 `data` and
// `blob` fields hold random bytes with no key in them and have to come back as
// they went in.
//
// The key is built from characters that include a quote and a backslash (so
// its JSON-escaped spelling differs from the raw one) and `%`, `+` and `/`
// (so its percent-encoded spelling differs too), and no `[` or `]`, so a
// replacement can't join with its neighbours into a new copy of the key.
//
// Invariants:
//   - The output never holds the raw key, its encoded form (whatever the case
//     of each hex escape) or its JSON-escaped form, in any string value or
//     property name, at any depth. A bare echo of the encoded key, in lower or
//     mixed-case escapes, scrubs to exactly the marker.
//   - In an envelope with extra top-level names (and extra names in `error`)
//     that hold the key, no output property name holds any spelling of it, and
//     `ok`, `data`, `error`, `message` and `details` are still there when they
//     were in the input.
//   - Nothing throws on arbitrary nested objects, arrays and primitives.
//   - A binary `data` or `blob` field on a content block is unchanged, and so
//     is the block's `type`.
//   - Text with no key in it comes back unchanged, and scrubbing is
//     idempotent.
//   - The result is JSON-serialisable and the inputs are not modified.

const KEY_CHARS = [
	..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
	..."-_.~!*'()%+/=@:\"\\ &?#é日",
];
const FILLER = [...'abcdefghijklmnopqrstuvwxyz 0123456789-_.:/\n\t"\\{}[],%'];
const MAX_DEPTH = 30;
const BLOCK_TYPES = ["text", "image", "audio", "resource", "resource_link"];

function consumeKey(input: FuzzedDataProvider): string {
	const length = input.consumeIntegralInRange(16, 30);
	let key = "";
	for (let i = 0; i < length; i++) {
		key += KEY_CHARS[input.consumeIntegralInRange(0, KEY_CHARS.length - 1)];
	}
	return key;
}

function filler(input: FuzzedDataProvider): string {
	const length = input.consumeIntegralInRange(0, 12);
	let out = "";
	for (let i = 0; i < length; i++) {
		out += FILLER[input.consumeIntegralInRange(0, FILLER.length - 1)];
	}
	return out;
}

/** The percent-encoded spelling with every escape's hex letters in lower case. */
function lowerEncoded(key: string): string {
	return encodeURIComponent(key).replace(/%[0-9A-F]{2}/g, (hex) =>
		hex.toLowerCase(),
	);
}

/** The percent-encoded spelling with each escape's hex letters cased at random. */
function mixedCaseEncoded(input: FuzzedDataProvider, key: string): string {
	return encodeURIComponent(key).replace(/%[0-9A-F]{2}/g, (hex) =>
		input.consumeBoolean() ? hex.toLowerCase() : hex,
	);
}

/**
 * One spelling of the key: raw, JSON-escaped, or percent-encoded with the hex
 * escapes in upper case, in lower case or mixed within one string, the way
 * different upstreams and proxies echo a URL back.
 */
function spelling(input: FuzzedDataProvider, key: string): string {
	switch (input.consumeIntegralInRange(0, 4)) {
		case 0:
			return key;
		case 1:
			return encodeURIComponent(key);
		case 2:
			return JSON.stringify(key).slice(1, -1);
		case 3:
			return mixedCaseEncoded(input, key);
		default:
			return lowerEncoded(key);
	}
}

/** Random text with the key planted in some of its spellings. */
function planted(input: FuzzedDataProvider, key: string): string {
	const parts: string[] = [filler(input)];
	const count = input.consumeIntegralInRange(0, 3);
	for (let i = 0; i < count; i++) {
		parts.push(spelling(input, key), filler(input));
	}
	return parts.join("");
}

/** A property name that always holds the key, in one of its spellings. */
function needleName(input: FuzzedDataProvider, key: string): string {
	return `${filler(input)}${spelling(input, key)}${filler(input)}`;
}

/** Set an own data property, so a `__proto__` name stays an ordinary name. */
function setOwn(
	target: Record<string, unknown>,
	name: string,
	value: unknown,
): void {
	Object.defineProperty(target, name, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

// Under a content block (outside its own `_meta`) a string called `data` or
// `blob` is binary and is left alone, so `plain` keeps those names out there.
function nested(
	input: FuzzedDataProvider,
	key: string,
	depth: number,
	plain = false,
): unknown {
	const pick = input.consumeIntegralInRange(0, depth >= MAX_DEPTH ? 3 : 7);
	switch (pick) {
		case 0:
			return planted(input, key);
		case 1:
			return input.consumeIntegralInRange(-5, 5);
		case 2:
			return input.consumeBoolean() ? null : input.consumeBoolean();
		case 3:
			return input.consumeBoolean() ? undefined : filler(input);
		case 4:
		case 5: {
			const length = input.consumeIntegralInRange(0, 3);
			return Array.from({ length }, () => nested(input, key, depth + 1, plain));
		}
		default: {
			const record: Record<string, unknown> = {};
			const length = input.consumeIntegralInRange(0, 4);
			for (let i = 0; i < length; i++) {
				// Names collide on purpose: two names that scrub to the same text
				// must not merge, and "__proto__" must stay an ordinary name.
				const name = input.consumeBoolean()
					? planted(input, key)
					: ((plain
							? ["error", "ok", "_meta", "__proto__", "x", "y"]
							: ["data", "blob", "error", "ok", "_meta", "__proto__"])[
							input.consumeIntegralInRange(0, 5)
						] ?? "x");
				Object.defineProperty(record, name, {
					value: nested(input, key, depth + 1, plain),
					enumerable: true,
					writable: true,
					configurable: true,
				});
			}
			return record;
		}
	}
}

function binary(input: FuzzedDataProvider): string {
	const length = input.consumeIntegralInRange(0, 24);
	let out = "";
	const alphabet =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
	for (let i = 0; i < length; i++) {
		out += alphabet[input.consumeIntegralInRange(0, alphabet.length - 1)];
	}
	return out;
}

function block(
	input: FuzzedDataProvider,
	key: string,
): Record<string, unknown> & { type: string } {
	const type =
		BLOCK_TYPES[input.consumeIntegralInRange(0, BLOCK_TYPES.length - 1)] ??
		"text";
	const out: Record<string, unknown> & { type: string } = { type };
	if (type === "text") {
		out.text = planted(input, key);
	} else if (type === "image" || type === "audio") {
		out.data = binary(input);
		out.mimeType = planted(input, key);
	} else if (type === "resource") {
		out.resource = {
			uri: planted(input, key),
			blob: binary(input),
			text: planted(input, key),
		};
	} else {
		out.uri = planted(input, key);
		out.description = planted(input, key);
	}
	if (input.consumeBoolean()) out.annotations = nested(input, key, 0, true);
	if (input.consumeBoolean()) out._meta = nested(input, key, 0);
	return out;
}

/** Every string value, and property name when asked, under a node. */
function strings(node: unknown, names: boolean, out: string[] = []): string[] {
	if (typeof node === "string") {
		out.push(node);
	} else if (Array.isArray(node)) {
		for (const item of node) strings(item, names, out);
	} else if (node !== null && typeof node === "object") {
		for (const [name, inner] of Object.entries(node)) {
			if (names) out.push(name);
			strings(inner, names, out);
		}
	}
	return out;
}

/** A text with every percent escape's hex letters in upper case. */
function foldEscapes(text: string): string {
	return text.replace(/%[0-9a-f]{2}/gi, (hex) => hex.toUpperCase());
}

/**
 * The spelling of the key that a text still holds, or undefined. The raw and
 * JSON-escaped spellings match exactly. The percent-encoded one matches
 * whatever the case of each hex escape, so the text's escapes are folded to
 * upper case before looking for it.
 */
function survivingForm(text: string, key: string): string | undefined {
	const exact = [key, JSON.stringify(key).slice(1, -1)].find((form) =>
		text.includes(form),
	);
	if (exact !== undefined) return exact;
	const encoded = encodeURIComponent(key);
	return foldEscapes(text).includes(encoded) ? encoded : undefined;
}

// Property names are scrubbed in the envelope, apart from `ok`, `data` and
// `error` and the `message` and `details` inside `error` (assertEnvelopeNames
// checks those five). In a content block and in `_meta` they are protocol
// names, so only values are checked there (`names` false) and the serialised
// form, which holds the names, is left out.
function assertClean(
	label: string,
	node: unknown,
	key: string,
	names = true,
): void {
	if (node === undefined) return;
	for (const text of strings(node, names)) {
		const form = survivingForm(text, key);
		assert.equal(
			form,
			undefined,
			`${label}: ${form} survived in ${text} (output ${JSON.stringify(node)})`,
		);
	}
	if (!names) return;
	// The serialised output is what the client sees.
	const serialised = JSON.stringify(node);
	assert.equal(typeof serialised, "string");
	assert.equal(
		survivingForm(serialised, key),
		undefined,
		`${label}: a spelling of the key in serialised`,
	);
}

/** Every property name at any depth under a node. */
function names(node: unknown, out: string[] = []): string[] {
	if (Array.isArray(node)) {
		for (const item of node) names(item, out);
	} else if (node !== null && typeof node === "object") {
		for (const [name, inner] of Object.entries(node)) {
			out.push(name);
			names(inner, out);
		}
	}
	return out;
}

// In an envelope, only `ok`, `data` and `error`, and `message` and `details`
// inside `error`, keep their names. Every other name, at the top level, in
// `error` and below, is scrubbed, so none of the key's spellings (the
// lowercase-hex one included) may survive in any name, and each of those five
// names has to come back when it went in.
function assertEnvelopeNames(
	input: Record<string, unknown> | undefined,
	output: unknown,
	key: string,
): void {
	if (input === undefined) return;
	for (const name of names(output)) {
		const form = survivingForm(name, key);
		assert.equal(form, undefined, `envelope name ${name} holds ${form}`);
	}
	const out = output as Record<string, unknown>;
	for (const kept of ["ok", "data", "error"]) {
		if (Object.hasOwn(input, kept)) {
			assert.ok(Object.hasOwn(out, kept), `envelope name ${kept} dropped`);
		}
	}
	const error = input.error as Record<string, unknown> | undefined;
	if (error !== undefined) {
		const outError = out.error as Record<string, unknown>;
		for (const kept of ["message", "details"]) {
			if (Object.hasOwn(error, kept)) {
				assert.ok(Object.hasOwn(outError, kept), `error name ${kept} dropped`);
			}
		}
	}
}

function checkText(input: FuzzedDataProvider, key: string): void {
	const text = planted(input, key);
	const out = redactStringValues(text, [key]);
	assertClean("string", out, key);
	assert.equal(redactStringValues(out, [key]), out, "string not idempotent");
	const clean = filler(input);
	if (!clean.includes(key)) {
		assert.equal(redactStringValues(clean, [key]), clean);
	}
	assert.equal(redactStringValues(text, []), text);
	// A bare percent-encoded spelling, whatever the case of its escapes, is the
	// whole match and nothing else is left of it.
	for (const echo of [mixedCaseEncoded(input, key), lowerEncoded(key)]) {
		assert.equal(redactStringValues(echo, [key]), REDACTED_VALUE, echo);
	}
}

function checkPayload(input: FuzzedDataProvider, key: string): void {
	const payload = nested(input, key, 0);
	const before = JSON.stringify(payload);
	const out = scrubPayload(payload, [key]);
	assert.equal(JSON.stringify(payload), before, "scrubPayload changed input");
	assertClean("payload", out, key);
}

function checkResult(input: FuzzedDataProvider, key: string): void {
	const blocks = Array.from(
		{ length: input.consumeIntegralInRange(0, 3) },
		() => block(input, key),
	);
	const result: Record<string, unknown> = { content: blocks };
	if (input.consumeBoolean()) {
		const envelope: Record<string, unknown> = {
			ok: input.consumeBoolean(),
			data: nested(input, key, 0),
		};
		if (input.consumeBoolean()) {
			// Only `message` and `details` keep their names inside `error`; any
			// other name is an upstream's and is scrubbed, so one carrying the key
			// goes in beside them.
			const error: Record<string, unknown> = {
				code: nested(input, key, 0),
				message: nested(input, key, 0),
			};
			if (input.consumeBoolean()) error.details = nested(input, key, 0);
			if (input.consumeBoolean()) {
				setOwn(error, needleName(input, key), nested(input, key, 0));
			}
			envelope.error = error;
		}
		// Extra top-level names, which the envelope doesn't own, carrying the key.
		const extras = input.consumeIntegralInRange(0, 3);
		for (let i = 0; i < extras; i++) {
			setOwn(envelope, needleName(input, key), nested(input, key, 0));
		}
		result.structuredContent = envelope;
	}
	if (input.consumeBoolean()) result._meta = nested(input, key, 0);
	if (input.consumeBoolean()) result.isError = input.consumeBoolean();

	const before = JSON.stringify(result);
	const out = redactResultValues(result as unknown as CallToolResult, [key]);
	assert.equal(JSON.stringify(result), before, "result changed input");

	// Binary fields are exempt from the key check (they hold none) and have to
	// match the input. Check the key everywhere else on a copy without them.
	assert.equal(out.content.length, blocks.length);
	const stripped = out.content.map((item, index) => {
		const original = blocks[index];
		assert.equal(item.type, original?.type, "block type changed");
		const copy: Record<string, unknown> = { ...item };
		for (const field of ["data", "blob"] as const) {
			if (typeof original?.[field] === "string") {
				assert.equal(copy[field], original[field], `${field} changed`);
				delete copy[field];
			}
		}
		const resource = original?.resource as { blob?: string } | undefined;
		if (resource !== undefined) {
			const scrubbed = copy.resource as { blob?: string };
			assert.equal(scrubbed.blob, resource.blob, "resource blob changed");
			copy.resource = { ...scrubbed, blob: undefined };
		}
		return copy;
	});
	assertClean("content", stripped, key, false);
	assertClean("structuredContent", out.structuredContent, key);
	assertEnvelopeNames(
		result.structuredContent as Record<string, unknown> | undefined,
		out.structuredContent,
		key,
	);
	assertClean("_meta", out._meta, key, false);
	assert.equal(out.isError, result.isError);
	assert.equal(
		JSON.stringify(redactResultValues(out, [key])),
		JSON.stringify(out),
		"result not idempotent",
	);
	assert.deepEqual(
		redactResultValues(result as unknown as CallToolResult, []),
		result,
	);
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const mode = input.consumeIntegralInRange(0, 2);
	const key = consumeKey(input);
	if (mode === 0) {
		checkText(input, key);
	} else if (mode === 1) {
		checkPayload(input, key);
	} else {
		checkResult(input, key);
	}
}
