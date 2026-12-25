import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	assertNoRedactedMarkers,
	findRedactedMarkers,
	REDACTED,
} from "../src/lib/credential-redaction.js";

// Coverage-guided fuzz target for the redaction-marker walk in
// src/lib/credential-redaction.ts: findRedactedMarkers, which lists the path of
// every string that carries the mask, and assertNoRedactedMarkers, which
// refuses a write payload that holds one. A string carries it when it is
// exactly `[REDACTED]`, when it holds `[REDACTED]@`, when it is the value of a
// query parameter (after `?`, `&`, `#` or `;`), or when one whitespace-free run
// of it holds both `://` and `[REDACTED]`. All but the first also count the
// percent-encoded `%5BREDACTED%5D`, hex digits in either case. A parameter name
// holds no white space, except in a member whose key names a URL. A list's
// items, through nested lists too, count as sitting under the list's key. The walk can't swap a too-deep
// subtree for the marker, so at 64 levels it throws a clear error instead, and
// the refusal names at most 20 paths of at most 200 characters.
//
// The fuzz input builds write payloads: a small random tree, or one wide level
// of up to 80 values, planted with markers, near misses (`[REDACTED] `,
// `[redacted]`, a key named like the marker) and strings glued from URL pieces, wrapped in up to a few thousand
// levels of single-child arrays and objects, sometimes with a marker beside the
// subtree and sometimes as an object that contains itself. Keys include ones
// that need quoting in a path, `__proto__`, and names long enough to be
// truncated in the message.
//
// Invariants:
//   - Judged against an iterative reference walk (no recursion, so no depth
//     limit of its own): the walk returns exactly the reference's paths, in
//     order, or throws the depth error when anything sits 64 levels down.
//   - The only error is the depth error, a plain Error. Never a RangeError,
//     however deep or cyclic the payload.
//   - assertNoRedactedMarkers returns for a payload with no marker, and
//     otherwise throws a message that names the first 20 paths, each cut to 200
//     characters, counts the rest, and stays under a fixed length bound.
//   - The same payload gives the same result twice, and a frozen payload is
//     never modified.

const MAX_DEPTH = 64;
const MAX_PATHS = 20;
const MAX_PATH_LENGTH = 200;
// 20 paths of 200 characters, the ellipsis and ", " around each, then the
// fixed text and the "+N more" count.
const MESSAGE_BOUND = MAX_PATHS * (MAX_PATH_LENGTH + 5) + 700;

const KEYS = [
	"a",
	"b",
	"c0",
	"a-b",
	"$x",
	"_y",
	"a.b",
	"a b",
	"",
	"1",
	"10",
	"2x",
	"[0]",
	'"q"',
	"\n",
	"\u{00e9}",
	"__proto__",
	"constructor",
	"[REDACTED]",
	"REDACTED",
	"https://[REDACTED]@h",
	"url",
	"custom_host",
	"callback.URL",
] as const;
const LOOKALIKES = [
	"[REDACTED] ",
	" [REDACTED]",
	"[redacted]",
	"REDACTED",
	"x[REDACTED]x",
	"[REDACTED][REDACTED]",
	"[REDACTED",
	"",
	"replace it with [REDACTED] please",
	"see https://docs.example and drop [REDACTED]",
	"%5BREDACTED%5D",
	"https://h/%5Bredacted%5D",
	"https://[redacted]@h",
	"[REDACTED]\thttps://h",
	"h/v1?api-key=[REDACTED]",
	"h#k=%5BREDACTED%5D",
	"a=b?=[REDACTED]",
	"why? answer=[REDACTED]",
	"a;k=[REDACTED]",
	"a; k=[REDACTED]",
	"https://h?my key=[REDACTED]",
	"R&D budget=[REDACTED]",
] as const;
// Pieces glued into longer strings, some of which carry the mask and some not.
const FRAGMENTS = [
	"[REDACTED]",
	"%5BREDACTED%5D",
	"%5bREDACTED%5d",
	"%5BREDACTED%5",
	"[redacted]",
	"@",
	"%40",
	"://",
	"//",
	"https:",
	"u:p",
	"h.example",
	"/",
	"?k=",
	";k=",
	"?my k=",
	";",
	" ",
	"\t",
	"\n",
	"\u{00a0}",
	"x",
] as const;

// ---------------------------------------------------------------------------
// Reference: an explicit stack in place of recursion, paths built by character
// class rather than a regular expression.
// ---------------------------------------------------------------------------

type Walk = { deep: true } | { deep: false; paths: string[] };

const SPELLINGS = [
	"[REDACTED]",
	"%5BREDACTED%5D",
	"%5BREDACTED%5d",
	"%5bREDACTED%5D",
	"%5bREDACTED%5d",
];

/** The string split at every white space character, by hand. */
function runs(value: string): string[] {
	const found: string[] = [""];
	for (const char of value) {
		if (char.trim() === "") found.push("");
		else found[found.length - 1] += char;
	}
	return found;
}

/** True for a key whose string is one URL from end to end. */
function namesUrl(key: string): boolean {
	const joined = [...key.toLowerCase()]
		.filter((char) => char.trim() !== "" && !"_-.".includes(char))
		.join("");
	return (
		joined === "host" ||
		joined === "customhost" ||
		["url", "uri", "endpoint"].some((end) => joined.endsWith(end))
	);
}

/** `?name=` and its `&`, `#` and `;` forms before the marker, read backwards. */
function isQueryValue(
	value: string,
	marker: string,
	spacedNames: boolean,
): boolean {
	let at = value.indexOf(`=${marker}`);
	while (at !== -1) {
		for (let index = at - 1; index >= 0; index -= 1) {
			const char = value.charAt(index);
			if ("?&#;".includes(char)) return true;
			if (char === "=" || (!spacedNames && char.trim() === "")) break;
		}
		at = value.indexOf(`=${marker}`, at + 1);
	}
	return false;
}

function carriesMask(value: string, key: string): boolean {
	if (value === "[REDACTED]") return true;
	if (SPELLINGS.some((marker) => value.includes(`${marker}@`))) return true;
	const spaced = namesUrl(key);
	if (SPELLINGS.some((marker) => isQueryValue(value, marker, spaced))) {
		return true;
	}
	return runs(value).some(
		(run) =>
			run.includes("://") && SPELLINGS.some((marker) => run.includes(marker)),
	);
}

function isPathStart(char: string): boolean {
	return (
		(char >= "A" && char <= "Z") ||
		(char >= "a" && char <= "z") ||
		char === "_" ||
		char === "$"
	);
}

function isPathChar(char: string): boolean {
	return isPathStart(char) || (char >= "0" && char <= "9") || char === "-";
}

function childPath(path: string, key: string): string {
	const plain =
		key !== "" &&
		isPathStart(key.charAt(0)) &&
		[...key].every((char) => isPathChar(char));
	if (!plain) return `${path}[${JSON.stringify(key)}]`;
	return path === "" ? key : `${path}.${key}`;
}

function referenceWalk(root: unknown): Walk {
	const paths: string[] = [];
	type Item = { value: unknown; path: string; depth: number; key?: string };
	const stack: Item[] = [{ value: root, path: "", depth: 0 }];
	for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
		const { value, path, depth, key = "" } = item;
		if (typeof value === "string" && carriesMask(value, key)) {
			paths.push(path);
			continue;
		}
		if (value === null || typeof value !== "object") continue;
		if (depth >= MAX_DEPTH) return { deep: true };
		if (Array.isArray(value)) {
			for (let index = value.length - 1; index >= 0; index -= 1) {
				stack.push({
					value: value[index],
					path: `${path}[${index}]`,
					// A list's items keep its name.
					key,
					depth: depth + 1,
				});
			}
		} else {
			const entries = Object.entries(value);
			for (let index = entries.length - 1; index >= 0; index -= 1) {
				const [key, inner] = entries[index] as [string, unknown];
				stack.push({
					value: inner,
					path: childPath(path, key),
					key,
					depth: depth + 1,
				});
			}
		}
	}
	return { deep: false, paths };
}

// ---------------------------------------------------------------------------
// Payload generation
// ---------------------------------------------------------------------------

function setOwn(target: object, key: string, value: unknown): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

class Builder {
	private nodes = 0;

	constructor(private readonly input: FuzzedDataProvider) {}

	private int(min: number, max: number): number {
		return this.input.consumeIntegralInRange(min, max);
	}

	private pick<T>(items: readonly T[]): T {
		return items[this.int(0, items.length - 1)] as T;
	}

	private key(): string {
		switch (this.int(0, 5)) {
			case 0:
				return this.input.consumeString(6);
			case 1:
				// Long enough that a path through it is cut in the message.
				return "k".repeat(this.int(120, 260));
			default:
				return this.pick(KEYS);
		}
	}

	private leaf(): unknown {
		this.nodes += 1;
		switch (this.int(0, 11)) {
			case 0:
			case 1:
			case 2:
			case 3:
				return REDACTED;
			case 4:
				return this.pick(LOOKALIKES);
			case 5:
				return this.int(-3, 3);
			case 6:
				return null;
			case 7:
				return this.input.consumeBoolean();
			case 8:
				return undefined;
			case 9:
			case 10:
				return this.glued();
			default:
				return this.input.consumeString(5);
		}
	}

	private glued(): string {
		let value = "";
		const length = this.int(1, 6);
		for (let i = 0; i < length; i++) value += this.pick(FRAGMENTS);
		return value;
	}

	/** A small random tree, at most `depth` levels of containers. */
	private tree(depth: number): unknown {
		if (depth <= 0 || this.nodes > 300) return this.leaf();
		this.nodes += 1;
		switch (this.int(0, 3)) {
			case 0:
				return this.leaf();
			case 1: {
				const items: unknown[] = [];
				const length = this.int(0, 5);
				for (let i = 0; i < length; i++) items.push(this.tree(depth - 1));
				// A hole reads as undefined; the walk steps over it.
				if (this.int(0, 7) === 0) items.length += 1;
				return items;
			}
			default: {
				const record: Record<string, unknown> = {};
				const length = this.int(0, 5);
				for (let i = 0; i < length; i++) {
					setOwn(record, this.key(), this.tree(depth - 1));
				}
				return record;
			}
		}
	}

	/** One flat level of many values, so there are more markers than paths shown. */
	private wide(): unknown {
		const count = this.int(0, 80);
		if (this.input.consumeBoolean()) {
			return Array.from({ length: count }, () => this.leaf());
		}
		const record: Record<string, unknown> = {};
		for (let i = 0; i < count; i++) {
			setOwn(record, this.int(0, 3) === 0 ? this.key() : `k${i}`, this.leaf());
		}
		return record;
	}

	/** An object that contains itself, which only the depth cap can stop. */
	private cycle(): unknown {
		const loop: Record<string, unknown> = {};
		setOwn(loop, "self", loop);
		setOwn(loop, "marker", REDACTED);
		return loop;
	}

	/** `levels` single-child arrays and objects around a subtree. */
	private wrap(inner: unknown, levels: number): unknown {
		let node = inner;
		for (let level = 0; level < levels; level++) {
			const sibling = this.int(0, 5) === 0;
			if (this.input.consumeBoolean()) {
				node = sibling ? [REDACTED, node] : [node];
			} else {
				const record: Record<string, unknown> = {};
				if (sibling) setOwn(record, this.key(), REDACTED);
				setOwn(record, this.key(), node);
				node = record;
			}
		}
		return node;
	}

	payload(): unknown {
		const shape = this.int(0, 15);
		const inner =
			shape === 0 ? this.cycle() : shape < 6 ? this.wide() : this.tree(4);
		// Most payloads sit near the limit, a few go far past it.
		const mode = this.int(0, 7);
		const levels =
			mode < 4
				? this.int(0, 70)
				: mode < 7
					? this.int(55, 68)
					: this.int(0, 4000);
		return this.wrap(inner, levels);
	}
}

/** Freeze every container so a walk that wrote to the payload would throw. */
function freezeAll(root: unknown): void {
	const seen = new Set<object>();
	const stack: unknown[] = [root];
	while (stack.length > 0) {
		const value = stack.pop();
		if (value !== null && typeof value === "object" && !seen.has(value)) {
			seen.add(value);
			Object.freeze(value);
			stack.push(...Object.values(value));
		}
	}
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

type Attempt<T> = { value: T } | { error: unknown };

function attempt<T>(run: () => T): Attempt<T> {
	try {
		return { value: run() };
	} catch (error) {
		return { error };
	}
}

function assertDepthError(error: unknown, label: string): void {
	assert.ok(
		error instanceof Error,
		`${label}: threw a non-error ${String(error)}`,
	);
	assert.ok(
		!(error instanceof RangeError),
		`${label}: threw a RangeError: ${error.message}`,
	);
	assert.equal(error.constructor, Error, `${label}: not a plain Error`);
	assert.match(
		error.message,
		/^Refusing a payload nested more than 64 levels deep: /,
		`${label}: not the depth error`,
	);
}

function checkFind(payload: unknown, expected: Walk): void {
	const first = attempt(() => findRedactedMarkers(payload));
	const second = attempt(() => findRedactedMarkers(payload));
	if (expected.deep) {
		assert.ok("error" in first, "findRedactedMarkers did not refuse");
		assertDepthError(first.error, "findRedactedMarkers");
		assert.ok("error" in second);
		assert.equal(
			(second.error as Error).message,
			(first.error as Error).message,
		);
		return;
	}
	assert.ok(
		"value" in first,
		`findRedactedMarkers threw ${String("error" in first && first.error)}`,
	);
	assert.deepStrictEqual(first.value, expected.paths);
	assert.deepStrictEqual("value" in second && second.value, first.value);
}

function checkAssert(payload: unknown, expected: Walk): void {
	const first = attempt(() => assertNoRedactedMarkers(payload));
	const second = attempt(() => assertNoRedactedMarkers(payload));
	if (expected.deep) {
		assert.ok("error" in first, "assertNoRedactedMarkers did not refuse");
		assertDepthError(first.error, "assertNoRedactedMarkers");
		return;
	}
	if (expected.paths.length === 0) {
		assert.ok(
			"value" in first,
			`assertNoRedactedMarkers threw on a clean payload: ${String("error" in first && (first.error as Error).message)}`,
		);
		assert.ok("value" in second);
		return;
	}
	assert.ok("error" in first, "assertNoRedactedMarkers let a marker through");
	const error = first.error;
	assert.ok(error instanceof Error);
	assert.ok(!(error instanceof RangeError), error.message);
	assert.equal(error.constructor, Error);
	const shown = expected.paths
		.slice(0, MAX_PATHS)
		.map((path) =>
			path.length > MAX_PATH_LENGTH
				? `${path.slice(0, MAX_PATH_LENGTH)}...`
				: path,
		);
	const rest = expected.paths.length - shown.length;
	const more = rest > 0 ? `, +${rest} more` : "";
	assert.ok(
		error.message.startsWith(
			`Refusing to send ${REDACTED} at ${shown.join(", ")}${more}. `,
		),
		`message does not name the paths: ${error.message.slice(0, 400)}`,
	);
	assert.ok(
		error.message.length <= MESSAGE_BOUND,
		`message is ${error.message.length} characters, over ${MESSAGE_BOUND}`,
	);
	assert.ok("error" in second);
	assert.equal((second.error as Error).message, error.message);
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const payload = new Builder(input).payload();
	freezeAll(payload);
	const expected = referenceWalk(payload);
	checkFind(payload, expected);
	checkAssert(payload, expected);
}
