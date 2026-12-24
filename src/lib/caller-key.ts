import {
	MIN_CALLER_KEY_LENGTH,
	MISSING_API_KEY_PLACEHOLDER,
} from "../services/base.service.js";

/** Request header that carries a caller's own Portkey API key (HTTP only). */
export const CALLER_KEY_HEADER = "x-portkey-api-key";

const MAX_CALLER_KEY_LENGTH = 512;

// Printable ASCII with no whitespace: 0x21 (!) through 0x7e (~).
const CALLER_KEY_PATTERN = /^[\x21-\x7e]+$/;

export type CallerKeyResult =
	| { status: "absent" }
	| { status: "invalid" }
	| { status: "valid"; key: string };

/**
 * Validate the caller-key header value. An absent header is not an error; the
 * caller falls back to PORTKEY_API_KEY. The value is never included in a
 * result other than `valid`, so a rejection cannot echo it.
 */
export function parseCallerKeyHeader(
	value: string | string[] | undefined,
): CallerKeyResult {
	if (value === undefined) {
		return { status: "absent" };
	}
	if (
		typeof value !== "string" ||
		value.length < MIN_CALLER_KEY_LENGTH ||
		value.length > MAX_CALLER_KEY_LENGTH ||
		!CALLER_KEY_PATTERN.test(value) ||
		value === MISSING_API_KEY_PLACEHOLDER
	) {
		return { status: "invalid" };
	}
	return { status: "valid", key: value };
}
