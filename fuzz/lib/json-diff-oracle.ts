import assert from "node:assert/strict";
import type { JsonChange } from "../../src/lib/json-diff.js";

// Reference replay of a json-diff change list, copied from
// tests/property-diff.test.ts (applyChanges and its helpers) so the fuzz
// target judges diffJson with the same oracle as the seeded property tests.

export type Json =
	| null
	| boolean
	| number
	| string
	| Json[]
	| { [key: string]: Json };
type Segment = string | number;

export function normalise(value: unknown): unknown {
	return JSON.parse(JSON.stringify(value));
}

function setOwn(target: object, key: string, value: unknown): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

// Deep copy that keeps a `__proto__` key as an own property.
function clone(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(clone);
	if (value !== null && typeof value === "object") {
		const out = {};
		for (const [key, inner] of Object.entries(value)) {
			setOwn(out, key, clone(inner));
		}
		return out;
	}
	return value;
}

// Reads the path format json-diff builds: `a.b`, `a[0]`, `a["weird key"]`,
// with the root as the empty string. A bare index is a number, a quoted key a
// string, so `[1]` and `["1"]` stay distinct.
function parsePath(path: string): Segment[] {
	const segments: Segment[] = [];
	let i = 0;
	while (i < path.length) {
		if (path[i] === "[") {
			if (path[i + 1] === '"') {
				let end = i + 2;
				while (path[end] !== '"') {
					assert.ok(end < path.length, `unterminated key in ${path}`);
					end += path[end] === "\\" ? 2 : 1;
				}
				segments.push(JSON.parse(path.slice(i + 1, end + 1)) as string);
				i = end + 1;
			} else {
				const close = path.indexOf("]", i);
				const digits = path.slice(i + 1, close);
				assert.match(digits, /^\d+$/, `bad index in ${path}`);
				segments.push(Number(digits));
				i = close;
			}
			assert.equal(path[i], "]", `missing ] in ${path}`);
			i++;
		} else {
			if (i > 0) {
				assert.equal(path[i], ".", `expected . in ${path}`);
				i++;
			}
			let end = i;
			while (end < path.length && path[end] !== "." && path[end] !== "[") {
				end++;
			}
			assert.ok(end > i, `empty plain key in ${path}`);
			segments.push(path.slice(i, end));
			i = end;
		}
	}
	return segments;
}

function asObject(value: unknown, where: string): Record<string, unknown> {
	assert.ok(
		value !== null && typeof value === "object" && !Array.isArray(value),
		`expected an object at ${where}`,
	);
	return value as Record<string, unknown>;
}

function asArray(value: unknown, where: string): unknown[] {
	assert.ok(Array.isArray(value), `expected an array at ${where}`);
	return value as unknown[];
}

function descend(root: unknown, segments: Segment[], path: string): unknown {
	let node = root;
	for (const segment of segments) {
		if (typeof segment === "number") {
			const list = asArray(node, path);
			assert.ok(segment < list.length, `index past the end at ${path}`);
			node = list[segment];
		} else {
			const record = asObject(node, path);
			assert.ok(Object.hasOwn(record, segment), `missing key at ${path}`);
			node = record[segment];
		}
	}
	return node;
}

function sameValue(actual: unknown, expected: unknown, message: string): void {
	assert.deepStrictEqual(normalise(actual), normalise(expected), message);
}

function applyOne(doc: unknown, change: JsonChange): unknown {
	const { path, op } = change;
	const segments = parsePath(path);
	const last = segments.pop();
	if (last === undefined) {
		if (op === "add") return clone(change.after);
		sameValue(doc, change.before, `root ${op}`);
		return op === "remove" ? undefined : clone(change.after);
	}
	const parent = descend(doc, segments, path);
	if (typeof last === "number") {
		const list = asArray(parent, path);
		if (op === "add") {
			assert.equal(last, list.length, `add is not the next slot at ${path}`);
			list.push(clone(change.after));
			return doc;
		}
		assert.ok(last < list.length, `index past the end at ${path}`);
		sameValue(list[last], change.before, `${op} before at ${path}`);
		if (op === "replace") {
			list[last] = clone(change.after);
		} else {
			assert.equal(last, list.length - 1, `remove is not the tail at ${path}`);
			list.pop();
		}
		return doc;
	}
	const record = asObject(parent, path);
	if (op === "add") {
		assert.ok(!Object.hasOwn(record, last), `add over an existing key ${path}`);
		setOwn(record, last, clone(change.after));
		return doc;
	}
	assert.ok(Object.hasOwn(record, last), `${op} of an absent key ${path}`);
	sameValue(record[last], change.before, `${op} before at ${path}`);
	if (op === "replace") setOwn(record, last, clone(change.after));
	else delete record[last];
	return doc;
}

// Replays a diff onto a copy of `root`. Every step checks what the change
// claims about the document first: an add lands on an absent key or the next
// array slot, a replace and a remove see the recorded `before`. Removes run
// last, back to front, so array indexes stay valid.
export function applyChanges(
	root: unknown,
	changes: readonly JsonChange[],
): unknown {
	let doc = clone(root);
	const removals: JsonChange[] = [];
	for (const change of changes) {
		if (change.op === "remove") removals.push(change);
		else doc = applyOne(doc, change);
	}
	for (const change of removals.reverse()) doc = applyOne(doc, change);
	return doc;
}
