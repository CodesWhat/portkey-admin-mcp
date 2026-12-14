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
// and `X-Hub-Signature-256`, session ids such as `Mcp-Session-Id`, and the
// short forms `X-Auth`, `x-pwd`, `x-pass`, `x-csrf`, `x-xsrf`, `x-sas` and
// `DPoP`. These match as substrings of the joined name, so a few ordinary names
// (`x-bypass`) get masked too: over-masking a log header is cheaper than
// leaking a credential.
const HEADER_CREDENTIAL_PHRASES = [
	"virtualkey",
	"subscriptionkey",
	"signature",
	"session",
	"auth",
	"pwd",
	"pass",
	"csrf",
	"xsrf",
	"sas",
	"dpop",
];
// Trailing `key` names that are identifiers, not secrets: `Idempotency-Key`,
// `x-cache-key`, `x-partition-key`.
const NON_SECRET_KEY_SUFFIXES = [
	"idempotencykey",
	"cachekey",
	"partitionkey",
	"sortkey",
	"shardkey",
	"routingkey",
];

/**
 * True when a header name ends in `key` (`x-functions-key`, `x-auth-key`,
 * `x-ms-encryption-key`), unless it ends in a known identifier such as an
 * idempotency or cache key. Works on the lower-cased name with separators
 * removed: header names are case insensitive, so a capital letter inside a word
 * (`x-functions-kEy`) is not a word boundary.
 */
function endsInSecretKey(normalized: string): boolean {
	return (
		normalized.endsWith("key") &&
		!NON_SECRET_KEY_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
	);
}

/**
 * True when an HTTP header name carries a credential. Names are matched like
 * `isCredentialKey` (so Authorization, Proxy-Authorization, Cookie, Set-Cookie,
 * x-api-key, api-key, x-portkey-api-key and any name with secret, password or
 * token in it), plus Portkey's `x-portkey-virtual-key`, any name with
 * signature, session or subscription key in it, and any name that ends in
 * `key` (Ocp-Apim-Subscription-Key, x-auth-key, x-functions-key). Of the
 * trailing-key names, only well-known identifiers (Idempotency-Key, x-cache-key
 * and the like) stay readable. Any other unknown `*-key` header is masked:
 * over-masking a log header is cheaper than leaking a credential. Header names
 * are case insensitive, and so is this: the name is lower-cased first, so a
 * capital inside a word is never read as a word boundary.
 */
export function isCredentialHeaderName(name: string): boolean {
	const lowered = name.toLowerCase();
	if (isCredentialKey(lowered)) return true;
	const normalized = normalizeKey(lowered);
	return (
		HEADER_CREDENTIAL_PHRASES.some((phrase) => normalized.includes(phrase)) ||
		endsInSecretKey(normalized)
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
 * Masks credentials inside an inline `x-portkey-config` value. A JSON object or
 * array (as a string or already parsed) goes through `redactCredentials`. An
 * array of values, which is how a repeated header arrives, is masked element by
 * element. A config id, a string that isn't a JSON object or array, and an
 * inline config that holds nothing to mask come back exactly as they were.
 */
function redactPortkeyConfigValue(value: unknown): unknown {
	if (isPlainObject(value)) return redactCredentials(value);
	if (Array.isArray(value)) {
		const redacted = value.map(redactPortkeyConfigValue);
		return redacted.every((item, index) => item === value[index])
			? value
			: redacted;
	}
	if (typeof value !== "string") return value;
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return value;
	}
	if (!isPlainObject(parsed) && !Array.isArray(parsed)) return value;
	const redacted = JSON.stringify(redactCredentials(parsed));
	return redacted === JSON.stringify(parsed) ? value : redacted;
}

/** The value of one header, masked when its name says it is a credential. */
function redactHeaderValue(name: string, value: unknown): unknown {
	if (isCredentialHeaderName(name)) return REDACTED;
	if (isPortkeyConfigHeaderName(name)) return redactPortkeyConfigValue(value);
	return value;
}

/**
 * One entry of a header list: a `[name, value]` pair, or a `{ name, value }` or
 * `{ key, value }` object, with either key capitalised (`{ Name, Value }`).
 * Anything else comes back as it was.
 */
function redactHeaderListEntry(entry: unknown): unknown {
	if (Array.isArray(entry)) {
		const [name, ...values] = entry as unknown[];
		if (typeof name !== "string" || values.length === 0) return entry;
		if (isCredentialHeaderName(name)) {
			return [name, ...values.map(() => REDACTED)];
		}
		const redacted = values.map((value) => redactHeaderValue(name, value));
		return redacted.every((value, index) => value === values[index])
			? entry
			: [name, ...redacted];
	}
	if (!isPlainObject(entry)) return entry;
	const valueKey = ["value", "Value"].find((key) => Object.hasOwn(entry, key));
	if (valueKey === undefined) return entry;
	const name = ["name", "key", "Name", "Key"]
		.map((key) => entry[key])
		.find((candidate) => typeof candidate === "string");
	if (typeof name !== "string") return entry;
	const value = redactHeaderValue(name, entry[valueKey]);
	return value === entry[valueKey] ? entry : { ...entry, [valueKey]: value };
}

function redactHeaderStructure(headers: unknown): unknown {
	if (Array.isArray(headers)) {
		const redacted = headers.map(redactHeaderListEntry);
		return redacted.every((item, index) => item === headers[index])
			? headers
			: redacted;
	}
	if (!isPlainObject(headers)) return headers;
	return Object.fromEntries(
		Object.entries(headers).map(([name, value]) => [
			name,
			redactHeaderValue(name, value),
		]),
	);
}

/**
 * Masks the values of credential-named headers and leaves every other header,
 * and the original spelling of every name, as it was. An inline JSON
 * `x-portkey-config` is masked inside. Unlike `redactCredentials`, which masks
 * every value under a `headers` key, this is for logs, where Content-Type and
 * trace headers are worth reading.
 *
 * Handles a header map, an array of `[name, value]` pairs, an array of
 * `{ name, value }` or `{ key, value }` objects, and a JSON string of any of
 * those (a string comes back as the same string when there was nothing to
 * mask). Any other shape comes back unchanged.
 */
export function redactCredentialHeaders(headers: unknown): unknown {
	if (typeof headers !== "string") return redactHeaderStructure(headers);
	let parsed: unknown;
	try {
		parsed = JSON.parse(headers);
	} catch {
		return headers;
	}
	if (!Array.isArray(parsed) && !isPlainObject(parsed)) return headers;
	const redacted = JSON.stringify(redactHeaderStructure(parsed));
	return redacted === JSON.stringify(parsed) ? headers : redacted;
}

const LOG_HEADER_MAP_KEYS = new Set([
	"headers",
	"portkeyheaders",
	"requestheaders",
	"responseheaders",
]);

/** Keys that hold a header map in a gateway log. */
function isLogHeaderMapKey(key: string): boolean {
	return LOG_HEADER_MAP_KEYS.has(normalizeKey(key));
}

/**
 * Masks credential-named headers everywhere in a gateway log: `request`,
 * `response`, the debug snapshots, and any other `headers`, `portkeyHeaders`,
 * `request_headers` or `response_headers` value, whether it is a map, a JSON
 * string, or a list of pairs or name/value objects. Every `body` is left alone,
 * whatever it holds.
 */
export function redactLogHeaders(log: unknown): unknown {
	if (Array.isArray(log)) return log.map(redactLogHeaders);
	if (!isPlainObject(log)) return log;
	return Object.fromEntries(
		Object.entries(log).map(([key, value]) => {
			if (key === "body") return [key, value];
			if (
				isLogHeaderMapKey(key) &&
				(typeof value === "string" ||
					Array.isArray(value) ||
					isPlainObject(value))
			) {
				return [key, redactCredentialHeaders(value)];
			}
			return [key, redactLogHeaders(value)];
		}),
	);
}

/**
 * Masks credential-named headers in an audit record's `request_headers`, which
 * Portkey returns as a JSON string of a header map, or of a list of pairs or
 * name/value objects. A string that is valid JSON but holds nothing to mask
 * comes back exactly as it was. A non-empty string that isn't valid JSON, such
 * as a truncated header map, can't be searched for credentials, so it comes
 * back as `[REDACTED]` whole. An empty string and a header collection that
 * arrives already parsed are handled as is.
 */
export function redactAuditRequestHeaders(raw: unknown): unknown {
	if (typeof raw === "string" && raw !== "") {
		try {
			JSON.parse(raw);
		} catch {
			return REDACTED;
		}
	}
	return redactCredentialHeaders(raw);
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
