/**
 * Edge paths of the tool wrapper in src/tools/index.ts that the catalog and
 * protocol suites never reach: the continuation hint when no page_size maximum
 * is declared, when the offset overflows, and when the input is not an object;
 * the size cap on an {ok:false} envelope; the JSON Schema memo with no options;
 * a page_size schema the hint can't read; and the per-domain re-exports.
 * Registrations go through registerAllTools against a recording server, and
 * handlers are called directly so the arguments skip schema validation.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { PortkeyService } from "../src/services/index.js";
import * as toolsIndex from "../src/tools/index.js";
import {
	getJsonSchemaConversionCount,
	registerAllTools,
	type ToolDomain,
} from "../src/tools/index.js";
import { LOGGING_TOOL_SCHEMAS } from "../src/tools/logging.tools.js";

type Handler = (args: unknown, extra: unknown) => Promise<CallToolResult>;

interface Registered {
	config: Record<string, unknown>;
	handler: Handler;
}

function recordingServer(tools: Map<string, Registered>): McpServer {
	return {
		registerTool(
			name: string,
			config: Record<string, unknown>,
			handler: Handler,
		) {
			tools.set(name, { config, handler });
			return {};
		},
	} as unknown as McpServer;
}

function register(
	service: unknown = {},
	domains?: readonly ToolDomain[],
): Map<string, Registered> {
	const tools = new Map<string, Registered>();
	registerAllTools(
		recordingServer(tools),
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

const NARROW = /Narrow the request with filters or a shorter time range/;

/** The largest divisor of `offset` that is at most `max`, worked out by hand. */
function largestDivisor(offset: number, max: number): number {
	for (let size = Math.min(max, offset); size >= 1; size -= 1) {
		if (offset % size === 0) return size;
	}
	return 1;
}

interface Notice {
	truncated: boolean;
	returned: number;
	available: number;
	continuation: unknown;
}

function noticeOf(result: CallToolResult): Notice {
	const notice = result._meta?.["portkey/truncated"];
	assert.ok(notice, "result was not truncated");
	return notice as Notice;
}

/**
 * list_access_policies declares no page_size maximum (a bare z.number().int()),
 * so the continuation hint has to pick its own limit.
 */
async function truncatedPolicies(args: unknown, items = 2000) {
	process.env[LIMIT_ENV] = "6000";
	try {
		const policies = register({
			accessPolicies: {
				listAccessPolicies: async () => ({
					total: items,
					policies: Array.from({ length: items }, () => 1),
				}),
			},
		}).get("list_access_policies") as Registered;
		return await policies.handler(args, {});
	} finally {
		delete process.env[LIMIT_ENV];
	}
}

describe("continuation hint without a declared page_size maximum", () => {
	it("falls back to a limit of 100 when the call gave no page_size", async () => {
		const result = await truncatedPolicies({});
		const notice = noticeOf(result);
		assert.equal(notice.truncated, true);
		assert.ok(notice.returned > 100, "fixture must return more than 100");
		const next = notice.continuation as {
			page_size: number;
			current_page: number;
		};
		assert.equal(next.page_size * next.current_page, notice.returned);
		assert.equal(next.page_size, largestDivisor(notice.returned, 100));
	});

	it("raises the limit to the requested page_size", async () => {
		const result = await truncatedPolicies({ page_size: 400 });
		const notice = noticeOf(result);
		const next = notice.continuation as {
			page_size: number;
			current_page: number;
		};
		assert.equal(next.page_size * next.current_page, notice.returned);
		assert.equal(next.page_size, largestDivisor(notice.returned, 400));
	});

	it("caps the limit at 1000 however large page_size is", async () => {
		const result = await truncatedPolicies({ page_size: 5000 });
		const notice = noticeOf(result);
		assert.ok(notice.returned > 1000, "fixture must return more than 1000");
		const next = notice.continuation as {
			page_size: number;
			current_page: number;
		};
		assert.equal(next.page_size * next.current_page, notice.returned);
		assert.equal(next.page_size, largestDivisor(notice.returned, 1000));
		assert.ok(next.page_size <= 1000);
	});

	it("treats an input that is not an object as a first page", async () => {
		const result = await truncatedPolicies("not-an-object");
		const notice = noticeOf(result);
		const next = notice.continuation as {
			page_size: number;
			current_page: number;
		};
		assert.equal(next.page_size * next.current_page, notice.returned);
		assert.equal(next.page_size, largestDivisor(notice.returned, 100));
	});

	it("gives only the narrowing hint when the next offset overflows", async () => {
		const result = await truncatedPolicies({
			current_page: Number.MAX_SAFE_INTEGER - 1,
			page_size: 100,
		});
		const notice = noticeOf(result);
		assert.equal(typeof notice.continuation, "string");
		assert.match(notice.continuation as string, NARROW);
	});
});

describe("size cap on an {ok:false} envelope", () => {
	it("replaces an oversized failure envelope with the cap error instead of cutting it", async () => {
		process.env[LIMIT_ENV] = "1000";
		try {
			const entry = register({
				egressAllowlist: {
					getEgressAllowlistEntry: async () => ({
						ok: false,
						error: { message: "e".repeat(5000) },
					}),
				},
			}).get("get_egress_allowlist_entry") as Registered;
			const result = await entry.handler({ id: "a" }, {});
			assert.equal(result.isError, true);
			assert.equal(result._meta, undefined);
			const text = JSON.stringify(result.content);
			assert.match(text, /over the 1000-byte limit/);
			assert.match(text, /Nothing was truncated/);
			assert.ok(!text.includes("eeeeeeeeee"));
		} finally {
			delete process.env[LIMIT_ENV];
		}
	});
});

describe("JSON Schema memo", () => {
	it("converts once for repeated calls that pass no options", () => {
		const tool = register({}, ["egress-allowlist"]).get(
			"get_egress_allowlist_entry",
		) as Registered;
		const standard = (
			tool.config.inputSchema as {
				"~standard": {
					jsonSchema: {
						input: (options?: unknown) => Record<string, unknown>;
					};
				};
			}
		)["~standard"];
		const before = getJsonSchemaConversionCount();
		const first = standard.jsonSchema.input(undefined);
		const second = standard.jsonSchema.input();
		assert.equal(first.type, "object");
		assert.equal(second, first);
		assert.equal(getJsonSchemaConversionCount(), before + 1);
	});
});

describe("a page_size schema the hint can't read", () => {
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

	function assertStillRegistered(): void {
		const tools = register(
			{ logging: { createLogExport: async () => ({ id: "x", total: 1 }) } },
			["logging"],
		);
		assert.ok(tools.has("create_log_export"));
	}

	it("registers the tool when page_size is not a Zod schema", () => {
		withPageSize({ not: "a zod type" }, assertStillRegistered);
	});

	it("registers the tool when converting page_size to JSON Schema throws", () => {
		// zod's instanceof check reads _zod once, so the first read succeeds and
		// the JSON Schema conversion that follows hits the throw.
		const base = z.number();
		let reads = 0;
		const unconvertible = Object.create(base, {
			_zod: {
				get() {
					reads += 1;
					if (reads > 1) throw new Error("cannot convert");
					return base._zod;
				},
			},
		});
		withPageSize(unconvertible, () => {
			assertStillRegistered();
			assert.ok(reads > 1, "the conversion never read the schema");
		});
	});
});

describe("per-domain re-exports", () => {
	const REGISTRARS = [
		"registerAnalyticsTools",
		"registerAuditTools",
		"registerCollectionsTools",
		"registerConfigsTools",
		"registerGuardrailsTools",
		"registerIntegrationsTools",
		"registerKeysTools",
		"registerLabelsTools",
		"registerLimitsTools",
		"registerLoggingTools",
		"registerMcpIntegrationsTools",
		"registerMcpServersTools",
		"registerPartialsTools",
		"registerPromptsTools",
		"registerProvidersTools",
		"registerSecretReferencesTools",
		"registerTracingTools",
		"registerUsersTools",
		"registerWorkspacesTools",
	] as const;

	for (const name of REGISTRARS) {
		it(`${name} registers tools on a server passed to it directly`, () => {
			const registrar = (
				toolsIndex as unknown as Record<
					string,
					(server: McpServer, service: PortkeyService) => void
				>
			)[name];
			assert.equal(typeof registrar, "function");
			const tools = new Map<string, Registered>();
			registrar(recordingServer(tools), {} as PortkeyService);
			assert.ok(tools.size > 0, `${name} registered no tools`);
		});
	}
});
