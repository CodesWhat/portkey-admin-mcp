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
});
