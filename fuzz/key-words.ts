import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import { isRedactedKey } from "../src/lib/credential-redaction.js";

// Coverage-guided fuzz target for how src/lib/credential-redaction.ts reads a
// key name: the word splitting behind `isRedactedKey`, which decides whether a
// key such as `accessToken`, `max_tokens` or `APIToken` holds a credential. The
// splitter breaks a name at a separator (underscore, hyphen, dot, whitespace),
// at a lower-case letter or digit followed by an upper-case letter (`accessToken`),
// and inside an upper-case run before a capitalised word (`APIToken` is `API`
// and `Token`). `isTokenCredential` then judges the words: `token`, or a joined
// word ending in `token`, is a credential unless a `max` or `min` word comes
// first or a limit, count, budget, endpoint, url, uri, type or id word follows.
//
// The fuzz input builds key names from the words the rule turns on (token
// spellings, max and min, the setting words, credential words, odd separators,
// non-ASCII letters) and from random runs, and sometimes a long upper-case run
// to keep the acronym split linear.
//
// Invariants:
//   - isRedactedKey agrees with a reference written out from scratch: a
//     character scan for the words (no regular expressions), a single search for
//     the first max or min word, and a substring test for the other credential
//     words.
//   - Keys built to the documented rule come out as documented: a name with a
//     `token` word and nothing around it is a credential, and the same name with
//     a max or min word before it, a setting word after it, or the plural
//     `tokens` is not.
//   - The answer doesn't change on a second call.

const SEPARATOR_CHARS: ReadonlySet<string> = new Set([
	"_",
	"-",
	".",
	" ",
	"\t",
	"\n",
	"\v",
	"\f",
	"\r",
	"\u{00a0}",
	"\u{1680}",
	"\u{2000}",
	"\u{2001}",
	"\u{2002}",
	"\u{2003}",
	"\u{2004}",
	"\u{2005}",
	"\u{2006}",
	"\u{2007}",
	"\u{2008}",
	"\u{2009}",
	"\u{200a}",
	"\u{2028}",
	"\u{2029}",
	"\u{202f}",
	"\u{205f}",
	"\u{3000}",
	"\u{feff}",
]);

// Separators the generator picks from, including whitespace the module counts
// as one and a zero-width space it does not.
const GENERATED_SEPARATORS = [
	"",
	"",
	"_",
	"-",
	".",
	" ",
	"\t",
	"\n",
	"__",
	"-_",
	"\u{00a0}",
	"\u{3000}",
	"\u{feff}",
	"\u{2028}",
	"\u{200b}",
] as const;

const TOKEN_PIECES = [
	"token",
	"Token",
	"TOKEN",
	"tOKEN",
	"accesstoken",
	"accessToken",
	"AccessToken",
	"ACCESSTOKEN",
	"refreshToken",
	"idtoken",
	"IDToken",
	"APIToken",
	"OAuthToken",
	"XMLHTTPToken",
	"xtoken",
	"Xtoken",
	"tokens",
	"Tokens",
	"TOKENS",
	"accessTokens",
] as const;
const LIMIT_PIECES = [
	"max",
	"Max",
	"MAX",
	"min",
	"Min",
	"MIN",
	"maximum",
	"maxx",
	"MaxTokens",
] as const;
const SETTING_PIECES = [
	"limit",
	"Limit",
	"LIMIT",
	"count",
	"Count",
	"budget",
	"endpoint",
	"url",
	"URL",
	"Url",
	"uri",
	"URI",
	"type",
	"Type",
	"id",
	"Id",
	"ID",
	"identifier",
] as const;
const CREDENTIAL_PIECES = [
	"secret",
	"Secret",
	"password",
	"passwd",
	"passphrase",
	"credential",
	"privatekey",
	"PrivateKey",
	"apikey",
	"APIKey",
	"accessKey",
	"authorization",
	"bearer",
	"cookie",
	"serviceAccountJson",
	"SERVICEACCOUNTJSON",
	"secretReferenceId",
	"SecretReferenceID",
	"secret_reference_id",
	"custom",
	"headers",
	"Headers",
	"customHeaders",
] as const;
const MISC_PIECES = [
	"a",
	"B",
	"AB",
	"ABC",
	"aB",
	"x",
	"X",
	"1",
	"42",
	"\u{00e9}",
	"\u{00c9}",
	"\u{200b}",
	"name",
	"Name",
	"VALUE",
	"host",
	"256",
] as const;
const RUN_CHARS = [..."abcxyzABCXYZ019_-. \t"];

// Words with no credential phrase in them, which a constructed key is made of.
const SAFE_WORDS = ["access", "refresh", "oauth", "id", "client", "user", "x"];
const SETTING_WORDS = [
	"limit",
	"count",
	"budget",
	"endpoint",
	"url",
	"uri",
	"type",
	"id",
];
const CREDENTIAL_PHRASES = [
	"secret",
	"password",
	"passwd",
	"passphrase",
	"credential",
	"privatekey",
	"apikey",
	"accesskey",
	"authorization",
	"bearer",
	"cookie",
	"serviceaccountjson",
];

// ---------------------------------------------------------------------------
// Reference: the rule written out from scratch, with no regular expressions and
// no code shared with the module.
// ---------------------------------------------------------------------------

function isUpper(char: string): boolean {
	return char >= "A" && char <= "Z";
}

function isLower(char: string): boolean {
	return char >= "a" && char <= "z";
}

function isDigit(char: string): boolean {
	return char >= "0" && char <= "9";
}

/** The words of a key, lower-cased, found by scanning it one character at a time. */
function referenceWords(key: string): string[] {
	const chars = [...key];
	const words: string[] = [];
	let current = "";
	for (let index = 0; index < chars.length; index += 1) {
		const char = chars[index] as string;
		if (SEPARATOR_CHARS.has(char)) {
			if (current !== "") words.push(current);
			current = "";
			continue;
		}
		if (current !== "") {
			const previous = chars[index - 1] as string;
			const next = chars[index + 1];
			// A lower-case letter or digit, then an upper-case letter.
			const camel = (isLower(previous) || isDigit(previous)) && isUpper(char);
			// An upper-case letter that starts a capitalised word after another
			// upper-case letter: the last capital of an acronym belongs to the word.
			const acronym =
				isUpper(previous) &&
				isUpper(char) &&
				next !== undefined &&
				isLower(next);
			if (camel || acronym) {
				words.push(current);
				current = "";
			}
		}
		current += char;
	}
	if (current !== "") words.push(current);
	return words.map((word) => word.toLowerCase());
}

function referenceTokenCredential(words: readonly string[]): boolean {
	const limit = words.findIndex((word) => word === "max" || word === "min");
	const end = limit === -1 ? words.length : limit;
	for (let index = 0; index < end; index += 1) {
		const word = words[index] as string;
		const namesToken =
			word === "token" || (word.length > 5 && word.endsWith("token"));
		if (!namesToken) continue;
		const next = words[index + 1];
		if (next === undefined || !SETTING_WORDS.includes(next)) return true;
	}
	return false;
}

function referenceRedactedKey(key: string): boolean {
	const squashed = [...key.toLowerCase()]
		.filter((char) => !SEPARATOR_CHARS.has(char))
		.join("");
	if (squashed === "customheaders" || squashed === "headers") return true;
	if (squashed === "secretreferenceid") return false;
	return (
		CREDENTIAL_PHRASES.some((phrase) => squashed.includes(phrase)) ||
		referenceTokenCredential(referenceWords(key))
	);
}

// ---------------------------------------------------------------------------
// Key generation
// ---------------------------------------------------------------------------

function pick<T>(input: FuzzedDataProvider, items: readonly T[]): T {
	return items[input.consumeIntegralInRange(0, items.length - 1)] as T;
}

function piece(input: FuzzedDataProvider): string {
	switch (input.consumeIntegralInRange(0, 15)) {
		case 0:
		case 1:
		case 2:
			return pick(input, TOKEN_PIECES);
		case 3:
		case 4:
			return pick(input, LIMIT_PIECES);
		case 5:
		case 6:
			return pick(input, SETTING_PIECES);
		case 7:
		case 8:
			return pick(input, CREDENTIAL_PIECES);
		case 9:
		case 10:
		case 11:
			return pick(input, MISC_PIECES);
		case 12:
		case 13: {
			let run = "";
			const length = input.consumeIntegralInRange(0, 8);
			for (let i = 0; i < length; i++) run += pick(input, RUN_CHARS);
			return run;
		}
		case 14:
			// A long upper-case run that ends in a capitalised word: the acronym
			// split has to stay linear in it.
			return `${"A".repeat(input.consumeIntegralInRange(1, 600))}${pick(input, ["a", "Token", "b", ""])}`;
		default:
			return `${pick(input, ["aA", "a1", "A1a"]).repeat(input.consumeIntegralInRange(1, 200))}${pick(input, ["Token", "", "token"])}`;
	}
}

function generatedKey(input: FuzzedDataProvider): string {
	const count = input.consumeIntegralInRange(1, 6);
	let key = "";
	for (let i = 0; i < count; i++) {
		key += piece(input);
		if (i < count - 1) key += pick(input, GENERATED_SEPARATORS);
	}
	return key;
}

function title(word: string): string {
	return word.charAt(0).toUpperCase() + word.slice(1);
}

/** Words as one key, in camel case or lower case joined by a separator. */
function render(input: FuzzedDataProvider, words: readonly string[]): string {
	if (input.consumeBoolean()) {
		return words
			.map((word, index) => (index === 0 ? word : title(word)))
			.join("");
	}
	return words.join(pick(input, ["_", "-", ".", " "]));
}

// Keys built to the documented rule, so the reference is not the only judge.
function checkConstructed(input: FuzzedDataProvider): void {
	const lead = Array.from({ length: input.consumeIntegralInRange(0, 3) }, () =>
		pick(input, SAFE_WORDS),
	);
	const tail = pick(input, ["", "value", "x"]);
	const trail = tail === "" ? [] : [tail];

	const credential = render(input, [...lead, "token", ...trail]);
	assert.equal(
		isRedactedKey(credential),
		true,
		`token key not redacted: ${JSON.stringify(credential)}`,
	);

	const afterLimit = render(input, [
		...lead,
		pick(input, ["max", "min"]),
		"token",
		...trail,
	]);
	assert.equal(
		isRedactedKey(afterLimit),
		false,
		`max or min token key redacted: ${JSON.stringify(afterLimit)}`,
	);

	const beforeSetting = render(input, [
		...lead,
		"token",
		pick(input, SETTING_WORDS),
	]);
	assert.equal(
		isRedactedKey(beforeSetting),
		false,
		`token setting key redacted: ${JSON.stringify(beforeSetting)}`,
	);

	const plural = render(input, [...lead, "tokens", ...trail]);
	assert.equal(
		isRedactedKey(plural),
		false,
		`plural tokens key redacted: ${JSON.stringify(plural)}`,
	);

	// An upper-case run in front of `Token` is its own word, so the key still
	// names a token.
	const acronym = `${pick(input, ["Q", "QW", "QWXZ", "ZXQWXZ"])}Token`;
	assert.equal(
		isRedactedKey(acronym),
		true,
		`acronym token key not redacted: ${JSON.stringify(acronym)}`,
	);
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	if (input.consumeBoolean()) checkConstructed(input);

	const key = generatedKey(input);
	const actual = isRedactedKey(key);
	assert.equal(
		actual,
		referenceRedactedKey(key),
		`isRedactedKey disagrees with the reference on ${JSON.stringify(key.length > 200 ? `${key.slice(0, 200)}...` : key)} (words ${JSON.stringify(referenceWords(key).slice(0, 12))})`,
	);
	assert.equal(isRedactedKey(key), actual, "isRedactedKey changed on a repeat");
}
