/**
 * Client-side body omission for gateway log reads.
 *
 * Portkey's single-log endpoint has no field selection (only path_format,
 * created_at and type), so a log whose request or response body is huge can't
 * be trimmed upstream. These helpers trim after the fetch, before the tool
 * result size check.
 */

/** Stands in for a body that was left out of a log read. */
export interface OmittedBody {
	omitted: true;
	/** UTF-8 byte length of the JSON-serialised body that was left out. */
	bytes: number;
}

/**
 * Members of a `LogObject` that carry a `body` payload: `request` and
 * `response`, plus the debug snapshots (`RequestResponseObject`).
 */
const BODY_CARRIERS = [
	"request",
	"response",
	"finalUntransformedRequest",
	"originalResponse",
	"transformedRequest",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function omittedMarker(body: unknown): OmittedBody {
	return {
		omitted: true,
		bytes: Buffer.byteLength(JSON.stringify(body) ?? "null", "utf8"),
	};
}

/**
 * Replace the request and response bodies of a log, or of every log in an
 * array, with `{ omitted: true, bytes }`. Everything else (headers, metrics,
 * unknown fields) passes through, and the input is never mutated.
 */
export function omitLogBodies(log: unknown): unknown {
	if (Array.isArray(log)) return log.map(omitLogBodies);
	if (!isRecord(log)) return log;

	const trimmed: Record<string, unknown> = { ...log };
	for (const field of BODY_CARRIERS) {
		const carrier = trimmed[field];
		if (isRecord(carrier) && carrier.body !== undefined) {
			trimmed[field] = { ...carrier, body: omittedMarker(carrier.body) };
		}
	}
	return trimmed;
}
