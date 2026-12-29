import {
	DIFF_MAX_BYTES,
	DIFF_MAX_CHANGES,
	type DiffJsonOptions,
	diffJson,
	diffJsonBounded,
	type JsonChange,
} from "./json-diff.js";

export const REDACTED = "[REDACTED]";

/**
 * How deep the redaction walks go. An object or array this far down is
 * replaced by the marker whole rather than walked, so a hostile or runaway log
 * can't overflow the stack, and nothing past the cap comes back unscrubbed.
 * Real logs and configs nest a few levels.
 */
export const MAX_REDACTION_DEPTH = 64;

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

// The acronym split uses a lookahead, not `([A-Z]+)([A-Z][a-z])`: that one
// rescans the whole upper-case run from every position, which is quadratic in
// a long name.
function keyWords(key: string): string[] {
	return key
		.replace(/([a-z\d])([A-Z])/g, "$1 $2")
		.replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ")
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
	// One pass: `afterLimitWord` records whether a max or min word came before
	// the current one, so a long key isn't rescanned from the start per word.
	let afterLimitWord = false;
	for (let index = 0; index < words.length; index += 1) {
		const word = words[index] as string;
		if (word === "max" || word === "min") {
			afterLimitWord = true;
		} else if (
			!afterLimitWord &&
			(word === "token" || (word.length > 5 && word.endsWith("token")))
		) {
			const next = words[index + 1];
			if (next === undefined || !TOKEN_NON_SECRET_NEXT.has(next)) {
				return true;
			}
		}
	}
	return false;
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
	return isCredentialNormalized(key, normalizeKey(key));
}

/** `isCredentialKey` for a caller that already holds `normalizeKey(key)`. */
function isCredentialNormalized(key: string, normalized: string): boolean {
	if (normalized === "secretreferenceid") return false;
	// isTokenCredential needs a word ending in "token", and every word's
	// lower-case spelling sits inside the normalized key, so a key without it
	// can't match and isn't split into words.
	return (
		SENSITIVE_KEY.test(normalized) ||
		(normalized.includes("token") && isTokenCredential(keyWords(key)))
	);
}

/**
 * Header maps (`custom_headers`, `extra_headers`, and `headers` such as a
 * webhook check's parameters) commonly carry auth under arbitrary header names,
 * so every value under them is masked.
 */
function isHeaderMapNormalized(normalized: string): boolean {
	return (
		normalized === "customheaders" ||
		normalized === "extraheaders" ||
		normalized === "headers"
	);
}

/** `isHeaderMapNormalized` for a key as written. */
export function isHeaderMapKey(key: string): boolean {
	return isHeaderMapNormalized(normalizeKey(key));
}

/**
 * True when every value under this key is masked by `redactCredentials`:
 * credential-named keys and header maps.
 */
export function isRedactedKey(key: string): boolean {
	const normalized = normalizeKey(key);
	return (
		isHeaderMapNormalized(normalized) || isCredentialNormalized(key, normalized)
	);
}

/** Replaces every leaf of a value with the redaction marker, keeping shape. */
function maskAllLeaves(value: unknown, depth = 0): unknown {
	if (Array.isArray(value)) {
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		return value.map((item) => maskAllLeaves(item, depth + 1));
	}
	if (value && typeof value === "object") {
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		return Object.fromEntries(
			Object.entries(value).map(([key, inner]) => [
				key,
				maskAllLeaves(inner, depth + 1),
			]),
		);
	}
	return REDACTED;
}

/** Null, and an empty string, hold no secret and stay as they are. */
function isUnset(value: unknown): boolean {
	return value === null || value === undefined || value === "";
}

/**
 * Structural diff of two raw values with credentials masked in the output.
 * The diff runs on the unredacted values, so a change to a credential is still
 * reported, but any change at or under a credential-named key (or
 * `custom_headers`) carries the redaction marker instead of its values, and
 * every other before/after value goes through `redactCredentials` under the
 * key it sits at, so a changed `url` or `custom_host` string loses its
 * `user:pass@` the same way it does in the object the diff was built from.
 */
export function diffRedacted(before: unknown, after: unknown): JsonChange[] {
	return diffJson(before, after, redactedDiffOptions());
}

function redactedDiffOptions(): DiffJsonOptions {
	return {
		isSensitiveKey: isRedactedKey,
		// Show at a key what `redactCredentials` shows there: an unset value as
		// itself, except an empty string in place of a header map.
		mask: (value, key) =>
			key !== undefined &&
			isUnset(value) &&
			(value !== "" || !isHeaderMapNormalized(normalizeKey(key)))
				? value
				: REDACTED,
		redact: (value, key) =>
			key === undefined
				? redactCredentials(value)
				: (redactCredentials({ [key]: value }) as Record<string, unknown>)[key],
	};
}

/**
 * `diffRedacted` for a tool result: stops at DIFF_MAX_CHANGES changes or
 * DIFF_MAX_BYTES of estimated size, so a long key path repeated across many
 * changes can't grow the result without bound. Returns the `changes` that fit
 * and, only when the walk stopped early, a `changes_truncated` note. A tool
 * whose reads mask by more than key names passes those reads as `shown`.
 */
export function diffRedactedForResult(
	before: unknown,
	after: unknown,
	shown?: DiffJsonOptions["shown"],
): { changes: JsonChange[]; changes_truncated?: string } {
	const { changes, truncated } = diffJsonBounded(before, after, {
		...redactedDiffOptions(),
		shown,
		maxChanges: DIFF_MAX_CHANGES,
		maxBytes: DIFF_MAX_BYTES,
	});
	if (!truncated) return { changes };
	return {
		changes,
		changes_truncated: `diff too large: ${changes.length}+ changes, showing the first ${changes.length}`,
	};
}

const PLAIN_PATH_KEY = /^[A-Za-z_$][\w$-]*$/;

// The marker as written, or as a URL parser writes it in userinfo. Fixed-length
// alternatives and one plain run, so none of these can backtrack.
const MARKER_IN_TEXT = /\[REDACTED\]|%5[Bb]REDACTED%5[Dd]/;
const MARKER_BEFORE_AT = /(?:\[REDACTED\]|%5[Bb]REDACTED%5[Dd])@/;
const WHITESPACE_FREE_RUN = /\S+/g;
// A masked query value, which a URL with no scheme can carry too.
const MARKER_AS_QUERY_VALUE =
	/[?&#;][^?&#;=\s]*=(?:\[REDACTED\]|%5[Bb]REDACTED%5[Dd])/;
// A URL field is one URL from end to end, so a name in it can hold a space.
const MARKER_AS_URL_FIELD_VALUE =
	/[?&#;][^?&#;=]*=(?:\[REDACTED\]|%5[Bb]REDACTED%5[Dd])/;
// The mask inside a percent-encoded nested URL: a query value or its userinfo.
const MARKER_IN_ENCODED_URL =
	/(?:%3D|%3A%2F%2F)(?:\[REDACTED\]|%5BREDACTED%5D)/i;

/**
 * True when a string carries the mask a read put there: the whole value is the
 * marker, the marker sits before an `@` (masked URL userinfo), it is the value
 * of a query parameter, it sits in a percent-encoded URL, or it sits in the same
 * whitespace-free run as `://` (a URL whose path held a key). All but the first
 * also match the percent-encoded marker. `key` is the member the string sits
 * under.
 */
function carriesRedactionMarker(value: string, key: string): boolean {
	// Every spelling of the marker holds this word, so other strings cost one scan.
	if (!value.includes("REDACTED")) return false;
	if (value === REDACTED || MARKER_BEFORE_AT.test(value)) return true;
	if (MARKER_AS_QUERY_VALUE.test(value)) return true;
	if (MARKER_IN_ENCODED_URL.test(value)) return true;
	if (
		holdsWholeUrl(normalizeKey(key)) &&
		MARKER_AS_URL_FIELD_VALUE.test(value)
	) {
		return true;
	}
	if (!value.includes("://")) return false;
	for (const [run] of value.matchAll(WHITESPACE_FREE_RUN)) {
		if (run.includes("://") && MARKER_IN_TEXT.test(run)) return true;
	}
	return false;
}

/**
 * Walks a write payload for the marker. Unlike the log walkers, it can't swap
 * a too-deep subtree for the marker and carry on: a marker hidden down there
 * would pass unseen and overwrite a stored credential. It throws a clear error
 * at MAX_REDACTION_DEPTH instead, so a payload nested thousands deep is
 * refused rather than overflowing the stack.
 */
function collectRedactedMarkers(
	value: unknown,
	path: string,
	found: (path: string) => void,
	depth = 0,
	key = "",
): void {
	if (typeof value === "string" && carriesRedactionMarker(value, key)) {
		found(path);
		return;
	}
	if (value && typeof value === "object") {
		if (depth >= MAX_REDACTION_DEPTH) {
			throw new Error(
				`Refusing a payload nested more than ${MAX_REDACTION_DEPTH} levels deep: it can't be checked for ${REDACTED} markers. Send a flatter value.`,
			);
		}
		if (Array.isArray(value)) {
			for (let index = 0; index < value.length; index += 1) {
				collectRedactedMarkers(
					value[index],
					`${path}[${index}]`,
					found,
					depth + 1,
					// A list's items keep its name, as the reads mask them.
					key,
				);
			}
			return;
		}
		for (const [key, inner] of Object.entries(value)) {
			const next = PLAIN_PATH_KEY.test(key)
				? path === ""
					? key
					: `${path}.${key}`
				: `${path}[${JSON.stringify(key)}]`;
			collectRedactedMarkers(inner, next, found, depth + 1, key);
		}
	}
}

/**
 * Paths of every string that carries the redaction marker, in the same
 * `a.b[0]` form the dry_run diff uses. Read tools show the marker in place of
 * a stored credential, on its own or inside a URL, so a write that carries it
 * back would overwrite the real value. See `carriesRedactionMarker` for what
 * counts; a key named like the marker or prose that merely mentions it does
 * not.
 */
export function findRedactedMarkers(value: unknown): string[] {
	const found: string[] = [];
	collectRedactedMarkers(value, "", (path) => {
		found.push(path);
	});
	return found;
}

/** Paths `assertNoRedactedMarkers` names, and the characters it keeps of each. */
const MAX_REPORTED_MARKER_PATHS = 20;
const MAX_REPORTED_PATH_LENGTH = 200;

/**
 * Throws, naming the first paths, when a write payload carries the redaction
 * marker. Call it before any network request, dry runs included. Every path
 * repeats its parent keys, so a payload with many markers under one long name
 * would otherwise build a message far larger than the payload: the message
 * names at most 20 paths of at most 200 characters, then counts the rest.
 * `hint` ends the message, for a tool where leaving a field out doesn't keep it.
 */
export function assertNoRedactedMarkers(
	value: unknown,
	hint = "Send the real value, or omit the field to keep the stored one.",
): void {
	const shown: string[] = [];
	let total = 0;
	collectRedactedMarkers(value, "", (path) => {
		total += 1;
		if (shown.length < MAX_REPORTED_MARKER_PATHS) {
			shown.push(
				path.length > MAX_REPORTED_PATH_LENGTH
					? `${path.slice(0, MAX_REPORTED_PATH_LENGTH)}...`
					: path,
			);
		}
	});
	if (total === 0) return;
	const more = total > shown.length ? `, +${total - shown.length} more` : "";
	throw new Error(
		`Refusing to send ${REDACTED} at ${shown.join(", ")}${more}. ${REDACTED} is the mask read tools show in place of a stored credential, on its own or inside a URL, so writing it back would overwrite the real value. ${hint}`,
	);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSON text of a value, or undefined when it nests too deep to serialise. */
function safeStringify(value: unknown): string | undefined {
	try {
		return JSON.stringify(value);
	} catch (error) {
		if (error instanceof RangeError) return undefined;
		throw error;
	}
}

// `scheme://user:pass@host` anywhere in a string: the userinfo is everything
// between the `//` and the last `@` before the first `/`, `?`, `#`, whitespace,
// double quote or angle bracket. An `@` in a path or query, and a bare `user@host`
// with no scheme, don't match.
//
// The WHATWG URL parser skips any run of `/` and `\` after the colon of a
// special scheme, so `https:///u:p@h`, `https:////u:p@h`, `http:\\u:p@h` and
// even `http:u:p@h` all carry userinfo. For those schemes the authority starts
// after that whole run. Any other scheme needs its `//`, with nothing skipped:
// `file:///home/a@b` is a path, not userinfo.
//
// The parser also strips ASCII tab, LF and CR from anywhere in its input, so
// `https:/\t/u:p@h`, `ht\ttps:u:p@h` and `https://u:p\t@h` read as plain URLs.
// Those three never end an authority, sit inside a scheme, and join the slash
// run.
//
// An apostrophe doesn't end it: the WHATWG parser accepts `'` in userinfo, so
// `https://u:pa'ss@h` carries the whole password.
const URL_AUTHORITY_END = /[^\S\t\n\r]|[/?#<>"]/;
const URL_STRIPPED_CHAR = /[\t\n\r]/;
const URL_STRIPPED_CHARS = /[\t\n\r]/g;
const SLASH_RUN_CHAR = /[/\\\t\n\r]/;
const SPECIAL_SCHEMES: ReadonlySet<string> = new Set([
	"http",
	"https",
	"ws",
	"wss",
	"ftp",
]);
const SCHEME_CHAR = /[a-z\d+.-]/i;
const SCHEME_START = /[a-z]/i;
// The longest scheme the walk back from `://` will look at.
const MAX_SCHEME_LENGTH = 32;
// A custom_host is a URL by contract, so a missing scheme (`user:pass@host`) or
// a bare `//` still counts.
const CUSTOM_HOST_USERINFO = /^((?:[a-z][a-z\d+.-]*:)?\/\/)?([^/?#\s]*)@/i;

// Text before an `@` that only looks like userinfo and holds no secret. A name
// with no colon can be an access credential, so only these exact shapes pass.
const MAX_PLAIN_ADDRESS_LENGTH = 256;
// `https://a.com,ops@a.com`: a host, a comma, then a letters-only mail name.
const LISTED_ADDRESS =
	/^((?:[a-z\d-]{1,63}\.){1,8}[a-z]{2,24}),[a-z]+(?:[._+-][a-z]+)*$/i;
// `[https://a.com](mailto:ops@a.com)`, or a link run into a mailto link.
const MARKDOWN_MAILTO =
	/^(?:[a-z\d-]{1,63}\.){1,8}[a-z]{2,24}(?:\)\[[\w.-]{0,64})?\]\(mailto:[\w.+-]{1,64}$/i;

/** True when the host after an `@` is the domain listed before it, or kin. */
function belongsTo(listed: string, host: string): boolean {
	if (host.length > MAX_PLAIN_ADDRESS_LENGTH) return false;
	const before = listed.toLowerCase();
	const domain = host.toLowerCase();
	return (
		before === domain ||
		before.endsWith(`.${domain}`) ||
		domain.endsWith(`.${before}`)
	);
}

/** `host` is what follows the `@`, up to the end of the authority. */
function holdsNoSecret(
	scheme: string,
	userinfo: string,
	host: string,
): boolean {
	// The fixed user of an SSH clone URL.
	if (userinfo === "git" && scheme.toLowerCase() === "ssh") return true;
	if (userinfo.length > MAX_PLAIN_ADDRESS_LENGTH) return false;
	if (MARKDOWN_MAILTO.test(userinfo)) return true;
	// The address has to belong to the host before the comma.
	const listed = LISTED_ADDRESS.exec(userinfo)?.[1];
	return listed !== undefined && belongsTo(listed, host);
}

/**
 * Masks the `user:pass@` part of every URL in a string as `[REDACTED]@`, wherever
 * the URL sits. Text without a URL, or a URL without userinfo, comes back as it
 * was, and so does userinfo `holdsNoSecret` accepts.
 */
function maskUrlUserinfo(
	value: string,
	onUserinfo?: (userinfo: string) => void,
): string {
	let out = "";
	let copied = 0;
	let from = 0;
	// The text from some earlier authority start up to here holds no `@`, so a
	// later colon whose authority starts inside it has nothing to find. Without
	// this, `http:http:http:...` would rescan the whole tail at every colon.
	let noAtThrough = -1;
	for (;;) {
		const colon = value.indexOf(":", from);
		if (colon === -1) break;
		from = colon + 1;
		// Walk back over at most MAX_SCHEME_LENGTH scheme characters to the
		// earliest letter, which starts the longest valid scheme. A digit glued
		// in front of it (`2https://`) is not part of the scheme. The walk is
		// bounded, so the whole scan stays linear.
		// A tab, LF or CR the URL parser would strip is walked over without
		// counting toward the limit (`ht\ttps` reads as `https`). The walk still
		// stops at the first character that is neither, so the walks of two
		// colons never overlap.
		let start = colon;
		let letters = 0;
		while (start > copied) {
			const ch = value.charAt(start - 1);
			if (!URL_STRIPPED_CHAR.test(ch)) {
				if (letters >= MAX_SCHEME_LENGTH || !SCHEME_CHAR.test(ch)) break;
				letters++;
			}
			start--;
		}
		while (start < colon && !SCHEME_START.test(value.charAt(start))) start++;
		if (start === colon) continue;
		let authority = from;
		const scheme = value.slice(start, colon).replace(URL_STRIPPED_CHARS, "");
		if (SPECIAL_SCHEMES.has(scheme.toLowerCase())) {
			while (
				authority < value.length &&
				SLASH_RUN_CHAR.test(value.charAt(authority))
			) {
				authority++;
			}
		} else if (value.startsWith("//", from)) {
			authority = from + 2;
		} else {
			continue;
		}
		if (authority <= noAtThrough) continue;
		let end = authority;
		while (end < value.length && !URL_AUTHORITY_END.test(value.charAt(end))) {
			end++;
		}
		const at = value.slice(authority, end).lastIndexOf("@");
		if (at === -1) {
			noAtThrough = end;
			continue;
		}
		const userinfo = value.slice(authority, authority + at);
		if (holdsNoSecret(scheme, userinfo, value.slice(authority + at + 1, end))) {
			continue;
		}
		onUserinfo?.(userinfo);
		out += `${value.slice(copied, authority)}${REDACTED}@`;
		copied = authority + at + 1;
		// Resume right after the masked `@`, not at `end`: a `,` or `;` doesn't end
		// the authority, so a second URL can start inside this run
		// (`http://a:b@c,http://d:e@f`). Colons before `copied` sit in the masked
		// userinfo, so the scan moves on and no character is scanned twice.
		from = copied;
	}
	return copied === 0 ? value : out + value.slice(copied);
}

// `name=value` after `?`, `&`, `#` or `;`. A value runs to the next `&` or `#`,
// and stops at a `;` only when `name=` follows, so a `;` inside a secret leaves
// no tail showing. That name holds no white space, in a URL field too. Each look
// ahead ends at the next delimiter, so the scan is linear. In free text a space
// or quote also ends the URL; a URL field is one URL from end to end.
//
// The name and the value are matched apart. The scan steps over the value of a
// credential and goes on inside any other, where an unencoded URL nested there
// starts a query of its own with `?`.
interface QueryPatterns {
	readonly name: RegExp;
	readonly value: RegExp;
}
//
// A URL nested percent-encoded in another is read one level deep, with `%3D` for
// its `=`. Its values end at `%26` or `%23` too.
interface UrlPatterns extends QueryPatterns {
	readonly encoded: QueryPatterns;
}
const EMBEDDED_QUERY_PARAM: UrlPatterns = {
	name: /[?&#;]([^?&#;=\s"'<>]*)=/g,
	value: /[^&#;\s"'<>]*(?:;(?![^?&#;=\s"'<>]+=)[^&#;\s"'<>]*)*/y,
	encoded: {
		name: /(?:[?&#;]|%(?:3F|26|23|3B))((?:(?!%(?:3F|26|23|3B|3D))[^?&#;=\s"'<>])*)%3D/gi,
		value: /(?:(?!%(?:26|23))[^&#;\s"'<>]|;(?![^?&#;=\s"'<>]+=))*/y,
	},
};
const URL_FIELD_QUERY_PARAM: UrlPatterns = {
	name: /[?&#;]([^?&#;=]*)=/g,
	value: /[^&#;]*(?:;(?![^?&#;=\s]+=)[^&#;]*)*/y,
	encoded: {
		name: /(?:[?&#;]|%(?:3F|26|23|3B))((?:(?!%(?:3F|26|23|3B|3D))[^?&#;=])*)%3D/gi,
		value: /(?:(?!%(?:26|23))[^&#;]|;(?![^?&#;=\s]+=))*/y,
	},
};
// A sent URL field is split at any `;name=`, white space in the name or not, as
// 0.17.2 split it: an upstream that parses it there echoes one piece. Reads
// don't, or the end of a secret would show. `wholeUrlSecrets` adds what they
// mask.
const SENT_FIELD_QUERY_PARAM: UrlPatterns = {
	name: URL_FIELD_QUERY_PARAM.name,
	value: /[^&#;]*(?:;(?![^?&#;=]+=)[^&#;]*)*/y,
	encoded: {
		name: URL_FIELD_QUERY_PARAM.encoded.name,
		value: /(?:(?!%(?:26|23))[^&#;]|;(?![^?&#;=]+=))*/y,
	},
};
// The userinfo of a percent-encoded nested URL. An encoder that writes `://`
// this way writes `=` as `%3D`, so a written `=` isn't part of it.
const ENCODED_USERINFO =
	/(?<=%3A%2F%2F)(?:(?!%(?:2F|3F|23|40))[^/?#&=@\s"'<>])+(?=%40|@)/gi;
// Percent-encoding leaves `%20` inside what `ENCODED_USERINFO` matches, so
// `https://a.com or email ops@a.com` looks like userinfo. Ending the match at
// `%20` would show a password that holds a space, so only this shape passes: a
// domain, plain words, then a letters-only mail name. No colon, so no password.
const LINK_THEN_ADDRESS =
	/^((?:[a-z\d-]{1,63}\.){1,8}[a-z]{2,24})(?:[ ,]{1,3}[a-z]{1,24}){0,8}[ ,]{1,3}[a-z]+(?:[._+-][a-z]+)*$/i;
// The host after an encoded userinfo, when something ends it there.
const ENCODED_HOST_HERE =
	/[a-z\d.-]{0,257}(?=$|[/?#&\s"'<>]|%(?:0A|0D|20|23|26|2C|2F|3F))/iy;
// A string that holds a URL, written out or percent-encoded.
const URL_MENTION = /:\/\/|%3A%2F%2F/i;

/** Percent-decoded text, or the text as it was when it isn't valid encoding. */
export function decodePercent(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

/**
 * True when a URL query parameter carries a credential: a name `isRedactedKey`
 * accepts, `sig`, `code`, a signature, or a name that ends in `key`.
 */
function isCredentialQueryName(name: string): boolean {
	const decoded = decodePercent(name);
	const normalized = normalizeKey(decoded);
	return (
		normalized === "sig" ||
		normalized === "code" ||
		normalized.endsWith("signature") ||
		endsInSecretKey(normalized) ||
		isRedactedKey(decoded)
	);
}

/** The scheme that ends at `end`, in a URL nested percent-encoded. */
function encodedScheme(value: string, end: number): string {
	let start = end;
	while (
		start > 0 &&
		end - start < MAX_SCHEME_LENGTH &&
		SCHEME_CHAR.test(value.charAt(start - 1))
	) {
		start--;
	}
	// An escape before the scheme, such as `%3D`, leaves its hex digits in the run.
	if (value.charAt(start - 1) === "%") start += 2;
	return value.slice(start, end);
}

/** `holdsNoSecret` for userinfo found by `ENCODED_USERINFO` at `index`. */
function encodedHoldsNoSecret(
	value: string,
	index: number,
	written: string,
): boolean {
	// Each character takes at most three to write.
	if (written.length > 3 * MAX_PLAIN_ADDRESS_LENGTH) return false;
	const userinfo = decodePercent(written);
	if (userinfo.length > MAX_PLAIN_ADDRESS_LENGTH) return false;
	const scheme = encodedScheme(value, index - "%3A%2F%2F".length);
	const at = index + written.length;
	ENCODED_HOST_HERE.lastIndex = at + (value.startsWith("@", at) ? 1 : 3);
	const host = ENCODED_HOST_HERE.exec(value)?.[0] ?? "";
	if (holdsNoSecret(scheme, userinfo, host)) return true;
	const linked = LINK_THEN_ADDRESS.exec(userinfo)?.[1];
	return linked !== undefined && belongsTo(linked, host);
}

/** The userinfo of each percent-encoded nested URL that can hold a secret. */
function encodedUserinfo(
	value: string,
): Array<[start: number, userinfo: string]> {
	const found: Array<[number, string]> = [];
	for (const match of value.matchAll(ENCODED_USERINFO)) {
		if (!encodedHoldsNoSecret(value, match.index, match[0])) {
			found.push([match.index, match[0]]);
		}
	}
	return found;
}

/** Where each credential query value starts, and the value as written. */
function credentialQueryValues(
	value: string,
	{ name, value: rest }: QueryPatterns,
	isSecretName = isCredentialQueryName,
): Array<[start: number, secret: string]> {
	const found: Array<[number, string]> = [];
	name.lastIndex = 0;
	for (let match = name.exec(value); match; match = name.exec(value)) {
		if (!isSecretName(match[1] ?? "")) continue;
		const start = name.lastIndex;
		rest.lastIndex = start;
		const secret = rest.exec(value)?.[0] ?? "";
		if (secret === "") continue;
		found.push([start, secret]);
		name.lastIndex = start + secret.length;
	}
	return found;
}

export type Span = [start: number, end: number];

/** `value` with each span replaced by the marker. Spans that overlap get one. */
export function maskSpans(value: string, spans: Span[]): string {
	if (spans.length === 0) return value;
	spans.sort((a, b) => a[0] - b[0]);
	let out = "";
	let copied = 0;
	for (const [start, end] of spans) {
		if (start >= copied) out += `${value.slice(copied, start)}${REDACTED}`;
		copied = Math.max(copied, end);
	}
	return out + value.slice(copied);
}

/**
 * Where the credentials of a URL's query sit, and those of a percent-encoded
 * URL nested in it, userinfo included. Spans can overlap. Without `param` the
 * string is read as free text.
 */
export function urlCredentialSpans(
	value: string,
	param: UrlPatterns = EMBEDDED_QUERY_PARAM,
	isSecretName = isCredentialQueryName,
): Span[] {
	return [
		...credentialQueryValues(value, param, isSecretName),
		...credentialQueryValues(value, param.encoded, isSecretName),
		...encodedUserinfo(value),
	].map(([start, secret]): Span => [start, start + secret.length]);
}

/** Masks each credential `urlCredentialSpans` finds and nothing else. */
function maskQueryCredentials(
	value: string,
	param: UrlPatterns,
	isSecretName = isCredentialQueryName,
): string {
	return maskSpans(value, urlCredentialSpans(value, param, isSecretName));
}

// `//user:password@host` as a query value, with no scheme. The userinfo runs to
// the last `@` before the authority ends. A `&` ends it only when `name=`
// follows. No run crosses a `/`, so none reaches the next `=//`, and the scan
// is linear.
const QUERY_VALUE_USERINFO =
	/(?<==\/\/)[^\s/?#"'<>&]*(?:&(?![^&=\s/?#"'<>]+=)[^\s/?#"'<>&]*)*(?=@)/g;
// The same, percent-encoded. It ends at an encoded `/`, `?`, `#` or `&` too.
const ENCODED_QUERY_VALUE_USERINFO =
	/(?<=(?:=|%3D)%2F%2F)(?:(?!%(?:2F|3F|23|26))(?:[^\s/?#"'<>&]|&(?![^&=\s/?#"'<>]+=)))*(?=@|%40)/gi;

/**
 * Where the userinfo of a `//` URL written as a query value sits, for log and
 * audit reads.
 */
function queryValueUserinfoSpans(value: string): Span[] {
	const spans: Span[] = [];
	for (const pattern of [QUERY_VALUE_USERINFO, ENCODED_QUERY_VALUE_USERINFO]) {
		for (const { 0: userinfo, index } of value.matchAll(pattern)) {
			const end = index + userinfo.length;
			// A list of addresses, `a.com,ops@a.com`, holds no secret.
			ENCODED_HOST_HERE.lastIndex = end + (value.startsWith("@", end) ? 1 : 3);
			const host = ENCODED_HOST_HERE.exec(value)?.[0] ?? "";
			if (userinfo !== "" && !holdsNoSecret("", userinfo, host)) {
				spans.push([index, end]);
			}
		}
	}
	return spans;
}

/**
 * Masks query credentials, when `param` says how to read them, and query value
 * userinfo, for log and audit reads. They are found together: in
 * `//user:pw;code=x@h` each one alone hides the other's end.
 */
function maskReadSpans(value: string, param: UrlPatterns | undefined): string {
	return maskSpans(value, [
		...(param ? urlCredentialSpans(value, param, isAuditQueryName) : []),
		...queryValueUserinfoSpans(value),
	]);
}

/**
 * The userinfo and query credentials of any URL in a string that isn't a URL
 * field, such as a header value.
 */
function maskEmbeddedUrls(
	value: string,
	isSecretName = isCredentialQueryName,
): string {
	const masked = maskUrlUserinfo(value);
	return URL_MENTION.test(value)
		? maskQueryCredentials(masked, EMBEDDED_QUERY_PARAM, isSecretName)
		: masked;
}

// What starts a query or fragment, written out or percent-encoded.
const QUERY_OR_FRAGMENT = /[?#]|%3F|%23/i;

/**
 * `maskEmbeddedUrls` for a log's header value, which can also hold a URL with no
 * scheme (`/v1?api_key=k`, `a.com/x?sig=s`). A `;` alone doesn't start a query:
 * Accept and Content-Type are full of them. An ID in a query stays readable, as
 * in the rest of the log.
 */
function maskHeaderString(value: string): string {
	const hasQuery = URL_MENTION.test(value) || QUERY_OR_FRAGMENT.test(value);
	return maskReadSpans(
		maskUrlUserinfo(value),
		hasQuery ? EMBEDDED_QUERY_PARAM : undefined,
	);
}

/**
 * The usernames, passwords and credential query values written in a string,
 * as written. `key` is the member the string sits under.
 */
export function urlSecrets(value: string, key: string): string[] {
	const found: string[] = [];
	const addUserinfo = (userinfo: string) => {
		const colon = userinfo.indexOf(":");
		if (colon === -1) found.push(userinfo);
		else found.push(userinfo.slice(0, colon), userinfo.slice(colon + 1));
	};
	const masked = maskUrlUserinfo(value, addUserinfo);
	const normalized = normalizeKey(key);
	if (isCustomHostNormalized(normalized)) {
		const userinfo = CUSTOM_HOST_USERINFO.exec(masked)?.[2];
		if (userinfo !== undefined && userinfo !== REDACTED) addUserinfo(userinfo);
	}
	const isUrlField = holdsWholeUrl(normalized);
	if (isUrlField || value.includes("://")) {
		const param = isUrlField ? SENT_FIELD_QUERY_PARAM : EMBEDDED_QUERY_PARAM;
		for (const [, secret] of credentialQueryValues(value, param)) {
			found.push(secret);
		}
	}
	return found;
}

/**
 * `urlSecrets` for a percent-encoded URL nested in a string: its usernames,
 * passwords and credential query values, as written.
 */
export function encodedUrlSecrets(value: string, key: string): string[] {
	const isUrlField = holdsWholeUrl(normalizeKey(key));
	if (!isUrlField && !URL_MENTION.test(value)) return [];
	const param = isUrlField ? SENT_FIELD_QUERY_PARAM : EMBEDDED_QUERY_PARAM;
	const found = credentialQueryValues(value, param.encoded).map(
		([, secret]) => secret,
	);
	for (const [, userinfo] of encodedUserinfo(value)) {
		found.push(...userinfo.split(/%3A|:/i));
	}
	return found;
}

/**
 * The query values of a sent URL field as a read masks them, plain and encoded,
 * where that is more than `urlSecrets` and `encodedUrlSecrets` split off.
 */
export function wholeUrlSecrets(value: string, key: string): string[] {
	if (!value.includes(";") || !holdsWholeUrl(normalizeKey(key))) return [];
	const read = ({ encoded, ...plain }: UrlPatterns) =>
		[
			...credentialQueryValues(value, plain),
			...credentialQueryValues(value, encoded),
		].map(([, secret]) => secret);
	const split = new Set(read(SENT_FIELD_QUERY_PARAM));
	return read(URL_FIELD_QUERY_PARAM).filter((secret) => !split.has(secret));
}

/**
 * A URL field of a record the server hands back (an integration's `url`, say),
 * with the `user:pass@` of any URL in it and the value of each credential query
 * parameter masked. Anything that isn't a string comes back as it was.
 */
export function redactUrlUserinfo<T>(value: T): T {
	if (typeof value !== "string") return value;
	const masked = maskUrlUserinfo(value);
	return maskQueryCredentials(masked, URL_FIELD_QUERY_PARAM) as T;
}

function maskCustomHostUserinfo(value: string): string {
	// The URL scan first: it reads the empty authority run (`https:///u:p@h`)
	// that the scheme-less rule below can't. That rule then covers a host with
	// no scheme (`user:pass@host`) or a bare `//`, and leaves a masked value as is.
	return maskUrlUserinfo(value).replace(
		CUSTOM_HOST_USERINFO,
		(_match, prefix: string | undefined) => `${prefix ?? ""}${REDACTED}@`,
	);
}

/** A custom host with its userinfo and credential query values masked. */
function redactCustomHost(value: string): string {
	const masked = maskCustomHostUserinfo(value);
	return maskQueryCredentials(masked, URL_FIELD_QUERY_PARAM);
}

/** Masks userinfo after each comma too, where hosts are joined in one string. */
function maskJoinedUserinfo(value: string): string {
	return value
		.split(/(,\s+)/)
		.map(maskCustomHostUserinfo)
		.join("");
}

// A list under a host name can hold property names, as `dependentRequired` does,
// and one such as JSON-LD's `@type` has nothing before its `@` to hide.
const BARE_AT_NAME = /^@[\w-]*$/;

/**
 * A host string in a log or audit read: every joined host loses its userinfo,
 * and an ID in a query stays readable. A bare `@type` has no userinfo to lose.
 */
function redactReadHost(value: string): string {
	if (BARE_AT_NAME.test(value)) return value;
	const masked = maskCustomHostUserinfo(value);
	return maskJoinedUserinfo(maskReadSpans(masked, URL_FIELD_QUERY_PARAM));
}

/**
 * `custom_host` and `customHost`, the Portkey config field for a provider URL,
 * and a plain `host`. Both get the scheme-less userinfo rule, which leaves a
 * host with no `@` as it was.
 */
function isCustomHostNormalized(normalized: string): boolean {
	return normalized === "customhost" || normalized === "host";
}

/**
 * `isCustomHostNormalized` for the log and audit reads, which also take a list
 * of hosts under a plural name. Config reads and the write guard don't.
 */
function isReadHostKey(normalized: string): boolean {
	return (
		isCustomHostNormalized(normalized) ||
		normalized === "hosts" ||
		normalized === "customhosts"
	);
}

/**
 * A key whose string is read as one URL from end to end: a custom host, or any
 * key ending in `url`, `uri` or `endpoint` (`server_url`, `callbackUrl`,
 * `redirect_uri`, `upstream_endpoint`), whatever the case or separators.
 */
function holdsWholeUrl(normalized: string): boolean {
	return isCustomHostNormalized(normalized) || isUrlFieldNormalized(normalized);
}

function isUrlFieldNormalized(normalized: string): boolean {
	return (
		normalized.endsWith("url") ||
		normalized.endsWith("uri") ||
		normalized.endsWith("endpoint")
	);
}

/**
 * Masks userinfo in every string under a header value that is an object,
 * walking to `MAX_REDACTION_DEPTH` and replacing anything deeper by the marker.
 */
function maskHeaderObject(value: unknown, depth = 0): unknown {
	if (typeof value === "string") return maskHeaderString(value);
	if (Array.isArray(value)) {
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		return value.map((item) => maskHeaderObject(item, depth + 1));
	}
	if (value && typeof value === "object") {
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		return Object.fromEntries(
			Object.entries(value).map(([key, inner]) => [
				key,
				maskHeaderObject(inner, depth + 1),
			]),
		);
	}
	return value;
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

/** True when nothing in a header's name says it can carry a credential. */
export function isPlainHeaderName(name: string): boolean {
	return !isCredentialHeaderName(name) && !isPortkeyConfigHeaderName(name);
}

// A value that opens like a JSON object or array, after any leading whitespace
// or zero-width characters (zero-width space, non-joiner, joiner, word joiner
// and the BOM). Other prefixes, such as `x{`, don't make an inline config.
const INLINE_CONFIG_START = /^[\s\u200B-\u200D\u2060\uFEFF]*[{[]/;

/**
 * True when a repeated or comma-joined header holds an inline config after a
 * comma (`pc-demo, {"api_key":"..."}`): something that isn't a lone config id
 * and has `{` or `[` anywhere after a comma.
 */
function joinsInlineConfig(value: string): boolean {
	const comma = value.indexOf(",");
	return comma !== -1 && /[{[]/.test(value.slice(comma));
}

/**
 * True when a JSON text has an object that names the same member twice. Parsing
 * keeps the last one, so a redacted copy built from the parse can look equal to
 * the text while the first member, and whatever credential it held, is only in
 * the text. Reads text that already parsed, so every string is closed and every
 * container balanced. One pass, no recursion.
 */
function hasDuplicateJsonMembers(text: string): boolean {
	// One entry per open container: the member names seen so far for an object,
	// null for an array.
	const containers: Array<Set<string> | null> = [];
	// True where the next string is a member name.
	let atName = false;
	for (let index = 0; index < text.length; index += 1) {
		const char = text.charAt(index);
		if (char === '"') {
			let end = index + 1;
			while (end < text.length && text.charAt(end) !== '"') {
				end += text.charAt(end) === "\\" ? 2 : 1;
			}
			const names = containers[containers.length - 1];
			if (names && atName) {
				const literal = text.slice(index, end + 1);
				const name = literal.includes("\\")
					? (JSON.parse(literal) as string)
					: literal.slice(1, -1);
				if (names.has(name)) return true;
				names.add(name);
				atName = false;
			}
			index = end;
		} else if (char === "{") {
			containers.push(new Set());
			atName = true;
		} else if (char === "[") {
			containers.push(null);
			atName = false;
		} else if (char === "}" || char === "]") {
			containers.pop();
			atName = false;
		} else if (char === ",") {
			atName = containers[containers.length - 1] != null;
		}
	}
	return false;
}

/**
 * Masks credentials inside an inline `x-portkey-config` value. A JSON object or
 * array (as a string or already parsed) goes through `redactCredentials`. An
 * array of values, which is how a repeated header arrives, is masked element by
 * element. A string that opens with `{` or `[` but isn't valid JSON, such as a
 * truncated inline config, is masked whole as `[REDACTED]`. A config id, any
 * other string, and an inline config that holds nothing to mask come back
 * exactly as they were.
 */
function redactPortkeyConfigValue(value: unknown, depth: number): unknown {
	if (isPlainObject(value)) return redactCredentials(value);
	if (Array.isArray(value)) {
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		const redacted = value.map((item) =>
			redactPortkeyConfigValue(item, depth + 1),
		);
		return redacted.every((item, index) => item === value[index])
			? value
			: redacted;
	}
	if (typeof value !== "string") return value;
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		// A config id or slug stays readable. Text that opens like an inline
		// config but doesn't parse (a truncated value, say) can't be searched for
		// `api_key` values, so it is masked whole.
		// A config id joined to an inline config by a comma, which is how a
		// repeated header can arrive, is masked whole too.
		return INLINE_CONFIG_START.test(value) || joinsInlineConfig(value)
			? REDACTED
			: value;
	}
	if (!isPlainObject(parsed) && !Array.isArray(parsed)) return value;
	// The redacted copy is capped in depth, so it always serialises. The original
	// may be too deep to, and then the copy is the answer. A repeated member
	// parses as its last value, so the text only vouches for itself when nothing
	// repeats.
	const redacted = safeStringify(redactCredentials(parsed));
	if (redacted === undefined) return REDACTED;
	if (redacted === value) return value;
	return redacted === safeStringify(parsed) && !hasDuplicateJsonMembers(value)
		? value
		: redacted;
}

/**
 * The value of an `x-portkey-custom-host` header, masked as the `custom_host`
 * field is. A repeated header can arrive joined with commas, so the userinfo
 * rule is applied again to each part.
 */
function maskCustomHostHeader(value: string): string {
	return redactReadHost(maskHeaderString(value));
}

/**
 * The value of one header, masked when its name says it is a credential.
 * `depth` is how deep the value sits in the structure being redacted, so the
 * depth cap counts the levels above it.
 */
function redactHeaderValue(
	name: string,
	value: unknown,
	depth: number,
): unknown {
	if (isCredentialHeaderName(name)) return REDACTED;
	if (isPortkeyConfigHeaderName(name)) {
		return redactPortkeyConfigValue(value, depth);
	}
	const maskString =
		normalizeKey(name) === "xportkeycustomhost"
			? maskCustomHostHeader
			: maskHeaderString;
	if (typeof value === "string") return maskString(value);
	if (Array.isArray(value)) {
		// A repeated header arrives as an array of values. An item that isn't a
		// string goes through the same depth-capped walk as an object value.
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		const masked = value.map((item) =>
			typeof item === "string"
				? maskString(item)
				: maskHeaderObject(item, depth + 1),
		);
		return masked.every((item, index) => item === value[index])
			? value
			: masked;
	}
	if (value && typeof value === "object") return maskHeaderObject(value, depth);
	return value;
}

/**
 * One entry of a header list: a `[name, value]` pair, or a `{ name, value }` or
 * `{ key, value }` object, with either key capitalised (`{ Name, Value }`).
 * Anything else comes back as it was.
 */
function redactHeaderListEntry(entry: unknown, depth: number): unknown {
	if (Array.isArray(entry)) {
		const [name, ...values] = entry as unknown[];
		if (typeof name !== "string" || values.length === 0) return entry;
		if (isCredentialHeaderName(name)) {
			return [name, ...values.map(() => REDACTED)];
		}
		const redacted = values.map((value) =>
			redactHeaderValue(name, value, depth + 1),
		);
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
	const value = redactHeaderValue(name, entry[valueKey], depth + 1);
	return value === entry[valueKey] ? entry : { ...entry, [valueKey]: value };
}

/** `depth` is how deep the header collection itself sits. */
function redactHeaderStructure(headers: unknown, depth: number): unknown {
	if (Array.isArray(headers)) {
		const redacted = headers.map((entry) =>
			redactHeaderListEntry(entry, depth + 1),
		);
		return redacted.every((item, index) => item === headers[index])
			? headers
			: redacted;
	}
	if (!isPlainObject(headers)) return headers;
	return Object.fromEntries(
		Object.entries(headers).map(([name, value]) => [
			name,
			redactHeaderValue(name, value, depth + 1),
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
	return redactCredentialHeadersAt(headers, 0);
}

/** `redactCredentialHeaders` for a collection `depth` levels down a larger walk. */
function redactCredentialHeadersAt(headers: unknown, depth: number): unknown {
	if (typeof headers !== "string") return redactHeaderStructure(headers, depth);
	let parsed: unknown;
	try {
		parsed = JSON.parse(headers);
	} catch {
		return headers;
	}
	if (!Array.isArray(parsed) && !isPlainObject(parsed)) return headers;
	const redacted = safeStringify(redactHeaderStructure(parsed, depth));
	const original = safeStringify(parsed);
	// Too deep to serialise, so too deep to vouch for.
	if (redacted === undefined || original === undefined) return REDACTED;
	// A repeated member parses as its last value, so equal serialisations only
	// vouch for the text when no member repeats.
	return redacted === original && !hasDuplicateJsonMembers(headers)
		? headers
		: redacted;
}

const LOG_HEADER_MAP_KEYS = new Set([
	"headers",
	"portkeyheaders",
	"requestheaders",
	"responseheaders",
]);

// Keys that hold a URL or a path, or a list of them, in a log or audit record.
const URL_OR_PATH_KEY = /(?:url|uri|endpoint|path|href)s?$/;

// Keys that hold query parameters in a gateway log.
const LOG_QUERY_KEYS: ReadonlySet<string> = new Set(["queryparams", "query"]);

/**
 * The value under a host key or a `URL_OR_PATH_KEY`: a string, or lists of
 * them, each masked by `mask`.
 */
function redactLogUrls(
	value: unknown,
	depth: number,
	mask: (url: string) => string = redactAuditUri,
): unknown {
	if (Array.isArray(value)) {
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		return value.map((item) => redactLogUrls(item, depth + 1, mask));
	}
	return typeof value === "string" ? mask(value) : redactLogNode(value, depth);
}

// How cut-off JSON data opens: a quoted name and `:`, a quoted item and `,`, or
// a list or object inside a list. Search text such as `[[Runbook]] how` or
// `["timeout"] errors`, a `{name}` template and a GraphQL query don't.
const JSON_DATA_START =
	/^[\s\u200B-\u200D\u2060\uFEFF]*(?:\{\s*"[^"]*(?:"\s*:|"?\s*$)|\[\s*"[^"]*(?:"\s*,|"?\s*$)|\[\s*[{[]\s*(?:"|$))/;
// One run with no space that reads as `name=value`, with or without its `?`.
const BARE_PARAMETERS = /^[^\s=]+=\S*$/;
// What cut-off JSON can start with: an object at its first name, a list at a
// string, object or list, or a list at a number, `true`, `false` or `null` and
// its `,`. `[warn]`, `[1]` and `{name}` can't go on to be JSON.
const CUT_JSON_START =
	/^[\s\u200B-\u200D\u2060\uFEFF]*(?:\{\s*"|\[\s*(?:["{[]|(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)\s*,))/;
// A quoted name, escapes and all, then `:` or `,`. It is tried from every quote,
// and the length bound keeps that linear.
const QUOTED_NAME = /(?="((?:[^"\\]|\\.){1,128})"\s*[:,])/g;

// A `value` member can come before its `name`, which may be cut off.
const QUOTED_VALUE_MEMBER = /[{,]\s*"value"\s*:/i;

/**
 * True when text that can be cut-off JSON goes on to name a credential, or
 * holds a `value` member.
 */
function namesCredential(text: string): boolean {
	if (!CUT_JSON_START.test(text)) return false;
	if (QUOTED_VALUE_MEMBER.test(text)) return true;
	for (const [, written = ""] of text.matchAll(QUOTED_NAME)) {
		let name = written;
		try {
			if (written.includes("\\")) name = JSON.parse(`"${written}"`) as string;
		} catch {
			// Not a JSON escape, so the name is read as written.
		}
		if (isAuditQueryName(name)) return true;
	}
	return false;
}

/** True when a string parses as a JSON object or list. */
function holdsJsonData(text: string): boolean {
	try {
		const parsed: unknown = JSON.parse(text);
		return parsed !== null && typeof parsed === "object";
	} catch {
		return false;
	}
}

/**
 * The query parameters of a gateway log. An object or list, or a JSON string of
 * one, gets the log rules first, so a header map in it stays masked, then the
 * query rules. With `searchable`, any other string is often search text or a
 * filter: only one run of `name=value` is read as parameters, JSON data that
 * doesn't parse is withheld, as is unparsed text that starts as JSON can and
 * names a credential (`namesCredential`), and the rest loses just its URL
 * credentials.
 * Without it, any other string is a query string.
 */
function redactLogQuery(
	value: string | object,
	searchable: boolean,
	depth: number,
): unknown {
	if (typeof value === "string" && searchable && !holdsJsonData(value)) {
		if (JSON_DATA_START.test(value) || namesCredential(value)) {
			return REDACTED;
		}
		return BARE_PARAMETERS.test(value)
			? redactQueryString(value)
			: maskReadSpans(
					maskUrlUserinfo(value),
					URL_MENTION.test(value) ? EMBEDDED_QUERY_PARAM : undefined,
				);
	}
	return redactQueryParamsAt(value, depth, (params) =>
		redactLogNode(params, depth),
	);
}

/** Keys that hold a header map in a gateway log. */
function isLogHeaderMapKey(key: string): boolean {
	return LOG_HEADER_MAP_KEYS.has(normalizeKey(key));
}

/**
 * Masks credential-named headers everywhere in a gateway log: `request`,
 * `response`, the debug snapshots, and any other `headers`, `portkeyHeaders`,
 * `request_headers` or `response_headers` value, whether it is a map, a JSON
 * string, or a list of pairs or name/value objects. A header string follows
 * the audit rule: valid JSON is masked and re-serialised, and a non-empty
 * string that isn't valid JSON (a truncated map, say) can't be searched, so it
 * comes back as `[REDACTED]` whole. Every `body` is left alone, whatever it
 * holds. The walk stops at `MAX_REDACTION_DEPTH`, and an object or array down
 * there is replaced by `[REDACTED]`. A string, or a list of strings, under a
 * URL-named key (`url`, `request_url`, `endpoint`, `path`, `href`, `urls`) loses
 * the `user:pass@` of any URL in it and the value of each credential query
 * parameter. A header value does too, with or without a scheme. So does a
 * `host`, `custom_host`, `hosts` or `custom_hosts`, which also loses userinfo
 * written with no scheme, as does a path that opens with `//`. An object, list
 * or string under `query_params` or `query` is read as `redactLogQuery` says.
 */
export function redactLogHeaders(log: unknown): unknown {
	return redactLogNode(log, 0);
}

function redactLogNode(node: unknown, depth: number): unknown {
	if (Array.isArray(node)) {
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		return node.map((item) => redactLogNode(item, depth + 1));
	}
	if (!isPlainObject(node)) return node;
	if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
	return Object.fromEntries(
		Object.entries(node).map(([key, value]) => {
			if (key === "body") return [key, value];
			if (isLogHeaderMapKey(key)) {
				if (typeof value === "string") {
					return [key, redactAuditHeadersAt(value, depth + 1)];
				}
				if (Array.isArray(value) || isPlainObject(value)) {
					return [key, redactCredentialHeadersAt(value, depth + 1)];
				}
			}
			const normalized = normalizeKey(key);
			if (
				LOG_QUERY_KEYS.has(normalized) &&
				(typeof value === "string" || (value && typeof value === "object"))
			) {
				const searchable = normalized === "query";
				return [key, redactLogQuery(value, searchable, depth + 1)];
			}
			if (isReadHostKey(normalized)) {
				return [key, redactLogUrls(value, depth + 1, redactReadHost)];
			}
			if (URL_OR_PATH_KEY.test(normalized)) {
				return [key, redactLogUrls(value, depth + 1)];
			}
			return [key, redactLogNode(value, depth + 1)];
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
	return redactAuditHeadersAt(raw, 0);
}

// Audited routes whose write bodies carry a write-only provider key under the
// bare name `key`: integrations, providers and virtual keys. They're matched as
// substrings of the normalised URI or resource type.
const PROVIDER_KEY_WRITE_PHRASES = ["integration", "provider", "virtualkey"];

function isProviderKeyWrite(uri: unknown, resourceType: unknown): boolean {
	return [uri, resourceType].some((value) => {
		if (typeof value !== "string") return false;
		const normalized = normalizeKey(value);
		return PROVIDER_KEY_WRITE_PHRASES.some((phrase) =>
			normalized.includes(phrase),
		);
	});
}

/** Masks every value under a bare `key` member, wherever it sits. */
function maskBareKeyMembers(value: unknown, depth = 0): unknown {
	if (Array.isArray(value)) {
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		return value.map((item) => maskBareKeyMembers(item, depth + 1));
	}
	if (value && typeof value === "object") {
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		return Object.fromEntries(
			Object.entries(value).map(([name, inner]) => [
				name,
				normalizeKey(name) === "key"
					? maskAllLeaves(inner, depth + 1)
					: maskBareKeyMembers(inner, depth + 1),
			]),
		);
	}
	return value;
}

// IDs that a query filters on. The general rules read `api_key` in their names.
const AUDIT_ID_NAMES: ReadonlySet<string> = new Set(["apikeyid", "apikeyids"]);

function isAuditQueryName(name: string): boolean {
	return (
		!AUDIT_ID_NAMES.has(normalizeKey(decodePercent(name))) &&
		isCredentialQueryName(name)
	);
}

/**
 * A URL or path from an audit record, such as `uri`, with the `user:pass@` of
 * any URL in it and the value of each credential query parameter masked.
 * Anything that isn't a string comes back as it was.
 */
export function redactAuditUri<T>(value: T): T {
	if (typeof value !== "string") return value;
	// A path that opens with `//` names a host, maybe with a user and password.
	const masked = value.startsWith("//")
		? maskCustomHostUserinfo(value)
		: maskUrlUserinfo(value);
	return maskReadSpans(masked, URL_FIELD_QUERY_PARAM) as T;
}

/** Parsed query parameters. `name` is the member `value` sits under. */
function redactQueryMember(
	name: string,
	value: unknown,
	depth: number,
): unknown {
	if (isAuditQueryName(name)) return isUnset(value) ? value : REDACTED;
	if (typeof value === "string") {
		return isReadHostKey(normalizeKey(name))
			? redactReadHost(value)
			: redactAuditUri(value);
	}
	if (!value || typeof value !== "object") return value;
	if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
	if (Array.isArray(value)) {
		return value.map((item) => redactQueryMember(name, item, depth + 1));
	}
	return Object.fromEntries(
		Object.entries(value).map(([key, inner]) => [
			key,
			redactQueryMember(key, inner, depth + 1),
		]),
	);
}

/**
 * One item of a list of query parameters: a `[name, value]` pair, a longer list
 * that opens with a credential name, or a `{ name, value }` or `{ key, value }`
 * object, its members spelled in any case. The name stays readable, and each
 * value is read as a member of that name. A string that is one run of
 * `name=value` is read as parameters. Anything else is read as a parsed value
 * with no name.
 */
function redactQueryListEntry(entry: unknown, depth: number): unknown {
	if (depth < MAX_REDACTION_DEPTH) {
		if (Array.isArray(entry)) {
			const [name, ...values] = entry as unknown[];
			if (
				typeof name === "string" &&
				(values.length === 1 || (values.length > 1 && isAuditQueryName(name)))
			) {
				return [
					redactAuditUri(name),
					...values.map((value) => redactQueryMember(name, value, depth + 1)),
				];
			}
		} else if (isPlainObject(entry)) {
			const keys = Object.keys(entry);
			// `name` before `key`.
			const nameKeys = ["name", "key"].flatMap((wanted) =>
				keys.filter(
					(key) =>
						key.toLowerCase() === wanted && typeof entry[key] === "string",
				),
			);
			const [nameKey] = nameKeys;
			if (
				nameKey !== undefined &&
				keys.some((key) => key.toLowerCase() === "value")
			) {
				// With both, a credential name under either one decides.
				const names = nameKeys.map((key) => entry[key] as string);
				const name = names.find(isAuditQueryName) ?? (entry[nameKey] as string);
				return Object.fromEntries(
					Object.entries(entry).map(([key, inner]) => [
						key,
						key === nameKey
							? redactAuditUri(inner)
							: redactQueryMember(
									key.toLowerCase() === "value" ? name : key,
									inner,
									depth + 1,
								),
					]),
				);
			}
		}
	}
	if (typeof entry === "string" && BARE_PARAMETERS.test(entry)) {
		// The URL rules first: they know a path that opens with `//`.
		return redactQueryString(redactAuditUri(entry));
	}
	return redactQueryMember("", entry, depth);
}

// A name in a flat list, and not a run of parameters or a sentence.
const FLAT_LIST_NAME = /^[^\s=?&]+$/;

/** An even number of scalars, which can be name, value, name, value. */
function isFlatPairList(params: readonly unknown[]): boolean {
	return params.length % 2 === 0 && isScalarList(params);
}

/**
 * True for a name that marks the next item of a flat list as a credential.
 * Narrower than the query rule: a list can be search terms, so a bare `code`
 * (`["code","review"]`) doesn't count, nor does a word that only ends in `key`
 * (`["monkey","banana"]`). `["password","reset"]` can't be told from a real
 * pair, so it is masked.
 */
function isFlatCredentialName(name: string): boolean {
	if (!isAuditQueryName(name)) return false;
	const decoded = decodePercent(name);
	const normalized = normalizeKey(decoded);
	return (
		isRedactedKey(decoded) ||
		normalized === "sig" ||
		normalized.endsWith("signature") ||
		keyWords(decoded).at(-1) === "key"
	);
}

/**
 * A flat list of parameters, `["api_key","k"]`. The value after a credential or
 * host name is read under that name.
 */
function redactFlatPairs(params: readonly unknown[], depth: number): unknown[] {
	const shown = params.map((entry) => redactQueryListEntry(entry, depth));
	for (let index = 0; index < params.length; index += 2) {
		const name = params[index];
		if (typeof name !== "string" || !FLAT_LIST_NAME.test(name)) continue;
		const value = index + 1;
		if (isFlatCredentialName(name)) {
			shown[value] = redactQueryMember(name, params[value], depth);
		} else if (isReadHostKey(normalizeKey(name))) {
			// Over what the item shows on its own, so nothing it masks comes back.
			shown[value] = redactQueryMember(name, shown[value], depth);
		}
	}
	return shown;
}

/** Parsed query parameters: an object of them, or a list. */
function redactQueryParams(params: unknown, depth: number): unknown {
	if (!Array.isArray(params)) return redactQueryMember("", params, depth);
	if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
	if (isFlatPairList(params)) return redactFlatPairs(params, depth + 1);
	return params.map((entry) => redactQueryListEntry(entry, depth + 1));
}

/**
 * Masks credentials in an audit record's `query_params`: a query string, with or
 * without its `?`, a JSON string of an object or list, or the object or list
 * itself. A value with nothing to mask comes back exactly as it was. A string
 * that opens like JSON but doesn't parse can't be searched, so it comes back as
 * `[REDACTED]`.
 */
export function redactAuditQueryParams(raw: unknown): unknown {
	return redactQueryParamsAt(raw, 0);
}

/** A query string, with or without its `?`, its credentials masked. */
function redactQueryString(raw: string): string {
	// The `?` lets the first name of a bare query be read like the rest.
	const query = raw.startsWith("?") ? raw : `?${raw}`;
	const masked = redactAuditUri(query);
	return masked === query ? raw : masked.slice(query.length - raw.length);
}

/**
 * `redactAuditQueryParams` for parameters `depth` levels down a larger walk.
 * `first` runs on parsed parameters ahead of the query rules.
 */
function redactQueryParamsAt(
	raw: unknown,
	depth: number,
	first: (params: unknown) => unknown = (params) => params,
): unknown {
	if (typeof raw !== "string") return redactQueryParams(first(raw), depth);
	if (!INLINE_CONFIG_START.test(raw)) return redactQueryString(raw);
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return REDACTED;
	}
	const redacted = safeStringify(redactQueryParams(first(parsed), depth));
	if (redacted === undefined) return REDACTED;
	return redacted === safeStringify(parsed) && !hasDuplicateJsonMembers(raw)
		? raw
		: redacted;
}

/** How an audit body's strings under `key` are masked, if they need to be. */
function auditBodyMask(key: string): ((value: string) => string) | undefined {
	const normalized = normalizeKey(key);
	if (isReadHostKey(normalized)) return redactReadHost;
	return URL_OR_PATH_KEY.test(normalized) ? redactAuditUri : undefined;
}

/**
 * Masks the paths, hrefs and host lists of an audit body. `redactCredentials`
 * reads a URL under a url-named key or a single host, but not a path or a list
 * under `hosts`, and config reads share it, so this is for audit bodies alone.
 * `mask` is `auditBodyMask` of the key the value sits under.
 */
function maskAuditPaths(
	value: unknown,
	mask: ((value: string) => string) | undefined,
	depth: number,
): unknown {
	if (typeof value === "string") return mask ? mask(value) : value;
	if (!value || typeof value !== "object" || depth >= MAX_REDACTION_DEPTH) {
		return value;
	}
	if (Array.isArray(value)) {
		return value.map((item) => maskAuditPaths(item, mask, depth + 1));
	}
	return Object.fromEntries(
		Object.entries(value).map(([key, inner]) => [
			key,
			maskAuditPaths(inner, auditBodyMask(key), depth + 1),
		]),
	);
}

/**
 * Masks credentials in an audit record's `request_body`, which Portkey returns
 * as a JSON string. A valid JSON body goes through `redactCredentials`, and on
 * an integration, provider or virtual key write, where the provider key travels
 * as a bare `key`, every `key` member is masked too. A body that holds nothing
 * to mask, and repeats no member name, comes back exactly as it was. A body that
 * isn't valid JSON can't be searched, so on one of those writes it comes back as
 * `[REDACTED]` whole, and elsewhere as it was. An empty body and a body that
 * arrives already parsed are handled as is.
 */
export function redactAuditRequestBody(
	raw: unknown,
	uri: unknown,
	resourceType: unknown,
): unknown {
	const providerWrite = isProviderKeyWrite(uri, resourceType);
	const scrub = (value: unknown): unknown => {
		const members = providerWrite ? maskBareKeyMembers(value) : value;
		return maskAuditPaths(redactCredentials(members), undefined, 0);
	};
	if (typeof raw !== "string") return scrub(raw);
	if (raw === "") return raw;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return providerWrite ? REDACTED : raw;
	}
	if (!Array.isArray(parsed) && !isPlainObject(parsed)) return raw;
	const redacted = safeStringify(scrub(parsed));
	if (redacted === undefined) return REDACTED;
	// A body that is already the redacted text is the same string either way,
	// so the comparisons below only matter when it differs.
	if (redacted === raw) return raw;
	return redacted === safeStringify(parsed) && !hasDuplicateJsonMembers(raw)
		? raw
		: redacted;
}

function redactAuditHeadersAt(raw: unknown, depth: number): unknown {
	if (typeof raw === "string" && raw !== "") {
		try {
			JSON.parse(raw);
		} catch {
			return REDACTED;
		}
	}
	return redactCredentialHeadersAt(raw, depth);
}

/**
 * Recursively masks credential-named values in objects and arrays; null and an
 * empty string stay as they are. Values under a header map (`custom_headers`,
 * `extra_headers` or `headers`) are always masked, whatever their shape, since
 * they commonly carry auth headers. The `user:pass@` part of any URL is masked,
 * as is the value of a credential query parameter, and an object or array
 * nested `MAX_REDACTION_DEPTH` levels deep is replaced
 * by `[REDACTED]` whole.
 */
export function redactCredentials(value: unknown): unknown {
	return redactCredentialsAt(value, 0);
}

// JSON Schema keywords whose keys are names the author picked. `password` there
// names a parameter; its schema isn't a stored secret.
const SCHEMA_NAME_MAPS: ReadonlySet<string> = new Set([
	"properties",
	"patternProperties",
	"$defs",
	"definitions",
	"dependentSchemas",
	"dependentRequired",
	"dependencies",
]);
// Keywords that hold actual values, which under a credential name are secrets.
// `enum` is the exception there: it lists the values a parameter allows.
const SCHEMA_VALUE_KEYWORDS: ReadonlySet<string> = new Set([
	"default",
	"const",
	"enum",
	"example",
	"examples",
]);

/** True for a list of plain values, which `enum` and a list of names are. */
function isScalarList(value: unknown): boolean {
	return (
		Array.isArray(value) &&
		value.every((item) => item === null || typeof item !== "object")
	);
}

// What a strict walk shows under a credential name, besides the name maps and
// the value keywords. Any other member there isn't schema, so it is a value.
const SCHEMA_KEYWORDS: ReadonlySet<string> = new Set(
	`$anchor $comment $dynamicAnchor $dynamicRef $id $recursiveAnchor $recursiveRef
	$ref $schema $vocabulary additionalItems additionalProperties allOf anyOf
	contains contentEncoding contentMediaType contentSchema deprecated description
	discriminator else enum exclusiveMaximum exclusiveMinimum format id if items
	mapping maxContains maxItems maxLength maxProperties maximum minContains
	minItems minLength minProperties minimum multipleOf not nullable oneOf pattern
	prefixItems propertyName propertyNames propertyOrdering readOnly required then
	title type unevaluatedItems unevaluatedProperties uniqueItems writeOnly`.split(
		/\s+/,
	),
);

/**
 * `secret` is true under a parameter whose name says it holds a credential.
 * `strict` shows only schema members there. `name` is the member a value sits
 * under, which the strings of a list keep.
 */
function redactSchema(
	value: unknown,
	secret: boolean,
	depth: number,
	strict: boolean,
	name = "",
): unknown {
	if (!value || typeof value !== "object") {
		return redactCredentialsAt(value, depth, name);
	}
	if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
	if (Array.isArray(value)) {
		return value.map((item) =>
			redactSchema(item, secret, depth + 1, strict, itemName(item, name)),
		);
	}
	return Object.fromEntries(
		Object.entries(value).map(([key, inner]) => {
			if (
				key === "discriminator" &&
				isPlainObject(inner) &&
				isPlainObject(inner.mapping) &&
				depth + 2 < MAX_REDACTION_DEPTH
			) {
				return [key, redactDiscriminator(inner, secret, depth + 1, strict)];
			}
			if (SCHEMA_NAME_MAPS.has(key) && isPlainObject(inner)) {
				return [key, redactSchemaNames(key, inner, secret, depth + 1, strict)];
			}
			const unmasked = isUnset(inner) || typeof inner === "boolean";
			if (SCHEMA_VALUE_KEYWORDS.has(key) && key !== "enum" && secret) {
				return [key, unmasked ? inner : maskAllLeaves(inner, depth + 1)];
			}
			if (
				strict &&
				secret &&
				(!SCHEMA_KEYWORDS.has(key) || (key === "enum" && !isScalarList(inner)))
			) {
				return [key, unmasked ? inner : REDACTED];
			}
			if (
				SCHEMA_VALUE_KEYWORDS.has(key) ||
				normalizeKey(key) === "auth" ||
				isRedactedKey(key) ||
				!inner ||
				typeof inner !== "object"
			) {
				const masked = maskAuthMembers(
					redactCredentialsAt({ [key]: inner }, depth),
					depth,
				);
				return [key, (masked as Record<string, unknown>)[key]];
			}
			return [key, redactSchema(inner, secret, depth + 1, strict, key)];
		}),
	);
}

// The references that are unmistakable: a local pointer, a path to a JSON or
// YAML schema file, or an http URL of one. A scheme or an `@` could hide a
// password, so a plain path holds neither.
const LOCAL_POINTER = /^#\/\S*$/;
const SCHEMA_PATH = /^[^\s?#:@\\]+\.(?:json|ya?ml)(?:#\/\S*)?$/i;
const SCHEMA_URL =
	/^https?:\/\/[^\s?#\\]+\.(?:json|ya?ml)(?:\?[^\s#]*)?(?:#\/\S*)?$/i;

/** True for a reference that the URL rules find no credential in. */
function isSchemaReference(ref: string): boolean {
	return (
		(LOCAL_POINTER.test(ref) ||
			SCHEMA_PATH.test(ref) ||
			SCHEMA_URL.test(ref)) &&
		maskQueryCredentials(maskUrlUserinfo(ref), EMBEDDED_QUERY_PARAM) === ref
	);
}

/**
 * A schema's `discriminator`. Its `mapping` pairs a discriminator value with a
 * schema name or reference, so a clear reference stays readable under any key.
 * Any other string is masked or shown as it would be outside `mapping`, since a
 * bare name under a credential key can't be told from a secret.
 */
function redactDiscriminator(
	discriminator: Record<string, unknown>,
	secret: boolean,
	depth: number,
	strict: boolean,
): unknown {
	const shown = redactSchema(discriminator, secret, depth, strict) as Record<
		string,
		unknown
	>;
	const masked = shown.mapping as Record<string, unknown>;
	const mapping = Object.fromEntries(
		Object.entries(discriminator.mapping as Record<string, unknown>).map(
			([name, ref]) => [
				name,
				typeof ref === "string" && isSchemaReference(ref) ? ref : masked[name],
			],
		),
	);
	return { ...shown, mapping };
}

/** `keyword` is the name map's own, such as `properties`. */
function redactSchemaNames(
	keyword: string,
	names: Record<string, unknown>,
	secret: boolean,
	depth: number,
	strict: boolean,
): Record<string, unknown> {
	// The two maps whose lists are property names. A strict walk takes any other
	// list under a credential name as a value.
	const isNameList = (list: unknown) =>
		strict
			? (keyword === "dependentRequired" || keyword === "dependencies") &&
				isScalarList(list)
			: Array.isArray(list);
	return Object.fromEntries(
		Object.entries(names).map(([name, schema]) => {
			const named =
				secret || isRedactedKey(name) || normalizeKey(name) === "auth";
			if (isPlainObject(schema)) {
				return [name, redactSchema(schema, named, depth + 1, strict)];
			}
			// A list of parameter names, or a boolean schema. Anything else under a
			// credential name isn't a schema, so it is a value.
			const harmless =
				!named ||
				isNameList(schema) ||
				typeof schema === "boolean" ||
				isUnset(schema);
			if (!harmless) return [name, REDACTED];
			// The name is kept, for the rules a URL field's name adds.
			const shown = named
				? redactCredentialsAt(schema, depth, name)
				: (
						redactCredentialsAt({ [name]: schema }, depth) as Record<
							string,
							unknown
						>
					)[name];
			return [name, maskAuthMembers(shown, depth)];
		}),
	);
}

/** Replaces every string under an `auth` object, apart from a `type`. */
function maskAuth(value: unknown, depth: number): unknown {
	if (typeof value === "string") return value === "" ? value : REDACTED;
	if (!value || typeof value !== "object") return value;
	if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
	if (Array.isArray(value)) {
		return value.map((item) => maskAuth(item, depth + 1));
	}
	return Object.fromEntries(
		Object.entries(value).map(([key, inner]) => [
			key,
			key === "type" ? inner : maskAuth(inner, depth + 1),
		]),
	);
}

/** Finds each `auth` member in a value and masks it. */
function maskAuthMembers(value: unknown, depth: number): unknown {
	if (!value || typeof value !== "object" || depth >= MAX_REDACTION_DEPTH) {
		return value;
	}
	if (Array.isArray(value)) {
		return value.map((item) => maskAuthMembers(item, depth + 1));
	}
	return Object.fromEntries(
		Object.entries(value).map(([key, inner]) => [
			key,
			normalizeKey(key) === "auth"
				? maskAuth(inner, depth + 1)
				: maskAuthMembers(inner, depth + 1),
		]),
	);
}

/**
 * `redactCredentials` for a prompt's tool or function definition, which also
 * masks `auth`. Its parameter schema stays readable, so what a read shows can
 * be written back.
 */
export function redactToolDefinition(definition: unknown): unknown {
	const masked = maskAuthMembers(redactCredentials(definition), 0);
	if (!isPlainObject(definition) || !isPlainObject(masked)) return masked;
	// Set after the `auth` walk, so a parameter named auth keeps its schema.
	for (const key of [
		"parameters",
		"input_schema",
		"inputSchema",
		"output_schema",
		"outputSchema",
	]) {
		if (Object.hasOwn(definition, key)) {
			masked[key] = redactSchema(definition[key], false, 1, false);
		}
	}
	if (isPlainObject(definition.function)) {
		masked.function = redactToolDefinition(definition.function);
	}
	return masked;
}

/** How deep a guardrail check's schema sits: `checks[0].parameters.schema`. */
const CHECK_SCHEMA_DEPTH = 3;

/**
 * A JSON schema that stands on its own, such as a guardrail check's or a model's
 * output schema. It reads like a tool's parameters, except that under a
 * credential name only schema members show. `depth` is how far down the payload
 * it sits, so the depth cap falls where the rest of the payload's does.
 */
export function redactParameterSchema(
	schema: unknown,
	depth = CHECK_SCHEMA_DEPTH,
): unknown {
	return redactSchema(schema, false, depth, true);
}

// A URL credential is userinfo before an `@`, or a query value after an `=`,
// either of them percent-encoded in a nested URL.
const MAY_HOLD_URL_CREDENTIAL = /[=@]|%3D|%40/i;

/**
 * True when a URL in the string has a `user:password`, with no white space. A
 * name alone, as in `http:proxy@corp`, is more likely an address in prose.
 */
function holdsPassword(value: string): boolean {
	let found = false;
	maskUrlUserinfo(value, (userinfo) => {
		found ||= userinfo.includes(":") && !/\s/.test(userinfo);
	});
	return found;
}

/**
 * What `redact` would mask in the values, for a write's error and log scrubbing.
 * Given them whole, it would also count the `type` and `description` of a
 * parameter named `password` as secret, and cut those words out of errors.
 */
export function maskedSecrets(
	values: unknown[],
	redact: (value: unknown) => unknown,
): unknown {
	const secret: unknown[] = [];
	const url: unknown[] = [];
	// Only its member name marks a host or a URL written with no scheme, so that
	// name is kept. Any other value takes the rules of the list it goes into.
	const named = (name: string, sent: unknown) =>
		holdsWholeUrl(normalizeKey(name)) ? { [name]: sent } : sent;
	// A value masked whole can hold a URL that neither its name nor a scheme
	// marks, so each string in it that can hold a URL credential is also read as
	// one. The rest are left out, so they don't use up the scrub budget. The walk
	// has a stack of its own, because the value can nest very deep.
	const readAsUrls = (masked: unknown) => {
		const stack = [masked];
		while (stack.length > 0) {
			const item = stack.pop();
			if (typeof item === "string") {
				if (MAY_HOLD_URL_CREDENTIAL.test(item)) url.push(item);
			} else if (item && typeof item === "object") {
				for (const inner of Object.values(item)) stack.push(inner);
			}
		}
	};
	const collect = (sent: unknown, shown: unknown, name: string) => {
		if (sent === shown) {
			// A read leaves `http:user:pass@host` as it is, having no `://` to find,
			// but an error can still repeat the password.
			if (typeof sent === "string" && holdsPassword(sent)) {
				url.push(named(name, sent));
			}
			return;
		}
		if (shown === REDACTED) {
			secret.push(named(name, sent));
			readAsUrls(sent);
		}
		// A changed string that isn't the marker had a URL credential in it.
		else if (typeof sent === "string") url.push(named(name, sent));
		else if (sent && typeof sent === "object") {
			for (const [key, value] of Object.entries(sent)) {
				// A list's items keep its name, as the scrubber reads them.
				collect(
					value,
					(shown as Record<string, unknown>)[key],
					Array.isArray(sent) ? name : key,
				);
			}
		}
	};
	for (const value of values) collect(value, redact(value), "");
	return { secret, url };
}

/** `maskedSecrets` for a prompt's tool and function definitions. */
export function definitionSecrets({
	tools,
	functions,
}: {
	tools?: unknown[];
	functions?: unknown[];
}): unknown {
	return maskedSecrets(
		[...(tools ?? []), ...(functions ?? [])],
		redactToolDefinition,
	);
}

/** The name a list's item keeps from its list. */
function itemName(item: unknown, name: string): string {
	return typeof item === "string" && BARE_AT_NAME.test(item) ? "" : name;
}

/**
 * `name` is the member a value sits under. A list's items keep it, so each
 * string in a list of hosts or URLs is read as one.
 */
function redactCredentialsAt(
	value: unknown,
	depth: number,
	name = "",
): unknown {
	if (typeof value === "string") {
		const normalized = normalizeKey(name);
		if (isCustomHostNormalized(normalized)) return redactCustomHost(value);
		if (isUrlFieldNormalized(normalized)) return redactUrlUserinfo(value);
		return URL_MENTION.test(value) ? maskEmbeddedUrls(value) : value;
	}
	if (Array.isArray(value)) {
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		return value.map((item) =>
			redactCredentialsAt(item, depth + 1, itemName(item, name)),
		);
	}
	if (value && typeof value === "object") {
		if (depth >= MAX_REDACTION_DEPTH) return REDACTED;
		return Object.fromEntries(
			Object.entries(value).map(([key, inner]) => {
				const normalized = normalizeKey(key);
				if (isHeaderMapNormalized(normalized)) {
					return [key, inner == null ? inner : maskAllLeaves(inner, depth + 1)];
				}
				if (isCredentialNormalized(key, normalized)) {
					// The marker in place of an unset value would make a write back
					// of the record be refused.
					return [key, isUnset(inner) ? inner : REDACTED];
				}
				return [key, redactCredentialsAt(inner, depth + 1, key)];
			}),
		);
	}
	return value;
}
