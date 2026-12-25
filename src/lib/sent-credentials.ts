import {
	decodePercent,
	isRedactedKey,
	urlSecrets,
} from "./credential-redaction.js";
import { REDACTED_VALUE, redactStringValues } from "./redact-values.js";

// Error text can repeat a credential from the request body with no name beside
// it, which the pattern scrubber in error-text-redaction.ts can't see. These
// are the exact values that were sent.

/** Bounds on the work. Past any of them the text is withheld, not half scrubbed. */
const MAX_SENT_NODES = 50_000;
const MAX_SENT_VALUES = 1000;
const MAX_SCRUBBED_TEXT = 64 * 1024;
/** A shorter value is removed only as a whole word, so `test` leaves `latest`. */
const WHOLE_WORD_BELOW = 8;

const WITHHELD =
	"The write failed. Its error text is withheld because there is too much to scrub from it safely.";

/**
 * Every string under a credential key or header map, plus the credentials
 * written inside any URL, raw and decoded. Undefined past the bounds.
 */
function sentValues(sent: unknown): string[] | undefined {
	const found = new Set<string>();
	const add = (value: string) => {
		if (value !== "") found.add(value);
	};
	const stack: Array<[value: unknown, key: string, secret: boolean]> = [
		[sent, "", false],
	];
	let nodes = 0;
	for (let item = stack.pop(); item; item = stack.pop()) {
		const [value, key, secret] = item;
		nodes += 1;
		if (nodes > MAX_SENT_NODES || found.size > MAX_SENT_VALUES) return;
		if (typeof value === "string") {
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
	return found.size > MAX_SENT_VALUES ? undefined : [...found];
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
