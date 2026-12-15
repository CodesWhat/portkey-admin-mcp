import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CallToolResult } from "@modelcontextprotocol/server";
import fc from "fast-check";
import {
	REDACTED_VALUE,
	redactResultValues,
	redactStringValues,
	scrubPayload,
} from "../src/lib/redact-values.js";

// The scrubber prepares each key's spellings once per call and skips strings
// that can't match. These properties hold it to the output of the algorithm it
// replaced: the plain per-string version below, copied as it was. Anything the
// two disagree on is a behavior change, not an optimization.

const SEED = 0x7ed4c7;
const NUM_RUNS = 1000;

// ---------------------------------------------------------------------------
// Reference: the algorithm before the spellings were prepared once
// ---------------------------------------------------------------------------

function refRedactString(text: string, values: readonly string[]): string {
	let redacted = text;
	for (const value of values) {
		const escaped = JSON.stringify(value).slice(1, -1);
		if (escaped !== value) {
			redacted = redacted.split(escaped).join(REDACTED_VALUE);
		}
		const encoded = encodeURIComponent(value);
		if (encoded !== value) {
			redacted = redacted.split(encoded).join(REDACTED_VALUE);
		}
		redacted = redacted.split(value).join(REDACTED_VALUE);
	}
	return redacted;
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

const REF_MAX_DEPTH = 64;

function refScrubRecord(
	record: Record<string, unknown>,
	values: readonly string[],
	depth: number,
): Record<string, unknown> {
	const entries = Object.entries(record);
	const scrubbedNames = entries.map(([name]) => refRedactString(name, values));
	const taken = new Set<string>();
	entries.forEach(([name], index) => {
		if (scrubbedNames[index] === name) {
			taken.add(name);
		}
	});
	return Object.fromEntries(
		entries.map(([name, inner], index) => {
			let scrubbed = scrubbedNames[index] as string;
			if (scrubbed !== name) {
				const base = scrubbed;
				for (let suffix = 2; taken.has(scrubbed); suffix += 1) {
					scrubbed = `${base}#${suffix}`;
				}
				taken.add(scrubbed);
			}
			return [scrubbed, refScrubPayload(inner, values, depth + 1)];
		}),
	);
}

function refScrubPayload(
	node: unknown,
	values: readonly string[],
	depth = 0,
): unknown {
	if (typeof node === "string") {
		return refRedactString(node, values);
	}
	if (!Array.isArray(node) && !isRecordLike(node)) {
		return node;
	}
	if (depth >= REF_MAX_DEPTH) {
		return REDACTED_VALUE;
	}
	if (Array.isArray(node)) {
		return node.map((item) => refScrubPayload(item, values, depth + 1));
	}
	return refScrubRecord(node as Record<string, unknown>, values, depth);
}

function refScrubEnvelope(envelope: unknown, values: readonly string[]) {
	if (!isRecordLike(envelope) || Array.isArray(envelope)) {
		return refScrubPayload(envelope, values);
	}
	return Object.fromEntries(
		Object.entries(envelope).map(([key, inner]) => [
			key,
			key === "error" && isRecordLike(inner) && !Array.isArray(inner)
				? Object.fromEntries(
						Object.entries(inner).map(([field, detail]) => [
							field,
							refScrubPayload(detail, values),
						]),
					)
				: refScrubPayload(inner, values),
		]),
	);
}

const REF_BINARY_FIELDS: ReadonlySet<string> = new Set(["data", "blob"]);

function refScrubStrings(
	node: unknown,
	values: readonly string[],
	skipBinary: boolean,
	depth = 0,
): unknown {
	if (typeof node === "string") {
		return refRedactString(node, values);
	}
	if (!Array.isArray(node) && !isRecordLike(node)) {
		return node;
	}
	if (depth >= REF_MAX_DEPTH) {
		return REDACTED_VALUE;
	}
	if (Array.isArray(node)) {
		return node.map((item) =>
			refScrubStrings(item, values, skipBinary, depth + 1),
		);
	}
	return Object.fromEntries(
		Object.entries(node).map(([name, inner]) => [
			name,
			skipBinary && REF_BINARY_FIELDS.has(name) && typeof inner === "string"
				? inner
				: refScrubStrings(
						inner,
						values,
						name === "_meta" ? false : skipBinary,
						depth + 1,
					),
		]),
	);
}

function refRedactResult(
	result: CallToolResult,
	values: readonly string[],
): CallToolResult {
	if (values.length === 0) return result;
	const structured =
		result.structuredContent === undefined
			? undefined
			: refScrubEnvelope(result.structuredContent, values);
	const rebuildText = structured !== undefined && result.content.length === 1;
	const content = result.content.map((item) => {
		const { type, ...rest } = item;
		const scrubbed = {
			type,
			...(refScrubStrings(rest, values, true) as object),
		};
		return item.type === "text"
			? {
					...scrubbed,
					text: rebuildText
						? JSON.stringify(structured)
						: refRedactString(item.text, values),
				}
			: scrubbed;
	}) as CallToolResult["content"];
	return {
		...result,
		content,
		...(result._meta === undefined
			? {}
			: {
					_meta: refScrubStrings(result._meta, values, false) as NonNullable<
						CallToolResult["_meta"]
					>,
				}),
		...(structured === undefined
			? {}
			: { structuredContent: structured as Record<string, unknown> }),
	};
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/** Characters that change under JSON escaping or percent-encoding. */
const awkwardChar = fc.constantFrom(
	'"',
	"\\",
	" ",
	"&",
	"=",
	"/",
	"+",
	"%",
	"#",
	"\n",
	"\t",
	"é",
	"中",
	"\u{1f511}",
);

const keyChar = fc.oneof(
	{ weight: 4, arbitrary: fc.constantFrom(..."abcXYZ0123456789-_") },
	{ weight: 1, arbitrary: awkwardChar },
);

const keyValue = fc
	.array(keyChar, { minLength: 3, maxLength: 12 })
	.map((chars) => chars.join(""));

const independentKeys = fc.uniqueArray(keyValue, {
	minLength: 1,
	maxLength: 3,
});

const affix = fc
	.array(keyChar, { maxLength: 4 })
	.map((chars) => chars.join(""));

/**
 * A base key a and b = prefix + a + suffix, so b's value contains a's. The
 * pair comes in both orders, and b sometimes carries a's escaped or encoded
 * spelling in place of the plain one.
 */
const nestedKeys = fc
	.tuple(
		keyValue,
		affix,
		affix,
		fc.constantFrom(0, 1, 2),
		fc.boolean(),
		fc.option(keyValue, { nil: undefined }),
	)
	.map(([base, prefix, suffix, form, outerFirst, extra]) => {
		const inner =
			form === 0
				? base
				: form === 1
					? JSON.stringify(base).slice(1, -1)
					: encodeURIComponent(base);
		const outer = `${prefix}${inner}${suffix}`;
		const pair = outerFirst ? [outer, base] : [base, outer];
		return extra === undefined ? pair : [...pair, extra];
	})
	.map((keys) => [...new Set(keys)])
	.filter((keys) => keys.length >= 2);

const keyValues = fc.oneof(
	{ weight: 1, arbitrary: independentKeys },
	{ weight: 1, arbitrary: nestedKeys },
);

/** Filler text, including the marker and a suffix that look like scrub output. */
const filler = fc.constantFrom(
	"",
	" ",
	"id",
	"name",
	"x",
	"-",
	"[REDACTED]",
	"[REDACTED]#2",
	"item 7",
	'say "hi"',
);

/**
 * A string that holds each spelling of a random key in a random place, or none
 * of them. Built from the keys under test so a hit is common, not lucky.
 */
function textAround(keys: readonly string[]): fc.Arbitrary<string> {
	const spelling = fc
		.tuple(fc.constantFrom(...keys), fc.constantFrom(0, 1, 2))
		.map(([key, form]) => {
			if (form === 0) return key;
			if (form === 1) return JSON.stringify(key).slice(1, -1);
			return encodeURIComponent(key);
		});
	return fc
		.array(fc.oneof({ weight: 2, arbitrary: filler }, spelling), {
			maxLength: 4,
		})
		.map((parts) => parts.join(""));
}

/**
 * Property names: the usual key-bearing text, plus names that are special to
 * objects (`__proto__`, `constructor`) or look like scrub output.
 */
function propertyName(keys: readonly string[]): fc.Arbitrary<string> {
	return fc.oneof(
		{ weight: 4, arbitrary: textAround(keys) },
		{
			weight: 1,
			arbitrary: fc.constantFrom(
				"__proto__",
				"constructor",
				"[REDACTED]",
				"[REDACTED]#2",
				"toString",
			),
		},
		{
			weight: 1,
			arbitrary: fc
				.tuple(
					fc.constantFrom("__proto__", "constructor", "[REDACTED]"),
					textAround(keys),
				)
				.map(([name, text]) => `${name}${text}`),
		},
	);
}

function payloadFor(keys: readonly string[]): fc.Arbitrary<unknown> {
	const text = textAround(keys);
	const names = propertyName(keys);
	const { tree } = fc.letrec((tie) => ({
		tree: fc.oneof(
			{ depthSize: "small", maxDepth: 5 },
			text,
			fc.integer(),
			fc.boolean(),
			fc.constant(null),
			fc.array(tie("tree"), { maxLength: 4 }),
			fc.dictionary(names, tie("tree"), { maxKeys: 5 }),
		),
	}));
	return tree;
}

function resultFor(keys: readonly string[]): fc.Arbitrary<CallToolResult> {
	const text = textAround(keys);
	const payload = payloadFor(keys);
	const record = fc.dictionary(propertyName(keys), payload, { maxKeys: 4 });
	const block = fc.oneof(
		text.map((value) => ({ type: "text" as const, text: value })),
		fc
			.tuple(text, text)
			.map(([data, mimeType]) => ({ type: "image" as const, data, mimeType })),
		fc.tuple(text, text, record).map(([uri, name, meta]) => ({
			type: "resource_link" as const,
			uri,
			name,
			_meta: meta,
		})),
	);
	return fc
		.tuple(
			fc.array(block, { minLength: 1, maxLength: 3 }),
			fc.option(record, { nil: undefined }),
			fc.option(record, { nil: undefined }),
			fc.boolean(),
		)
		.map(([content, structuredContent, meta, isError]) => ({
			content,
			...(structuredContent === undefined ? {} : { structuredContent }),
			...(meta === undefined ? {} : { _meta: meta }),
			...(isError ? { isError } : {}),
		})) as fc.Arbitrary<CallToolResult>;
}

const params = { seed: SEED, numRuns: NUM_RUNS };

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

describe("redaction matches the unprepared algorithm", () => {
	it("redactStringValues returns the same text", () => {
		fc.assert(
			fc.property(
				keyValues.chain((keys) =>
					fc.tuple(fc.constant(keys), textAround(keys)),
				),
				([keys, text]) => {
					assert.equal(
						redactStringValues(text, keys),
						refRedactString(text, keys),
					);
				},
			),
			params,
		);
	});

	it("scrubPayload gives the same payload, collision suffixes included", () => {
		fc.assert(
			fc.property(
				keyValues.chain((keys) =>
					fc.tuple(fc.constant(keys), payloadFor(keys)),
				),
				([keys, payload]) => {
					assert.deepStrictEqual(
						scrubPayload(payload, keys),
						refScrubPayload(payload, keys),
					);
				},
			),
			params,
		);
	});

	it("redactResultValues gives the same result", () => {
		fc.assert(
			fc.property(
				keyValues.chain((keys) => fc.tuple(fc.constant(keys), resultFor(keys))),
				([keys, result]) => {
					assert.deepStrictEqual(
						redactResultValues(result, keys),
						refRedactResult(result, keys),
					);
				},
			),
			params,
		);
	});

	it("redactResultValues matches when the only text block mirrors structuredContent", () => {
		fc.assert(
			fc.property(
				keyValues.chain((keys) =>
					fc.tuple(
						fc.constant(keys),
						fc.dictionary(propertyName(keys), payloadFor(keys), {
							maxKeys: 4,
						}),
					),
				),
				([keys, structuredContent]) => {
					const result: CallToolResult = {
						content: [
							{ type: "text", text: JSON.stringify(structuredContent) },
						],
						structuredContent,
					};
					const actual = redactResultValues(result, keys);
					assert.deepStrictEqual(actual, refRedactResult(result, keys));
					const first = actual.content[0];
					assert.ok(first?.type === "text");
					assert.equal(first.text, JSON.stringify(actual.structuredContent));
				},
			),
			params,
		);
	});
});

describe("redaction edge cases against the unprepared algorithm", () => {
	const KEY = 'pk "live" key/1234';

	it("an empty value list changes nothing", () => {
		const payload = { a: [1, "two", { three: KEY }] };
		assert.deepStrictEqual(scrubPayload(payload, []), payload);
		assert.equal(redactStringValues("text", []), "text");
	});

	it("an empty value matches the old split and join", () => {
		const payload = { ab: "cd", e: ["f"] };
		assert.deepStrictEqual(
			scrubPayload(payload, [""]),
			refScrubPayload(payload, [""]),
		);
	});

	it("a string without any spelling comes back unchanged", () => {
		const text = "nothing to see here";
		assert.equal(redactStringValues(text, [KEY, "other-secret"]), text);
	});

	it("a key that merely contains a later key's spelling still scrubs in order", () => {
		const keys = ["abcdef", "[REDACTED]x-abcdef"];
		const text = "abcdef [REDACTED]x-abcdef end";
		assert.equal(redactStringValues(text, keys), refRedactString(text, keys));
	});

	it("keeps an own __proto__ property as a plain key", () => {
		const payload = JSON.parse(
			`{"__proto__": {"note": "${KEY.replaceAll('"', '\\"')}"}, "plain": 1}`,
		);
		const scrubbed = scrubPayload(payload, [KEY]) as Record<string, unknown>;
		assert.deepStrictEqual(scrubbed, refScrubPayload(payload, [KEY]));
		assert.equal(Object.getPrototypeOf(scrubbed), Object.prototype);
		assert.ok(Object.hasOwn(scrubbed, "__proto__"));
	});

	it("numbers colliding scrubbed names in property order", () => {
		const key = "secret key value";
		const payload = {
			"a[REDACTED]": 1,
			[`a${key}`]: 2,
			[`a${encodeURIComponent(key)}`]: 3,
			[`${key}b`]: 4,
			"[REDACTED]b": 5,
		};
		const scrubbed = scrubPayload(payload, [key]);
		assert.deepStrictEqual(scrubbed, refScrubPayload(payload, [key]));
		// Names scrubbing left alone are reserved first, so the scrubbed ones
		// number around them in property order.
		assert.deepStrictEqual(Object.keys(scrubbed as object), [
			"a[REDACTED]",
			"a[REDACTED]#2",
			"a[REDACTED]#3",
			"[REDACTED]b#2",
			"[REDACTED]b",
		]);
	});

	it("replaces a subtree at the depth cap, the same as before", () => {
		const key = "deeply-nested-key-1";
		let deep: unknown = { leaf: key };
		for (let level = 0; level < 70; level += 1) {
			deep = level % 2 === 0 ? { next: deep } : [deep];
		}
		assert.deepStrictEqual(
			scrubPayload(deep, [key]),
			refScrubPayload(deep, [key]),
		);
		assert.ok(!JSON.stringify(scrubPayload(deep, [key])).includes(key));
	});

	it("leaves base64 data and blob fields in content blocks alone", () => {
		const key = "abcdefghijklmnop";
		const result: CallToolResult = {
			content: [
				{ type: "image", data: `xx${key}xx`, mimeType: `image/${key}` },
				{
					type: "resource",
					resource: { uri: key, blob: `yy${key}yy`, mimeType: "text/plain" },
				},
			],
			_meta: { data: key },
		};
		assert.deepStrictEqual(
			redactResultValues(result, [key]),
			refRedactResult(result, [key]),
		);
	});
});
