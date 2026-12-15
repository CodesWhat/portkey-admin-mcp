/**
 * The declared page_size maximum is read from each schema once. It feeds the
 * continuation hint, and converting a schema to JSON Schema on every server
 * construction was about half of what building a server cost. Registrations go
 * through registerAllTools against a recording server.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { PortkeyService } from "../src/services/index.js";
import { registerAllTools, type ToolDomain } from "../src/tools/index.js";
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
