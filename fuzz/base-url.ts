import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import { resolveBaseUrlEnv } from "../src/lib/base-url.js";

// Coverage-guided fuzz target for resolveBaseUrlEnv in src/lib/base-url.ts, the
// one reader of PORTKEY_BASE_URL. A host such as the MCPB desktop extension
// passes an empty string for a blank optional field, and `new URL("")` throws
// at startup, so blank has to mean unset. The input is URL-like text with
// padding made of every kind of whitespace, or raw text.
//
// Invariants:
//   - Unset, empty, or made only of characters String.prototype.trim strips
//     (the ECMAScript WhiteSpace and LineTerminator sets) gives undefined.
//   - Any other value comes back exactly as set, byte for byte, padding
//     included. The function never trims what it returns.
//   - U+0085, U+200B and U+180E are not whitespace to JavaScript, so a value
//     made of them is not blank.
//   - The same environment gives the same answer on every call.
//
// process.env is set per run and put back afterwards. Non-ASCII text is built
// from code points, so the source stays plain ASCII.

const VARIABLE = "PORTKEY_BASE_URL";

function chars(...codes: number[]): string[] {
	return codes.map((code) => String.fromCharCode(code));
}

// ECMAScript WhiteSpace (tab, VT, FF, SP, NBSP, BOM, every Zs) and
// LineTerminator (LF, CR, LS, PS), listed out independently of trim().
const BLANK_CODES: readonly number[] = [
	0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002,
	0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028,
	0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];
const BLANK = new Set<number>(BLANK_CODES);

// Look like whitespace, are not: they must keep a value non-blank.
const NOT_BLANK_LOOKALIKES = chars(
	0x85,
	0x200b,
	0x180e,
	0x200c,
	0x200d,
	0x2060,
	0x00ad,
	0x2800,
	0x3164,
	0x1c,
	0x1f,
	0x00,
);

const BLANK_PADDING = chars(...BLANK_CODES);

const WORDS = [
	"https://api.portkey.ai/v1",
	"https://api.portkey.ai/v1/",
	"http://localhost:8787",
	"example.com",
	"//",
	"x",
	"0",
	"undefined",
	"null",
	"false",
	"https://h.example/p?q=1#f",
	`https://${String.fromCharCode(0xfc)}ber.example/${String.fromCharCode(0x65e5)}`,
];

const ALL_PADDING = [...BLANK_PADDING, ...NOT_BLANK_LOOKALIKES];

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

// An environment value is a NUL-free UTF-8 string, so keep lone surrogates and
// NUL out of what gets set; the assertion below proves the round trip.
function envSafe(text: string): string {
	const replacement = String.fromCharCode(0xfffd);
	let out = "";
	// Iterating by code point yields a lone surrogate as a one-unit string.
	for (const char of text) {
		const code = char.charCodeAt(0);
		if (code === 0) continue;
		out +=
			char.length === 1 && code >= 0xd800 && code <= 0xdfff
				? replacement
				: char;
	}
	return out;
}

function padding(input: FuzzedDataProvider, list: readonly string[]): string {
	const count = input.consumeIntegralInRange(0, 4);
	let out = "";
	for (let i = 0; i < count; i++) out += pick(list, input);
	return out;
}

function value(input: FuzzedDataProvider): string {
	const mode = input.consumeIntegralInRange(0, 4);
	if (mode === 0) return input.consumeRemainingAsString();
	if (mode === 1) {
		// Blank on purpose: only characters trim strips.
		return padding(input, BLANK_PADDING);
	}
	if (mode === 2) {
		// Looks blank, is not.
		return (
			padding(input, BLANK_PADDING) +
			pick(NOT_BLANK_LOOKALIKES, input) +
			padding(input, BLANK_PADDING)
		);
	}
	return (
		padding(input, ALL_PADDING) +
		pick(WORDS, input) +
		padding(input, ALL_PADDING)
	);
}

// Blank means every character is in the whitespace set, walked by code unit.
function refIsBlank(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		if (!BLANK.has(text.charCodeAt(i))) return false;
	}
	return true;
}

function setEnv(raw: string | undefined): void {
	if (raw === undefined) {
		delete process.env[VARIABLE];
	} else {
		process.env[VARIABLE] = raw;
	}
}

function check(raw: string | undefined): void {
	setEnv(raw);
	// The harness itself: the environment holds exactly what was set.
	assert.equal(process.env[VARIABLE], raw, "environment did not round-trip");

	const got = resolveBaseUrlEnv();
	if (raw === undefined || refIsBlank(raw)) {
		assert.equal(got, undefined, `blank ${JSON.stringify(raw)} was kept`);
	} else {
		assert.equal(got, raw, `value ${JSON.stringify(raw)} was changed`);
		assert.equal(got.length, raw.length);
	}
	// A blank verdict has to agree with trim, the function's own definition.
	if (raw !== undefined) {
		assert.equal(
			refIsBlank(raw),
			raw.trim() === "",
			`oracle and trim disagree on ${JSON.stringify(raw)}`,
		);
	}
	assert.equal(resolveBaseUrlEnv(), got, "not deterministic");
}

// Known-good cases, so a function that returned undefined for everything, or
// trimmed what it returns, would not pass.
const KNOWN_GOOD: readonly [string | undefined, string | undefined][] = [
	[undefined, undefined],
	["", undefined],
	["   ", undefined],
	[`${String.fromCharCode(0xa0)}${String.fromCharCode(0xfeff)}\n`, undefined],
	["https://api.portkey.ai/v1", "https://api.portkey.ai/v1"],
	[" https://api.portkey.ai/v1 ", " https://api.portkey.ai/v1 "],
	[String.fromCharCode(0x85), String.fromCharCode(0x85)],
	[String.fromCharCode(0x200b), String.fromCharCode(0x200b)],
	[String.fromCharCode(0x180e), String.fromCharCode(0x180e)],
];

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const saved = process.env[VARIABLE];
	try {
		for (const [goodRaw, goodWant] of KNOWN_GOOD) {
			setEnv(goodRaw);
			assert.equal(
				resolveBaseUrlEnv(),
				goodWant,
				`known case ${JSON.stringify(goodRaw)} failed`,
			);
		}
		const raw = envSafe(value(input));
		check(input.consumeBoolean() ? raw : undefined);
		check(raw);
	} finally {
		setEnv(saved);
	}
}
