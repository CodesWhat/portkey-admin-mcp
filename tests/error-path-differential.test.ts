import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type PortkeyApiError, parseErrorResponse } from "../src/lib/fetch.js";
import { isInvalidPathSegment } from "../src/lib/path-segment.js";
import { BaseService } from "../src/services/base.service.js";

// Seeded corpus for two untrusted-input surfaces, in the style of the other
// differential tests (fixed-seed PRNG, no dependencies).
//
// 1. parseErrorResponse takes whatever an upstream error body contains. It must
//    always resolve and hand back the types PortkeyApiError promises.
// 2. encodePathSegment (isInvalidPathSegment + encodeURIComponent) feeds ids
//    into request paths. WHATWG URL is the oracle: an accepted segment must
//    stay exactly one path segment and decode back to the input, and dot
//    segments in any encoding must be rejected.

const SEED = 0x0f22_e220;
const ERROR_CORPUS_SIZE = 3000;
const SEGMENT_CORPUS_SIZE = 3000;

function mulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type Rng = () => number;
const pick = <T>(rng: Rng, items: readonly T[]): T =>
	items[Math.floor(rng() * items.length)] as T;
const int = (rng: Rng, max: number): number => Math.floor(rng() * max);

// ---------------------------------------------------------------------------
// Error bodies
// ---------------------------------------------------------------------------

const SMALL_LIMIT = 256;
const INFINITY_MARKER = "__INFINITY__";

type ErrorCase = {
	label: string;
	status: number;
	headers: Record<string, string>;
	bytes: Uint8Array<ArrayBuffer>;
	maxBytes?: number;
	// Set only for well-formed bodies where the exact result is known.
	expected?: Partial<PortkeyApiError>;
};

const encoder = new TextEncoder();
const STATUSES = [400, 401, 402, 403, 404, 408, 409, 422, 429, 500, 502, 503];

function wrongTyped(rng: Rng): unknown {
	return pick(rng, [
		0,
		42,
		-1,
		3.5,
		true,
		false,
		null,
		{},
		{ message: "inner" },
		[],
		["a", 1],
		[[]],
		INFINITY_MARKER,
		"",
	] as unknown[]);
}

function fieldValue(rng: Rng): unknown {
	return rng() < 0.45 ? `v${int(rng, 1000)}` : wrongTyped(rng);
}

function fieldsObject(rng: Rng): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const key of ["message", "slug", "code", "errorCode", "type"]) {
		if (rng() < 0.6) out[key] = fieldValue(rng);
	}
	return out;
}

function envelope(rng: Rng): unknown {
	const fields = fieldsObject(rng);
	const status =
		rng() < 0.5 ? undefined : rng() < 0.5 ? int(rng, 600) : wrongTyped(rng);
	const body: Record<string, unknown> = {};
	if (status !== undefined) body.status_code = status;
	switch (int(rng, 7)) {
		case 0:
			Object.assign(body, fields);
			break;
		case 1:
			body.error = fields;
			break;
		case 2:
			body.data = fields;
			break;
		case 3:
			body.error = fields;
			body.data = fieldsObject(rng);
			break;
		case 4:
			body.error = { error: fields, data: fields, ...fieldsObject(rng) };
			break;
		case 5:
			body.error = wrongTyped(rng);
			body.data = rng() < 0.5 ? fields : wrongTyped(rng);
			Object.assign(body, rng() < 0.5 ? fields : {});
			break;
		default:
			body.success = false;
			body.data = { data: { error: fields } };
	}
	return body;
}

function serialize(value: unknown): string {
	return JSON.stringify(value).replaceAll(`"${INFINITY_MARKER}"`, "1e999");
}

function invalidUtf8(rng: Rng): Uint8Array<ArrayBuffer> {
	const prefix = encoder.encode('{"message":"');
	const junk = Uint8Array.from(
		{ length: 1 + int(rng, 6) },
		() => pick(rng, [0x80, 0xbf, 0xc0, 0xc1, 0xf5, 0xff, 0xe2, 0xed]) as number,
	);
	const suffix = rng() < 0.5 ? encoder.encode('"}') : new Uint8Array(0);
	return Uint8Array.from([...prefix, ...junk, ...suffix]);
}

function buildErrorCase(rng: Rng): ErrorCase {
	const status = pick(rng, STATUSES);
	const kind = int(rng, 12);
	const contentType = pick(rng, [
		"application/json",
		"application/json; charset=utf-8",
		"text/plain",
		"text/html",
		"",
	]);
	const headers: Record<string, string> = contentType
		? { "content-type": contentType }
		: {};
	const make = (label: string, text: string, extra?: Partial<ErrorCase>) => ({
		label,
		status,
		headers,
		bytes: encoder.encode(text),
		...extra,
	});

	switch (kind) {
		case 0:
		case 1:
		case 2:
		case 3:
		case 4:
			return make("envelope", serialize(envelope(rng)));
		case 5:
			return make(
				"primitive-or-container",
				serialize(
					pick(rng, [
						null,
						true,
						false,
						0,
						7,
						-3.25,
						"just a string",
						"",
						[],
						[1, 2],
						[{ message: "in array" }],
						[null],
						{},
						{ error: null },
						{ data: null },
					] as unknown[]),
				),
			);
		case 6: {
			const full = serialize(envelope(rng));
			return make("truncated", full.slice(0, int(rng, full.length)));
		}
		case 7:
			return {
				label: "invalid-utf8",
				status,
				headers,
				bytes: invalidUtf8(rng),
			};
		case 8:
			return make("empty", "");
		case 9:
			return make(
				"oversized",
				serialize({
					message: "x".repeat(SMALL_LIMIT + 1 + int(rng, 512)),
					status_code: status,
				}),
				{ maxBytes: SMALL_LIMIT },
			);
		case 10:
			return make(
				"non-json-text",
				pick(rng, [
					"<html><body>Bad Gateway</body></html>",
					"upstream connect error",
					"{not json",
					"undefined",
					"NaN",
					"\u0000\u0001",
					"{'message':'single quotes'}",
				]),
			);
		default: {
			const message = `msg-${int(rng, 100000)}`;
			const code = `C${int(rng, 1000)}`;
			const slug = `slug_${int(rng, 1000)}`;
			const type = `type_${int(rng, 100)}`;
			const useCode = rng() < 0.5;
			const shape = int(rng, 3);
			const fields = {
				message,
				slug,
				type,
				...(useCode ? { code } : { errorCode: code }),
			};
			const body =
				shape === 0
					? { status_code: status, ...fields }
					: shape === 1
						? { status_code: status, error: fields }
						: { data: fields };
			return make("well-formed", JSON.stringify(body), {
				expected: { status_code: status, message, slug, type, code },
			});
		}
	}
}

function buildErrorCorpus(): ErrorCase[] {
	const rng = mulberry32(SEED);
	return Array.from({ length: ERROR_CORPUS_SIZE }, () => buildErrorCase(rng));
}

function describeCase(c: ErrorCase): string {
	return `${c.label} status=${c.status} headers=${JSON.stringify(c.headers)} body=${JSON.stringify(new TextDecoder().decode(c.bytes).slice(0, 160))}`;
}

function assertWellTyped(result: PortkeyApiError, context: string) {
	assert.equal(typeof result.message, "string", `message: ${context}`);
	assert.equal(typeof result.status_code, "number", `status_code: ${context}`);
	assert.ok(Number.isFinite(result.status_code), `finite status: ${context}`);
	for (const key of ["slug", "code", "type"] as const) {
		const value = result[key];
		assert.ok(
			value === undefined || typeof value === "string",
			`${key} is ${typeof value}: ${context}`,
		);
	}
}

describe("parseErrorResponse corpus", () => {
	const corpus = buildErrorCorpus();

	it("builds a varied corpus", () => {
		assert.equal(corpus.length, ERROR_CORPUS_SIZE);
		const labels = new Set(corpus.map((c) => c.label));
		for (const label of [
			"envelope",
			"primitive-or-container",
			"truncated",
			"invalid-utf8",
			"empty",
			"oversized",
			"non-json-text",
			"well-formed",
		]) {
			assert.ok(labels.has(label), `no ${label} cases`);
		}
		assert.ok(corpus.some((c) => c.headers["content-type"] === undefined));
	});

	it("always resolves with the types PortkeyApiError promises", async () => {
		for (const c of corpus) {
			const response = new Response(c.bytes, {
				status: c.status,
				headers: c.headers,
			});
			let result: PortkeyApiError;
			try {
				result = await parseErrorResponse(response, c.maxBytes);
			} catch (error) {
				assert.fail(`threw ${String(error)} for ${describeCase(c)}`);
			}
			assertWellTyped(result, describeCase(c));
			if (c.expected) {
				assert.deepEqual(result, c.expected, describeCase(c));
			}
			if (c.label === "oversized") {
				assert.equal(result.status_code, c.status, describeCase(c));
				assert.match(result.message, /byte limit/, describeCase(c));
			}
		}
	});

	it("falls back to the HTTP status when body fields are wrong-typed", async () => {
		const response = new Response(
			serialize({
				status_code: "500",
				error: { message: 42, code: { x: 1 }, slug: ["s"], type: true },
			}),
			{ status: 502 },
		);
		const result = await parseErrorResponse(response);
		assert.deepEqual(result, {
			status_code: 502,
			message: "HTTP error! status: 502",
			slug: undefined,
			code: undefined,
			type: undefined,
		});
	});

	it("falls back to the HTTP status when the upstream message is an empty string", async () => {
		const response = new Response(
			serialize({ error: { message: "", code: "E_EMPTY" } }),
			{ status: 503 },
		);
		const result = await parseErrorResponse(response);
		assert.equal(result.message, "HTTP error! status: 503 (E_EMPTY)");
		assert.equal(result.code, "E_EMPTY");
	});
});

// ---------------------------------------------------------------------------
// Path segments
// ---------------------------------------------------------------------------

class SegmentEncoder extends BaseService {
	encode(value: string): string {
		return this.encodePathSegment(value);
	}
}

const ATOMS = [
	".",
	"..",
	"...",
	"%2e",
	"%2E",
	"%2e%2E",
	"%2e%2e",
	".%2e",
	"%2e.",
	"%252e",
	"%252e%252e",
	"/",
	"\\",
	"%2f",
	"%2F",
	"%5c",
	"%5C",
	"?",
	"#",
	";",
	"%3f",
	"%23",
	"%00",
	"%",
	"%zz",
	"%e0%a4%a",
	" ",
	"\t",
	"\n",
	"\r",
	"\u0000",
	"\u001f",
	"\u007f",
	" ",
	"​",
	" ",
	"﻿",
	"é",
	"ß",
	"İ",
	"日本語",
	"😀",
	"‮",
	"．",
	"。",
	"／",
	"a",
	"abc",
	"id-123",
	"ws_01",
	":",
	"@",
	"&",
	"=",
	"+",
	"~",
	"*",
	"'",
	"(",
	")",
	"[",
	"]",
	"{",
	"}",
	"<",
	">",
	'"',
	"|",
	"^",
	"`",
	"$",
	"!",
	",",
];

function randomChar(rng: Rng): string {
	const roll = rng();
	if (roll < 0.5) return String.fromCharCode(int(rng, 0x80));
	if (roll < 0.85) return String.fromCharCode(0xa0 + int(rng, 0xd700 - 0xa0));
	if (roll < 0.95) return String.fromCodePoint(0x10000 + int(rng, 0xf0000));
	// Lone surrogate: encodeURIComponent refuses these.
	return String.fromCharCode(0xd800 + int(rng, 0x800));
}

function buildSegment(rng: Rng): string {
	switch (int(rng, 8)) {
		case 0:
			return pick(rng, ["", " ", "  ", "\t", "\n"]);
		case 1:
			return pick(rng, ATOMS);
		case 2: {
			const n = 1 + int(rng, 5);
			return Array.from({ length: n }, () => pick(rng, ATOMS)).join("");
		}
		case 3: {
			const n = 1 + int(rng, 12);
			return Array.from({ length: n }, () => randomChar(rng)).join("");
		}
		case 4: {
			// Dot-ish segments with padding or mixed encodings.
			const dots = pick(rng, [".", "..", "%2e", "%2E", ".%2e", "%2e."]);
			const dots2 = pick(rng, ["", ".", "%2e", "%2E"]);
			const pad = pick(rng, ["", " ", "/", "\\", "%00", "%2f", "a", "​"]);
			return rng() < 0.5 ? `${pad}${dots}${dots2}` : `${dots}${dots2}${pad}`;
		}
		case 5:
			return pick(rng, ATOMS).repeat(1 + int(rng, 200));
		case 6: {
			const n = 200 + int(rng, 2000);
			return Array.from({ length: n }, () =>
				rng() < 0.7 ? pick(rng, ATOMS) : randomChar(rng),
			).join("");
		}
		default:
			return `${pick(rng, ATOMS)}${pick(rng, ATOMS)}/${pick(rng, ATOMS)}`;
	}
}

function buildSegmentCorpus(): string[] {
	const rng = mulberry32(SEED ^ 0x5e61);
	const segments = [
		...ATOMS,
		...ATOMS.flatMap((a) => ATOMS.slice(0, 12).map((b) => `${a}${b}`)),
	];
	while (segments.length < SEGMENT_CORPUS_SIZE)
		segments.push(buildSegment(rng));
	return segments;
}

function decodesToDot(segment: string): boolean {
	let decoded = segment;
	try {
		decoded = decodeURIComponent(segment);
	} catch {
		// Malformed escapes can't form a dot segment.
	}
	return (
		decoded === "." || decoded === ".." || segment === "." || segment === ".."
	);
}

function hasLoneSurrogate(value: string): boolean {
	try {
		encodeURIComponent(value);
		return false;
	} catch {
		return true;
	}
}

describe("encodePathSegment corpus", () => {
	const corpus = buildSegmentCorpus();
	const service = new SegmentEncoder("test-key", "https://api.example.test");

	it("builds a varied corpus", () => {
		assert.ok(corpus.length >= SEGMENT_CORPUS_SIZE);
		assert.ok(corpus.some((s) => s === ""));
		assert.ok(corpus.some((s) => s.length > 1000));
		assert.ok(corpus.some(hasLoneSurrogate));
		assert.ok(corpus.some((s) => !isInvalidPathSegment(s)));
		assert.ok(corpus.some((s) => isInvalidPathSegment(s)));
	});

	it("rejects empty and dot segments in every encoding", () => {
		for (const segment of corpus) {
			if (segment === "" || decodesToDot(segment)) {
				assert.equal(
					isInvalidPathSegment(segment),
					true,
					`not flagged invalid: ${JSON.stringify(segment)}`,
				);
				assert.throws(
					() => service.encode(segment),
					/Invalid path segment/,
					`dot segment accepted: ${JSON.stringify(segment)}`,
				);
			}
		}
	});

	it("keeps every accepted segment as one path segment that round-trips", () => {
		let accepted = 0;
		for (const segment of corpus) {
			if (isInvalidPathSegment(segment)) continue;
			let encoded: string;
			try {
				encoded = service.encode(segment);
			} catch (error) {
				// The only allowed failure for an accepted segment is a lone
				// surrogate, which encodeURIComponent refuses outright.
				assert.ok(
					error instanceof URIError && hasLoneSurrogate(segment),
					`unexpected throw for ${JSON.stringify(segment)}: ${String(error)}`,
				);
				continue;
			}
			accepted += 1;
			const url = new URL(`https://api.example.test/v1/x/${encoded}/y`);
			const parts = url.pathname.split("/").slice(1);
			assert.equal(
				parts.length,
				4,
				`path split for ${JSON.stringify(segment)}: ${url.pathname}`,
			);
			assert.deepEqual(
				[parts[0], parts[1], parts[3]],
				["v1", "x", "y"],
				`neighbours changed for ${JSON.stringify(segment)}`,
			);
			assert.equal(
				decodeURIComponent(parts[2] as string),
				segment,
				`round-trip failed for ${JSON.stringify(segment)}`,
			);
			assert.equal(url.search, "", `query leaked: ${JSON.stringify(segment)}`);
			assert.equal(url.hash, "", `fragment leaked: ${JSON.stringify(segment)}`);
			assert.equal(url.host, "api.example.test");
		}
		assert.ok(accepted > SEGMENT_CORPUS_SIZE / 2, `only ${accepted} accepted`);
	});
});
