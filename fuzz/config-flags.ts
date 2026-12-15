import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	parseCallerKeysFlag,
	parseStrictBooleanFlag,
} from "../src/lib/config.js";
import { parseReadOnlyMode, parseToolMode } from "../src/lib/mcp-server.js";

// Coverage-guided fuzz target for the strict environment flag parsers:
// parseStrictBooleanFlag and parseReadOnlyMode (PORTKEY_READ_ONLY) in
// src/lib/config.ts and src/lib/mcp-server.ts, parseCallerKeysFlag
// (PORTKEY_CALLER_KEYS) and parseToolMode (PORTKEY_TOOL_MODE). The input is a
// documented word in a random case with padding (ASCII and Unicode whitespace)
// and, often, one stray character, or it is raw text. These flags guard
// security posture (read-only, per-caller keys), so a typo has to stop startup
// and never quietly turn something on or off.
//
// Invariants:
//   - Unset, empty or whitespace-only is the default: off, off, off, "full".
//   - Exactly true/false/1/0 (any case, trimmed) are accepted by the boolean
//     flags, and they give the value the word names.
//   - parseCallerKeysFlag also accepts "required" (any case, trimmed) and
//     nothing else beyond the boolean words.
//   - parseToolMode accepts only "full" and "discover" (any case, trimmed).
//   - Anything else throws an Error whose message names the variable and the
//     trimmed value, and never anything but an Error.
//   - Padding of any kind JavaScript calls whitespace changes nothing.

// Code points written as numbers so the source holds no invisible characters.
function chars(...codes: number[]): string[] {
	return codes.map((code) => String.fromCharCode(code));
}

const WORDS = [
	"true",
	"false",
	"1",
	"0",
	"required",
	"full",
	"discover",
	"yes",
	"no",
	"on",
	"off",
	"2",
	"-1",
	"00",
	"01",
	"truee",
	"tru",
	"requir",
	"discovery",
	"fulls",
	`fal${String.fromCharCode(0x17f)}e`,
	...chars(0x17f, 0x212a, 0xff11),
	"",
];

const PADDING = [
	"",
	" ",
	"\t",
	"\n",
	"\r",
	"\v",
	"\f",
	// NBSP, EM space, LS, ideographic space, BOM: all whitespace to trim.
	...chars(0xa0, 0x2003, 0x2028, 0x3000, 0xfeff),
	// Not whitespace to String.prototype.trim, so they must survive and reject.
	...chars(0x85, 0x200b, 0x180e),
	"\x00",
];

const STRAY = [
	"\x00",
	",",
	"'",
	'"',
	"=",
	";",
	"-",
	"+",
	".",
	...chars(0xe9, 0x65e5, 0xd83d),
];

// Same set String.prototype.trim and \s cover, written out independently.
function refTrim(value: string): string {
	return value.replace(/^\s+|\s+$/g, "");
}

function randomCase(word: string, input: FuzzedDataProvider): string {
	let out = "";
	for (const char of word) {
		out += input.consumeBoolean() ? char.toUpperCase() : char.toLowerCase();
	}
	return out;
}

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

function value(input: FuzzedDataProvider): string {
	const mode = input.consumeIntegralInRange(0, 3);
	if (mode === 0) {
		return input.consumeRemainingAsString();
	}
	let word = randomCase(pick(WORDS, input), input);
	if (mode === 3) {
		const at = input.consumeIntegralInRange(0, word.length);
		word = `${word.slice(0, at)}${pick(STRAY, input)}${word.slice(at)}`;
	}
	const left = input.consumeIntegralInRange(0, 3);
	const right = input.consumeIntegralInRange(0, 3);
	let out = "";
	for (let i = 0; i < left; i++) out += pick(PADDING, input);
	out += word;
	for (let i = 0; i < right; i++) out += pick(PADDING, input);
	return out;
}

type Expected<T> = { ok: true; value: T } | { ok: false };

function expectedBoolean(raw: string): Expected<boolean> {
	const word = refTrim(raw).toLowerCase();
	if (word === "") return { ok: true, value: false };
	if (word === "true" || word === "1") return { ok: true, value: true };
	if (word === "false" || word === "0") return { ok: true, value: false };
	return { ok: false };
}

function expectedCallerKeys(raw: string): Expected<boolean | "required"> {
	if (refTrim(raw).toLowerCase() === "required") {
		return { ok: true, value: "required" };
	}
	return expectedBoolean(raw);
}

function expectedToolMode(raw: string): Expected<"full" | "discover"> {
	const word = refTrim(raw).toLowerCase();
	if (word === "") return { ok: true, value: "full" };
	if (word === "full" || word === "discover") {
		return { ok: true, value: word };
	}
	return { ok: false };
}

function tryParse<T>(call: () => T): Expected<T> {
	try {
		return { ok: true, value: call() };
	} catch {
		return { ok: false };
	}
}

function run<T>(
	label: string,
	raw: string,
	expected: Expected<T>,
	call: () => T,
	variable: string,
): void {
	let result: T | undefined;
	let thrown: unknown;
	try {
		result = call();
	} catch (error) {
		thrown = error;
	}
	if (expected.ok) {
		assert.equal(
			thrown,
			undefined,
			`${label} threw on ${JSON.stringify(raw)}: ${String(thrown)}`,
		);
		assert.equal(result, expected.value, `${label} ${JSON.stringify(raw)}`);
		return;
	}
	assert.ok(
		thrown instanceof Error,
		`${label} accepted ${JSON.stringify(raw)} as ${String(result)}`,
	);
	const message = thrown.message;
	assert.ok(
		message.startsWith(`Invalid ${variable} value: `),
		`${label} wrong error: ${message}`,
	);
	assert.ok(
		message.includes(refTrim(raw)),
		`${label} error does not carry the value: ${message}`,
	);
}

function checkAll(raw: string): void {
	const boolean = expectedBoolean(raw);
	run(
		"strict",
		raw,
		boolean,
		() => parseStrictBooleanFlag("PORTKEY_X", raw),
		"PORTKEY_X",
	);
	run(
		"read-only",
		raw,
		boolean,
		() => parseReadOnlyMode(raw),
		"PORTKEY_READ_ONLY",
	);
	run(
		"caller-keys",
		raw,
		expectedCallerKeys(raw),
		() => parseCallerKeysFlag(raw),
		"PORTKEY_CALLER_KEYS",
	);
	run(
		"tool-mode",
		raw,
		expectedToolMode(raw),
		() => parseToolMode(raw),
		"PORTKEY_TOOL_MODE",
	);
	// Whitespace that trim removes never changes the verdict.
	const original = tryParse(() => parseCallerKeysFlag(raw));
	for (const pad of [" ", "\t\n", chars(0xa0, 0xfeff).join("")]) {
		const padded = tryParse(() => parseCallerKeysFlag(`${pad}${raw}${pad}`));
		assert.equal(
			padded.ok,
			original.ok,
			`padding changed caller-keys for ${JSON.stringify(raw)}`,
		);
		if (original.ok && padded.ok) {
			assert.equal(padded.value, original.value);
		}
	}
}

// Known-good words, so a parser that threw on everything would not pass.
const KNOWN_GOOD: readonly [string, boolean | "required"][] = [
	["true", true],
	[" TRUE ", true],
	["1", true],
	["false", false],
	["\t0\n", false],
	["required", "required"],
	[`  ReQuIrEd${String.fromCharCode(0xa0)}`, "required"],
];

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	// An explicit undefined falls through to the env default, so clear it.
	delete process.env.PORTKEY_CALLER_KEYS;
	delete process.env.PORTKEY_READ_ONLY;
	delete process.env.PORTKEY_TOOL_MODE;
	const [good, want] = pick(KNOWN_GOOD, input);
	assert.equal(parseCallerKeysFlag(good), want, `rejected ${good}`);
	assert.equal(parseToolMode(" Discover "), "discover");
	assert.equal(parseToolMode(""), "full");
	assert.equal(parseCallerKeysFlag(undefined), false);
	assert.equal(parseReadOnlyMode(undefined), false);
	assert.equal(parseStrictBooleanFlag("PORTKEY_X", undefined), false);
	checkAll(value(input));
}
