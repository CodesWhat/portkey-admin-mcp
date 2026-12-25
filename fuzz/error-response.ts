import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import { redactErrorText } from "../src/lib/error-text-redaction.js";
import {
	DEFAULT_MAX_UPSTREAM_BODY_BYTES,
	FetchError,
	MAX_UPSTREAM_BODY_BYTES_ENV,
	type PortkeyApiError,
	parseErrorResponse,
} from "../src/lib/fetch.js";
import { redactStringValues } from "../src/lib/redact-values.js";
import { BaseService } from "../src/services/base.service.js";

// Coverage-guided fuzz target for parseErrorResponse in src/lib/fetch.ts, which
// turns an untrusted upstream error body into a PortkeyApiError, and for the
// one caller that uses it (BaseService.executeRequest in
// src/services/base.service.ts), which scrubs the operator's API key out of the
// result before it becomes a FetchError, a log line and a tool result.
//
// The input is a status (300 to 599), a content-type header, a 32-character
// "key" that is planted in the body in its raw, percent-encoded, lowercase
// percent-encoded and JSON-escaped spellings, and a body. The body is built
// five ways: an error-shaped JSON tree (message, error, errors, detail,
// details, data, status_code, code, errorCode, slug and type at any depth,
// with wrong-typed values, nested envelopes and the key planted in any string),
// the raw fuzz bytes, a mix of non-JSON text fragments, JSON with invalid
// UTF-8 inside its strings, and very deep or very long documents. A BOM
// sometimes leads it and it is sometimes cut at a random byte. It is split into
// 1 to 6 chunks and read under a byte limit that is tiny, exactly the body, one
// under it, or the default. The response is also built with a stream that
// errors part way, a null body, a body already read and a body already locked.
//
// Invariants:
//   - parseErrorResponse never rejects. It does not read the content-type, so a
//     body labelled text/html or charset=latin1 is still read as UTF-8 JSON.
//   - The result is exactly what an independent model of the documented rules
//     gives: the error, then data, then the top level is searched for the
//     fields (so `"error": false` stops the search and `"error": null` does
//     not); only strings count; a non-empty string error is the message unless
//     the top level has a message, and is searched at the top level, so a
//     string detail is the message when neither is set; errorCode wins over
//     code; an empty message falls back to "HTTP error! status: N" with the code in brackets; the
//     message then has credential-looking name=value text masked (redactErrorText); a
//     finite top-level status_code wins over the HTTP status; a body over the
//     limit, a body that is not JSON and a body that cannot be read each give
//     the HTTP status and a fixed message that never carries a byte of the
//     body.
//   - message is a non-empty string, and every string field is bounded by the
//     body it came from (at most min(body, limit) characters, plus the fixed
//     fallback text).
//   - The same input read twice, in different chunks and under a different
//     content-type, gives the same result.
//   - parseErrorResponse itself does not scrub the key, and says nothing about
//     it, so the echo is not asserted there. The caller does promise it: the
//     FetchError a request raises has the parsed result with the key replaced
//     in message (before the scrub looks inside skipped values), slug, code and
//     type, none of the four spellings survives in
//     any of them, and error.message matches response.message.
//
// The target is async, so scripts/fuzz.mjs runs it without --sync. The request
// logs to stderr, so lines that start with the logger's JSON prefix are dropped
// here and nothing else is. Non-ASCII text is built from character codes, so
// the source stays plain ASCII.

const MAX_CHUNKS = 6;

const writeStderr = process.stderr.write.bind(process.stderr) as (
	...args: unknown[]
) => boolean;
process.stderr.write = ((chunk: unknown, ...rest: unknown[]) =>
	typeof chunk === "string" && chunk.startsWith('{"timestamp":')
		? true
		: writeStderr(chunk, ...rest)) as typeof process.stderr.write;

function u(...codes: number[]): string {
	return String.fromCharCode(...codes);
}

const KEY_CHARS = [
	..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
	..."-_.~!*'()%+/=@:\"\\ &?#",
	u(0xe9),
	u(0x65e5),
];

const CONTENT_TYPES = [
	"application/json",
	"application/json; charset=utf-8",
	"application/problem+json",
	"text/html",
	"text/plain; charset=latin1",
	"application/octet-stream",
	"application/x-www-form-urlencoded",
	"",
	"json",
	"text/html; charset=bogus",
];

const STATUSES = [
	300, 301, 304, 400, 401, 402, 403, 404, 408, 409, 413, 422, 429, 500, 502,
	503, 504, 599,
];

const TEXTS = [
	"",
	" ",
	"x",
	"rate limited",
	"Unauthorized",
	"invalid_api_key",
	"E_VALIDATION",
	"HTTP error! status: 500",
	"line\nbreak",
	'q"b\\s',
	u(0xe9),
	u(0x65e5, 0x672c, 0x8a9e),
	u(0xd83d, 0xde00),
	u(0xd800),
	u(0x2028, 0x2029),
	"__proto__",
];

const FIELD_KEYS = [
	"message",
	"message",
	"error",
	"errors",
	"detail",
	"details",
	"data",
	"status_code",
	"code",
	"errorCode",
	"slug",
	"type",
	"title",
	"reason",
	"success",
	"__proto__",
	"constructor",
	"",
];

const NUMBERS = [0, -1, 1.5, 404, 429, 500, 1e308, 2 ** 53, 99999];

const TEXT_FRAGMENTS = [
	"<html><body>",
	"502 Bad Gateway",
	"</body></html>",
	"Unauthorized",
	"error:",
	"{",
	"}",
	'"message":',
	'{"message":"',
	"\n",
	"\r\n",
	"null",
	"true",
	"[",
	"]",
	u(0xe9),
	u(0x65e5),
];

// Whole characters, then byte runs that are not valid UTF-8: a lead byte alone,
// a truncated sequence, a stray continuation byte, an overlong form, an encoded
// surrogate and a code point past U+10FFFF.
const BAD_BYTES: readonly number[][] = [
	[0xc3],
	[0xe6, 0x97],
	[0xf0, 0x9f, 0x98],
	[0x80],
	[0xff],
	[0xc0, 0x80],
	[0xed, 0xa0, 0x80],
	[0xf4, 0x90, 0x80, 0x80],
	[0x00],
];

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

interface Plan {
	chunks: Uint8Array[];
	failAt?: number;
}

type Shape = "chunks" | "stream-error" | "null-body" | "consumed" | "locked";

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

function consumeKey(input: FuzzedDataProvider): string {
	const raw = input.consumeBytes(Math.min(32, input.remainingBytes >> 1));
	let key = "";
	for (let i = 0; i < 32; i++) {
		key += KEY_CHARS[((raw[i] ?? i * 7) + i) % KEY_CHARS.length];
	}
	return key;
}

function spellings(key: string): string[] {
	const out = [key, JSON.stringify(key).slice(1, -1)];
	const encoded = encodeURIComponent(key);
	out.push(encoded);
	out.push(encoded.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase()));
	return out;
}

class Planter {
	readonly all: string[];
	constructor(
		readonly key: string,
		private readonly input: FuzzedDataProvider,
	) {
		this.all = spellings(key);
	}

	text(): string {
		switch (this.input.consumeIntegralInRange(0, 6)) {
			case 0:
				return pick(this.all, this.input);
			case 1:
				return `${pick(TEXTS, this.input)}${pick(this.all, this.input)}${pick(TEXTS, this.input)}`;
			case 2:
				return `Bearer ${pick(this.all, this.input)}`;
			case 3:
				return `https://api.example.com/v1/x?key=${pick(this.all, this.input)}`;
			case 4:
				return this.input.consumeString(
					this.input.consumeIntegralInRange(0, 20),
				);
			default:
				return pick(TEXTS, this.input);
		}
	}
}

// An own property written the way JSON.parse writes it, so "__proto__" is data.
function set(target: { [key: string]: Json }, key: string, value: Json): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

function value(input: FuzzedDataProvider, plant: Planter, depth: number): Json {
	const kind = input.consumeIntegralInRange(0, depth <= 0 ? 5 : 9);
	switch (kind) {
		case 0:
			return null;
		case 1:
			return input.consumeBoolean();
		case 2:
			return pick(NUMBERS, input);
		case 3:
		case 4:
		case 5:
			return plant.text();
		case 6:
		case 7: {
			const out: Json[] = [];
			const count = input.consumeIntegralInRange(0, 3);
			for (let i = 0; i < count; i++) out.push(value(input, plant, depth - 1));
			return out;
		}
		default:
			return fields(input, plant, depth - 1);
	}
}

function fields(
	input: FuzzedDataProvider,
	plant: Planter,
	depth: number,
): { [key: string]: Json } {
	const out: { [key: string]: Json } = {};
	const count = input.consumeIntegralInRange(0, 6);
	for (let i = 0; i < count; i++) {
		set(out, pick(FIELD_KEYS, input), value(input, plant, depth));
	}
	return out;
}

// An error body as an upstream writes it: the fields under error, data or the
// top level, with noise beside them.
function errorBody(input: FuzzedDataProvider, plant: Planter): Json {
	if (input.consumeIntegralInRange(0, 5) === 0) {
		return value(input, plant, 4);
	}
	const inner = fields(input, plant, 2);
	const wrapper = pick([null, "error", "data", "error", "detail"], input);
	if (wrapper === null) {
		if (input.consumeBoolean()) set(inner, "status_code", pick(NUMBERS, input));
		return inner;
	}
	const outer = fields(input, plant, 1);
	set(outer, wrapper, inner);
	if (input.consumeBoolean()) set(outer, "status_code", pick(NUMBERS, input));
	return outer;
}

function invalidUtf8Json(input: FuzzedDataProvider, plant: Planter): Buffer {
	const parts: Buffer[] = [Buffer.from('{"message":"')];
	const count = input.consumeIntegralInRange(0, 8);
	for (let i = 0; i < count; i++) {
		parts.push(
			input.consumeBoolean()
				? Buffer.from(plant.text().replace(/["\\]/g, ""))
				: Buffer.from(pick(BAD_BYTES, input)),
		);
	}
	parts.push(Buffer.from('","code":"c"}'));
	return Buffer.concat(parts);
}

const NESTINGS: readonly [string, string][] = [
	['{"error":', "}"],
	['{"data":', "}"],
	["[", "]"],
	['{"a":[', "]}"],
];

function deepOrHuge(input: FuzzedDataProvider, plant: Planter): Buffer {
	if (input.consumeBoolean()) {
		const [open, close] = pick(NESTINGS, input);
		const depth = input.consumeIntegralInRange(1, 3000);
		const leaf = `{"message":${JSON.stringify(plant.text())}}`;
		const closing = input.consumeIntegralInRange(0, 3) === 0 ? "" : close;
		return Buffer.from(open.repeat(depth) + leaf + closing.repeat(depth));
	}
	const size = input.consumeIntegralInRange(1, 60000);
	if (input.consumeBoolean()) {
		return Buffer.from(
			`{"message":${JSON.stringify(pick(TEXTS, input).repeat(size >> 2 || 1))}}`,
		);
	}
	let out = "{";
	for (let i = 0; i < (size >> 4) + 1; i++) out += `"k${i}":${i},`;
	return Buffer.from(`${out}"error":{"message":"after many keys"}}`);
}

function bodyBytes(input: FuzzedDataProvider, plant: Planter): Buffer {
	let bytes: Buffer;
	switch (input.consumeIntegralInRange(0, 5)) {
		case 0:
			bytes = Buffer.from(JSON.stringify(errorBody(input, plant)) ?? "null");
			break;
		case 1: {
			const parts: string[] = [];
			const count = input.consumeIntegralInRange(0, 12);
			for (let i = 0; i < count; i++) {
				parts.push(
					input.consumeBoolean() ? pick(TEXT_FRAGMENTS, input) : plant.text(),
				);
			}
			bytes = Buffer.from(parts.join(""));
			break;
		}
		case 2:
		case 5:
			bytes = Buffer.from(input.consumeRemainingAsBytes());
			break;
		case 3:
			bytes = invalidUtf8Json(input, plant);
			break;
		default:
			bytes = deepOrHuge(input, plant);
	}
	if (input.consumeIntegralInRange(0, 7) === 0) {
		bytes = Buffer.concat([Buffer.from(u(0xfeff)), bytes]);
	}
	if (input.consumeIntegralInRange(0, 5) === 0) {
		bytes = bytes.subarray(0, input.consumeIntegralInRange(0, bytes.length));
	}
	return bytes;
}

function planChunks(input: FuzzedDataProvider, bytes: Buffer): Uint8Array[] {
	const count = input.consumeIntegralInRange(1, MAX_CHUNKS);
	const cuts: number[] = [];
	for (let i = 0; i < count - 1; i++) {
		cuts.push(input.consumeIntegralInRange(0, bytes.length));
	}
	cuts.sort((a, b) => a - b);
	const chunks: Uint8Array[] = [];
	let from = 0;
	for (const cut of [...cuts, bytes.length]) {
		chunks.push(Uint8Array.from(bytes.subarray(from, cut)));
		from = cut;
	}
	return chunks;
}

function streamOf(plan: Plan): ReadableStream<Uint8Array> {
	let next = 0;
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			if (next === plan.failAt) {
				controller.error(new Error("upstream stream failed"));
				return;
			}
			if (next < plan.chunks.length) {
				controller.enqueue(plan.chunks[next] as Uint8Array);
				next += 1;
				if (next === plan.chunks.length) controller.close();
			} else {
				controller.close();
			}
		},
	});
}

async function buildResponse(
	shape: Shape,
	status: number,
	plan: Plan,
	contentType: string,
): Promise<Response> {
	const headers =
		contentType === "" ? undefined : { "content-type": contentType };
	if (shape === "null-body") return new Response(null, { status, headers });
	const response = new Response(streamOf(plan), { status, headers });
	if (shape === "consumed") {
		await response.arrayBuffer().catch(() => undefined);
	} else if (shape === "locked") {
		response.body?.getReader();
	}
	return response;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function generic(status: number): PortkeyApiError {
	return { status_code: status, message: `HTTP error! status: ${status}` };
}

function tooLarge(status: number, maxBytes: number): PortkeyApiError {
	return {
		status_code: status,
		message: `HTTP error! status: ${status} (error body over the ${maxBytes}-byte limit)`,
	};
}

// The documented rules, written again from the comments on parseErrorResponse
// and PortkeyApiError rather than copied from the function.
function fromText(
	status: number,
	text: string,
	scrubExact?: (text: string) => string,
): PortkeyApiError {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return generic(status);
	}
	const top = isRecord(parsed) ? parsed : {};
	const errorText = str(top.error);
	const scope = errorText ? top : (top.error ?? top.data ?? top);
	const err = isRecord(scope) ? scope : {};
	const code = str(err.errorCode) ?? str(err.code);
	const reported = top.status_code;
	return {
		status_code:
			typeof reported === "number" && Number.isFinite(reported)
				? reported
				: status,
		message: redactErrorText(
			str(err.message) ||
				errorText ||
				str(err.detail) ||
				`HTTP error! status: ${status}${code ? ` (${code})` : ""}`,
			scrubExact,
		),
		slug: str(err.slug),
		code,
		type: str(err.type),
	};
}

function expectedError(
	status: number,
	shape: Shape,
	plan: Plan,
	maxBytes: number,
	scrubExact?: (text: string) => string,
): PortkeyApiError {
	if (shape !== "chunks" && shape !== "stream-error") return generic(status);
	const read = plan.failAt ?? plan.chunks.length;
	let received = 0;
	for (let i = 0; i < read; i++) {
		received += (plan.chunks[i] as Uint8Array).byteLength;
		if (received > maxBytes) return tooLarge(status, maxBytes);
	}
	if (plan.failAt !== undefined) return generic(status);
	const text = new TextDecoder().decode(Buffer.concat(plan.chunks));
	return fromText(status, text, scrubExact);
}

function plain(error: PortkeyApiError): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(error).filter(([, field]) => field !== undefined),
	);
}

const STRING_FIELDS = ["message", "slug", "code", "type"] as const;

function assertContract(
	result: PortkeyApiError,
	bodyLength: number,
	maxBytes: number,
): void {
	assert.equal(typeof result.message, "string", "message is not a string");
	assert.ok(result.message.length > 0, "message is empty");
	assert.ok(Number.isFinite(result.status_code), "status_code is not finite");
	// The message scrub can grow a short `key=x` to `key=[REDACTED]`, which is
	// under three times its length.
	const bound = 3 * Math.min(bodyLength, maxBytes) + 96;
	for (const name of STRING_FIELDS) {
		const field = result[name];
		assert.ok(
			field === undefined || typeof field === "string",
			`${name} is ${typeof field}`,
		);
		assert.ok(
			field === undefined || field.length <= bound,
			`${name} is ${field?.length} characters for a ${bodyLength}-byte body`,
		);
	}
}

class Probe extends BaseService {
	call(): Promise<unknown> {
		return this.get<unknown>("/probe");
	}
}

let nextResponse: (() => Promise<Response>) | undefined;
globalThis.fetch = (async () => {
	assert.ok(nextResponse, "fetch ran with no response planned");
	return nextResponse();
}) as typeof fetch;

async function checkCaller(
	key: string,
	status: number,
	expected: PortkeyApiError,
	build: () => Promise<Response>,
	maxBytes: number | undefined,
): Promise<void> {
	if (maxBytes === undefined) {
		delete process.env[MAX_UPSTREAM_BODY_BYTES_ENV];
	} else {
		process.env[MAX_UPSTREAM_BODY_BYTES_ENV] = String(maxBytes);
	}
	nextResponse = build;
	let caught: unknown;
	try {
		await new Probe(key).call();
	} catch (error) {
		caught = error;
	} finally {
		nextResponse = undefined;
		delete process.env[MAX_UPSTREAM_BODY_BYTES_ENV];
	}
	assert.ok(caught instanceof FetchError, `request did not fail: ${caught}`);
	assert.equal(caught.status, status, "FetchError carries the wrong status");
	const response = caught.response as PortkeyApiError;

	const scrub = (text: string): string => redactStringValues(text, [key]);
	const scrubbed: PortkeyApiError = {
		...expected,
		message: scrub(expected.message),
		...(expected.slug === undefined ? {} : { slug: scrub(expected.slug) }),
		...(expected.code === undefined ? {} : { code: scrub(expected.code) }),
		...(expected.type === undefined ? {} : { type: scrub(expected.type) }),
	};
	assert.deepStrictEqual(plain(response), plain(scrubbed));
	assert.equal(caught.message, response.message);
	for (const spelling of spellings(key)) {
		for (const name of STRING_FIELDS) {
			assert.ok(
				!(response[name] ?? "").includes(spelling),
				`the API key survived in ${name}`,
			);
		}
		assert.ok(!caught.message.includes(spelling), "the API key is in message");
	}
}

// A body the function has to read, so one that returned only the fallback could
// not pass.
async function checkKnownGood(): Promise<void> {
	const result = await parseErrorResponse(
		new Response(
			JSON.stringify({
				status_code: 429,
				error: { message: "slow down", slug: "s", code: "c", type: "t" },
			}),
			{ status: 500 },
		),
	);
	assert.deepStrictEqual(result, {
		status_code: 429,
		message: "slow down",
		slug: "s",
		code: "c",
		type: "t",
	});
}

let verified: Promise<void> | undefined;

export async function fuzz(data: Buffer): Promise<void> {
	verified ??= checkKnownGood();
	await verified;
	const input = new FuzzedDataProvider(data);
	const key = consumeKey(input);
	const plant = new Planter(key, input);

	const shape: Shape = pick(
		[
			"chunks",
			"chunks",
			"chunks",
			"chunks",
			"stream-error",
			"null-body",
			"consumed",
			"locked",
		] as const,
		input,
	);
	let status = pick(STATUSES, input);
	if (status === 304 && shape !== "null-body") status = 400;
	const contentType = pick(CONTENT_TYPES, input);
	const mode = input.consumeIntegralInRange(0, 5);
	const bytes = bodyBytes(input, plant);
	const chunks = planChunks(input, bytes);
	const plan: Plan = { chunks };
	if (shape === "stream-error") {
		plan.failAt =
			chunks.length === 0
				? 0
				: input.consumeIntegralInRange(0, chunks.length - 1);
	}

	const total = Math.max(1, bytes.length);
	let maxBytes: number | undefined;
	if (mode === 0) maxBytes = input.consumeIntegralInRange(1, total + 8);
	else if (mode === 1) maxBytes = total;
	else if (mode === 2) maxBytes = Math.max(1, bytes.length - 1);
	const limit = maxBytes ?? DEFAULT_MAX_UPSTREAM_BODY_BYTES;

	const build = (): Promise<Response> =>
		buildResponse(shape, status, plan, contentType);
	const parse = async (response: Response): Promise<PortkeyApiError> =>
		maxBytes === undefined
			? parseErrorResponse(response)
			: parseErrorResponse(response, maxBytes);

	let result: PortkeyApiError;
	try {
		result = await parse(await build());
	} catch (error) {
		assert.fail(`parseErrorResponse rejected: ${String(error)}`);
	}
	assertContract(result, bytes.length, limit);
	const expected = expectedError(status, shape, plan, limit);
	assert.deepStrictEqual(plain(result), plain(expected));

	// The same body in one chunk under another content-type, read again.
	const again = await parse(
		await buildResponse(
			shape,
			status,
			shape === "stream-error" ? plan : { chunks: [Uint8Array.from(bytes)] },
			pick(CONTENT_TYPES, input),
		),
	);
	assert.deepStrictEqual(again, result, "result changed with the chunking");

	// The caller removes its key between the two passes of the message scrub.
	const asCalled = expectedError(status, shape, plan, limit, (text) =>
		redactStringValues(text, [key]),
	);
	await checkCaller(key, status, asCalled, build, maxBytes);
}
