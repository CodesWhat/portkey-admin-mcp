const REDACTED = "[REDACTED]";

const SENSITIVE_KEY =
	/(?:secret|password|passwd|passphrase|credential|privatekey|apikey|accesskey|authorization|bearer|cookie|serviceaccountjson|token)/;
// Keys that mention a credential word but hold a public identifier or locator.
const PUBLIC_KEY =
	/^(?:secretreferenceid|.*token(?:endpoint|url|uri|type|id))$/;

/**
 * True when a key names a credential. Case, underscores and hyphens are
 * ignored so snake, camel, kebab and upper-case spellings all match. Masking
 * is defense in depth, so an over-match on a credential-named key is fine.
 */
function isCredentialKey(key: string): boolean {
	const normalized = key.toLowerCase().replace(/[_\-\s.]/g, "");
	if (PUBLIC_KEY.test(normalized)) return false;
	return SENSITIVE_KEY.test(normalized);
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
				if (key.toLowerCase().replace(/[_\-\s]/g, "") === "customheaders") {
					return [key, inner == null ? inner : maskAllLeaves(inner)];
				}
				if (isCredentialKey(key)) return [key, REDACTED];
				return [key, redactCredentials(inner)];
			}),
		);
	}
	return value;
}
