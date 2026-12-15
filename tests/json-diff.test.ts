import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { diffRedacted } from "../src/lib/credential-redaction.js";
import { diffJson } from "../src/lib/json-diff.js";

describe("diffJson", () => {
	it("returns no changes for identical values", () => {
		assert.deepEqual(
			diffJson(
				{ a: [1, { b: null }], c: "x" },
				{ c: "x", a: [1, { b: null }] },
			),
			[],
		);
		assert.deepEqual(diffJson(1, 1), []);
		assert.deepEqual(diffJson(null, null), []);
		assert.deepEqual(diffJson([], []), []);
		assert.deepEqual(diffJson(undefined, undefined), []);
	});

	it("reports primitive replacements at the root", () => {
		assert.deepEqual(diffJson(1, 2), [
			{ path: "", op: "replace", before: 1, after: 2 },
		]);
		assert.deepEqual(diffJson("a", "b"), [
			{ path: "", op: "replace", before: "a", after: "b" },
		]);
		assert.deepEqual(diffJson(true, false), [
			{ path: "", op: "replace", before: true, after: false },
		]);
	});

	it("recurses into nested objects and reports adds, removes and replaces", () => {
		const changes = diffJson(
			{ cache: { mode: "simple", max_age: 60 }, name: "a", gone: 1 },
			{ cache: { mode: "semantic", max_age: 60 }, name: "a", added: { x: 1 } },
		);
		assert.deepEqual(changes, [
			{ path: "added", op: "add", after: { x: 1 } },
			{
				path: "cache.mode",
				op: "replace",
				before: "simple",
				after: "semantic",
			},
			{ path: "gone", op: "remove", before: 1 },
		]);
	});

	// CV35: compareKeys never returns its final 0 (equal keys), so that branch has
	// no test. It only sorts Object.keys() output and a Set of those keys, and
	// neither holds the same key twice. The line that declares diffJson also
	// shows as uncovered in node's report. That is a source-map artifact of the
	// function header, not code that doesn't run.
	it("orders object changes by key regardless of insertion order", () => {
		const a = diffJson({ z: 1, a: 1 }, { a: 2, z: 2 });
		const b = diffJson({ a: 1, z: 1 }, { z: 2, a: 2 });
		assert.deepEqual(a, b);
		assert.deepEqual(
			a.map((change) => change.path),
			["a", "z"],
		);
	});

	it("compares arrays by index and records growth at the tail", () => {
		assert.deepEqual(
			diffJson({ t: [{ p: "a" }] }, { t: [{ p: "a" }, { p: "b" }, 3] }),
			[
				{ path: "t[1]", op: "add", after: { p: "b" } },
				{ path: "t[2]", op: "add", after: 3 },
			],
		);
	});

	it("records array shrink as removes at the tail", () => {
		assert.deepEqual(diffJson([1, 2, 3], [1]), [
			{ path: "[1]", op: "remove", before: 2 },
			{ path: "[2]", op: "remove", before: 3 },
		]);
	});

	it("reports an element change inside an array by index", () => {
		assert.deepEqual(
			diffJson(
				{ t: [{ p: "a" }, { p: "b" }] },
				{ t: [{ p: "a" }, { p: "c" }] },
			),
			[{ path: "t[1].p", op: "replace", before: "b", after: "c" }],
		);
	});

	it("treats null versus absent as a change", () => {
		assert.deepEqual(diffJson({ a: null }, {}), [
			{ path: "a", op: "remove", before: null },
		]);
		assert.deepEqual(diffJson({}, { a: null }), [
			{ path: "a", op: "add", after: null },
		]);
		assert.deepEqual(diffJson({ a: null }, { a: 1 }), [
			{ path: "a", op: "replace", before: null, after: 1 },
		]);
	});

	it("treats an undefined-valued key as absent", () => {
		assert.deepEqual(diffJson({ a: undefined }, {}), []);
		assert.deepEqual(diffJson({ a: undefined }, { a: 1 }), [
			{ path: "a", op: "add", after: 1 },
		]);
		assert.deepEqual(diffJson({ a: 1 }, { a: undefined }), [
			{ path: "a", op: "remove", before: 1 },
		]);
	});

	it("replaces the whole value on a type change", () => {
		assert.deepEqual(diffJson({ a: { x: 1 } }, { a: [1] }), [
			{ path: "a", op: "replace", before: { x: 1 }, after: [1] },
		]);
		assert.deepEqual(diffJson({ a: [1] }, { a: { 0: 1 } }), [
			{ path: "a", op: "replace", before: [1], after: { 0: 1 } },
		]);
		assert.deepEqual(diffJson({ a: "1" }, { a: 1 }), [
			{ path: "a", op: "replace", before: "1", after: 1 },
		]);
		assert.deepEqual(diffJson({ a: null }, { a: {} }), [
			{ path: "a", op: "replace", before: null, after: {} },
		]);
	});

	it("quotes keys that are not plain identifiers", () => {
		assert.deepEqual(
			diffJson({ "a.b": { "c d": 1 } }, { "a.b": { "c d": 2 } }),
			[
				{
					path: '["a.b"]["c d"]',
					op: "replace",
					before: 1,
					after: 2,
				},
			],
		);
		assert.deepEqual(diffJson({ "": 1 }, { "": 2 }), [
			{ path: '[""]', op: "replace", before: 1, after: 2 },
		]);
	});
});

describe("diffRedacted", () => {
	it("reports credential changes with masked values", () => {
		assert.deepEqual(
			diffRedacted({ api_key: "old-secret" }, { api_key: "new-secret" }),
			[
				{
					path: "api_key",
					op: "replace",
					before: "[REDACTED]",
					after: "[REDACTED]",
				},
			],
		);
	});

	it("masks every change under custom_headers and a credential key", () => {
		const changes = diffRedacted(
			{ custom_headers: { "x-auth": "a" }, auth: { password: "p1" } },
			{
				custom_headers: { "x-auth": "b", "x-new": "c" },
				auth: { password: "p2" },
			},
		);
		assert.equal(JSON.stringify(changes).match(/"[abc]"|p1|p2/), null);
		assert.deepEqual(
			changes.map((change) => change.path),
			["auth.password", "custom_headers.x-auth", "custom_headers.x-new"],
		);
	});

	it("redacts credentials nested inside an added or removed value", () => {
		const changes = diffRedacted(
			{ targets: [] },
			{ targets: [{ provider: "openai", api_key: "sk-added" }] },
		);
		assert.deepEqual(changes, [
			{
				path: "targets[0]",
				op: "add",
				after: { provider: "openai", api_key: "[REDACTED]" },
			},
		]);
	});

	it("leaves non-credential changes as they are", () => {
		assert.deepEqual(diffRedacted({ mode: "simple" }, { mode: "semantic" }), [
			{ path: "mode", op: "replace", before: "simple", after: "semantic" },
		]);
	});

	it("masks userinfo in a changed URL string on both sides, as redactCredentials does", () => {
		assert.deepEqual(
			diffRedacted(
				{
					webhook_url: "https://u1:p1@hook.example/a",
					custom_host: "u2:p2@gateway.example",
				},
				{
					webhook_url: "https://u4:p4@hook.example/b",
					custom_host: "u5:p5@gateway.example",
				},
			),
			[
				{
					path: "custom_host",
					op: "replace",
					before: "[REDACTED]@gateway.example",
					after: "[REDACTED]@gateway.example",
				},
				{
					path: "webhook_url",
					op: "replace",
					before: "https://[REDACTED]@hook.example/a",
					after: "https://[REDACTED]@hook.example/b",
				},
			],
		);
	});
});

describe("diffJson redact key", () => {
	it("passes the object key a value sits under, and undefined at the root and for array elements", () => {
		const seen: Array<[unknown, string | undefined]> = [];
		diffJson(
			{ a: [1], b: 1 },
			{ a: [2, 3], b: 2 },
			{
				redact: (value, key) => {
					seen.push([value, key]);
					return value;
				},
			},
		);
		assert.deepEqual(seen, [
			[1, undefined],
			[2, undefined],
			[3, undefined],
			[1, "b"],
			[2, "b"],
		]);
		const root: Array<[unknown, string | undefined]> = [];
		diffJson("x", "y", {
			redact: (value, key) => {
				root.push([value, key]);
				return value;
			},
		});
		assert.deepEqual(root, [
			["x", undefined],
			["y", undefined],
		]);
	});
});

describe("keys that share a name with an inherited property", () => {
	const INHERITED = [
		"toString",
		"constructor",
		"hasOwnProperty",
		"valueOf",
		"__proto__",
	];

	// JSON.parse is the only way to get an own `__proto__` key.
	function objectWith(key: string, value: unknown): Record<string, unknown> {
		return JSON.parse(`{${JSON.stringify(key)}:${JSON.stringify(value)}}`);
	}

	it("reports a key that only the after side owns as an add", () => {
		assert.deepEqual(diffJson({}, { toString: 1 }), [
			{ path: "toString", op: "add", after: 1 },
		]);
		for (const key of INHERITED) {
			assert.deepEqual(diffJson({}, objectWith(key, 1)), [
				{ path: key, op: "add", after: 1 },
			]);
		}
	});

	it("reports a key that only the before side owns as a remove", () => {
		assert.deepEqual(diffJson({ constructor: 1 }, {}), [
			{ path: "constructor", op: "remove", before: 1 },
		]);
		for (const key of INHERITED) {
			assert.deepEqual(diffJson(objectWith(key, 1), {}), [
				{ path: key, op: "remove", before: 1 },
			]);
		}
	});

	it("adds an own __proto__ key with its path and value", () => {
		const after = JSON.parse('{"__proto__": {"a": 1}}');
		const changes = diffJson({}, after);
		assert.equal(changes.length, 1);
		const [change] = changes;
		assert.equal(change?.path, "__proto__");
		assert.equal(change?.op, "add");
		assert.equal(Object.hasOwn(change as object, "before"), false);
		assert.deepEqual(change?.after, { a: 1 });
		assert.equal(
			change?.after,
			Object.getOwnPropertyDescriptor(after, "__proto__")?.value,
		);
		assert.equal(Object.getPrototypeOf(change), Object.prototype);
	});

	it("diffs inside an own __proto__ key that both sides own", () => {
		assert.deepEqual(
			diffJson(
				JSON.parse('{"__proto__": {"a": 1, "toString": 2}}'),
				JSON.parse('{"__proto__": {"a": 1, "valueOf": 3}}'),
			),
			[
				{ path: "__proto__.toString", op: "remove", before: 2 },
				{ path: "__proto__.valueOf", op: "add", after: 3 },
			],
		);
	});

	it("handles the names at depth and inside arrays", () => {
		assert.deepEqual(
			diffJson({ a: [{ b: {} }] }, { a: [{ b: { hasOwnProperty: null } }] }),
			[{ path: "a[0].b.hasOwnProperty", op: "add", after: null }],
		);
		assert.deepEqual(
			diffJson({ a: { b: { valueOf: [1] } } }, { a: { b: {} } }),
			[{ path: "a.b.valueOf", op: "remove", before: [1] }],
		);
	});

	it("still reports a replace when both sides own the key", () => {
		assert.deepEqual(diffJson({ toString: 1 }, { toString: 2 }), [
			{ path: "toString", op: "replace", before: 1, after: 2 },
		]);
	});

	it("returns plain change objects and no changes for equal inputs", () => {
		for (const key of INHERITED) {
			const changes = diffJson({}, objectWith(key, 1));
			for (const change of changes) {
				assert.equal(Object.getPrototypeOf(change), Object.prototype);
			}
			assert.deepEqual(diffJson(objectWith(key, 1), objectWith(key, 1)), []);
		}
	});

	it("MT41 keeps an undefined array element past the shared length", () => {
		assert.deepEqual(diffJson([1], [1, undefined]), [
			{ path: "[1]", op: "add", after: undefined },
		]);
		assert.deepEqual(diffJson([1, undefined], [1]), [
			{ path: "[1]", op: "remove", before: undefined },
		]);
		assert.deepEqual(diffJson([1, 2], [1, 5, undefined, 7]), [
			{ path: "[1]", op: "replace", before: 2, after: 5 },
			{ path: "[2]", op: "add", after: undefined },
			{ path: "[3]", op: "add", after: 7 },
		]);
	});

	it("MT41 masks nothing when only a mask is given", () => {
		assert.deepEqual(diffJson({ a: 1 }, { a: 2 }, { mask: () => "M" }), [
			{ path: "a", op: "replace", before: 1, after: 2 },
		]);
		assert.deepEqual(
			diffJson(
				{ a: 1 },
				{ a: 2 },
				{ mask: () => "M", isSensitiveKey: () => true },
			),
			[{ path: "a", op: "replace", before: "M", after: "M" }],
		);
	});

	it("MT41 orders many keys by code unit whatever order they arrive in", () => {
		const count = 400;
		const names = Array.from(
			{ length: count },
			(_, index) => `k${String((index * 7919) % count).padStart(4, "0")}`,
		);
		const before: Record<string, number> = {};
		const after: Record<string, number> = {};
		for (const [index, name] of names.entries()) {
			before[name] = index;
			after[name] = index + 1;
		}
		const paths = diffJson(before, after).map((change) => change.path);

		assert.equal(paths.length, count);
		assert.deepEqual(paths, [...names].sort());
	});

	it("diffRedacted reports the same inherited-name adds and removes", () => {
		assert.deepEqual(diffRedacted({}, { toString: 1, valueOf: 2 }), [
			{ path: "toString", op: "add", after: 1 },
			{ path: "valueOf", op: "add", after: 2 },
		]);
		assert.deepEqual(
			diffRedacted(
				{ custom_headers: {} },
				{ custom_headers: { constructor: "s3cr3t" } },
			),
			[
				{
					path: "custom_headers.constructor",
					op: "add",
					after: "[REDACTED]",
				},
			],
		);
	});
});

// MT41 (scoped local run on 0fb7ce9) over the lines PF1 changed in
// src/lib/json-diff.ts left 10 survivors. 2 are killed in the "MT41" tests
// above (`Math.min` to `Math.max` over the shared array length, and the
// `?? false` default for a key with no isSensitiveKey). These 8 cannot change
// observable behaviour, so they have no test. Line numbers are those of that
// run.
//
// - 43 `a < b` to `a <= b`, and 44 `a > b` to `>=`, `<=`, true and false, in
//   compareKeys: it only ever compares two different keys, since the key sets
//   are unique. The result for `a === b` is never read, and V8's sort acts on
//   a comparator result only as negative or not (the 400-key test above still
//   orders the same under a comparator that never returns 1).
// - 48 `.filter(...)` and `.sort(compareKeys)` dropped from definedKeys, and
//   49 the filter's condition to true: a key holding undefined reads as
//   undefined through ownValue, so walk treats it as absent either way, and
//   the caller sorts the merged key list again.
