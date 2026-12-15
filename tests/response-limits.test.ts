import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import {
	assertByteLimitsConfigured,
	DEFAULT_MAX_TOOL_RESULT_BYTES,
	DEFAULT_MAX_UPSTREAM_BODY_BYTES,
	FetchError,
	fetchWithTimeout,
	getMaxToolResultBytes,
	getMaxUpstreamBodyBytes,
	parseErrorResponse,
	ResponseBodyTooLargeError,
	readBoundedJson,
	readBoundedText,
	resolveByteLimit,
} from "../src/lib/fetch.js";
import { omitLogBodies } from "../src/lib/log-bodies.js";
import { createMcpServer } from "../src/lib/mcp-server.js";
import { BaseService } from "../src/services/base.service.js";
import type { LogDetail } from "../src/services/logging.service.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

beforeEach(() => {
	process.env.PORTKEY_API_KEY = "test-key-response-limits";
	delete process.env.PORTKEY_BASE_URL;
	delete process.env.PORTKEY_MAX_UPSTREAM_BODY_BYTES;
	delete process.env.PORTKEY_MAX_TOOL_RESULT_BYTES;
});

afterEach(() => {
	globalThis.fetch = ORIGINAL_FETCH;
	process.env = { ...ORIGINAL_ENV };
});

function streamOf(chunks: Uint8Array[], onCancel?: () => void): Response {
	let index = 0;
	return new Response(
		new ReadableStream<Uint8Array>({
			pull(controller) {
				const chunk = chunks[index++];
				if (chunk) controller.enqueue(chunk);
				else controller.close();
			},
			cancel() {
				onCancel?.();
			},
		}),
	);
}

describe("readBoundedText", () => {
	it("accepts a body of exactly the limit and rejects one byte more", async () => {
		const exact = new Response("a".repeat(100));
		assert.equal((await readBoundedText(exact, 100)).length, 100);

		await assert.rejects(
			readBoundedText(new Response("a".repeat(101)), 100),
			(error: unknown) =>
				error instanceof ResponseBodyTooLargeError && error.limit === 100,
		);
	});

	it("counts bytes, not characters, for multibyte content", async () => {
		const fiveE = "é".repeat(5); // 10 bytes
		assert.equal(await readBoundedText(new Response(fiveE), 10), fiveE);
		await assert.rejects(
			readBoundedText(new Response(fiveE), 9),
			ResponseBodyTooLargeError,
		);

		const emoji = "\u{1F600}".repeat(3); // 12 bytes
		assert.equal(await readBoundedText(new Response(emoji), 12), emoji);
		await assert.rejects(
			readBoundedText(new Response(emoji), 11),
			ResponseBodyTooLargeError,
		);
	});

	it("decodes a multibyte character split across chunks", async () => {
		const bytes = new TextEncoder().encode("éé");
		const response = streamOf([bytes.slice(0, 1), bytes.slice(1)]);
		assert.equal(await readBoundedText(response, 4), "éé");
	});

	it("ignores a Content-Length that understates the body", async () => {
		const response = new Response("a".repeat(500), {
			headers: { "content-length": "5" },
		});
		await assert.rejects(
			readBoundedText(response, 100),
			ResponseBodyTooLargeError,
		);
	});

	it("ignores a Content-Length that overstates the body", async () => {
		const response = new Response("ok", {
			headers: { "content-length": "999999999" },
		});
		assert.equal(await readBoundedText(response, 100), "ok");
	});

	it("cancels the stream as soon as the limit is passed", async () => {
		let cancelled = false;
		let pulled = 0;
		const response = new Response(
			new ReadableStream<Uint8Array>({
				pull(controller) {
					pulled += 1;
					controller.enqueue(new Uint8Array(40));
				},
				cancel() {
					cancelled = true;
				},
			}),
		);
		await assert.rejects(
			readBoundedText(response, 100),
			ResponseBodyTooLargeError,
		);
		assert.equal(cancelled, true);
		assert.ok(pulled < 10, `read ${pulled} chunks from an endless body`);
	});

	it("still rejects when the deadline fires while the body is streaming", async () => {
		globalThis.fetch = (async (
			_url: string | URL | Request,
			init?: RequestInit,
		) =>
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("{"));
						// The deadline can already have fired on a loaded machine, and
						// a listener added after abort never runs.
						if (init?.signal?.aborted) {
							controller.error(init.signal.reason);
							return;
						}
						init?.signal?.addEventListener("abort", () =>
							controller.error(init.signal?.reason),
						);
					},
				}),
			)) as typeof globalThis.fetch;

		const response = await fetchWithTimeout("https://api.example.com/x", {
			timeout: 30,
		});
		await assert.rejects(readBoundedText(response, 1000));
	});

	it("parses JSON and keeps response.json() failure semantics", async () => {
		assert.deepEqual(await readBoundedJson(new Response('{"a":1}'), 100), {
			a: 1,
		});
		await assert.rejects(readBoundedJson(new Response(""), 100), SyntaxError);
	});

	it("still reports the size error when cancelling the stream fails", async () => {
		const response = new Response(
			new ReadableStream<Uint8Array>({
				pull(controller) {
					controller.enqueue(new Uint8Array(40));
				},
				cancel() {
					throw new Error("cancel failed");
				},
			}),
		);
		await assert.rejects(
			readBoundedText(response, 100),
			ResponseBodyTooLargeError,
		);
	});

	it("releases the reader lock after a read, whether it passes or fails", async () => {
		const ok = new Response("hello");
		await readBoundedText(ok, 100);
		assert.equal(ok.body?.locked, false);

		const tooLarge = streamOf([new Uint8Array(200)]);
		await assert.rejects(
			readBoundedText(tooLarge, 100),
			ResponseBodyTooLargeError,
		);
		assert.equal(tooLarge.body?.locked, false);
	});

	it("names the size error and carries the limit", async () => {
		const error = await readBoundedText(new Response("a".repeat(11)), 10).catch(
			(caught: unknown) => caught,
		);
		assert.ok(error instanceof ResponseBodyTooLargeError);
		assert.equal(error.name, "ResponseBodyTooLargeError");
		assert.equal(error.limit, 10);
	});
});

describe("FetchError", () => {
	it("is named and keeps the status and response", () => {
		const error = new FetchError("boom", 502, { detail: 1 });
		assert.equal(error.name, "FetchError");
		assert.equal(error.message, "boom");
		assert.equal(error.status, 502);
		assert.deepEqual(error.response, { detail: 1 });
	});
});

describe("fetchWithTimeout deadline", () => {
	it("defaults to 30 seconds and honours an explicit timeout", async (t) => {
		const timeouts: number[] = [];
		const signals: unknown[] = [];
		t.mock.method(AbortSignal, "timeout", (ms: number) => {
			timeouts.push(ms);
			return new AbortController().signal;
		});
		globalThis.fetch = (async (
			_url: string | URL | Request,
			init?: RequestInit,
		) => {
			signals.push(init?.signal);
			return new Response("ok");
		}) as typeof globalThis.fetch;

		await fetchWithTimeout("https://api.example.com/x");
		await fetchWithTimeout("https://api.example.com/x", { timeout: 5 });

		assert.deepEqual(timeouts, [30_000, 5]);
		assert.equal(signals.length, 2);
		assert.ok(signals.every((signal) => signal instanceof AbortSignal));
	});
});

describe("byte limit configuration", () => {
	it("uses the documented defaults", () => {
		assert.equal(getMaxUpstreamBodyBytes(), 8 * 1024 * 1024);
		assert.equal(getMaxToolResultBytes(), 4 * 1024 * 1024);
		assert.equal(DEFAULT_MAX_UPSTREAM_BODY_BYTES, 8_388_608);
		assert.equal(DEFAULT_MAX_TOOL_RESULT_BYTES, 4_194_304);
	});

	it("reads valid overrides and treats blank as unset", () => {
		process.env.PORTKEY_MAX_UPSTREAM_BODY_BYTES = " 1024 ";
		process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = "  ";
		assert.equal(getMaxUpstreamBodyBytes(), 1024);
		assert.equal(getMaxToolResultBytes(), DEFAULT_MAX_TOOL_RESULT_BYTES);
	});

	it("accepts 1 and exactly 1 GiB, and rejects one byte more", () => {
		for (const [raw, expected] of [
			["1", 1],
			["1073741824", 1_073_741_824],
		] as const) {
			process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = raw;
			assert.equal(
				resolveByteLimit("PORTKEY_MAX_TOOL_RESULT_BYTES", 10),
				expected,
			);
		}
		process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = "1073741825";
		assert.throws(
			() => resolveByteLimit("PORTKEY_MAX_TOOL_RESULT_BYTES", 10),
			/Invalid PORTKEY_MAX_TOOL_RESULT_BYTES value: 1073741825/,
		);
	});

	it("checks the upstream limit at startup as well as the tool-result limit", () => {
		process.env.PORTKEY_MAX_UPSTREAM_BODY_BYTES = "abc";
		assert.throws(
			() => assertByteLimitsConfigured(),
			/PORTKEY_MAX_UPSTREAM_BODY_BYTES/,
		);
	});

	for (const bad of ["abc", "0", "-5", "1.5", "1e6", "0x10", "2147483648"]) {
		it(`rejects ${JSON.stringify(bad)}`, () => {
			process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = bad;
			assert.throws(
				() => resolveByteLimit("PORTKEY_MAX_TOOL_RESULT_BYTES", 10),
				/Invalid PORTKEY_MAX_TOOL_RESULT_BYTES value/,
			);
			assert.throws(
				() => assertByteLimitsConfigured(),
				/PORTKEY_MAX_TOOL_RESULT_BYTES/,
			);
		});
	}
});

class RequestClient extends BaseService {
	request(path: string): Promise<unknown> {
		return this.get(path);
	}
}

describe("BaseService upstream body limit", () => {
	it("returns a body at the limit and errors explicitly above it", async () => {
		const body = JSON.stringify({ data: "x".repeat(50) });
		process.env.PORTKEY_MAX_UPSTREAM_BODY_BYTES = String(
			Buffer.byteLength(body),
		);
		globalThis.fetch = (async () =>
			new Response(body, {
				headers: { "content-length": "1" },
			})) as typeof globalThis.fetch;
		const client = new RequestClient("test-key");
		assert.deepEqual(await client.request("/ok"), JSON.parse(body));

		process.env.PORTKEY_MAX_UPSTREAM_BODY_BYTES = String(
			Buffer.byteLength(body) - 1,
		);
		await assert.rejects(
			client.request("/big"),
			/GET \/big returned a response larger than \d+ bytes \(PORTKEY_MAX_UPSTREAM_BODY_BYTES\)/,
		);
	});

	it("limits error bodies and keeps the HTTP status", async () => {
		process.env.PORTKEY_MAX_UPSTREAM_BODY_BYTES = "100";
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ error: { message: "x".repeat(500) } }), {
				status: 500,
			})) as typeof globalThis.fetch;

		await assert.rejects(
			new RequestClient("test-key").request("/err"),
			(error: unknown) =>
				error instanceof FetchError &&
				error.status === 500 &&
				/status: 500 \(error body over the 100-byte limit\)/.test(
					error.message,
				),
		);
	});

	it("keeps parsing small error bodies", async () => {
		const parsed = await parseErrorResponse(
			new Response(JSON.stringify({ error: { message: "nope" } }), {
				status: 400,
			}),
			1000,
		);
		assert.equal(parsed.message, "nope");
	});

	it("parses an error body larger than 1 KiB under the default limit", async () => {
		const parsed = await parseErrorResponse(
			new Response(JSON.stringify({ error: { message: "x".repeat(2000) } }), {
				status: 400,
			}),
		);
		assert.equal(parsed.message, "x".repeat(2000));
		assert.equal(parsed.status_code, 400);
	});

	it("defaults to exactly the 8 MiB upstream limit for error bodies", async () => {
		const build = (totalBytes: number) => {
			const prefix = '{"error":{"message":"';
			const suffix = '"}}';
			return `${prefix}${"x".repeat(totalBytes - prefix.length - suffix.length)}${suffix}`;
		};

		const atLimit = await parseErrorResponse(
			new Response(build(DEFAULT_MAX_UPSTREAM_BODY_BYTES), { status: 400 }),
		);
		assert.equal(atLimit.message.length, DEFAULT_MAX_UPSTREAM_BODY_BYTES - 24);
		assert.equal(atLimit.status_code, 400);

		const overLimit = await parseErrorResponse(
			new Response(build(DEFAULT_MAX_UPSTREAM_BODY_BYTES + 1), {
				status: 400,
			}),
		);
		assert.equal(
			overLimit.message,
			`HTTP error! status: 400 (error body over the ${DEFAULT_MAX_UPSTREAM_BODY_BYTES}-byte limit)`,
		);
	});

	it("prefers errorCode over code for the code and the fallback message", async () => {
		const parsed = await parseErrorResponse(
			new Response(
				JSON.stringify({ error: { errorCode: "E_NEW", code: "E_OLD" } }),
				{ status: 409 },
			),
		);
		assert.equal(parsed.code, "E_NEW");
		assert.equal(parsed.message, "HTTP error! status: 409 (E_NEW)");
	});
});

async function callTool(
	name: string,
	args: Record<string, unknown>,
	toolDomains: Array<"logging" | "configs">,
) {
	const { server } = createMcpServer({ toolDomains });
	const client = new Client({ name: "response-limits-test", version: "1.0.0" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		return await client.callTool({ name, arguments: args });
	} finally {
		await Promise.allSettled([client.close(), server.close()]);
	}
}

function respondWith(body: unknown): void {
	globalThis.fetch = (async () =>
		new Response(JSON.stringify(body), {
			headers: { "content-type": "application/json" },
		})) as typeof globalThis.fetch;
}

describe("tool result size limit", () => {
	const BIG = "x".repeat(5000);

	it("returns an explicit error for an oversized get_log result", async () => {
		process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = "6000";
		respondWith({ id: "log-1", request: { body: BIG } });
		const result = await callTool("get_log", { log_id: "log-1" }, ["logging"]);

		assert.equal(result.isError, true);
		const text = JSON.stringify(result.content);
		assert.match(text, /over the 6000-byte limit/);
		assert.match(text, /PORTKEY_MAX_TOOL_RESULT_BYTES/);
		assert.match(text, /Nothing was truncated/);
		assert.ok(!text.includes(BIG));
		assert.ok(text.length < 1000);
	});

	it("returns an explicit error for an oversized list_config_versions result", async () => {
		process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = "6000";
		respondWith({
			object: "list",
			total: 1,
			data: [
				{
					id: "v1",
					version_id: "ver-1",
					config: JSON.stringify({ big: BIG }),
				},
			],
		});
		const result = await callTool("list_config_versions", { slug: "cfg" }, [
			"configs",
		]);

		assert.equal(result.isError, true);
		assert.match(JSON.stringify(result.content), /over the 6000-byte limit/);
		assert.equal((result.structuredContent as { ok: boolean }).ok, false);
	});

	it("counts both the text block and structuredContent", async () => {
		// The envelope is about 2450 bytes, so it fits a 4800-byte cap only if it
		// is counted once. It travels twice.
		process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = "4800";
		respondWith({ id: "log-1", request: { body: "y".repeat(2400) } });
		const result = await callTool("get_log", { log_id: "log-1" }, ["logging"]);
		assert.equal(result.isError, true);
	});

	it("counts JSON escaping of the text block", async () => {
		// Each quote is 2 bytes in the envelope and 4 once the text block is
		// escaped as a JSON string: about 4100 bytes if escaping were ignored
		// (envelope counted twice), about 6100 with it. A 5000 cap sits between.
		process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = "5000";
		respondWith({ id: "log-1", request: { body: '"'.repeat(1000) } });
		const result = await callTool("get_log", { log_id: "log-1" }, ["logging"]);
		assert.equal(result.isError, true);
	});

	it("caps an oversized error result too", async () => {
		process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = "6000";
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ error: { message: BIG } }), {
				status: 500,
			})) as typeof globalThis.fetch;
		const result = await callTool("get_log", { log_id: "log-1" }, ["logging"]);

		assert.equal(result.isError, true);
		const text = JSON.stringify(result.content);
		assert.match(text, /over the 6000-byte limit/);
		assert.ok(!text.includes(BIG));
		assert.ok(text.length < 1000);
	});

	it("keeps a short error message unchanged", async () => {
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ error: { message: "nope" } }), {
				status: 400,
			})) as typeof globalThis.fetch;
		const result = await callTool("get_log", { log_id: "log-1" }, ["logging"]);

		assert.equal(result.isError, true);
		assert.match(JSON.stringify(result.content), /failed: .*nope/);
	});

	it("passes a result under the limit through unchanged", async () => {
		respondWith({ id: "log-1", request: { body: "small" } });
		const result = await callTool("get_log", { log_id: "log-1" }, ["logging"]);
		assert.notEqual(result.isError, true);
		assert.deepEqual((result.structuredContent as { data: unknown }).data, {
			id: "log-1",
			request: { body: "small" },
		});
	});
});

describe("get_log field passthrough", () => {
	// Every field of LogObject in Portkey-AI/openapi@57ddb9ac534bd93cc9fc715b98c4401044fba3c7.
	const fixture: LogDetail = {
		_id: "550e8400-e29b-41d4-a716-446655440000",
		organisation_id: "org-123",
		created_at: "2024-01-15T10:30:00.000Z",
		request: {
			url: "https://api.openai.com/v1/chat/completions",
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] },
			portkeyHeaders: {
				"x-portkey-trace-id": "trace-123",
				"x-portkey-span-id": "span-456",
			},
		},
		response: {
			status: 200,
			headers: { "Content-Type": "application/json" },
			body: { id: "chatcmpl-123", object: "chat.completion", created: 1 },
			responseTime: 1234,
			lastUsedOptionJsonPath: "$.config.options[0]",
		},
		metrics: {
			id: "550e8400-e29b-41d4-a716-446655440000",
			organisation_id: "org-123",
			organisation_name: "Acme Corp",
			prompt_id: "prompt-789",
			prompt_version_id: "prompt-v1",
			config_id: "config-123",
			created_at: "2024-01-15T10:30:00.000",
			is_success: true,
			ai_org: "openai",
			ai_model: "gpt-4o",
			req_units: 100,
			res_units: 50,
			total_units: 150,
			cost: 0.002,
			cost_currency: "USD",
			request_url: "https://api.openai.com/v1/chat/completions",
			request_method: "POST",
			response_status_code: 200,
			response_time: 1234,
			is_proxy_call: true,
			cache_status: "MISS",
			cache_type: "semantic",
			stream_mode: 1,
			retry_success_count: 0,
			trace_id: "trace-123",
			span_id: "span-456",
			span_name: "llm",
			parent_span_id: "span-789",
			mode: "single",
			virtual_key: "vk-123",
			source: "rubeus",
			runtime: "node",
			runtime_version: "18.0.0",
			sdk_version: "1.0.0",
			config: "pc-config-123",
			internal_trace_id: "internal-trace-123",
			last_used_option_index: 0,
			config_version_id: "config-v1",
			prompt_slug: "my-prompt",
			workspace_slug: "my-workspace",
			log_store_file_path_format: "v1",
			"metadata.key": ["key1", "key2"],
			"metadata.value": ["value1", null],
			api_key_id: "api-key-123",
			request_parsing_time: 5,
			pre_processing_time: 10,
			cache_processing_time: 2,
			response_parsing_time: 8,
			gateway_processing_time: 50,
			upstream_response_time: 1200,
		},
		finalUntransformedRequest: {
			body: { raw: true },
			headers: { "X-Orig": "1" },
			url: "https://api.openai.com/v1/chat/completions",
			method: "POST",
		},
		originalResponse: {
			body: { orig: true },
			headers: { "X-Resp": "1" },
			url: "https://api.openai.com/v1/chat/completions",
			method: "POST",
		},
		transformedRequest: {
			body: { transformed: true },
			headers: { "X-Tx": "1" },
			url: "https://api.openai.com/v1/chat/completions",
			method: "POST",
		},
		// Not in the spec: unknown fields must still pass through.
		extra_field: { kept: true },
	};

	it("returns every LogObject field in structuredContent and text", async () => {
		respondWith(fixture);
		const result = await callTool("get_log", { log_id: "log-1" }, ["logging"]);
		assert.notEqual(result.isError, true);
		assert.deepEqual(
			(result.structuredContent as { data: unknown }).data,
			fixture,
		);
		const block = (result.content as Array<{ type: string; text: string }>)[0];
		assert.equal(block?.type, "text");
		const parsed = JSON.parse(block?.text ?? "{}") as unknown;
		assert.deepEqual((parsed as { data?: unknown }).data ?? parsed, fixture);
	});
});

describe("get_log include_bodies", () => {
	const FIVE_MIB = 5 * 1024 * 1024;
	// 5 MiB of response body is under the 8 MiB upstream limit and over the
	// 4 MiB default tool result limit.
	const hugeBody = { content: "x".repeat(FIVE_MIB) };
	const hugeBodyBytes = Buffer.byteLength(JSON.stringify(hugeBody));
	const hugeLog = {
		_id: "log-1",
		organisation_id: "org-1",
		created_at: "2026-01-01T00:00:00.000Z",
		request: {
			url: "https://api.openai.com/v1/chat/completions",
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] },
			portkeyHeaders: { "x-portkey-trace-id": "trace-1" },
		},
		response: {
			status: 200,
			headers: { "Content-Type": "application/json" },
			body: hugeBody,
			responseTime: 42,
		},
		metrics: { ai_model: "gpt-4o", cost: 0.002 },
		originalResponse: { url: "https://api.openai.com", body: { orig: true } },
	};

	it("fails with the cap error when bodies are included, and names include_bodies", async () => {
		respondWith(hugeLog);
		const result = await callTool("get_log", { log_id: "log-1" }, ["logging"]);

		assert.equal(result.isError, true);
		const text = JSON.stringify(result.content);
		assert.match(
			text,
			new RegExp(`over the ${DEFAULT_MAX_TOOL_RESULT_BYTES}-byte limit`),
		);
		assert.match(text, /include_bodies: false/);
		assert.ok(text.length < 1000);
	});

	it("fits the cap with include_bodies false and keeps every non-body field", async () => {
		respondWith(hugeLog);
		const result = await callTool(
			"get_log",
			{ log_id: "log-1", include_bodies: false },
			["logging"],
		);

		assert.notEqual(result.isError, true);
		const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
		assert.ok(
			Buffer.byteLength(text) * 2 < DEFAULT_MAX_TOOL_RESULT_BYTES,
			"result must be far under the cap",
		);
		const data = (result.structuredContent as { data: typeof hugeLog }).data;
		assert.deepEqual(data.response.body, {
			omitted: true,
			bytes: hugeBodyBytes,
		});
		assert.deepEqual(data.request.body, {
			omitted: true,
			bytes: Buffer.byteLength(JSON.stringify(hugeLog.request.body)),
		});
		assert.deepEqual(data.originalResponse.body, {
			omitted: true,
			bytes: Buffer.byteLength(JSON.stringify({ orig: true })),
		});
		assert.deepEqual(data, {
			...hugeLog,
			request: { ...hugeLog.request, body: data.request.body },
			response: { ...hugeLog.response, body: data.response.body },
			originalResponse: {
				...hugeLog.originalResponse,
				body: data.originalResponse.body,
			},
		});
	});

	it("does not suggest include_bodies when it is already false", async () => {
		process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = "100";
		respondWith({ _id: "log-1", request: { body: { a: 1 } } });
		const result = await callTool(
			"get_log",
			{ log_id: "log-1", include_bodies: false },
			["logging"],
		);

		assert.equal(result.isError, true);
		const text = JSON.stringify(result.content);
		assert.match(text, /over the 100-byte limit/);
		assert.ok(!text.includes("include_bodies"));
	});

	it("does not suggest include_bodies on an oversized error when it is already false", async () => {
		process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = "100";
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ message: "e".repeat(500) }), {
				status: 500,
				headers: { "content-type": "application/json" },
			})) as typeof globalThis.fetch;
		const result = await callTool(
			"get_log",
			{ log_id: "log-1", include_bodies: false },
			["logging"],
		);

		assert.equal(result.isError, true);
		const text = JSON.stringify(result.content);
		assert.match(text, /over the 100-byte limit/);
		assert.ok(!text.includes("include_bodies"));
	});

	it("returns small bodies unchanged when include_bodies is true", async () => {
		const small = {
			_id: "log-2",
			request: { url: "u", body: { model: "gpt-4o" } },
			response: { status: 200, body: { id: "chatcmpl-1" } },
		};
		respondWith(small);
		const result = await callTool(
			"get_log",
			{ log_id: "log-2", include_bodies: true },
			["logging"],
		);

		assert.notEqual(result.isError, true);
		assert.deepEqual(
			(result.structuredContent as { data: unknown }).data,
			small,
		);
	});

	it("advertises include_bodies as an optional boolean on a read-only tool", async () => {
		const { server } = createMcpServer({ toolDomains: ["logging"] });
		const client = new Client({
			name: "response-limits-test",
			version: "1.0.0",
		});
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		try {
			await server.connect(serverTransport);
			await client.connect(clientTransport);
			const { tools } = await client.listTools();
			const tool = tools.find((candidate) => candidate.name === "get_log");
			const properties = (tool?.inputSchema.properties ?? {}) as Record<
				string,
				{ type?: string; description?: string }
			>;
			const property = properties.include_bodies;
			assert.equal(property?.type, "boolean");
			assert.match(property?.description ?? "", /omitted: true, bytes/);
			assert.ok(!tool?.inputSchema.required?.includes("include_bodies"));
			assert.equal(tool?.annotations?.readOnlyHint, true);
			assert.equal(tool?.annotations?.destructiveHint, false);
		} finally {
			await Promise.allSettled([client.close(), server.close()]);
		}
	});
});

describe("get_log masks credential headers", () => {
	const MASK = "[REDACTED]";
	const SECRETS = [
		"SECRET-AUTH",
		"SECRET-PK-KEY",
		"SECRET-VK",
		"SECRET-PROXY",
		"SECRET-COOKIE",
		"SECRET-XAPI",
		"SECRET-SETCOOKIE",
		"SECRET-APIKEY",
		"SECRET-UPPER",
		"SECRET-ORIG-RESP",
		"SECRET-PORTKEY-HDR",
		"SECRET-EXTRA",
	];
	const requestBody = {
		model: "gpt-4o",
		headers: { Authorization: "BODY-VALUE-KEPT" },
	};
	const responseBody = { id: "chatcmpl-1", api_key: "BODY-KEY-KEPT" };

	function leakyLog() {
		return {
			_id: "log-1",
			request: {
				url: "https://api.openai.com/v1/chat/completions",
				method: "POST",
				headers: {
					Authorization: "Bearer SECRET-AUTH",
					"Content-Type": "application/json",
					"X-Portkey-Api-Key": "SECRET-PK-KEY",
					"x-portkey-virtual-key": "SECRET-VK",
					"Proxy-Authorization": "Basic SECRET-PROXY",
					Cookie: "sid=SECRET-COOKIE",
					"x-api-key": "SECRET-XAPI",
					"x-portkey-trace-id": "trace-1",
				},
				body: requestBody,
				portkeyHeaders: {
					"x-portkey-api-key": "SECRET-PORTKEY-HDR",
					"x-portkey-trace-id": "trace-1",
				},
			},
			response: {
				status: 200,
				headers: {
					"Set-Cookie": "sid=SECRET-SETCOOKIE",
					"Content-Type": "application/json",
					"x-request-id": "req-1",
				},
				body: responseBody,
			},
			finalUntransformedRequest: {
				headers: { AUTHORIZATION: "SECRET-UPPER", "X-Orig": "1" },
				body: { raw: true },
			},
			originalResponse: {
				headers: { "set-cookie": "SECRET-ORIG-RESP", "X-Resp": "1" },
				body: { orig: true },
			},
			transformedRequest: {
				headers: { "API-KEY": "SECRET-APIKEY", "X-Tx": "1" },
				body: { transformed: true },
			},
			metrics: { ai_model: "gpt-4o", trace_id: "trace-1" },
			extra_field: {
				headers: { authorization: "SECRET-EXTRA", "x-keep": "1" },
				note: "kept",
			},
		};
	}

	function maskedLog(includeBodies: boolean) {
		const body = (value: unknown) =>
			includeBodies
				? value
				: { omitted: true, bytes: Buffer.byteLength(JSON.stringify(value)) };
		return {
			_id: "log-1",
			request: {
				url: "https://api.openai.com/v1/chat/completions",
				method: "POST",
				headers: {
					Authorization: MASK,
					"Content-Type": "application/json",
					"X-Portkey-Api-Key": MASK,
					"x-portkey-virtual-key": MASK,
					"Proxy-Authorization": MASK,
					Cookie: MASK,
					"x-api-key": MASK,
					"x-portkey-trace-id": "trace-1",
				},
				body: body(requestBody),
				portkeyHeaders: {
					"x-portkey-api-key": MASK,
					"x-portkey-trace-id": "trace-1",
				},
			},
			response: {
				status: 200,
				headers: {
					"Set-Cookie": MASK,
					"Content-Type": "application/json",
					"x-request-id": "req-1",
				},
				body: body(responseBody),
			},
			finalUntransformedRequest: {
				headers: { AUTHORIZATION: MASK, "X-Orig": "1" },
				body: body({ raw: true }),
			},
			originalResponse: {
				headers: { "set-cookie": MASK, "X-Resp": "1" },
				body: body({ orig: true }),
			},
			transformedRequest: {
				headers: { "API-KEY": MASK, "X-Tx": "1" },
				body: body({ transformed: true }),
			},
			metrics: { ai_model: "gpt-4o", trace_id: "trace-1" },
			extra_field: {
				headers: { authorization: MASK, "x-keep": "1" },
				note: "kept",
			},
		};
	}

	for (const includeBodies of [true, false]) {
		it(`masks credential-named header values with include_bodies ${includeBodies}`, async () => {
			respondWith(leakyLog());
			const result = await callTool(
				"get_log",
				{ log_id: "log-1", include_bodies: includeBodies },
				["logging"],
			);

			assert.notEqual(result.isError, true);
			const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
			const structured = JSON.stringify(result.structuredContent);
			for (const secret of SECRETS) {
				assert.ok(!text.includes(secret), `${secret} leaked into text`);
				assert.ok(
					!structured.includes(secret),
					`${secret} leaked into structuredContent`,
				);
			}
			const data = (result.structuredContent as { data: unknown }).data;
			assert.deepEqual(data, maskedLog(includeBodies));
			assert.deepEqual(JSON.parse(text), result.structuredContent);
		});
	}

	it("keeps bodies untouched, even ones that look like credentials", async () => {
		respondWith(leakyLog());
		const result = await callTool("get_log", { log_id: "log-1" }, ["logging"]);

		const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
		assert.ok(text.includes("BODY-VALUE-KEPT"));
		assert.ok(text.includes("BODY-KEY-KEPT"));
	});
});

describe("omitLogBodies", () => {
	it("trims every item of an array and leaves the input untouched", () => {
		const logs = [
			{ _id: "a", request: { body: { q: "one" } }, response: { body: "ok" } },
			{ _id: "b", request: { body: { q: "two" } }, response: { status: 500 } },
		];
		const snapshot = structuredClone(logs);
		assert.deepEqual(omitLogBodies(logs), [
			{
				_id: "a",
				request: { body: { omitted: true, bytes: 11 } },
				response: { body: { omitted: true, bytes: 4 } },
			},
			{
				_id: "b",
				request: { body: { omitted: true, bytes: 11 } },
				response: { status: 500 },
			},
		]);
		assert.deepEqual(logs, snapshot);
	});

	it("counts UTF-8 bytes of the serialised body, not characters", () => {
		assert.deepEqual(
			omitLogBodies({ response: { body: { text: "héllo ✓" } } }),
			{
				response: {
					body: {
						omitted: true,
						bytes: Buffer.byteLength(JSON.stringify({ text: "héllo ✓" })),
					},
				},
			},
		);
	});

	it("passes through values that are not logs and bodies that are absent", () => {
		assert.equal(omitLogBodies(null), null);
		assert.equal(omitLogBodies("text"), "text");
		assert.deepEqual(
			omitLogBodies({ request: null, response: { status: 1 } }),
			{
				request: null,
				response: { status: 1 },
			},
		);
	});

	it("counts a body JSON can't serialise as the 4-byte null", () => {
		assert.deepEqual(
			omitLogBodies({ request: { body: () => "not json", url: "/x" } }),
			{ request: { body: { omitted: true, bytes: 4 }, url: "/x" } },
		);
	});
});
