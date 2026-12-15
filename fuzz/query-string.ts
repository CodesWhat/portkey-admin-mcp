import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import { buildQueryString } from "../src/lib/fetch.js";

// Coverage-guided fuzz target for buildQueryString in src/lib/fetch.ts. The
// oracle is the WHATWG URLSearchParams parser and the contract the function
// documents (tests/property-query.test.ts): undefined and null are dropped,
// an array repeats its key once per item, and every other value is String(v).
//
// Invariants:
//   - The output parses back with URLSearchParams to exactly the defined
//     key/value pairs, in order. Lone surrogates come back as U+FFFD, as
//     USVString conversion defines.
//   - The output is "" when no pair is emitted, otherwise "?" plus one
//     name=value per pair, with only form-encoded characters.

const SPECIAL = [..."&=+%# ?/\\:;,\"'<>[]{}~*!@$^|`\n\té日"];

function text(input: FuzzedDataProvider): string {
	if (input.consumeBoolean()) return input.consumeString(10);
	const length = input.consumeIntegralInRange(0, 8);
	let out = "";
	for (let i = 0; i < length; i++) {
		out += input.consumeBoolean()
			? (SPECIAL[input.consumeIntegralInRange(0, SPECIAL.length - 1)] ?? "")
			: String.fromCharCode(input.consumeIntegralInRange(0, 0xffff));
	}
	return out;
}

type Scalar = string | number | boolean | bigint | null | undefined;

function scalar(input: FuzzedDataProvider): Scalar {
	switch (input.consumeIntegralInRange(0, 6)) {
		case 0:
			return text(input);
		case 1:
			return input.consumeIntegral(4, true);
		case 2:
			return input.consumeNumber();
		case 3:
			return input.consumeBoolean();
		case 4:
			return input.consumeBigIntegral(8, true);
		case 5:
			return null;
		default:
			return undefined;
	}
}

// USVString conversion: a lone surrogate becomes U+FFFD. With the u flag a
// well-formed pair is one code point, so only lone surrogates match.
function wellFormed(value: string): string {
	return value.replace(/\p{Surrogate}/gu, "�");
}

function expectedPairs(params: Record<string, unknown>): [string, string][] {
	const pairs: [string, string][] = [];
	for (const [key, value] of Object.entries(params)) {
		const items = Array.isArray(value) ? value : [value];
		for (const item of items) {
			if (item === undefined || item === null) continue;
			pairs.push([wellFormed(key), wellFormed(String(item))]);
		}
	}
	return pairs;
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const count = input.consumeIntegralInRange(0, 6);
	const entries: Array<[string, unknown]> = [];
	for (let i = 0; i < count; i++) {
		const key = text(input);
		if (input.consumeBoolean()) {
			const length = input.consumeIntegralInRange(0, 4);
			entries.push([key, Array.from({ length }, () => scalar(input))]);
		} else {
			entries.push([key, scalar(input)]);
		}
	}
	const params = Object.fromEntries(entries);

	const qs = buildQueryString(params);
	const expected = expectedPairs(params);
	assert.deepEqual(
		[...new URLSearchParams(qs.slice(1))],
		expected,
		JSON.stringify(qs),
	);
	if (expected.length === 0) {
		assert.equal(qs, "");
		return;
	}
	assert.ok(qs.startsWith("?") && qs.length > 1, qs);
	const body = qs.slice(1);
	assert.match(body, /^[A-Za-z0-9*\-._+%=&]*$/);
	const segments = body.split("&");
	assert.equal(segments.length, expected.length, qs);
	for (const segment of segments) {
		assert.equal(segment.split("=").length, 2, segment);
	}
}
