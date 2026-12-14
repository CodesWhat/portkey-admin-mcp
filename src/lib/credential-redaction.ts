const REDACTED = "[REDACTED]";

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
 * Recursively masks credential-named values in objects and arrays. Values under
 * `custom_headers` are always masked, whatever their shape, since they commonly
 * carry auth headers.
 */
export function redactCredentials(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(redactCredentials);
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([key, inner]) => {
				if (normalizeKey(key) === "customheaders") {
					return [key, inner == null ? inner : maskAllLeaves(inner)];
				}
				if (isCredentialKey(key)) return [key, REDACTED];
				return [key, redactCredentials(inner)];
			}),
		);
	}
	return value;
}
