import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerAnalyticsTools } from "../src/tools/analytics.tools.js";
import { registerCollectionsTools } from "../src/tools/collections.tools.js";
import { registerIntegrationsTools } from "../src/tools/integrations.tools.js";
import { registerMcpIntegrationsTools } from "../src/tools/mcp-integrations.tools.js";
import { registerMcpServersTools } from "../src/tools/mcp-servers.tools.js";
import { registerPromptsTools } from "../src/tools/prompts.tools.js";
import { registerWorkspacesTools } from "../src/tools/workspaces.tools.js";
import {
	parseToolResult,
	registerToolCallbacks,
} from "./helpers/tool-registry.js";

type RegisterTools = (server: never, service: never) => void;

function callbacksFor(
	register: RegisterTools,
	domain: string,
	implementation: Record<string, unknown>,
) {
	return registerToolCallbacks((server) => {
		register(server as never, { [domain]: implementation } as never);
	});
}

const RANGE = {
	time_of_generation_min: "2026-01-01T00:00:00Z",
	time_of_generation_max: "2026-01-02T00:00:00Z",
};

// Calls one read tool against a service method that answers with `response`.
async function readTool(
	register: RegisterTools,
	domain: string,
	method: string,
	response: unknown,
	tool: string,
	args: Record<string, unknown> = {},
) {
	const callbacks = callbacksFor(register, domain, {
		[method]: async () => response,
	});
	return parseToolResult(await callbacks.get(tool)?.(args));
}

function assertFields(
	actual: unknown,
	expected: Record<string, unknown>,
): void {
	const row = actual as Record<string, unknown>;
	for (const [key, value] of Object.entries(expected)) {
		assert.deepEqual(row[key], value, key);
	}
}

function assertAbsent(actual: unknown, keys: string[]): void {
	for (const key of keys) {
		assert.equal(Object.hasOwn(actual as object, key), false, key);
	}
}

const first = (payload: Record<string, unknown>, key: string) =>
	(payload[key] as unknown[])[0];

describe("spec response fields survive tool output", () => {
	it("keeps unique_error_codes and avg_weighted_feedback in graph output", async () => {
		const callbacks = callbacksFor(registerAnalyticsTools, "analytics", {
			getErrorStatusCodesAnalytics: async () => ({
				object: "analytics-graph",
				summary: { total_errors: 9, unique_error_codes: 3 },
				data_points: [{ timestamp: "2026-01-01T00:00:00Z", total: 9 }],
			}),
			getFeedbackModelsAnalytics: async () => ({
				object: "analytics-graph",
				summary: {},
				data_points: [
					{ ai_model: "gpt-4o", total: 4, avg_weighted_feedback: 2 },
				],
			}),
		});
		const errors = parseToolResult(
			await callbacks.get("get_error_status_codes_analytics")?.(RANGE),
		);
		assert.deepEqual(errors.summary, {
			total_errors: 9,
			unique_error_codes: 3,
		});
		const models = parseToolResult(
			await callbacks.get("get_feedback_models_analytics")?.(RANGE),
		);
		assert.deepEqual((models.data_points as Array<unknown>)[0], {
			ai_model: "gpt-4o",
			total: 4,
			avg_weighted_feedback: 2,
		});
	});

	it("keeps metadata_value in metadata group rows", async () => {
		const row = {
			metadata_value: "prod",
			requests: 5,
			cost: 1,
			avg_tokens: 10,
			avg_weighted_feedback: 1,
			requests_with_feedback: 3,
		};
		const callbacks = callbacksFor(registerAnalyticsTools, "analytics", {
			getAnalyticsGroupMetadata: async () => ({ total: 1, data: [row] }),
		});
		const payload = parseToolResult(
			await callbacks.get("get_analytics_group_metadata")?.({
				...RANGE,
				metadata_key: "environment",
			}),
		);
		assert.deepEqual(payload.metadata_groups, [row]);
	});

	it("keeps operands, pay_per_hour and pay_per_token in pricing output", async () => {
		const pricing = {
			currency: "USD",
			calculate: {
				request: {
					operation: "multiply",
					operands: [
						{ value: "input_tokens" },
						{ value: "rates.request_token" },
					],
				},
			},
			finetune_config: {
				pay_per_token: { price: 0.1 },
				pay_per_hour: { price: 2 },
			},
		};
		const callbacks = callbacksFor(registerIntegrationsTools, "integrations", {
			getModelPricing: async () => pricing,
		});
		const payload = parseToolResult(
			await callbacks.get("get_model_pricing")?.({
				provider: "openai",
				model: "gpt-4o",
			}),
		);
		assert.deepEqual(payload, pricing);
	});

	it("keeps tags in list_integrations rows", async () => {
		const list = async (row: Record<string, unknown>) =>
			first(
				await readTool(
					registerIntegrationsTools,
					"integrations",
					"listIntegrations",
					{ total: 1, data: [row] },
					"list_integrations",
				),
				"integrations",
			);
		const tags = { team: "made-up" };
		assertFields(await list({ id: "i1", tags }), { tags });
		assertAbsent(await list({ id: "i1" }), ["tags"]);
	});

	const serverListFields = {
		workspace_id: "ws-made-up",
		workspace_name: "Made Up",
		workspace_slug: "made-up",
		auth_type: "oauth_auto",
		organisation_id: "org-made-up",
		owner_id: "owner-made-up",
	};
	const listServer = async (row: Record<string, unknown>) =>
		first(
			await readTool(
				registerMcpServersTools,
				"mcpServers",
				"listMcpServers",
				{ total: 1, data: [row] },
				"list_mcp_servers",
			),
			"servers",
		);
	const getServer = (row: Record<string, unknown>) =>
		readTool(
			registerMcpServersTools,
			"mcpServers",
			"getMcpServer",
			row,
			"get_mcp_server",
			{ id: "s1" },
		);

	it("keeps the workspace, auth and owner fields of MCP servers", async () => {
		const url = "https://gateway.example.com/made-up/mcp";
		assertFields(await listServer({ id: "s1", ...serverListFields, url }), {
			...serverListFields,
			url,
		});
		assertFields(await getServer({ id: "s1", workspace_id: "ws-made-up" }), {
			workspace_id: "ws-made-up",
		});
		const absent = [...Object.keys(serverListFields), "url"];
		assertAbsent(await listServer({ id: "s1" }), absent);
		assertAbsent(await getServer({ id: "s1" }), absent);
	});

	it("removes userinfo from the MCP server gateway url", async () => {
		const row = await listServer({
			id: "s1",
			url: "https://someone:made-up-pass@gateway.example.com/mcp",
		});
		const { url } = row as { url: string };
		assert.equal(url.includes("made-up-pass"), false);
		assert.match(url, /gateway\.example\.com\/mcp$/);
	});

	const memberFields = {
		email: "someone@example.com",
		scopes: ["logs.list"],
		workspace_id: "ws-made-up",
		settings: { theme: "dark" },
	};
	const memberKeys = Object.keys(memberFields);
	// The three reads that share the member formatter.
	const readMembers = async (row: Record<string, unknown>) => [
		first(
			await readTool(
				registerWorkspacesTools,
				"workspaces",
				"listWorkspaceMembers",
				{ total: 1, data: [row] },
				"list_workspace_members",
				{ workspace_id: "w1" },
			),
			"members",
		),
		await readTool(
			registerWorkspacesTools,
			"workspaces",
			"getWorkspaceMember",
			row,
			"get_workspace_member",
			{ workspace_id: "w1", user_id: "u1" },
		),
		first(
			await readTool(
				registerWorkspacesTools,
				"workspaces",
				"getWorkspace",
				{ id: "w1", defaults: null, users: [row] },
				"get_workspace",
				{ workspace_id: "w1" },
			),
			"users",
		),
	];

	it("keeps email, scopes, settings and workspace_id on members", async () => {
		for (const row of await readMembers({ id: "u1", ...memberFields })) {
			assertFields(row, memberFields);
		}
		for (const row of await readMembers({ id: "u1" })) {
			assertAbsent(row, memberKeys);
		}
		for (const row of await readMembers({ id: "u1", settings: null })) {
			assertFields(row, { settings: null });
		}
	});

	it("masks credentials inside member settings", async () => {
		const settings = { api_key: "made-up-credential-value", theme: "dark" };
		for (const row of await readMembers({ id: "u1", settings })) {
			const output = JSON.stringify(row);
			assert.equal(output.includes("made-up-credential-value"), false);
			assert.equal(output.includes("dark"), true);
		}
	});

	it("keeps is_default, status and collection_details of collections", async () => {
		const list = async (row: Record<string, unknown>) =>
			first(
				await readTool(
					registerCollectionsTools,
					"collections",
					"listCollections",
					{ total: 1, data: [row] },
					"list_collections",
				),
				"collections",
			);
		const get = (row: Record<string, unknown>) =>
			readTool(
				registerCollectionsTools,
				"collections",
				"getCollection",
				row,
				"get_collection",
				{ collection_id: "c1" },
			);
		const fields = { is_default: false, status: "active" };
		const collection_details = {
			child_collections_count: 0,
			prompts_count: 2,
			child_collections_last_updated_at: null,
			prompts_last_updated_at: "2026-01-01T00:00:00Z",
		};
		assertFields(await list({ id: "c1", ...fields, collection_details }), {
			...fields,
			collection_details,
		});
		assertFields(await get({ id: "c1", ...fields }), fields);
		assertAbsent(await list({ id: "c1" }), [
			"is_default",
			"status",
			"collection_details",
		]);
		assertAbsent(await get({ id: "c1" }), ["is_default", "status"]);
	});

	it("keeps counts in both capability lists", async () => {
		const counts = {
			tools: { total: 2, enabled: 1 },
			prompts: { total: 0, enabled: 0 },
			resources: { total: 0, enabled: 0 },
			resource_templates: { total: 0, enabled: 0 },
		};
		const lists = [
			[
				registerMcpServersTools,
				"mcpServers",
				"listMcpServerCapabilities",
				"list_mcp_server_capabilities",
			],
			[
				registerMcpIntegrationsTools,
				"mcpIntegrations",
				"listMcpIntegrationCapabilities",
				"list_mcp_integration_capabilities",
			],
		] as const;
		for (const [register, domain, method, tool] of lists) {
			const page = { total: 0, has_more: false, data: [] };
			const read = (response: unknown) =>
				readTool(register, domain, method, response, tool, { id: "m1" });
			assertFields(await read({ ...page, counts }), { counts });
			assertAbsent(await read(page), ["counts"]);
		}
	});

	it("keeps is_raw_template in get_prompt_version", async () => {
		const get = async (extra: Record<string, unknown>) =>
			(
				await readTool(
					registerPromptsTools,
					"prompts",
					"getPromptVersion",
					{ id: "p1", string: "hi", ...extra },
					"get_prompt_version",
					{ prompt_id: "p1", version_id: "v1" },
				)
			).version;
		// Portkey sends 0 or 1; the write tools take a boolean.
		assertFields(await get({ is_raw_template: 0 }), { is_raw_template: false });
		assertFields(await get({ is_raw_template: 1 }), { is_raw_template: true });
		assertAbsent(await get({}), ["is_raw_template"]);
	});
});
