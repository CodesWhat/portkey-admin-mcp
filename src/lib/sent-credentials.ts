import {
	decodePercent,
	encodedUrlSecrets,
	isHeaderMapKey,
	isPlainHeaderName,
	isRedactedKey,
	urlSecrets,
	wholeUrlSecrets,
} from "./credential-redaction.js";
import { redactNamedCredentials } from "./error-text-redaction.js";
import { REDACTED_VALUE, redactStringValues } from "./redact-values.js";

// Error text can repeat a credential from the request body with no name beside
// it, which the pattern scrubber in error-text-redaction.ts can't see. These
// are the exact values that were sent.

/** Bounds on the work. Past any of them the text is withheld, not half scrubbed. */
const MAX_SENT_NODES = 50_000;
const MAX_SENT_VALUES = 1000;
const MAX_SENT_CHARS = 1024 * 1024;
const MAX_SCRUBBED_TEXT = 64 * 1024;
/** A shorter value is removed only as a whole word, so `test` leaves `latest`. */
const WHOLE_WORD_BELOW = 8;
/** The shortest rest of a cut value that is worth removing. */
const SHORTEST_TAIL = 8;
// An ordinary header's tail that is one plain word is removed only as a whole
// word. From 16 letters up it could be a generated secret, such as a 16-letter
// app password, and no everyday word in an error is that long.
const PLAIN_WORD = /^(?:[A-Z]?[a-z]+|[A-Z]+)$/;
const SHORTEST_SECRET_WORD = 16;
// The `=` or `:` after a name, which can be percent-encoded.
const SEPARATOR_AT_END = /(?:[=:]|%3[DA])$/i;
const QUOTE = /["']/;
const NAME_CHAR = /[\w.-]/;

// The word that says how a credential is sent, which an upstream often leaves off.
const AUTH_SCHEME =
	/^\s*(?:Bearer|Basic|Token|Digest|Negotiate|ApiKey)\s+(?=\S)(.+)$/i;
// Where the pattern scrubber can stop inside a value: outside the class its
// Bearer rule takes, which covers every delimiter of its name=value rule.
const SCRUBBER_STOP = /[^A-Za-z0-9._~+/=-]/;

const WITHHELD =
	"The write failed. Its error text is withheld because there is too much to scrub from it safely";

/**
 * True when a piece ends in a credential name, with or without a separator, such
 * as `x?api_key=`. Removing it would leave the value after it with nothing to
 * mask it by. Before a separator, the names the pattern scrubber and the query
 * rules go by count too. Read from the end by hand, which stays linear.
 */
function endsInName(piece: string): boolean {
	let end = piece.length;
	const skipQuote = () => {
		if (QUOTE.test(piece.charAt(end - 1))) end -= 1;
		while (piece.charAt(end - 1).trim() === "" && end > 0) end -= 1;
	};
	// A quote can open the value, and another close the name.
	skipQuote();
	// Each separator is at most three characters.
	const separator = SEPARATOR_AT_END.exec(
		piece.slice(Math.max(0, end - 3), end),
	);
	if (separator) {
		end -= separator[0].length;
		while (piece.charAt(end - 1).trim() === "" && end > 0) end -= 1;
		skipQuote();
	}
	let start = end;
	while (start > 0 && NAME_CHAR.test(piece.charAt(start - 1))) start -= 1;
	// A `%3F` in front leaves its hex digits in the run.
	if (piece.charAt(start - 1) === "%") start += 2;
	const name = piece.slice(start, end);
	if (isRedactedKey(name)) return true;
	if (!separator) return false;
	const normalized = name.toLowerCase().replace(/[_.-]/g, "");
	return (
		normalized === "sig" ||
		normalized === "code" ||
		normalized.endsWith("key") ||
		normalized.endsWith("signature")
	);
}

/** A text, and what the pattern scrubber makes of it when that differs. */
function* asEchoed(text: string): Generator<string> {
	yield text;
	const scrubbed = redactNamedCredentials(text);
	if (scrubbed !== text) yield scrubbed;
}

/** A sent secret whole, and without its auth scheme. */
function* spellings(secret: string): Generator<string> {
	yield* asEchoed(secret);
	const bare = AUTH_SCHEME.exec(secret)?.[1];
	if (bare) yield* asEchoed(bare);
}

/**
 * The rest of a sent secret from each point where the pattern scrubber, which
 * has already run over upstream text, can have cut it.
 */
function* tails(secret: string): Generator<string> {
	for (const stop of secret.matchAll(new RegExp(SCRUBBER_STOP, "g"))) {
		const start = stop.index + 1;
		if (secret.length - start < SHORTEST_TAIL) return;
		// A tail that starts on another stop is covered by the next one.
		if (SCRUBBER_STOP.test(secret.charAt(start))) continue;
		yield* asEchoed(secret.slice(start));
	}
}

/**
 * True for a header value that carries no credential: an ordinary header name,
 * no auth scheme, and nothing the pattern scrubber would mask.
 */
function isPlainHeader(name: string, value: string): boolean {
	return (
		isPlainHeaderName(name) &&
		!AUTH_SCHEME.test(value) &&
		redactNamedCredentials(value) === value
	);
}

function isPlainWord(text: string): boolean {
	return text.length < SHORTEST_SECRET_WORD && PLAIN_WORD.test(text);
}

interface SentValues {
	/** Removed wherever they appear, apart from short ones. */
	anywhere: string[];
	/** Plain-word tails of ordinary header values, removed only as whole words. */
	asWords: string[];
	/**
	 * Removed after the others, so that one of these can't take part of a match
	 * away from them: tails of a credential first seen as another's tail, and
	 * the credentials of percent-encoded URLs.
	 */
	after: string[];
	/**
	 * URL query values a read masks whole and an upstream can split. Removed last,
	 * as the others leave them, so they take nothing from another match.
	 */
	whole: string[];
	/**
	 * The `;`-separated pieces of URL query values, removed with `after`. A
	 * `piecesOnly` scrub leaves them: it finds what the pattern scrubber cut, and
	 * a piece can leave too little between two masks to tell where a cut was.
	 */
	split: string[];
}

interface SentNode {
	value: unknown;
	key: string;
	/** Under a credential key or a header map. */
	secret: boolean;
	/** Under a credential key. */
	credential: boolean;
	/** The value sits directly under a header map's key. */
	headerMap: boolean;
	/** The value of an ordinary header in a header map. */
	plain: boolean;
}

/**
 * Every string and number under a credential key or header map, plus the
 * credentials written inside any URL, raw and decoded, each in all its
 * spellings. Undefined past the bounds.
 */
function sentValues(sent: unknown): SentValues | undefined {
	const anywhere = new Set<string>();
	const asWords = new Set<string>();
	const after = new Set<string>();
	const whole = new Set<string>();
	const split = new Set<string>();
	// Header values whose word tails may be in `asWords`, to redo if also sent as
	// a credential.
	const plainSecrets = new Set<string>();
	// Secrets already spelled out as credentials.
	const inFull = new Set<string>();
	let chars = 0;
	let over = false;
	const keep = (texts: Iterable<string>, into: Set<string>) => {
		for (const text of texts) {
			chars += text.length;
			if (
				anywhere.size + asWords.size + after.size + whole.size + split.size >
					MAX_SENT_VALUES ||
				chars > MAX_SENT_CHARS
			) {
				over = true;
				return;
			}
			into.add(text);
		}
	};
	const spellOut = (secret: string, plain: boolean, into: Set<string>) => {
		keep(spellings(secret), into);
		if (over) return;
		for (const tail of tails(secret)) {
			keep([tail], plain && isPlainWord(tail) ? asWords : into);
			if (over) return;
		}
	};
	const add = (secret: string, plain = false) => {
		if (secret === "") return;
		if (anywhere.has(secret) && (plain || !plainSecrets.has(secret))) {
			// It may be here only as another secret's tail, with its own tails
			// still to add.
			if (!plain && !inFull.has(secret)) {
				inFull.add(secret);
				spellOut(secret, false, after);
			}
			return;
		}
		if (plain) plainSecrets.add(secret);
		else {
			plainSecrets.delete(secret);
			inFull.add(secret);
		}
		spellOut(secret, plain, anywhere);
	};
	// An upstream can split a URL query value at `;` and echo one piece. Pieces
	// under SHORTEST_TAIL stay: they'd be ordinary words too often.
	const addPieces = (part: string) => {
		for (const form of [part, decodePercent(part)]) {
			if (!form.includes(";")) continue;
			for (const written of form.split(";")) {
				const piece = written.trim();
				if (piece.length < SHORTEST_TAIL || endsInName(piece)) continue;
				if (anywhere.has(piece) || after.has(piece)) continue;
				if (split.has(piece)) continue;
				keep([piece], split);
				if (over) return;
			}
		}
	};
	const stack: SentNode[] = [
		{
			value: sent,
			key: "",
			secret: false,
			credential: false,
			headerMap: false,
			plain: false,
		},
	];
	let nodes = 0;
	for (let item = stack.pop(); item; item = stack.pop()) {
		const { value, key, secret, credential, headerMap, plain } = item;
		nodes += 1;
		if (nodes > MAX_SENT_NODES || over) return;
		if (typeof value === "number") {
			if (secret) add(String(value));
		} else if (typeof value === "string") {
			if (secret) add(value, plain && isPlainHeader(key, value));
			for (const part of urlSecrets(value, key)) {
				add(part);
				add(decodePercent(part));
				addPieces(part);
			}
			for (const part of encodedUrlSecrets(value, key)) {
				addPieces(part);
				if (part === "" || inFull.has(part)) continue;
				inFull.add(part);
				spellOut(part, false, after);
				spellOut(decodePercent(part), false, after);
			}
			for (const part of wholeUrlSecrets(value, key)) {
				keep(asEchoed(part), whole);
				keep(asEchoed(decodePercent(part)), whole);
				keep([encodeURIComponent(part)], whole);
				addPieces(part);
			}
		} else if (value && typeof value === "object") {
			const isList = Array.isArray(value);
			for (const [name, inner] of Object.entries(value)) {
				const redacted = isRedactedKey(name);
				const map = isHeaderMapKey(name);
				stack.push({
					value: inner,
					key: isList ? key : name,
					secret: secret || redacted,
					credential: credential || (redacted && !map),
					headerMap: map,
					plain: headerMap && !isList && !credential,
				});
			}
		}
	}
	const count =
		anywhere.size + asWords.size + after.size + whole.size + split.size;
	if (over || count > MAX_SENT_VALUES) return;
	return {
		anywhere: [...anywhere],
		asWords: [...asWords].filter((text) => !anywhere.has(text)),
		after: [...after].filter((text) => !anywhere.has(text)),
		whole: [...whole],
		split: [...split].filter((text) => !anywhere.has(text) && !after.has(text)),
	};
}

// Where a whole word can start: after anything but a letter, digit or `_`, and
// after `%20` and the like, whose hex digits aren't part of the word. They are
// tried in turn, so a match the second finds can't take one from the first.
const WORD_STARTS = [
	String.raw`(?<![\p{L}\p{N}_])`,
	String.raw`(?<=%[\dA-Fa-f]{2})`,
];

function wholeWord(value: string, start: string): RegExp {
	const spellings = [value, encodeURIComponent(value)]
		.map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join("|");
	return new RegExp(`${start}(?:${spellings})(?![\\p{L}\\p{N}_])`, "gu");
}

/**
 * `text` without the values, longest first. Short ones and `asWords` are removed
 * only where they stand as whole words.
 */
function removeValues(
	text: string,
	anywhere: string[],
	asWords: string[],
): string {
	anywhere.sort((a, b) => b.length - a.length);
	let scrubbed = redactStringValues(
		text,
		anywhere.filter((value) => value.length >= WHOLE_WORD_BELOW),
	);
	const words = [
		...anywhere.filter((value) => value.length < WHOLE_WORD_BELOW),
		...asWords,
	].sort((a, b) => b.length - a.length);
	for (const start of WORD_STARTS) {
		for (const value of words) {
			// A pattern per value costs far more than a look for its two spellings.
			if (
				scrubbed.includes(value) ||
				scrubbed.includes(encodeURIComponent(value))
			) {
				scrubbed = scrubbed.replace(wholeWord(value, start), REDACTED_VALUE);
			}
		}
	}
	return scrubbed;
}

/**
 * `text` without the credentials `sent` holds, longest first. Text too costly
 * to scrub is replaced whole, keeping the HTTP `status` when there is one.
 * `piecesOnly` leaves out the values a URL read masks whole.
 */
export function scrubSentCredentials(
	text: string,
	sent: unknown,
	status?: number,
	piecesOnly = false,
): string {
	const withheld = `${WITHHELD}${status === undefined ? "" : ` (HTTP ${status})`}.`;
	try {
		const values = sentValues(sent);
		if (
			values?.anywhere.length === 0 &&
			values.after.length === 0 &&
			values.whole.length === 0
		) {
			return text;
		}
		if (!values || text.length > MAX_SCRUBBED_TEXT) return withheld;
		const { anywhere, asWords, after, whole, split } = values;
		const last = piecesOnly ? after : [...after, ...split];
		const scrub = (from: string) =>
			removeValues(removeValues(from, anywhere, asWords), last, []);
		const scrubbed = scrub(text);
		if (piecesOnly || whole.length === 0) return scrubbed;
		// What the removals above leave of each whole value, found in one pass.
		const left = scrub(whole.join("\0"))
			.split("\0")
			.filter((rest) => rest !== "" && rest !== REDACTED_VALUE);
		return removeValues(scrubbed, left, []);
	} catch {
		// A value that can't be spelled out, such as a lone surrogate.
		return withheld;
	}
}
