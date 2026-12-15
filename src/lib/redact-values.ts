/**
 * Exact-value scrubbing for tool results. A per-caller Portkey key is the only
 * caller today: it must not appear anywhere a tool hands back, whatever field
 * or error text it landed in.
 *
 * Only the payload is scrubbed. The MCP envelope (content[].type, isError,
 * _meta, and the `ok`, `data` and `error` fields of the standard envelope)
 * keeps its shape, so a value that happens to equal "text" can't break it.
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
			return [scrubbed, scrubPayload(inner, values)];
		}),
	);
}

/** Scrub every string in a payload, property names included, at any depth. */
export function scrubPayload(
	node: unknown,
	values: readonly string[],
): unknown {
	if (typeof node === "string") {
		return redactStringValues(node, values);
	}
	if (Array.isArray(node)) {
		return node.map((item) => scrubPayload(item, values));
	}
	if (isRecord(node)) {
		return scrubRecord(node, values);
	}
	return node;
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
	const content = result.content.map((item) =>
		item.type === "text"
			? {
					...item,
					text: rebuildText
						? JSON.stringify(structured)
						: redactStringValues(item.text, values),
				}
			: item,
	);

	return {
		...result,
		content,
		...(structured === undefined
			? {}
			: { structuredContent: structured as Record<string, unknown> }),
	};
}
