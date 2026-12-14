import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fc from "fast-check";
import { buildQueryString } from "../src/lib/fetch.js";
import { CurrentPageSchema, pageSizeSchema } from "../src/lib/schemas.js";

// Property-based tests for the query string builder and the pagination
// argument schemas. buildQueryString is checked against the WHATWG
// URLSearchParams parser and a plain statement of what it documents (undefined
// and null are dropped, arrays repeat the key). The pagination schemas are
// checked against a reference that says which inputs are page numbers: JSON
// numbers and decimal digit strings with surrounding whitespace, and nothing
// that z.coerce would have guessed at (booleans, "", arrays, hex, exponents).
//
// The seed is fixed so CI is deterministic. A failing property prints the seed,
// the shrunk counterexample and its path. Replay it with
// `fc.assert(prop, { seed, path })`.

const SEED = 0x71c4_9a6e;
const NUM_RUNS = 200;
fc.configureGlobal({ seed: SEED, numRuns: NUM_RUNS });

// ---------------------------------------------------------------------------
// buildQueryString
// ---------------------------------------------------------------------------

// Characters that matter to form encoding, plus multi-byte text.
const SPECIAL_UNITS = [..."&=+%# ?/\\:;,\"'<>[]{}~*!@$^|`é日本😀\n\t"];
const specialText = fc.string({
	unit: fc.constantFrom(...SPECIAL_UNITS),
	maxLength: 12,
});
// Graphemes are always well-formed Unicode, so the oracle needs no lone
// surrogate normalisation.
const unicodeText = fc.string({ unit: "grapheme", maxLength: 12 });
const text = fc.oneof(specialText, unicodeText, fc.constant(""));

const scalar = fc.oneof(
	text,
	fc.integer(),
	fc.double(),
	fc.boolean(),
	fc.bigInt(),
);
const absent = fc.constantFrom(undefined, null);
const paramValue = fc.oneof(
	scalar,
	absent,
	fc.array(fc.oneof(scalar, absent), { maxLength: 4 }),
);
const params = fc.dictionary(text, paramValue, { maxKeys: 6 });

// What buildQueryString documents: undefined and null are dropped (at the top
// level and inside arrays), an array repeats its key once per item, and every
// other value is String(value).
function expectedPairs(input: Record<string, unknown>): [string, string][] {
	const pairs: [string, string][] = [];
	for (const [key, value] of Object.entries(input)) {
		const items = Array.isArray(value) ? value : [value];
		for (const item of items) {
			if (item === undefined || item === null) continue;
			pairs.push([key, String(item)]);
		}
	}
	return pairs;
}

describe("buildQueryString (properties)", () => {
	it("parses back to the documented pairs through URLSearchParams", () => {
		fc.assert(
			fc.property(params, (input) => {
				const qs = buildQueryString(input);
				const expected = expectedPairs(input);
				const parsed = [...new URLSearchParams(qs.slice(1))];
				assert.deepEqual(parsed, expected);
			}),
		);
	});

	it("round-trips arbitrary string keys and values, specials included", () => {
		fc.assert(
			fc.property(
				fc.array(fc.tuple(text, text), { maxLength: 6 }),
				(entries) => {
					// Distinct keys, so an object holds every entry.
					const input = Object.fromEntries(entries);
					const qs = buildQueryString(input);
					const parsed = [...new URLSearchParams(qs.slice(1))];
					assert.deepEqual(parsed, Object.entries(input));
				},
			),
		);
	});

	it("emits only form-encoded characters, one name=value per pair", () => {
		fc.assert(
			fc.property(params, (input) => {
				const qs = buildQueryString(input);
				const expected = expectedPairs(input);
				if (expected.length === 0) return;
				const body = qs.slice(1);
				assert.match(body, /^[A-Za-z0-9*\-._+%=&]*$/);
				const segments = body.split("&");
				assert.equal(segments.length, expected.length);
				for (const segment of segments) {
					assert.equal(segment.split("=").length, 2, segment);
				}
			}),
		);
	});

	it("is empty or starts with ?, and is empty exactly when nothing is emitted", () => {
		fc.assert(
			fc.property(params, (input) => {
				const qs = buildQueryString(input);
				assert.ok(qs === "" || (qs.startsWith("?") && qs.length > 1), qs);
				assert.equal(qs === "", expectedPairs(input).length === 0);
			}),
		);
	});

	it("omits undefined and null values and keeps every other scalar", () => {
		fc.assert(
			fc.property(
				fc.dictionary(text, fc.oneof(scalar, absent), { maxKeys: 6 }),
				(input) => {
					const qs = buildQueryString(input);
					const parsed = new Map(new URLSearchParams(qs.slice(1)));
					for (const [key, value] of Object.entries(input)) {
						if (value === undefined || value === null) {
							assert.equal(parsed.has(key), false, key);
						} else {
							assert.equal(parsed.get(key), String(value), key);
						}
					}
				},
			),
		);
	});

	it("repeats the key once per array item, in order", () => {
		fc.assert(
			fc.property(text, fc.array(scalar, { maxLength: 6 }), (key, items) => {
				const qs = buildQueryString({ [key]: items });
				const parsed = [...new URLSearchParams(qs.slice(1))];
				assert.deepEqual(
					parsed,
					items.map((item) => [key, String(item)]),
				);
			}),
		);
	});

	it("returns an empty string without params", () => {
		assert.equal(buildQueryString(undefined), "");
		assert.equal(buildQueryString({}), "");
	});
});

// ---------------------------------------------------------------------------
// Pagination schemas
// ---------------------------------------------------------------------------

const WHITESPACE = [" ", "\t", "\n", "\r", " ", " ", "﻿"];
const padding = fc.string({
	unit: fc.constantFrom(...WHITESPACE),
	maxLength: 3,
});

// Reference: a page value is a JSON number, or a string of only ASCII digits
// once the surrounding whitespace is trimmed. Anything else is not a number.
function isDigitString(value: string): boolean {
	const trimmed = value.trim();
	return trimmed.length > 0 && [...trimmed].every((c) => c >= "0" && c <= "9");
}

const nonNegativeSafeInt = fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER });

// Strings that are not trimmed digit strings: arbitrary text, plus the forms
// Number() would otherwise read as numbers.
const notDigitString = fc
	.oneof(
		fc.string({ unit: "binary", maxLength: 12 }),
		text,
		nonNegativeSafeInt.map((n) => `0x${n.toString(16)}`),
		nonNegativeSafeInt.map((n) => `${n}e${n % 5}`),
		nonNegativeSafeInt.map((n) => `${n}.0`),
		nonNegativeSafeInt.map((n) => `${n}.${n % 100}`),
		nonNegativeSafeInt.map((n) => `-${n + 1}`),
		nonNegativeSafeInt.map((n) => `+${n}`),
		nonNegativeSafeInt.map((n) => `${n}_0`),
		nonNegativeSafeInt.map((n) => `0b${(n % 1024).toString(2)}`),
		fc.constantFrom(
			"",
			" ",
			"\n",
			"Infinity",
			"-Infinity",
			"NaN",
			"null",
			"undefined",
			"true",
			"false",
			"١٢",
		),
	)
	.filter((value) => !isDigitString(value));

const notAString = fc.oneof(
	fc.boolean(),
	fc.array(fc.oneof(nonNegativeSafeInt, text, fc.boolean()), { maxLength: 3 }),
	fc.object({ maxDepth: 1, maxKeys: 3 }),
	fc.bigInt(),
	fc.constantFrom(
		Number.NaN,
		Number.POSITIVE_INFINITY,
		Number.NEGATIVE_INFINITY,
	),
	fc
		.double({ noNaN: true, noDefaultInfinity: true })
		.filter((n) => !Number.isInteger(n)),
	fc.integer({ min: -1_000_000, max: -1 }),
	fc.constant({ valueOf: () => 1 }),
);

describe("CurrentPageSchema (properties)", () => {
	it("parses every non-negative safe integer and its decimal string to the same number", () => {
		fc.assert(
			fc.property(nonNegativeSafeInt, padding, padding, (n, left, right) => {
				assert.equal(CurrentPageSchema.parse(n), n);
				assert.equal(CurrentPageSchema.parse(String(n)), n);
				assert.equal(CurrentPageSchema.parse(`${left}${n}${right}`), n);
			}),
		);
	});

	it("keeps leading zeros decimal, not octal", () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 9999 }), fc.nat(4), (n, zeros) => {
				assert.equal(CurrentPageSchema.parse(`${"0".repeat(zeros)}${n}`), n);
			}),
		);
	});

	it("rejects strings that are not trimmed digit strings", () => {
		fc.assert(
			fc.property(notDigitString, (value) => {
				assert.equal(CurrentPageSchema.safeParse(value).success, false);
			}),
		);
	});

	it("rejects booleans, arrays, objects, bigint, negatives and non-integers", () => {
		fc.assert(
			fc.property(notAString, (value) => {
				assert.equal(CurrentPageSchema.safeParse(value).success, false);
			}),
		);
	});

	it("rejects integers beyond the safe range, as numbers and as strings", () => {
		fc.assert(
			fc.property(
				fc.bigInt({
					min: BigInt(Number.MAX_SAFE_INTEGER) + 1n,
					max: 10n ** 30n,
				}),
				(n) => {
					assert.equal(
						CurrentPageSchema.safeParse(n.toString()).success,
						false,
					);
					assert.equal(CurrentPageSchema.safeParse(Number(n)).success, false);
				},
			),
		);
	});

	it("treats null and undefined as not set", () => {
		for (const value of [null, undefined]) {
			const result = CurrentPageSchema.safeParse(value);
			assert.equal(result.success, true);
			assert.equal(result.data, undefined);
		}
	});
});

describe("pageSizeSchema (properties)", () => {
	const maxArb = fc.integer({ min: 1, max: 5000 });

	it("accepts exactly 1..max, as a number and as a string", () => {
		fc.assert(
			fc.property(
				maxArb,
				fc.integer({ min: -10, max: 5100 }),
				padding,
				padding,
				(max, n, left, right) => {
					const schema = pageSizeSchema(max);
					const ok = n >= 1 && n <= max;
					assert.equal(schema.safeParse(n).success, ok, `${n} of ${max}`);
					// A leading "-" is not a digit, so negatives never parse as strings.
					assert.equal(
						schema.safeParse(`${left}${n}${right}`).success,
						ok,
						`"${left}${n}${right}" of ${max}`,
					);
					if (ok) {
						assert.equal(schema.parse(n), n);
						assert.equal(schema.parse(`${left}${n}${right}`), n);
					}
				},
			),
		);
	});

	it("accepts every value from 1 to max at the edges", () => {
		fc.assert(
			fc.property(maxArb, (max) => {
				const schema = pageSizeSchema(max);
				assert.equal(schema.parse(1), 1);
				assert.equal(schema.parse(String(max)), max);
				assert.equal(schema.safeParse(0).success, false);
				assert.equal(schema.safeParse("0").success, false);
				assert.equal(schema.safeParse(max + 1).success, false);
				assert.equal(schema.safeParse(String(max + 1)).success, false);
			}),
		);
	});

	it("rejects strings that are not trimmed digit strings", () => {
		fc.assert(
			fc.property(maxArb, notDigitString, (max, value) => {
				assert.equal(pageSizeSchema(max).safeParse(value).success, false);
			}),
		);
	});

	it("rejects booleans, arrays, objects, bigint, negatives and non-integers", () => {
		fc.assert(
			fc.property(maxArb, notAString, (max, value) => {
				assert.equal(pageSizeSchema(max).safeParse(value).success, false);
			}),
		);
	});

	it("treats null and undefined as not set", () => {
		fc.assert(
			fc.property(maxArb, fc.constantFrom(null, undefined), (max, value) => {
				const result = pageSizeSchema(max).safeParse(value);
				assert.equal(result.success, true);
				assert.equal(result.data, undefined);
			}),
		);
	});
});
