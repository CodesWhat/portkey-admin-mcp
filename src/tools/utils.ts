import type { CallToolResult } from "@modelcontextprotocol/server";
import { FetchError } from "../lib/fetch.js";
import { scrubSentCredentials } from "../lib/sent-credentials.js";
import { isRecord } from "../lib/type-guards.js";

export function formatFullName(firstName?: string, lastName?: string): string {
	return [firstName, lastName].filter(Boolean).join(" ").trim();
}

/**
 * Runs a write and removes the credentials in `body`, the request as sent, from
 * the text of any error. A merged body holds stored values the caller never
 * saw, so an upstream error that repeats one would show it.
 */
export async function scrubWriteErrors<T>(
	body: unknown,
	write: () => Promise<T>,
): Promise<T> {
	try {
		return await write();
	} catch (error) {
		const raw = error instanceof Error ? error.message : String(error);
		const status = (error as { status?: number } | undefined)?.status;
		const scrubbed = scrubSentCredentials(raw, body, status);
		if (scrubbed === raw) throw error;
		// A new error, since the old one's stack, response and cause hold the text.
		if (error instanceof FetchError) {
			throw new FetchError(scrubbed, error.status);
		}
		throw new Error(scrubbed);
	}
}

/** The marker refusal's advice on a create, where nothing is stored to keep. */
export const CREATE_MARKER_HINT =
	"Send the real value, or leave the field out.";

/**
 * The stored defaults a write sends back, without the ones stored as null. A
 * null default is unset, and Portkey could reject it sent back.
 */
export function withoutNullValues(
	stored: object | null | undefined,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(stored ?? {}).filter(([, value]) => value !== null),
	);
}

/**
 * Build a standard single-text-block CallToolResult from arbitrary JSON-serializable
 * data. Replaces the hand-rolled `{ content: [{ type: "text", text: JSON.stringify(x) }] }`
 * envelope that was previously duplicated across every tool handler.
 *
 * When data is a plain object, it is also attached as structuredContent so
 * wrapToolCallback's normalizeToolResult (src/tools/index.ts) can build the
 * final ok/data envelope directly from it instead of re-parsing the
 * JSON-stringified text back out. This is purely an internal signal consumed
 * before the result crosses the wire: normalizeToolResult always replaces
 * structuredContent with the final envelope before returning, so nothing
 * observable changes when data isn't a plain object (arrays, strings, etc.
 * fall back to the previous parse-from-text behavior).
 */
export function jsonResult(data: unknown): CallToolResult {
	// JSON.stringify returns undefined for a top-level undefined, function, or
	// symbol. Fall back to "null" so text is always a string, matching the null
	// that normalizeToolResult already substitutes for a missing payload.
	const serialized = JSON.stringify(data) ?? "null";

	return {
		content: [{ type: "text", text: serialized }],
		...(isRecord(data) && !Array.isArray(data)
			? { structuredContent: data as Record<string, unknown> }
			: {}),
	};
}
