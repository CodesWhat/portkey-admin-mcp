/**
 * Guards in src/tools/index.ts that the catalog and protocol suites let slip
 * past a hand mutation: domain selection, annotation inference, the
 * enterprise note, the result envelope, the response cap, and the schema
 * caches. Registrations go through registerAllTools against a recording
 * server so each assertion sees exactly what the wrapper produced.
 */
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Logger } from "../src/lib/logger.js";
import type { PortkeyService } from "../src/services/index.js";
import {
	isToolDomain,
	normalizeToolDomains,
	registerAllTools,
	TOOL_DOMAIN_NAMES,
	type ToolDomain,
} from "../src/tools/index.js";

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

function egressEntry(result: unknown) {
	return register({
		egressAllowlist: { getEgressAllowlistEntry: async () => result },
	}).get("get_egress_allowlist_entry") as Registered;
}

function egressFailure(error: unknown) {
	return register({
		egressAllowlist: {
			getEgressAllowlistEntry: async () => {
				throw error;
			},
		},
	}).get("get_egress_allowlist_entry") as Registered;
}

const TOOL = "get_egress_allowlist_entry";
const LIMIT_ENV = "PORTKEY_MAX_TOOL_RESULT_BYTES";
const inheritedLimit = process.env[LIMIT_ENV];

// Every suite here measures result envelopes, so a cap inherited from the
// shell would turn their payloads into oversized-result errors.
before(() => {
	delete process.env[LIMIT_ENV];
});

after(() => {
	if (inheritedLimit === undefined) delete process.env[LIMIT_ENV];
	else process.env[LIMIT_ENV] = inheritedLimit;
});

describe("domain selection", () => {
	it("recognises only registered domain names", () => {
		assert.equal(isToolDomain("configs"), true);
		assert.equal(isToolDomain("not-a-domain"), false);
		assert.equal(isToolDomain("toString"), false);
		assert.equal(isToolDomain(""), false);
	});

	it("normalizes to registrar order and drops duplicates", () => {
		assert.deepEqual(
			normalizeToolDomains(["mcp-servers", "configs", "configs", "users"]),
			["users", "configs", "mcp-servers"],
		);
		assert.deepEqual(normalizeToolDomains([]), []);
		assert.deepEqual(
			normalizeToolDomains([...TOOL_DOMAIN_NAMES].reverse()),
			TOOL_DOMAIN_NAMES,
		);
	});

	it("registers every tool without a selection and none for an empty one", () => {
		const all = register();
		assert.ok(all.size > 100);
		assert.equal(register({}, []).size, 0);
	});

	it("registers only the selected domains", () => {
		const configs = register({}, ["configs"]);
		assert.ok(configs.has("list_configs"));
		assert.ok(!configs.has(TOOL));
		const both = register({}, ["configs", "egress-allowlist"]);
		assert.ok(both.has("list_configs"));
		assert.ok(both.has(TOOL));
		assert.ok(!both.has("list_collections"));
	});
});

describe("annotation inference", () => {
	const cases: Array<[string, boolean, boolean, boolean]> = [
		["get_egress_allowlist_entry", true, false, true],
		["list_egress_allowlist", true, false, true],
		["validate_completion_metadata", true, false, true],
		["render_prompt", true, false, true],
		["download_log_export", true, false, true],
		["delete_config", false, true, false],
		["remove_workspace_member", false, true, false],
		["cancel_log_export", false, true, false],
		["reset_usage_limit_entity", false, true, false],
		["update_collection", false, true, false],
		["archive_deployment", false, true, false],
		["create_collection", false, false, false],
	];

	it("derives the four hints from the tool name prefix", () => {
		const tools = register();
		for (const [name, readOnly, destructive, idempotent] of cases) {
			const annotations = tools.get(name)?.config.annotations;
			assert.deepEqual(
				annotations,
				{
					readOnlyHint: readOnly,
					destructiveHint: destructive,
					idempotentHint: idempotent,
					openWorldHint: true,
				},
				name,
			);
		}
	});

	it("lets a tool's own annotations override the inferred ones", () => {
		const annotations = register().get("get_organisation_defaults")?.config
			.annotations as Record<string, unknown>;
		assert.equal(annotations.title, "Get Organisation Guardrail Defaults");
		assert.equal(annotations.readOnlyHint, true);
		const override = register().get("update_access_policy")?.config
			.annotations as Record<string, unknown>;
		assert.equal(override.destructiveHint, true);
	});
});

describe("enterprise note", () => {
	const NOTE = "Enterprise-gated. Returns 403 on non-Enterprise Portkey plans.";

	it("is appended once to gated tools and never to the rest", () => {
		const tools = register();
		for (const name of [
			"get_cost_analytics",
			"list_deployments",
			"list_audit_logs",
			"update_encryption_settings",
			"list_scim_groups",
		]) {
			const description = tools.get(name)?.config.description as string;
			assert.ok(description.endsWith(` ${NOTE}`), name);
			assert.equal(description.split(NOTE).length, 2, name);
		}
		for (const name of ["list_configs", TOOL, "create_collection"]) {
			const description = tools.get(name)?.config.description as string;
			assert.ok(!description.includes("Enterprise-gated"), name);
		}
	});
});

describe("result envelope", () => {
	it("wraps a plain payload as ok/data and mirrors it in the text", async () => {
		const result = await egressEntry({ id: "e1" }).handler({ id: "e1" }, {});
		assert.deepEqual(result.structuredContent, {
			ok: true,
			data: { id: "e1" },
		});
		assert.deepEqual(result.content, [
			{ type: "text", text: JSON.stringify({ ok: true, data: { id: "e1" } }) },
		]);
		assert.notEqual(result.isError, true);
	});

	it("passes a complete envelope through without nesting it", async () => {
		const ok = { ok: true, data: { x: 1 } };
		assert.deepEqual(
			(await egressEntry(ok).handler({ id: "e" }, {})).structuredContent,
			ok,
		);
		const failed = { ok: false, error: { message: "nope", details: [1] } };
		assert.deepEqual(
			(await egressEntry(failed).handler({ id: "e" }, {})).structuredContent,
			failed,
		);
	});

	it("wraps lookalikes that fail the envelope shape check", async () => {
		for (const lookalike of [
			{ ok: "yes", data: 1 },
			{ ok: true },
			{ ok: false, error: { message: 5 } },
			{ ok: false, error: "boom" },
			{ ok: false },
		]) {
			const result = await egressEntry(lookalike).handler({ id: "e" }, {});
			assert.deepEqual(
				result.structuredContent,
				{ ok: true, data: lookalike },
				JSON.stringify(lookalike),
			);
		}
	});

	it("keeps the original payload rather than a re-parsed copy", async () => {
		const when = new Date(0);
		const result = await egressEntry({ when, gone: undefined }).handler(
			{ id: "e" },
			{},
		);
		const data = (result.structuredContent as { data: { when: unknown } }).data;
		assert.equal(data.when, when);
	});

	it("parses array and scalar payloads from their text", async () => {
		assert.deepEqual(
			(await egressEntry([1, 2]).handler({ id: "e" }, {})).structuredContent,
			{ ok: true, data: [1, 2] },
		);
		assert.deepEqual(
			(await egressEntry("hi").handler({ id: "e" }, {})).structuredContent,
			{ ok: true, data: "hi" },
		);
	});
});

describe("error wrapping", () => {
	it("reports a thrown error as a failed envelope and logs the tool name", async (t) => {
		const error = t.mock.method(Logger, "error", () => {});
		const result = await egressFailure(new Error("boom")).handler(
			{ id: "e" },
			{},
		);
		const text = `Tool "${TOOL}" failed: boom`;
		assert.equal(result.isError, true);
		assert.deepEqual(result.structuredContent, {
			ok: false,
			error: { message: text },
		});
		assert.equal(error.mock.callCount(), 1);
		assert.deepEqual(error.mock.calls[0]?.arguments, [
			"Tool callback failed",
			{ error: "boom", metadata: { toolName: TOOL } },
		]);
	});

	it("falls back to String() for empty messages and non-errors", async (t) => {
		t.mock.method(Logger, "error", () => {});
		const empty = await egressFailure(new Error("")).handler({ id: "e" }, {});
		assert.deepEqual(empty.structuredContent, {
			ok: false,
			error: { message: `Tool "${TOOL}" failed: Error` },
		});
		const text = await egressFailure("plain").handler({ id: "e" }, {});
		assert.deepEqual(text.structuredContent, {
			ok: false,
			error: { message: `Tool "${TOOL}" failed: plain` },
		});
	});

	async function zodMessage(
		issues: Array<{ path: Array<string | number>; message: string }>,
	): Promise<string> {
		const error = new z.ZodError(
			issues.map((issue) => ({ code: "custom" as const, ...issue })),
		);
		const result = await egressFailure(error).handler({ id: "e" }, {});
		return (result.structuredContent as { error: { message: string } }).error
			.message;
	}

	it("flattens validation failures into field: message sentences", async (t) => {
		t.mock.method(Logger, "error", () => {});
		const prefix = `Invalid arguments for "${TOOL}": `;
		assert.equal(
			await zodMessage([{ path: ["a", 0, "b"], message: "Required" }]),
			`${prefix}a.0.b: Required`,
		);
		assert.equal(
			await zodMessage([
				{ path: ["a"], message: "Required" },
				{ path: ["b"], message: "Too short" },
			]),
			`${prefix}a: Required; b: Too short`,
		);
	});

	it("omits the path only when the message names it as a whole word", async (t) => {
		t.mock.method(Logger, "error", () => {});
		const prefix = `Invalid arguments for "${TOOL}": `;
		assert.equal(
			await zodMessage([{ path: ["id"], message: "id is required" }]),
			`${prefix}id is required`,
		);
		assert.equal(
			await zodMessage([{ path: ["id"], message: "Invalid input" }]),
			`${prefix}id: Invalid input`,
		);
		assert.equal(
			await zodMessage([{ path: [], message: "!!" }]),
			`${prefix}!!`,
		);
	});

	it("treats the path literally when matching the message", async (t) => {
		t.mock.method(Logger, "error", () => {});
		const prefix = `Invalid arguments for "${TOOL}": `;
		assert.equal(
			await zodMessage([{ path: ["a.b"], message: "aXb is bad" }]),
			`${prefix}a.b: aXb is bad`,
		);
		assert.equal(
			await zodMessage([{ path: ["a(b"], message: "bad" }]),
			`${prefix}a(b: bad`,
		);
	});
});

describe("response cap", () => {
	afterEach(() => {
		delete process.env[LIMIT_ENV];
	});

	it("allows a result exactly at the limit and rejects one byte over", async () => {
		const tool = egressEntry({ id: "boundary" });
		const free = await tool.handler({ id: "e" }, {});
		const text = (free.content[0] as { text: string }).text;
		const bytes =
			Buffer.byteLength(JSON.stringify(text)) + Buffer.byteLength(text);

		process.env[LIMIT_ENV] = String(bytes);
		const atLimit = await tool.handler({ id: "e" }, {});
		assert.notEqual(atLimit.isError, true);

		process.env[LIMIT_ENV] = String(bytes - 1);
		const over = await tool.handler({ id: "e" }, {});
		assert.equal(over.isError, true);
		assert.match(
			(over.content[0] as { text: string }).text,
			new RegExp(
				`produced a ${bytes}-byte result, over the ${bytes - 1}-byte limit`,
			),
		);
		assert.equal((over.structuredContent as { ok: boolean }).ok, false);
	});
});

describe("schema registration", () => {
	it("serves one patched input schema object across servers", () => {
		const first = register().get("update_organisation_settings");
		const second = register().get("update_organisation_settings");
		assert.ok(first && second);
		assert.equal(first.config.inputSchema, second.config.inputSchema);
	});

	it("serves one typed output schema object across servers", () => {
		const first = register().get("rotate_api_key");
		const second = register().get("rotate_api_key");
		assert.ok(first && second);
		assert.equal(first.config.outputSchema, second.config.outputSchema);
	});

	type Standard = {
		"~standard": {
			jsonSchema: {
				input: (options: unknown) => Record<string, unknown>;
				output: (options: unknown) => Record<string, unknown>;
			};
			validate: (value: unknown) => unknown;
		};
	};

	it("caches conversions per option set instead of per schema", () => {
		const schema = register().get("list_configs")?.config
			.inputSchema as Standard;
		const { input } = schema["~standard"].jsonSchema;
		const draft7 = input({ target: "draft-07" });
		const draft2020 = input({ target: "draft-2020-12" });
		assert.notDeepEqual(draft7, draft2020);
		assert.equal(input({ target: "draft-07" }), draft7);
		assert.equal(input({ target: "draft-2020-12" }), draft2020);
	});

	it("applies the minProperties patch to input conversions only", () => {
		const schema = register().get("update_auth_domain")?.config
			.inputSchema as Standard;
		const { input, output } = schema["~standard"].jsonSchema;
		assert.equal(input({ target: "draft-07" }).minProperties, 2);
		assert.equal(output({ target: "draft-07" }).minProperties, undefined);
	});

	async function validates(tool: string, value: unknown): Promise<boolean> {
		const schema = register().get(tool)?.config.outputSchema as Standard;
		const result = (await schema["~standard"].validate(value)) as {
			issues?: unknown[];
		};
		return result.issues === undefined;
	}

	it("keeps the data payload optional on typed output schemas", async () => {
		assert.equal(
			await validates("delete_secret_reference", {
				ok: false,
				error: { message: "x" },
			}),
			true,
		);
		assert.equal(await validates(TOOL, { ok: true }), true);
	});

	it("enforces the typed success payloads", async () => {
		assert.equal(
			await validates("delete_secret_reference", {
				ok: true,
				data: { message: "gone", success: false },
			}),
			false,
		);
		assert.equal(
			await validates("delete_secret_reference", {
				ok: true,
				data: { message: "gone", success: true },
			}),
			true,
		);
		assert.equal(
			await validates("list_secret_references", {
				ok: true,
				data: { total: -1, secret_references: [] },
			}),
			false,
		);
		assert.equal(
			await validates("list_secret_references", {
				ok: true,
				data: { total: 0, secret_references: [] },
			}),
			true,
		);
	});
});
