import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import fc from "fast-check";
import {
	findListPayload,
	nextPageFor,
	prefixTextSizer,
	replaceListItems,
	takeListItems,
} from "../src/lib/list-truncation.js";
import { createMcpServer } from "../src/lib/mcp-server.js";
import { measureToolResultBytes } from "../src/tools/index.js";

// Property-based tests for the paged list previews. The unit tests in
// result-previews.test.ts walk one fixed 500-item list and sweep the page
// arithmetic. These generate the payloads, caps, page sizes and starting pages
// and check the contract in src/lib/list-truncation.ts and in the
// truncateListResult wrapper in src/tools/index.ts, which is only reachable
// through a registered tool, so those run against the real wrapper over a
// stubbed fetch.
//
// The oracle for the wrapper is independent of it: sizes are recomputed from
// the documented measure (the escaped text block, the raw text, the notice
// block and the _meta copy), and the walk compares what a client following
// the hints receives with the corpus the stub serves.
//
// The seed is fixed so CI is deterministic. A failing property prints the seed,
// the shrunk counterexample and its path. Replay it with
// `fc.assert(prop, { seed, path })`.

const SEED = 0x7a9e_d3c1;
const NUM_RUNS = 200;
fc.configureGlobal({ seed: SEED, numRuns: NUM_RUNS });

// ---------------------------------------------------------------------------
// Generators for the pure helpers.
// ---------------------------------------------------------------------------

/** Keys that matter to the code: prototype names, and `total`, which is read. */
const RESERVED_KEYS = [
	"total",
	"__proto__",
	"constructor",
	"toString",
	"hasOwnProperty",
	"valueOf",
] as const;
const LIST_FIELD_KEYS = ["data", "items", "results"] as const;

const plainKey = fc.stringMatching(/^[a-z][a-z0-9_]{0,6}$/);
const anyKey = fc.oneof(
	{ weight: 4, arbitrary: plainKey },
	{ weight: 1, arbitrary: fc.constantFrom(...RESERVED_KEYS) },
);
const listFieldKey = fc.oneof(anyKey, fc.constantFrom(...LIST_FIELD_KEYS));

type Fields = Array<[string, unknown]>;

/** An object with own data properties, so `__proto__` stays a plain key. */
function record(fields: Fields): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of fields) {
		Object.defineProperty(out, key, {
			value,
			enumerable: true,
			writable: true,
			configurable: true,
		});
	}
	return out;
}

function ownValue(object: unknown, key: string): unknown {
	return Object.getOwnPropertyDescriptor(object, key)?.value;
}

function deepFreeze<T>(value: T): T {
	if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const key of Reflect.ownKeys(value)) {
			deepFreeze(Object.getOwnPropertyDescriptor(value, key)?.value);
		}
	}
	return value;
}

const leaf = fc.oneof(
	fc.string({ maxLength: 6 }),
	fc.integer(),
	fc.boolean(),
	fc.constant(null),
);

function objectOf(value: fc.Arbitrary<unknown>) {
	return fc
		.uniqueArray(fc.tuple(anyKey, value), {
			selector: (entry) => entry[0],
			maxLength: 3,
		})
		.map((entries) => record(entries));
}

const objectItem = objectOf(leaf);
const listItem = fc.oneof(leaf, objectItem);
const listItems = fc.array(listItem, { maxLength: 8 });
/** A field value that is not an array, but may hold arrays one level down. */
const otherValue = fc.oneof(
	leaf,
	objectItem,
	objectOf(fc.array(leaf, { maxLength: 3 })),
);
/** A nested array is the one item shape the docs rule out. */
const badItem = fc.array(leaf, { maxLength: 2 });

const listTool = fc.stringMatching(/^list_[a-z_]{0,8}$/);
const otherTool = fc.oneof(
	fc.stringMatching(/^(get|create|update|delete|run|render)_[a-z_]{1,8}$/),
	fc.constantFrom("", "list", "listing", "List_x", "lis_t", "relist_x"),
);
const anyTool = fc.oneof(listTool, otherTool);

function isListTool(toolName: string): boolean {
	return toolName.startsWith("list_");
}

function insertAt<T>(items: readonly T[], index: number, item: T): T[] {
	const at = Math.min(index, items.length);
	return [...items.slice(0, at), item, ...items.slice(at)];
}

/** An object with exactly one array field, among other non-array fields. */
const singleListObject = fc
	.record({
		key: listFieldKey,
		items: listItems,
		others: fc.uniqueArray(fc.tuple(anyKey, otherValue), {
			selector: (entry) => entry[0],
			maxLength: 4,
		}),
		total: fc.oneof(
			fc.constant(undefined),
			fc.integer(),
			fc.string({ maxLength: 3 }),
			fc.constant(null),
		),
		position: fc.nat(4),
	})
	.map(({ key, items, others, total, position }) => {
		const rest = others.filter(([name]) => name !== key && name !== "total");
		if (total !== undefined && key !== "total") rest.push(["total", total]);
		const fields = insertAt<[string, unknown]>(rest, position, [key, items]);
		return { key, items, rest, payload: record(fields) };
	});

describe("findListPayload", () => {
	it("takes a top-level array of objects and primitives, for any tool", () => {
		fc.assert(
			fc.property(anyTool, listItems, (tool, items) => {
				assert.deepStrictEqual(findListPayload(tool, items), {
					field: undefined,
					items,
					total: undefined,
				});
			}),
		);
	});

	it("rejects a top-level array holding a nested array", () => {
		fc.assert(
			fc.property(
				anyTool,
				listItems,
				badItem,
				fc.nat(8),
				(tool, items, bad, position) => {
					const payload = insertAt<unknown>(items, position, bad);
					assert.equal(findListPayload(tool, payload), undefined);
				},
			),
		);
	});

	it("takes one array field: any name on a list_ tool, data/items/results elsewhere", () => {
		fc.assert(
			fc.property(anyTool, singleListObject, (tool, shape) => {
				const eligible =
					isListTool(tool) ||
					(LIST_FIELD_KEYS as readonly string[]).includes(shape.key);
				const found = findListPayload(tool, shape.payload);
				if (!eligible) {
					assert.equal(found, undefined);
					return;
				}
				const total = shape.rest.find(([name]) => name === "total")?.[1];
				assert.deepStrictEqual(found, {
					field: shape.key,
					items: shape.items,
					total: typeof total === "number" ? total : undefined,
				});
			}),
		);
	});

	it("rejects an object whose one array field holds a nested array", () => {
		fc.assert(
			fc.property(listTool, singleListObject, badItem, (tool, shape, bad) => {
				const fields = Object.entries(shape.payload).map(
					([name, value]): [string, unknown] =>
						name === shape.key && Array.isArray(value)
							? [name, [...value, bad]]
							: [name, value],
				);
				assert.equal(findListPayload(tool, record(fields)), undefined);
			}),
		);
	});

	it("rejects an object with two or more array fields, whatever they are named", () => {
		fc.assert(
			fc.property(
				anyTool,
				fc.uniqueArray(fc.tuple(listFieldKey, listItems), {
					selector: (entry) => entry[0],
					minLength: 2,
					maxLength: 4,
				}),
				fc.uniqueArray(fc.tuple(anyKey, otherValue), {
					selector: (entry) => entry[0],
					maxLength: 3,
				}),
				(tool, arrays, others) => {
					const taken = new Set(arrays.map(([name]) => name));
					const rest = others.filter(([name]) => !taken.has(name));
					assert.equal(
						findListPayload(tool, record([...arrays, ...rest])),
						undefined,
					);
				},
			),
		);
	});

	it("rejects a non-list tool's one data array when another array sits beside it", () => {
		fc.assert(
			fc.property(
				otherTool,
				fc.constantFrom(...LIST_FIELD_KEYS),
				plainKey.filter(
					(name) => !(LIST_FIELD_KEYS as readonly string[]).includes(name),
				),
				listItems,
				listItems,
				(tool, key, extra, items, more) => {
					const payload = record([
						[key, items],
						[extra, more],
					]);
					assert.equal(findListPayload(tool, payload), undefined);
				},
			),
		);
	});

	it("rejects an object with no array field, even when arrays sit one level down", () => {
		fc.assert(
			fc.property(
				anyTool,
				fc.uniqueArray(fc.tuple(anyKey, otherValue), {
					selector: (entry) => entry[0],
					maxLength: 5,
				}),
				(tool, fields) => {
					assert.equal(findListPayload(tool, record(fields)), undefined);
				},
			),
		);
	});

	it("rejects anything that is neither an array nor an object", () => {
		fc.assert(
			fc.property(
				anyTool,
				fc.oneof(
					fc.constant(null),
					fc.constant(undefined),
					fc.integer(),
					fc.string(),
					fc.boolean(),
				),
				(tool, payload) => {
					assert.equal(findListPayload(tool, payload), undefined);
				},
			),
		);
	});

	it("is not confused by prototype-named own keys", () => {
		const viaJson = JSON.parse(
			'{"__proto__":[{"a":1}],"constructor":{"b":2},"total":3}',
		) as unknown;
		assert.deepStrictEqual(findListPayload("list_x", viaJson), {
			field: "__proto__",
			items: [{ a: 1 }],
			total: 3,
		});
		assert.equal(findListPayload("get_x", viaJson), undefined);

		const ctor = JSON.parse('{"constructor":[1,2]}') as unknown;
		assert.deepStrictEqual(findListPayload("list_x", ctor), {
			field: "constructor",
			items: [1, 2],
			total: undefined,
		});

		// A plain object has `constructor` and `toString` inherited, not owned.
		assert.equal(findListPayload("list_x", { a: 1 }), undefined);
		assert.equal(findListPayload("list_x", {}), undefined);

		const bare = Object.assign(Object.create(null) as object, {
			data: [1],
		});
		assert.deepStrictEqual(findListPayload("get_x", bare), {
			field: "data",
			items: [1],
			total: undefined,
		});
	});
});

describe("takeListItems", () => {
	const topLevel = listItems.map((items) => ({ payload: items as unknown }));
	const inObject = singleListObject.map((shape) => ({
		payload: shape.payload as unknown,
	}));

	it("cuts only the list to its first n items, leaving every other field and the input untouched", () => {
		fc.assert(
			fc.property(
				fc.oneof(topLevel, inObject),
				fc.nat(),
				({ payload }, pick) => {
					const snapshot = structuredClone(payload);
					deepFreeze(payload);
					const list = findListPayload("list_things", payload);
					assert.ok(list, "the generated payload is list-shaped");
					const count = pick % (list.items.length + 1);

					const out = takeListItems(payload, list, count);

					assert.notStrictEqual(out, payload);
					const kept = list.items.slice(0, count);
					if (list.field === undefined) {
						assert.ok(Array.isArray(out));
						assert.deepStrictEqual(out, kept);
					} else {
						assert.equal(Object.getPrototypeOf(out), Object.prototype);
						assert.deepStrictEqual(
							Object.keys(out as object),
							Object.keys(payload as object),
						);
						for (const key of Object.keys(payload as object)) {
							const expected: unknown =
								key === list.field ? kept : ownValue(payload, key);
							assert.deepStrictEqual(ownValue(out, key), expected, key);
						}
					}
					assert.deepStrictEqual(payload, snapshot);
					assert.deepStrictEqual(
						Object.keys(payload as object),
						Object.keys(snapshot as object),
					);
				},
			),
		);
	});
});

// PF1: prefixTextSizer replaced a serialise-and-measure per candidate in the
// truncation search. The oracle is the old way: serialise the real prefix with
// takeListItems and measure it with the cap's own measureToolResultBytes.
describe("prefixTextSizer against serialising each prefix", () => {
	const TRICKY: string[] = [
		'"',
		"\\",
		"\\u0041",
		"\n\r\t",
		String.fromCharCode(0),
		String.fromCharCode(0x1f),
		String.fromCharCode(0x7f),
		String.fromCharCode(0xe9),
		String.fromCharCode(0x2028, 0x2029),
		String.fromCharCode(0xd83d, 0xde00),
		// A lone high surrogate, then a lone low one.
		String.fromCharCode(0xd83d),
		String.fromCharCode(0xde00),
		// A high surrogate at the end of one string and a low at the start of the
		// next would pair if the pieces were joined as raw text.
		`a${String.fromCharCode(0xd83d)}`,
		`${String.fromCharCode(0xde00)}b`,
		`"${String.fromCharCode(0x4e2d, 0x6587)}\\"`,
	];
	const hardString = fc.oneof(
		fc.string({ unit: "binary", maxLength: 8 }),
		fc.constantFrom(...TRICKY),
	);
	const hardLeaf = fc.oneof(
		hardString,
		fc.integer(),
		fc.double(),
		fc.boolean(),
		fc.constant(null),
	);
	const hardObject = fc
		.uniqueArray(
			fc.tuple(
				hardString,
				fc.oneof(
					hardLeaf,
					fc.constant(undefined),
					fc.array(hardLeaf, { maxLength: 3 }),
				),
			),
			{ selector: (entry) => entry[0], maxLength: 3 },
		)
		.map((entries) => record(entries));
	// undefined is not a list item, but the sizer takes whatever it is given and
	// serialises it as `null`, the way an array does.
	const hardItems = fc.array(
		fc.oneof(hardLeaf, hardObject, fc.constant(undefined)),
		{ maxLength: 8 },
	);
	const shape = fc.oneof(
		fc.constant<{ field: string | undefined; others: Fields }>({
			field: undefined,
			others: [],
		}),
		fc.record({
			field: hardString,
			others: fc.array(fc.tuple(hardString, hardLeaf), { maxLength: 3 }),
		}),
	);

	function textBlock(text: string) {
		return { content: [{ type: "text" as const, text }] };
	}

	it("gives the measured size of every prefix, whatever the text holds", () => {
		fc.assert(
			fc.property(
				hardItems,
				shape,
				hardString,
				(items, { field, others }, note) => {
					const rest = others.filter(([name]) => name !== field);
					const payload =
						field === undefined
							? items
							: record([["note", note], ...rest, [field, items]]);
					const list = { field, items, total: undefined };
					const render = (listValue: unknown) => ({
						ok: true,
						data: replaceListItems(payload, list, listValue),
						tail: note,
					});

					const sizeOf = prefixTextSizer(items, render);
					assert.ok(sizeOf);
					for (let count = 0; count <= items.length; count += 1) {
						const text = JSON.stringify({
							ok: true,
							data: takeListItems(payload, list, count),
							tail: note,
						});
						assert.equal(
							sizeOf(count),
							measureToolResultBytes(textBlock(text)),
							`count ${count} of ${items.length}`,
						);
					}
				},
			),
		);
	});

	it("sizes a fixed list of awkward items the same as serialising it", () => {
		const items = [
			{
				id: 1,
				text: 'say "hi" \\ bye',
				emoji: String.fromCharCode(0xd83d, 0xde00),
			},
			null,
			String.fromCharCode(0xd83d),
			{ nested: { deep: [1, 2, { a: "\n" }] }, gone: undefined },
			42,
		];
		const payload = { total: 5, servers: items, page: { current_page: 0 } };
		const list = { field: "servers", items, total: 5 };
		const render = (listValue: unknown) => ({
			ok: true,
			data: replaceListItems(payload, list, listValue),
		});
		const sizeOf = prefixTextSizer(items, render);
		assert.ok(sizeOf);
		const expected = [0, 1, 2, 3, 4, 5].map((count) =>
			measureToolResultBytes(
				textBlock(
					JSON.stringify({
						ok: true,
						data: takeListItems(payload, list, count),
					}),
				),
			),
		);
		assert.deepEqual(
			[0, 1, 2, 3, 4, 5].map((count) => sizeOf(count)),
			expected,
		);
	});

	it("gives up when the list can't be found exactly once in the text", () => {
		const items = [{ a: 1 }, { a: 2 }];
		assert.equal(
			prefixTextSizer(items, () => ({ ok: true })),
			undefined,
		);
		assert.equal(
			prefixTextSizer(items, (listValue) => [listValue, listValue]),
			undefined,
		);
		assert.equal(
			prefixTextSizer(items, () => undefined),
			undefined,
		);
	});

	// SR5: the sizer used to tabulate every item of the list, so millions of
	// tiny items under the 8 MiB upstream limit cost tens of MiB of tables. A
	// prefix over the cap can never fit, and prefixes only grow, so the table
	// stops at the first count that is over it.
	describe("with a cap", () => {
		const wrap = (listValue: unknown) => ({ ok: true, data: listValue });

		it("tabulates a 2,000,000-item list of small numbers only up to the cap", () => {
			const items = Array.from({ length: 2_000_000 }, (_, index) => index % 10);
			const cap = 1024 * 1024;
			const sizeOf = prefixTextSizer(items, wrap, cap);
			assert.ok(sizeOf);
			// Each item takes at least 4 bytes of the measure: its digit and a comma,
			// raw and escaped.
			assert.ok(sizeOf.measured > 0);
			assert.ok(
				sizeOf.measured <= Math.ceil(cap / 4) + 1,
				`${sizeOf.measured} items tabulated`,
			);
			assert.ok(sizeOf.measured < items.length / 4);
			assert.ok(sizeOf(sizeOf.measured) > cap);
			assert.ok(sizeOf(sizeOf.measured - 1) <= cap);
			assert.ok(sizeOf(items.length) > cap);
		});

		it("tabulates the whole list when no cap is given or the list fits", () => {
			const items = Array.from({ length: 1000 }, (_, index) => index);
			assert.equal(prefixTextSizer(items, wrap)?.measured, 1000);
			const whole = prefixTextSizer(items, wrap);
			assert.ok(whole);
			assert.equal(prefixTextSizer(items, wrap, whole(1000))?.measured, 1000);
			assert.equal(
				prefixTextSizer(items, wrap, whole(1000) - 1)?.measured,
				1000,
			);
			assert.equal(prefixTextSizer([], wrap, 10)?.measured, 0);
		});

		it("picks the same count as measuring each prefix when the cap lands mid-list", () => {
			const items = Array.from({ length: 40 }, (_, index) => ({
				id: index,
				text: `item ${"x".repeat(index % 7)} "${index}"`,
			}));
			const payload = { total: 40, rows: items };
			const list = { field: "rows", items, total: 40 };
			const render = (listValue: unknown) => ({
				ok: true,
				data: replaceListItems(payload, list, listValue),
			});
			const exact = (count: number) =>
				measureToolResultBytes(
					textBlock(
						JSON.stringify({
							ok: true,
							data: takeListItems(payload, list, count),
						}),
					),
				);
			const largest = (sizeAt: (count: number) => number, cap: number) => {
				let best = 0;
				for (let count = 1; count <= items.length; count += 1) {
					if (sizeAt(count) <= cap) best = count;
				}
				return best;
			};
			const cap = exact(17) + 3;
			const sizeOf = prefixTextSizer(items, render, cap);
			assert.ok(sizeOf);
			assert.equal(largest(exact, cap), 17);
			assert.equal(largest(sizeOf, cap), 17);
			assert.equal(sizeOf.measured, 18);
			assert.equal(sizeOf(17), exact(17));
			assert.equal(sizeOf(18), exact(18));
			assert.ok(sizeOf(19) > cap);
			assert.ok(sizeOf(items.length) > cap);
		});

		it("agrees with measuring every prefix for any cap: exact when it fits, over the cap when it doesn't", () => {
			fc.assert(
				fc.property(
					hardItems,
					hardString,
					fc.nat({ max: 400 }),
					(items, note, extra) => {
						const render = (listValue: unknown) => ({
							ok: true,
							data: listValue,
							tail: note,
						});
						const exact = (count: number) =>
							measureToolResultBytes(
								textBlock(
									JSON.stringify({
										ok: true,
										data: items.slice(0, count),
										tail: note,
									}),
								),
							);
						const cap = Math.max(0, exact(items.length) - extra);
						const sizeOf = prefixTextSizer(items, render, cap);
						assert.ok(sizeOf);
						for (let count = 0; count <= items.length; count += 1) {
							const wanted = exact(count);
							if (wanted <= cap) {
								assert.equal(sizeOf(count), wanted, `count ${count}`);
							} else {
								assert.ok(sizeOf(count) > cap, `count ${count}`);
							}
						}
					},
				),
			);
		});
	});
});

// MT42: the Stryker pass over takeListItems, prefixTextSizer and the sizer call
// in truncateListResult (178 mutants across the three scopes, 4 of 13 survivors
// here). The cap boundary and the call in tools/index.ts are killed below.
// One is equivalent:
// - list-truncation.ts:136:34 MethodExpression, dropping `.slice(2)` from the
//   marker. The slice only cuts the leading "0." off the random digits. The
//   marker is still a unique `__list_prefix_..__` string, which is all the
//   search for it needs, and a "." needs no escaping in JSON.
describe("MT42 prefixTextSizer at the cap boundary", () => {
	const items = Array.from({ length: 6 }, (_, index) => ({ id: index }));
	const render = (list: unknown): unknown => ({ ok: true, data: list });

	it("tabulates one item past a prefix that is exactly the cap, and sizes it", () => {
		const unbounded = prefixTextSizer(items, render);
		assert.ok(unbounded);
		const cap = unbounded(3);
		const sizer = prefixTextSizer(items, render, cap);
		assert.ok(sizer);
		// Three items fit exactly, so the table keeps going until the fourth,
		// which is the first one over.
		assert.equal(sizer.measured, 4);
		assert.equal(sizer(3), cap);
		assert.equal(sizer(4), unbounded(4));
		assert.ok(sizer(4) > cap);
		assert.equal(sizer(5), Number.POSITIVE_INFINITY);
	});

	it("stops at the first item over a cap that sits between two prefixes", () => {
		const unbounded = prefixTextSizer(items, render);
		assert.ok(unbounded);
		const sizer = prefixTextSizer(items, render, unbounded(3) - 1);
		assert.ok(sizer);
		assert.equal(sizer.measured, 3);
		assert.equal(sizer(3), unbounded(3));
		assert.equal(sizer(4), Number.POSITIVE_INFINITY);
	});
});

// CV35: the closing `return undefined` of nextPageFor (after its loop) has no
// test because it can't run. The guard above the loop admits only safe integers
// of at least 1, so the loop always starts at a size of at least 1 and size 1
// divides every offset. Every input the function can't page is already refused
// by that guard and covered below.
describe("nextPageFor over the whole safe-integer range", () => {
	function largestDivisorAtMost(offset: number, limit: number): number {
		for (let size = Math.min(limit, offset); size >= 1; size -= 1) {
			if (offset % size === 0) return size;
		}
		throw new Error("1 divides everything");
	}

	it("lands exactly on base + n, with 1 <= page_size <= n, and page_size is the largest such divisor", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 3000 }),
				fc.double({ min: 0, max: 1, noNaN: true }),
				fc.boolean(),
				(returned, fraction, atTheTop) => {
					const room = Number.MAX_SAFE_INTEGER - returned;
					const base = atTheTop ? room : Math.floor(fraction * room);
					const hint = nextPageFor(base + returned, returned);
					assert.ok(hint);
					assert.ok(Number.isSafeInteger(hint.current_page));
					assert.ok(hint.page_size >= 1 && hint.page_size <= returned);
					assert.equal(hint.current_page * hint.page_size, base + returned);
					assert.equal(
						hint.page_size,
						largestDivisorAtMost(base + returned, returned),
					);
				},
			),
		);
	});

	it("names a page_size within 1..max whatever the offset, even one bigger than what came back", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 1000 }),
				fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
				(max, offset) => {
					const hint = nextPageFor(offset, max);
					assert.ok(hint);
					assert.ok(hint.page_size >= 1 && hint.page_size <= max);
					assert.equal(hint.current_page * hint.page_size, offset);
					assert.ok(Number.isSafeInteger(hint.current_page));
					assert.equal(hint.page_size, largestDivisorAtMost(offset, max));
				},
			),
		);
	});

	it("keeps an offset within the max as one page", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 1000 }),
				fc.double({ min: 0, max: 1, noNaN: true }),
				(max, fraction) => {
					const offset = 1 + Math.floor(fraction * (max - 1));
					assert.deepEqual(nextPageFor(offset, max), {
						page_size: offset,
						current_page: 1,
					});
				},
			),
		);
	});

	it("gives no hint for an offset or size that isn't a positive safe integer", () => {
		const badNumber = fc.oneof(
			fc.integer({ min: -1000, max: 0 }),
			fc.double({ noInteger: true, noNaN: true, noDefaultInfinity: true }),
			fc.integer({ min: Number.MAX_SAFE_INTEGER + 1, max: 2 ** 60 }),
			fc.constantFrom(
				Number.NaN,
				Number.POSITIVE_INFINITY,
				Number.NEGATIVE_INFINITY,
			),
		);
		const goodNumber = fc.integer({ min: 1, max: 5000 });
		fc.assert(
			fc.property(
				badNumber,
				goodNumber,
				fc.boolean(),
				(bad, good, badIsOffset) => {
					assert.equal(
						badIsOffset ? nextPageFor(bad, good) : nextPageFor(good, bad),
						undefined,
					);
				},
			),
		);
	});
});

// ---------------------------------------------------------------------------
// The wrapper, driven through a registered tool over a stubbed fetch.
// ---------------------------------------------------------------------------

type Domain = "egress-allowlist" | "workspaces";

interface Block {
	type: string;
	text: string;
}

interface ToolOutcome {
	isError?: boolean;
	content: Block[];
	structuredContent?: Record<string, unknown>;
	_meta?: Record<string, unknown>;
}

interface Notice {
	truncated: boolean;
	returned: number;
	available: number;
	total?: number;
	reason: string;
	continuation: unknown;
}

interface Args {
	page_size?: number;
	current_page?: number;
}

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const NARROW_HINT =
	"Narrow the request with filters or a shorter time range, or raise PORTKEY_MAX_TOOL_RESULT_BYTES.";

/** What the stubbed upstream answers with; each property run sets it. */
let upstream: (url: URL) => unknown = () => ({});
let client: Client | undefined;
let closeServer: (() => Promise<unknown>) | undefined;

before(async () => {
	process.env.PORTKEY_API_KEY = "test-key-property-list-truncation";
	// Thousands of generated calls would otherwise log a line each.
	process.env.LOG_LEVEL = "error";
	delete process.env.PORTKEY_BASE_URL;
	delete process.env.PORTKEY_MAX_UPSTREAM_BODY_BYTES;
	delete process.env.PORTKEY_MAX_TOOL_RESULT_BYTES;
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = new URL(String(input instanceof Request ? input.url : input));
		return new Response(JSON.stringify(upstream(url)), {
			headers: { "content-type": "application/json" },
		});
	}) as typeof globalThis.fetch;

	const { server } = createMcpServer({
		toolDomains: ["egress-allowlist", "workspaces"] satisfies Domain[],
	});
	client = new Client({ name: "property-list-truncation", version: "1.0.0" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	await server.connect(serverTransport);
	await client.connect(clientTransport);
	closeServer = async () =>
		Promise.allSettled([client?.close(), server.close()]);
});

after(async () => {
	await closeServer?.();
	globalThis.fetch = ORIGINAL_FETCH;
	process.env = { ...ORIGINAL_ENV };
});

async function callTool(name: string, args: object): Promise<ToolOutcome> {
	assert.ok(client, "the shared client is connected");
	return (await client.callTool({
		name,
		arguments: { ...args },
	})) as ToolOutcome;
}

function setCap(bytes: number): void {
	process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = String(bytes);
}

function parseNotice(result: ToolOutcome): Notice {
	assert.equal(result.content.length, 2);
	assert.equal(result.content[1]?.type, "text");
	return JSON.parse(result.content[1]?.text ?? "{}") as Notice;
}

/** What the cap counts for a plain result: the escaped text plus the raw text. */
function bytesOf(text: string): number {
	return Buffer.byteLength(JSON.stringify(text)) + Buffer.byteLength(text);
}

/** The size of a cut result: its text, the notice block and the _meta copy. */
function keptSize(text: string, notice: unknown): number {
	return (
		bytesOf(text) +
		Buffer.byteLength(
			JSON.stringify({ type: "text", text: JSON.stringify(notice) }),
		) +
		Buffer.byteLength(JSON.stringify({ "portkey/truncated": notice }))
	);
}

function measure(result: ToolOutcome): number {
	return keptSize(result.content[0]?.text ?? "", parseNotice(result));
}

function egressItem(index: number, descriptionLength: number) {
	return {
		id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
		organisation_id: "00000000-0000-4000-8000-0000000000aa",
		domain: `host-${index}.example.com`,
		description: "d".repeat(descriptionLength),
		status: "active",
		created_at: "2026-01-01T00:00:00.000Z",
		object: "egress-allowlist",
	};
}

function groupItem(index: number, nameLength: number) {
	return { id: `group-${index}`, displayName: "g".repeat(nameLength) };
}

/**
 * One generated call: what the stub serves, what the tool is given, and the
 * independent recomputation of the text, notice and ids for any kept count k.
 */
interface Scenario {
	tool: string;
	args: Args;
	fraction: number;
	exact: boolean;
	body: unknown;
	pageLength: number;
	total: number | undefined;
	textOf: (kept: number) => string;
	noticeOf: (kept: number, cap: number) => Record<string, unknown>;
	idsOf: (structured: Record<string, unknown> | undefined) => string[];
	pageIds: string[];
}

const argsArb: fc.Arbitrary<Args> = fc.oneof(
	fc.constant<Args>({}),
	fc
		.record({ page_size: fc.integer({ min: 1, max: 60 }) })
		.map((args): Args => args),
	fc
		.record({
			page_size: fc.integer({ min: 1, max: 60 }),
			current_page: fc.integer({ min: 0, max: 4 }),
		})
		.map((args): Args => args),
	fc.constant<Args>({ current_page: 0 }),
);

const fractionArb = fc.double({ min: 0, max: 1, noNaN: true });

/** The page_size maximum list_egress_allowlist publishes. */
const EGRESS_MAX_PAGE_SIZE = 100;

/**
 * The continuation hint for a cut that kept `kept` items and left the next
 * unseen item at `offset`: the largest page_size the tool allows that lands
 * exactly on it, with a narrowing note when only tiny pages do.
 */
function expectedHint(offset: number, kept: number): unknown {
	const next = nextPageFor(offset, EGRESS_MAX_PAGE_SIZE);
	if (!next) return NARROW_HINT;
	if (next.page_size < 5 && next.page_size * 2 < kept) {
		return {
			...next,
			note: `Offset ${offset} only divides into pages of ${next.page_size}. ${NARROW_HINT}`,
		};
	}
	return next;
}

function egressScenario(input: {
	lengths: number[];
	defaultPageSize: number;
	args: Args;
	fraction: number;
	exact: boolean;
}): Scenario {
	const corpus = input.lengths.map((length, index) =>
		egressItem(index, length),
	);
	const size = input.args.page_size ?? input.defaultPageSize;
	const index = input.args.current_page ?? 0;
	const page = corpus.slice(index * size, index * size + size);
	const total = corpus.length;
	// The call's own page_size is the one its offsets are counted in. The
	// generator only pairs a page above 0 with a page_size.
	const base = index * (input.args.page_size ?? 0);
	return {
		tool: "list_egress_allowlist",
		args: input.args,
		fraction: input.fraction,
		exact: input.exact,
		body: { object: "list", total, data: page },
		pageLength: page.length,
		total,
		textOf: (kept) =>
			JSON.stringify({
				ok: true,
				data: { object: "list", total, data: page.slice(0, kept) },
			}),
		noticeOf: (kept, cap) => ({
			truncated: true,
			returned: kept,
			available: page.length,
			total,
			reason: `result exceeded the ${cap}-byte limit`,
			continuation: expectedHint(base + kept, kept),
		}),
		idsOf: (structured) => {
			const envelope = structured?.data as
				| { data: Array<{ id: string }> }
				| undefined;
			return (envelope?.data ?? []).map((item) => item.id);
		},
		pageIds: page.map((item) => item.id),
	};
}

function groupsScenario(input: {
	lengths: number[];
	fraction: number;
	exact: boolean;
}): Scenario {
	const groups = input.lengths.map((length, index) => groupItem(index, length));
	return {
		tool: "list_scim_groups",
		args: {},
		fraction: input.fraction,
		exact: input.exact,
		body: groups,
		pageLength: groups.length,
		total: undefined,
		textOf: (kept) => JSON.stringify({ ok: true, data: groups.slice(0, kept) }),
		noticeOf: (kept, cap) => ({
			truncated: true,
			returned: kept,
			available: groups.length,
			reason: `result exceeded the ${cap}-byte limit`,
			continuation: NARROW_HINT,
		}),
		idsOf: (structured) =>
			((structured?.data as Array<{ id: string }>) ?? []).map(
				(item) => item.id,
			),
		pageIds: groups.map((item) => item.id),
	};
}

const scenarioArb: fc.Arbitrary<Scenario> = fc.oneof(
	fc
		.record({
			lengths: fc.array(fc.integer({ min: 0, max: 300 }), {
				minLength: 1,
				maxLength: 50,
			}),
			defaultPageSize: fc.integer({ min: 1, max: 60 }),
			args: argsArb,
			fraction: fractionArb,
			exact: fc.boolean(),
		})
		.map(egressScenario),
	fc
		.record({
			lengths: fc.array(fc.integer({ min: 0, max: 300 }), {
				minLength: 1,
				maxLength: 50,
			}),
			fraction: fractionArb,
			exact: fc.boolean(),
		})
		.map(groupsScenario),
);

interface Execution {
	cap: number;
	full: number;
	result: ToolOutcome;
	sizeAt: (kept: number) => number;
	/** Largest k in 1..available-1 whose cut result fits, or 0 when none does. */
	best: number;
}

/**
 * Pick a cap from just under the size of one kept item up to just over the
 * whole result, or exactly the size of some kept count, and call the tool.
 */
async function execute(scenario: Scenario): Promise<Execution> {
	upstream = () => scenario.body;
	const available = scenario.pageLength;
	const full = bytesOf(scenario.textOf(available));
	const sizeWith = (kept: number, cap: number): number =>
		keptSize(scenario.textOf(kept), scenario.noticeOf(kept, cap));

	let cap: number;
	if (available > 1 && scenario.exact) {
		// A cap that is exactly the size of one kept count: the digits of the cap
		// are part of that size, so settle on the fixed point.
		const kept = 1 + Math.floor(scenario.fraction * (available - 1));
		cap = sizeWith(kept, 0);
		for (let i = 0; i < 6; i += 1) cap = sizeWith(kept, cap);
	} else {
		const low = available > 0 ? Math.max(1, sizeWith(1, 0) - 200) : 1;
		cap = Math.floor(low + scenario.fraction * (full + 100 - low));
	}
	setCap(cap);

	const result = await callTool(scenario.tool, scenario.args);
	const sizeAt = (kept: number): number => sizeWith(kept, cap);
	let best = 0;
	for (let kept = 1; kept < available; kept += 1) {
		if (sizeAt(kept) <= cap) best = kept;
	}
	return { cap, full, result, sizeAt, best };
}

describe("a list over the cap, through the wrapper", () => {
	it("keeps the largest prefix that fits: n fits, n + 1 doesn't, and a result that fits is left alone", async () => {
		await fc.assert(
			fc.asyncProperty(scenarioArb, async (scenario) => {
				const { cap, full, result, sizeAt, best } = await execute(scenario);

				if (full <= cap) {
					assert.equal(result.content.length, 1);
					assert.equal(
						result.content[0]?.text,
						scenario.textOf(scenario.pageLength),
					);
					assert.equal(result._meta, undefined);
					return;
				}
				if (best === 0) {
					// Not even one item fits (or there is nothing to keep).
					assert.equal(result.isError, true);
					assert.equal(result.content.length, 1);
					assert.match(result.content[0]?.text ?? "", /Nothing was truncated/);
					assert.equal(result._meta, undefined);
					return;
				}

				assert.notEqual(result.isError, true, JSON.stringify(result.content));
				const notice = parseNotice(result);
				assert.equal(notice.returned, best);
				assert.ok(sizeAt(best) <= cap);
				assert.ok(
					sizeAt(best + 1) > cap,
					`${best + 1} items would still fit under ${cap}`,
				);
				assert.equal(measure(result), sizeAt(best));
				assert.ok(measure(result) <= cap);
				assert.equal(result.content[0]?.text, scenario.textOf(best));
				assert.deepStrictEqual(
					scenario.idsOf(result.structuredContent),
					scenario.pageIds.slice(0, best),
				);
			}),
		);
	});

	it("reports returned, available and total that match the payload, in the text block and in _meta", async () => {
		await fc.assert(
			fc.asyncProperty(scenarioArb, async (scenario) => {
				const { cap, full, result, best } = await execute(scenario);
				if (full <= cap || best === 0) return;

				const notice = parseNotice(result);
				assert.equal(notice.truncated, true);
				assert.equal(notice.available, scenario.pageLength);
				assert.ok(notice.returned >= 1 && notice.returned < notice.available);
				assert.equal(
					notice.returned,
					scenario.idsOf(result.structuredContent).length,
				);
				assert.equal(notice.reason, `result exceeded the ${cap}-byte limit`);
				if (scenario.total === undefined) {
					assert.equal("total" in notice, false);
				} else {
					assert.equal(notice.total, scenario.total);
				}
				assert.deepStrictEqual(notice, scenario.noticeOf(best, cap));
				assert.deepStrictEqual(result._meta?.["portkey/truncated"], notice);
				assert.deepStrictEqual(
					result.structuredContent,
					JSON.parse(result.content[0]?.text ?? "null"),
				);
			}),
		);
	});
});

// MT42: tools/index.ts:905 passes prefixTextSizer a render function. If it
// returned nothing, or an object with no list in it, the sizer would give up
// and the wrapper would measure whole candidates instead. The result is the
// same either way, so the test counts JSON.stringify calls: the sizer
// serialises each item it tabulates once, and a few probes of whole
// candidates take far fewer calls than there are items.
describe("the wrapper sizes prefixes from per-item totals", () => {
	it("serialises items one at a time instead of measuring whole candidates", async () => {
		const groups = Array.from({ length: 400 }, (_, index) =>
			groupItem(index, 20),
		);
		upstream = () => groups;
		const text = (kept: number): string =>
			JSON.stringify({ ok: true, data: groups.slice(0, kept) });
		setCap(bytesOf(text(200)));

		const stringify = JSON.stringify;
		let calls = 0;
		JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
			calls += 1;
			return stringify(...args);
		}) as typeof JSON.stringify;
		let result: ToolOutcome;
		try {
			result = await callTool("list_scim_groups", {});
		} finally {
			JSON.stringify = stringify;
		}

		const notice = parseNotice(result);
		assert.ok(notice.returned > 100, `kept ${notice.returned}`);
		assert.ok(
			calls >= notice.returned,
			`${calls} stringify calls for ${notice.returned} kept items`,
		);
	});
});

describe("following the continuation hint from any starting point", () => {
	const walkArb = fc.record({
		lengths: fc.array(fc.integer({ min: 0, max: 250 }), {
			minLength: 20,
			maxLength: 120,
		}),
		defaultPageSize: fc.integer({ min: 1, max: 20 }),
		mode: fc.constantFrom(
			"none",
			"page0",
			"size",
			"both",
			"both",
			"pageOnly",
			"pageOnly",
		),
		pageSize: fc.integer({ min: 1, max: 20 }),
		page: fc.integer({ min: 0, max: 5 }),
		extra: fc.integer({ min: 0, max: 3000 }),
	});

	it("reads the corpus from the start offset with no gap or repeat, and ends", async () => {
		// What the generated walks covered, so the property can't pass by only
		// ever meeting a result that fits.
		const covered = { calls: 0, followed: 0, fellBack: 0, completed: 0 };
		await fc.assert(
			fc.asyncProperty(walkArb, async (input) => {
				const corpus = input.lengths.map((length, index) =>
					egressItem(index, length),
				);
				const ids = corpus.map((item) => item.id);
				const total = corpus.length;
				const sent: Array<{ size: number; page: number }> = [];
				upstream = (url) => {
					const size = Number(
						url.searchParams.get("page_size") ?? input.defaultPageSize,
					);
					const page = Number(url.searchParams.get("current_page") ?? 0);
					sent.push({ size, page });
					return {
						object: "list",
						total,
						data: corpus.slice(page * size, page * size + size),
					};
				};

				// At least one item always fits, so the walk never meets the error.
				let floor = 0;
				for (const item of corpus) {
					floor = Math.max(
						floor,
						keptSize(
							JSON.stringify({
								ok: true,
								data: { object: "list", total, data: [item] },
							}),
							{
								truncated: true,
								returned: 1,
								available: total,
								total,
								reason: "result exceeded the 999999999-byte limit",
								// Longer than either kind of hint, the paging object or the
								// sentence that says the page size is unknown.
								continuation: "x".repeat(400),
							},
						),
					);
				}
				setCap(floor + input.extra);

				let args: Args;
				let startOffset: number;
				switch (input.mode) {
					case "none":
						args = {};
						startOffset = 0;
						break;
					case "page0":
						args = { current_page: 0 };
						startOffset = 0;
						break;
					case "size":
						args = { page_size: input.pageSize };
						startOffset = 0;
						break;
					case "both":
						args = { page_size: input.pageSize, current_page: input.page };
						startOffset = input.page * input.pageSize;
						break;
					default:
						// A later page with no page_size to count its offsets in.
						args = { current_page: input.page + 1 };
						startOffset = (input.page + 1) * input.defaultPageSize;
				}

				const collected: string[] = [];
				let offset = startOffset;
				let fellBack = false;
				let calls = 0;
				for (;;) {
					calls += 1;
					covered.calls += 1;
					assert.ok(calls <= total + 2, "the walk didn't end");
					const result = await callTool("list_egress_allowlist", args);
					assert.notEqual(result.isError, true, JSON.stringify(result.content));
					const last = sent.at(-1);
					assert.ok(last);
					// This call starts exactly at the next unseen item.
					assert.equal(last.page * last.size, offset);
					const got = (
						result.structuredContent as {
							data: { data: Array<{ id: string }> };
						}
					).data.data.map((item) => item.id);
					assert.deepStrictEqual(got, ids.slice(offset, offset + got.length));
					collected.push(...got);
					offset += got.length;

					if (result.content.length === 2) {
						const notice = parseNotice(result);
						assert.equal(notice.returned, got.length);
						assert.ok(got.length >= 1);
						const hint = notice.continuation;
						if (typeof hint === "string") {
							// The only call whose offset can't be worked out: a later
							// page with no page_size to count it in.
							assert.ok(
								(args.current_page ?? 0) > 0 && args.page_size === undefined,
								`a string hint after ${JSON.stringify(args)}`,
							);
							assert.match(hint, /page size in effect isn't known/);
							fellBack = true;
							covered.fellBack += 1;
							break;
						}
						const paging = hint as {
							page_size: number;
							current_page: number;
							note?: string;
						};
						// The page may be bigger than what came back, up to the tool's max.
						assert.ok(
							paging.page_size >= 1 && paging.page_size <= EGRESS_MAX_PAGE_SIZE,
						);
						assert.equal(paging.page_size * paging.current_page, offset);
						assert.deepStrictEqual(hint, expectedHint(offset, got.length));
						args = {
							page_size: paging.page_size,
							current_page: paging.current_page,
						};
						covered.followed += 1;
						continue;
					}

					if (got.length < last.size) {
						// A short page is the end of the list.
						assert.ok(offset >= total);
						break;
					}
					args = { page_size: last.size, current_page: last.page + 1 };
				}

				if (fellBack) {
					assert.ok(collected.length >= 1);
				} else {
					assert.deepStrictEqual(collected, ids.slice(startOffset));
					covered.completed += 1;
				}
			}),
		);
		assert.ok(covered.followed >= 60, `hints followed: ${covered.followed}`);
		assert.ok(covered.fellBack >= 5, `unknown page size: ${covered.fellBack}`);
		assert.ok(
			covered.completed >= 100,
			`walks run to the end: ${covered.completed}`,
		);
		assert.ok(covered.calls >= 1000, `calls: ${covered.calls}`);
	});
});

// MT41 (scoped local run on 0fb7ce9) over the lines PF1 changed in
// src/lib/list-truncation.ts left 2 survivors. Both are in prefixTextSizer and
// neither can change observable behaviour, so they have no test. Line numbers
// are those of that run.
//
// - 124 `.slice(2)` dropped from the marker: the marker is `__list_prefix_` plus
//   the base-36 digits of a random number. Without the slice it carries the
//   leading `0.` too, which is no more likely to appear in the text around the
//   list, and it needs no escaping in JSON.
// - 144 `index < items.length` to `<=` in the running-total loop: the extra pass
//   writes `raw[items.length + 1]`, one past the end of a Float64Array of
//   `items.length + 1` entries, and a typed array drops an out-of-range write.
