/**
 * Guards in src/tools/index.ts that the catalog and protocol suites let slip
 * past a hand mutation: domain selection, annotation inference, the
 * enterprise note, the result envelope, the response cap, and the schema
 * caches. Registrations go through registerAllTools against a recording
 * server so each assertion sees exactly what the wrapper produced.
 *
 * MT35a (scoped Stryker run 49520241202 on dev/0.16 at e9cc730) left 31
 * survivors in src/tools/index.ts lines 260-670. 17 are killed in the
 * "MT35a envelope seams" block and the escapeRegExp case under "error
 * wrapping". These 14 cannot change observable behaviour, so they have no
 * test. Line numbers are those of that run.
 *
 * - 267 (block emptied) and 268 (`false` to `true`) in isToolAnnotationsLike:
 *   the guard only fires for an empty annotations object or one with an
 *   unrecognised key. Every registrar passes annotations built from the five
 *   known keys, createSafeToolServer is not exported, and a registrar can't be
 *   swapped for a test one, so no registration reaches the branch.
 * - 318 (block emptied) in augmentToolDescription: it skips a description that
 *   already ends in the enterprise note. The registrars pass fixed literals,
 *   none contains the note, and each is registered once, so the check never
 *   sees a description that already carries it.
 * - 570 (catch block emptied) in tryParseJson: an empty catch falls off the
 *   end of the function and returns undefined, the same value as the explicit
 *   `return undefined`.
 * - 576 (`content?.[0]` to `content[0]`), 577 (two mutants: the `type ===
 *   "text"` check to true, and `first?.type` to `first.type`), 582 (condition
 *   to false, and its block emptied), 595 (condition to false, and its block
 *   emptied), 596 (the object and the message string emptied): all
 *   need a result whose content is missing or empty, or whose first block is
 *   not text. Every callback returns jsonResult(), which always builds one text
 *   block, and the wrapper's own error results are literal text blocks that
 *   redactResultValues keeps as text. So content, content[0] and its text are
 *   always present when these run, and for a text block the type check is
 *   always true.
 * - 653 (`?? ""` to a string) in measureToolResultBytes: the same invariant.
 *   The size cap only measures a result normalizeToolResult just built, which
 *   always starts with a text block, so the fallback is never evaluated.
 */
import assert from "node:assert/strict";
import {
	after,
	afterEach,
	before,
	describe,
	it,
	type TestContext,
} from "node:test";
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
		// The escape has to keep the metacharacter: with it dropped the pattern
		// becomes "ab" and no longer finds the path the message does name.
		assert.equal(
			await zodMessage([{ path: ["a.b"], message: "a.b is bad" }]),
			`${prefix}a.b is bad`,
		);
		assert.equal(
			await zodMessage([{ path: ["a(b"], message: "a(b is bad" }]),
			`${prefix}a(b is bad`,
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

describe("MT35a envelope seams", () => {
	const originalParse = JSON.parse;
	const FAILURE_TEXT = `Tool "${TOOL}" failed: boom`;

	afterEach(() => {
		delete process.env[LIMIT_ENV];
	});

	// Tool callbacks all return jsonResult(), whose text is always valid JSON,
	// and the wrapper's own error text is never JSON. So the parse step is
	// stubbed for one exact text to reach the branches that guard a callback
	// returning something else. Every other text parses as usual.
	function parseTextAs(
		t: TestContext,
		text: string,
		outcome: () => unknown,
	): void {
		t.mock.method(JSON, "parse", (input: string, reviver?: never) =>
			input === text ? outcome() : originalParse.call(JSON, input, reviver),
		);
	}

	async function failureEnvelope(): Promise<unknown> {
		const result = await egressFailure(new Error("boom")).handler(
			{ id: "e" },
			{},
		);
		assert.equal(result.isError, true);
		assert.deepEqual(result.content, [
			{
				type: "text",
				text: JSON.stringify(result.structuredContent),
			},
		]);
		return result.structuredContent;
	}

	it("wraps a text that is not JSON as { message }", async (t) => {
		parseTextAs(t, "[1,2]", () => {
			throw new SyntaxError("not json");
		});
		const result = await egressEntry([1, 2]).handler({ id: "e" }, {});
		const envelope = { ok: true, data: { message: "[1,2]" } };
		assert.deepEqual(result.structuredContent, envelope);
		assert.deepEqual(result.content, [
			{ type: "text", text: JSON.stringify(envelope) },
		]);
	});

	it("keeps a JSON null payload as null", async () => {
		const result = await egressEntry(null).handler({ id: "e" }, {});
		assert.deepEqual(result.structuredContent, { ok: true, data: null });
	});

	it("lifts a string message out of a JSON error text and keeps the object as details", async (t) => {
		t.mock.method(Logger, "error", () => {});
		const parsed = { message: "upstream said no", code: 7 };
		parseTextAs(t, FAILURE_TEXT, () => parsed);
		assert.deepEqual(await failureEnvelope(), {
			ok: false,
			error: { message: "upstream said no", details: parsed },
		});
	});

	it("keeps the raw text when the JSON error has no string message", async (t) => {
		t.mock.method(Logger, "error", () => {});
		let parsed: unknown;
		parseTextAs(t, FAILURE_TEXT, () => parsed);
		for (const value of [{ code: 7 }, { message: 5 }, [1], null, "str", 5]) {
			parsed = value;
			assert.deepEqual(
				await failureEnvelope(),
				{ ok: false, error: { message: FAILURE_TEXT, details: value } },
				JSON.stringify(value),
			);
		}
	});

	it("carries no details when the error text is not JSON", async (t) => {
		t.mock.method(Logger, "error", () => {});
		assert.deepEqual(await failureEnvelope(), {
			ok: false,
			error: { message: FAILURE_TEXT },
		});
	});

	describe("include_bodies hint on an oversized error", () => {
		const HINT = "include_bodies: false";

		async function oversizedLogError(
			t: TestContext,
			args: unknown,
		): Promise<string> {
			t.mock.method(Logger, "error", () => {});
			process.env[LIMIT_ENV] = "100";
			const result = await (
				register({}, ["logging"]).get("get_log") as Registered
			).handler(args, {});
			assert.equal(result.isError, true);
			const text = (result.content[0] as { text: string }).text;
			assert.match(text, /over the 100-byte limit/);
			return text;
		}

		it("is offered when the input is undefined or null", async (t) => {
			assert.ok((await oversizedLogError(t, undefined)).includes(HINT));
			assert.ok((await oversizedLogError(t, null)).includes(HINT));
		});

		it("is offered when the input is not an object", async (t) => {
			assert.ok((await oversizedLogError(t, "log-1")).includes(HINT));
		});

		it("is offered when include_bodies is true or unset", async (t) => {
			const args = { log_id: "log-1" };
			assert.ok(
				(
					await oversizedLogError(t, { ...args, include_bodies: true })
				).includes(HINT),
			);
			assert.ok((await oversizedLogError(t, args)).includes(HINT));
		});

		it("is left out once include_bodies is false", async (t) => {
			const text = await oversizedLogError(t, {
				log_id: "log-1",
				include_bodies: false,
			});
			assert.ok(!text.includes("include_bodies"));
		});
	});
});
