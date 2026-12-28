/**
 * A number argument given as null, "", a boolean or an array used to be turned
 * into 0 or 1 and sent. Drives a real createMcpServer through an in-memory
 * client, so the input schemas run the way they do for a caller, and asserts
 * what goes on the wire.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createMcpServer } from "../src/lib/mcp-server.js";

const ORIGINAL_ENV = { ...process.env };

type Json = Record<string, unknown>;
type Call = { method: string; path: string; query: Json; body?: Json };

let originalFetch: typeof globalThis.fetch;
let calls: Call[];

beforeEach(() => {
	process.env.PORTKEY_API_KEY = "test-key-null-numbers";
	delete process.env.PORTKEY_TOOL_DOMAINS;
	originalFetch = globalThis.fetch;
	calls = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		calls.push({
			method: init?.method ?? "GET",
			path: url.pathname,
			query: Object.fromEntries(url.searchParams),
			body:
				init?.body === undefined
					? undefined
					: (JSON.parse(String(init.body)) as Json),
		});
		if (url.pathname.endsWith("/scim/mappings")) {
			return Response.json({
				object: "organisation_scim_mapping_list",
				mappings: [],
				total_count: 0,
				page: 0,
				page_size: 50,
			});
		}
		return Response.json({
			data_points: [],
			summary: {},
			id: "id-1",
			slug: "s",
			version_id: "v-1",
			prompt_version_id: "v-2",
			success: true,
			total: 0,
			data: [],
			users: [],
			mappings: [],
			groups: [],
			choices: [],
		});
	}) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
	process.env = { ...ORIGINAL_ENV };
});

async function callTool(
	name: string,
	args: Json,
): Promise<{ isError: boolean; text: string }> {
	const { server } = createMcpServer({});
	const client = new Client({ name: "null-numbers-test", version: "1.0.0" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		const result = (await client.callTool({ name, arguments: args })) as {
			isError?: boolean;
		};
		return { isError: result.isError === true, text: JSON.stringify(result) };
	} finally {
		await Promise.allSettled([client.close(), server.close()]);
	}
}

/** The last request a successful call sent. */
async function sent(name: string, args: Json): Promise<Call> {
	calls = [];
	const result = await callTool(name, args);
	assert.equal(result.isError, false, result.text);
	const call = calls.at(-1);
	assert.ok(call, `${name} sent nothing`);
	return call;
}

/** `value` put at a dotted path, where a numeric part is an array index. */
function withValue(args: Json, path: string, value: unknown): Json {
	const copy = structuredClone(args);
	const parts = path.split(".");
	const last = parts.pop() as string;
	let node = copy;
	parts.forEach((part, index) => {
		const next = parts[index + 1] ?? last;
		node[part] ??= /^\d+$/.test(next) ? [] : {};
		node = node[part] as Json;
	});
	node[last] = value;
	return copy;
}

function valueAt(body: unknown, path: string): unknown {
	return path
		.split(".")
		.reduce<unknown>((node, part) => (node as Json | undefined)?.[part], body);
}

const UUID = "550e8400-e29b-41d4-a716-446655440000";
const TIMES = {
	time_of_generation_min: "2026-01-01T00:00:00Z",
	time_of_generation_max: "2026-02-01T00:00:00Z",
};
const POLICY = {
	conditions: [{ key: "api_key", value: "*" }],
	group_by: [{ key: "api_key" }],
};
const RATE = { type: "requests", unit: "rpm" };
const METADATA = { client_id: "c", app: "sample-app", env: "dev" };
const EXPORT = {
	workspace_id: "w1",
	time_min: "2026-01-01T00:00:00Z",
	time_max: "2026-02-01T00:00:00Z",
	requested_fields: ["id"],
};
const API_KEY = {
	type: "organisation",
	sub_type: "service",
	name: "k",
	scopes: ["logs.view"],
};
const RUN = { prompt_id: "p", variables: {}, metadata: METADATA };

/** Each entry: a tool, its other arguments, and a number argument of it. */
const REFUSED_FIELDS: Array<[tool: string, args: Json, path: string]> = [
	["create_rate_limit", { ...POLICY, ...RATE }, "value"],
	["update_rate_limit", { id: "r1" }, "value"],
	["create_usage_limit", { ...POLICY, type: "cost" }, "credit_limit"],
	["update_usage_limit", { id: "u1" }, "credit_limit"],
	["create_workspace", { name: "w" }, "usage_limits.0.credit_limit"],
	[
		"create_workspace",
		{ name: "w", rate_limits: [RATE] },
		"rate_limits.0.value",
	],
	[
		"update_workspace",
		{ workspace_id: "w1" },
		"usage_limits.0.alert_threshold",
	],
	[
		"update_workspace",
		{ workspace_id: "w1", rate_limits: [RATE] },
		"rate_limits.0.value",
	],
	["create_config", { name: "c" }, "retry_on_status_codes.0"],
	["create_config", { name: "c" }, "cache_max_age"],
	["update_config", { slug: "c" }, "retry_on_status_codes.0"],
	["update_config", { slug: "c" }, "retry_attempts"],
	[
		"create_virtual_key",
		{ name: "v", provider: "openai", key: "k" },
		"alert_threshold",
	],
	[
		"update_virtual_key",
		{ slug: "v", rate_limits: [RATE] },
		"rate_limits.0.value",
	],
	["update_virtual_key", { slug: "v" }, "credit_limit"],
	[
		"create_api_key",
		{ ...API_KEY, rate_limits: [RATE] },
		"rate_limits.0.value",
	],
	["create_api_key", API_KEY, "periodic_reset_days"],
	["update_api_key", { id: UUID }, "alert_threshold"],
	["update_api_key", { id: UUID }, "rate_limit_rpm"],
	["rotate_api_key", { id: UUID }, "key_transition_period_ms"],
	[
		"create_provider",
		{ name: "p", integration_id: "openai" },
		"alert_threshold",
	],
	[
		"update_provider",
		{ slug: "p", rate_limits: [RATE] },
		"rate_limits.0.value",
	],
	["update_provider", { slug: "p" }, "periodic_reset_days"],
	[
		"update_integration_workspaces",
		{ slug: "i", workspaces: [{ id: "ws-1", enabled: true }] },
		"workspaces.0.alert_threshold",
	],
	[
		"update_integration_workspaces",
		{ slug: "i", workspaces: [], global_workspace_access_enabled: true },
		"global_alert_threshold",
	],
	["publish_prompt", { prompt_id: "p" }, "version"],
	["publish_partial", { prompt_partial_id: "p" }, "version"],
	["create_feedback", { trace_id: "t" }, "value"],
	["update_feedback", { id: "f" }, "weight"],
	["insert_log", {}, "response_status"],
	["insert_log", {}, "response_time"],
	["list_scim_group_mappings", {}, "page_size"],
	["get_user_stats", TIMES, "cost_min"],
];

/** Nullable fields: null goes on the wire as null, the rest is refused. */
const NULLABLE_FIELDS: Array<
	[tool: string, args: Json, path: string, wire: string]
> = [
	[
		"create_usage_limit",
		{ ...POLICY, type: "cost", credit_limit: 5 },
		"alert_threshold",
		"alert_threshold",
	],
	[
		"update_usage_limit",
		{ id: "u1" },
		"periodic_reset_days",
		"periodic_reset_days",
	],
	[
		"create_workspace",
		{ name: "w" },
		"usage_limits.0.periodic_reset_days",
		"usage_limits.0.periodic_reset_days",
	],
	[
		"create_guardrail",
		{ name: "g", checks: [{ id: "default.wordCount" }], actions: {} },
		"actions.on_fail.feedback.value",
		"actions.on_fail.feedback.value",
	],
	[
		"update_guardrail",
		{ guardrail_id: "g", actions: {} },
		"actions.on_success.weight",
		"actions.on_success.weight",
	],
	[
		"render_prompt",
		{ prompt_id: "p", variables: {} },
		"hyperparameters.temperature",
		"temperature",
	],
	["run_prompt_completion", RUN, "hyperparameters.max_tokens", "max_tokens"],
	[
		"create_integration",
		{ name: "i", ai_provider_id: "openai" },
		"pricing_adjustments.multiplier.default",
		"pricing_adjustments.multiplier.default",
	],
	[
		"update_integration",
		{ slug: "i" },
		"pricing_adjustments.multiplier.request_token",
		"pricing_adjustments.multiplier.request_token",
	],
	[
		"update_integration_models",
		{
			slug: "i",
			models: [
				{ slug: "m", enabled: true, pricing_config: { type: "static" } },
			],
		},
		"models.0.pricing_config.pay_as_you_go.request_token.price",
		"models.0.pricing_config.pay_as_you_go.request_token.price",
	],
	[
		"update_integration_workspaces",
		{ slug: "i", workspaces: [{ id: "ws-1", enabled: true }] },
		"workspaces.0.usage_limits.0.credit_limit",
		"workspaces.0.usage_limits.0.credit_limit",
	],
];

const NOT_NUMBERS: unknown[] = ["", "  ", true, false, []];

async function assertRefused(
	tool: string,
	args: Json,
	path: string,
	value: unknown,
): Promise<void> {
	calls = [];
	const result = await callTool(tool, withValue(args, path, value));
	const label = `${tool} ${path}=${JSON.stringify(value)}`;
	assert.equal(result.isError, true, `${label}: ${result.text}`);
	assert.match(result.text, /expected a number or a numeric string/, label);
	assert.deepEqual(calls, [], `${label} must not send anything`);
}

describe("a value that isn't a number is refused before anything is sent", () => {
	for (const [tool, args, path] of REFUSED_FIELDS) {
		it(`${tool} ${path}`, async () => {
			for (const value of [null, ...NOT_NUMBERS]) {
				await assertRefused(tool, args, path, value);
			}
		});
	}
});

describe("a nullable number is sent as null", () => {
	for (const [tool, args, path, wire] of NULLABLE_FIELDS) {
		it(`${tool} ${path}`, async () => {
			const call = await sent(tool, withValue(args, path, null));
			assert.equal(valueAt(call.body, wire), null, JSON.stringify(call.body));
			for (const value of NOT_NUMBERS) {
				await assertRefused(tool, args, path, value);
			}
		});
	}
});

describe("numbers and numeric strings are sent as before", () => {
	it("on a required, an array and a nullable field", async () => {
		const rate = await sent("update_rate_limit", { id: "r1", value: " 5 " });
		assert.equal(rate.body?.value, 5);

		const config = await sent("create_config", {
			name: "c",
			retry_attempts: "3",
			retry_on_status_codes: ["429", 500],
		});
		assert.deepEqual(valueAt(config.body, "config.retry"), {
			attempts: 3,
			on_status_codes: [429, 500],
		});

		const usage = await sent("update_usage_limit", {
			id: "u1",
			credit_limit: 0,
			alert_threshold: "1e2",
		});
		assert.equal(usage.body?.credit_limit, 0);
		assert.equal(usage.body?.alert_threshold, 100);
	});

	it("keeps the response_status default", async () => {
		const call = await sent("insert_log", {});
		assert.equal(valueAt(call.body, "response.status"), 200);
	});

	it("still refuses a word and a number out of range", async () => {
		await assert.doesNotReject(async () => {
			const word = await callTool("update_rate_limit", {
				id: "r1",
				value: "lots",
			});
			assert.match(word.text, /expected a number or a numeric string/);
			const low = await callTool("update_api_key", {
				id: UUID,
				rate_limit_rpm: 0,
			});
			assert.equal(low.isError, true);
			assert.match(low.text, />0/);
		});
		assert.deepEqual(calls, []);
	});
});

describe("a workspace's is_default is a flag", () => {
	const TOOLS: Array<[tool: string, args: Json]> = [
		["create_workspace", { name: "w" }],
		["update_workspace", { workspace_id: "w1" }],
	];
	const SENT: Array<[value: unknown, wire: number]> = [
		[true, 1],
		[false, 0],
		[1, 1],
		["0", 0],
	];

	for (const [tool, args] of TOOLS) {
		it(`${tool} sends true and false as 1 and 0`, async () => {
			for (const [value, expected] of SENT) {
				const call = await sent(tool, { ...args, is_default: value });
				const flag = valueAt(call.body, "defaults.is_default");
				assert.equal(flag, expected, `${value}`);
			}
		});

		it(`${tool} still refuses null, a blank string and an array`, async () => {
			for (const value of [null, "", "  ", []]) {
				await assertRefused(tool, args, "is_default", value);
			}
		});
	}
});

// ===== Optional paging and filters: null or blank means not set =====

const UNSET: unknown[] = [null, "", "  "];

const FILTERS = [
	"total_units_min",
	"total_units_max",
	"cost_min",
	"cost_max",
	"prompt_token_min",
	"prompt_token_max",
	"completion_token_min",
	"completion_token_max",
	"weighted_feedback_min",
	"weighted_feedback_max",
];

const ANALYTICS_TOOLS = [
	"get_cost_analytics",
	"get_request_analytics",
	"get_token_analytics",
	"get_latency_analytics",
	"get_error_analytics",
	"get_error_rate_analytics",
	"get_cache_hit_latency",
	"get_cache_hit_rate",
	"get_cache_summary",
	"get_users_analytics",
	"get_error_stacks_analytics",
	"get_error_status_codes_analytics",
	"get_user_requests_analytics",
	"get_rescued_requests_analytics",
	"get_feedback_analytics",
	"get_feedback_models_analytics",
	"get_feedback_scores_analytics",
	"get_feedback_weighted_analytics",
	"get_analytics_group_users",
	"get_analytics_group_models",
	"get_analytics_group_providers",
	"get_analytics_group_metadata",
	"get_analytics_group_mcp",
	"get_analytics_group_a2a",
	"get_analytics_group_workspaces",
];

describe("a blank analytics filter is left out", () => {
	for (const tool of ANALYTICS_TOOLS) {
		it(tool, async () => {
			const args = {
				...TIMES,
				workspace_slug: "ws",
				...(tool === "get_analytics_group_metadata"
					? { metadata_key: "env" }
					: {}),
			};
			for (const value of UNSET) {
				const call = await sent(tool, {
					...args,
					...Object.fromEntries(FILTERS.map((field) => [field, value])),
				});
				for (const field of FILTERS) {
					assert.ok(!(field in call.query), `${field}=${call.query[field]}`);
				}
			}
			const call = await sent(tool, { ...args, cost_max: "7" });
			assert.equal(call.query.cost_max, "7");
			for (const value of [true, false, []]) {
				await assertRefused(tool, args, "cost_max", value);
			}
		});
	}
});

describe("a blank page or filter argument is left out", () => {
	const PAGING: Array<[tool: string, args: Json, path: string]> = [
		["list_access_policies", {}, "page_size"],
		["list_scim_group_mappings", {}, "page"],
		["list_scim_workspace_mappings", {}, "page"],
		["list_scim_groups", {}, "page"],
		[
			"list_audit_logs",
			{
				start_time: "2026-01-01T00:00:00Z",
				end_time: "2026-02-01T00:00:00Z",
				organisation_id: "o1",
			},
			"response_status_code",
		],
	];

	for (const [tool, args, path] of PAGING) {
		it(`${tool} ${path}`, async () => {
			for (const value of UNSET) {
				const call = await sent(tool, withValue(args, path, value));
				assert.ok(!(path in call.query), `${path}=${call.query[path]}`);
			}
			assert.equal(
				(await sent(tool, { ...args, [path]: "2" })).query[path],
				"2",
			);
			for (const value of [true, false, []]) {
				await assertRefused(tool, args, path, value);
			}
		});
	}

	const EXPORTS: Array<[tool: string, args: Json]> = [
		["create_log_export", EXPORT],
		["update_log_export", { export_id: "e1", workspace_id: "w1" }],
	];
	const fields = [...FILTERS, "page_size", "current_page"];

	for (const [tool, args] of EXPORTS) {
		it(tool, async () => {
			for (const value of UNSET) {
				const call = await sent(tool, {
					...args,
					...Object.fromEntries(fields.map((field) => [field, value])),
				});
				const filters = (call.body?.filters ?? {}) as Json;
				for (const field of fields) {
					assert.ok(!(field in filters), `${field}=${filters[field]}`);
				}
			}
			const call = await sent(tool, { ...args, cost_max: "7" });
			assert.equal(valueAt(call.body, "filters.cost_max"), 7);
			for (const value of [true, false, []]) {
				await assertRefused(tool, args, "cost_max", value);
			}
		});
	}
});

describe("number schemas", () => {
	it("no source file coerces to a number", () => {
		const source = new URL("../src/", import.meta.url);
		const coercing = readdirSync(source, { recursive: true, encoding: "utf8" })
			.filter((file) => file.endsWith(".ts"))
			.filter((file) =>
				/z\.coerce\s*\.\s*number/.test(
					readFileSync(new URL(file, source), "utf8"),
				),
			);
		assert.deepEqual(coercing, []);
	});
});

describe("token prices in tools/list", () => {
	it("are required", async () => {
		const { server } = createMcpServer({});
		const client = new Client({ name: "null-numbers-test", version: "1.0.0" });
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		try {
			await server.connect(serverTransport);
			await client.connect(clientTransport);
			const { tools } = await client.listTools();
			const tool = tools.find((t) => t.name === "update_integration_models");
			const prices = valueAt(
				tool?.inputSchema,
				"properties.models.items.properties.pricing_config.anyOf.0.properties.pay_as_you_go.anyOf.0.properties",
			) as Record<string, Json>;
			const names = [
				"request_token",
				"response_token",
				"cache_read_input_token",
				"cache_write_input_token",
			];
			for (const name of names) {
				assert.deepEqual(
					valueAt(prices[name], "anyOf.0.required"),
					["price"],
					JSON.stringify(prices[name]),
				);
			}
		} finally {
			await Promise.allSettled([client.close(), server.close()]);
		}
	});
});

describe("update_log_export with nothing to change", () => {
	const NOTHING: Array<[label: string, args: Json]> = [
		["only an ID", {}],
		["only blank filters", { cost_max: "", cost_min: null, page_size: "  " }],
		["a blank workspace ID", { workspace_id: "" }],
	];

	for (const [label, args] of NOTHING) {
		it(`is refused for ${label}`, async () => {
			const result = await callTool("update_log_export", {
				export_id: "e1",
				...args,
			});

			assert.equal(result.isError, true, result.text);
			assert.match(result.text, /at least one field to update/);
			assert.deepEqual(calls, []);
		});
	}
});

describe("the refusal of an object", () => {
	it("says an object", async () => {
		const result = await callTool("create_rate_limit", {
			...POLICY,
			...RATE,
			value: {},
		});

		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /received an object/);
	});
});
