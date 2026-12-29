import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	redactErrorText,
	redactNamedCredentials,
} from "../src/lib/error-text-redaction.js";
import { assertNoSecretWindows } from "./lib/secret-windows.js";

// Coverage-guided fuzz target for src/lib/error-text-redaction.ts
// (redactErrorText). The fuzz input plants a random credential-like secret,
// 20 to 40 alphanumeric characters, after a random credential name
// (api_key, apiKey, password, secret, x-api-key, Authorization with an
// optional Basic, Bearer or Digest scheme) in one of four forms: `name=value`,
// `name: value`, a JSON pair, or the password of URL userinfo, whose scheme can
// be one that isn't standard (`my_db://`, `_https://`, `9://`). It can also sit
// where the first pass skips over it: after a harmless name such as `detail:`,
// in the query of an `https:` URL, inside a quoted message, after `%3D` in a
// URL percent-encoded inside another, or on either side of the `@` in
// `detail: password://a@b`, where the name reads as a URL scheme. The planted
// text sits inside random surrounding text.
//
// Some runs instead plant a sent secret that itself holds `://` or `@`, and
// pass a `scrubExact` that removes it, as a failed write does.
//
// Invariants:
//   - No planted secret survives, in any form, and no 8-character window of
//     one does either (a window the surrounding text already holds is skipped).
//   - The output is never longer than the input plus 10 characters for each
//     `:`, `=`, `@`, `%3D` and `%40` and each `bearer` in it. Each mask replaces
//     a match that holds or follows one of those, and adds at most the marker's
//     length.
//   - It never throws, on a planted text or on arbitrary text.
//   - A second pass over a planted text changes nothing.
//   - No 8-character window of a sent secret survives.
//   - Text from an alphabet with no `=`, `:` or `@` and no `bearer` comes back
//     unchanged.
//
// The surrounding text is lower-case, so it can't repeat a secret, which
// always holds an upper-case letter and a digit.

const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
// Surrounding text: lower-case words, spaces and punctuation that is not part
// of any credential form. It may hold quotes, brackets and separators other
// than `=`, `:` and `@`.
const PLAIN = "abcdefghijklmnopqrstuvwxyz      .,;-_/\n\"'{}[]()&?#<>!";
// Text that should come back unchanged. No `=`, `:` or `@`.
const NEUTRAL =
	"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;-_/\n\"'{}[]()&?#<>!";
const NAMES = [
	"api_key",
	"apiKey",
	"api-key",
	"password",
	"secret",
	"x-api-key",
	"Authorization",
];
const SCHEMES = ["", "Basic ", "Bearer ", "Digest "];
const HOSTS = ["host.example", "10.0.0.1", "example.com:8080", "h"];
const HARMLESS_NAMES = ["detail", "note", "error", "url", "https", "message"];
const PROTOCOLS = [
	"https",
	"http",
	"postgres",
	"ws",
	"ftp",
	"my_db",
	"_https",
	"9",
];
// What a sent secret can hold between two random halves.
const SENT_JOINS = ["://", "@", "_5://", "@x://"];
const QUERY_NAMES = [
	"api_key",
	"apiKey",
	"password",
	"secret",
	"x-api-key",
	"access_token",
	"sig",
	"code",
];
const MARKER_LENGTH = "[REDACTED]".length;

function pick<T>(input: FuzzedDataProvider, items: readonly T[]): T {
	return items[input.consumeIntegralInRange(0, items.length - 1)] as T;
}

function text(
	input: FuzzedDataProvider,
	alphabet: string,
	max: number,
): string {
	const length = input.consumeIntegralInRange(0, max);
	let out = "";
	for (let i = 0; i < length; i++) {
		out += alphabet.charAt(
			input.consumeIntegralInRange(0, alphabet.length - 1),
		);
	}
	return out;
}

function secret(input: FuzzedDataProvider): string {
	const length = input.consumeIntegralInRange(18, 38);
	let out = "Z9";
	for (let i = 0; i < length; i++) {
		out += ALNUM.charAt(input.consumeIntegralInRange(0, ALNUM.length - 1));
	}
	return out;
}

function spelled(input: FuzzedDataProvider, name: string): string {
	switch (input.consumeIntegralInRange(0, 2)) {
		case 0:
			return name;
		case 1:
			return name.toUpperCase();
		default:
			return name.toLowerCase();
	}
}

function planted(input: FuzzedDataProvider, value: string): string {
	const form = input.consumeIntegralInRange(0, 9);
	const scheme = pick(input, SCHEMES);
	const name = spelled(input, pick(input, NAMES));
	switch (form) {
		case 0:
			return `${name}=${scheme}${value}`;
		case 1:
			return `${name}: ${scheme}${value}`;
		case 2:
			return `${name} : ${scheme}${value}`;
		case 3: {
			const quote = input.consumeBoolean() ? '"' : "'";
			return `${quote}${name}${quote}:${input.consumeBoolean() ? " " : ""}${quote}${scheme}${value}${quote}`;
		}
		case 4: {
			const harmless = pick(input, HARMLESS_NAMES);
			const separator = pick(input, [": ", "=", ":"]);
			return `${harmless}${separator}${name}=${scheme}${value}`;
		}
		case 5: {
			const query = pick(input, QUERY_NAMES);
			const first = input.consumeBoolean() ? "page=2&" : "";
			return `https://${pick(input, HOSTS)}/x?${first}${query}=${value}`;
		}
		case 6: {
			const harmless = pick(input, HARMLESS_NAMES);
			const quote = input.consumeBoolean() ? '"' : "'";
			const separator = input.consumeBoolean() ? "=" : ": ";
			return `${harmless}=${quote}bad ${name}${separator}${scheme}${value}${quote}`;
		}
		case 7: {
			const query = pick(input, QUERY_NAMES);
			const host = pick(input, HOSTS);
			const first = input.consumeBoolean() ? "page%3D2%26" : "";
			const rest = input.consumeBoolean() ? "%26page%3D2" : "";
			return `next=https%3A%2F%2F${host}%2Fx%3F${first}${query}%3D${value}${rest}`;
		}
		case 8: {
			const user = text(input, ALNUM, 8) || "u";
			const proto = pick(input, PROTOCOLS);
			return `${proto}://${user}:${value}@${pick(input, HOSTS)}/x`;
		}
		default: {
			const harmless = pick(input, HARMLESS_NAMES);
			const separator = pick(input, [": ", "=", ":"]);
			const [user, host] = input.consumeBoolean()
				? [value, pick(input, HOSTS)]
				: [text(input, ALNUM, 8) || "u", value];
			return `${harmless}${separator}${name}://${user}@${host}`;
		}
	}
}

/**
 * A sent secret where an upstream might repeat it. One that holds `://` never
 * has `@host` after it: the first pass reads `abc://def@host` as a URL whatever
 * `abc` is, and masks only `def`.
 */
function echoed(input: FuzzedDataProvider, sent: string): string {
	const harmless = pick(input, HARMLESS_NAMES);
	const name = spelled(input, pick(input, NAMES));
	const proto = pick(input, PROTOCOLS);
	switch (input.consumeIntegralInRange(0, 5)) {
		case 0:
			return sent;
		case 1:
			return `${harmless}: ${sent}`;
		case 2:
			return `${name}=${sent}`;
		case 3:
			return `${proto}://${sent}`;
		case 4: {
			const host = sent.includes("://") ? "" : `@${pick(input, HOSTS)}/x`;
			return `${proto}://u:${sent}${host}`;
		}
		default:
			return `${harmless}: ${name}://${sent}`;
	}
}

function overheadAllowance(source: string): number {
	let marks = 0;
	for (const ch of source) {
		if (ch === ":" || ch === "=" || ch === "@") marks++;
	}
	const lowered = source.toLowerCase();
	for (const mark of ["bearer", "%3d", "%40"]) {
		marks += lowered.split(mark).length - 1;
	}
	return marks * MARKER_LENGTH;
}

function assertBounded(source: string, out: string): void {
	assert.ok(
		out.length <= source.length + overheadAllowance(source),
		`output grew from ${source.length} to ${out.length}`,
	);
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const mode = input.consumeIntegralInRange(0, 3);

	if (mode === 0) {
		const source = text(input, NEUTRAL, 120);
		const out = redactErrorText(source);
		assertBounded(source, out);
		if (!/bearer/i.test(source)) {
			assert.equal(out, source, "credential-free text changed");
		}
		return;
	}

	if (mode === 1) {
		const source = input.consumeRemainingAsString();
		assertBounded(source, redactErrorText(source));
		return;
	}

	if (mode === 2) {
		const sent = `${secret(input)}${pick(input, SENT_JOINS)}${secret(input)}`;
		// As a failed write does, also remove what the pattern scrubber makes of it.
		const scrub = (same: string) =>
			same
				.replaceAll(sent, "[REDACTED]")
				.replaceAll(redactNamedCredentials(sent), "[REDACTED]");
		const source = `${text(input, PLAIN, 60)} ${echoed(input, sent)} ${text(input, PLAIN, 60)}`;
		const out = redactErrorText(source, scrub);
		assertNoSecretWindows(out, [sent], source, "a sent secret");
		assert.equal(
			redactErrorText(out, scrub),
			out,
			"a second pass changed the text",
		);
		return;
	}

	const value = secret(input);
	const before = text(input, PLAIN, 60);
	const after = text(input, PLAIN, 60);
	const middle = input.consumeBoolean() ? ` ${text(input, PLAIN, 30)} ` : " ";
	const secondValue = input.consumeBoolean() ? secret(input) : "";
	const second = secondValue ? planted(input, secondValue) : "";
	const source = `${before} ${planted(input, value)}${middle}${second} ${after}`;
	const out = redactErrorText(source);
	assertNoSecretWindows(
		out,
		[value, secondValue].filter((s) => s !== ""),
		source,
		"error text",
	);
	assertBounded(source, out);
	assert.equal(redactErrorText(out), out, "a second pass changed the text");
}
