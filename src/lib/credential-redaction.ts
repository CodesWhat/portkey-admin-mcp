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

const PLAIN_PATH_KEY = /^[A-Za-z_$][\w$-]*$/;

function collectRedactedMarkers(
	value: unknown,
	path: string,
	found: string[],
): void {
	if (value === REDACTED) {
		found.push(path);
		return;
	}
	if (Array.isArray(value)) {
		value.forEach((item, index) => {
			collectRedactedMarkers(item, `${path}[${index}]`, found);
		});
		return;
	}
	if (value && typeof value === "object") {
		for (const [key, inner] of Object.entries(value)) {
			const next = PLAIN_PATH_KEY.test(key)
				? path === ""
					? key
					: `${path}.${key}`
				: `${path}[${JSON.stringify(key)}]`;
			collectRedactedMarkers(inner, next, found);
		}
	}
}

/**
 * Paths of every value that is exactly the redaction marker, in the same
 * `a.b[0]` form the dry_run diff uses. Read tools show the marker in place of
 * a stored credential, so a write that carries it back would overwrite the
 * real value. Only whole-string matches count; a key named like the marker or
 * text that merely contains it does not.
 */
export function findRedactedMarkers(value: unknown): string[] {
	const found: string[] = [];
	collectRedactedMarkers(value, "", found);
	return found;
}

/**
 * Throws, naming every path, when a write payload carries the redaction
 * marker. Call it before any network request, dry runs included.
 */
export function assertNoRedactedMarkers(value: unknown): void {
	const paths = findRedactedMarkers(value);
	if (paths.length === 0) return;
	throw new Error(
		`Refusing to send ${REDACTED} at ${paths.join(", ")}. ${REDACTED} is the mask read tools show in place of a stored credential, so writing it back would overwrite the real value. Send the real value, or omit the field to keep the stored one.`,
	);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Joined phrases that name a credential inside a header name, whatever the
// separators around them: Portkey's `x-portkey-virtual-key`, Azure's
// `Ocp-Apim-Subscription-Key`, signed-request headers such as `X-Amz-Signature`
// and `X-Hub-Signature-256`, and session ids such as `Mcp-Session-Id`.
const HEADER_CREDENTIAL_PHRASES = [
	"virtualkey",
	"subscriptionkey",
	"signature",
	"session",
];
// A word before a trailing `key` that makes it an identifier, not a secret:
// `Idempotency-Key`, `x-cache-key`, `x-partition-key`.
const NON_SECRET_KEY_QUALIFIERS = new Set([
	"idempotency",
	"cache",
	"partition",
	"sort",
	"shard",
	"routing",
]);

/**
 * True when a header name ends in the word `key` (`x-functions-key`,
 * `x-auth-key`, `x-ms-encryption-key`), unless the word before it marks an
 * identifier such as an idempotency or cache key.
 */
function endsInSecretKeyWord(name: string): boolean {
	const words = keyWords(name);
	if (words.at(-1) !== "key") return false;
	const qualifier = words.at(-2);
	return qualifier === undefined || !NON_SECRET_KEY_QUALIFIERS.has(qualifier);
}

/**
 * True when an HTTP header name carries a credential. Names are matched like
 * `isCredentialKey` (so Authorization, Proxy-Authorization, Cookie, Set-Cookie,
 * x-api-key, api-key, x-portkey-api-key and any name with secret, password or
 * token in it), plus Portkey's `x-portkey-virtual-key`, any name with
 * signature, session or subscription key in it, and any name whose last word
 * is `key` (Ocp-Apim-Subscription-Key, x-auth-key, x-functions-key). Of the
 * trailing-key names, only well-known identifiers (Idempotency-Key, x-cache-key
 * and the like) stay readable. Any other unknown `*-key` header is masked:
 * over-masking a log header is cheaper than leaking a credential. Header names
 * are case insensitive, and so is this.
 */
export function isCredentialHeaderName(name: string): boolean {
	if (isCredentialKey(name)) return true;
	const normalized = normalizeKey(name);
	return (
		HEADER_CREDENTIAL_PHRASES.some((phrase) => normalized.includes(phrase)) ||
		endsInSecretKeyWord(name)
	);
}

/**
 * True for Portkey's config header, which holds either a config id such as
 * `pc-abc123` or an inline JSON config that can carry `api_key` values.
 */
function isPortkeyConfigHeaderName(name: string): boolean {
	return normalizeKey(name) === "xportkeyconfig";
}

/**
 * Masks credentials inside an inline `x-portkey-config` value. A JSON object
 * (as a string or already parsed) goes through `redactCredentials`. A config id,
 * a string that isn't a JSON object, and an inline config that holds nothing to
 * mask come back exactly as they were.
 */
function redactPortkeyConfigValue(value: unknown): unknown {
	if (isPlainObject(value)) return redactCredentials(value);
	if (typeof value !== "string") return value;
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return value;
	}
	if (!isPlainObject(parsed)) return value;
	const redacted = JSON.stringify(redactCredentials(parsed));
	return redacted === JSON.stringify(parsed) ? value : redacted;
}

/**
 * Masks the values of credential-named headers in a header map and leaves every
 * other header, and the original spelling of every name, as it was. An inline
 * JSON `x-portkey-config` is masked inside. Unlike `redactCredentials`, which
 * masks every value under a `headers` key, this is for logs, where
 * Content-Type and trace headers are worth reading. A value that isn't a plain
 * object comes back unchanged.
 */
export function redactCredentialHeaders(headers: unknown): unknown {
	if (!isPlainObject(headers)) return headers;
	return Object.fromEntries(
		Object.entries(headers).map(([name, value]) => {
			if (isCredentialHeaderName(name)) return [name, REDACTED];
			if (isPortkeyConfigHeaderName(name)) {
				return [name, redactPortkeyConfigValue(value)];
			}
			return [name, value];
		}),
	);
}

/** Keys that hold a header map in a gateway log. */
function isLogHeaderMapKey(key: string): boolean {
	const normalized = normalizeKey(key);
	return normalized === "headers" || normalized === "portkeyheaders";
}

/**
 * Masks credential-named headers everywhere in a gateway log: `request`,
 * `response`, the debug snapshots, and any other `headers` or `portkeyHeaders`
 * map. Every `body` is left alone, whatever it holds.
 */
export function redactLogHeaders(log: unknown): unknown {
	if (Array.isArray(log)) return log.map(redactLogHeaders);
	if (!isPlainObject(log)) return log;
	return Object.fromEntries(
		Object.entries(log).map(([key, value]) => {
			if (key === "body") return [key, value];
			if (isLogHeaderMapKey(key) && isPlainObject(value)) {
				return [key, redactCredentialHeaders(value)];
			}
			return [key, redactLogHeaders(value)];
		}),
	);
}

/**
 * Masks credential-named headers in an audit record's `request_headers`, which
 * Portkey returns as a JSON string. A string that doesn't parse to an object,
 * or that holds no credential header, comes back exactly as it was. A header
 * map that arrives already parsed is masked as is.
 */
export function redactAuditRequestHeaders(raw: unknown): unknown {
	if (typeof raw !== "string") return redactCredentialHeaders(raw);
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return raw;
	}
	if (!isPlainObject(parsed)) return raw;
	const redacted = JSON.stringify(redactCredentialHeaders(parsed));
	return redacted === JSON.stringify(parsed) ? raw : redacted;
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
