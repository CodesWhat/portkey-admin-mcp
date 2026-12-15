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
import type { CallToolResult } from "@modelcontextprotocol/server";
import { isRecord } from "./type-guards.js";

export const REDACTED_VALUE = "[REDACTED]";

export function redactStringValues(
	text: string,
	values: readonly string[],
): string {
	let redacted = text;
	for (const value of values) {
		// The JSON-escaped spelling first: the envelope text is JSON inside a
		// string, so a value holding a quote or backslash appears escaped there.
		const escaped = JSON.stringify(value).slice(1, -1);
		if (escaped !== value) {
			redacted = redacted.split(escaped).join(REDACTED_VALUE);
		}
		// The percent-encoded spelling, as an upstream echoes it back in a URL or
		// a query string.
		const encoded = encodeURIComponent(value);
		if (encoded !== value) {
			redacted = redacted.split(encoded).join(REDACTED_VALUE);
		}
		redacted = redacted.split(value).join(REDACTED_VALUE);
	}
	return redacted;
}

/**
 * Scrub an object's property names and values. Two names that scrub to the
 * same text must not merge, or one value would vanish: a name that scrubbing
 * left alone keeps it, and each scrubbed name that would collide gets `#2`,
 * `#3` and so on, in the order the properties appear.
 */
function scrubRecord(
	record: Record<string, unknown>,
	values: readonly string[],
	depth: number,
): Record<string, unknown> {
	const entries = Object.entries(record);
	const scrubbedNames = entries.map(([name]) =>
		redactStringValues(name, values),
	);
	const taken = new Set<string>();
	entries.forEach(([name], index) => {
		if (scrubbedNames[index] === name) {
			taken.add(name);
		}
	});
	return Object.fromEntries(
		entries.map(([name, inner], index) => {
			let scrubbed = scrubbedNames[index] as string;
			if (scrubbed !== name) {
				const base = scrubbed;
				for (let suffix = 2; taken.has(scrubbed); suffix += 1) {
					scrubbed = `${base}#${suffix}`;
				}
				taken.add(scrubbed);
			}
			return [scrubbed, scrubPayload(inner, values, depth + 1)];
		}),
	);
}

/**
 * How deep a payload is walked before a subtree is replaced outright. It
 * matches the 64 levels credential redaction allows, which is well past any
 * real tool result and far short of the stack.
 */
const MAX_PAYLOAD_DEPTH = 64;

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
	if (typeof node === "string") {
		return redactStringValues(node, values);
	}
	if (!Array.isArray(node) && !isRecord(node)) {
		return node;
	}
	if (depth >= MAX_PAYLOAD_DEPTH) {
		return REDACTED_VALUE;
	}
	if (Array.isArray(node)) {
		return node.map((item) => scrubPayload(item, values, depth + 1));
	}
	return scrubRecord(node as Record<string, unknown>, values, depth);
}

/**
 * Scrub the standard envelope's contents and leave its own field names alone:
 * `ok`, `data` and `error` stay where they are, as do the fields of `error`.
 */
function scrubEnvelope(envelope: unknown, values: readonly string[]): unknown {
	if (!isRecord(envelope) || Array.isArray(envelope)) {
		return scrubPayload(envelope, values);
	}
	return Object.fromEntries(
		Object.entries(envelope).map(([key, inner]) => [
			key,
			key === "error" && isRecord(inner) && !Array.isArray(inner)
				? Object.fromEntries(
						Object.entries(inner).map(([field, detail]) => [
							field,
							scrubPayload(detail, values),
						]),
					)
				: scrubPayload(inner, values),
		]),
	);
}

/** How deep `_meta` and a content block are walked before a subtree is dropped. */
const MAX_SCRUB_DEPTH = 16;

/** Fields that hold base64 or raw bytes: image and audio `data`, resource `blob`. */
const BINARY_FIELDS: ReadonlySet<string> = new Set(["data", "blob"]);

/**
 * Scrub every string value under a node, leaving property names alone. Used for
 * `_meta` and for the fields of a content block, where the names are protocol
 * and the values are free text. With `skipBinary`, a string under `data` or
 * `blob` is left as it is. Past MAX_SCRUB_DEPTH the subtree is replaced
 * outright, so a deep structure can't carry a value past the walk.
 */
function scrubStrings(
	node: unknown,
	values: readonly string[],
	skipBinary: boolean,
	depth = 0,
): unknown {
	if (typeof node === "string") {
		return redactStringValues(node, values);
	}
	if (!Array.isArray(node) && !isRecord(node)) {
		return node;
	}
	if (depth >= MAX_SCRUB_DEPTH) {
		return REDACTED_VALUE;
	}
	if (Array.isArray(node)) {
		return node.map((item) =>
			scrubStrings(item, values, skipBinary, depth + 1),
		);
	}
	return Object.fromEntries(
		Object.entries(node).map(([name, inner]) => [
			name,
			skipBinary && BINARY_FIELDS.has(name) && typeof inner === "string"
				? inner
				: scrubStrings(
						inner,
						values,
						// A block's own `_meta` is free-form, so a `data` string in it is
						// text like any other.
						name === "_meta" ? false : skipBinary,
						depth + 1,
					),
		]),
	);
}

/**
 * Scrub the fields of one content block, `type` aside: the text of an embedded
 * resource, a resource link's uri and description, annotations, `_meta`, and
 * whatever else a block type carries. The base64 `data` and `blob` fields stay.
 */
function scrubBlockFields<T extends { type: string }>(
	block: T,
	values: readonly string[],
): T {
	const { type, ...rest } = block;
	return { type, ...(scrubStrings(rest, values, true) as object) } as T;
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

	const structured =
		result.structuredContent === undefined
			? undefined
			: scrubEnvelope(result.structuredContent, values);
	const rebuildText = structured !== undefined && result.content.length === 1;
	const content = result.content.map((item) => {
		const scrubbed = scrubBlockFields(item, values);
		return item.type === "text"
			? {
					...scrubbed,
					text: rebuildText
						? JSON.stringify(structured)
						: redactStringValues(item.text, values),
				}
			: scrubbed;
	}) as CallToolResult["content"];

	return {
		...result,
		content,
		...(result._meta === undefined
			? {}
			: {
					_meta: scrubStrings(result._meta, values, false) as NonNullable<
						CallToolResult["_meta"]
					>,
				}),
		...(structured === undefined
			? {}
			: { structuredContent: structured as Record<string, unknown> }),
	};
}
