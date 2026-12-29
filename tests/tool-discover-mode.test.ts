/**
 * PORTKEY_TOOL_MODE=discover. The server lists search_tools, describe_tool and
 * call_tool, and the filtered tool set sits behind call_tool. The load-bearing
 * claim is that call_tool is a transparent dispatcher, so most of this file
 * compares it against a direct call in full mode for every tool in the catalog.
 *
 * MT33 (scoped Stryker run 49496468963 on dev/0.16 at 001a9a3) left 36
 * survivors in src/tools/discover.ts. 23 are killed in the "discover.ts MT33
 * mutation survivors" block. These 13 cannot change observable behaviour, so
 * they have no test. Line numbers are those of that run.
 *
 * - 125 (three mutants: the info object emptied, and "portkey-admin-mcp-registry"
 *   and "0.0.0" emptied): the registry McpServer is never connected to a
 *   transport and nothing exposes it, so its name and version are never read.
 * - 216 (six mutants: the whole condition to true, `&&` to `||`, either
 *   operand to true, and either `" "` emptied): the check only skips the
 *   back-off when the cut already lands on a word boundary. Running the
 *   back-off there gives the same text, because lastIndexOf(" ", keep) finds
 *   the space at keep, or the one at keep - 1, which trimEnd drops anyway.
 *   The summary text has had its whitespace collapsed to single spaces, so two
 *   spaces never sit side by side, and either space is far past the halfway
 *   floor.
 * - 227 (block emptied, condition to false) in compareNames: two entries with
 *   the same name only happen in a hand-built registry, since the real map is
 *   keyed by name. The mutant then returns 1 instead of 0 for the equal pair.
 *   V8's sort only ever asks (later, earlier), where 1 and 0 both keep the
 *   later one after, so registration order survives. A scratch differential
 *   over 2 to 1000 equal-score entries with repeated names, comparing the
 *   original comparator with the mutant, found no reordering.
 * - 230 `a < b` to `a <= b`: differs only for a === b, which the guard at 227
 *   already returned for.
 * - 264 `tokens.length === 0` to false: with no tokens scoreTool returns 0 for
 *   every tool, so the filter on `score > 0` empties the list anyway. The branch
 *   only skips that work.
 */
import assert from "node:assert/strict";
import {
	createServer as createHttpServer,
	type Server as HttpServer,
} from "node:http";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import {
	type CallToolResult,
	Client,
	InMemoryTransport,
} from "@modelcontextprotocol/client";
import {
	McpServer,
	ProtocolError,
	ProtocolErrorCode,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { Logger } from "../src/lib/logger.js";
import {
	type CreateMcpServerOptions,
	createMcpServer,
	logToolFilter,
	parseToolMode,
} from "../src/lib/mcp-server.js";
import { getSharedPortkeyService } from "../src/services/index.js";
import {
	createToolRegistry,
	DISCOVER_TOOL_NAMES,
	type DiscoverableTool,
	registerDiscoverTools,
	searchTools,
	summarizeDescription,
	type ToolRegistry,
} from "../src/tools/discover.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

const MODE_ENV_KEYS = [
	"PORTKEY_TOOL_DOMAINS",
	"MCP_TOOL_DOMAINS",
	"PORTKEY_READ_ONLY",
	"PORTKEY_TOOLS",
	"PORTKEY_TOOLS_EXCLUDE",
	"PORTKEY_TOOL_MODE",
	"PORTKEY_MAX_TOOL_RESULT_BYTES",
	"PORTKEY_BASE_URL",
] as const;

/** tools/list names in full mode at the base commit, sorted. */
const FULL_MODE_TOOL_NAMES = [
	"add_workspace_member",
	"archive_deployment",
	"cancel_log_export",
	"create_access_policy",
	"create_api_key",
	"create_auth_domain",
	"create_collection",
	"create_config",
	"create_egress_allowlist_entry",
	"create_feedback",
	"create_guardrail",
	"create_integration",
	"create_log_export",
	"create_mcp_integration",
	"create_mcp_server",
	"create_prompt",
	"create_prompt_label",
	"create_prompt_partial",
	"create_provider",
	"create_rate_limit",
	"create_scim_group_mapping",
	"create_scim_workspace_mapping",
	"create_secret_reference",
	"create_usage_limit",
	"create_virtual_key",
	"create_workspace",
	"delete_access_policy",
	"delete_api_key",
	"delete_auth_domain",
	"delete_collection",
	"delete_config",
	"delete_egress_allowlist_entry",
	"delete_guardrail",
	"delete_integration",
	"delete_integration_model",
	"delete_log_export",
	"delete_mcp_integration",
	"delete_mcp_server",
	"delete_prompt",
	"delete_prompt_label",
	"delete_prompt_partial",
	"delete_provider",
	"delete_rate_limit",
	"delete_scim_group_mapping",
	"delete_scim_workspace_mapping",
	"delete_secret_reference",
	"delete_usage_limit",
	"delete_user",
	"delete_user_invite",
	"delete_virtual_key",
	"delete_workspace",
	"disconnect_mcp_server_connection",
	"download_log_export",
	"get_access_policy",
	"get_analytics_group_a2a",
	"get_analytics_group_mcp",
	"get_analytics_group_metadata",
	"get_analytics_group_models",
	"get_analytics_group_providers",
	"get_analytics_group_users",
	"get_analytics_group_workspaces",
	"get_api_key",
	"get_cache_hit_latency",
	"get_cache_hit_rate",
	"get_cache_summary",
	"get_collection",
	"get_config",
	"get_cost_analytics",
	"get_data_plane_enforcement",
	"get_data_plane_security_settings",
	"get_deployment",
	"get_egress_allowlist_entry",
	"get_encryption_settings",
	"get_error_analytics",
	"get_error_rate_analytics",
	"get_error_stacks_analytics",
	"get_error_status_codes_analytics",
	"get_feedback_analytics",
	"get_feedback_models_analytics",
	"get_feedback_scores_analytics",
	"get_feedback_weighted_analytics",
	"get_guardrail",
	"get_integration",
	"get_jwt_auth_settings",
	"get_latency_analytics",
	"get_log",
	"get_log_export",
	"get_log_export_enforcement",
	"get_log_export_field_restrictions",
	"get_mcp_integration",
	"get_mcp_integration_metadata",
	"get_mcp_server",
	"get_metadata_schema_enforcement",
	"get_model_pricing",
	"get_organisation_auth_settings",
	"get_organisation_defaults",
	"get_organisation_settings",
	"get_prompt",
	"get_prompt_label",
	"get_prompt_partial",
	"get_prompt_version",
	"get_provider",
	"get_rate_limit",
	"get_request_analytics",
	"get_rescued_requests_analytics",
	"get_scim_settings",
	"get_secret_reference",
	"get_security_permissions",
	"get_token_analytics",
	"get_usage_limit",
	"get_user",
	"get_user_api_key_enforcement",
	"get_user_invite",
	"get_user_requests_analytics",
	"get_user_stats",
	"get_users_analytics",
	"get_virtual_key",
	"get_workspace",
	"get_workspace_member",
	"insert_log",
	"invite_user",
	"list_access_policies",
	"list_all_users",
	"list_api_keys",
	"list_audit_logs",
	"list_auth_domains",
	"list_collections",
	"list_config_versions",
	"list_configs",
	"list_deployments",
	"list_egress_allowlist",
	"list_guardrail_mcp_servers",
	"list_guardrails",
	"list_input_guardrail_workspace_exclusions",
	"list_integration_models",
	"list_integration_workspaces",
	"list_integrations",
	"list_log_exports",
	"list_mcp_integration_capabilities",
	"list_mcp_integration_workspaces",
	"list_mcp_integrations",
	"list_mcp_server_capabilities",
	"list_mcp_server_connections",
	"list_mcp_server_user_access",
	"list_mcp_servers",
	"list_output_guardrail_workspace_exclusions",
	"list_partial_versions",
	"list_prompt_labels",
	"list_prompt_partials",
	"list_prompt_versions",
	"list_prompts",
	"list_providers",
	"list_rate_limits",
	"list_scim_group_mappings",
	"list_scim_groups",
	"list_scim_workspace_mappings",
	"list_secret_references",
	"list_usage_limit_entities",
	"list_usage_limits",
	"list_user_invites",
	"list_virtual_keys",
	"list_workspace_members",
	"list_workspaces",
	"migrate_prompt",
	"ping_deployment",
	"promote_prompt",
	"publish_partial",
	"publish_prompt",
	"register_deployment",
	"remove_workspace_member",
	"render_prompt",
	"replace_guardrail_mcp_servers",
	"resend_user_invite",
	"reset_usage_limit_entity",
	"rotate_api_key",
	"run_prompt_completion",
	"start_log_export",
	"test_mcp_server",
	"update_access_policy",
	"update_api_key",
	"update_auth_domain",
	"update_collection",
	"update_config",
	"update_data_plane_enforcement",
	"update_data_plane_security_settings",
	"update_deployment",
	"update_egress_allowlist_entry",
	"update_encryption_settings",
	"update_feedback",
	"update_guardrail",
	"update_input_guardrail_workspace_exclusions",
	"update_integration",
	"update_integration_models",
	"update_integration_workspaces",
	"update_jwt_auth_settings",
	"update_log_export",
	"update_log_export_enforcement",
	"update_mcp_integration",
	"update_mcp_integration_capabilities",
	"update_mcp_integration_workspaces",
	"update_mcp_server",
	"update_mcp_server_capabilities",
	"update_mcp_server_user_access",
	"update_metadata_schema_enforcement",
	"update_organisation_auth_settings",
	"update_organisation_defaults",
	"update_organisation_settings",
	"update_output_guardrail_workspace_exclusions",
	"update_prompt",
	"update_prompt_label",
	"update_prompt_partial",
	"update_prompt_version",
	"update_provider",
	"update_rate_limit",
	"update_scim_group_mapping",
	"update_scim_settings",
	"update_secret_reference",
	"update_security_permissions",
	"update_usage_limit",
	"update_user",
	"update_user_api_key_enforcement",
	"update_virtual_key",
	"update_workspace",
	"update_workspace_member",
	"upsert_guardrail_mcp_server",
	"validate_completion_metadata",
	"verify_auth_domain",
];

const DISCOVER_LIST_BYTE_BUDGET = 10_240;
const STUB_BODY = { data: [], total: 0, ok: true };

interface FetchCall {
	url: string;
	method: string;
	body: string | undefined;
}

let fetchCalls: FetchCall[];
let stubStatus: number;
let stubBody: unknown;

beforeEach(() => {
	for (const key of MODE_ENV_KEYS) {
		delete process.env[key];
	}
	process.env.PORTKEY_API_KEY = "test-key-tool-discover-mode";
	fetchCalls = [];
	stubStatus = 200;
	stubBody = STUB_BODY;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		fetchCalls.push({
			url: String(input instanceof Request ? input.url : input),
			method: init?.method ?? "GET",
			body: typeof init?.body === "string" ? init.body : undefined,
		});
		return new Response(JSON.stringify(stubBody), {
			status: stubStatus,
			headers: { "content-type": "application/json" },
		});
	}) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = ORIGINAL_FETCH;
	process.env = { ...ORIGINAL_ENV };
});

interface Connection {
	client: Client;
	close(): Promise<void>;
}

const openConnections: Connection[] = [];

afterEach(async () => {
	await Promise.allSettled(openConnections.splice(0).map((c) => c.close()));
});

/** Build a server from the current environment plus `env` and connect to it. */
async function connect(
	env: Record<string, string> = {},
	options: CreateMcpServerOptions = {},
): Promise<Connection> {
	Object.assign(process.env, env);
	const { server } = createMcpServer(options);
	const client = new Client({ name: "tool-discover-mode-test", version: "1" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	await server.connect(serverTransport);
	await client.connect(clientTransport);
	const connection: Connection = {
		client,
		close: async () => {
			await Promise.allSettled([client.close(), server.close()]);
		},
	};
	openConnections.push(connection);
	return connection;
}

const connectFull = (
	env: Record<string, string> = {},
	options: CreateMcpServerOptions = {},
) => connect({ ...env, PORTKEY_TOOL_MODE: "full" }, options);

const connectDiscover = (
	env: Record<string, string> = {},
	options: CreateMcpServerOptions = {},
) => connect({ ...env, PORTKEY_TOOL_MODE: "discover" }, options);

async function callDirect(
	client: Client,
	name: string,
	args: Record<string, unknown> = {},
): Promise<CallToolResult> {
	// Passing a definition with no outputSchema skips the client's own JSON
	// Schema check of structuredContent. That check runs after the server has
	// answered, and the fixed stub body doesn't fit every tool's output shape,
	// so leaving it on would make the full-mode side throw where the dispatched
	// side (call_tool has no outputSchema) does not. The server's validation,
	// which is what is being compared, still runs.
	return (await client.callTool(
		{ name, arguments: args },
		{ toolDefinition: { name, inputSchema: { type: "object" } } },
	)) as CallToolResult;
}

async function callThrough(
	client: Client,
	name: string,
	args: Record<string, unknown> = {},
): Promise<CallToolResult> {
	return callDirect(client, "call_tool", { name, arguments: args });
}

interface SearchHit {
	name: string;
	title: string;
	summary: string;
	domain: string;
	readOnly: boolean;
}

async function search(
	client: Client,
	query: string,
	limit?: number,
): Promise<{ tools: SearchHit[]; total: number }> {
	const result = await callDirect(client, "search_tools", {
		query,
		...(limit === undefined ? {} : { limit }),
	});
	assert.notEqual(result.isError, true, JSON.stringify(result.content));
	return result.structuredContent as { tools: SearchHit[]; total: number };
}

function textOf(result: CallToolResult): string {
	const [first] = result.content;
	assert.equal(first?.type, "text");
	return (first as { text: string }).text;
}

async function listedNames(client: Client): Promise<string[]> {
	return (await client.listTools()).tools.map((tool) => tool.name).sort();
}

describe("PORTKEY_TOOL_MODE parsing", () => {
	it("defaults to full and accepts either mode case-insensitively with whitespace", () => {
		for (const value of [undefined, "", "   ", "full", " FULL ", "Full\n"]) {
			assert.equal(parseToolMode(value), "full", JSON.stringify(value));
		}
		for (const value of [
			"discover",
			" Discover ",
			"DISCOVER",
			"\tdiscover\n",
		]) {
			assert.equal(parseToolMode(value), "discover", JSON.stringify(value));
		}

		delete process.env.PORTKEY_TOOL_MODE;
		assert.equal(parseToolMode(), "full");
		process.env.PORTKEY_TOOL_MODE = "discover";
		assert.equal(parseToolMode(), "discover");
	});

	it("throws on any other value with the documented message", () => {
		for (const value of ["yes", "true", "1", "search", "discovery", "ful l"]) {
			assert.throws(
				() => parseToolMode(value),
				{
					message: `Invalid PORTKEY_TOOL_MODE value: ${value}. Must be 'full' or 'discover'`,
				},
				value,
			);
		}
	});

	it("stops createMcpServer and logToolFilter on an invalid value", () => {
		process.env.PORTKEY_TOOL_MODE = "bogus";
		assert.throws(() => createMcpServer(), /Invalid PORTKEY_TOOL_MODE value/);
		assert.throws(() => logToolFilter(), /Invalid PORTKEY_TOOL_MODE value/);
		assert.throws(
			() => createMcpServer({ toolMode: "full" }),
			/Invalid PORTKEY_TOOL_MODE value: bogus/,
		);
	});

	it("stops the HTTP runtime on an invalid value", async () => {
		const previous = { ...process.env };
		Object.assign(process.env, {
			MCP_AUTH_MODE: "none",
			MCP_ALLOW_UNAUTHENTICATED_HTTP: "true",
			MCP_HOST: "127.0.0.1",
			MCP_TRANSPORT: "http",
			PORT: "32126",
			RATE_LIMIT_ENABLED: "false",
			ALLOWED_ORIGINS: "http://127.0.0.1",
			PORTKEY_TOOL_MODE: "bogus",
		});
		try {
			const { createHttpAppRuntime } = await import("../src/lib/http-app.js");
			assert.throws(
				() => createHttpAppRuntime(),
				/Invalid PORTKEY_TOOL_MODE value: bogus\. Must be 'full' or 'discover'/,
			);
		} finally {
			process.env = previous;
		}
	});
});

describe("full mode is unchanged", () => {
	it("lists exactly the base commit's tool names and count when the mode is unset, empty or full", async () => {
		assert.equal(FULL_MODE_TOOL_NAMES.length, 227);
		const envs: Array<Record<string, string>> = [
			{},
			{ PORTKEY_TOOL_MODE: "" },
			{ PORTKEY_TOOL_MODE: " FULL " },
		];
		for (const env of envs) {
			const { client } = await connect(env);
			const names = await listedNames(client);
			assert.equal(names.length, 227);
			assert.deepEqual(names, FULL_MODE_TOOL_NAMES);
			assert.equal(
				names.some((name) => DISCOVER_TOOL_NAMES.some((d) => d === name)),
				false,
			);
		}
	});

	it("does not mention discover mode in the instructions", async () => {
		const { client } = await connect();
		assert.doesNotMatch(
			client.getInstructions() ?? "",
			/discover mode|search_tools|describe_tool|call_tool/i,
		);
	});
});

describe("discover mode tools/list", () => {
	it("lists exactly three tools in a small payload", async () => {
		const full = await connectFull();
		const fullBytes = Buffer.byteLength(
			JSON.stringify(await full.client.listTools()),
		);
		const { client } = await connectDiscover();
		const list = await client.listTools();
		assert.deepEqual(
			list.tools.map((tool) => tool.name),
			["search_tools", "describe_tool", "call_tool"],
		);
		const bytes = Buffer.byteLength(JSON.stringify(list));
		assert.ok(
			bytes < DISCOVER_LIST_BYTE_BUDGET,
			`discover tools/list is ${bytes} bytes`,
		);
		assert.ok(
			fullBytes > 100 * bytes,
			`full ${fullBytes} vs discover ${bytes}`,
		);
	});

	it("adds one sentence to the instructions that names the three tools in order", async () => {
		const full = await connectFull();
		const discover = await connectDiscover();
		const off = full.client.getInstructions() ?? "";
		const on = discover.client.getInstructions() ?? "";
		assert.ok(on.startsWith(off));
		assert.match(
			on.slice(off.length),
			/^ This server is in discover mode.*search_tools.*describe_tool.*call_tool/,
		);
	});

	it("annotates search_tools and describe_tool read-only and idempotent", async () => {
		const { client } = await connectDiscover();
		const { tools } = await client.listTools();
		for (const name of ["search_tools", "describe_tool"]) {
			const tool = tools.find((candidate) => candidate.name === name);
			assert.equal(tool?.annotations?.readOnlyHint, true, name);
			assert.equal(tool?.annotations?.idempotentHint, true, name);
			assert.equal(tool?.annotations?.destructiveHint, false, name);
		}
	});

	it("annotates call_tool as destructive, and read-only only when read-only mode is on", async () => {
		const annotationsOf = async (env: Record<string, string>) => {
			const { client } = await connectDiscover(env);
			const { tools } = await client.listTools();
			return tools.find((tool) => tool.name === "call_tool")?.annotations;
		};

		const open = await annotationsOf({});
		assert.equal(open?.readOnlyHint, false);
		assert.equal(open?.destructiveHint, true);

		const viaEnv = await annotationsOf({ PORTKEY_READ_ONLY: "true" });
		assert.equal(viaEnv?.readOnlyHint, true);
		assert.equal(viaEnv?.destructiveHint, false);

		const { client } = await connectDiscover({}, { readOnly: true });
		const viaOption = (await client.listTools()).tools.find(
			(tool) => tool.name === "call_tool",
		);
		assert.equal(viaOption?.annotations?.readOnlyHint, true);
	});
});

describe("describe_tool", () => {
	it("returns the same input schema, description and annotations as full-mode tools/list for every tool", async () => {
		const full = await connectFull();
		const { client } = await connectDiscover();
		const { tools } = await full.client.listTools();
		assert.equal(tools.length, 227);

		for (const tool of tools) {
			const result = await callDirect(client, "describe_tool", {
				name: tool.name,
			});
			assert.notEqual(result.isError, true, tool.name);
			const described = result.structuredContent as Record<string, unknown>;
			assert.deepEqual(described.inputSchema, tool.inputSchema, tool.name);
			assert.equal(described.name, tool.name);
			assert.equal(described.description, tool.description, tool.name);
			assert.deepEqual(described.annotations, tool.annotations, tool.name);
			assert.equal(JSON.parse(textOf(result)).name, tool.name);
		}
	});

	it("returns the unknown-tool error full mode gives", async () => {
		const full = await connectFull();
		const { client } = await connectDiscover();
		await assert.rejects(
			full.client.callTool({ name: "no_such_tool", arguments: {} }),
			/Tool no_such_tool not found/,
		);

		const result = await callDirect(client, "describe_tool", {
			name: "no_such_tool",
		});
		assert.equal(result.isError, true);
		assert.equal(textOf(result), "Tool no_such_tool not found");
	});
});

describe("call_tool", () => {
	it("returns exactly the CallToolResult of a direct full-mode call, with the same upstream requests, for every tool", async () => {
		const full = await connectFull();
		const { client } = await connectDiscover();
		const { tools } = await full.client.listTools();
		assert.equal(tools.length, 227);

		let succeeded = 0;
		let invalidArguments = 0;
		let otherErrors = 0;
		let reachedUpstream = 0;
		for (const tool of tools) {
			fetchCalls = [];
			const direct = await callDirect(full.client, tool.name, {});
			const directCalls = fetchCalls;

			fetchCalls = [];
			const dispatched = await callThrough(client, tool.name, {});
			const dispatchedCalls = fetchCalls;

			assert.deepEqual(dispatched, direct, tool.name);
			assert.deepEqual(dispatchedCalls, directCalls, `${tool.name} requests`);

			if (directCalls.length > 0) reachedUpstream += 1;
			if (direct.isError !== true) succeeded += 1;
			else if (/Invalid arguments for tool/.test(textOf(direct))) {
				invalidArguments += 1;
			} else otherErrors += 1;
		}

		// Both a success path and a validation-failure path were exercised, so the
		// equality above is not vacuous.
		assert.ok(succeeded > 0, "no tool succeeded with {}");
		assert.ok(invalidArguments > 0, "no tool rejected {}");
		assert.ok(reachedUpstream > 0, "no tool reached the upstream stub");
		assert.equal(succeeded + invalidArguments + otherErrors, 227);
	});

	it("matches a direct call for valid arguments, upstream requests included", async () => {
		const full = await connectFull();
		const { client } = await connectDiscover();
		const cases: Array<[string, Record<string, unknown>]> = [
			["list_configs", {}],
			["list_configs", { page_size: 5 }],
			["get_config", { slug: "cfg-1" }],
			["update_config", { slug: "cfg-1", name: "renamed" }],
			["delete_config", { slug: "cfg-1" }],
		];

		for (const [name, args] of cases) {
			fetchCalls = [];
			const direct = await callDirect(full.client, name, args);
			const directCalls = fetchCalls;
			fetchCalls = [];
			const dispatched = await callThrough(client, name, args);

			assert.deepEqual(dispatched, direct, name);
			assert.deepEqual(fetchCalls, directCalls, `${name} requests`);
			assert.ok(directCalls.length > 0, `${name} never reached the stub`);
		}

		// The write tool really did send its body, so the comparison above
		// covered the mutation and not just a no-op.
		fetchCalls = [];
		await callThrough(client, "update_config", {
			slug: "cfg-1",
			name: "renamed",
		});
		const write = fetchCalls.find((call) => call.method !== "GET");
		assert.ok(write, "update_config sent no write request");
		assert.match(write.body ?? "", /renamed/);
	});

	it("matches a direct call for invalid arguments, upstream errors and oversize results", async () => {
		const full = await connectFull();
		const { client } = await connectDiscover();

		// Invalid arguments: wrong type, and an unknown extra key.
		for (const args of [{ slug: 5 }, { slug: "cfg-1", surprise: true }]) {
			const direct = await callDirect(full.client, "get_config", args);
			const dispatched = await callThrough(client, "get_config", args);
			assert.deepEqual(dispatched, direct, JSON.stringify(args));
		}

		// An upstream failure that echoes the credential back.
		stubStatus = 500;
		stubBody = {
			error: { message: "boom for test-key-tool-discover-mode" },
		};
		const upstreamDirect = await callDirect(full.client, "list_configs");
		const upstreamDispatched = await callThrough(client, "list_configs");
		assert.equal(upstreamDirect.isError, true);
		assert.deepEqual(upstreamDispatched, upstreamDirect);

		// A result over the configured cap is replaced by the same error.
		stubStatus = 200;
		stubBody = {
			data: Array.from({ length: 50 }, (_, i) => ({ id: `cfg-${i}` })),
			total: 50,
		};
		process.env.PORTKEY_MAX_TOOL_RESULT_BYTES = "200";
		const capDirect = await callDirect(full.client, "list_configs");
		const capDispatched = await callThrough(client, "list_configs");
		assert.equal(capDirect.isError, true);
		assert.match(textOf(capDirect), /over the 200-byte limit/);
		assert.deepEqual(capDispatched, capDirect);
	});

	it("defaults arguments to an empty object", async () => {
		const { client } = await connectDiscover();
		const result = await callDirect(client, "call_tool", {
			name: "list_configs",
		});
		assert.notEqual(result.isError, true, JSON.stringify(result.content));
		assert.equal(fetchCalls.length, 1);
	});

	it("returns the full-mode unknown-tool error for a name that isn't registered", async () => {
		const { client } = await connectDiscover();
		const result = await callThrough(client, "no_such_tool");
		assert.equal(result.isError, true);
		assert.equal(textOf(result), "Tool no_such_tool not found");
		assert.equal(fetchCalls.length, 0);
	});
});

describe("filters apply to discover mode", () => {
	/**
	 * With the same environment, the tools reachable through discover mode must
	 * be exactly the tools full mode lists: describe_tool and call_tool resolve
	 * those and nothing else, and search_tools never returns anything else.
	 */
	async function assertMatchesFullMode(
		env: Record<string, string>,
		options: CreateMcpServerOptions = {},
	): Promise<{ allowed: Set<string>; client: Client }> {
		const full = await connectFull(env, options);
		const allowed = new Set(await listedNames(full.client));
		const { client } = await connectDiscover(env, options);

		for (const name of FULL_MODE_TOOL_NAMES) {
			const described = await callDirect(client, "describe_tool", { name });
			fetchCalls = [];
			const called = await callThrough(client, name);
			if (allowed.has(name)) {
				assert.notEqual(described.isError, true, `${name} should describe`);
				assert.deepEqual(called, await callDirect(full.client, name), name);
			} else {
				assert.equal(described.isError, true, `${name} should not describe`);
				assert.equal(textOf(described), `Tool ${name} not found`);
				assert.equal(called.isError, true, `${name} should not run`);
				assert.equal(textOf(called), `Tool ${name} not found`);
				assert.equal(fetchCalls.length, 0, `${name} reached upstream`);
			}
		}

		for (const query of [
			"create",
			"update",
			"delete",
			"list",
			"get",
			"prompt",
		]) {
			const { tools } = await search(client, query, 50);
			for (const hit of tools) {
				assert.ok(allowed.has(hit.name), `${query} returned ${hit.name}`);
			}
		}
		return { allowed, client };
	}

	it("never searches, describes or calls a write tool when PORTKEY_READ_ONLY is on", async () => {
		const { allowed, client } = await assertMatchesFullMode({
			PORTKEY_READ_ONLY: "true",
		});
		assert.ok(allowed.size > 0 && allowed.size < 227);
		assert.equal(allowed.has("update_config"), false);

		const { tools, total } = await search(client, "config", 50);
		assert.ok(total > 0);
		assert.ok(tools.every((hit) => hit.readOnly));
		// Read tools whose descriptions mention updating configs may still match.
		const updateHits = (await search(client, "update_config", 50)).tools;
		assert.equal(
			updateHits.some((hit) => hit.name === "update_config"),
			false,
		);
		assert.ok(updateHits.every((hit) => hit.readOnly));

		fetchCalls = [];
		const blocked = await callThrough(client, "update_config", {
			slug: "cfg-1",
			name: "renamed",
		});
		assert.equal(blocked.isError, true);
		assert.equal(textOf(blocked), "Tool update_config not found");
		assert.equal(fetchCalls.length, 0);
	});

	it("honours the readOnly option", async () => {
		const { allowed } = await assertMatchesFullMode({}, { readOnly: true });
		assert.equal(allowed.has("delete_config"), false);
		assert.equal(allowed.has("list_configs"), true);
	});

	it("honours PORTKEY_TOOLS_EXCLUDE", async () => {
		const { allowed, client } = await assertMatchesFullMode({
			PORTKEY_TOOLS_EXCLUDE: "list_configs, update_config",
		});
		assert.equal(allowed.size, 225);
		assert.equal(allowed.has("list_configs"), false);

		const names = (await search(client, "config", 50)).tools.map(
			(hit) => hit.name,
		);
		assert.ok(names.includes("get_config"));
		assert.equal(names.includes("list_configs"), false);
		assert.equal(names.includes("update_config"), false);
	});

	it("honours PORTKEY_TOOLS", async () => {
		const { allowed, client } = await assertMatchesFullMode({
			PORTKEY_TOOLS: "get_config,list_configs",
		});
		assert.deepEqual([...allowed].sort(), ["get_config", "list_configs"]);
		assert.deepEqual(
			(await search(client, "config", 50)).tools.map((hit) => hit.name).sort(),
			["get_config", "list_configs"],
		);
	});

	it("honours PORTKEY_TOOL_DOMAINS and the toolDomains option", async () => {
		const viaEnv = await assertMatchesFullMode({
			PORTKEY_TOOL_DOMAINS: "prompts",
		});
		assert.ok(viaEnv.allowed.has("create_prompt"));
		assert.equal(viaEnv.allowed.has("list_configs"), false);
		const hits = (await search(viaEnv.client, "list", 50)).tools;
		assert.ok(hits.length > 0);
		assert.ok(hits.every((hit) => hit.domain === "prompts"));

		delete process.env.PORTKEY_TOOL_DOMAINS;
		const viaOption = await assertMatchesFullMode(
			{},
			{ toolDomains: ["configs"] },
		);
		assert.ok(viaOption.allowed.has("list_configs"));
		assert.equal(viaOption.allowed.has("create_prompt"), false);
	});

	it("combines read-only with the name lists as an intersection", async () => {
		const { allowed } = await assertMatchesFullMode({
			PORTKEY_READ_ONLY: "1",
			PORTKEY_TOOLS: "get_config,update_config",
		});
		assert.deepEqual([...allowed], ["get_config"]);
	});

	it("composes domains, both name lists and read-only into one filtered catalog", async () => {
		const { allowed, client } = await assertMatchesFullMode({
			PORTKEY_TOOL_DOMAINS: "configs,prompts",
			PORTKEY_TOOLS:
				"get_config,list_configs,update_config,get_prompt,list_prompts,delete_prompt,list_virtual_keys",
			PORTKEY_TOOLS_EXCLUDE: "list_configs",
			PORTKEY_READ_ONLY: "true",
		});
		assert.deepEqual([...allowed].sort(), [
			"get_config",
			"get_prompt",
			"list_prompts",
		]);
		for (const query of ["config", "prompt", "list", "virtual", "delete"]) {
			const { tools, total } = await search(client, query, 50);
			assert.equal(total, tools.length);
			for (const hit of tools) {
				assert.ok(allowed.has(hit.name), `${query} returned ${hit.name}`);
			}
		}
	});

	it("fails closed when the filters leave nothing registered", () => {
		Object.assign(process.env, {
			PORTKEY_TOOL_MODE: "discover",
			PORTKEY_TOOLS: "get_config",
			PORTKEY_TOOLS_EXCLUDE: "get_config",
		});
		assert.throws(() => createMcpServer(), /leave no tools registered/);
		assert.throws(() => logToolFilter(), /leave no tools registered/);
	});
});

describe("search_tools", () => {
	it("requires every token to match and treats underscores and case like spaces", async () => {
		const full = await connectFull();
		const { client } = await connectDiscover();
		const catalog = new Map(
			(await full.client.listTools()).tools.map((tool) => [tool.name, tool]),
		);

		const base = await search(client, "list configs", 50);
		assert.ok(base.total > 0);
		assert.ok(base.tools.some((hit) => hit.name === "list_configs"));
		for (const hit of base.tools) {
			const tool = catalog.get(hit.name);
			const haystack = `${hit.name} ${hit.title} ${tool?.description ?? ""} ${hit.domain}`;
			assert.match(haystack.toLowerCase(), /list/, hit.name);
			assert.match(haystack.toLowerCase(), /configs/, hit.name);
		}

		for (const variant of [
			"list_configs",
			"LIST   Configs",
			"  list_CONFIGS ",
		]) {
			assert.deepEqual(await search(client, variant, 50), base, variant);
		}

		// A token that matches nothing empties the result even when the other
		// token matches many tools.
		const narrowed = await search(client, "list zzzz");
		assert.deepEqual(narrowed, { tools: [], total: 0 });
	});

	it("matches on domain and returns an empty result without an error", async () => {
		const { client } = await connectDiscover();
		const byDomain = await search(client, "secret-references", 50);
		assert.ok(byDomain.total > 0);
		// The hyphen is a separator, so "secret" and "references" each have to
		// match somewhere. A tool that only mentions both in its text can match
		// too, but every tool in the domain comes first.
		const inDomain = byDomain.tools.filter(
			(hit) => hit.domain === "secret-references",
		);
		assert.equal(inDomain.length, 5);
		assert.deepEqual(
			byDomain.tools.slice(0, inDomain.length).map((hit) => hit.name),
			inDomain.map((hit) => hit.name),
		);

		assert.deepEqual(await search(client, "qqqqqq"), { tools: [], total: 0 });
		assert.deepEqual(await search(client, "___"), { tools: [], total: 0 });
	});

	it("caps results at the limit, defaults to 20 and reports the full total", async () => {
		const { client } = await connectDiscover();
		const byDefault = await search(client, "list");
		assert.equal(byDefault.tools.length, 20);
		assert.ok(byDefault.total > 20);

		const five = await search(client, "list", 5);
		assert.equal(five.tools.length, 5);
		assert.equal(five.total, byDefault.total);
		assert.deepEqual(five.tools, byDefault.tools.slice(0, 5));

		const max = await search(client, "list", 50);
		assert.equal(max.tools.length, Math.min(50, max.total));
		assert.equal((await search(client, "list", 1)).tools.length, 1);
	});

	it("rejects an empty query and an out-of-range limit", async () => {
		const { client } = await connectDiscover();
		for (const args of [
			{ query: "" },
			{ query: "   " },
			{ query: "list", limit: 0 },
			{ query: "list", limit: 51 },
			{ query: "list", limit: 1.5 },
			{ query: "list", limit: "5" },
		]) {
			const result = await callDirect(client, "search_tools", args);
			assert.equal(result.isError, true, JSON.stringify(args));
			assert.match(textOf(result), /Invalid arguments for tool search_tools/);
		}
	});

	it("ranks a name hit above a description-only hit and breaks ties by name", async () => {
		const { client } = await connectDiscover();
		const { tools, total } = await search(client, "config", 50);
		assert.ok(total > 5);
		const nameHit = (hit: SearchHit) => hit.name.includes("config");
		const firstOther = tools.findIndex((hit) => !nameHit(hit));
		const lastNameHit = tools.map(nameHit).lastIndexOf(true);
		assert.ok(lastNameHit >= 0);
		if (firstOther !== -1) {
			assert.ok(lastNameHit < firstOther, "a description-only hit ranked high");
		}

		// The exact name is the best match for its own query.
		for (const name of ["list_configs", "get_config", "create_prompt"]) {
			assert.equal((await search(client, name)).tools[0]?.name, name);
		}
	});

	it("finds every tool by its own name", async () => {
		const { client } = await connectDiscover();
		for (const name of FULL_MODE_TOOL_NAMES) {
			const { tools } = await search(client, name, 50);
			assert.ok(
				tools.some((hit) => hit.name === name),
				`${name} not found by its own name`,
			);
		}
	});

	it("returns a one-sentence summary of at most 160 characters", async () => {
		const full = await connectFull();
		const { client } = await connectDiscover();
		const { tools } = await full.client.listTools();
		const hits = new Map<string, SearchHit>();
		for (const tool of tools) {
			for (const hit of (await search(client, tool.name, 50)).tools) {
				hits.set(hit.name, hit);
			}
		}
		assert.equal(hits.size, 227);
		for (const hit of hits.values()) {
			assert.ok(
				hit.summary.length <= 160,
				`${hit.name}: ${hit.summary.length}`,
			);
			assert.ok(hit.summary.length > 0, hit.name);
			assert.equal(typeof hit.readOnly, "boolean");
			assert.doesNotMatch(hit.summary, /\p{Cs}/u, hit.name);
		}

		// A truncated summary is a prefix of the description and stops at a word
		// boundary, never inside a word.
		let truncated = 0;
		for (const tool of tools) {
			const summary = hits.get(tool.name)?.summary ?? "";
			if (!summary.endsWith("…")) {
				continue;
			}
			truncated += 1;
			const description = (tool.description ?? "").replace(/\s+/g, " ").trim();
			const kept = summary.slice(0, -1);
			assert.ok(description.startsWith(kept), tool.name);
			assert.match(description.slice(kept.length), /^(?:\s|$)/, tool.name);
		}
		assert.ok(truncated > 0);
	});
});

describe("search ranking and summaries on a fixed registry", () => {
	function fakeTool(
		name: string,
		description: string,
		domain: DiscoverableTool["domain"] = "configs",
		readOnly = true,
	): DiscoverableTool {
		return {
			name,
			domain,
			title: name,
			description,
			annotations: { readOnlyHint: readOnly },
			readOnly,
			tool: {} as DiscoverableTool["tool"],
		};
	}

	function fakeRegistry(tools: DiscoverableTool[]): ToolRegistry {
		return {
			tools: new Map(tools.map((tool) => [tool.name, tool])),
			inputSchemaJson: () => undefined,
			call: async () => {
				throw new Error("not used");
			},
		};
	}

	it("sorts by score, then by name", () => {
		const registry = fakeRegistry([
			fakeTool("zeta_widget", "Does one thing."),
			fakeTool("alpha_note", "Mentions a widget only here."),
			fakeTool("beta_widget", "Does another thing."),
			fakeTool("gamma_other", "Unrelated."),
		]);

		const { tools, total } = searchTools(registry, "widget", 20);
		assert.equal(total, 3);
		assert.deepEqual(
			tools.map((hit) => hit.name),
			["beta_widget", "zeta_widget", "alpha_note"],
		);
	});

	it("scores a name hit above every other field combined", () => {
		const registry = fakeRegistry([
			fakeTool("a_other", "A widget in the description.", "keys"),
			fakeTool("b_widget", "Nothing relevant."),
		]);
		const { tools } = searchTools(registry, "widget", 20);
		assert.deepEqual(
			tools.map((hit) => hit.name),
			["b_widget", "a_other"],
		);
	});

	it("applies the limit after sorting and keeps the total", () => {
		const registry = fakeRegistry([
			fakeTool("c_widget", "x."),
			fakeTool("a_widget", "x."),
			fakeTool("b_widget", "x."),
		]);
		const { tools, total } = searchTools(registry, "widget", 2);
		assert.equal(total, 3);
		assert.deepEqual(
			tools.map((hit) => hit.name),
			["a_widget", "b_widget"],
		);
	});

	it("splits the query on any run of non-alphanumeric characters", () => {
		const registry = fakeRegistry([
			fakeTool("create_rate_limit", "Create a rate limit.", "limits"),
			fakeTool("list_configs", "List configs."),
			fakeTool("get_límite", "Reads a límite.", "limits"),
		]);
		const names = (query: string) =>
			searchTools(registry, query, 20).tools.map((hit) => hit.name);

		for (const query of [
			"rate-limit",
			"rate/limit",
			"rate.limit",
			"rate,limit",
			"RATE_LIMIT",
			"rate - limit",
			"(rate) [limit]",
			"rate\tlimit",
		]) {
			assert.deepEqual(names(query), ["create_rate_limit"], query);
		}
		for (const query of ["configs,", "configs.", "(configs)", "configs;"]) {
			assert.deepEqual(names(query), ["list_configs"], query);
		}
		assert.deepEqual(names("LÍMITE"), ["get_límite"]);
		assert.deepEqual(names("límite!"), ["get_límite"]);

		// Punctuation alone has no tokens, so it matches nothing.
		for (const query of ["-", ",,,", "/ . -"]) {
			assert.deepEqual(names(query), [], query);
		}
	});

	it("does not end a summary at an abbreviation or an identifier-led sentence", () => {
		const cases: Array<[string, string]> = [
			["Use e.g. a slug. Then more.", "Use e.g. a slug."],
			["Use i.e. the slug. Then more.", "Use i.e. the slug."],
			["Compare vs. Redis. Then more.", "Compare vs. Redis."],
			["Set a, b, etc. Then more.", "Set a, b, etc. Then more."],
			["Needs v1.2. Then more.", "Needs v1.2."],
			["Reads configs. and more text", "Reads configs. and more text"],
			// A period before a lowercase identifier still ends the sentence, which
			// is how many tool descriptions introduce an argument.
			[
				"Update a provider. reset_usage clears counters. More.",
				"Update a provider.",
			],
			["Change settings. blockInlineConfig true rejects.", "Change settings."],
			["Is it? Yes. Done.", "Is it?"],
			["Stop! Then go.", "Stop!"],
		];
		for (const [input, expected] of cases) {
			assert.equal(summarizeDescription(input), expected, input);
		}
	});

	it("truncates by code point and marks only a truncated summary", () => {
		const chars = (text: string) => Array.from(text).length;
		const emoji = "\u{1F600}";

		assert.equal(summarizeDescription(emoji.repeat(160)), emoji.repeat(160));
		const cut = summarizeDescription(emoji.repeat(161));
		assert.equal(cut, `${emoji.repeat(159)}…`);
		assert.equal(chars(cut), 160);
		assert.doesNotMatch(cut, /\p{Cs}/u);

		const long = summarizeDescription(`${"word ".repeat(60)}end.`);
		assert.ok(chars(long) <= 160);
		assert.ok(long.endsWith("…"));
		assert.equal(long.endsWith("..."), false);

		assert.equal(summarizeDescription("a".repeat(160)), "a".repeat(160));
		assert.equal(summarizeDescription("No terminator"), "No terminator");
		assert.equal(summarizeDescription("Done."), "Done.");
	});

	it("carries domain and readOnly through", () => {
		const registry = fakeRegistry([
			fakeTool("write_widget", "Writes.", "keys", false),
		]);
		assert.deepEqual(searchTools(registry, "widget", 20).tools, [
			{
				name: "write_widget",
				title: "write_widget",
				summary: "Writes.",
				domain: "keys",
				readOnly: false,
			},
		]);
	});

	it("summarizes to the first sentence and caps it at 160 characters", () => {
		assert.equal(
			summarizeDescription("List things. Then do more. Even more."),
			"List things.",
		);
		assert.equal(
			summarizeDescription("Line one\n  continues here. Second."),
			"Line one continues here.",
		);
		assert.equal(summarizeDescription("No terminator"), "No terminator");
		assert.equal(summarizeDescription("Is it? Yes."), "Is it?");
		assert.equal(summarizeDescription("  "), "");
		assert.equal(summarizeDescription("v1.2 shipped. Next."), "v1.2 shipped.");

		const long = `${"word ".repeat(60)}end.`;
		const summary = summarizeDescription(long);
		assert.ok(summary.length <= 160);
		assert.ok(summary.endsWith("…"));
		assert.equal(summarizeDescription("a".repeat(160)), "a".repeat(160));
		assert.equal(summarizeDescription("a".repeat(161)).length, 160);
	});
});

describe("call_tool applies the input element budget to the inner arguments", () => {
	// The server counts array elements plus object members in a tools/call
	// arguments payload against 10_000 (src/lib/mcp-server.ts). Through
	// call_tool the target's arguments sit inside {name, arguments}, which must
	// not eat into the target's own budget.
	const BUDGET = 10_000;
	// list_configs { current_page, padding } has two members before the padding.
	// padding is undeclared: under the cap the schema refuses it, which shows the
	// budget, checked first, let it through.
	const BASE_MEMBERS = 2;

	function flatPadding(elements: number): unknown[] {
		return Array(elements).fill(0);
	}

	/** A chain of single-element arrays `depth` deep, which counts as `depth` elements. */
	function nestedPadding(depth: number): unknown[] {
		let node: unknown[] = [0];
		for (let level = 1; level < depth; level += 1) {
			node = [node];
		}
		return node;
	}

	async function bothWays(padding: unknown[]) {
		const options = { toolDomains: ["configs" as const] };
		const full = await connectFull({}, options);
		const { client } = await connectDiscover({}, options);
		const args = { current_page: 1, padding };
		fetchCalls = [];
		const direct = await callDirect(full.client, "list_configs", args);
		const directCalls = fetchCalls;
		fetchCalls = [];
		const dispatched = await callThrough(client, "list_configs", args);
		return { direct, directCalls, dispatched, dispatchedCalls: fetchCalls };
	}

	it("accepts exactly the cap and rejects one over, the same as a direct call", async () => {
		const atCap = await bothWays(flatPadding(BUDGET - BASE_MEMBERS));
		assert.match(textOf(atCap.direct), /Unrecognized key: "padding"/);
		assert.deepEqual(atCap.dispatched, atCap.direct);
		assert.deepEqual(atCap.dispatchedCalls, atCap.directCalls);

		const overCap = await bothWays(flatPadding(BUDGET - BASE_MEMBERS + 1));
		assert.equal(overCap.direct.isError, true, "direct call over the cap");
		assert.equal(overCap.dispatched.isError, true, "call_tool over the cap");
		// The refusal names the target tool and the real cap, like a direct call.
		assert.match(
			textOf(overCap.dispatched),
			/tool list_configs: .*10000 elements/,
		);
		assert.deepEqual(overCap.dispatched, overCap.direct);

		const farOver = await bothWays(flatPadding(BUDGET * 3));
		assert.equal(farOver.dispatched.isError, true);
		assert.deepEqual(farOver.dispatched, farOver.direct);
		assert.equal(farOver.dispatchedCalls.length, 0);
		assert.equal(overCap.directCalls.length, 0);
		assert.equal(overCap.dispatchedCalls.length, 0);
	});

	it("counts nesting depth the same way as a direct call", async () => {
		for (const [depth, rejected] of [
			[BUDGET - BASE_MEMBERS, false],
			[BUDGET - BASE_MEMBERS + 1, true],
		] as const) {
			const { direct, dispatched, dispatchedCalls, directCalls } =
				await bothWays(nestedPadding(depth));
			const overBudget = (result: CallToolResult) =>
				/more than the maximum/.test(textOf(result));
			assert.equal(overBudget(direct), rejected, `direct, depth ${depth}`);
			assert.equal(
				overBudget(dispatched),
				rejected,
				`call_tool, depth ${depth}`,
			);
			assert.equal(
				dispatchedCalls.length,
				directCalls.length,
				`depth ${depth}`,
			);
		}
	});
});

describe("startup log", () => {
	it("logs the mode and the underlying tool count in discover mode", async () => {
		const full = await connectFull();
		const total = (await full.client.listTools()).tools.length;
		const info = mock.method(Logger, "info", () => {});
		try {
			process.env.PORTKEY_TOOL_MODE = "discover";
			logToolFilter();
			assert.equal(info.mock.callCount(), 1);
			const [message, extra] = info.mock.calls[0]?.arguments ?? [];
			assert.match(
				String(message),
				/Discover mode is on \(PORTKEY_TOOL_MODE\)/,
			);
			assert.match(String(message), new RegExp(`${total} registered tools`));
			assert.deepEqual(extra, {
				metadata: {
					toolCount: total,
					toolMode: "discover",
					exposedToolCount: 3,
				},
			});

			info.mock.resetCalls();
			process.env.PORTKEY_READ_ONLY = "true";
			logToolFilter();
			assert.equal(info.mock.callCount(), 1);
			const [readOnlyMessage] = info.mock.calls[0]?.arguments ?? [];
			assert.match(String(readOnlyMessage), /^Read-only mode is on/);
			assert.match(String(readOnlyMessage), /Discover mode is on/);
		} finally {
			info.mock.restore();
		}
	});

	it("stays silent in full mode with no filters", () => {
		const info = mock.method(Logger, "info", () => {});
		try {
			logToolFilter();
			assert.equal(info.mock.callCount(), 0);
		} finally {
			info.mock.restore();
		}
	});
});

describe("call_tool finishes a call the way the SDK's tools/call does", () => {
	/**
	 * A public server with the three discovery tools over a real registry, plus a
	 * `direct_probe` tool registered straight on the server. The registry's
	 * `get_config` is rewritten to behave exactly like `direct_probe`, so any
	 * difference between the two answers comes from call_tool.
	 */
	async function connectProbe(
		options: {
			outputSchema?: z.ZodType;
			value?: unknown;
			disabled?: boolean;
		} = {},
	) {
		const { outputSchema, value, disabled = false } = options;
		const server = new McpServer(
			{ name: "probe", version: "1" },
			{ capabilities: { tools: { listChanged: false } } },
		);
		const registry = createToolRegistry(getSharedPortkeyService(), {
			domains: ["configs"],
		});
		const entry = registry.tools.get("get_config");
		assert.ok(entry, "get_config is not in the registry");
		const callback = async () =>
			({ content: [], structuredContent: value }) as unknown as CallToolResult;

		entry.tool.update({
			paramsSchema: z.object({}),
			callback,
			...(outputSchema ? { outputSchema } : {}),
		});
		if (!outputSchema) {
			entry.tool.outputSchema = undefined;
			entry.tool.outputSchemaJson = undefined;
		}
		const direct = server.registerTool(
			"direct_probe",
			{ inputSchema: z.object({}), ...(outputSchema ? { outputSchema } : {}) },
			callback,
		);
		if (disabled) {
			entry.tool.disable();
			direct.disable();
		}
		registerDiscoverTools(server, registry, { readOnly: false });

		const client = new Client({
			name: "tool-discover-mode-test",
			version: "1",
		});
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		openConnections.push({
			client,
			close: async () => {
				await Promise.allSettled([client.close(), server.close()]);
			},
		});
		return client;
	}

	const CASES: Array<[string, z.ZodType | undefined, unknown]> = [
		["an array with an array output schema", z.array(z.number()), [1, 2, 3]],
		["an array with no output schema", undefined, [1, 2, 3]],
		["a number with no output schema", undefined, 7],
		[
			"an object under an output schema whose root isn't an object",
			z.union([z.object({ a: z.number() }), z.array(z.number())]),
			{ a: 1 },
		],
	];

	for (const [label, outputSchema, value] of CASES) {
		it(`projects structuredContent like a direct call for ${label}`, async () => {
			const client = await connectProbe({ outputSchema, value });
			const direct = await callDirect(client, "direct_probe");
			const dispatched = await callThrough(client, "get_config");

			assert.notEqual(direct.isError, true, JSON.stringify(direct.content));
			assert.notEqual(
				dispatched.isError,
				true,
				JSON.stringify(dispatched.content),
			);
			assert.notEqual(direct.structuredContent, undefined);
			assert.deepEqual(dispatched, direct);
		});
	}

	it("refuses a disabled registry tool with the SDK's disabled error", async () => {
		const client = await connectProbe({ value: { ok: true }, disabled: true });
		await assert.rejects(
			callDirect(client, "direct_probe"),
			/Tool direct_probe disabled/,
		);

		const dispatched = await callThrough(client, "get_config");
		assert.equal(dispatched.isError, true);
		assert.equal(textOf(dispatched), "Tool get_config disabled");
		assert.equal(fetchCalls.length, 0);

		// tools/list leaves a disabled tool out, so describe_tool does too.
		const described = await callDirect(client, "describe_tool", {
			name: "get_config",
		});
		assert.equal(described.isError, true);
		assert.equal(textOf(described), "Tool get_config not found");

		// search_tools hides it as well, so search never offers a tool that
		// describe_tool then says doesn't exist.
		const searched = await callDirect(client, "search_tools", {
			query: "get_config",
		});
		const found = (
			searched.structuredContent as { tools: Array<{ name: string }> }
		).tools.map((tool) => tool.name);
		assert.ok(!found.includes("get_config"), JSON.stringify(found));
	});

	it("still runs an enabled registry tool like a direct call", async () => {
		const client = await connectProbe({ value: { ok: true } });
		const direct = await callDirect(client, "direct_probe");
		const dispatched = await callThrough(client, "get_config");
		assert.notEqual(dispatched.isError, true, JSON.stringify(dispatched));
		assert.deepEqual(dispatched, direct);
	});

	it("describes a registered tool whose schema JSON is unavailable with an empty object schema", async () => {
		const tool: DiscoverableTool = {
			name: "odd_tool",
			domain: "configs",
			title: "Odd tool",
			description: "Has no schema JSON.",
			annotations: { readOnlyHint: true },
			readOnly: true,
			tool: {} as DiscoverableTool["tool"],
		};
		const registry: ToolRegistry = {
			tools: new Map([[tool.name, tool]]),
			inputSchemaJson: () => undefined,
			call: async () => {
				throw new Error("not used");
			},
		};
		const server = new McpServer(
			{ name: "probe", version: "1" },
			{ capabilities: { tools: { listChanged: false } } },
		);
		registerDiscoverTools(server, registry, { readOnly: true });
		const client = new Client({
			name: "tool-discover-mode-test",
			version: "1",
		});
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		openConnections.push({
			client,
			close: async () => {
				await Promise.allSettled([client.close(), server.close()]);
			},
		});

		const described = await callDirect(client, "describe_tool", {
			name: "odd_tool",
		});
		assert.notEqual(described.isError, true, JSON.stringify(described));
		assert.deepEqual(
			(described.structuredContent as { inputSchema: unknown }).inputSchema,
			{ type: "object", properties: {} },
		);
		const missing = await callDirect(client, "describe_tool", {
			name: "no_such_tool",
		});
		assert.equal(textOf(missing), "Tool no_such_tool not found");
	});
});

describe("discover edge paths on a stubbed registry", () => {
	function stubTool(
		key: string,
		overrides: Partial<DiscoverableTool> = {},
	): [string, DiscoverableTool] {
		return [
			key,
			{
				name: key,
				domain: "configs",
				title: key,
				description: "A stub tool.",
				annotations: { readOnlyHint: true },
				readOnly: true,
				tool: { enabled: true } as DiscoverableTool["tool"],
				...overrides,
			},
		];
	}

	async function connectStub(registry: ToolRegistry) {
		const server = new McpServer(
			{ name: "probe", version: "1" },
			{ capabilities: { tools: { listChanged: false } } },
		);
		registerDiscoverTools(server, registry, { readOnly: false });
		const client = new Client({
			name: "tool-discover-mode-test",
			version: "1",
		});
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		openConnections.push({
			client,
			close: async () => {
				await Promise.allSettled([client.close(), server.close()]);
			},
		});
		return client;
	}

	it("keeps registration order for two entries that share a name and a score", () => {
		const registry: ToolRegistry = {
			tools: new Map([
				stubTool("first_slot", { name: "twin_widget", title: "First" }),
				stubTool("second_slot", { name: "twin_widget", title: "Second" }),
			]),
			inputSchemaJson: () => undefined,
			call: async () => {
				throw new Error("not used");
			},
		};

		const { tools, total } = searchTools(registry, "widget", 20);
		assert.equal(total, 2);
		assert.deepEqual(
			tools.map((hit) => hit.title),
			["First", "Second"],
		);
	});

	it("hands an input-required result from the registry back to the client unprojected, so the client's retry reaches the tool again", async () => {
		const pending = {
			resultType: "input_required",
			requestState: "state-1",
		};
		const seen: unknown[] = [];
		const registry: ToolRegistry = {
			tools: new Map([stubTool("needs_input")]),
			inputSchemaJson: () => undefined,
			call: async (_tool, args) => {
				seen.push(args);
				// The client's driver retries an input_required answer on its own,
				// so the second round gets a finished result.
				return seen.length === 1
					? (pending as never)
					: { content: [{ type: "text", text: "done" }] };
			},
		};
		const client = await connectStub(registry);

		const result = await callThrough(client, "needs_input", { a: 1 });

		assert.deepEqual(seen, [{ a: 1 }, { a: 1 }]);
		assert.notEqual(result.isError, true, JSON.stringify(result));
		assert.equal(textOf(result), "done");
	});

	describe("registry.call error handling", () => {
		function registryWithThrowingTool(thrown: unknown) {
			const registry = createToolRegistry(getSharedPortkeyService(), {
				domains: ["configs"],
			});
			const entry = registry.tools.get("get_config");
			assert.ok(entry, "get_config is not in the registry");
			entry.tool.update({
				paramsSchema: z.object({}),
				callback: async () => {
					throw thrown;
				},
			});
			return { registry, entry };
		}

		const ctx = {} as Parameters<ToolRegistry["call"]>[2];

		it("rethrows a URL-elicitation-required protocol error instead of turning it into a result", async () => {
			const error = new ProtocolError(
				ProtocolErrorCode.UrlElicitationRequired,
				"Open the URL first",
			);
			const { registry, entry } = registryWithThrowingTool(error);
			await assert.rejects(registry.call(entry, {}, ctx), (caught) => {
				assert.equal(caught, error);
				return true;
			});
		});

		it("turns any other protocol error into an error result with its message", async () => {
			const { registry, entry } = registryWithThrowingTool(
				new ProtocolError(ProtocolErrorCode.InvalidParams, "Bad params"),
			);
			const result = (await registry.call(entry, {}, ctx)) as CallToolResult;
			assert.equal(result.isError, true);
			assert.equal(textOf(result), "Bad params");
		});

		it("stringifies a thrown value that isn't an Error", async () => {
			const { registry, entry } = registryWithThrowingTool("plain failure");
			const result = (await registry.call(entry, {}, ctx)) as CallToolResult;
			assert.equal(result.isError, true);
			assert.equal(textOf(result), "plain failure");
		});
	});

	it("falls back to the tool name, an empty description and empty annotations when the SDK tool has none", async () => {
		const original = McpServer.prototype.registerTool;
		const stripped = mock.method(
			McpServer.prototype,
			"registerTool",
			function (
				this: McpServer,
				name: string,
				config: Record<string, unknown>,
				callback: unknown,
			) {
				const { title, description, annotations, ...rest } = config;
				void title;
				void description;
				void annotations;
				return (original as (...a: unknown[]) => unknown).call(
					this,
					name,
					rest,
					callback,
				);
			},
		);
		let registry: ToolRegistry;
		try {
			registry = createToolRegistry(getSharedPortkeyService(), {
				domains: ["configs"],
			});
		} finally {
			stripped.mock.restore();
		}

		const entry = registry.tools.get("get_config");
		assert.ok(entry, "get_config is not in the registry");
		assert.equal(entry.title, "get_config");
		assert.equal(entry.description, "");
		assert.deepEqual(entry.annotations, {});
		assert.equal(entry.readOnly, false);
	});
});

describe("discover.ts MT33 mutation survivors", () => {
	function stub(
		name: string,
		overrides: Partial<DiscoverableTool> = {},
	): [string, DiscoverableTool] {
		return [
			name,
			{
				name,
				domain: "configs",
				title: name,
				description: "A stub tool.",
				annotations: { readOnlyHint: true },
				readOnly: true,
				tool: { enabled: true } as DiscoverableTool["tool"],
				...overrides,
			},
		];
	}

	function registryOf(
		entries: Array<[string, DiscoverableTool]>,
		call: ToolRegistry["call"] = async () => {
			throw new Error("not used");
		},
	): ToolRegistry {
		return { tools: new Map(entries), inputSchemaJson: () => undefined, call };
	}

	async function connectRegistered(
		registry: ToolRegistry,
		readOnly: boolean,
		beforeRegister: (server: McpServer) => void = () => {},
	) {
		const server = new McpServer(
			{ name: "probe", version: "1" },
			{ capabilities: { tools: { listChanged: false } } },
		);
		beforeRegister(server);
		registerDiscoverTools(server, registry, { readOnly });
		const client = new Client({
			name: "tool-discover-mode-test",
			version: "1",
		});
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		openConnections.push({
			client,
			close: async () => {
				await Promise.allSettled([client.close(), server.close()]);
			},
		});
		return client;
	}

	it("backs off to a space exactly halfway through the summary, and not to one just before it", () => {
		// The only space sits at code point 80, which is MAX_SUMMARY_LENGTH / 2.
		assert.equal(
			summarizeDescription(`${"a".repeat(80)} ${"b".repeat(100)}`),
			`${"a".repeat(80)}…`,
		);
		// At 79 backing off would throw away more than half, so the cut stays at 159.
		assert.equal(
			summarizeDescription(`${"a".repeat(79)} ${"b".repeat(101)}`),
			`${"a".repeat(79)} ${"b".repeat(79)}…`,
		);
	});

	it("matches a query word that only the title carries", () => {
		const registry = registryOf([
			stub("zzz_one", { title: "Widget Manager", description: "Unrelated." }),
			stub("aaa_two", { title: "Other", description: "Unrelated." }),
		]);
		const { tools, total } = searchTools(registry, "widget", 20);
		assert.equal(total, 1);
		assert.deepEqual(
			tools.map((hit) => hit.name),
			["zzz_one"],
		);
	});

	it("adds a title hit to a name hit instead of subtracting it", () => {
		// Name plus title is 12 and title alone is 4. If the title weight were
		// subtracted, both would score 4 and the name order would put a_other first.
		const registry = registryOf([
			stub("a_other", { title: "Widget thing", description: "x." }),
			stub("z_widget", { title: "Widget", description: "x." }),
		]);
		const { tools } = searchTools(registry, "widget", 20);
		assert.deepEqual(
			tools.map((hit) => hit.name),
			["z_widget", "a_other"],
		);
	});

	it("advertises each discover tool's title, description, argument docs and annotations", async () => {
		type ListedTool = Awaited<ReturnType<Client["listTools"]>>["tools"][number];
		const describeListed = (tool: ListedTool | undefined) => {
			assert.ok(tool, "tool is not listed");
			const { properties } = tool.inputSchema as {
				properties: Record<string, { description?: string }>;
			};
			return {
				title: tool.title,
				description: tool.description,
				annotations: tool.annotations,
				argumentDocs: Object.fromEntries(
					Object.entries(properties).map(([key, value]) => [
						key,
						value.description,
					]),
				),
			};
		};
		const listed = async (readOnly: boolean) => {
			const client = await connectRegistered(registryOf([]), readOnly);
			const { tools } = await client.listTools();
			return new Map(tools.map((tool) => [tool.name, tool]));
		};

		const open = await listed(false);
		assert.deepEqual(describeListed(open.get("search_tools")), {
			title: "Search Portkey Admin Tools",
			description:
				"Search the Portkey Admin tools this server hosts by keyword. Every word in the query must match a tool's name, title, description or domain. A query can be at most 500 characters. Use this first, then describe_tool for a tool's input schema, then call_tool to run it.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			argumentDocs: {
				query: "Keywords to look for, such as 'list configs' or 'rate limit'",
				limit: "Maximum tools to return (1-50)",
			},
		});
		assert.deepEqual(describeListed(open.get("describe_tool")), {
			title: "Describe a Portkey Admin Tool",
			description:
				"Return one tool's full description, annotations and JSON input schema, the same schema a normal tools/list entry carries. Use this before call_tool so the arguments are right.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			argumentDocs: { name: "Exact tool name from search_tools" },
		});
		assert.deepEqual(describeListed(open.get("call_tool")), {
			title: "Call a Portkey Admin Tool",
			description:
				"Run a tool found with search_tools, passing the arguments its input schema from describe_tool asks for. Returns the tool's own result. Can reach write and destructive tools, so confirm the tool and arguments first.",
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: true,
			},
			argumentDocs: {
				name: "Exact tool name from search_tools",
				arguments: "Arguments for the tool, matching its input schema",
			},
		});

		const readOnly = await listed(true);
		assert.deepEqual(describeListed(readOnly.get("call_tool")), {
			title: "Call a Portkey Admin Tool",
			description:
				"Run a read tool found with search_tools, passing the arguments its input schema from describe_tool asks for. Returns the tool's own result. Write tools are not available on this server.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
			argumentDocs: {
				name: "Exact tool name from search_tools",
				arguments: "Arguments for the tool, matching its input schema",
			},
		});
	});

	it("projects a finished result but never an input-required one", async () => {
		const pending = {
			resultType: "input_required",
			requestState: "state-1",
		};
		const finished = { content: [{ type: "text" as const, text: "done" }] };
		let rounds = 0;
		const registry = registryOf([stub("needs_input")], async () => {
			rounds += 1;
			return rounds === 1 ? (pending as never) : finished;
		});
		let projected: ReturnType<typeof mock.method> | undefined;
		const client = await connectRegistered(registry, false, (server) => {
			projected = mock.method(server.server, "projectCallToolResult");
		});

		const result = await callThrough(client, "needs_input", {});

		assert.equal(rounds, 2);
		assert.equal(textOf(result), "done");
		// The client's retry drove the second round. The handler projects that
		// finished result, and the SDK's own tools/call step projects what the
		// handler returned. The input-required answer reaches neither.
		assert.equal(projected?.mock.callCount(), 2);
		for (const call of projected?.mock.calls ?? []) {
			assert.deepEqual(call.arguments[0], finished);
		}
	});
});

describe("discover mode over HTTP", () => {
	it("reads PORTKEY_TOOL_MODE per server and lists three tools", async () => {
		Object.assign(process.env, {
			MCP_AUTH_MODE: "none",
			MCP_ALLOW_UNAUTHENTICATED_HTTP: "true",
			MCP_HOST: "127.0.0.1",
			MCP_TRANSPORT: "http",
			PORT: "32127",
			RATE_LIMIT_ENABLED: "false",
			ALLOWED_ORIGINS: "http://127.0.0.1",
			PORTKEY_TOOL_MODE: "discover",
		});
		const { createHttpAppRuntime } = await import("../src/lib/http-app.js");
		const runtime = createHttpAppRuntime();
		const server: HttpServer = createHttpServer(runtime.app);
		await new Promise<void>((resolveListen, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", resolveListen);
		});
		const address = server.address();
		assert.ok(address && typeof address !== "string");
		try {
			const listTools = async (): Promise<string[]> => {
				// The global fetch is the Portkey stub here, so use the real one.
				const response = await ORIGINAL_FETCH(
					`http://127.0.0.1:${address.port}/mcp`,
					{
						method: "POST",
						headers: {
							accept: "application/json, text/event-stream",
							"content-type": "application/json",
						},
						body: JSON.stringify({
							jsonrpc: "2.0",
							id: 1,
							method: "tools/list",
							params: {},
						}),
					},
				);
				assert.equal(response.status, 200);
				const line = (await response.text())
					.split("\n")
					.find((entry) => entry.startsWith("data: "));
				assert.ok(line, "no SSE data line in tools/list response");
				return JSON.parse(line.slice("data: ".length)).result.tools.map(
					(tool: { name: string }) => tool.name,
				);
			};

			assert.deepEqual(await listTools(), [
				"search_tools",
				"describe_tool",
				"call_tool",
			]);
			process.env.PORTKEY_TOOL_MODE = "full";
			assert.equal((await listTools()).length, 227);
		} finally {
			await runtime.closeHttpApp().catch(() => {});
			await new Promise<void>((resolveClose) => {
				server.closeAllConnections();
				server.close(() => resolveClose());
			});
		}
	});
});

describe("SR4 resource bounds in discover mode", () => {
	function plainTool(
		name: string,
		description: string,
		domain: DiscoverableTool["domain"] = "keys",
	): DiscoverableTool {
		return {
			name,
			domain,
			title: name,
			description,
			annotations: { readOnlyHint: true },
			readOnly: true,
			tool: {} as DiscoverableTool["tool"],
		};
	}

	function plainRegistry(tools: DiscoverableTool[]): ToolRegistry {
		return {
			tools: new Map(tools.map((tool) => [tool.name, tool])),
			inputSchemaJson: () => undefined,
			call: async () => {
				throw new Error("not used");
			},
		};
	}

	it("rejects a query over 500 characters with the normal validation error and accepts 500", async () => {
		const { client } = await connectDiscover();

		const tooLong = await callDirect(client, "search_tools", {
			query: "list ".repeat(101),
		});
		assert.equal(tooLong.isError, true);
		assert.match(textOf(tooLong), /Invalid arguments for tool search_tools/);

		const huge = await callDirect(client, "search_tools", {
			query: "list ".repeat(200_000),
		});
		assert.equal(huge.isError, true);
		assert.match(textOf(huge), /Invalid arguments for tool search_tools/);

		// The cap counts the trimmed query, so 500 characters plus spaces pass.
		const atLimit = await callDirect(client, "search_tools", {
			query: `  ${"a".repeat(500)}  `,
		});
		assert.notEqual(atLimit.isError, true, JSON.stringify(atLimit.content));
		const justOver = await callDirect(client, "search_tools", {
			query: "a".repeat(501),
		});
		assert.equal(justOver.isError, true);
	});

	it("ranks a repeated word as many times as it is repeated", () => {
		const registry = plainRegistry([
			plainTool("list_alpha", "Works on configs."),
			plainTool("aa_configs", "Does a list."),
		]);
		const names = (query: string) =>
			searchTools(registry, query, 20).tools.map((hit) => hit.name);

		// A tie on one mention each, so the name decides.
		assert.deepEqual(names("list configs"), ["aa_configs", "list_alpha"]);
		// Saying "list" twice counts it twice, as it did before words were deduped.
		assert.deepEqual(names("list list configs"), ["list_alpha", "aa_configs"]);
		assert.deepEqual(names("LIST, list/configs list"), [
			"list_alpha",
			"aa_configs",
		]);
	});

	it("searches a very long query of repeated words quickly", () => {
		const registry = createToolRegistry(getSharedPortkeyService(), {});
		const query = "list ".repeat(400_000);

		const start = performance.now();
		const { total } = searchTools(registry, query, 20);
		const elapsed = performance.now() - start;

		assert.ok(total > 10);
		// Scoring every word against every tool took about 2 s here.
		assert.ok(elapsed < 400, `took ${elapsed.toFixed(0)} ms`);
	});

	it("MT41 repeats an unknown tool name as it is when no values are to be scrubbed", async () => {
		const server = new McpServer(
			{ name: "probe", version: "1" },
			{ capabilities: { tools: { listChanged: false } } },
		);
		const registry = createToolRegistry(getSharedPortkeyService(), {
			domains: ["configs"],
		});
		registerDiscoverTools(server, registry, { readOnly: false });
		const client = new Client({ name: "mt41-test", version: "1" });
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		openConnections.push({
			client,
			close: async () => {
				await Promise.allSettled([client.close(), server.close()]);
			},
		});

		for (const tool of ["describe_tool", "call_tool"]) {
			const result = await callDirect(client, tool, {
				name: "Stryker was here undefined",
			});
			assert.equal(result.isError, true);
			assert.equal(textOf(result), "Tool Stryker was here undefined not found");
		}
	});

	it("clips and scrubs the tool name an unknown-tool error repeats", async () => {
		const key = "pk-sr4-secret-key-value";
		const server = new McpServer(
			{ name: "probe", version: "1" },
			{ capabilities: { tools: { listChanged: false } } },
		);
		const registry = createToolRegistry(getSharedPortkeyService(), {
			domains: ["configs"],
			redactValues: [key],
		});
		registerDiscoverTools(server, registry, { readOnly: false });
		const client = new Client({ name: "sr4-test", version: "1" });
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		openConnections.push({
			client,
			close: async () => {
				await Promise.allSettled([client.close(), server.close()]);
			},
		});

		for (const tool of ["describe_tool", "call_tool"]) {
			const long = await callDirect(client, tool, { name: "x".repeat(50_000) });
			assert.equal(long.isError, true);
			assert.equal(textOf(long), `Tool ${"x".repeat(100)}... not found`);

			const keyed = await callDirect(client, tool, {
				name: `before-${key}-after`,
			});
			assert.equal(textOf(keyed), "Tool before-[REDACTED]-after not found");

			// A key that sits where the clip would fall is scrubbed whole first.
			const straddling = await callDirect(client, tool, {
				name: `${"y".repeat(90)}${key}${"z".repeat(500)}`,
			});
			const text = textOf(straddling);
			assert.ok(!text.includes("pk-sr4"), text);
			assert.ok(text.length < 150, `${text.length} characters`);

			const short = await callDirect(client, tool, { name: "no_such_tool" });
			assert.equal(textOf(short), "Tool no_such_tool not found");
		}
	});

	it("does not split a surrogate pair when it clips a name", async () => {
		const { client } = await connectDiscover();
		const pair = String.fromCharCode(0xd83d, 0xde00);
		const name = pair.repeat(150);

		const result = await callDirect(client, "describe_tool", { name });

		assert.equal(textOf(result), `Tool ${pair.repeat(100)}... not found`);
	});
});

// MT41 (scoped local run on 0fb7ce9) over the lines SR4 changed in
// src/tools/discover.ts left 2 survivors. 1 is killed in the "MT41" test
// above (the default for `redactValues` in unknownToolResult). This one
// cannot change observable behaviour, so it has no test. The line number is
// that of that run.
//
// - 313 `tokens.size === 0` to false in searchTools: with no tokens, scoreTool
//   loops over nothing and returns 0, and `score > 0` drops every tool, so the
//   result is the same empty list.
