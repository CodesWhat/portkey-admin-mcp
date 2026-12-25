import { isRedactedKey, REDACTED } from "./credential-redaction.js";

/**
 * Pattern-based scrubbing for free text an upstream chose, such as the message
 * of an error body. Exact-value scrubbing only knows the keys this process
 * holds. A provider that echoes its own credential back, as in
 * `Provider rejected api_key=...`, needs the name to give it away.
 *
 * Masked: the value after a credential-like name in `name=value`,
 * `name: value` and `"name":"value"` forms, `Bearer` values, and the
 * `user:password@` part of a URL.
 */

// A name, then `=` or `:`, then a quoted or bare value. The lookbehind keeps
// the scan to word starts, so one long run of name characters is tried once
// instead of from every position.
const NAME_VALUE =
	/(?<![\w.-])(["']?)([A-Za-z][\w.-]{0,63})\1(\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'[^']*'|(?:(?:Bearer|Basic|Digest|Token|Negotiate)\s+)?[^\s,;&"'}\])]+)/gi;
const BEARER_VALUE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const URL_USERINFO = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi;

function normalizeName(name: string): string {
	return name.toLowerCase().replace(/[_\-.\s]/g, "");
}

function isCredentialName(name: string): boolean {
	const normalized = normalizeName(name);
	if (["headers", "customheaders", "extraheaders"].includes(normalized)) {
		return false;
	}
	return isRedactedKey(name) || normalized.endsWith("key");
}

/** Mask credential values in free text. Text with none comes back unchanged. */
export function redactErrorText(text: string): string {
	let result = text;
	if (/[:=]/.test(result)) {
		result = result.replace(
			NAME_VALUE,
			(
				match,
				quote: string,
				name: string,
				separator: string,
				value: string,
			) => {
				if (!isCredentialName(name)) {
					return match;
				}
				const masked =
					value.startsWith('"') || value.startsWith("'")
						? `${value[0]}${REDACTED}${value[0]}`
						: REDACTED;
				return `${quote}${name}${quote}${separator}${masked}`;
			},
		);
	}
	if (/bearer/i.test(result)) {
		result = result.replace(BEARER_VALUE, `$1 ${REDACTED}`);
	}
	if (result.includes("@")) {
		result = result.replace(URL_USERINFO, `$1${REDACTED}@`);
	}
	return result;
}
