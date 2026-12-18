import assert from "node:assert/strict";
import { isIP } from "node:net";
import { FuzzedDataProvider } from "@jazzer.js/core";
import { EgressAllowlistDomainSchema } from "../src/schemas/contracts/egress-allowlist.contract.js";

// Coverage-guided fuzz target for EgressAllowlistDomainSchema in
// src/schemas/contracts/egress-allowlist.contract.ts, the check on the
// `domain` a caller sends to create or update an egress allowlist entry. The
// input is raw text, a domain built from hostname pieces (labels of 62 to 64
// characters, dots, a leading "*.", brackets, colons, white space, a scheme,
// a port, a path), or a value that is not a string.
//
// The contract, written out (the text is trimmed only for the host checks, and
// the length limits count the text as sent, in UTF-16 code units):
//   - The value is a string of 1 to 255 code units.
//   - After trimming, the host is accepted when it is an IP literal (IPv4, IPv6
//     as Node's isIP reads it, or IPv6 in brackets), or when it is a hostname.
//   - A hostname is the host with one leading "*." and one trailing "." taken
//     off, split on ".", where every label is 1 to 63 ASCII letters, digits or
//     hyphens that start and end with a letter or digit. An empty label (so
//     "", "a..b", "*.", "a.." and "*.*.a") is refused.
//   - Anything with a scheme, path, credentials or port has a ":" "/" "@" or
//     similar outside those two shapes, so it is refused, as is text with an
//     inner space or non-ASCII characters. Leading and trailing whitespace,
//     a trailing newline included, is trimmed before the checks.
//
// Invariants:
//   - safeParse never throws and never returns a thrown error, whatever the
//     value.
//   - It succeeds exactly when the contract above holds, and then returns the
//     value as sent (untrimmed, with its case kept).
//   - A value that is not a string never succeeds.

function isAlnum(code: number): boolean {
	return (
		(code >= 48 && code <= 57) ||
		(code >= 65 && code <= 90) ||
		(code >= 97 && code <= 122)
	);
}

function labelOk(label: string): boolean {
	if (label.length < 1 || label.length > 63) return false;
	for (let i = 0; i < label.length; i++) {
		const code = label.charCodeAt(i);
		const edge = i === 0 || i === label.length - 1;
		if (code === 45) {
			if (edge) return false;
		} else if (!isAlnum(code)) {
			return false;
		}
	}
	return true;
}

function expectAccepted(value: unknown): boolean {
	if (typeof value !== "string") return false;
	if (value.length < 1 || value.length > 255) return false;
	const host = value.trim();
	if (isIP(host) !== 0) return true;
	if (host.length > 2 && host[0] === "[" && host[host.length - 1] === "]") {
		if (isIP(host.slice(1, -1)) === 6) return true;
	}
	let name = host;
	if (name.startsWith("*.")) name = name.slice(2);
	if (name.endsWith(".")) name = name.slice(0, -1);
	return name.split(".").every(labelOk);
}

const PIECES = [
	"a",
	"A",
	"0",
	"-",
	"_",
	".",
	"..",
	"*",
	"*.",
	"example",
	"example.com",
	"EXAMPLE.COM",
	"xn--bcher-kva",
	"[",
	"]",
	":",
	"::",
	"::1",
	"1.2.3.4",
	"999.999.999.999",
	"[::1]",
	"fe80::1%eth0",
	" ",
	"\t",
	"\n",
	" ",
	"é",
	"https://",
	"/",
	"@",
	":8080",
	"?",
	"#",
	"%2e",
	"169.254.169.254",
];

function labelOfLength(input: FuzzedDataProvider): string {
	const length = input.consumeIntegralInRange(61, 65);
	return "a".repeat(length);
}

function build(input: FuzzedDataProvider): string {
	const count = input.consumeIntegralInRange(0, 12);
	let text = "";
	for (let i = 0; i < count; i++) {
		const pick = input.consumeIntegralInRange(0, PIECES.length + 1);
		if (pick === PIECES.length) {
			text += labelOfLength(input);
		} else if (pick === PIECES.length + 1) {
			text += "ab.".repeat(input.consumeIntegralInRange(80, 90));
		} else {
			text += PIECES[pick];
		}
	}
	return text;
}

function nonString(input: FuzzedDataProvider): unknown {
	const values: unknown[] = [
		undefined,
		null,
		0,
		1,
		true,
		[],
		["example.com"],
		{ domain: "example.com" },
		new String("example.com"),
		Symbol("domain"),
		10n,
	];
	return values[input.consumeIntegralInRange(0, values.length - 1)];
}

function check(value: unknown): void {
	const result = EgressAllowlistDomainSchema.safeParse(value);
	const expected = expectAccepted(value);
	assert.equal(
		result.success,
		expected,
		`wrong verdict for ${typeof value === "string" ? JSON.stringify(value) : typeof value}`,
	);
	if (result.success) assert.equal(result.data, value);
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const mode = input.consumeIntegralInRange(0, 2);
	if (mode === 0) {
		check(input.consumeRemainingAsString());
	} else if (mode === 1) {
		check(build(input));
	} else {
		check(nonString(input));
	}
}
