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
// An earlier marker as the first pass reads it, without its `]`.
const CUT_MARKER = new RegExp(String.raw`^(?:${SCHEME}\s+)?\[REDACTED$`, "i");
const MASKED_AND_PUNCTUATION = /^\[REDACTED\][)\]}.,:]*$/;
const SCHEME_ALONE = new RegExp(`^${SCHEME}$`, "i");
// The port of `//secrets.internal:8200` or `user@auth.internal:443`.
const PORT_HERE = /\d{1,5}(?![^\s/?#"'<>,;&)}\]])/y;
const BEARER_VALUE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
// The scheme is read back from its `://`. Scanning forward for one takes time
// quadratic in the length of a run such as `a.a.a.`.
const URL_USERINFO = /(?<=\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi;
// The userinfo after any `://`, whatever comes before it, up to the last `@` of
// the authority. Only for the second pass: see `userinfoSpans`. A quote or angle
// bracket ends it, so an address later in quoted text isn't taken for its host.
// An authority ends at `/`, so no two matches scan the same characters.
const ANY_USERINFO = /:\/\/([^\s/?#"'<>]+)@/g;
// Userinfo already masked, then a real host and a separator. In
// `https://u:p@a.example,ops@b.com` the last `@` belongs to an address.
const MASKED_THEN_HOST =
	/^\[REDACTED\]@(?:(?:[a-z\d-]+\.)+[a-z]{2,24}|localhost|(?:\d{1,3}\.){3}\d{1,3})(?::\d{1,5})?[,;)\]]/i;
// The rest of a bare value after a marker's `]`.
const BARE_HERE = new RegExp(`[^${DELIMITER}]+`, "y");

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
		if (value.endsWith("[REDACTED") && text.startsWith("]", to)) {
			to += 1;
			// In `detail: password://a@b` the first pass read the name as a URL
			// scheme and masked only the userinfo. The rest is the value too. After
			// `api_key=https://u:p@h`, what follows the `@` is a real host.
			const asScheme = found[3] === ":" && value.startsWith("//");
			while (asScheme && text.startsWith("@", to)) {
				BARE_HERE.lastIndex = to;
				to += BARE_HERE.exec(text)?.[0].length ?? 0;
				NAME_ONLY.lastIndex = to;
				if (!text.endsWith("[REDACTED", to) || !text.startsWith("]", to)) break;
				to += 1;
			}
		}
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
 * Userinfo the first pass leaves after a scheme that isn't standard, such as
 * `my_db://`. It runs after `scrubExact`, which has to see a secret that holds
 * `://` or `@` whole.
 */
function userinfoSpans(text: string): Span[] {
	const spans: Span[] = [];
	for (const match of text.matchAll(ANY_USERINFO)) {
		const userinfo = match[1] ?? "";
		const start = match.index + "://".length;
		if (userinfo === REDACTED || MASKED_THEN_HOST.test(userinfo)) continue;
		spans.push([start, start + userinfo.length]);
	}
	return spans;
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
				offset: number,
				source: string,
			) => {
				if (!isCredentialName(name)) {
					return match;
				}
				// An earlier pass's marker. A bare value stops at its `]`, so
				// masking it again would add another.
				if (
					CUT_MARKER.test(value) &&
					source.startsWith("]", offset + match.length)
				) {
					return `${quote}${name}${quote}${separator}${REDACTED.slice(0, -1)}`;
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
		result = result.replace(URL_USERINFO, `${REDACTED}@`);
	}
	return result;
}

// Where the first pass can cut a sent secret, and how much of its end to look
// for: `scrubExact` already knows a rest of 8 characters or more.
const CUT_POINT = /[^A-Za-z0-9._~+/=-]/g;
const LONGEST_LEFTOVER = 64;
// A secret up to its last `://`, when only userinfo can follow. The first pass
// cuts such a secret there.
const URL_HEAD = /^.*:\/\/(?=[^\s/?#]*$)/s;

/** The runs of `text` that `scrubbed` has the marker in place of. */
function removedRuns(text: string, scrubbed: string): Set<string> {
	const [head = "", ...kept] = scrubbed.split(REDACTED);
	const runs = new Set<string>();
	if (!text.startsWith(head)) return runs;
	let from = head.length;
	for (const [index, part] of kept.entries()) {
		const last = index === kept.length - 1;
		if (part === "" && !last) continue;
		const to = last ? text.length - part.length : text.indexOf(part, from + 1);
		if (to <= from || !text.startsWith(part, to)) break;
		const run = text.slice(from, to);
		// A marker the text came with stands on both sides. It isn't a secret.
		if (run !== REDACTED) runs.add(run);
		from = to + part.length;
	}
	return runs;
}

/**
 * The first pass masks `client_secret=ab&cd` up to the `&`, and `scrubExact`
 * then no longer knows the `&cd` left over. This removes such a rest of each
 * secret where it follows a marker. It has to run last: it only takes text away,
 * but a name taken away before a pass would leave that name's value showing.
 * Running `scrubExact` first instead isn't safe either: a sent value can be a
 * credential's name, or the start of a longer key.
 *
 * With a secret such as `ab://cd` the first pass masks from the `://` on, so the
 * `ab://` left in front of the marker goes too. See `URL_HEAD`.
 */
function removeLeftovers(masked: string, secrets: Set<string>): string {
	const leftovers = new Set<string>();
	const heads = new Set<string>();
	for (const secret of secrets) {
		const head = URL_HEAD.exec(secret)?.[0];
		if (head && head.length <= LONGEST_LEFTOVER) heads.add(head);
		const end = secret.slice(-LONGEST_LEFTOVER);
		for (const { index } of end.matchAll(CUT_POINT)) {
			const rest = end.slice(index);
			leftovers.add(rest).add(redactNamedCredentials(rest));
		}
	}
	if (leftovers.size === 0 && heads.size === 0) return masked;
	const longestFirst = (texts: Set<string>) =>
		[...new Set([...texts].map((text) => text.length))].sort((a, b) => b - a);
	const lengths = longestFirst(leftovers);
	const headLengths = longestFirst(heads);
	let out = "";
	let copied = 0;
	let at = masked.indexOf(REDACTED);
	while (at !== -1) {
		const after = at + REDACTED.length;
		// Userinfo was masked, so an `@` follows its marker.
		const head = headLengths.find(
			(length) =>
				masked.startsWith("@", after) &&
				at - length >= copied &&
				heads.has(masked.slice(at - length, at)),
		);
		if (head !== undefined) {
			out += masked.slice(copied, at - head);
			copied = at;
		}
		const found = lengths.find((length) =>
			leftovers.has(masked.slice(after, after + length)),
		);
		if (found !== undefined) {
			out += masked.slice(copied, after);
			copied = after + found;
		}
		at = masked.indexOf(REDACTED, Math.max(after, copied));
	}
	return out + masked.slice(copied);
}

/** Removes known secrets from a text. See `scrubSentCredentials`. */
export type ScrubExact = (text: string, piecesOnly?: boolean) => string;

/**
 * Mask credential values in free text. Text with none comes back unchanged.
 *
 * `scrubExact` removes known secrets between the two passes. It has to see a
 * secret before the second pass can mask part of it, or the rest would no longer
 * match. When the first pass changed the text, `scrubExact` also reads it as it
 * came, to find what that pass cut. See `removeLeftovers`. It asks for the
 * pieces only there: a value removed whole would join two runs into one, and the
 * rest of the shorter one would no longer be known.
 */
export function redactErrorText(
	text: string,
	scrubExact: ScrubExact = (same) => same,
): string {
	const first = redactNamedCredentials(text);
	const named = scrubExact(first);
	const masked = /[:=%]/.test(named)
		? maskSpans(named, [
				...namedValueSpans(named),
				...unmaskedUrlSpans(named),
				...userinfoSpans(named),
			])
		: named;
	return first === text
		? masked
		: removeLeftovers(masked, removedRuns(text, scrubExact(text, true)));
}
