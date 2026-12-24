import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	CALLER_KEY_HEADER,
	parseCallerKeyHeader,
} from "../src/lib/caller-key.js";
import {
	MIN_CALLER_KEY_LENGTH,
	MISSING_API_KEY_PLACEHOLDER,
} from "../src/services/base.service.js";

// Coverage-guided fuzz target for parseCallerKeyHeader in
// src/lib/caller-key.ts, the gate in front of the x-portkey-api-key request
// header. The input is a header value in every shape Node can hand over: no
// header, a repeated header (an array), a plain string of printable ASCII
// (often long enough to be accepted), and a string with arbitrary UTF-16 in it
// (control characters, whitespace, non-ASCII, lone surrogates).
//
// Invariants:
//   - The result is one of the three documented shapes: { status: "absent" },
//     { status: "invalid" } or { status: "valid", key }, with no other field.
//   - Only an undefined header is absent, and only a string can be valid.
//   - An accepted key is the input itself, 16 to 512 printable ASCII
//     characters with no whitespace, and not the internal placeholder.
//   - A string that meets those rules is always accepted, so the guard never
//     rejects a good key.
//   - A rejected result never echoes the input: serialised, it is exactly
//     {"status":"invalid"}.

const KEY_REFERENCE = /^[\x21-\x7e]{16,512}$/;

// Mostly the characters a real key is made of, plus the ones that sit just
// outside the accepted range (space, DEL, the C1 controls, non-ASCII).
const EDGE_CHARS = [
	" ",
	"\t",
	"\n",
	"\r",
	"\x00",
	"\x7f",
	"\x80",
	"é",
	"日",
	"😀",
];

function asciiKey(input: FuzzedDataProvider): string {
	const length = input.consumeIntegralInRange(0, 600);
	let out = "";
	for (let i = 0; i < length; i++) {
		out += String.fromCharCode(input.consumeIntegralInRange(0x21, 0x7e));
	}
	return out;
}

function roughValue(input: FuzzedDataProvider): string {
	const length = input.consumeIntegralInRange(0, 40);
	let out = "";
	for (let i = 0; i < length; i++) {
		const pick = input.consumeIntegralInRange(0, 3);
		if (pick === 0) {
			out += EDGE_CHARS[input.consumeIntegralInRange(0, EDGE_CHARS.length - 1)];
		} else if (pick === 1) {
			out += String.fromCharCode(input.consumeIntegralInRange(0, 0xffff));
		} else {
			out += String.fromCharCode(input.consumeIntegralInRange(0x21, 0x7e));
		}
	}
	return out;
}

function checkString(value: string): void {
	const result = parseCallerKeyHeader(value);
	const shouldAccept =
		KEY_REFERENCE.test(value) && value !== MISSING_API_KEY_PLACEHOLDER;
	if (shouldAccept) {
		assert.deepEqual(result, { status: "valid", key: value });
	} else {
		assert.equal(JSON.stringify(result), '{"status":"invalid"}');
	}
	if (result.status === "valid") {
		assert.deepEqual(Object.keys(result).sort(), ["key", "status"]);
		assert.equal(result.key, value);
		assert.ok(result.key.length >= MIN_CALLER_KEY_LENGTH);
		assert.ok(result.key.length <= 512);
		assert.ok(/^[\x21-\x7e]+$/.test(result.key), "key has a bad character");
		assert.ok(!/\s/.test(result.key), "key has whitespace");
		assert.notEqual(result.key, MISSING_API_KEY_PLACEHOLDER);
	}
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	assert.equal(CALLER_KEY_HEADER, "x-portkey-api-key");
	const mode = input.consumeIntegralInRange(0, 6);
	if (mode === 0) {
		assert.deepEqual(parseCallerKeyHeader(undefined), { status: "absent" });
	} else if (mode === 1) {
		const items = input.consumeIntegralInRange(0, 3);
		const list = Array.from({ length: items }, () => asciiKey(input));
		// A repeated header is never a key, however good each copy is.
		assert.equal(
			JSON.stringify(parseCallerKeyHeader(list)),
			'{"status":"invalid"}',
		);
	} else if (mode === 2) {
		checkString(asciiKey(input));
	} else if (mode === 3) {
		checkString(roughValue(input));
	} else if (mode === 4) {
		// A key one character either side of each limit.
		const length = [15, 16, 17, 511, 512, 513][
			input.consumeIntegralInRange(0, 5)
		];
		const fill = String.fromCharCode(input.consumeIntegralInRange(0x21, 0x7e));
		checkString(fill.repeat(length ?? 0));
	} else if (mode === 5) {
		// A good key with one stray character at a random spot.
		const base = "k".repeat(input.consumeIntegralInRange(16, 40));
		const at = input.consumeIntegralInRange(0, base.length);
		const stray = String.fromCharCode(input.consumeIntegralInRange(0, 0xffff));
		checkString(`${base.slice(0, at)}${stray}${base.slice(at)}`);
	} else {
		checkString(input.consumeRemainingAsString());
	}
}
