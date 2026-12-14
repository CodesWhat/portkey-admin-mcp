import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { z } from "zod";
import {
	AccessPolicySchema,
	ListAccessPoliciesResponseSchema,
} from "../src/schemas/contracts/access-policies.contract.js";
import {
	EgressAllowlistEntrySchema,
	ListEgressAllowlistResponseSchema,
} from "../src/schemas/contracts/egress-allowlist.contract.js";
import { PortkeyService } from "../src/services/index.js";
import { registerAllTools, TOOL_DOMAIN_NAMES } from "../src/tools/index.js";
import { registerLimitsTools } from "../src/tools/limits.tools.js";
import { parseToolResult } from "./helpers/tool-registry.js";

const ID = "49b9b38d-c9c8-453d-bd93-a4717168ea32";
const subjects = [{ type: "user", id: "user-id" }];
const targets = [{ type: "mcp_server", server_id: "github", tools: "ALL" }];

describe("published governance response contracts", () => {
	for (const [name, schema] of [
		["access-policies-list", ListAccessPoliciesResponseSchema],
		["access-policies-get", AccessPolicySchema],
		["egress-allowlist-list", ListEgressAllowlistResponseSchema],
		["egress-allowlist-get", EgressAllowlistEntrySchema],
	] as const) {
		it(`parses the documentation-derived ${name} fixture`, () => {
			const data = JSON.parse(
				readFileSync(
					new URL(`./fixtures/responses/${name}.json`, import.meta.url),
					"utf8",
				),
			);
			assert.ok(schema.safeParse(data).success);
			assert.equal(
				schema.safeParse({ ...data, object: "incorrect-resource" }).success,
				false,
			);
		});
	}
});

function governanceTools() {
	const tools = new Map<
		string,
		{
			schema: z.ZodType;
			call: (args: never) => Promise<unknown>;
			annotations?: Record<string, unknown>;
		}
	>();
	registerAllTools(
		{
			tool() {},
			registerTool(
				name: string,
				config: {
					inputSchema: z.ZodType | z.ZodRawShape;
					annotations?: Record<string, unknown>;
				},
				call: (args: never) => Promise<unknown>,
			) {
				tools.set(name, {
					schema:
						config.inputSchema instanceof z.ZodType
							? config.inputSchema
							: z.object(config.inputSchema),
					call,
					annotations: config.annotations,
				});
			},
		} as never,
		new PortkeyService("governance-test-key"),
	);
	return (name: string) => {
		const tool = tools.get(name);
		assert.ok(tool, `expected ${name} to be registered`);
		return tool;
	};
}

describe("governance tool discovery", () => {
	it("marks permission and trusted-destination replacements as destructive", () => {
		for (const name of [
			"update_access_policy",
			"update_egress_allowlist_entry",
		]) {
			const { annotations } = governanceTools()(name);
			assert.equal(annotations?.readOnlyHint, false);
			assert.equal(annotations?.destructiveHint, true);
		}
	});
	it("exposes access policies and egress allowlists as selectable domains", () => {
		assert.ok(TOOL_DOMAIN_NAMES.includes("access-policies" as never));
		assert.ok(TOOL_DOMAIN_NAMES.includes("egress-allowlist" as never));
		assert.ok(TOOL_DOMAIN_NAMES.includes("organisation" as never));
	});
});

describe("integration custom-model compatibility", () => {
	it("normalizes numeric custom-model markers while preserving booleans and null", async () => {
		const { call } = governanceTools()("list_integration_models");
		const originalFetch = globalThis.fetch;
		globalThis.fetch = async () =>
			new Response(
				JSON.stringify({
					models: [0, 1, false, true, null].map((is_custom, index) => ({
						slug: `model-${index}`,
						name: "Example",
						enabled: true,
						is_custom,
					})),
				}),
				{ status: 200 },
			);
		try {
			const result = parseToolResult(await call({ slug: "example" } as never));
			const data = result.data as {
				models: Array<{ is_custom: boolean | null }>;
			};
			assert.deepEqual(
				data.models.map((model) => model.is_custom),
				[false, true, false, true, null],
			);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});

describe("access policy validation", () => {
	it("coerces pagination consistently while preserving zero and integer bounds", () => {
		const { schema } = governanceTools()("list_access_policies");
		const parsed = schema.safeParse({ current_page: "0", page_size: "0" });
		assert.ok(parsed.success);
		assert.deepEqual(parsed.data, { current_page: 0, page_size: 0 });
		for (const page_size of ["-1", "1.5", "invalid"])
			assert.equal(schema.safeParse({ page_size }).success, false);
	});
	it("normalizes hosted numeric flags and object spelling without exposing compiler internals", async () => {
		const originalFetch = globalThis.fetch;
		const raw = {
			id: ID,
			object: "acces",
			version: 1,
			enabled: 0,
			allow_all_users: 1,
			allow_all_agents: 0,
			compiled_rego: "internal-policy",
			compiled_hash: "internal-hash",
		};
		try {
			for (const [name, args] of [
				["create_access_policy", { name: "Policy", subjects, targets }],
				["get_access_policy", { id: ID }],
				["list_access_policies", {}],
			] as const) {
				globalThis.fetch = async () =>
					new Response(
						JSON.stringify(
							name === "list_access_policies"
								? { object: "list", total: 1, data: [raw] }
								: raw,
						),
						{ status: 200 },
					);
				const { schema, call } = governanceTools()(name);
				const result = parseToolResult(await call(schema.parse(args) as never));
				const data = result.data as Record<string, unknown>;
				const policy =
					name === "list_access_policies"
						? (data.data as Array<Record<string, unknown>>)[0]
						: data;
				assert.equal(policy.object, "access");
				if (name !== "create_access_policy")
					assert.equal(policy.enabled, false);
				if (name === "list_access_policies") {
					assert.equal(policy.allow_all_users, true);
					assert.equal(policy.allow_all_agents, false);
				}
				assert.equal(policy.compiled_rego, undefined);
				assert.equal(policy.compiled_hash, undefined);
			}
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
	it("requires replacement subjects, targets, and a positive integer version on updates", () => {
		const { schema } = governanceTools()("update_access_policy");
		for (const args of [
			{ id: ID },
			{ id: ID, subjects, targets },
			{ id: ID, subjects, targets, version: 0 },
			{ id: ID, subjects, targets, version: 1.5 },
			{ id: ID, subjects: [], targets, version: 1 },
			{ id: ID, subjects, targets: [], version: 1 },
		]) {
			assert.equal(schema.safeParse(args).success, false, JSON.stringify(args));
		}
		assert.equal(
			schema.safeParse({ id: ID, subjects, targets, version: 1 }).success,
			true,
		);
	});
	it("keeps an omitted update effect and permits clearing descriptions and disabling policies", () => {
		const { schema } = governanceTools()("update_access_policy");
		const parsed = schema.parse({
			id: ID,
			version: 2,
			subjects: [
				{ type: "user", id: "ANY" },
				{ type: "agent", id: "ANY" },
			],
			targets,
			description: null,
			enabled: false,
		}) as Record<string, unknown>;
		assert.equal(parsed.effect, undefined);
		assert.equal(parsed.description, null);
		assert.equal(parsed.enabled, false);
	});
	it("enforces subject and target variants without requiring provider models", () => {
		const { schema } = governanceTools()("create_access_policy");
		const base = { name: "Policy", subjects, targets };
		assert.equal(
			schema.safeParse({
				...base,
				targets: [{ type: "provider", provider_id: "openai" }],
			}).success,
			true,
		);
		for (const change of [
			{ name: "" },
			{ name: "x".repeat(65) },
			{ subjects: [{ type: "group", id: "ANY" }] },
			{ effect: "allow", subjects: [{ type: "user", id: "ANY" }] },
			{ targets: [{ type: "mcp_server", server_id: "github" }] },
			{ targets: [{ type: "provider", provider_id: "openai", models: [] }] },
			{ targets: [{ type: "mcp_server", server_id: "github", tools: [""] }] },
		]) {
			assert.equal(
				schema.safeParse({ ...base, ...change }).success,
				false,
				JSON.stringify(change),
			);
		}
		assert.equal(
			schema.safeParse({
				...base,
				subjects: [
					{ type: "user", id: "ANY" },
					{ type: "agent", id: "ANY" },
				],
			}).success,
			true,
		);
	});
});

describe("egress allowlist validation", () => {
	it("returns declared response fields without passing through upstream extras", async () => {
		const originalFetch = globalThis.fetch;
		const raw = {
			id: ID,
			domain: "example.com",
			object: "egress-allowlist",
			internal_notes: "not part of the published response",
		};
		try {
			for (const [name, args] of [
				["create_egress_allowlist_entry", { domain: "example.com" }],
				["get_egress_allowlist_entry", { id: ID }],
				["list_egress_allowlist", {}],
			] as const) {
				globalThis.fetch = async () =>
					new Response(
						JSON.stringify(
							name === "list_egress_allowlist"
								? { object: "list", total: 1, data: [raw] }
								: raw,
						),
						{ status: 200 },
					);
				const { schema, call } = governanceTools()(name);
				const result = parseToolResult(await call(schema.parse(args) as never));
				const data = result.data as Record<string, unknown>;
				const entry =
					name === "list_egress_allowlist"
						? (data.data as Array<Record<string, unknown>>)[0]
						: data;
				assert.equal(entry.domain, "example.com");
				assert.equal(entry.internal_notes, undefined);
			}
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
	it("accepts hostnames, IP literals, and wildcard hosts with server-side normalization", () => {
		const { schema } = governanceTools()("create_egress_allowlist_entry");
		for (const domain of [
			"example.com",
			"*.internal.example.com",
			"10.2.3.4",
			"2001:db8::1",
			"[2001:db8::1]",
			" EXAMPLE.COM ",
		]) {
			assert.equal(schema.safeParse({ domain }).success, true, domain);
		}
	});
	it("rejects URL components, empty hosts, and overlong descriptions", () => {
		const { schema } = governanceTools()("create_egress_allowlist_entry");
		for (const domain of [
			"",
			"   ",
			"https://example.com",
			"example.com/path",
			"user@example.com",
			"example.com:443",
			"example.com?x=1",
			"example.com#fragment",
			"a..example.com",
			"-bad.example.com",
			"bad-.example.com",
		]) {
			assert.equal(schema.safeParse({ domain }).success, false, domain);
		}
		assert.equal(
			schema.safeParse({ domain: "example.com", description: "x".repeat(501) })
				.success,
			false,
		);
	});
	it("requires a recognized update while preserving explicit null", () => {
		const { schema } = governanceTools()("update_egress_allowlist_entry");
		assert.equal(schema.safeParse({ id: ID }).success, false);
		assert.equal(schema.safeParse({ id: ID, unknown: true }).success, false);
		assert.deepEqual(schema.parse({ id: ID, description: null }), {
			id: ID,
			description: null,
		});
		assert.equal(
			schema.safeParse({ id: "not-a-uuid", description: null }).success,
			false,
		);
	});
});

describe("governance API requests", () => {
	const cases = [
		{
			name: "create_access_policy",
			method: "POST",
			path: "/policies/access",
			args: { name: "Policy", subjects, targets },
			body: { name: "Policy", subjects, targets },
			response: { id: ID, object: "access" },
		},
		{
			name: "list_access_policies",
			method: "GET",
			path: "/policies/access",
			args: {
				workspace_id: "ws-main",
				enabled: false,
				page_size: 20,
				current_page: 0,
				search: "A & B",
			},
			response: { object: "list", total: 0, data: [] },
		},
		{
			name: "get_access_policy",
			method: "GET",
			path: `/policies/access/${ID}`,
			args: { id: ID },
			response: { id: ID, version: 2, subjects, targets, object: "access" },
		},
		{
			name: "update_access_policy",
			method: "PUT",
			path: `/policies/access/${ID}`,
			args: {
				id: ID,
				version: 2,
				subjects,
				targets,
				description: null,
				enabled: false,
			},
			body: {
				version: 2,
				subjects,
				targets,
				description: null,
				enabled: false,
			},
			response: {},
		},
		{
			name: "delete_access_policy",
			method: "DELETE",
			path: `/policies/access/${ID}`,
			args: { id: ID },
			response: {},
		},
		{
			name: "create_egress_allowlist_entry",
			method: "POST",
			path: "/egress-allowlist",
			args: { domain: "*.example.com", description: null },
			body: { domain: "*.example.com", description: null },
			response: { id: ID, domain: "*.example.com", object: "egress-allowlist" },
		},
		{
			name: "list_egress_allowlist",
			method: "GET",
			path: "/egress-allowlist",
			args: { current_page: 0, page_size: 20, search: "example.com" },
			response: { object: "list", total: 0, data: [] },
		},
		{
			name: "get_egress_allowlist_entry",
			method: "GET",
			path: `/egress-allowlist/${ID}`,
			args: { id: ID },
			response: {
				id: ID,
				domain: "example.com",
				description: null,
				object: "egress-allowlist",
			},
		},
		{
			name: "update_egress_allowlist_entry",
			method: "PUT",
			path: `/egress-allowlist/${ID}`,
			args: { id: ID, description: null },
			body: { description: null },
			response: {},
		},
		{
			name: "delete_egress_allowlist_entry",
			method: "DELETE",
			path: `/egress-allowlist/${ID}`,
			args: { id: ID },
			response: {},
		},
	];
	for (const scenario of cases) {
		it(`${scenario.name} uses the management route and forwards the exact request`, async () => {
			const { schema, call } = governanceTools()(scenario.name);
			const originalFetch = globalThis.fetch;
			const requests: Array<{ url: URL; init?: RequestInit }> = [];
			globalThis.fetch = async (url, init) => {
				requests.push({ url: new URL(String(url)), init });
				return new Response(JSON.stringify(scenario.response), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			};
			try {
				const result = parseToolResult(
					await call(schema.parse(scenario.args) as never),
				);
				assert.equal(result.ok, true);
				assert.deepEqual(result.data, scenario.response);
				assert.equal(requests.length, 1);
				const { url, init } = requests[0];
				assert.equal(
					url.pathname,
					`/${scenario.path.startsWith("/egress-allowlist") ? "v2" : "v1"}${scenario.path}`,
				);
				assert.equal(init?.method, scenario.method);
				assert.equal(
					new Headers(init?.headers).get("x-portkey-api-key"),
					"governance-test-key",
				);
				if ("body" in scenario)
					assert.deepEqual(JSON.parse(String(init?.body)), scenario.body);
				if (scenario.method === "GET" && !scenario.path.endsWith(ID)) {
					for (const [key, value] of Object.entries(scenario.args))
						assert.equal(url.searchParams.get(key), String(value));
				}
			} finally {
				globalThis.fetch = originalFetch;
			}
		});
	}
	it("returns a version conflict without retrying or claiming the update succeeded", async () => {
		const { schema, call } = governanceTools()("update_access_policy");
		const originalFetch = globalThis.fetch;
		let calls = 0;
		globalThis.fetch = async () => {
			calls += 1;
			return new Response(JSON.stringify({ message: "Version conflict" }), {
				status: 409,
			});
		};
		try {
			const result = await call(
				schema.parse({ id: ID, version: 1, subjects, targets }) as never,
			);
			assert.equal((result as { isError?: boolean }).isError, true);
			assert.match(JSON.stringify(result), /Version conflict/);
			assert.equal(calls, 1);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});

// ---------------------------------------------------------------------------
// limits.tools.ts guards
// ---------------------------------------------------------------------------

type LimitsTool = {
	shape: z.ZodRawShape;
	schema: z.ZodType;
	call: (args: unknown) => Promise<unknown>;
};

function limitsHarness(limits: Record<string, unknown>) {
	const tools = new Map<string, LimitsTool>();
	registerLimitsTools(
		{
			registerTool(
				name: string,
				config: { inputSchema: z.ZodRawShape },
				call: (args: unknown) => Promise<unknown>,
			) {
				tools.set(name, {
					shape: config.inputSchema,
					schema: z.object(config.inputSchema),
					call,
				});
			},
		} as never,
		{ limits } as never,
	);
	return (name: string) => {
		const tool = tools.get(name);
		assert.ok(tool, `expected ${name} to be registered`);
		return tool;
	};
}

const LIMIT_TOOL_KEYS: Record<string, string[]> = {
	list_rate_limits: [
		"workspace_id",
		"status",
		"type",
		"unit",
		"target",
		"page_size",
		"current_page",
	],
	get_rate_limit: ["id", "status"],
	create_rate_limit: [
		"conditions",
		"group_by",
		"type",
		"unit",
		"value",
		"name",
		"target",
		"workspace_id",
		"organisation_id",
	],
	update_rate_limit: ["id", "name", "unit", "value", "conditions"],
	delete_rate_limit: ["id"],
	list_usage_limits: [
		"workspace_id",
		"status",
		"type",
		"page_size",
		"current_page",
	],
	get_usage_limit: ["id", "status", "include_usage"],
	create_usage_limit: [
		"conditions",
		"group_by",
		"type",
		"credit_limit",
		"name",
		"alert_threshold",
		"periodic_reset",
		"workspace_id",
		"organisation_id",
	],
	update_usage_limit: [
		"id",
		"name",
		"description",
		"conditions",
		"credit_limit",
		"alert_threshold",
		"periodic_reset",
		"periodic_reset_days",
		"next_usage_reset_at",
		"reset_usage_for_value",
	],
	delete_usage_limit: ["id"],
	list_usage_limit_entities: [
		"limit_id",
		"status",
		"search",
		"page_size",
		"current_page",
	],
	reset_usage_limit_entity: ["limit_id", "entity_id"],
};

const LIMIT_COND = { key: "model", value: "gpt-5" };
const LIMIT_GROUP = { key: "api_key" };

function accepts(tool: LimitsTool, value: unknown, label = "value") {
	const parsed = tool.schema.safeParse(value);
	assert.equal(parsed.success, true, `${label} should be accepted`);
	return parsed.data as Record<string, unknown>;
}

function rejects(tool: LimitsTool, value: unknown, label: string) {
	assert.equal(
		tool.schema.safeParse(value).success,
		false,
		`${label} should be rejected`,
	);
}

describe("limit tool input schemas", () => {
	it("exposes exactly the documented input fields on every tool", () => {
		const get = limitsHarness({});
		for (const [name, keys] of Object.entries(LIMIT_TOOL_KEYS)) {
			assert.deepEqual(
				Object.keys(get(name).shape).sort(),
				[...keys].sort(),
				name,
			);
		}
	});

	it("enforces rate-limit create bounds, enums and coercion", () => {
		const tool = limitsHarness({})("create_rate_limit");
		const base = {
			conditions: [LIMIT_COND],
			group_by: [LIMIT_GROUP],
			type: "requests",
			unit: "rpm",
			value: 10,
		};
		accepts(tool, base, "base");
		accepts(
			tool,
			{
				...base,
				type: "tokens",
				unit: "rpw",
				target: "mcp_tools",
				value: 0,
				name: "n",
				workspace_id: "w",
				organisation_id: "o",
			},
			"every optional field and enum edge",
		);
		accepts(
			tool,
			{
				...base,
				conditions: [{ key: "model", value: ["a", "b"], excludes: ["c"] }],
			},
			"array condition values",
		);
		assert.strictEqual(accepts(tool, { ...base, value: "25" }).value, 25);
		rejects(tool, { ...base, conditions: [] }, "empty conditions");
		rejects(tool, { ...base, group_by: [] }, "empty group_by");
		rejects(tool, { ...base, conditions: [{ key: "", value: "x" }] }, "key");
		rejects(tool, { ...base, group_by: [{ key: "" }] }, "empty group key");
		rejects(
			tool,
			{ ...base, conditions: [{ key: "model", value: [] }] },
			"empty value array",
		);
		rejects(
			tool,
			{ ...base, conditions: [{ key: "model", value: "x", excludes: [] }] },
			"empty excludes array",
		);
		rejects(tool, { ...base, type: "cost" }, "usage type");
		rejects(tool, { ...base, unit: "rpy" }, "unknown unit");
		rejects(tool, { ...base, target: "other" }, "unknown target");
		rejects(tool, { ...base, value: -1 }, "negative value");
		rejects(tool, { ...base, value: "-1" }, "negative string value");
		const { unit: _unit, ...noUnit } = base;
		rejects(tool, noUnit, "missing unit");
	});

	it("enforces rate-limit update, get, delete and list shapes", () => {
		const get = limitsHarness({});
		const update = get("update_rate_limit");
		accepts(update, { id: "r1" }, "id only");
		accepts(update, { id: "r1", unit: "rpw", name: "n" }, "unit and name");
		assert.strictEqual(accepts(update, { id: "r1", value: "7" }).value, 7);
		accepts(update, { id: "r1", value: 0 }, "zero value");
		rejects(update, { id: "" }, "empty id");
		rejects(update, { id: "r1", value: -1 }, "negative value");
		rejects(update, { id: "r1", conditions: [] }, "empty conditions");
		rejects(update, { id: "r1", unit: "rpy" }, "unknown unit");
		rejects(get("get_rate_limit"), { id: "" }, "get empty id");
		accepts(
			get("get_rate_limit"),
			{ id: "r1", status: "archived" },
			"archived",
		);
		rejects(get("get_rate_limit"), { id: "r1", status: "gone" }, "status");
		rejects(get("delete_rate_limit"), { id: "" }, "delete empty id");
		const list = get("list_rate_limits");
		accepts(
			list,
			{ status: "archived", type: "tokens", unit: "rpw", target: "mcp_tools" },
			"list filters",
		);
		rejects(list, { type: "cost" }, "list usage type");
		rejects(list, { status: "gone" }, "list status");
		rejects(list, { unit: "rpy" }, "list unit");
		rejects(list, { target: "other" }, "list target");
	});

	it("enforces usage-limit create bounds and enums", () => {
		const tool = limitsHarness({})("create_usage_limit");
		const base = {
			conditions: [LIMIT_COND],
			group_by: [LIMIT_GROUP],
			type: "cost",
			credit_limit: 5,
		};
		accepts(tool, base, "base");
		accepts(tool, { ...base, type: "tokens", credit_limit: 0 }, "tokens, zero");
		assert.strictEqual(
			accepts(tool, { ...base, credit_limit: "12" }).credit_limit,
			12,
		);
		for (const reset of [null, "weekly", "monthly"]) {
			assert.strictEqual(
				accepts(tool, { ...base, periodic_reset: reset }, `reset ${reset}`)
					.periodic_reset,
				reset,
			);
		}
		// A coerced number would turn null into 0, so null has to survive as null.
		for (const alert of [null, 0, 80]) {
			assert.strictEqual(
				accepts(tool, { ...base, alert_threshold: alert }, `alert ${alert}`)
					.alert_threshold,
				alert,
			);
		}
		rejects(tool, { ...base, credit_limit: -1 }, "negative credit");
		rejects(tool, { ...base, credit_limit: "-1" }, "negative string credit");
		rejects(tool, { ...base, alert_threshold: -1 }, "negative alert");
		rejects(tool, { ...base, periodic_reset: "daily" }, "unknown reset");
		rejects(tool, { ...base, conditions: [] }, "empty conditions");
		rejects(tool, { ...base, group_by: [] }, "empty group_by");
		rejects(tool, { ...base, type: "requests" }, "rate type");
		const { credit_limit: _credit, ...noCredit } = base;
		rejects(tool, noCredit, "missing credit_limit");
	});

	it("enforces usage-limit update field bounds", () => {
		const tool = limitsHarness({})("update_usage_limit");
		rejects(tool, { id: "" }, "empty id");
		accepts(tool, { id: "u1", name: "n".repeat(255) }, "255-char name");
		rejects(tool, { id: "u1", name: "n".repeat(256) }, "256-char name");
		accepts(tool, { id: "u1", description: "d".repeat(500) }, "500 desc");
		accepts(tool, { id: "u1", description: null }, "null description");
		rejects(tool, { id: "u1", description: "d".repeat(501) }, "501 desc");
		rejects(tool, { id: "u1", conditions: [] }, "empty conditions");
		rejects(tool, { id: "u1", credit_limit: -1 }, "negative credit");
		accepts(tool, { id: "u1", credit_limit: 0 }, "zero credit");
		assert.strictEqual(
			accepts(tool, { id: "u1", alert_threshold: null }).alert_threshold,
			null,
		);
		rejects(tool, { id: "u1", alert_threshold: -1 }, "negative alert");
		accepts(tool, { id: "u1", periodic_reset: null }, "null reset");
		rejects(tool, { id: "u1", periodic_reset: "daily" }, "unknown reset");
		for (const days of [1, 365, null]) {
			accepts(tool, { id: "u1", periodic_reset_days: days }, `days ${days}`);
		}
		for (const days of [0, 366, 1.5, "abc"]) {
			rejects(tool, { id: "u1", periodic_reset_days: days }, `days ${days}`);
		}
		assert.strictEqual(
			accepts(tool, { id: "u1", periodic_reset_days: "30" })
				.periodic_reset_days,
			30,
		);
		for (const at of [
			"2026-10-01T00:00:00Z",
			"2026-10-01T00:00:00+02:00",
			null,
		]) {
			accepts(tool, { id: "u1", next_usage_reset_at: at }, `reset at ${at}`);
		}
		rejects(tool, { id: "u1", next_usage_reset_at: "tomorrow" }, "bad date");
		accepts(tool, { id: "u1", reset_usage_for_value: "v" }, "reset value");
	});

	it("enforces usage-limit list, get, delete, entity and reset shapes", () => {
		const get = limitsHarness({});
		const list = get("list_usage_limits");
		accepts(list, { status: "archived", type: "tokens" }, "tokens");
		accepts(list, { type: "cost" }, "cost");
		rejects(list, { type: "requests" }, "rate type");
		rejects(list, { status: "gone" }, "status");
		const one = get("get_usage_limit");
		accepts(one, { id: "u1", include_usage: true, status: "archived" }, "get");
		rejects(one, { id: "u1", include_usage: "yes" }, "include_usage type");
		rejects(one, { id: "" }, "get empty id");
		rejects(get("delete_usage_limit"), { id: "" }, "delete empty id");
		const entities = get("list_usage_limit_entities");
		accepts(entities, { limit_id: "u1", status: "exhausted" }, "exhausted");
		accepts(entities, { limit_id: "u1", status: "active" }, "active");
		rejects(entities, { limit_id: "u1", status: "paused" }, "status");
		rejects(entities, { limit_id: "" }, "empty limit_id");
		const reset = get("reset_usage_limit_entity");
		accepts(reset, { limit_id: "u1", entity_id: "e1" }, "reset");
		rejects(reset, { limit_id: "", entity_id: "e1" }, "empty limit_id");
		rejects(reset, { limit_id: "u1", entity_id: "" }, "empty entity_id");
	});
});

describe("update_usage_limit cadence exclusivity", () => {
	function updater() {
		const calls: unknown[] = [];
		const call = limitsHarness({
			updateUsageLimit: async (id: string, updates: unknown) => {
				calls.push([id, updates]);
				return {};
			},
		})("update_usage_limit").call;
		return { calls, call };
	}

	it("rejects both cadences with the exact issue and never reaches the service", async () => {
		const { calls, call } = updater();
		await assert.rejects(
			call({ id: "u1", periodic_reset: "weekly", periodic_reset_days: 30 }),
			(error: unknown) => {
				const issues = (error as z.ZodError).issues;
				assert.deepEqual(
					issues.map((issue) => ({
						code: issue.code,
						path: issue.path,
						message: issue.message,
					})),
					[
						{
							code: "custom",
							path: ["periodic_reset_days"],
							message:
								"periodic_reset and periodic_reset_days are mutually exclusive",
						},
					],
				);
				return true;
			},
		);
		assert.equal(calls.length, 0);
	});

	it("allows either cadence alone and null as a clear alongside the other", async () => {
		const { calls, call } = updater();
		await call({ id: "u1", periodic_reset: "weekly" });
		await call({ id: "u2", periodic_reset_days: 30 });
		await call({
			id: "u3",
			periodic_reset: "monthly",
			periodic_reset_days: null,
		});
		await call({ id: "u4", periodic_reset: null, periodic_reset_days: 14 });
		await call({ id: "u5", periodic_reset: null, periodic_reset_days: null });
		assert.deepEqual(calls, [
			["u1", { periodic_reset: "weekly" }],
			["u2", { periodic_reset_days: 30 }],
			["u3", { periodic_reset: "monthly", periodic_reset_days: null }],
			["u4", { periodic_reset: null, periodic_reset_days: 14 }],
			["u5", { periodic_reset: null, periodic_reset_days: null }],
		]);
	});

	it("keeps null clears and drops only undefined fields", async () => {
		const { calls, call } = updater();
		await call({
			id: "u1",
			name: undefined,
			description: null,
			alert_threshold: null,
			next_usage_reset_at: null,
			credit_limit: 0,
		});
		assert.deepEqual(calls, [
			[
				"u1",
				{
					description: null,
					alert_threshold: null,
					next_usage_reset_at: null,
					credit_limit: 0,
				},
			],
		]);
	});
});

describe("limit tool service calls and response shapes", () => {
	const stamp = { created_at: "2026-02-03T04:05:06.000Z" };

	it("lists rate limits with exact filters and without the raw object marker", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			listRateLimits: async (params: unknown) => {
				calls.push(params);
				return {
					object: "list",
					total: 41,
					data: [
						{ id: "r1", object: "rate_limit", unit: "rph", ...stamp },
						{ id: "r2", object: "rate_limit", unit: "rpw", ...stamp },
					],
				};
			},
		})("list_rate_limits").call;
		const params = {
			workspace_id: "ws-7",
			status: "archived",
			type: "tokens",
			unit: "rpw",
			target: "mcp_tools",
			page_size: 13,
			current_page: 2,
		};
		const result = parseToolResult(await call(params));
		assert.deepEqual(calls, [params]);
		assert.deepEqual(result, {
			total: 41,
			rate_limits: [
				{ id: "r1", unit: "rph", ...stamp },
				{ id: "r2", unit: "rpw", ...stamp },
			],
		});
	});

	it("gets a rate limit by id and status without the raw object marker", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			getRateLimit: async (id: string, status: unknown) => {
				calls.push([id, status]);
				return { id, object: "rate_limit", status: "archived", value: 9 };
			},
		})("get_rate_limit").call;
		const result = parseToolResult(
			await call({ id: "r9", status: "archived" }),
		);
		assert.deepEqual(calls, [["r9", "archived"]]);
		assert.deepEqual(result, { id: "r9", status: "archived", value: 9 });
	});

	it("creates a rate limit and returns only success and the new id", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			createRateLimit: async (payload: unknown) => {
				calls.push(payload);
				return { id: "new-rate", object: "rate_limit", slug: "ignored" };
			},
		})("create_rate_limit").call;
		const payload = {
			conditions: [{ key: "model", value: ["a", "b"], excludes: ["c"] }],
			group_by: [{ key: "api_key" }],
			type: "tokens",
			unit: "rpd",
			value: 99,
			name: "Daily",
			target: "mcp_tools",
			workspace_id: "ws-1",
			organisation_id: "org-1",
		};
		const result = parseToolResult(await call(payload));
		assert.deepEqual(calls, [payload]);
		assert.deepEqual(result, { success: true, id: "new-rate" });
	});

	it("updates a rate limit with only the defined fields and echoes its id", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			updateRateLimit: async (id: string, updates: unknown) => {
				calls.push([id, updates]);
				return {};
			},
		})("update_rate_limit").call;
		const result = parseToolResult(
			await call({
				id: "r5",
				name: undefined,
				unit: "rpw",
				value: 0,
				conditions: undefined,
			}),
		);
		assert.deepEqual(calls, [["r5", { unit: "rpw", value: 0 }]]);
		assert.deepEqual(result, { success: true, id: "r5" });
	});

	it("deletes a rate limit and echoes its id", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			deleteRateLimit: async (id: string) => {
				calls.push(id);
				return { success: true };
			},
		})("delete_rate_limit").call;
		const result = parseToolResult(await call({ id: "r6" }));
		assert.deepEqual(calls, ["r6"]);
		assert.deepEqual(result, { success: true, id: "r6" });
	});

	it("lists usage limits with exact filters and a total", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			listUsageLimits: async (params: unknown) => {
				calls.push(params);
				return {
					object: "list",
					total: 8,
					data: [{ id: "u1", object: "usage_limit", type: "tokens" }],
				};
			},
		})("list_usage_limits").call;
		const params = {
			workspace_id: "ws-3",
			status: "archived",
			type: "tokens",
			page_size: 25,
			current_page: 4,
		};
		const result = parseToolResult(await call(params));
		assert.deepEqual(calls, [params]);
		assert.deepEqual(result, {
			total: 8,
			usage_limits: [{ id: "u1", type: "tokens" }],
		});
	});

	it("gets a usage limit forwarding status and include_usage without the raw object marker", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			getUsageLimit: async (id: string, params: unknown) => {
				calls.push([id, params]);
				return { id, object: "usage_limit", credit_limit: 12 };
			},
		})("get_usage_limit").call;
		const result = parseToolResult(
			await call({ id: "u2", status: "archived", include_usage: true }),
		);
		assert.deepEqual(calls, [
			["u2", { status: "archived", include_usage: true }],
		]);
		assert.deepEqual(result, { id: "u2", credit_limit: 12 });
	});

	it("creates a usage limit and returns only success and the new id", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			createUsageLimit: async (payload: unknown) => {
				calls.push(payload);
				return { id: "new-usage", object: "usage_limit" };
			},
		})("create_usage_limit").call;
		const payload = {
			conditions: [LIMIT_COND],
			group_by: [LIMIT_GROUP],
			type: "tokens",
			credit_limit: 700,
			name: "Budget",
			alert_threshold: null,
			periodic_reset: "weekly",
			workspace_id: "ws-2",
			organisation_id: "org-2",
		};
		const result = parseToolResult(await call(payload));
		assert.deepEqual(calls, [payload]);
		assert.deepEqual(result, { success: true, id: "new-usage" });
	});

	it("updates a usage limit through the service and echoes its id", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			updateUsageLimit: async (id: string, updates: unknown) => {
				calls.push([id, updates]);
				return {};
			},
		})("update_usage_limit").call;
		const result = parseToolResult(
			await call({ id: "u8", reset_usage_for_value: "user-8" }),
		);
		assert.deepEqual(calls, [["u8", { reset_usage_for_value: "user-8" }]]);
		assert.deepEqual(result, { success: true, id: "u8" });
	});

	it("archives a usage limit and reports the archived status", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			deleteUsageLimit: async (id: string) => {
				calls.push(id);
				return { success: true };
			},
		})("delete_usage_limit").call;
		const result = parseToolResult(await call({ id: "u9" }));
		assert.deepEqual(calls, ["u9"]);
		assert.deepEqual(result, { success: true, id: "u9", status: "archived" });
	});

	it("lists entities for the policy id and returns total and entities", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			listUsageLimitEntities: async (limitId: string, params: unknown) => {
				calls.push([limitId, params]);
				return {
					total: 3,
					data: [{ id: "e1", value_key: "k1", current_usage: 5 }],
				};
			},
		})("list_usage_limit_entities").call;
		const result = parseToolResult(
			await call({
				limit_id: "u4",
				status: "active",
				search: "needle",
				page_size: 7,
				current_page: 1,
			}),
		);
		assert.deepEqual(calls, [
			[
				"u4",
				{ status: "active", search: "needle", page_size: 7, current_page: 1 },
			],
		]);
		assert.deepEqual(result, {
			total: 3,
			entities: [{ id: "e1", value_key: "k1", current_usage: 5 }],
		});
	});

	it("resets one entity and echoes both ids", async () => {
		const calls: unknown[] = [];
		const call = limitsHarness({
			resetUsageLimitEntity: async (limitId: string, entityId: string) => {
				calls.push([limitId, entityId]);
				return { success: true };
			},
		})("reset_usage_limit_entity").call;
		const result = parseToolResult(
			await call({ limit_id: "limit-a", entity_id: "entity-b" }),
		);
		assert.deepEqual(calls, [["limit-a", "entity-b"]]);
		assert.deepEqual(result, {
			success: true,
			limit_id: "limit-a",
			entity_id: "entity-b",
		});
	});
});
