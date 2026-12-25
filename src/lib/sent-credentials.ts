import {
	decodePercent,
	isRedactedKey,
	urlSecrets,
} from "./credential-redaction.js";
import { redactErrorText } from "./error-text-redaction.js";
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

// The word that says how a credential is sent, which an upstream often leaves off.
const AUTH_SCHEME =
	/^\s*(?:Bearer|Basic|Token|Digest|Negotiate|ApiKey)\s+(?=\S)(.+)$/i;
// Where the pattern scrubber can stop inside a value: outside the class its
// Bearer rule takes, which covers every delimiter of its name=value rule.
const SCRUBBER_STOP = /[^A-Za-z0-9._~+/=-]/;

const WITHHELD =
	"The write failed. Its error text is withheld because there is too much to scrub from it safely.";

/** A text, and what the pattern scrubber makes of it when that differs. */
function* asEchoed(text: string): Generator<string> {
	yield text;
	const scrubbed = redactErrorText(text);
	if (scrubbed !== text) yield scrubbed;
}

/**
 * The ways upstream text can spell a sent secret: whole, without its auth
 * scheme, and from each point where the pattern scrubber, which has already run
 * over that text, can have cut it.
 */
function* spellings(secret: string): Generator<string> {
	yield* asEchoed(secret);
	const bare = AUTH_SCHEME.exec(secret)?.[1];
	if (bare) yield* asEchoed(bare);
	for (const stop of secret.matchAll(new RegExp(SCRUBBER_STOP, "g"))) {
		const start = stop.index + 1;
		if (secret.length - start < SHORTEST_TAIL) return;
		// A tail that starts on another stop is covered by the next one.
		if (SCRUBBER_STOP.test(secret.charAt(start))) continue;
		yield* asEchoed(secret.slice(start));
	}
}

/**
 * Every string and number under a credential key or header map, plus the
 * credentials written inside any URL, raw and decoded, each in all its
 * spellings. Undefined past the bounds.
 */
function sentValues(sent: unknown): string[] | undefined {
	const found = new Set<string>();
	let chars = 0;
	let over = false;
	const add = (secret: string) => {
		if (secret === "" || found.has(secret)) return;
		for (const spelling of spellings(secret)) {
			chars += spelling.length;
			if (found.size > MAX_SENT_VALUES || chars > MAX_SENT_CHARS) {
				over = true;
				return;
			}
			found.add(spelling);
		}
	};
	const stack: Array<[value: unknown, key: string, secret: boolean]> = [
		[sent, "", false],
	];
	let nodes = 0;
	for (let item = stack.pop(); item; item = stack.pop()) {
		const [value, key, secret] = item;
		nodes += 1;
		if (nodes > MAX_SENT_NODES || over) return;
		if (typeof value === "number") {
			if (secret) add(String(value));
		} else if (typeof value === "string") {
			if (secret) add(value);
			for (const part of urlSecrets(value, key)) {
				add(part);
				add(decodePercent(part));
			}
		} else if (value && typeof value === "object") {
			for (const [name, inner] of Object.entries(value)) {
				stack.push([
					inner,
					Array.isArray(value) ? key : name,
					secret || isRedactedKey(name),
				]);
			}
		}
	}
	return over || found.size > MAX_SENT_VALUES ? undefined : [...found];
}

function wholeWord(value: string): RegExp {
	const spellings = [value, encodeURIComponent(value)]
		.map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join("|");
	return new RegExp(
		`(?<![\\p{L}\\p{N}_])(?:${spellings})(?![\\p{L}\\p{N}_])`,
		"gu",
	);
}

/** `text` without the credentials `sent` holds, longest first. */
export function scrubSentCredentials(text: string, sent: unknown): string {
	try {
		const values = sentValues(sent);
		if (values?.length === 0) return text;
		if (!values || text.length > MAX_SCRUBBED_TEXT) return WITHHELD;
		values.sort((a, b) => b.length - a.length);
		let scrubbed = redactStringValues(
			text,
			values.filter((value) => value.length >= WHOLE_WORD_BELOW),
		);
		for (const value of values) {
			if (value.length < WHOLE_WORD_BELOW) {
				scrubbed = scrubbed.replace(wholeWord(value), REDACTED_VALUE);
			}
		}
		return scrubbed;
	} catch {
		// A value that can't be spelled out, such as a lone surrogate.
		return WITHHELD;
	}
}
