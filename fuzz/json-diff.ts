import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import { diffRedacted } from "../src/lib/credential-redaction.js";
import { diffJson } from "../src/lib/json-diff.js";
import { applyChanges, type Json, normalise } from "./lib/json-diff-oracle.js";

// Coverage-guided fuzz target for diffJson in src/lib/json-diff.ts. The oracle
// is applyChanges from tests/property-diff.test.ts, which replays the change
// list onto `before` and checks each step against what the change claims.
//
// Two input shapes: the raw input split on its first newline into two JSON
// texts (so JSON seeds work), or a structured pair where `after` is an edit
// of `before` and the two share most of their structure.
//
// Invariants:
//   - diffJson never throws on JSON input and does not mutate it.
//   - Replaying the diff on `before` gives `after`, and the reverse diff
//     gives `before` back, with null kept apart from absent.
//   - The forward and reverse diffs have the same length.
//   - Equal values, a clone included, give no changes.
//   - diffRedacted reports the same paths and ops as diffJson.
//   - At an api_key, not below one or a header map, diffRedacted shows null and
//     "" as they are and masks anything else.

const KEYS = [
	"__proto__",
	"toString",
	"constructor",
	"hasOwnProperty",
	"",
	".",
	"a.b",
	"[0]",
	'a"b',
	"\\",
	"0",
	"a",
	"b",
	"api_key",
	"custom_headers",
	"extra_headers",
];

// A change at an api_key that isn't inside another credential key or a header
// map.
function isTopApiKey(path: string): boolean {
	return (
		/(?:^|\.)api_key$/.test(path) &&
		!/api_key|custom_headers|extra_headers/.test(path.slice(0, -7))
	);
}

function key(input: FuzzedDataProvider): string {
	const index = input.consumeIntegralInRange(0, KEYS.length);
	return index < KEYS.length ? (KEYS[index] ?? "") : input.consumeString(4);
}

function setOwn(target: object, name: string, value: unknown): void {
	Object.defineProperty(target, name, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

function leaf(input: FuzzedDataProvider): Json {
	switch (input.consumeIntegralInRange(0, 4)) {
		case 0:
			return null;
		case 1:
			return input.consumeBoolean();
		case 2:
			return input.consumeIntegralInRange(-5, 5);
		case 3: {
			const number = input.consumeNumber();
			return Number.isFinite(number) ? number : 0;
		}
		default:
			return input.consumeString(4);
	}
}

function value(input: FuzzedDataProvider, depth: number): Json {
	const kind = input.consumeIntegralInRange(0, depth >= 3 ? 1 : 3);
	if (kind <= 1) return leaf(input);
	const count = input.consumeIntegralInRange(0, 4);
	if (kind === 2) {
		return Array.from({ length: count }, () => value(input, depth + 1));
	}
	const out: { [name: string]: Json } = {};
	for (let i = 0; i < count; i++) {
		setOwn(out, key(input), value(input, depth + 1));
	}
	return out;
}

// Edits `node` a little so the pair shares structure and the diff has adds,
// removes and replaces at depth instead of one root replace.
function mutate(node: Json, input: FuzzedDataProvider): Json {
	const die = input.consumeIntegralInRange(0, 9);
	if (die === 0) return value(input, 2);
	if (Array.isArray(node)) {
		if (die === 1) return [...node].reverse();
		if (die === 2) return [...node, value(input, 2)];
		if (die === 3) return node.slice(0, -1);
		return node.map((item) => mutate(item, input));
	}
	if (node !== null && typeof node === "object") {
		const out: { [name: string]: Json } = {};
		for (const [name, inner] of Object.entries(node)) {
			if (input.consumeIntegralInRange(0, 5) === 0) continue;
			setOwn(out, name, mutate(inner, input));
		}
		if (die === 1) setOwn(out, key(input), value(input, 2));
		return out;
	}
	return die < 5 ? node : leaf(input);
}

function parsePair(text: string): [Json, Json] | null {
	const split = text.indexOf("\n");
	if (split < 0) return null;
	try {
		return [
			JSON.parse(text.slice(0, split)) as Json,
			JSON.parse(text.slice(split + 1)) as Json,
		];
	} catch {
		return null;
	}
}

function check(before: Json, after: Json): void {
	const beforeText = JSON.stringify(before);
	const afterText = JSON.stringify(after);
	const note = `${beforeText} -> ${afterText}`;

	const forward = diffJson(before, after);
	const backward = diffJson(after, before);
	assert.equal(JSON.stringify(before), beforeText, "diff mutated before");
	assert.equal(JSON.stringify(after), afterText, "diff mutated after");
	assert.equal(backward.length, forward.length, note);
	assert.deepStrictEqual(
		normalise(applyChanges(before, forward)),
		normalise(after),
		note,
	);
	assert.deepStrictEqual(
		normalise(applyChanges(after, backward)),
		normalise(before),
		note,
	);
	assert.deepStrictEqual(diffJson(before, before), [], note);
	assert.deepStrictEqual(diffJson(before, JSON.parse(beforeText)), [], note);

	const redacted = diffRedacted(before, after);
	assert.equal(redacted.length, forward.length, note);
	redacted.forEach((change, i) => {
		assert.equal(change.path, forward[i]?.path, note);
		assert.equal(change.op, forward[i]?.op, note);
		if (!isTopApiKey(change.path)) return;
		for (const side of ["before", "after"] as const) {
			if (!(side in change)) continue;
			const raw = forward[i]?.[side];
			const shown = raw === null || raw === "" ? raw : "[REDACTED]";
			assert.deepStrictEqual(change[side], shown, note);
		}
	});
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	if (input.consumeBoolean()) {
		const pair = parsePair(input.consumeRemainingAsString());
		if (pair) check(pair[0], pair[1]);
		return;
	}
	const before = value(input, 0);
	const after = input.consumeBoolean()
		? value(input, 0)
		: mutate(before, input);
	check(before, after);
}
