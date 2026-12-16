/**
 * Exact-value scrubbing for tool results. A per-caller Portkey key is the only
 * caller today: it must not appear anywhere a tool hands back, whatever field
 * or error text it landed in.
 *
 * Only values are scrubbed. The MCP envelope (content[].type, isError, the
 * names of `_meta` and content block fields, and the `ok`, `data` and `error`
 * fields of the standard envelope) keeps its shape, so a value that happens to
 * equal "text" can't break it. Strings in `_meta` and in non-text content
 * blocks are scrubbed too, except base64 `data` and `blob` fields. Each value
 * is also scrubbed in its JSON-escaped and percent-encoded spellings.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { isRecord } from "./type-guards.js";

export const REDACTED_VALUE = "[REDACTED]";

/**
 * Every spelling to remove, in the order they are removed: for each value, its
 * JSON-escaped spelling, its percent-encoded spelling (matched whatever the
 * case of each hex escape), then the value itself.
 * Built once per redaction call so a walk over a large result doesn't rebuild
 * them for every string and property name.
 */
interface Needle {
	readonly text: string;
	/** Set for a percent-encoded spelling, whose escapes match in any hex case. */
	readonly pattern?: RegExp;
}
type Needles = readonly Needle[];

function prepareNeedles(values: readonly string[]): Needles {
	const needles: Needle[] = [];
	for (const value of values) {
		// The JSON-escaped spelling first: the envelope text is JSON inside a
		// string, so a value holding a quote or backslash appears escaped there.
		const escaped = JSON.stringify(value).slice(1, -1);
		if (escaped !== value) {
			needles.push({ text: escaped });
		}
		// The percent-encoded spelling, as an upstream echoes it back in a URL or
		// a query string. Some upstreams and proxies echo escapes in lowercase
		// hex (%2b for %2B) or mix the two in one string, so each escape matches
		// in either case.
		const encoded = encodeURIComponent(value);
		if (encoded !== value) {
			needles.push({ text: encoded, pattern: percentEncodedPattern(encoded) });
		}
		// URLSearchParams spells it differently: it escapes `~!'()`, which
		// encodeURIComponent leaves literal, and writes a space as `+`. A key
		// echoed through a query string comes back this way.
		const form = new URLSearchParams({ k: value }).toString().slice(2);
		if (form !== value && form !== encoded) {
			// A form spelling with no escape (`a+b`) has no hex to match in either case.
			needles.push(
				form.includes("%")
					? { text: form, pattern: percentEncodedPattern(form) }
					: { text: form },
			);
		}
		needles.push({ text: value });
	}
	return needles;
}

/**
 * A pattern that matches a percent-encoded spelling with each escape's hex
 * letters in either case, and everything else exactly. Only literals and
 * two-letter classes, so matching it can't backtrack badly, and one pass over
 * the text finds every occurrence however the escapes are mixed.
 */
function percentEncodedPattern(encoded: string): RegExp {
	let source = "";
	for (let index = 0; index < encoded.length; index += 1) {
		const char = encoded[index] as string;
		if (char === "%") {
			source += `%${hexClass(encoded[index + 1])}${hexClass(encoded[index + 2])}`;
			index += 2;
		} else {
			source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		}
	}
	return new RegExp(source, "g");
}

function hexClass(digit: string | undefined): string {
	const char = digit as string;
	const lower = char.toLowerCase();
	const upper = char.toUpperCase();
	return lower === upper ? char : `[${lower}${upper}]`;
}

/**
 * Remove each needle in order. A needle the text doesn't contain costs a scan
 * and no allocation, so a string with nothing to scrub comes back as it was.
 * The check runs against the text as it stands, because an earlier removal
 * can leave behind text that a later needle matches.
 */
function scrubText(text: string, needles: Needles): string {
	let redacted = text;
	for (const needle of needles) {
		if (needle.pattern) {
			if (redacted.includes("%")) {
				redacted = redacted.replace(needle.pattern, REDACTED_VALUE);
			}
		} else if (redacted.includes(needle.text)) {
			redacted = redacted.split(needle.text).join(REDACTED_VALUE);
		}
	}
	return redacted;
}

export function redactStringValues(
	text: string,
	values: readonly string[],
): string {
	return scrubText(text, prepareNeedles(values));
}

/**
 * The exact values the running tool call will have scrubbed from its result.
 * A tool that cuts a string down (a preview) calls `redactActiveValues` on the
 * whole source first, so a key straddling the cut can't leave a fragment the
 * result scrubber no longer recognises.
 */
const activeRedactValues = new AsyncLocalStorage<readonly string[]>();

/** Runs `run` with `values` as the active set, whatever it awaits. */
export function withActiveRedactValues<T>(
	values: readonly string[],
	run: () => T,
): T {
	return activeRedactValues.run(values, run);
}

/** `text` with the active values scrubbed, or as it was when none are active. */
export function redactActiveValues(text: string): string {
	const values = activeRedactValues.getStore();
	return values === undefined || values.length === 0
		? text
		: redactStringValues(text, values);
}

/**
 * Set an own data property the way Object.fromEntries does, so a `__proto__`
 * key lands as a key instead of reaching the prototype setter.
 */
function setOwn(
	target: Record<string, unknown>,
	name: string,
	value: unknown,
): void {
	if (name === "__proto__") {
		Object.defineProperty(target, name, {
			value,
			writable: true,
			enumerable: true,
			configurable: true,
		});
	} else {
		target[name] = value;
	}
}

/**
 * Scrub an object's property names and values. Two names that scrub to the
 * same text must not merge, or one value would vanish: a name that scrubbing
 * left alone keeps it, and each scrubbed name that would collide gets `#2`,
 * `#3` and so on, in the order the properties appear.
 */
function scrubRecord(
	record: Record<string, unknown>,
	needles: Needles,
	depth: number,
	keepNames?: ReadonlySet<string>,
	scrubChild?: (name: string, value: unknown) => unknown,
): Record<string, unknown> {
	const scrubValue = (name: string): unknown =>
		scrubChild
			? scrubChild(name, record[name])
			: scrubNode(record[name], needles, depth + 1);
	const names = Object.keys(record);
	// Only built once a name actually changes; most records have nothing to
	// scrub in their names.
	let scrubbedNames: string[] | undefined;
	for (let index = 0; index < names.length; index += 1) {
		const name = names[index] as string;
		const scrubbed = keepNames?.has(name) ? name : scrubText(name, needles);
		if (scrubbed !== name) {
			scrubbedNames ??= names.slice();
			scrubbedNames[index] = scrubbed;
		}
	}
	const result: Record<string, unknown> = {};
	if (scrubbedNames === undefined) {
		for (const name of names) {
			setOwn(result, name, scrubValue(name));
		}
		return result;
	}
	const taken = new Set<string>();
	for (let index = 0; index < names.length; index += 1) {
		if (scrubbedNames[index] === names[index]) {
			taken.add(names[index] as string);
		}
	}
	// The next suffix to try for each scrubbed name. `taken` only grows, so a
	// suffix below the one a base reached stays taken, and starting there gives
	// the same numbering as starting over at 2 without the quadratic rescans.
	const nextSuffix = new Map<string, number>();
	for (let index = 0; index < names.length; index += 1) {
		const name = names[index] as string;
		let scrubbed = scrubbedNames[index] as string;
		if (scrubbed !== name) {
			const base = scrubbed;
			let suffix = nextSuffix.get(base) ?? 2;
			while (taken.has(scrubbed)) {
				scrubbed = `${base}#${suffix}`;
				suffix += 1;
			}
			nextSuffix.set(base, suffix);
			taken.add(scrubbed);
		}
		setOwn(result, scrubbed, scrubValue(name));
	}
	return result;
}

/**
 * How deep a payload, `_meta` or a content block is walked before a subtree
 * is replaced outright. It
 * matches the 64 levels credential redaction allows, which is well past any
 * real tool result and far short of the stack.
 */
const MAX_PAYLOAD_DEPTH = 64;

function scrubNode(node: unknown, needles: Needles, depth: number): unknown {
	if (typeof node === "string") {
		return scrubText(node, needles);
	}
	if (!Array.isArray(node) && !isRecord(node)) {
		return node;
	}
	if (depth >= MAX_PAYLOAD_DEPTH) {
		return REDACTED_VALUE;
	}
	if (Array.isArray(node)) {
		return node.map((item) => scrubNode(item, needles, depth + 1));
	}
	return scrubRecord(node as Record<string, unknown>, needles, depth);
}

/**
 * Scrub every string in a payload, property names included. Past
 * MAX_PAYLOAD_DEPTH the subtree is replaced with the marker, so a structure
 * nested thousands deep scrubs instead of overflowing the stack.
 */
export function scrubPayload(
	node: unknown,
	values: readonly string[],
	depth = 0,
): unknown {
	return scrubNode(node, prepareNeedles(values), depth);
}

/** The standard envelope's own field names, and those of its `error`. */
const ENVELOPE_NAMES: ReadonlySet<string> = new Set(["ok", "data", "error"]);
const ERROR_FIELD_NAMES: ReadonlySet<string> = new Set(["message", "details"]);

/**
 * Scrub the standard envelope's contents and leave its own field names alone:
 * `ok`, `data` and `error` stay where they are, as do `message` and `details`
 * in `error`. Any other name is an upstream's, so it is scrubbed like a name
 * anywhere else in the payload. The envelope's values are walked from depth 0.
 */
function scrubEnvelope(envelope: unknown, needles: Needles): unknown {
	if (!isRecord(envelope) || Array.isArray(envelope)) {
		return scrubNode(envelope, needles, 0);
	}
	return scrubRecord(envelope, needles, -1, ENVELOPE_NAMES, (name, value) =>
		name === "error" && isRecord(value) && !Array.isArray(value)
			? scrubRecord(value, needles, -1, ERROR_FIELD_NAMES)
			: scrubNode(value, needles, 0),
	);
}

/** Fields that hold base64 or raw bytes: image and audio `data`, resource `blob`. */
const BINARY_FIELDS: ReadonlySet<string> = new Set(["data", "blob"]);

/**
 * Scrub every string value under a node, leaving property names alone. Used for
 * `_meta` and for the fields of a content block, where the names are protocol
 * and the values are free text. With `skipBinary`, a string under `data` or
 * `blob` is left as it is. Past MAX_PAYLOAD_DEPTH the subtree is replaced
 * outright, so a deep structure can't carry a value past the walk.
 */
function scrubStrings(
	node: unknown,
	needles: Needles,
	skipBinary: boolean,
	depth = 0,
): unknown {
	if (typeof node === "string") {
		return scrubText(node, needles);
	}
	if (!Array.isArray(node) && !isRecord(node)) {
		return node;
	}
	if (depth >= MAX_PAYLOAD_DEPTH) {
		return REDACTED_VALUE;
	}
	if (Array.isArray(node)) {
		return node.map((item) =>
			scrubStrings(item, needles, skipBinary, depth + 1),
		);
	}
	const result: Record<string, unknown> = {};
	for (const name of Object.keys(node)) {
		const inner = (node as Record<string, unknown>)[name];
		setOwn(
			result,
			name,
			skipBinary && BINARY_FIELDS.has(name) && typeof inner === "string"
				? inner
				: scrubStrings(
						inner,
						needles,
						// A block's own `_meta` is free-form, so a `data` string in it is
						// text like any other.
						name === "_meta" ? false : skipBinary,
						depth + 1,
					),
		);
	}
	return result;
}

/**
 * Scrub the fields of one content block, `type` aside: the text of an embedded
 * resource, a resource link's uri and description, annotations, `_meta`, and
 * whatever else a block type carries. The base64 `data` and `blob` fields stay.
 */
function scrubBlockFields<T extends { type: string }>(
	block: T,
	needles: Needles,
): T {
	const { type, ...rest } = block;
	return { type, ...(scrubStrings(rest, needles, true) as object) } as T;
}

/**
 * Last line of defense for a per-caller Portkey key: remove it from anything a
 * tool is about to return. Takes a normalized result, whose single text block
 * is the JSON of structuredContent, and rebuilds that text from the scrubbed
 * envelope so the two always agree. Other content blocks are scrubbed as text.
 */
export function redactResultValues(
	result: CallToolResult,
	values: readonly string[],
): CallToolResult {
	if (values.length === 0) return result;

	const needles = prepareNeedles(values);
	const structured =
		result.structuredContent === undefined
			? undefined
			: scrubEnvelope(result.structuredContent, needles);
	const rebuildText = structured !== undefined && result.content.length === 1;
	const content = result.content.map((item) => {
		const scrubbed = scrubBlockFields(item, needles);
		return item.type === "text"
			? {
					...scrubbed,
					text: rebuildText
						? JSON.stringify(structured)
						: scrubText(item.text, needles),
				}
			: scrubbed;
	}) as CallToolResult["content"];

	return {
		...result,
		content,
		...(result._meta === undefined
			? {}
			: {
					_meta: scrubStrings(result._meta, needles, false) as NonNullable<
						CallToolResult["_meta"]
					>,
				}),
		...(structured === undefined
			? {}
			: { structuredContent: structured as Record<string, unknown> }),
	};
}
