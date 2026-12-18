import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	isDotPathSegment,
	isInvalidPathSegment,
} from "../src/lib/path-segment.js";

// Coverage-guided fuzz target for the path segment guard in
// src/lib/path-segment.ts, which BaseService.encodePathSegment and the id
// schemas call before an id goes into a URL path. The input is a segment built
// from dots, percent-escapes (valid, truncated, double-encoded, in both cases),
// delimiters and arbitrary UTF-16, or raw text.
//
// The guard documents one thing: a value that the URL parser would treat as a
// "." or ".." segment, once percent-decoded a single time, is refused. So the
// oracle is a pattern written independently of the decode-then-compare code,
// and the WHATWG URL parser for what a segment turns into.
//
// Invariants:
//   - isDotPathSegment matches /^(?:\.|%2e){1,2}$/i exactly, so a doubly
//     encoded dot (%252e) is not a dot segment and a lone "%2" is not either.
//   - isInvalidPathSegment is exactly "" or a dot segment.
//   - A segment the guard lets through, once encoded with encodeURIComponent,
//     holds no "/", "?", "#" or "\", is not "." or "..", still isn't a dot
//     segment after one round of decoding, and round-trips: decoding it
//     returns the segment.
//   - Inside a path, that encoded segment stays one segment: the URL parser
//     returns the path as written, with no collapse and no extra "/".
//   - A refused segment is one the URL parser really would collapse (or an
//     empty one that would merge its neighbours), as a raw segment and
//     percent-escaped.

const DOT_SEGMENT_REFERENCE = /^(?:\.|%2e){1,2}$/i;

const PIECES = [
	".",
	"..",
	"%2e",
	"%2E",
	"%2e%2e",
	"%252e",
	"%25",
	"%2",
	"%",
	"%00",
	"%2f",
	"%5c",
	"/",
	"\\",
	"?",
	"#",
	";",
	" ",
	"\t",
	"\n",
	"a",
	"0",
	"é",
	"日",
	"😀",
	"\ud800",
	"\udfff",
];

function built(input: FuzzedDataProvider): string {
	const count = input.consumeIntegralInRange(0, 8);
	let out = "";
	for (let i = 0; i < count; i++) {
		out += PIECES[input.consumeIntegralInRange(0, PIECES.length - 1)] ?? "";
	}
	return out;
}

function decodeTolerant(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function pathnameOf(segment: string): string {
	return new URL(`http://host.test/a/b/${segment}/c`).pathname;
}

function check(segment: string): void {
	const dotted = isDotPathSegment(segment);
	assert.equal(
		dotted,
		DOT_SEGMENT_REFERENCE.test(segment),
		`dot verdict for ${JSON.stringify(segment)}`,
	);
	const invalid = isInvalidPathSegment(segment);
	assert.equal(invalid, segment === "" || dotted);

	if (invalid) {
		if (dotted) {
			// The parser really does rewrite it ("." is dropped, ".." climbs one
			// level), so refusing it is right.
			assert.equal(
				pathnameOf(segment),
				decodeTolerant(segment) === "." ? "/a/b/c" : "/a/c",
				`${JSON.stringify(segment)} is refused but does not collapse`,
			);
		}
		return;
	}

	// Lone surrogates make encodeURIComponent throw; no id holds one, and the
	// guard is not what rejects them.
	let encoded: string;
	try {
		encoded = encodeURIComponent(segment);
	} catch (error) {
		assert.ok(error instanceof URIError, "unexpected encode error");
		return;
	}
	assert.ok(!/[/?#\\]/.test(encoded), `delimiter in ${encoded}`);
	assert.ok(encoded !== "." && encoded !== "..", "encoded to a dot segment");
	assert.ok(
		!isDotPathSegment(encoded) &&
			!DOT_SEGMENT_REFERENCE.test(decodeTolerant(encoded)),
		`encoded ${encoded} is a dot segment`,
	);
	assert.equal(decodeURIComponent(encoded), segment, "did not round-trip");
	assert.equal(
		pathnameOf(encoded),
		`/a/b/${encoded}/c`,
		`segment ${JSON.stringify(segment)} was normalised`,
	);
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const mode = input.consumeIntegralInRange(0, 2);
	if (mode === 0) {
		check(built(input));
	} else if (mode === 1) {
		// Dots and escapes around a segment, where one more character turns a
		// dot segment into an ordinary one.
		const edge = [".", "..", "%2e", "%2E", ".%2e", "%2e."][
			input.consumeIntegralInRange(0, 5)
		];
		check(`${input.consumeString(2)}${edge}${input.consumeString(2)}`);
	} else {
		check(input.consumeRemainingAsString());
	}
}
