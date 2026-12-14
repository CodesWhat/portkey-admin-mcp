import { diffJson, type JsonChange } from "./json-diff.js";

export const REDACTED = "[REDACTED]";

const SENSITIVE_KEY =
	/(?:secret|password|passwd|passphrase|credential|privatekey|apikey|accesskey|authorization|bearer|cookie|serviceaccountjson)/;
// Words after `token` that make it a setting or locator, not a credential.
const TOKEN_NON_SECRET_NEXT = new Set([
	"limit",
	"count",
	"budget",
	"endpoint",
	"url",
	"uri",
	"type",
	"id",
]);

function keyWords(key: string): string[] {
	return key
		.replace(/([a-z\d])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
		.split(/[_\-.\s]+/)
		.filter(Boolean)
		.map((word) => word.toLowerCase());
}

/**
 * True when a key names a token credential. The singular word `token` counts,
 * as does a joined spelling such as `accesstoken`. Plural `tokens`, a
 * `max`/`min` word before it, or a following limit, count, budget, endpoint,
 * url, uri, type or id word marks a numeric setting or locator instead.
 */
function isTokenCredential(words: readonly string[]): boolean {
	return words.some((word, index) => {
		if (word !== "token" && !(word.length > 5 && word.endsWith("token"))) {
			return false;
		}
		if (words.slice(0, index).some((w) => w === "max" || w === "min")) {
			return false;
		}
		const next = words[index + 1];
		return next === undefined || !TOKEN_NON_SECRET_NEXT.has(next);
	});
}

function normalizeKey(key: string): string {
	return key.toLowerCase().replace(/[_\-\s.]/g, "");
}

/**
 * True when a key names a credential. Case, underscores and hyphens are
 * ignored so snake, camel, kebab and upper-case spellings all match. Masking
 * is defense in depth, so an over-match on a credential-named key is fine.
 */
function isCredentialKey(key: string): boolean {
	const normalized = normalizeKey(key);
	if (normalized === "secretreferenceid") return false;
	return SENSITIVE_KEY.test(normalized) || isTokenCredential(keyWords(key));
}

/**
 * Header maps (`custom_headers`, and `headers` such as a webhook check's
 * parameters) commonly carry auth under arbitrary header names, so every value
 * under them is masked.
 */
function isHeaderMapKey(key: string): boolean {
	const normalized = normalizeKey(key);
	return normalized === "customheaders" || normalized === "headers";
}

/**
 * True when every value under this key is masked by `redactCredentials`:
 * credential-named keys and header maps.
 */
export function isRedactedKey(key: string): boolean {
	return isHeaderMapKey(key) || isCredentialKey(key);
}

/** Replaces every leaf of a value with the redaction marker, keeping shape. */
function maskAllLeaves(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(maskAllLeaves);
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([key, inner]) => [key, maskAllLeaves(inner)]),
		);
	}
	return REDACTED;
}

/**
 * Structural diff of two raw values with credentials masked in the output.
 * The diff runs on the unredacted values, so a change to a credential is still
 * reported, but any change at or under a credential-named key (or
 * `custom_headers`) carries the redaction marker instead of its values, and
 * every other before/after value goes through `redactCredentials`.
 */
export function diffRedacted(before: unknown, after: unknown): JsonChange[] {
	return diffJson(before, after, {
		isSensitiveKey: isRedactedKey,
		mask: () => REDACTED,
		redact: redactCredentials,
	});
}

/**
 * Recursively masks credential-named values in objects and arrays. Values under
 * a header map (`custom_headers` or `headers`) are always masked, whatever
 * their shape, since they commonly carry auth headers.
 */
export function redactCredentials(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(redactCredentials);
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([key, inner]) => {
				if (isHeaderMapKey(key)) {
					return [key, inner == null ? inner : maskAllLeaves(inner)];
				}
				if (isCredentialKey(key)) return [key, REDACTED];
				return [key, redactCredentials(inner)];
			}),
		);
	}
	return value;
}
