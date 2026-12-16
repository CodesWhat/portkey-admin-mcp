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
//
// MT33 (scoped Stryker run 49496468963 on dev/0.16 at 001a9a3) left 19
// survivors in src/lib/redact-values.ts. 14 are killed in the "redact-values.ts
// MT33 mutation survivors" block. These 5 cannot change observable behaviour,
// so they have no test. Line numbers are those of that run.
//
// - 55 `redacted.includes(needle)` to true: the check only saves an
//   allocation. When the needle is absent, split(needle).join(marker) hands
//   back the same text, and an empty needle is always found.
// - 78 `name === "__proto__"` to true: defineProperty with a plain data
//   descriptor leaves the same own property that assignment does for every
//   other name, because Object.prototype has no setter or read-only property
//   under any other name, and the target is a fresh object.
// - 108 `scrubbed !== name` to true: scrubbedNames is then always built, which
//   only sends a record with nothing to scrub down the collision path. There
//   every name is reserved as it is and nothing gets a suffix, so the keys,
//   their order and the values are the same.
// - 121 `index < names.length` to `<=`: the extra pass reads undefined on both
//   sides and adds undefined to `taken`, which a string name never matches.
// - 279 `result.structuredContent === undefined` to false: scrubEnvelope on
//   undefined falls through to scrubNode, which returns a non-container as it
//   is, so `structured` is undefined either way.
//
// MT37 (first sharded run 49544165726 on dev/0.16 at ea88621) left the same 5
// survivors in this file, still equivalent in the current code (now lines 64,
// 87, 123, 136 and 292). That run predates #377, which added the lowercase-hex
// spelling and rebuilt scrubEnvelope on scrubRecord, so none of that code was
// mutated in it. The Stryker-style mutants of those lines were applied by hand
// (the conditions, the `-1` depths, the Set contents, the regex and the
// optional chain). 5 survived (`error`'s depth, its name test, its isRecord
// and Array.isArray checks, and the `&&` to `||` between them) and are killed
// in the "MT37 envelope walk" block. These 2 cannot change observable
// behaviour:
//
// - 46 `lowerHex !== encoded` to true: a lowercase spelling equal to the
//   uppercase one is pushed a second time. The first pass has already removed
//   it, and the marker has no `%`, so the second finds nothing.
// - 207 `-1` to `+1` as the depth of scrubEnvelope's scrubRecord call: the depth
//   is only read when no `scrubChild` is given, and this call always gives one.

const SEED = 0x7ed4c7;
const NUM_RUNS = 1000;

// ---------------------------------------------------------------------------
// Reference: the algorithm before the spellings were prepared once
// ---------------------------------------------------------------------------

/** The percent-encoded spelling with its hex digits in lowercase (%2b for %2B). */
function refLowerHex(encoded: string): string {
	let lowered = "";
	for (let index = 0; index < encoded.length; index += 1) {
		const char = encoded[index] as string;
		if (char === "%") {
			lowered += `%${encoded.slice(index + 1, index + 3).toLowerCase()}`;
			index += 2;
		} else {
			lowered += char;
		}
	}
	return lowered;
}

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
			const lowerHex = refLowerHex(encoded);
			if (lowerHex !== encoded) {
				redacted = redacted.split(lowerHex).join(REDACTED_VALUE);
			}
		}
		// The URLSearchParams spelling (`~` as %7E, a space as `+`), with the
		// same lowercase-hex variant.
		const form = new URLSearchParams({ k: value }).toString().slice(2);
		if (form !== value && form !== encoded) {
			redacted = redacted.split(form).join(REDACTED_VALUE);
			const formLower = refLowerHex(form);
			if (formLower !== form) {
				redacted = redacted.split(formLower).join(REDACTED_VALUE);
			}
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
	keepNames: ReadonlySet<string> = new Set(),
	scrubChild?: (name: string, value: unknown) => unknown,
): Record<string, unknown> {
	const entries = Object.entries(record);
	const scrubbedNames = entries.map(([name]) =>
		keepNames.has(name) ? name : refRedactString(name, values),
	);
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
			return [
				scrubbed,
				scrubChild
					? scrubChild(name, inner)
					: refScrubPayload(inner, values, depth + 1),
			];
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
	// Only ok, data and error (and message and details inside error) keep their
	// names. Every other name is scrubbed like a name anywhere else, with the
	// same collision handling. The values start at depth 0.
	return refScrubRecord(
		envelope,
		values,
		-1,
		new Set(["ok", "data", "error"]),
		(name, inner) =>
			name === "error" && isRecordLike(inner) && !Array.isArray(inner)
				? refScrubRecord(inner, values, -1, new Set(["message", "details"]))
				: refScrubPayload(inner, values),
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
		.tuple(fc.constantFrom(...keys), fc.constantFrom(0, 1, 2, 3))
		.map(([key, form]) => {
			if (form === 0) return key;
			if (form === 1) return JSON.stringify(key).slice(1, -1);
			if (form === 2) return encodeURIComponent(key);
			return refLowerHex(encodeURIComponent(key));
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

	it("redactResultValues gives the same result for an ok/data/error envelope with extra names", () => {
		fc.assert(
			fc.property(
				keyValues.chain((keys) =>
					fc.tuple(
						fc.constant(keys),
						fc.dictionary(propertyName(keys), payloadFor(keys), {
							maxKeys: 3,
						}),
						fc.dictionary(propertyName(keys), payloadFor(keys), {
							maxKeys: 3,
						}),
						payloadFor(keys),
						textAround(keys),
						fc.boolean(),
					),
				),
				([keys, extras, errorExtras, data, message, failed]) => {
					// Fixed names come after the generated ones, so they win a clash.
					const structuredContent = failed
						? {
								...extras,
								ok: false,
								error: { ...errorExtras, message, details: data },
							}
						: { ...extras, ok: true, data };
					const result: CallToolResult = {
						content: [
							{ type: "text", text: JSON.stringify(structuredContent) },
						],
						structuredContent,
					};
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

describe("redact-values.ts MT33 mutation survivors", () => {
	const KEY = "abcdefghijklmnop";
	const asObject = (inner: unknown) => ({ n: inner });
	const asArray = (inner: unknown) => [inner];

	function chain(
		levels: number,
		leaf: unknown,
		wrap: (inner: unknown) => unknown,
	): unknown {
		let node = leaf;
		for (let level = 0; level < levels; level += 1) {
			node = wrap(node);
		}
		return node;
	}

	/** Property or index hops from the root down to the first string. */
	function hopsToString(root: unknown): number {
		let hops = 0;
		let node = root;
		while (typeof node !== "string") {
			assert.ok(
				typeof node === "object" && node !== null,
				`hit a non-container after ${hops} hops`,
			);
			node = Array.isArray(node) ? node[0] : Object.values(node)[0];
			hops += 1;
		}
		return hops;
	}

	function resultWithMeta(meta: Record<string, unknown>): CallToolResult {
		return { content: [{ type: "text", text: "plain" }], _meta: meta };
	}

	it("does not start with a needle of its own", () => {
		const text = "Stryker was here";
		assert.equal(redactStringValues(text, [KEY]), text);
		assert.deepStrictEqual(scrubPayload({ [text]: [text] }, [KEY]), {
			[text]: [text],
		});
	});

	it("keeps an own __proto__ key an ordinary writable, enumerable and configurable property", () => {
		const payload = JSON.parse('{"__proto__": {"note": "text"}}');
		const scrubbed = scrubPayload(payload, [KEY]) as object;
		assert.deepStrictEqual(
			Object.getOwnPropertyDescriptor(scrubbed, "__proto__"),
			{
				value: { note: "text" },
				writable: true,
				enumerable: true,
				configurable: true,
			},
		);
	});

	it("reserves a name only when scrubbing left it alone, not the original of a name it changed", () => {
		// "RED" is part of the marker, so a scrubbed name can read exactly like
		// another property's original name. That original is gone from the
		// output, so the scrubbed name keeps its plain spelling.
		const payload = { "x[REDACTED]x": 1, xREDx: 2 };
		const scrubbed = scrubPayload(payload, ["RED"]);
		assert.deepStrictEqual(scrubbed, {
			"x[[REDACTED]ACTED]x": 1,
			"x[REDACTED]x": 2,
		});
		assert.deepStrictEqual(Object.keys(scrubbed as object), [
			"x[[REDACTED]ACTED]x",
			"x[REDACTED]x",
		]);
		assert.deepStrictEqual(scrubbed, refScrubPayload(payload, ["RED"]));
	});

	it("cuts scrubPayload at depth 64 below a record whose names were scrubbed too", () => {
		const nested = chain(100, KEY, asObject);
		assert.equal(hopsToString(scrubPayload({ n: nested }, [KEY])), 64);
		const renamed = scrubPayload({ [`${KEY}x`]: nested }, [KEY]);
		assert.deepStrictEqual(Object.keys(renamed as object), ["[REDACTED]x"]);
		assert.equal(hopsToString(renamed), 64);
	});

	it("cuts _meta at depth 64 through objects and through arrays", () => {
		for (const [label, wrap] of [
			["objects", asObject],
			["arrays", asArray],
		] as const) {
			const result = redactResultValues(
				resultWithMeta({ n: chain(99, KEY, wrap) }),
				[KEY],
			);
			assert.equal(hopsToString(result._meta), 64, label);
		}
	});

	it("scrubs a non-string data or blob field in a content block instead of passing it through", () => {
		const block = {
			type: "resource_link",
			name: "link",
			uri: "file:///x",
			blob: { inner: KEY },
			data: [KEY, { deeper: KEY }],
		} as unknown as CallToolResult["content"][number];
		const result = redactResultValues(
			{ content: [block, { type: "text", text: "plain" }] },
			[KEY],
		);
		assert.deepStrictEqual(result.content[0], {
			type: "resource_link",
			name: "link",
			uri: "file:///x",
			blob: { inner: REDACTED_VALUE },
			data: [REDACTED_VALUE, { deeper: REDACTED_VALUE }],
		});
	});

	it("scrubs a data string inside a content block's own _meta while the block's data stays", () => {
		const result = redactResultValues(
			{
				content: [
					{
						type: "image",
						data: `xx${KEY}xx`,
						mimeType: "image/png",
						_meta: { data: KEY, nested: { data: KEY } },
					},
				],
			},
			[KEY],
		);
		assert.deepStrictEqual(result.content[0], {
			type: "image",
			data: `xx${KEY}xx`,
			mimeType: "image/png",
			_meta: { data: REDACTED_VALUE, nested: { data: REDACTED_VALUE } },
		});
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

describe("redact-values.ts MT37 envelope walk", () => {
	// "ess" sits inside "message" and "stress", so a name that is scrubbed shows.
	const KEY = "ess";

	function envelope(structured: Record<string, unknown>): CallToolResult {
		return {
			content: [{ type: "text", text: JSON.stringify(structured) }],
			structuredContent: structured,
		};
	}

	function structuredOf(result: CallToolResult): Record<string, unknown> {
		return result.structuredContent as Record<string, unknown>;
	}

	/** Object hops down `n` properties, and what sits where the chain stops. */
	function descendN(root: unknown): { hops: number; end: unknown } {
		let node = root;
		let hops = 0;
		while (typeof node === "object" && node !== null && "n" in node) {
			node = (node as { n: unknown }).n;
			hops += 1;
		}
		return { hops, end: node };
	}

	function chainN(levels: number, leaf: unknown): unknown {
		let node = leaf;
		for (let level = 0; level < levels; level += 1) node = { n: node };
		return node;
	}

	it("scrubs an error that isn't an object as the kind of value it is", () => {
		const cases: Array<[unknown, unknown]> = [
			[`failed ${KEY}`, "failed [REDACTED]"],
			[null, null],
			[42, 42],
			[
				[`a ${KEY}`, "b"],
				["a [REDACTED]", "b"],
			],
		];
		for (const [error, expected] of cases) {
			const out = redactResultValues(envelope({ ok: false, error }), [KEY]);

			assert.deepStrictEqual(
				structuredOf(out),
				{ ok: false, error: expected },
				JSON.stringify(error),
			);
			assert.deepStrictEqual(out.content, [
				{ type: "text", text: JSON.stringify({ ok: false, error: expected }) },
			]);
		}
	});

	it("scrubs the property names of a record under data and keeps those of error", () => {
		const out = redactResultValues(
			envelope({
				ok: false,
				data: { message: "m", details: "d", stress: "s" },
				error: { message: `has ${KEY}`, details: `and ${KEY}`, stress: "s" },
			}),
			[KEY],
		);

		assert.deepStrictEqual(structuredOf(out), {
			ok: false,
			data: { "m[REDACTED]age": "m", details: "d", "str[REDACTED]": "s" },
			error: {
				message: "has [REDACTED]",
				details: "and [REDACTED]",
				"str[REDACTED]": "s",
			},
		});
	});

	it("walks the values under data and the fields of error from depth 0", () => {
		const out = structuredOf(
			redactResultValues(
				envelope({
					ok: false,
					data: chainN(100, "leaf"),
					error: { message: "m", details: chainN(100, "leaf") },
				}),
				[KEY],
			),
		);

		assert.deepStrictEqual(descendN(out.data), {
			hops: 64,
			end: REDACTED_VALUE,
		});
		assert.deepStrictEqual(
			descendN((out.error as { details: unknown }).details),
			{ hops: 64, end: REDACTED_VALUE },
		);
	});
});

describe("redact-values.ts SR4 collision numbering", () => {
	it("numbers colliding names in order and skips a suffix an untouched name holds", () => {
		const out = scrubPayload(
			{ k1: 1, k2: 2, k3: 3, "[REDACTED]#3": 4, k4: 5 },
			["k1", "k2", "k3", "k4"],
		);

		assert.deepStrictEqual(Object.entries(out as Record<string, number>), [
			["[REDACTED]", 1],
			["[REDACTED]#2", 2],
			["[REDACTED]#4", 3],
			["[REDACTED]#3", 4],
			["[REDACTED]#5", 5],
		]);
	});

	it("numbers each base name on its own counter", () => {
		const out = scrubPayload({ ak1: 1, ak2: 2, bk1: 3, bk2: 4, ak3: 5 }, [
			"k1",
			"k2",
			"k3",
		]);

		assert.deepStrictEqual(Object.entries(out as Record<string, number>), [
			["a[REDACTED]", 1],
			["a[REDACTED]#2", 2],
			["b[REDACTED]", 3],
			["b[REDACTED]#2", 4],
			["a[REDACTED]#3", 5],
		]);
	});

	it("scrubs 20,000 colliding names in linear time", () => {
		const letters = "abcdefghijklmnopqrstuvwxyz".split("");
		const record: Record<string, number> = {};
		const count = 20_000;
		for (let i = 0; i < count; i += 1) {
			let name = "";
			let rest = i;
			for (let k = 0; k < 4; k += 1) {
				name += letters[rest % 26];
				rest = Math.floor(rest / 26);
			}
			record[name] = i;
		}

		const start = performance.now();
		const out = scrubPayload(record, letters) as Record<string, number>;
		const elapsed = performance.now() - start;

		const keys = Object.keys(out);
		assert.equal(keys.length, count);
		assert.equal(keys[0], `${REDACTED_VALUE.repeat(4)}`);
		assert.equal(keys[count - 1], `${REDACTED_VALUE.repeat(4)}#${count}`);
		// The quadratic version took about 30 s here.
		assert.ok(elapsed < 2000, `took ${elapsed.toFixed(0)} ms`);
	});
});

// MT41 (scoped local run on 0fb7ce9) over the lines SR4 and PF1 changed in
// src/lib/redact-values.ts left 7 survivors. 1 is killed in the "MT41" block
// below. These 6 cannot change observable behaviour, so they have no test.
// Line numbers are those of that run.
//
// - 33 `const needles: Needle[] = []` to `["Stryker was here"]`: that string
//   has no `pattern` and no `text`, so scrubText asks `includes(undefined)`,
//   which looks for the word "undefined", and then `split(undefined)`, which
//   doesn't split. The text comes back as it was.
// - 46 `encoded !== value` to true: a spelling equal to the value gets a
//   pattern needle ahead of its plain one. The pattern is the value with its
//   regex characters escaped, so it removes the same text, and the plain
//   needle then finds nothing left.
// - 78 `lower === upper` to false in hexClass: a digit gets the class `[22]`
//   instead of `2`, which matches the same single character.
// - 91 `redacted.includes("%")` to true, and 91 its `"%"` to "": the check only
//   saves a regex pass. A pattern that finds nothing leaves the text as it was.
// - 94 `redacted.includes(needle.text)` to true: the check only saves an
//   allocation. A needle the text lacks leaves it unchanged through
//   split(needle).join(marker).

describe("redact-values.ts MT41 regex characters", () => {
	it("matches the regex characters of a percent-encoded value literally", () => {
		// encodeURIComponent keeps . * ( ) and escapes +, so the encoded spelling
		// mixes both kinds.
		const value = "a.b+c(d)*e";
		assert.equal(
			redactStringValues("x a.b%2bc(d)*e y", [value]),
			`x ${REDACTED_VALUE} y`,
		);
		assert.equal(
			redactStringValues("x a.b%2Bc(d)*e y", [value]),
			`x ${REDACTED_VALUE} y`,
		);
		// A `.` in the value is a dot, not any character.
		assert.equal(
			redactStringValues("x aXb%2bc(d)*e y", [value]),
			"x aXb%2bc(d)*e y",
		);
		// `(d)` keeps its parentheses rather than being a group.
		assert.equal(
			redactStringValues("x a.b%2bcd*e y", [value]),
			"x a.b%2bcd*e y",
		);
	});
});
