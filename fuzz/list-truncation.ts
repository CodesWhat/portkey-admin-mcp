import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	findListPayload,
	type ListPayload,
	nextPageFor,
	takeListItems,
} from "../src/lib/list-truncation.js";

// Coverage-guided fuzz target for the over-cap list helpers in
// src/lib/list-truncation.ts: findListPayload (where the list sits in a tool
// result), takeListItems (cut to the first n items) and nextPageFor (the paging
// call that continues from item n). The payloads are arrays and records with
// one, two or no array fields under list-like and other names, elements of
// every kind (valid items and the ones that disqualify a list), and a
// tool name with and without the list_ prefix. nextPageFor gets small, large,
// prime, highly composite and unsafe offsets against page-size limits up to the
// 1000 ceiling the caller applies (HINT_PAGE_SIZE_CEILING in src/tools).
//
// Invariants:
//   - findListPayload: a top-level array whose elements are all null, strings,
//     numbers, booleans or non-array objects is the list (field undefined, the
//     same array, no total). A record is list-shaped only when exactly one of
//     its fields is an array, that field is named data, items or results (any
//     name when the tool starts with "list_"), and its elements are valid; the
//     total is the record's `total` when that is a number. Everything else,
//     including primitives, null and undefined, finds nothing.
//   - takeListItems keeps the first min(count, length) items, as the same
//     element values in the same order, so it never returns more than count.
//     For a record every other field is the same value in the same key order;
//     the input is not mutated; and the cut payload is still found by
//     findListPayload with the same field and total.
//   - nextPageFor gives undefined for anything that is not a safe integer of
//     at least 1, and otherwise a hint with page_size in [1, min(limit, offset,
//     1000)], current_page a positive safe integer, current_page * page_size
//     exactly the offset, and page_size the largest such divisor (checked by
//     scanning upward from it). An offset within the limit is one page of its
//     own size.
//   - nextPageFor returns within 1 s on every input, including huge primes,
//     where it has the most divisors to rule out. The real cost is about 1000
//     modulo steps (microseconds); the loose bound keeps a GC pause or a
//     preempted CI runner from reading as a crash while still catching an
//     unbounded scan.
//
// Non-ASCII text is built from code points, so the source stays plain ASCII.

const TIME_BUDGET_MS = 1000;
const PAGE_SIZE_CEILING = 1000;

type Rec = Record<string, unknown>;

function u(...codes: number[]): string {
	return String.fromCodePoint(...codes);
}

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

function set(target: Rec, key: string, value: unknown): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

const TOOLS = [
	"list_configs",
	"list_",
	"list_rate_limits",
	"get_config",
	"get_",
	"search_logs",
	"",
	"List_configs",
	" list_configs",
	"list",
	"create_list_x",
	`list_${u(0x65e5)}`,
	u(0x1f600),
];

const KEYS = [
	"data",
	"items",
	"results",
	"total",
	"configurations",
	"configs",
	"meta",
	"object",
	"Data",
	"data ",
	"__proto__",
	"constructor",
	"",
	"next",
];

function validItem(input: FuzzedDataProvider, depth: number): unknown {
	switch (input.consumeIntegralInRange(0, 6)) {
		case 0:
			return null;
		case 1:
			return input.consumeBoolean();
		case 2:
			return input.consumeIntegralInRange(-50, 50);
		case 3:
			return input.consumeString(4);
		case 4:
			return pick([Number.NaN, Infinity, -0, 1.5], input);
		default: {
			const out: Rec = {};
			if (depth > 0) {
				const count = input.consumeIntegralInRange(0, 3);
				for (let i = 0; i < count; i++) {
					set(out, pick(KEYS, input), validItem(input, depth - 1));
				}
			}
			return out;
		}
	}
}

// Elements that disqualify a list.
function badItem(input: FuzzedDataProvider): unknown {
	return pick<unknown>(
		[[], [1], undefined, BigInt(7), Symbol("s"), () => 1, [[]], new Array(2)],
		input,
	);
}

function items(input: FuzzedDataProvider, allowBad: boolean): unknown[] {
	const out: unknown[] = [];
	const count = input.consumeIntegralInRange(0, 8);
	for (let i = 0; i < count; i++) out.push(validItem(input, 2));
	if (allowBad && input.consumeIntegralInRange(0, 3) === 0) {
		out.splice(input.consumeIntegralInRange(0, out.length), 0, badItem(input));
	}
	return out;
}

function scalar(input: FuzzedDataProvider): unknown {
	return pick<unknown>(
		[
			undefined,
			null,
			true,
			0,
			12,
			-1,
			Number.NaN,
			"x",
			"",
			{},
			{ total: 1 },
			u(0xe9),
		],
		input,
	);
}

function payload(input: FuzzedDataProvider): unknown {
	const mode = input.consumeIntegralInRange(0, 9);
	if (mode === 0) return items(input, true);
	if (mode === 1) return scalar(input);
	const out: Rec = {};
	const count = input.consumeIntegralInRange(0, 5);
	for (let i = 0; i < count; i++) {
		const key = pick(KEYS, input);
		const kind = input.consumeIntegralInRange(0, 3);
		set(
			out,
			key,
			kind === 0 || kind === 1
				? items(input, mode > 7)
				: kind === 2
					? scalar(input)
					: input.consumeIntegralInRange(0, 1000),
		);
	}
	return out;
}

function isValidItem(value: unknown): boolean {
	if (value === null) return true;
	if (Array.isArray(value)) return false;
	return ["object", "string", "number", "boolean"].includes(typeof value);
}

// By index, so a hole in a sparse array counts as the undefined it reads as.
function allValid(list: readonly unknown[]): boolean {
	for (let i = 0; i < list.length; i++) {
		if (!isValidItem(list[i])) return false;
	}
	return true;
}

// Written out from the documented rule, not from the source's helper calls.
function expectedList(
	toolName: string,
	value: unknown,
): ListPayload | undefined {
	if (Array.isArray(value)) {
		return allValid(value)
			? { field: undefined, items: value, total: undefined }
			: undefined;
	}
	if (typeof value !== "object" || value === null) return undefined;
	const record = value as Rec;
	const arrayKeys = Object.keys(record).filter((key) =>
		Array.isArray(record[key]),
	);
	if (arrayKeys.length !== 1) return undefined;
	const field = arrayKeys[0] as string;
	const named = ["data", "items", "results"].includes(field);
	if (!named && !toolName.startsWith("list_")) return undefined;
	const list = record[field] as unknown[];
	if (!allValid(list)) return undefined;
	const total = record.total;
	return {
		field,
		items: list,
		total: typeof total === "number" ? total : undefined,
	};
}

function sameList(
	got: ListPayload | undefined,
	want: ListPayload | undefined,
	label: string,
): void {
	if (want === undefined) {
		assert.equal(got, undefined, `${label}: found a list that is not one`);
		return;
	}
	assert.ok(got, `${label}: missed the list`);
	assert.equal(got.field, want.field, `${label}: wrong field`);
	assert.ok(Object.is(got.items, want.items), `${label}: not the same array`);
	assert.ok(Object.is(got.total, want.total), `${label}: wrong total`);
}

function checkFind(toolName: string, value: unknown): void {
	const want = expectedList(toolName, value);
	const found = findListPayload(toolName, value);
	sameList(found, want, `find ${toolName}`);
	if (!found) return;

	const snapshot = structuredCloneSafe(value);
	for (const count of [
		0,
		1,
		found.items.length,
		found.items.length + 3,
		2 ** 31,
	]) {
		const cut = takeListItems(value, found, count);
		const keep = Math.min(count, found.items.length);
		const kept: unknown =
			found.field === undefined ? cut : (cut as Rec)[found.field];
		assert.ok(Array.isArray(kept), "cut list is not an array");
		assert.equal(kept.length, keep, `kept ${kept.length} of ${count}`);
		assert.ok(kept.length <= count, "returned more than the count");
		assert.notEqual(kept, found.items, "list was not copied");
		for (let i = 0; i < keep; i++) {
			assert.ok(Object.is(kept[i], found.items[i]), `item ${i} changed`);
		}
		if (found.field !== undefined) {
			const original = value as Rec;
			const result = cut as Rec;
			assert.notEqual(result, original, "payload was not copied");
			assert.deepEqual(Object.keys(result), Object.keys(original));
			for (const key of Object.keys(original)) {
				if (key === found.field) continue;
				assert.ok(
					Object.is(
						Object.getOwnPropertyDescriptor(result, key)?.value,
						Object.getOwnPropertyDescriptor(original, key)?.value,
					),
					`field ${key} changed`,
				);
			}
			// The cut payload is still the same shape of list.
			const again = findListPayload(toolName, cut);
			assert.ok(again, "cut payload is no longer list-shaped");
			assert.equal(again.field, found.field);
			assert.ok(Object.is(again.total, found.total));
			assert.equal(again.items.length, keep);
		}
		assert.deepEqual(
			snapshot,
			structuredCloneSafe(value),
			"takeListItems mutated the input",
		);
	}
}

// structuredClone throws on functions and symbols, which only the rejected
// payloads carry, so fall back to a marker that still catches a mutation of
// the list's length.
function structuredCloneSafe(value: unknown): unknown {
	try {
		return structuredClone(value);
	} catch {
		return { uncloneable: JSON.stringify(Object.keys(value as object)) };
	}
}

// Offsets: small, around the limit, large, prime, highly composite, unsafe.
const SPECIAL_OFFSETS = [
	1,
	2,
	3,
	97,
	100,
	101,
	997,
	999,
	1000,
	1001,
	1009,
	2000,
	9973,
	65_537,
	720_720,
	999_983,
	1_000_003,
	1_000_000_007,
	2_147_483_647,
	4_294_967_291,
	2 ** 40,
	2 ** 52,
	// Largest prime below 2^53, and its neighbours.
	9_007_199_254_740_881,
	Number.MAX_SAFE_INTEGER,
	Number.MAX_SAFE_INTEGER - 1,
	// 2^53 - 1 = 6361 * 69431 * 20394401
	6361 * 69431,
];

const UNSAFE = [
	0,
	-0,
	-1,
	-1000,
	0.5,
	1.5,
	Number.NaN,
	Infinity,
	-Infinity,
	2 ** 53,
	2 ** 53 + 2,
	Number.MAX_VALUE,
	Number.MIN_VALUE,
	Number.MAX_SAFE_INTEGER + 1,
];

function offset(input: FuzzedDataProvider): number {
	switch (input.consumeIntegralInRange(0, 5)) {
		case 0:
			return pick(SPECIAL_OFFSETS, input);
		case 1:
			return input.consumeIntegralInRange(1, 5000);
		case 2: {
			// A page that was served, plus what came back from it.
			const size = input.consumeIntegralInRange(1, 1000);
			const page = input.consumeIntegralInRange(0, 1_000_000);
			return page * size + input.consumeIntegralInRange(0, size);
		}
		case 3: {
			const high = input.consumeIntegralInRange(0, 2 ** 21 - 1);
			const low = input.consumeIntegralInRange(0, 2 ** 32 - 1);
			return high * 2 ** 32 + low;
		}
		case 4:
			return Number.MAX_SAFE_INTEGER - input.consumeIntegralInRange(0, 2000);
		default:
			return pick(SPECIAL_OFFSETS, input) + input.consumeIntegralInRange(-3, 3);
	}
}

function limit(input: FuzzedDataProvider): number {
	switch (input.consumeIntegralInRange(0, 3)) {
		case 0:
			return pick([1, 2, 10, 50, 100, 250, 500, 999, 1000], input);
		case 1:
			return input.consumeIntegralInRange(1, PAGE_SIZE_CEILING);
		default:
			return pick([100, 1000, 1000, 999, 997], input);
	}
}

function timed(offsetValue: unknown, limitValue: unknown) {
	const start = performance.now();
	const result = nextPageFor(offsetValue as number, limitValue as number);
	const elapsed = performance.now() - start;
	assert.ok(
		elapsed < TIME_BUDGET_MS,
		`nextPageFor(${String(offsetValue)}, ${String(limitValue)}) took ${elapsed.toFixed(1)} ms`,
	);
	return result;
}

function checkPage(offsetValue: number, limitValue: number): void {
	const valid =
		Number.isSafeInteger(offsetValue) &&
		Number.isSafeInteger(limitValue) &&
		offsetValue >= 1 &&
		limitValue >= 1;
	const next = timed(offsetValue, limitValue);
	if (!valid) {
		assert.equal(
			next,
			undefined,
			`hint for invalid ${offsetValue}, ${limitValue}`,
		);
		return;
	}
	assert.ok(next, `no hint for ${offsetValue}, ${limitValue}`);
	const { page_size: size, current_page: page } = next;
	assert.deepEqual(Object.keys(next).sort(), ["current_page", "page_size"]);
	assert.ok(Number.isSafeInteger(size) && Number.isSafeInteger(page));
	const ceiling = Math.min(limitValue, offsetValue, PAGE_SIZE_CEILING);
	assert.ok(size >= 1 && size <= ceiling, `page_size ${size} past ${ceiling}`);
	assert.ok(page >= 1, `current_page ${page}`);
	assert.equal(page * size, offsetValue, "page and size miss the offset");
	assert.equal(offsetValue % size, 0, "page_size does not divide the offset");
	// Largest: no divisor between the answer and the cap.
	for (let bigger = size + 1; bigger <= ceiling; bigger++) {
		assert.notEqual(
			offsetValue % bigger,
			0,
			`${bigger} divides ${offsetValue} and beats ${size}`,
		);
	}
	if (offsetValue <= limitValue) {
		assert.equal(size, offsetValue, "short offset is not one page");
		assert.equal(page, 1);
	}
	assert.deepEqual(timed(offsetValue, limitValue), next, "not deterministic");
}

function checkInvalid(input: FuzzedDataProvider): void {
	const bad = pick<unknown>(
		[...UNSAFE, "5", null, undefined, {}, [], true],
		input,
	);
	const good = pick(SPECIAL_OFFSETS, input);
	assert.equal(timed(bad, 100), undefined, `hint for offset ${String(bad)}`);
	assert.equal(timed(good, bad), undefined, `hint for limit ${String(bad)}`);
}

// Known-good calls, so a function that always returned undefined would not
// pass, and the hint for 250/100 cannot be anything but 5 pages of 50.
function checkKnownGood(): void {
	assert.deepEqual(nextPageFor(250, 100), { page_size: 50, current_page: 5 });
	assert.deepEqual(nextPageFor(7, 100), { page_size: 7, current_page: 1 });
	assert.deepEqual(nextPageFor(101, 100), { page_size: 1, current_page: 101 });
	assert.deepEqual(nextPageFor(1000, 1000), {
		page_size: 1000,
		current_page: 1,
	});
	assert.equal(nextPageFor(0, 5), undefined);
	assert.equal(nextPageFor(5, 0), undefined);
	const list = findListPayload("get_x", [1, "a", null, {}]);
	assert.ok(list);
	assert.deepEqual(takeListItems([1, "a", null, {}], list, 2), [1, "a"]);
	assert.equal(findListPayload("get_x", { configs: [1] }), undefined);
	assert.equal(findListPayload("list_x", { configs: [1], total: 3 })?.total, 3);
	assert.equal(findListPayload("list_x", { a: [1], b: [2] }), undefined);
	assert.equal(findListPayload("list_x", { configs: [[1]] }), undefined);
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	checkKnownGood();
	const mode = input.consumeIntegralInRange(0, 3);
	if (mode === 0) {
		checkFind(pick(TOOLS, input), payload(input));
	} else if (mode === 1) {
		checkInvalid(input);
	} else {
		checkPage(offset(input), limit(input));
	}
}
