/**
 * An over-cap list result comes back as the largest prefix of items that fits,
 * plus a notice and a continuation hint, instead of an error. These drive the
 * real registerAllTools wrapper through createMcpServer and an in-memory client
 * over a stubbed fetch, so the SDK validates each result against the tool's
 * output schema.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import fc from "fast-check";
import { nextPageFor } from "../src/lib/list-truncation.js";
import { createMcpServer } from "../src/lib/mcp-server.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const SEED = 0x5eed_0a11;
const CAP = 12_000;

beforeEach(() => {
	process.env.PORTKEY_API_KEY = "test-key-result-previews";
	delete process.env.PORTKEY_BASE_URL;
	delete process.env.PORTKEY_MAX_UPSTREAM_BODY_BYTES;
	delete process.env.PORTKEY_MAX_TOOL_RESULT_BYTES;
});

afterEach(() => {
	globalThis.fetch = ORIGINAL_FETCH;
	process.env = { ...ORIGINAL_ENV };
	mock.restoreAll();
});

type Domain = "configs" | "egress-allowlist" | "logging" | "workspaces";

interface Block {
	type: string;
	text: string;
}

interface ToolOutcome {
	isError?: boolean;
	content: Block[];
	structuredContent?: Record<string, unknown>;
	_meta?: Record<string, unknown>;
}

async function callTool(
	name: string,
	args: Record<string, unknown>,
	toolDomains: Domain[],
): Promise<ToolOutcome> {
	const { server } = createMcpServer({ toolDomains });
	const client = new Client({ name: "result-previews-test", version: "1.0.0" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		return (await client.callTool({ name, arguments: args })) as ToolOutcome;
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

function setCap(bytes: number): void {
	process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = String(bytes);
}

interface Notice {
	truncated: boolean;
	returned: number;
	available: number;
	total?: number;
	reason: string;
	continuation: unknown;
}

function parseNotice(result: ToolOutcome): Notice {
	assert.equal(result.content.length, 2);
	assert.equal(result.content[1]?.type, "text");
	return JSON.parse(result.content[1]?.text ?? "{}") as Notice;
}

/** The cap's own measure, plus the notice block and _meta that a cut result adds. */
function measure(result: ToolOutcome): number {
	const text = result.content[0]?.text ?? "";
	return (
		Buffer.byteLength(JSON.stringify(text)) +
		Buffer.byteLength(text) +
		Buffer.byteLength(JSON.stringify(result.content[1])) +
		Buffer.byteLength(JSON.stringify(result._meta))
	);
}

/** Size the same result would have with the first `count` items kept. */
function sizeWithFirst(
	count: number,
	build: (count: number) => { envelope: unknown; notice: Notice },
): number {
	const { envelope, notice } = build(count);
	const text = JSON.stringify(envelope);
	return (
		Buffer.byteLength(JSON.stringify(text)) +
		Buffer.byteLength(text) +
		Buffer.byteLength(
			JSON.stringify({ type: "text", text: JSON.stringify(notice) }),
		) +
		Buffer.byteLength(JSON.stringify({ "portkey/truncated": notice }))
	);
}

function configItem(index: number) {
	return {
		id: `cfg-${index}`,
		name: `Config number ${index}`,
		slug: `config-${index}-${"s".repeat(40)}`,
		workspace_id: `ws-${index % 7}`,
		status: "active",
		is_default: 0,
		created_at: "2026-01-01T00:00:00.000Z",
		last_updated_at: "2026-01-02T00:00:00.000Z",
		owner_id: `owner-${index}`,
		updated_by: `updater-${index}`,
	};
}

function allowlistItem(index: number) {
	return {
		id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
		organisation_id: "00000000-0000-4000-8000-0000000000aa",
		domain: `host-${index}.example.com`,
		description: `entry ${index} ${"d".repeat(120)}`,
		status: "active",
		created_at: "2026-01-01T00:00:00.000Z",
		object: "egress-allowlist",
	};
}

describe("list_configs over the cap", () => {
	const source = Array.from({ length: 1000 }, (_, i) => configItem(i));

	it("returns a valid truncated page with a notice instead of an error", async () => {
		setCap(CAP);
		respondWith({ object: "list", total: 1000, data: source });
		const result = await callTool("list_configs", {}, ["configs"]);

		assert.notEqual(result.isError, true, JSON.stringify(result.content));
		const envelope = JSON.parse(result.content[0]?.text ?? "{}") as {
			ok: boolean;
			data: { total: number; configurations: unknown[] };
		};
		assert.equal(envelope.ok, true);
		assert.equal(envelope.data.total, 1000);
		const n = envelope.data.configurations.length;
		assert.ok(n > 0 && n < 1000, `n was ${n}`);
		assert.deepEqual(envelope.data.configurations, source.slice(0, n));
		assert.deepEqual(result.structuredContent, envelope);
		assert.deepEqual(Object.keys(envelope.data), ["total", "configurations"]);

		const notice = parseNotice(result);
		assert.deepEqual(notice, {
			truncated: true,
			returned: n,
			available: 1000,
			total: 1000,
			reason: `result exceeded the ${CAP}-byte limit`,
			continuation: notice.continuation,
		});
		assert.equal(result._meta?.["portkey/truncated"] !== undefined, true);
		assert.deepEqual(result._meta?.["portkey/truncated"], notice);
		assert.ok(measure(result) <= CAP, `size ${measure(result)} over ${CAP}`);
	});

	it("has no paging params to hint with, so the hint says to narrow the request", async () => {
		setCap(CAP);
		respondWith({ object: "list", total: 1000, data: source });
		const result = await callTool("list_configs", { page_size: 50 }, [
			"configs",
		]);
		const { continuation } = parseNotice(result);
		assert.equal(typeof continuation, "string");
		assert.match(String(continuation), /Narrow the request with filters/);
		assert.match(String(continuation), /PORTKEY_MAX_TOOL_RESULT_BYTES/);
	});

	it("keeps the most items that fit: one more would go over the cap", async () => {
		setCap(CAP);
		respondWith({ object: "list", total: 1000, data: source });
		const result = await callTool("list_configs", {}, ["configs"]);
		const notice = parseNotice(result);
		const n = notice.returned;

		const build = (count: number) => ({
			envelope: {
				ok: true,
				data: { total: 1000, configurations: source.slice(0, count) },
			},
			notice: { ...notice, returned: count },
		});
		assert.ok(sizeWithFirst(n, build) <= CAP);
		assert.ok(
			sizeWithFirst(n + 1, build) > CAP,
			"a further item would still fit",
		);
		assert.equal(measure(result), sizeWithFirst(n, build));
	});

	it("does not modify what the service returned", async () => {
		setCap(CAP);
		const body = { object: "list", total: 1000, data: source };
		respondWith(body);
		const before = JSON.stringify(body);
		await callTool("list_configs", {}, ["configs"]);
		assert.equal(JSON.stringify(body), before);
		assert.equal(source.length, 1000);
	});
});

describe("MT41 the cut is exact to the byte", () => {
	const source = Array.from({ length: 1000 }, (_, i) => configItem(i));

	it("keeps one more item at the byte it fits and drops it one byte under", async () => {
		respondWith({ object: "list", total: 1000, data: source });
		setCap(CAP);
		const first = await callTool("list_configs", {}, ["configs"]);
		const notice = parseNotice(first);
		const n = notice.returned;
		const build = (count: number) => ({
			envelope: {
				ok: true,
				data: { total: 1000, configurations: source.slice(0, count) },
			},
			notice: { ...notice, returned: count },
		});
		const needed = sizeWithFirst(n + 1, build);
		assert.ok(needed > CAP);

		// Within 4 bytes of fitting is still over: the notice block's own
		// `{"type":"text","text":...}` wrapper is part of what is measured.
		for (const [cap, expected] of [
			[needed, n + 1],
			[needed - 1, n],
			[needed - 4, n],
		] as const) {
			setCap(cap);
			const result = await callTool("list_configs", {}, ["configs"]);
			assert.equal(parseNotice(result).returned, expected, `cap ${cap}`);
			assert.ok(measure(result) <= cap, `cap ${cap}`);
		}
	});

	it("never reports a count that the cap would not hold, across a run of caps", async () => {
		respondWith({ object: "list", total: 1000, data: source });
		setCap(CAP);
		const first = await callTool("list_configs", {}, ["configs"]);
		const notice = parseNotice(first);
		const build = (count: number) => ({
			envelope: {
				ok: true,
				data: { total: 1000, configurations: source.slice(0, count) },
			},
			notice: { ...notice, returned: count },
		});
		// Each cap keeps the most items that fit it, and never fewer than a
		// smaller cap did.
		let previous = -1;
		for (let cap = CAP; cap < CAP + 1500; cap += 13) {
			setCap(cap);
			const result = await callTool("list_configs", {}, ["configs"]);
			const returned = parseNotice(result).returned;
			assert.ok(returned >= previous, `cap ${cap}`);
			assert.ok(sizeWithFirst(returned, build) <= cap, `cap ${cap}`);
			assert.ok(sizeWithFirst(returned + 1, build) > cap, `cap ${cap}`);
			previous = returned;
		}
	});
});

describe("a list under the cap", () => {
	it("is returned byte for byte as before, with no notice", async () => {
		const body = {
			object: "list",
			total: 3,
			data: [allowlistItem(0), allowlistItem(1), allowlistItem(2)],
		};
		respondWith(body);
		const result = await callTool("list_egress_allowlist", {}, [
			"egress-allowlist",
		]);

		assert.notEqual(result.isError, true);
		assert.equal(result.content.length, 1);
		assert.equal(
			result.content[0]?.text,
			JSON.stringify({ ok: true, data: body }),
		);
		assert.deepEqual(result.structuredContent, { ok: true, data: body });
		assert.equal(result._meta, undefined);
	});

	it("is not cut when it fits a cap that is only just big enough", async () => {
		const body = {
			object: "list",
			total: 2,
			data: [allowlistItem(0), allowlistItem(1)],
		};
		respondWith(body);
		const text = JSON.stringify({ ok: true, data: body });
		setCap(Buffer.byteLength(JSON.stringify(text)) + Buffer.byteLength(text));
		const result = await callTool("list_egress_allowlist", {}, [
			"egress-allowlist",
		]);
		assert.equal(result.content.length, 1);
		assert.equal(result.content[0]?.text, text);
	});
});

describe("continuation hint", () => {
	const TOTAL = 500;
	const corpus = Array.from({ length: TOTAL }, (_, i) => allowlistItem(i));
	let requests: Array<{ page_size: number; current_page: number }>;

	beforeEach(() => {
		requests = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = new URL(String(input instanceof Request ? input.url : input));
			const pageSize = Number(url.searchParams.get("page_size") ?? 20);
			const currentPage = Number(url.searchParams.get("current_page") ?? 0);
			requests.push({ page_size: pageSize, current_page: currentPage });
			const start = currentPage * pageSize;
			return new Response(
				JSON.stringify({
					object: "list",
					total: TOTAL,
					data: corpus.slice(start, start + pageSize),
				}),
				{ headers: { "content-type": "application/json" } },
			);
		}) as typeof globalThis.fetch;
	});

	function idsOf(result: ToolOutcome): string[] {
		const data = (
			result.structuredContent as { data: { data: Array<{ id: string }> } }
		).data;
		return data.data.map((item) => item.id);
	}

	it("validates against the output schema and hints page_size and current_page", async () => {
		setCap(CAP);
		const result = await callTool("list_egress_allowlist", { page_size: 100 }, [
			"egress-allowlist",
		]);
		assert.notEqual(result.isError, true, JSON.stringify(result.content));
		const notice = parseNotice(result);
		assert.equal(notice.available, 100);
		assert.equal(notice.total, TOTAL);
		assert.ok(notice.returned < 100);
		// Offsets 0..n-1 were returned, so the next call starts at n.
		assert.deepEqual(notice.continuation, {
			page_size: notice.returned,
			current_page: 1,
		});
		assert.deepEqual(
			idsOf(result),
			corpus.slice(0, notice.returned).map((i) => i.id),
		);
	});

	it("is zero-based and starts the next call exactly after the last returned item", async () => {
		setCap(CAP);
		const result = await callTool(
			"list_egress_allowlist",
			{ page_size: 100, current_page: 2 },
			["egress-allowlist"],
		);
		const notice = parseNotice(result);
		const next = 2 * 100 + notice.returned;
		const hint = notice.continuation as {
			page_size: number;
			current_page: number;
		};
		assert.equal(hint.page_size * hint.current_page, next);
		// The tool allows pages up to 100, so the hint may ask for more than came back.
		assert.ok(hint.page_size >= 1 && hint.page_size <= 100);
		assert.deepEqual(
			idsOf(result),
			corpus.slice(200, next).map((i) => i.id),
		);

		const again = await callTool("list_egress_allowlist", hint, [
			"egress-allowlist",
		]);
		assert.equal(idsOf(again)[0], corpus[next]?.id);
	});

	it("walks the whole list by following the hint, with no gap or repeat", async () => {
		setCap(CAP);
		const seen: string[] = [];
		let args: Record<string, unknown> = { page_size: 100 };
		let calls = 0;
		let truncatedCalls = 0;
		while (seen.length < TOTAL && calls < 200) {
			calls += 1;
			const result = await callTool("list_egress_allowlist", args, [
				"egress-allowlist",
			]);
			assert.notEqual(result.isError, true, JSON.stringify(result.content));
			const ids = idsOf(result);
			assert.ok(ids.length > 0, "a page came back empty before the end");
			// The call starts where the previous one stopped.
			const sent = requests.at(-1);
			assert.ok(sent);
			assert.equal(sent.current_page * sent.page_size, seen.length);
			assert.deepEqual(
				ids,
				corpus.slice(seen.length, seen.length + ids.length).map((i) => i.id),
			);
			seen.push(...ids);
			if (result.content.length === 2) {
				truncatedCalls += 1;
				args = parseNotice(result).continuation as Record<string, unknown>;
			} else {
				args = {
					page_size: sent.page_size,
					current_page: sent.current_page + 1,
				};
			}
		}
		assert.equal(seen.length, TOTAL);
		assert.deepEqual(
			seen,
			corpus.map((item) => item.id),
		);
		assert.ok(truncatedCalls >= 1, "the walk should start with a cut page");
		assert.ok(calls > 2, "the hint's smaller pages need several calls");
	});

	/**
	 * Call the tool under the smallest cap that keeps exactly `count` items, so
	 * a test can pin the offset the hint has to start from.
	 */
	async function callKeeping(
		args: Record<string, unknown>,
		count: number,
	): Promise<ToolOutcome> {
		for (let cap = 1500; cap <= 60_000; cap += 100) {
			setCap(cap);
			const result = await callTool("list_egress_allowlist", args, [
				"egress-allowlist",
			]);
			if (
				result.content.length === 2 &&
				parseNotice(result).returned === count
			) {
				return result;
			}
		}
		return assert.fail(`no cap kept exactly ${count} items`);
	}

	it("asks for a page as big as the offset allows, not one bounded by the items returned", async () => {
		// Offset 2 * 37 + 5 = 79 is prime. A page size bounded by the 5 items
		// that fit would be 1 at page 79; the tool allows 79 at page 1.
		const result = await callKeeping({ page_size: 37, current_page: 2 }, 5);
		assert.deepEqual(parseNotice(result).continuation, {
			page_size: 79,
			current_page: 1,
		});
		assert.deepEqual(
			idsOf(result),
			corpus.slice(74, 79).map((i) => i.id),
		);

		const again = await callTool(
			"list_egress_allowlist",
			{ page_size: 79, current_page: 1 },
			["egress-allowlist"],
		);
		assert.equal(idsOf(again)[0], corpus[79]?.id);
	});

	it("hints the whole offset as one page when 7 of a 50-item page fit", async () => {
		// Offset 50 + 7 = 57 = 3 * 19, which a bound of 7 turned into 3 at page 19.
		const result = await callKeeping({ page_size: 50, current_page: 1 }, 7);
		assert.deepEqual(parseNotice(result).continuation, {
			page_size: 57,
			current_page: 1,
		});
	});

	it("adds a narrowing note when an offset past the page limit only divides into tiny pages", async () => {
		// Offset 2 * 100 + 23 = 223 is prime and over the 100 the tool allows.
		const result = await callKeeping({ page_size: 100, current_page: 2 }, 23);
		const hint = parseNotice(result).continuation as {
			page_size: number;
			current_page: number;
			note: string;
		};
		assert.equal(hint.page_size, 1);
		assert.equal(hint.current_page, 223);
		assert.match(hint.note, /Narrow the request with filters/);
	});

	it("starts at offset 0 when the call named no page, so the hint needs no page size", async () => {
		// The stub's default page is 20 items of about 600 bytes on the wire, so
		// it is over this cap.
		setCap(7000);
		const result = await callTool("list_egress_allowlist", {}, [
			"egress-allowlist",
		]);
		const notice = parseNotice(result);
		assert.equal(notice.available, 20);
		assert.deepEqual(notice.continuation, {
			page_size: notice.returned,
			current_page: 1,
		});
	});
});

describe("continuation hint when the call gives current_page but no page_size", () => {
	// The upstream serves 100 items a page when page_size is left out, and the
	// last page is short, so the number of items that came back is not the page
	// size the offsets were counted in.
	const UPSTREAM_DEFAULT = 100;
	const TOTAL = 340;
	const corpus = Array.from({ length: TOTAL }, (_, i) => allowlistItem(i));

	beforeEach(() => {
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = new URL(String(input instanceof Request ? input.url : input));
			const pageSize = Number(
				url.searchParams.get("page_size") ?? UPSTREAM_DEFAULT,
			);
			const currentPage = Number(url.searchParams.get("current_page") ?? 0);
			const start = currentPage * pageSize;
			return new Response(
				JSON.stringify({
					object: "list",
					total: TOTAL,
					data: corpus.slice(start, start + pageSize),
				}),
				{ headers: { "content-type": "application/json" } },
			);
		}) as typeof globalThis.fetch;
	});

	function idsOf(result: ToolOutcome): string[] {
		const data = (
			result.structuredContent as { data: { data: Array<{ id: string }> } }
		).data;
		return data.data.map((item) => item.id);
	}

	it("never offers a paging call that starts anywhere but the next unseen item", async () => {
		setCap(CAP);
		const result = await callTool(
			"list_egress_allowlist",
			{ current_page: 3 },
			["egress-allowlist"],
		);
		assert.notEqual(result.isError, true, JSON.stringify(result.content));
		const notice = parseNotice(result);
		// Page 3 of 100 is offsets 300..339, so 40 items came back, cut to n.
		assert.equal(notice.available, 40);
		assert.ok(notice.returned > 0 && notice.returned < 40);
		assert.deepEqual(
			idsOf(result),
			corpus.slice(300, 300 + notice.returned).map((i) => i.id),
		);
		const next = 300 + notice.returned;
		if (typeof notice.continuation === "object" && notice.continuation) {
			const hint = notice.continuation as {
				page_size: number;
				current_page: number;
			};
			assert.equal(hint.page_size * hint.current_page, next);
		} else {
			assert.match(String(notice.continuation), /Narrow the request/);
		}
	});

	it("says the page size is unknown and offers no paging call", async () => {
		setCap(CAP);
		const result = await callTool(
			"list_egress_allowlist",
			{ current_page: 3 },
			["egress-allowlist"],
		);
		const { continuation } = parseNotice(result);
		assert.equal(typeof continuation, "string");
		assert.match(String(continuation), /page size in effect isn't known/);
		assert.match(String(continuation), /Narrow the request with filters/);
		assert.match(String(continuation), /PORTKEY_MAX_TOOL_RESULT_BYTES/);
	});

	it("uses the page_size the call gave, even on a short last page", async () => {
		setCap(CAP);
		const result = await callTool(
			"list_egress_allowlist",
			{ current_page: 3, page_size: 100 },
			["egress-allowlist"],
		);
		const notice = parseNotice(result);
		const hint = notice.continuation as {
			page_size: number;
			current_page: number;
		};
		assert.equal(hint.page_size * hint.current_page, 300 + notice.returned);
	});

	it("keeps the paging hint on page 0, where the base offset is 0 at any page size", async () => {
		setCap(CAP);
		for (const args of [{}, { current_page: 0 }]) {
			const result = await callTool("list_egress_allowlist", args, [
				"egress-allowlist",
			]);
			const notice = parseNotice(result);
			assert.deepEqual(notice.continuation, {
				page_size: notice.returned,
				current_page: 1,
			});
		}
	});
});

describe("nextPageFor", () => {
	it("picks the largest page_size that lands exactly on the next offset", () => {
		assert.deepEqual(nextPageFor(10, 10), { page_size: 10, current_page: 1 });
		assert.deepEqual(nextPageFor(30, 7), { page_size: 6, current_page: 5 });
		assert.deepEqual(nextPageFor(100, 40), { page_size: 25, current_page: 4 });
		assert.deepEqual(nextPageFor(17, 10), { page_size: 1, current_page: 17 });
		assert.deepEqual(nextPageFor(1, 1), { page_size: 1, current_page: 1 });
	});

	it("gives no hint for a nonsense offset or size", () => {
		assert.equal(nextPageFor(0, 5), undefined);
		assert.equal(nextPageFor(5, 0), undefined);
		assert.equal(nextPageFor(1.5, 1), undefined);
		assert.equal(nextPageFor(Number.MAX_SAFE_INTEGER + 2, 5), undefined);
	});

	it("starts the next call at c*P+n with 1 <= page_size <= n, for any c, P and n", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 400 }),
				fc.integer({ min: 1, max: 500 }),
				fc.integer({ min: 1, max: 500 }),
				(currentPage, pageSize, returned) => {
					const nextOffset = currentPage * pageSize + returned;
					const hint = nextPageFor(nextOffset, returned);
					assert.ok(hint);
					assert.ok(hint.page_size >= 1 && hint.page_size <= returned);
					assert.equal(hint.current_page * hint.page_size, nextOffset);
					// No larger page size would also land on the offset.
					for (let size = hint.page_size + 1; size <= returned; size += 1) {
						assert.notEqual(nextOffset % size, 0);
					}
				},
			),
			{ seed: SEED, numRuns: 500 },
		);
	});
});

describe("other list shapes", () => {
	const groups = Array.from({ length: 200 }, (_, i) => ({
		id: `group-${i}`,
		displayName: `Group ${i} ${"g".repeat(80)}`,
	}));

	it("cuts a top-level array result", async () => {
		setCap(CAP);
		respondWith(groups);
		const result = await callTool("list_scim_groups", {}, ["workspaces"]);
		assert.notEqual(result.isError, true, JSON.stringify(result.content));
		const envelope = JSON.parse(result.content[0]?.text ?? "{}") as {
			ok: boolean;
			data: unknown[];
		};
		const notice = parseNotice(result);
		assert.ok(Array.isArray(envelope.data));
		assert.equal(envelope.data.length, notice.returned);
		assert.ok(notice.returned > 0 && notice.returned < 200);
		assert.deepEqual(envelope.data, groups.slice(0, notice.returned));
		assert.equal(notice.available, 200);
		assert.equal(notice.total, undefined);
		// list_scim_groups pages with `page`, so there are no paging args to hint.
		assert.equal(typeof notice.continuation, "string");
		assert.ok(measure(result) <= CAP);
	});

	it("cuts an items-shaped result and keeps the other fields", async () => {
		setCap(CAP);
		respondWith({ total: 200, items: groups, has_more: false });
		const result = await callTool("list_scim_groups", {}, ["workspaces"]);
		assert.notEqual(result.isError, true, JSON.stringify(result.content));
		const envelope = JSON.parse(result.content[0]?.text ?? "{}") as {
			data: { total: number; items: unknown[]; has_more: boolean };
		};
		const notice = parseNotice(result);
		assert.deepEqual(Object.keys(envelope.data), [
			"total",
			"items",
			"has_more",
		]);
		assert.equal(envelope.data.total, 200);
		assert.equal(envelope.data.has_more, false);
		assert.deepEqual(envelope.data.items, groups.slice(0, notice.returned));
		assert.equal(notice.total, 200);
	});

	it("cuts a results-shaped result of primitives", async () => {
		setCap(CAP);
		const names = Array.from(
			{ length: 2000 },
			(_, i) => `group-${i}-${"n".repeat(20)}`,
		);
		respondWith({ results: names });
		const result = await callTool("list_scim_groups", {}, ["workspaces"]);
		assert.notEqual(result.isError, true, JSON.stringify(result.content));
		const envelope = JSON.parse(result.content[0]?.text ?? "{}") as {
			data: { results: string[] };
		};
		const notice = parseNotice(result);
		assert.deepEqual(envelope.data.results, names.slice(0, notice.returned));
		assert.ok(measure(result) <= CAP);
	});

	it("keeps the error when two fields are arrays", async () => {
		setCap(CAP);
		respondWith({ items: groups, data: groups });
		const result = await callTool("list_scim_groups", {}, ["workspaces"]);
		assert.equal(result.isError, true);
		assert.match(result.content[0]?.text ?? "", /Nothing was truncated/);
	});
});

describe("results that stay an error", () => {
	it("keeps the error and the include_bodies hint for a non-list get_log", async () => {
		setCap(6000);
		respondWith({ _id: "log-1", request: { body: "x".repeat(5000) } });
		const result = await callTool("get_log", { log_id: "log-1" }, ["logging"]);

		assert.equal(result.isError, true);
		assert.equal(result.content.length, 1);
		const text = result.content[0]?.text ?? "";
		assert.match(text, /over the 6000-byte limit/);
		assert.match(text, /Nothing was truncated/);
		assert.match(text, /include_bodies: false/);
		assert.equal(result._meta, undefined);
	});

	it("keeps the error for a get_ tool whose array field is not data, items or results", async () => {
		setCap(6000);
		respondWith({
			_id: "log-1",
			events: Array.from({ length: 200 }, (_, i) => ({
				i,
				pad: "e".repeat(60),
			})),
		});
		const result = await callTool("get_log", { log_id: "log-1" }, ["logging"]);
		assert.equal(result.isError, true);
		assert.match(result.content[0]?.text ?? "", /Nothing was truncated/);
	});

	it("keeps the error when a single item is over the cap", async () => {
		setCap(CAP);
		respondWith({
			object: "list",
			total: 1,
			data: [{ ...allowlistItem(0), description: "z".repeat(CAP) }],
		});
		const result = await callTool("list_egress_allowlist", {}, [
			"egress-allowlist",
		]);
		assert.equal(result.isError, true);
		assert.equal(result.content.length, 1);
		assert.match(result.content[0]?.text ?? "", /over the 12000-byte limit/);
		assert.match(result.content[0]?.text ?? "", /Nothing was truncated/);
	});

	it("keeps the error when the first item is over the cap even if later ones are small", async () => {
		setCap(CAP);
		respondWith({
			object: "list",
			total: 3,
			data: [
				{ ...allowlistItem(0), description: "z".repeat(CAP) },
				allowlistItem(1),
				allowlistItem(2),
			],
		});
		const result = await callTool("list_egress_allowlist", {}, [
			"egress-allowlist",
		]);
		assert.equal(result.isError, true);
		assert.match(result.content[0]?.text ?? "", /Nothing was truncated/);
	});
});

describe("MT41 no truncation warning when not even one item fits", () => {
	it("returns the over-limit error and logs no truncation", async () => {
		setCap(CAP);
		const writes: string[] = [];
		mock.method(process.stderr, "write", (chunk: unknown) => {
			writes.push(String(chunk));
			return true;
		});
		respondWith({
			object: "list",
			total: 2,
			data: [
				{ ...configItem(0), name: "n".repeat(20_000) },
				{ ...configItem(1), name: "m".repeat(20_000) },
			],
		});
		const result = await callTool("list_configs", {}, ["configs"]);

		assert.equal(result.isError, true);
		assert.match(JSON.stringify(result.content), /Nothing was truncated/);
		assert.ok(
			!writes.join("").includes("Tool result truncated to fit the size limit"),
			writes.join(""),
		);
	});
});

describe("truncation warning", () => {
	it("logs the tool name and counts, and no payload content", async () => {
		setCap(CAP);
		const writes: string[] = [];
		mock.method(process.stderr, "write", (chunk: unknown) => {
			writes.push(String(chunk));
			return true;
		});
		const marker = "unique-payload-marker";
		respondWith({
			object: "list",
			total: 400,
			data: Array.from({ length: 400 }, (_, i) => ({
				...allowlistItem(i),
				description: `${marker} ${"d".repeat(100)}`,
			})),
		});
		const result = await callTool("list_egress_allowlist", { page_size: 100 }, [
			"egress-allowlist",
		]);
		const notice = parseNotice(result);

		const warning = writes
			.map((line) => {
				try {
					return JSON.parse(line) as {
						level: string;
						message: string;
						metadata?: Record<string, unknown>;
					};
				} catch {
					return undefined;
				}
			})
			.find(
				(entry) =>
					entry?.message === "Tool result truncated to fit the size limit",
			);
		assert.ok(warning, writes.join(""));
		assert.equal(warning.level, "warn");
		assert.equal(warning.metadata?.toolName, "list_egress_allowlist");
		assert.equal(warning.metadata?.returned, notice.returned);
		assert.equal(warning.metadata?.available, 400);
		assert.ok(!JSON.stringify(warning).includes(marker));
	});
});

// MT41 (scoped local run on 0fb7ce9) over the lines PF1 changed in
// src/tools/index.ts (truncateListResult) left 17 survivors, 2 of them with no
// covering test. 2 are killed in the "MT41" blocks above (the notice wrapper's
// `type` in the fast size, and the warning logged when nothing fits). These 15
// cannot change observable behaviour, so they have no test here. Line numbers
// are those of that run.
//
// The fast size (prefixTextSizer) and the exact size (serialise and measure a
// candidate) are the same number by construction, and tests/property-list-
// truncation.test.ts holds the sizer to the measured text of every prefix.
// Everything that only chooses between them, or falls back from one to the
// other, therefore returns the same count:
// - 893 `sizeOf` and 897 `exactSize` to `() => undefined`: the exact size is
//   only asked when the fast one is missing, or when the fast one found
//   nothing and the exact one agrees that nothing fits.
// - 901 `render` to `() => undefined` and to `{}`: the sizer can't find the
//   list in the text, returns undefined, and the exact size does the work.
// - 907 the body of `fastSize` to `{}`: it returns undefined, nothing "fits",
//   and the fallback settles it with the exact size.
// - 935 `fastSize ?? exactSize` to `fastSize && exactSize`: with a sizer the
//   exact size is used, which is the number the fast one stands for.
//   CV38: the same line's `exactSize` side has no covering branch either. The
//   sizer returns undefined only when the marker it renders isn't found exactly
//   once in the text, and the marker is random and put in one place, so no
//   envelope gets there.
// - 941 the fallback condition to false, 942 `!truncated || ...` to false, 943
//   the fallback block to `{}` and 945 `count > 0 ? build(count) : undefined`
//   to false: the fallback only runs when the fast count is 0 or the sizer
//   disagrees with a real measurement of the text block. The sizer doesn't
//   disagree for text that JSON.stringify produced, and a count of 0 is 0 by
//   the exact size too.
//
// `largestFitting` binary-searches counts 1 to available - 1. It only moves
// `count` to a `mid` that fits and only lowers `high` below a `mid` that
// doesn't, so it ends on a count that fits whose successor doesn't (or
// available - 1, whose successor is the whole list, already known to be over).
// The two walks after it never find anything to do:
// - 931 `count + 1 < available && fits(count + 1)` to false, and its
//   `count += 1` (no coverage): the next count never fits.
// - 932 `count > 0 && !fits(count)` to false and to `count >= 0`, and its
//   `count -= 1` (no coverage): `count` above 0 was set by a fit. At 0 the
//   `>=` mutant takes one off when even the empty list is over the cap, giving
//   -1, which `count > 0 ? ... : undefined` treats like 0.
