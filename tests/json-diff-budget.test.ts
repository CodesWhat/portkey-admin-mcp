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
