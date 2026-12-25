import {
	isRedactedKey,
	maskSpans,
	REDACTED,
	type Span,
	urlCredentialSpans,
} from "./credential-redaction.js";

/**
 * Pattern-based scrubbing for free text an upstream chose, such as the message
 * of an error body. Exact-value scrubbing only knows the keys this process
 * holds. A provider that echoes its own credential back, as in
 * `Provider rejected api_key=...`, needs the name to give it away.
 *
 * Masked: the value after a credential-like name in `name=value`,
 * `name: value` and `"name":"value"` forms, `Bearer` values, the
 * `user:password@` part of a URL, and credential query parameters, also in a URL
 * nested percent-encoded one level deep.
 */

// A name, then `=` or `:`, then a quoted or bare value. The lookbehind keeps
// the scan to word starts, so one long run of name characters is tried once
// instead of from every position.
const NAME = String.raw`(?<![\w.-])(["']?)([A-Za-z][\w.-]{0,63})\1(\s*[:=]\s*)`;
const SCHEME = "(?:Bearer|Basic|Digest|Token|Negotiate)";
const DELIMITER = String.raw`\s,;&"'}\])`;
const VALUE = String.raw`"(?:[^"\\]|\\.)*"|'[^']*'|(?:${SCHEME}\s+)?[^${DELIMITER}]+`;
const NAME_VALUE = new RegExp(`${NAME}(${VALUE})`, "gi");
const NAME_ONLY = new RegExp(NAME, "g");
const VALUE_HERE = new RegExp(VALUE, "iy");
// The marker an earlier pass left, with nothing more to the value.
const MASKED_HERE = new RegExp(
	String.raw`(?:${SCHEME}\s+)?\[REDACTED\](?![^${DELIMITER}])`,
	"iy",
);
const MASKED_AND_PUNCTUATION = /^\[REDACTED\][)\]}.,:]*$/;
const SCHEME_ALONE = new RegExp(`^${SCHEME}$`, "i");
// The port of `//secrets.internal:8200` or `user@auth.internal:443`.
const PORT_HERE = /\d{1,5}(?![^\s/?#"'<>,;&)}\]])/y;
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

/** True when the name and separator found are a URL's host and its port. */
function isHostPort(text: string, found: RegExpExecArray): boolean {
	const [match, quote, , separator] = found;
	if (quote !== "" || separator !== ":") return false;
	const before = text.slice(Math.max(0, found.index - 2), found.index);
	if (before !== "//" && !before.endsWith("@")) return false;
	PORT_HERE.lastIndex = found.index + match.length;
	return PORT_HERE.test(text);
}

/**
 * The values after credential names. The name is matched apart from the value,
 * and only a credential's value is stepped over, so a name written inside a
 * harmless value is found too.
 */
function namedValueSpans(text: string): Span[] {
	const spans: Span[] = [];
	NAME_ONLY.lastIndex = 0;
	for (let found = NAME_ONLY.exec(text); found; found = NAME_ONLY.exec(text)) {
		if (!isCredentialName(found[2] ?? "") || isHostPort(text, found)) continue;
		const start = NAME_ONLY.lastIndex;
		VALUE_HERE.lastIndex = start;
		const value = VALUE_HERE.exec(text)?.[0];
		if (value === undefined) continue;
		NAME_ONLY.lastIndex = start + value.length;
		const quoted = value.startsWith('"') || value.startsWith("'");
		const from = quoted ? start + 1 : start;
		let to = start + value.length - (quoted ? 1 : 0);
		// A bare value stops at `]`, which can be the end of an earlier marker.
		if (value.endsWith("[REDACTED") && text.startsWith("]", to)) to += 1;
		MASKED_HERE.lastIndex = from;
		const masked =
			MASKED_HERE.test(text) && (!quoted || MASKED_HERE.lastIndex === to);
		if (from < to && !masked) spans.push([from, to]);
	}
	return spans;
}

/** `urlCredentialSpans`, without the values already masked. */
function unmaskedUrlSpans(text: string): Span[] {
	return urlCredentialSpans(text).filter(([start, end]) => {
		const secret = text.slice(start, end);
		if (MASKED_AND_PUNCTUATION.test(secret)) return false;
		MASKED_HERE.lastIndex = start;
		return !(SCHEME_ALONE.test(secret) && MASKED_HERE.test(text));
	});
}

/**
 * The first pass, on its own. It takes the whole value after a harmless name,
 * such as `https:` or `detail:`, and doesn't look inside it.
 */
export function redactNamedCredentials(text: string): string {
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

/**
 * Mask credential values in free text. Text with none comes back unchanged.
 *
 * `scrubExact` removes known secrets between the two passes. It has to see a
 * secret before the second pass can mask part of it, or the rest would no longer
 * match.
 */
export function redactErrorText(
	text: string,
	scrubExact: (text: string) => string = (same) => same,
): string {
	const named = scrubExact(redactNamedCredentials(text));
	if (!/[:=%]/.test(named)) return named;
	return maskSpans(named, [
		...namedValueSpans(named),
		...unmaskedUrlSpans(named),
	]);
}
