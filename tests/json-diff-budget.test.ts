import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { diffRedactedForResult } from "../src/lib/credential-redaction.js";
import {
	DIFF_MAX_BYTES,
	DIFF_MAX_CHANGES,
	diffJson,
	diffJsonBounded,
} from "../src/lib/json-diff.js";

function deepLeaves(count: number, value: number): unknown {
	let node: Record<string, unknown> = {};
	const leaves: Record<string, unknown> = {};
	for (let i = 0; i < count; i++) leaves[`leaf_${i}`] = value;
	node = leaves;
	for (let depth = 0; depth < 30; depth++) {
		node = { [`a_rather_long_segment_name_${depth}_${"x".repeat(40)}`]: node };
	}
	return node;
}

describe("diffJson budget", () => {
	it("stops a 10k-change long-path diff at the change cap", () => {
		const started = Date.now();
		const { changes, truncated } = diffJsonBounded(
			deepLeaves(10_000, 1),
			deepLeaves(10_000, 2),
			{ maxChanges: DIFF_MAX_CHANGES },
		);
		assert.equal(truncated, true);
		assert.equal(changes.length, DIFF_MAX_CHANGES);
		assert.ok(Date.now() - started < 5000);
	});

	it("stops at the byte estimate before the change cap", () => {
		const { changes, truncated } = diffJsonBounded(
			deepLeaves(10_000, 1),
			deepLeaves(10_000, 2),
			{ maxBytes: 50_000 },
		);
		assert.equal(truncated, true);
		assert.ok(changes.length > 0 && changes.length < 100);
		assert.ok(
			JSON.stringify(changes).length < 100_000,
			"serialized diff stays near the budget",
		);
	});

	it("counts a large replaced value against the byte budget", () => {
		const { changes, truncated } = diffJsonBounded(
			{ a: "x".repeat(10_000) },
			{ a: "y".repeat(10_000) },
			{ maxBytes: 1000 },
		);
		assert.equal(truncated, true);
		assert.deepEqual(changes, []);
	});

	it("bounds the result of a dry-run style diff", () => {
		const started = Date.now();
		const result = diffRedactedForResult(
			deepLeaves(10_000, 1),
			deepLeaves(10_000, 2),
		);
		assert.ok(Date.now() - started < 5000);
		assert.ok(result.changes.length > 0);
		assert.ok(result.changes.length <= DIFF_MAX_CHANGES);
		assert.ok(JSON.stringify(result.changes).length <= DIFF_MAX_BYTES * 2);
		assert.equal(
			result.changes_truncated,
			`diff too large: ${result.changes.length}+ changes, showing the first ${result.changes.length}`,
		);
	});

	it("leaves a normal diff unchanged and unflagged", () => {
		const before = { a: 1, b: { c: "x" } };
		const after = { a: 2, b: { c: "x", d: true } };
		const result = diffRedactedForResult(before, after);
		assert.deepEqual(result.changes, diffJson(before, after));
		assert.equal("changes_truncated" in result, false);
	});
});

// MT43: the byte estimate pinned to the byte. A change costs its path length,
// 16, and the estimate of each side it carries: a string is its length plus 2,
// any other scalar 8, an array 2 plus 1 and the item for each item, an object 2
// plus the key length, 4 and the value for each key, and a container 64 deep
// is over any budget.
//
// Equivalent mutants (stryker, json-diff.ts, MT43), none killable. Each was
// patched into a /tmp copy and probed against the original.
//   57:26 ArithmeticOperator -> `cap - 1`. Each level down hands the next a cap
//     3 smaller and adds 3 back, so a 64-deep container gives the change an
//     estimate of the whole cap less 1, and the 16 the change adds on top still
//     takes it over the room.
//   61:37 and 72:5 ArithmeticOperator -> `cap + total`. The cap handed to a
//     nested estimate only decides when it gives up, and giving up late still
//     leaves the outer total over its own cap.
//   62:8 and 75:7 ConditionalExpression -> false, and EqualityOperator -> `>=`.
//     Carrying on after the total passes the cap, or stopping when it equals
//     the cap, only adds to a total the caller already treats as too big.
//   92:6 EqualityOperator -> `a <= b`, and 93:9 ConditionalExpression -> true
//     or false, EqualityOperator -> `a >= b` or `a <= b`. compareKeys is only
//     handed distinct keys, so the equal case never comes up, and V8's sort
//     only asks whether the comparator returned a negative number, so what the
//     `a > b` side returns changes nothing (the "false" mutant was probed too).
//   97:9 MethodExpression (two), 98:20 ConditionalExpression -> true. definedKeys
//     only drops keys that are undefined on one side, and the walk takes the
//     union of both sides and re-sorts it, so a dropped key or a missing sort
//     can't reach the output.
//   115:6, 152:6 and 208:8 ConditionalExpression -> false. Each is one of three
//     checks that stop the walk after it truncates, and either of the other two
//     is enough.
//   117:6 ConditionalExpression -> true. `length >= undefined` is false.
//   121:6 ConditionalExpression -> true. A NaN room never compares as over, and
//     the unbounded diff has no byte budget to enforce.
describe("diffJson byte estimate", () => {
	const fits = (before: unknown, after: unknown, maxBytes: number) =>
		diffJsonBounded(before, after, { maxBytes });
	const edge = (before: unknown, after: unknown, cost: number) => {
		const at = fits(before, after, cost);
		assert.equal(at.truncated, false, `${cost} should fit`);
		assert.equal(at.changes.length, 1);
		const under = fits(before, after, cost - 1);
		assert.equal(under.truncated, true, `${cost - 1} should not fit`);
		assert.deepEqual(under.changes, []);
	};

	it("prices a scalar replace at the path, 16 and 8 a side", () => {
		edge({ a: 1 }, { a: 2 }, 33);
		edge({ a: null }, { a: true }, 33);
	});

	it("prices an add or a remove for the one side it carries", () => {
		edge({}, { a: "xyz" }, 22);
		edge({ a: "xyz" }, {}, 22);
		edge({}, { a: 1 }, 25);
		edge({ a: 1 }, {}, 25);
	});

	it("prices an object by its keys and an array by its items", () => {
		edge({}, { a: { xy: "ab" } }, 29);
		edge({}, { a: { x: 1, y: "ab" } }, 41);
		edge({}, { a: ["ab", 1] }, 33);
		edge({}, { a: [[], {}] }, 1 + 16 + 2 + (1 + 2) + (1 + 2));
	});

	it("adds each change's cost to the running total", () => {
		const before = { a: 1, b: 1 };
		const after = { a: 2, b: 2 };
		assert.equal(fits(before, after, 66).changes.length, 2);
		const short = fits(before, after, 65);
		assert.equal(short.changes.length, 1);
		assert.equal(short.truncated, true);
	});

	it("treats a container 64 levels down as over any budget", () => {
		const arrays = (levels: number): unknown => {
			let value: unknown = 1;
			for (let level = 0; level < levels; level++) value = [value];
			return value;
		};
		const objects = (levels: number): unknown => {
			let value: unknown = 1;
			for (let level = 0; level < levels; level++) value = { n: value };
			return value;
		};
		for (const build of [arrays, objects]) {
			const fitting = fits({}, { a: build(64) }, 1_000_000);
			assert.equal(fitting.truncated, false);
			assert.equal(fitting.changes.length, 1);
			const deep = fits({}, { a: build(65) }, 1_000_000);
			assert.equal(deep.truncated, true);
			assert.deepEqual(deep.changes, []);
		}
	});

	it("reports changes in sorted key order", () => {
		const { changes } = diffJsonBounded(
			{ b: 1, a: 1, c: 1 },
			{ c: 2, b: 2, a: 2 },
		);
		assert.deepEqual(
			changes.map((change) => change.path),
			["a", "b", "c"],
		);
	});
});
