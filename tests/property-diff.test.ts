import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fc from "fast-check";
import {
	diffRedacted,
	isRedactedKey,
	REDACTED,
	redactCredentials,
} from "../src/lib/credential-redaction.js";
import { diffJson, type JsonChange } from "../src/lib/json-diff.js";

// Property-based tests for the dry_run structural diff and its redaction. The
// hand-picked cases in json-diff.test.ts pin known shapes. These let
// fast-check generate JSON pairs, including keys named like inherited
// Object.prototype members, and check the diff against independent oracles:
// an applyChanges that replays the output onto `before`, an inverse relation,
// an ordering check over parsed paths, and a planted-secret scan.
//
// The seed is fixed so CI is deterministic. A failing property prints the seed,
// the shrunk counterexample and its path. Replay it with
// `fc.assert(prop, { seed, path })`.

const SEED = 0x1d1f_f5a3;
const NUM_RUNS = 200;
fc.configureGlobal({ seed: SEED, numRuns: NUM_RUNS });

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Segment = string | number;

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const PROTOTYPE_KEYS = [
	"toString",
	"constructor",
	"__proto__",
	"hasOwnProperty",
	"valueOf",
];
const AWKWARD_KEYS = [
	"",
	".",
	"..",
	"a.b",
	"[0]",
	"a[0]",
	"[",
	"]",
	'"',
	'a"b',
	"\\",
	"a b",
	"0",
	"-",
	"a-b",
	"$x",
	"é",
	" ",
];
const CREDENTIAL_KEYS = [
	"api_key",
	"apiKey",
	"password",
	"Authorization",
	"x-api-key",
	"client_secret",
];
const HEADERS_KEYS = ["custom_headers", "Custom-Headers"];
const PLANTED_KEYS = new Set([...CREDENTIAL_KEYS, ...HEADERS_KEYS]);

const SECRET_PREFIX = "s3cr3t-";
const SECRET_PATTERN = /s3cr3t-[0-9a-f]{12}/;
const SECRET_PATTERN_ALL = /s3cr3t-[0-9a-f]{12}/g;

// Draws repeat names often enough that two independent values share keys.
const keyArb: fc.Arbitrary<string> = fc.oneof(
	{ weight: 4, arbitrary: fc.constantFrom(...PROTOTYPE_KEYS) },
	{ weight: 3, arbitrary: fc.constantFrom(...AWKWARD_KEYS) },
	{ weight: 4, arbitrary: fc.constantFrom("a", "b", "c") },
	{ weight: 1, arbitrary: fc.string({ maxLength: 5 }) },
);

const leafArb: fc.Arbitrary<null | boolean | number | string> = fc.oneof(
	{
		weight: 6,
		arbitrary: fc.constantFrom<null | boolean | number | string>(
			null,
			true,
			false,
			0,
			-0,
			1,
			"",
			"a",
		),
	},
	{ weight: 1, arbitrary: fc.integer({ min: -1000, max: 1000 }) },
	{
		weight: 1,
		arbitrary: fc.double({ noNaN: true, noDefaultInfinity: true }),
	},
	{ weight: 1, arbitrary: fc.string({ maxLength: 5 }) },
);

const secretArb: fc.Arbitrary<string> = fc
	.stringMatching(/^[0-9a-f]{12}$/)
	.map((hex) => `${SECRET_PREFIX}${hex}`);

// What sits under a credential-named key: a secret, or a small tree of them.
const secretTree = fc.letrec<{
	node: Json;
	list: Json[];
	record: Record<string, Json>;
}>((tie) => ({
	node: fc.oneof(
		{ depthSize: "small", maxDepth: 2 },
		secretArb,
		tie("list"),
		tie("record"),
	),
	list: fc.array(tie("node"), { maxLength: 2 }),
	record: fc
		.array(fc.tuple(keyArb, tie("node")), { maxLength: 2 })
		.map((entries) => Object.fromEntries(entries)),
})).node;

const headersArb: fc.Arbitrary<Json> = fc
	.array(fc.tuple(keyArb, secretTree), { maxLength: 3 })
	.map((entries) => Object.fromEntries(entries));

function entryArb(valueArb: fc.Arbitrary<Json>): fc.Arbitrary<[string, Json]> {
	return fc.oneof(
		{ weight: 8, arbitrary: fc.tuple(keyArb, valueArb) },
		{
			weight: 2,
			arbitrary: fc.tuple(fc.constantFrom(...CREDENTIAL_KEYS), secretTree),
		},
		{
			weight: 1,
			arbitrary: fc.tuple(fc.constantFrom(...HEADERS_KEYS), headersArb),
		},
	);
}

// Object.fromEntries defines own properties, so a generated `__proto__` key
// stays an own key, as it does after JSON.parse.
const tree = fc.letrec<{
	value: Json;
	list: Json[];
	record: Record<string, Json>;
}>((tie) => ({
	value: fc.oneof(
		{ depthSize: "small", maxDepth: 3 },
		leafArb,
		tie("list"),
		tie("record"),
	),
	list: fc.array(tie("value"), { maxLength: 4 }),
	record: fc
		.array(entryArb(tie("value")), { maxLength: 4 })
		.map((entries) => Object.fromEntries(entries)),
}));

const rootArb: fc.Arbitrary<Json> = fc.oneof(
	{ weight: 1, arbitrary: tree.value },
	{ weight: 4, arbitrary: tree.record },
	{ weight: 1, arbitrary: tree.list },
);

// Pre-drawn dice and pools that `mutate` reads in order, so the whole pair is
// an ordinary data tuple that fast-check can shrink.
interface Dice {
	rolls: number[];
	values: Json[];
	keys: string[];
	leaves: Json[];
	secrets: string[];
}

const diceArb: fc.Arbitrary<Dice> = fc.record({
	rolls: fc.array(fc.integer({ min: 0, max: 99 }), {
		minLength: 1,
		maxLength: 48,
	}),
	values: fc.array(tree.value, { minLength: 1, maxLength: 4 }),
	keys: fc.array(keyArb, { minLength: 1, maxLength: 4 }),
	leaves: fc.array(leafArb, { minLength: 1, maxLength: 4 }),
	secrets: fc.array(secretArb, { minLength: 1, maxLength: 3 }),
});

// Edits `value` a little, so the pair shares most of its structure and the
// diff has adds, removes and replaces at depth instead of one root replace.
function mutate(value: Json, dice: Dice): Json {
	let cursor = 0;
	const roll = (max: number): number => {
		const next = dice.rolls[cursor++ % dice.rolls.length] as number;
		return next % (max + 1);
	};
	const pick = <T>(pool: readonly T[]): T => pool[roll(pool.length - 1)] as T;

	const edit = (node: Json): Json => {
		const die = roll(9);
		if (die === 0) return pick(dice.values);
		if (Array.isArray(node)) {
			if (die === 1) return [...node].reverse();
			if (die === 2) return [...node, pick(dice.values)];
			if (die === 3) return node.slice(0, -1);
			if (die === 4 && node.length > 1) return [...node.slice(1), node[0]];
			return node.map(edit);
		}
		if (node !== null && typeof node === "object") {
			const entries: [string, Json][] = [];
			for (const [key, inner] of Object.entries(node)) {
				if (roll(5) === 0) continue;
				entries.push([key, edit(inner)]);
			}
			if (die === 1) entries.push([pick(dice.keys), pick(dice.values)]);
			if (die === 2) entries.reverse();
			return Object.fromEntries(entries);
		}
		if (die < 5) return node;
		if (typeof node === "string" && node.startsWith(SECRET_PREFIX)) {
			return pick(dice.secrets);
		}
		return pick(dice.leaves);
	};
	return edit(value);
}

// Three of four pairs are an edit of one value, the rest are independent.
const pairArb: fc.Arbitrary<[Json, Json]> = fc
	.tuple(rootArb, rootArb, diceArb, fc.integer({ min: 0, max: 3 }))
	.map(([before, other, dice, mode]) => [
		before,
		mode === 0 ? other : mutate(before, dice),
	]);

// ---------------------------------------------------------------------------
// Oracles
// ---------------------------------------------------------------------------

function normalise(value: unknown): unknown {
	return JSON.parse(JSON.stringify(value));
}

function context(before: unknown, after: unknown, changes?: unknown): string {
	return JSON.stringify({ before, after, changes });
}

function setOwn(target: object, key: string, value: unknown): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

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

// Same object with every key list reversed, at every depth.
function reorderKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(reorderKeys);
	if (value !== null && typeof value === "object") {
		const out = {};
		for (const [key, inner] of Object.entries(value).reverse()) {
			setOwn(out, key, reorderKeys(inner));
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

function compareSegments(a: Segment[], b: Segment[]): number {
	const shared = Math.min(a.length, b.length);
	for (let i = 0; i < shared; i++) {
		const x = a[i];
		const y = b[i];
		if (x === y) continue;
		if (typeof x === "number" && typeof y === "number") return x - y;
		if (typeof x === "string" && typeof y === "string") return x < y ? -1 : 1;
		assert.fail(`siblings of different kinds: ${String(x)} and ${String(y)}`);
	}
	return a.length - b.length;
}

function isPrefix(prefix: Segment[], of: Segment[]): boolean {
	return (
		prefix.length <= of.length &&
		prefix.every((segment, index) => segment === of[index])
	);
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

// Replays a diff onto a copy of `root`. Every step checks what the change
// claims about the document first: an add lands on an absent key or the next
// array slot, a replace and a remove see the recorded `before`. Removes run
// last, back to front, so array indexes stay valid.
function applyChanges(root: unknown, changes: readonly JsonChange[]): unknown {
	let doc = clone(root);
	const removals: JsonChange[] = [];
	for (const change of changes) {
		if (change.op === "remove") removals.push(change);
		else doc = applyOne(doc, change);
	}
	for (const change of removals.reverse()) doc = applyOne(doc, change);
	return doc;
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

function hasRedactedKey(value: unknown): boolean {
	if (Array.isArray(value)) return value.some(hasRedactedKey);
	if (value !== null && typeof value === "object") {
		return Object.entries(value).some(
			([key, inner]) => isRedactedKey(key) || hasRedactedKey(inner),
		);
	}
	return false;
}

// ---------------------------------------------------------------------------
// diffJson
// ---------------------------------------------------------------------------

describe("diffJson (properties)", () => {
	it("reports nothing for equal values, a structuredClone included", () => {
		fc.assert(
			fc.property(rootArb, (value) => {
				assert.deepStrictEqual(diffJson(value, value), []);
				assert.deepStrictEqual(diffJson(value, structuredClone(value)), []);
				assert.deepStrictEqual(diffJson(value, clone(value)), []);
			}),
		);
	});

	it("replays onto before to give after, with null kept apart from absent", () => {
		fc.assert(
			fc.property(pairArb, ([before, after]) => {
				const snapshot = JSON.stringify(before);
				const changes = diffJson(before, after);
				const note = context(before, after, changes);
				sameValue(applyChanges(before, changes), after, note);
				sameValue(applyChanges(after, diffJson(after, before)), before, note);
				assert.equal(JSON.stringify(before), snapshot, "diff mutated before");
			}),
		);
	});

	it("gives the inverse changes when the inputs swap", () => {
		fc.assert(
			fc.property(pairArb, ([before, after]) => {
				const forward = diffJson(before, after);
				const backward = diffJson(after, before);
				const note = context(before, after, { forward, backward });
				assert.equal(backward.length, forward.length, note);
				const swapped = { add: "remove", remove: "add", replace: "replace" };
				forward.forEach((change, index) => {
					const inverse = backward[index] as JsonChange;
					assert.equal(inverse.path, change.path, note);
					assert.equal(inverse.op, swapped[change.op], note);
					assert.equal(
						Object.hasOwn(inverse, "before"),
						Object.hasOwn(change, "after"),
						note,
					);
					assert.equal(
						Object.hasOwn(inverse, "after"),
						Object.hasOwn(change, "before"),
						note,
					);
					if (Object.hasOwn(change, "after")) {
						sameValue(inverse.before, change.after, note);
					}
					if (Object.hasOwn(change, "before")) {
						sameValue(inverse.after, change.before, note);
					}
				});
			}),
		);
	});

	it("is deterministic, ordered by key then index, whatever the key order", () => {
		fc.assert(
			fc.property(pairArb, ([before, after]) => {
				const changes = diffJson(before, after);
				const note = context(before, after, changes);
				assert.deepStrictEqual(diffJson(before, after), changes, note);
				assert.deepStrictEqual(
					diffJson(reorderKeys(before), reorderKeys(after)),
					changes,
					note,
				);
				const parsed = changes.map((change) => parsePath(change.path));
				for (let i = 1; i < parsed.length; i++) {
					const order = compareSegments(
						parsed[i - 1] as Segment[],
						parsed[i] as Segment[],
					);
					assert.ok(order < 0, `out of order at ${i}: ${note}`);
				}
			}),
		);
	});

	it("reports each path once and never inside another reported path", () => {
		fc.assert(
			fc.property(pairArb, ([before, after]) => {
				const changes = diffJson(before, after);
				const note = context(before, after, changes);
				const paths = changes.map((change) => change.path);
				assert.equal(new Set(paths).size, paths.length, note);
				const parsed = paths.map(parsePath);
				for (const [i, outer] of parsed.entries()) {
					for (const [j, inner] of parsed.entries()) {
						if (i !== j) assert.ok(!isPrefix(outer, inner), note);
					}
				}
			}),
		);
	});

	it("emits plain change objects with exactly the fields their op needs", () => {
		const FIELDS = {
			add: ["path", "op", "after"],
			remove: ["path", "op", "before"],
			replace: ["path", "op", "before", "after"],
		};
		fc.assert(
			fc.property(pairArb, ([before, after]) => {
				for (const change of diffJson(before, after)) {
					assert.equal(Object.getPrototypeOf(change), Object.prototype);
					assert.deepStrictEqual(
						Object.keys(change).sort(),
						[...FIELDS[change.op]].sort(),
						context(before, after, change),
					);
				}
			}),
		);
	});
});

// ---------------------------------------------------------------------------
// diffRedacted
// ---------------------------------------------------------------------------

function plantedSecrets(...docs: unknown[]): string[] {
	return docs.flatMap(
		(doc) => JSON.stringify(doc).match(SECRET_PATTERN_ALL) ?? [],
	);
}

describe("diffRedacted (properties)", () => {
	it("catches a planted secret in diffJson output that diffRedacted hides", () => {
		const before = { custom_headers: { "X-Trace": "a" } };
		const after = { custom_headers: { "X-Trace": "s3cr3t-0123456789ab" } };
		assert.match(JSON.stringify(diffJson(before, after)), SECRET_PATTERN);
		assert.doesNotMatch(
			JSON.stringify(diffRedacted(before, after)),
			SECRET_PATTERN,
		);
	});

	it("never prints a secret planted under a credential-named key", () => {
		fc.assert(
			fc.property(pairArb, ([before, after]) => {
				const text = JSON.stringify(diffRedacted(before, after));
				for (const secret of plantedSecrets(before, after)) {
					assert.ok(
						!text.includes(secret),
						`${secret} leaked: ${context(before, after, text)}`,
					);
				}
			}),
		);
	});

	it("keeps every diffJson change and masks the ones under a credential key", () => {
		fc.assert(
			fc.property(pairArb, ([before, after]) => {
				const raw = diffJson(before, after);
				const redacted = diffRedacted(before, after);
				const note = context(before, after, { raw, redacted });
				assert.equal(redacted.length, raw.length, note);
				raw.forEach((change, index) => {
					const out = redacted[index] as JsonChange;
					assert.equal(out.path, change.path, note);
					assert.equal(out.op, change.op, note);
					assert.equal(Object.getPrototypeOf(out), Object.prototype, note);
					const keys = parsePath(change.path).filter(
						(segment): segment is string => typeof segment === "string",
					);
					const masked = keys.some(isRedactedKey);
					if (keys.some((key) => PLANTED_KEYS.has(key))) {
						assert.ok(masked, `planted key not treated as credential: ${note}`);
					}
					for (const field of ["before", "after"] as const) {
						assert.equal(
							Object.hasOwn(out, field),
							Object.hasOwn(change, field),
							note,
						);
						if (!Object.hasOwn(change, field)) continue;
						if (masked) {
							assert.equal(out[field], REDACTED, note);
						} else if (hasRedactedKey(change[field])) {
							sameValue(out[field], redactCredentials(change[field]), note);
						} else {
							assert.deepStrictEqual(out[field], change[field], note);
						}
					}
				});
			}),
		);
	});
});
