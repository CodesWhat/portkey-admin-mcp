import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	ResponseBodyTooLargeError,
	readBoundedJson,
	readBoundedText,
} from "../src/lib/fetch.js";

// Coverage-guided fuzz target for readBoundedText and readBoundedJson in
// src/lib/fetch.ts, which read an upstream response body while counting the
// bytes that actually arrive and cancel the stream once the count passes the
// limit. The input is a byte payload (raw bytes with invalid UTF-8, text built
// from multibyte fragments and stray continuation bytes, JSON documents, and
// JSON cut at a random byte), a plan that splits it into 0 to 13 chunks of
// random size (empty chunks and 1 to 3 byte chunks included, so a chunk
// boundary often lands inside a multibyte character), and a limit from 0 to a
// little over twice the length, often exactly at, one under or one over it.
// The body is a Response over a pull-based ReadableStream that hands out one
// chunk per pull and counts pulls and cancels.
//
// Invariants:
//   - Total bytes at or under the limit: readBoundedText returns exactly
//     `new TextDecoder().decode` of the concatenated chunks, so where the
//     chunks split never changes the text. Every chunk was pulled and the
//     stream was not cancelled.
//   - Total bytes over the limit: it rejects with a ResponseBodyTooLargeError
//     whose limit is the limit passed in. The stream is cancelled once when
//     more chunks were still to come (a stream that already closed on its last
//     chunk has nothing left to cancel, and its cancel callback never runs),
//     and the reader never pulls more than one chunk past the one that went over.
//   - The reader lock is released either way, so response.body is not locked.
//   - A null body reads as "" with any limit (0 included), and readBoundedJson
//     of it throws a SyntaxError.
//   - readBoundedJson throws only a ResponseBodyTooLargeError (over the limit)
//     or a SyntaxError (the decoded text is not JSON). When it succeeds, the
//     value deep-equals JSON.parse of the decoded text.
//
// The target is async, so scripts/fuzz.mjs runs it without --sync. Non-ASCII
// text is built from code points, so the source stays plain ASCII.

const MAX_PAYLOAD = 1024;
const MAX_CHUNKS = 12;

function u(...codes: number[]): string {
	return String.fromCodePoint(...codes);
}

// Whole characters of every UTF-8 width, the BOM, the replacement character
// and a lone surrogate (which encodes as U+FFFD), then byte runs that are not
// valid UTF-8: a lead byte alone, a truncated sequence, a stray continuation
// byte, an overlong form, an encoded surrogate and a code point past U+10FFFF.
const FRAGMENTS: readonly Buffer[] = [
	Buffer.from("a"),
	Buffer.from("{"),
	Buffer.from('"'),
	Buffer.from(u(0xe9)),
	Buffer.from(u(0x65e5, 0x672c, 0x8a9e)),
	Buffer.from(u(0x1f600)),
	Buffer.from(u(0xfeff)),
	Buffer.from(u(0xfffd)),
	Buffer.from(u(0xd800)),
	Buffer.from(u(0x2028, 0x2029)),
	Buffer.from([0xc3]),
	Buffer.from([0xe6, 0x97]),
	Buffer.from([0xf0, 0x9f, 0x98]),
	Buffer.from([0x80]),
	Buffer.from([0xff]),
	Buffer.from([0xc0, 0x80]),
	Buffer.from([0xed, 0xa0, 0x80]),
	Buffer.from([0xf4, 0x90, 0x80, 0x80]),
	Buffer.from([0x00]),
];

const TEXTS = [
	"",
	"x",
	"hello",
	'q"b\\s',
	u(0xe9),
	u(0x65e5, 0x672c, 0x8a9e),
	u(0x1f600),
	u(0xd800),
	u(0x2028),
	"\n",
];

const KEYS = ["a", "b", "data", "__proto__", "constructor", "", u(0xe9)];

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

function json(input: FuzzedDataProvider, depth: number): Json {
	const kind = input.consumeIntegralInRange(0, depth <= 0 ? 4 : 7);
	switch (kind) {
		case 0:
			return null;
		case 1:
			return input.consumeBoolean();
		case 2:
			return input.consumeIntegralInRange(-1000, 1000);
		case 3:
			return input.consumeBoolean() ? 1.5e300 : -0;
		case 4:
			return pick(TEXTS, input);
		case 5:
		case 6: {
			const out: Json[] = [];
			const count = input.consumeIntegralInRange(0, 4);
			for (let i = 0; i < count; i++) out.push(json(input, depth - 1));
			return out;
		}
		default: {
			const out: { [key: string]: Json } = {};
			const count = input.consumeIntegralInRange(0, 4);
			for (let i = 0; i < count; i++) {
				// Written the way JSON.parse writes it, so "__proto__" is data.
				Object.defineProperty(out, pick(KEYS, input), {
					value: json(input, depth - 1),
					enumerable: true,
					writable: true,
					configurable: true,
				});
			}
			return out;
		}
	}
}

function payload(input: FuzzedDataProvider): Buffer {
	switch (input.consumeIntegralInRange(0, 3)) {
		case 0:
			return Buffer.from(
				input.consumeBytes(input.consumeIntegralInRange(0, MAX_PAYLOAD)),
			);
		case 1: {
			const parts: Buffer[] = [];
			const count = input.consumeIntegralInRange(0, 40);
			for (let i = 0; i < count; i++) parts.push(pick(FRAGMENTS, input));
			return Buffer.concat(parts);
		}
		default: {
			const text = JSON.stringify(json(input, 4));
			const bytes = Buffer.from(
				input.consumeIntegralInRange(0, 7) === 0 ? u(0xfeff) + text : text,
			);
			// Half the time the document is cut at a random byte, which can split
			// a multibyte character and leaves it invalid.
			return bytes.subarray(
				0,
				input.consumeIntegralInRange(0, 1) === 0
					? bytes.length
					: input.consumeIntegralInRange(0, bytes.length),
			);
		}
	}
}

function planChunks(input: FuzzedDataProvider, bytes: Buffer): Uint8Array[] {
	const count = input.consumeIntegralInRange(0, MAX_CHUNKS);
	const chunks: Uint8Array[] = [];
	let offset = 0;
	for (let i = 0; i < count; i++) {
		const remaining = bytes.length - offset;
		const size =
			i === count - 1 && input.consumeBoolean()
				? remaining
				: input.consumeIntegralInRange(
						0,
						input.consumeBoolean() ? Math.min(3, remaining) : remaining,
					);
		chunks.push(Uint8Array.from(bytes.subarray(offset, offset + size)));
		offset += size;
	}
	return chunks;
}

function pickLimit(input: FuzzedDataProvider, total: number): number {
	switch (input.consumeIntegralInRange(0, 5)) {
		case 0:
			return total;
		case 1:
			return Math.max(0, total - 1);
		case 2:
			return total + 1;
		case 3:
			return 0;
		default:
			return input.consumeIntegralInRange(0, 2 * total + 1);
	}
}

interface Probe {
	enqueued: number;
	cancelled: number;
}

// One chunk per pull, and the stream closes in the pull that hands out the
// last one, as a network body does once its final bytes are in. Enqueueing
// everything in start() would close the stream before the reader runs, and a
// closed stream never reaches the cancel callback.
function streamOf(
	chunks: readonly Uint8Array[],
	probe: Probe,
): ReadableStream<Uint8Array> {
	let next = 0;
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			if (next < chunks.length) {
				controller.enqueue(chunks[next] as Uint8Array);
				next += 1;
				probe.enqueued = next;
				if (next === chunks.length) controller.close();
			} else {
				controller.close();
			}
		},
		cancel() {
			probe.cancelled += 1;
		},
	});
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

async function settle<T>(run: () => Promise<T>): Promise<Outcome<T>> {
	try {
		return { ok: true, value: await run() };
	} catch (error) {
		return { ok: false, error };
	}
}

// Index of the first chunk that takes the running total past the limit, or -1.
function overflowIndex(chunks: readonly Uint8Array[], limit: number): number {
	let received = 0;
	for (let i = 0; i < chunks.length; i++) {
		received += (chunks[i] as Uint8Array).byteLength;
		if (received > limit) return i;
	}
	return -1;
}

function assertTooLarge(outcome: Outcome<unknown>, limit: number): void {
	assert.ok(!outcome.ok, "an oversized body was read");
	assert.ok(
		outcome.error instanceof ResponseBodyTooLargeError,
		`wrong error for an oversized body: ${String(outcome.error)}`,
	);
	assert.equal(outcome.error.limit, limit, "error carries the wrong limit");
}

function assertStreamUse(
	probe: Probe,
	response: Response,
	chunks: readonly Uint8Array[],
	over: number,
): void {
	assert.equal(response.body?.locked, false, "reader lock was not released");
	if (over === -1) {
		assert.equal(probe.cancelled, 0, "a body within the limit was cancelled");
		assert.equal(probe.enqueued, chunks.length, "a chunk was never pulled");
		return;
	}
	assert.ok(probe.cancelled <= 1, "stream was cancelled more than once");
	if (over < chunks.length - 1) {
		assert.equal(probe.cancelled, 1, "stream was not cancelled at the limit");
	}
	assert.ok(probe.enqueued <= over + 2, "kept pulling past the limit");
}

async function checkText(
	chunks: readonly Uint8Array[],
	decoded: string,
	limit: number,
): Promise<void> {
	const probe: Probe = { enqueued: 0, cancelled: 0 };
	const response = new Response(streamOf(chunks, probe));
	const outcome = await settle(() => readBoundedText(response, limit));
	const over = overflowIndex(chunks, limit);
	if (over === -1) {
		assert.ok(outcome.ok, "a body within the limit was rejected");
		assert.equal(outcome.value, decoded, "text differs from a one-shot decode");
	} else {
		assertTooLarge(outcome, limit);
	}
	assertStreamUse(probe, response, chunks, over);
}

async function checkJson(
	chunks: readonly Uint8Array[],
	decoded: string,
	limit: number,
): Promise<void> {
	const probe: Probe = { enqueued: 0, cancelled: 0 };
	const response = new Response(streamOf(chunks, probe));
	const outcome = await settle(() => readBoundedJson(response, limit));
	const over = overflowIndex(chunks, limit);
	if (over !== -1) {
		assertTooLarge(outcome, limit);
	} else {
		const expected = settleSync(() => JSON.parse(decoded));
		if (expected.ok) {
			assert.ok(outcome.ok, "valid JSON was rejected");
			assert.deepStrictEqual(outcome.value, expected.value);
		} else {
			assert.ok(!outcome.ok, "invalid JSON was accepted");
			assert.ok(
				outcome.error instanceof SyntaxError,
				`wrong error for invalid JSON: ${String(outcome.error)}`,
			);
		}
	}
	assertStreamUse(probe, response, chunks, over);
}

function settleSync<T>(run: () => T): Outcome<T> {
	try {
		return { ok: true, value: run() };
	} catch (error) {
		return { ok: false, error };
	}
}

async function checkNullBody(limit: number): Promise<void> {
	assert.equal(await readBoundedText(new Response(null), limit), "");
	assert.equal(
		await readBoundedText(new Response(null, { status: 204 }), 0),
		"",
	);
	const outcome = await settle(() =>
		readBoundedJson(new Response(null), limit),
	);
	assert.ok(!outcome.ok, "an empty body parsed as JSON");
	assert.ok(
		outcome.error instanceof SyntaxError,
		"empty body is not a SyntaxError",
	);
}

// A known-good body split inside a three-byte character, so a reader that
// decoded each chunk on its own, or ignored the limit, would not pass.
async function checkKnownGood(): Promise<void> {
	const bytes = Buffer.from(JSON.stringify({ k: u(0x65e5) }));
	const split = bytes.indexOf(0xe6) + 1;
	const chunks = [
		Uint8Array.from(bytes.subarray(0, split)),
		Uint8Array.from(bytes.subarray(split)),
	];
	const probe: Probe = { enqueued: 0, cancelled: 0 };
	assert.deepStrictEqual(
		await readBoundedJson(new Response(streamOf(chunks, probe)), bytes.length),
		{ k: u(0x65e5) },
	);
	const tooSmall = await settle(() =>
		readBoundedText(
			new Response(streamOf(chunks, { enqueued: 0, cancelled: 0 })),
			bytes.length - 1,
		),
	);
	assertTooLarge(tooSmall, bytes.length - 1);
}

export async function fuzz(data: Buffer): Promise<void> {
	const input = new FuzzedDataProvider(data);
	await checkKnownGood();
	const bytes = payload(input);
	const chunks = planChunks(input, bytes);
	const delivered = Buffer.concat(chunks);
	const decoded = new TextDecoder().decode(delivered);
	const limit = pickLimit(input, delivered.length);
	await checkText(chunks, decoded, limit);
	await checkJson(chunks, decoded, limit);
	await checkNullBody(limit);
}
