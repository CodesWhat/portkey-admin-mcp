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
 * wrapping". Four of the other 14 cannot change observable behaviour, so they
 * have no test; the last ten are killed through the exported
 * normalizeToolResult. Line numbers are those of that run.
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
 *
 * The other ten (576, 577 x2, 582 x2, 595 x2, 596 x2 and 653) were first
 * recorded here as equivalent because every registered callback hands the
 * wrapper one text block. normalizeToolResult and measureToolResultBytes are
 * now exported for tests, and the "MT35 envelope inputs" block feeds them empty,
 * missing, non-text and non-JSON content directly, so those mutants are killed.
 *
 * CV35 (coverage run on dev/0.16 at db988e8) left these branches of
 * src/tools/index.ts without a test because no input reaches them. Line numbers
 * are those of that run. The two already described above (268-269 and 319-320)
 * stay unreachable for the reasons given there.
 * - 877 and 878, the walk after the binary search in truncateListResult. Size
 *   isn't monotonic in the count (the small-page note comes and goes), but
 *   fits() is deterministic. The search ends with count equal to high, which is
 *   either available - 1 or one below a count that just failed, so the walk up
 *   stops at once. Every count the search sets already passed fits(), so the
 *   walk down never starts. The full argument is in the MT35b header of
 *   tests/tools-page-size-cache.test.ts.
 * - 1013, 1059, 1063, 1092, 1169 and 1176 in the registration wrapper and its
 *   schema helpers. They guard a registrar that passes a schema with no
 *   ~standard, a converter or a JSON Schema `properties` map, an input or
 *   output schema that isn't an object, or a config with no description. Every
 *   registrar passes Zod schemas and a description string, and createSafeToolServer
 *   and TOOL_DOMAIN_REGISTRARS aren't exported, so no registration builds
 *   those shapes.
 *   CV38 covers one of them: the update_security_permissions patch's
 *   `isRecord(properties)` false arm, in "MT35b schema patch and catalog" in
 *   tests/tools-page-size-cache.test.ts, through a conversion override that
 *   removes the properties map. The rest stay unreachable. In the CV38 run
 *   (3faf1f4) they sit at 1127, 1131, 1160, 1237 and 1244, and the walks after
 *   the binary search at 931 and 932.
 * - 1266 to 1287, the closing `export { registerAnalyticsTools, ... }` block.
 *   It's a re-export clause, which the module linker resolves into live
 *   bindings without running any statement, so node reports its lines as 0
 *   whatever imports it. "CV35 selective registration exports" below imports all
 *   19 names through the barrel and still sees them at 0. That test is there to
 *   check the public re-exports (each is a function that registers only its own
 *   catalog tools), not to move the number.
 *
 * The same run listed single lines that are the `export function` header of a
 * function that runs (its FNDA count is above zero), not a missed statement.
 * With source maps on, node reports the header line as uncovered, so there is
 * nothing to test: caller-key.ts parseCallerKeyHeader (25), json-diff.ts
 * diffJson (145), limits.ts buildRateLimits (202), list-truncation.ts
 * nextPageFor (104), log-bodies.ts omitLogBodies (45), mcp-server.ts
 * createMcpServer (521), path-segment.ts isInvalidPathSegment (17),
 * redact-values.ts redactResultValues (271), request-path.ts
 * isHealthOrReadyPath (45), runbook-prompts.ts registerRunbookPrompts (513),
 * tools/discover.ts registerDiscoverTools (293) and tools/utils.ts jsonResult
 * (22). Ranges that start at line 1 are the import header, same cause.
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
	getToolCatalog,
	isToolDomain,
	measureToolResultBytes,
	normalizeToolDomains,
	normalizeToolResult,
	registerAllTools,
	registerAnalyticsTools,
	registerAuditTools,
	registerCollectionsTools,
	registerConfigsTools,
	registerGuardrailsTools,
	registerIntegrationsTools,
	registerKeysTools,
	registerLabelsTools,
	registerLimitsTools,
	registerLoggingTools,
	registerMcpIntegrationsTools,
	registerMcpServersTools,
	registerPartialsTools,
	registerPromptsTools,
	registerProvidersTools,
	registerSecretReferencesTools,
	registerTracingTools,
	registerUsersTools,
	registerWorkspacesTools,
	TOOL_DOMAIN_NAMES,
	type ToolDomain,
} from "../src/tools/index.js";
import { formatFullName, jsonResult } from "../src/tools/utils.js";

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
		["delete_log_export", false, true, false],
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

describe("enterprise wording", () => {
	it("says Enterprise-gated once in each gated description", () => {
		for (const [name, tool] of register()) {
			const description = tool.config.description as string;
			assert.ok(description.split("Enterprise-gated").length <= 2, name);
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

describe("CV35 selective registration exports", () => {
	const REGISTRAR_EXPORTS = {
		registerAnalyticsTools,
		registerAuditTools,
		registerCollectionsTools,
		registerConfigsTools,
		registerGuardrailsTools,
		registerIntegrationsTools,
		registerKeysTools,
		registerLabelsTools,
		registerLimitsTools,
		registerLoggingTools,
		registerMcpIntegrationsTools,
		registerMcpServersTools,
		registerPartialsTools,
		registerPromptsTools,
		registerProvidersTools,
		registerSecretReferencesTools,
		registerTracingTools,
		registerUsersTools,
		registerWorkspacesTools,
	};

	it("re-exports each domain registrar, and each one registers its own catalog tools", () => {
		const catalog = getToolCatalog();
		const owners = new Map<string, string>();

		for (const [exportName, registrar] of Object.entries(REGISTRAR_EXPORTS)) {
			assert.equal(typeof registrar, "function", exportName);

			const names: string[] = [];
			registrar(
				{
					registerTool(name: string) {
						names.push(name);
						return {};
					},
				} as unknown as McpServer,
				{} as PortkeyService,
			);

			assert.ok(names.length > 0, `${exportName} registered nothing`);
			for (const name of names) {
				assert.ok(catalog.has(name), `${name} is not in the tool catalog`);
				assert.equal(
					owners.get(name),
					undefined,
					`${name} registered by ${owners.get(name)} and ${exportName}`,
				);
				owners.set(name, exportName);
			}
		}
	});

	it("gives every registered tool a description and an object input schema", () => {
		for (const [name, { config }] of register()) {
			assert.equal(typeof config.description, "string", name);
			assert.ok(
				(config.description as string).length > 0,
				`${name} has an empty description`,
			);
			assert.equal(typeof config.inputSchema, "object", name);
			assert.notEqual(config.inputSchema, null, name);
		}
	});
});

describe("CV35 tool result helpers", () => {
	it("serialises a value JSON.stringify can't represent as null text", () => {
		for (const value of [undefined, () => 1, Symbol("s")]) {
			assert.deepEqual(jsonResult(value), {
				content: [{ type: "text", text: "null" }],
			});
		}
	});

	it("attaches structuredContent only for a plain object", () => {
		const data = { a: 1, nested: { b: [2] } };
		const object = jsonResult(data);
		assert.equal(object.structuredContent, data);
		assert.deepEqual(object.content, [
			{ type: "text", text: JSON.stringify(data) },
		]);

		for (const value of [[1, 2], "text", 7, null, true]) {
			const result = jsonResult(value);
			assert.equal("structuredContent" in result, false, JSON.stringify(value));
			assert.deepEqual(result.content, [
				{ type: "text", text: JSON.stringify(value) },
			]);
		}
	});

	it("joins the names that are present and trims the result", () => {
		assert.equal(formatFullName("Ada", "Lovelace"), "Ada Lovelace");
		assert.equal(formatFullName("Ada"), "Ada");
		assert.equal(formatFullName(undefined, "Lovelace"), "Lovelace");
		assert.equal(formatFullName("", ""), "");
		assert.equal(formatFullName(), "");
		assert.equal(formatFullName(" Ada ", ""), "Ada");
	});
});

describe("MT35 envelope inputs", () => {
	const IMAGE = {
		type: "image",
		data: "AAAA",
		mimeType: "image/png",
		// Not part of an image block. A mutant that reads text without checking
		// the type picks this up.
		text: "from-image",
	};

	function result(content: unknown, isError?: boolean): CallToolResult {
		return (
			isError === undefined ? { content } : { content, isError }
		) as CallToolResult;
	}

	function expected(envelope: object, isError?: boolean): CallToolResult {
		const base = {
			content: [{ type: "text", text: JSON.stringify(envelope) }],
			structuredContent: envelope,
		};
		return (
			isError === undefined ? base : { ...base, isError }
		) as CallToolResult;
	}

	describe("success results", () => {
		it("gives null data for empty content", () => {
			assert.deepEqual(
				normalizeToolResult(result([])),
				expected({ ok: true, data: null }),
			);
		});

		it("gives null data when content is missing", () => {
			assert.deepEqual(
				normalizeToolResult({} as CallToolResult),
				expected({ ok: true, data: null }),
			);
		});

		it("gives null data when the first block is not text", () => {
			assert.deepEqual(
				normalizeToolResult(result([IMAGE])),
				expected({ ok: true, data: null }),
			);
		});

		it("wraps non-JSON text as a message", () => {
			assert.deepEqual(
				normalizeToolResult(result([{ type: "text", text: "plain words" }])),
				expected({ ok: true, data: { message: "plain words" } }),
			);
		});

		it("parses JSON text into data", () => {
			assert.deepEqual(
				normalizeToolResult(result([{ type: "text", text: '{"a":1}' }])),
				expected({ ok: true, data: { a: 1 } }),
			);
		});

		it("keeps a JSON null as null data", () => {
			assert.deepEqual(
				normalizeToolResult(result([{ type: "text", text: "null" }])),
				expected({ ok: true, data: null }),
			);
		});
	});

	describe("error results", () => {
		const FAILED = { ok: false, error: { message: "Tool execution failed" } };

		it("uses the default message for empty content", () => {
			assert.deepEqual(
				normalizeToolResult(result([], true)),
				expected(FAILED, true),
			);
		});

		it("uses the default message when content is missing", () => {
			assert.deepEqual(
				normalizeToolResult({ isError: true } as CallToolResult),
				expected(FAILED, true),
			);
		});

		it("uses the default message when the first block is not text", () => {
			assert.deepEqual(
				normalizeToolResult(result([IMAGE], true)),
				expected(FAILED, true),
			);
		});

		it("uses non-JSON text as the message with no details", () => {
			const out = normalizeToolResult(
				result([{ type: "text", text: "boom happened" }], true),
			);
			assert.deepEqual(
				out,
				expected({ ok: false, error: { message: "boom happened" } }, true),
			);
			assert.ok(
				!("details" in (out.structuredContent as { error: object }).error),
			);
		});

		it("lifts a JSON message and keeps the parsed body as details", () => {
			const body = { message: "bad input", code: 7 };
			assert.deepEqual(
				normalizeToolResult(
					result([{ type: "text", text: JSON.stringify(body) }], true),
				),
				expected(
					{ ok: false, error: { message: "bad input", details: body } },
					true,
				),
			);
		});

		it("keeps the raw text as the message for JSON without a string message", () => {
			assert.deepEqual(
				normalizeToolResult(
					result([{ type: "text", text: '{"message":5}' }], true),
				),
				expected(
					{
						ok: false,
						error: { message: '{"message":5}', details: { message: 5 } },
					},
					true,
				),
			);
		});

		// FZ13: an error envelope never carries an empty message.
		it("uses the default message for an empty text block", () => {
			assert.deepEqual(
				normalizeToolResult(result([{ type: "text", text: "" }], true)),
				expected(FAILED, true),
			);
		});

		it("keeps the raw text when the JSON message is empty", () => {
			assert.deepEqual(
				normalizeToolResult(
					result([{ type: "text", text: '{"message":""}' }], true),
				),
				expected(
					{
						ok: false,
						error: { message: '{"message":""}', details: { message: "" } },
					},
					true,
				),
			);
		});

		it("gives a passed-through error envelope with an empty message the default", () => {
			const out = normalizeToolResult({
				content: [],
				structuredContent: {
					ok: false,
					error: { message: "", details: { code: "E1" } },
				},
			});
			assert.deepEqual(
				out,
				expected({
					ok: false,
					error: { message: "Tool execution failed", details: { code: "E1" } },
				}),
			);
		});

		it("lets isError win over a structuredContent envelope that says ok", () => {
			assert.deepEqual(
				normalizeToolResult({
					content: [{ type: "text", text: "tool failed" }],
					isError: true,
					structuredContent: { ok: true, data: 1 },
				}),
				expected({ ok: false, error: { message: "tool failed" } }, true),
			);
			assert.deepEqual(
				normalizeToolResult({
					content: [],
					isError: true,
					structuredContent: { ok: true, data: 1 },
				}),
				expected(FAILED, true),
			);
		});

		it("keeps an error envelope from structuredContent when isError is set", () => {
			const envelope = { ok: false, error: { message: "from envelope" } };
			assert.deepEqual(
				normalizeToolResult({
					content: [{ type: "text", text: "ignored" }],
					isError: true,
					structuredContent: envelope,
				}),
				expected(envelope, true),
			);
		});
	});

	describe("measureToolResultBytes", () => {
		it("counts only the empty-string fallback when there is no text", () => {
			assert.equal(measureToolResultBytes(result([])), 2);
			assert.equal(measureToolResultBytes({} as CallToolResult), 2);
			assert.equal(measureToolResultBytes(result([IMAGE])), 2);
		});

		it("counts the escaped and the raw text", () => {
			assert.equal(
				measureToolResultBytes(result([{ type: "text", text: 'a"b' }])),
				9,
			);
			assert.equal(
				measureToolResultBytes(result([{ type: "text", text: "é" }])),
				6,
			);
		});
	});
});
