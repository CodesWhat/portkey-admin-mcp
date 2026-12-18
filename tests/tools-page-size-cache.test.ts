/**
 * The declared page_size maximum is read from each schema once. It feeds the
 * continuation hint, and converting a schema to JSON Schema on every server
 * construction was about half of what building a server cost. Registrations go
 * through registerAllTools against a recording server.
 *
 * MT35b (scoped Stryker run 49520241202 on dev/0.16 at e9cc730) left 32
 * survivors in src/tools/index.ts from line 700 on. 26 are killed in the
 * "MT35b" blocks at the end of this file. These 6 cannot change observable
 * behaviour, so they have no test. Line numbers are those of that run.
 *
 * - 732 (catch block emptied) in readPageSizeMaximum: the function's return
 *   type is `number | undefined`, and falling out of an empty catch returns
 *   undefined, which is what the block returned.
 * - 752 `typeof value === "number"` to true in integerAtLeast: the next
 *   operand, Number.isSafeInteger, is false for every non-number without
 *   coercing it ("5", 5n, null and undefined all give false), so the typeof
 *   check never decides anything.
 * - 828 `result.isError` to false in truncateListResult: every result that
 *   reaches it has been through normalizeToolResult, and only jsonResult (never
 *   sets isError) or the catch path (content only) feed that. An isError result
 *   therefore always carries an ok:false envelope, which the check on line 830
 *   turns away the same way. No registered tool can return isError together
 *   with an ok:true envelope.
 * - 874:51 `count += 1` to `count -= 1` and 875:36 `count -= 1` to `count += 1`:
 *   the bodies of the two clean-up walks after the binary search, and neither
 *   body runs. The search ends with count equal to high, and high is either
 *   available - 1 or one below a count whose size check just failed, so
 *   fits(count + 1) is false or out of range. Every count the search sets
 *   passed fits(), so fits(count) is true for the second walk. Size depends only
 *   on the count and the input, so a deterministic request can't reach either
 *   body. This doesn't need size to grow with the count (the small-page note
 *   makes it non-monotonic), only that fits() gives the same answer twice.
 *   (Only the guards are tested, through the number of size checks.)
 * - 922 `redactValues = []` to `["Stryker was here"]` in wrapToolCallback: the
 *   only caller, createSafeToolServer, always passes an array (it has its own
 *   `= []` default), so the parameter default is never used.
 */
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it, mock } from "node:test";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Logger } from "../src/lib/logger.js";
import type { PortkeyService } from "../src/services/index.js";
import {
	getToolCatalog,
	registerAllTools,
	type ToolDomain,
} from "../src/tools/index.js";
import { LOGGING_TOOL_SCHEMAS } from "../src/tools/logging.tools.js";

type Handler = (args: unknown, extra: unknown) => Promise<CallToolResult>;

interface Registered {
	config: Record<string, unknown>;
	handler: Handler;
}

function register(
	service: unknown = {},
	domains?: readonly ToolDomain[],
): Map<string, Registered> {
	const tools = new Map<string, Registered>();
	const server = {
		registerTool(
			name: string,
			config: Record<string, unknown>,
			handler: Handler,
		) {
			tools.set(name, { config, handler });
			return {};
		},
	} as unknown as McpServer;
	registerAllTools(
		server,
		service as PortkeyService,
		domains ? { domains } : {},
	);
	return tools;
}

const LIMIT_ENV = "PORTKEY_MAX_TOOL_RESULT_BYTES";
const inheritedLimit = process.env[LIMIT_ENV];

before(() => {
	delete process.env[LIMIT_ENV];
});

after(() => {
	if (inheritedLimit === undefined) delete process.env[LIMIT_ENV];
	else process.env[LIMIT_ENV] = inheritedLimit;
});

/** A schema that counts how often zod looks inside it. */
function countingSchema(base: z.ZodType): {
	schema: z.ZodType;
	reads: () => number;
} {
	let reads = 0;
	const schema = Object.create(base, {
		_zod: {
			get() {
				reads += 1;
				return base._zod;
			},
		},
	}) as z.ZodType;
	return { schema, reads: () => reads };
}

describe("declared page_size maximum cache", () => {
	function withPageSize(replacement: unknown, run: () => void): void {
		const shape = LOGGING_TOOL_SCHEMAS.createLogExport as Record<
			string,
			unknown
		>;
		const original = shape.page_size;
		// Warm the registration caches first so the swap only reaches pagingFor.
		register({}, ["logging"]);
		shape.page_size = replacement;
		try {
			run();
		} finally {
			shape.page_size = original;
		}
	}

	it("converts a schema that declares a maximum once across constructions", () => {
		const counted = countingSchema(z.number().int().max(50).optional());
		withPageSize(counted.schema, () => {
			register({}, ["logging"]);
			const afterFirst = counted.reads();
			assert.ok(afterFirst > 0, "the first construction never read the schema");
			register({}, ["logging"]);
			register({}, ["logging"]);
			assert.equal(counted.reads(), afterFirst);
		});
	});

	it("caches a schema that declares no maximum too", () => {
		const counted = countingSchema(z.number().int().optional());
		withPageSize(counted.schema, () => {
			register({}, ["logging"]);
			const afterFirst = counted.reads();
			assert.ok(afterFirst > 0, "the first construction never read the schema");
			register({}, ["logging"]);
			assert.equal(counted.reads(), afterFirst);
		});
	});

	it("caches a schema that can't be converted", () => {
		const base = z.number();
		let reads = 0;
		let throwing = false;
		const unconvertible = Object.create(base, {
			_zod: {
				get() {
					reads += 1;
					if (throwing && reads > 1) throw new Error("cannot convert");
					return base._zod;
				},
			},
		});
		withPageSize(unconvertible, () => {
			throwing = true;
			register({}, ["logging"]);
			const afterFirst = reads;
			assert.ok(afterFirst > 1, "the conversion never read the schema");
			register({}, ["logging"]);
			assert.equal(reads, afterFirst);
		});
	});

	it("reads a schema again when a different one takes its place", () => {
		const first = countingSchema(z.number().int().max(50).optional());
		const second = countingSchema(z.number().int().max(60).optional());
		withPageSize(first.schema, () => {
			register({}, ["logging"]);
			const firstReads = first.reads();
			const shape = LOGGING_TOOL_SCHEMAS.createLogExport as Record<
				string,
				unknown
			>;
			shape.page_size = second.schema;
			register({}, ["logging"]);
			assert.ok(second.reads() > 0);
			assert.equal(first.reads(), firstReads);
		});
	});

	it("gives the same continuation hint on a second construction", async () => {
		// list_mcp_integrations declares a page_size maximum of 1000, so a hint on
		// its first page can use the whole offset as the page size. Without the
		// declared maximum it would settle for a divisor of at most 100.
		process.env[LIMIT_ENV] = "40000";
		try {
			const hints: unknown[] = [];
			for (let construction = 0; construction < 2; construction += 1) {
				const tools = register({
					mcpIntegrations: {
						listMcpIntegrations: async () => ({
							total: 2000,
							has_more: true,
							data: Array.from({ length: 2000 }, (_, index) => ({
								id: `integration-${index}`,
								name: `Integration ${index}`,
								slug: `integration-${index}`,
							})),
						}),
					},
				});
				const listIntegrations = tools.get(
					"list_mcp_integrations",
				) as Registered;
				const result = await listIntegrations.handler({}, {});
				const notice = result._meta?.["portkey/truncated"] as {
					returned: number;
					continuation: { page_size: number; current_page: number };
				};
				assert.ok(notice, "result was not truncated");
				assert.ok(
					notice.returned > 100 && notice.returned <= 500,
					"fixture must land between the fallback limit and the declared maximum",
				);
				assert.deepEqual(notice.continuation, {
					page_size: notice.returned,
					current_page: 1,
				});
				hints.push(notice.continuation);
			}
			assert.deepEqual(hints[1], hints[0]);
		} finally {
			delete process.env[LIMIT_ENV];
		}
	});
});

const META_KEY = "portkey/truncated";

interface Notice {
	truncated: true;
	returned: number;
	available: number;
	total?: number;
	reason: string;
	continuation: unknown;
}

const NARROW_HINT = `Narrow the request with filters or a shorter time range, or raise ${LIMIT_ENV}.`;
const UNKNOWN_PAGE_SIZE_HINT = `The page size in effect isn't known (the call gave current_page without page_size, and the upstream default isn't documented per tool), so no paging call is offered. ${NARROW_HINT}`;

function noticeOf(result: CallToolResult): Notice | undefined {
	return result._meta?.[META_KEY] as Notice | undefined;
}

/** The message of an error result, from its ok:false envelope. */
function errorMessageOf(result: CallToolResult): string {
	const envelope = result.structuredContent as {
		ok: boolean;
		error: { message: string };
	};
	assert.equal(envelope.ok, false);
	return envelope.error.message;
}

/** Each truncation logs a warning, and the limit search makes dozens. */
function silenceTruncationWarnings(): void {
	let warn: { mock: { restore(): void } } | undefined;
	before(() => {
		warn = mock.method(Logger, "warn", () => {});
	});
	after(() => {
		warn?.mock.restore();
	});
}

/** list_mcp_servers declares a page_size maximum of 100. Every item is the same size. */
function serversTool(count: number): Registered {
	const data = Array.from({ length: count }, (_, index) => ({
		id: `server-${String(index).padStart(4, "0")}`,
		name: "n".repeat(600),
	}));
	return register({
		mcpServers: { listMcpServers: async () => ({ total: count, data }) },
	}).get("list_mcp_servers") as Registered;
}

/** Items the call keeps at a limit: none for the cap error, Infinity when uncut. */
async function keptAt(
	tool: Registered,
	input: unknown,
	limit: number,
): Promise<number> {
	process.env[LIMIT_ENV] = String(limit);
	const result = await tool.handler(input, {});
	if (result.isError === true) return 0;
	return noticeOf(result)?.returned ?? Number.POSITIVE_INFINITY;
}

/**
 * Leaves the limit at the smallest value that keeps `wanted` items for this
 * call, and returns the notice of that call. The item sizes are equal, so the
 * size of a cut grows with its count and one limit keeps exactly that many.
 */
async function truncatedTo(
	tool: Registered,
	input: unknown,
	wanted: number,
): Promise<Notice> {
	let low = 1;
	let high = 1 << 24;
	while (low < high) {
		const middle = Math.floor((low + high) / 2);
		if ((await keptAt(tool, input, middle)) >= wanted) high = middle;
		else low = middle + 1;
	}
	process.env[LIMIT_ENV] = String(low);
	const notice = noticeOf(await tool.handler(input, {}));
	assert.ok(notice, "the call was not truncated");
	assert.equal(notice.returned, wanted, "no limit keeps exactly that many");
	return notice;
}

describe("MT35b continuation hints", () => {
	silenceTruncationWarnings();
	afterEach(() => {
		delete process.env[LIMIT_ENV];
	});

	it("names no paging call when page_size is not a positive integer", async () => {
		for (const pageSize of [2.5, "5", 0, -3, null]) {
			const notice = await truncatedTo(
				serversTool(60),
				{ current_page: 1, page_size: pageSize },
				20,
			);
			assert.equal(
				notice.continuation,
				UNKNOWN_PAGE_SIZE_HINT,
				`page_size ${JSON.stringify(pageSize)}`,
			);
		}
	});

	it("takes a page_size of exactly 1", async () => {
		// One item per page, so page 1 starts at item 1 and the next unseen item
		// is 1 + 20.
		const notice = await truncatedTo(
			serversTool(60),
			{ current_page: 1, page_size: 1 },
			20,
		);
		assert.deepEqual(notice.continuation, { page_size: 21, current_page: 1 });
	});

	it("treats a current_page that is not a non-negative integer as the first page", async () => {
		for (const currentPage of [-1, 2.5, "2", null]) {
			const notice = await truncatedTo(
				serversTool(60),
				{ current_page: currentPage, page_size: 10 },
				20,
			);
			assert.deepEqual(
				notice.continuation,
				{ page_size: 20, current_page: 1 },
				`current_page ${JSON.stringify(currentPage)}`,
			);
		}
	});

	it("takes a current_page of exactly 0 without needing a page_size", async () => {
		const notice = await truncatedTo(serversTool(60), { current_page: 0 }, 20);
		assert.deepEqual(notice.continuation, { page_size: 20, current_page: 1 });
	});

	it("gives a page size of exactly 5 without a note, however much came back", async () => {
		// Page 1 of 494 starts at item 494, so 11 more items put the next one at
		// 505 = 5 * 101. The largest divisor of 505 up to 100 is 5. 5 is not under
		// the floor of 5, and 2 * 5 is under the 11 that came back.
		const notice = await truncatedTo(
			serversTool(60),
			{ current_page: 1, page_size: 494 },
			11,
		);
		assert.deepEqual(notice.continuation, { page_size: 5, current_page: 101 });
	});

	it("gives a page size of exactly half of what came back without a note", async () => {
		// 198 + 4 = 202 = 2 * 101, so the page size is 2, which is under the floor
		// but exactly half of the 4 items that came back.
		const notice = await truncatedTo(
			serversTool(60),
			{ current_page: 1, page_size: 198 },
			4,
		);
		assert.deepEqual(notice.continuation, { page_size: 2, current_page: 101 });
	});

	it("adds the note when the page size is under the floor and under half of what came back", async () => {
		const notice = await truncatedTo(
			serversTool(60),
			{ current_page: 1, page_size: 197 },
			5,
		);
		assert.deepEqual(notice.continuation, {
			page_size: 2,
			current_page: 101,
			note: `Offset 202 only divides into pages of 2. ${NARROW_HINT}`,
		});
	});
});

describe("MT35b truncation search", () => {
	silenceTruncationWarnings();
	afterEach(() => {
		delete process.env[LIMIT_ENV];
	});

	// 100 items need about log2(100) size checks to find the cut. A walk from
	// either end, or a search that starts past the list, would need more. Every
	// size check builds a continuation, which reads current_page once, so the
	// reads count the checks. Cutting to 37 takes six probes, one look at 38 and
	// one at 37. Cutting to 99 takes seven probes and one look at 99. Each is
	// followed by the build of the result that is returned.
	for (const kept of [37, 99]) {
		it(`finds a cut of ${kept} of 100 items with at most 8 size checks`, async () => {
			const tool = serversTool(100);
			await truncatedTo(tool, {}, kept);
			const limit = process.env[LIMIT_ENV];

			let reads = 0;
			const input: Record<string, unknown> = {};
			Object.defineProperty(input, "current_page", {
				enumerable: true,
				get() {
					reads += 1;
					return 0;
				},
			});

			delete process.env[LIMIT_ENV];
			assert.equal(noticeOf(await tool.handler(input, {})), undefined);
			assert.equal(reads, 0, "an uncut call reads current_page");

			process.env[LIMIT_ENV] = limit;
			const result = await tool.handler(input, {});
			assert.equal(noticeOf(result)?.returned, kept);
			// An upper bound, so a refactor that reads current_page less often still
			// passes. The mutants this kills (868, 874) each add a probe and read 10.
			assert.ok(
				reads <= 9,
				`expected at most 9 current_page reads, got ${reads}`,
			);
		});
	}
});

describe("MT35b size cap", () => {
	silenceTruncationWarnings();
	afterEach(() => {
		delete process.env[LIMIT_ENV];
	});

	function restrictionsTool(payload: unknown): Registered {
		return register({
			logging: { getLogExportFieldRestrictions: async () => payload },
		}).get("get_log_export_field_restrictions") as Registered;
	}

	const rows = Array.from({ length: 100 }, (_, index) => ({
		id: `row-${index}`,
		pad: "p".repeat(600),
	}));

	it("cuts a list on an ok:true envelope but not on an ok:false one", async () => {
		process.env[LIMIT_ENV] = "20000";

		const success = await restrictionsTool({ ok: true, data: rows }).handler(
			{},
			{},
		);
		assert.notEqual(success.isError, true);
		assert.ok(noticeOf(success), "the ok:true list was not cut");

		const failure = await restrictionsTool({
			ok: false,
			error: { message: "upstream said no" },
			data: rows,
		}).handler({}, {});
		assert.equal(failure.isError, true);
		assert.equal(failure._meta, undefined);
		assert.match(
			errorMessageOf(failure),
			/^Tool "get_log_export_field_restrictions" produced a \d+-byte result, over the 20000-byte limit/,
		);
	});

	it("ends the cap error after the last sentence when the tool has no body option", async () => {
		const tool = restrictionsTool({ blob: "b".repeat(5000) });
		const free = await tool.handler({}, {});
		const freeText = (free.content[0] as { text: string }).text;
		const bytes =
			Buffer.byteLength(JSON.stringify(freeText)) + Buffer.byteLength(freeText);

		process.env[LIMIT_ENV] = "1000";
		const result = await tool.handler({}, {});
		assert.equal(result.isError, true);
		assert.equal(
			errorMessageOf(result),
			`Tool "get_log_export_field_restrictions" produced a ${bytes}-byte result, over the 1000-byte limit (${LIMIT_ENV}). Nothing was truncated. Narrow the request with filters, a smaller page_size or a shorter time range, or raise the limit.`,
		);
	});
});

describe("MT35b schema patch and catalog", () => {
	type Standard = {
		"~standard": {
			jsonSchema: {
				input: (options: unknown) => Record<string, unknown>;
			};
		};
	};

	it("publishes minProperties without adding a workspace_overrides rule the schema lacks", () => {
		const schema = register().get("update_security_permissions")?.config
			.inputSchema as Standard;
		const { input } = schema["~standard"].jsonSchema;

		const real = input({ target: "draft-07" });
		assert.equal(real.minProperties, 1);
		const overrides = (
			real.properties as Record<string, { minProperties?: number }>
		).workspace_overrides;
		assert.equal(overrides?.minProperties, 1);

		// The same conversion with the workspace_overrides property removed from
		// the generated schema, as for a schema that never had one.
		const without = input({
			target: "draft-07",
			libraryOptions: {
				override: (context: {
					path: unknown[];
					jsonSchema: { properties?: Record<string, unknown> };
				}) => {
					if (context.path.length === 0 && context.jsonSchema.properties) {
						delete context.jsonSchema.properties.workspace_overrides;
					}
				},
			},
		});
		assert.equal(without.minProperties, 1);
		const properties = without.properties as Record<string, unknown>;
		assert.ok(Object.keys(properties).length > 0);
		assert.equal("workspace_overrides" in properties, false);
	});

	// CV38: the `isRecord(properties)` false arm of the update_security_permissions
	// patch, reached by a conversion that leaves no properties map at all.
	it("publishes minProperties and no properties when the generated schema has none", () => {
		const schema = register().get("update_security_permissions")?.config
			.inputSchema as Standard;
		const { input } = schema["~standard"].jsonSchema;

		// The conversion is memoized on the JSON of its options, which leaves out
		// the override function, so a different target keeps this run out of the
		// cached result of the test above.
		const bare = input({
			target: "draft-2020-12",
			libraryOptions: {
				override: (context: {
					path: unknown[];
					jsonSchema: { properties?: Record<string, unknown> };
				}) => {
					if (context.path.length === 0) {
						delete context.jsonSchema.properties;
					}
				},
			},
		});
		assert.equal(bare.minProperties, 1);
		assert.equal("properties" in bare, false);
	});

	it("builds the tool catalog once and serves the same map after that", () => {
		const first = getToolCatalog();
		assert.ok(first.size > 0);
		assert.equal(getToolCatalog(), first);
	});
});
