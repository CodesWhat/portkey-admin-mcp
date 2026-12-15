import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { z } from "zod";
import { ConfigsService } from "../src/services/configs.service.js";
import { DeploymentsService } from "../src/services/deployments.service.js";
import { GuardrailsService } from "../src/services/guardrails.service.js";
import { KeysService } from "../src/services/keys.service.js";
import { McpIntegrationsService } from "../src/services/mcp-integrations.service.js";
import { McpServersService } from "../src/services/mcp-servers.service.js";
import { OrganisationService } from "../src/services/organisation.service.js";
import { UsersService } from "../src/services/users.service.js";
import { registerAuditTools } from "../src/tools/audit.tools.js";
import { registerCollectionsTools } from "../src/tools/collections.tools.js";
import { registerDeploymentsTools } from "../src/tools/deployments.tools.js";
import { registerLabelsTools } from "../src/tools/labels.tools.js";
import {
	type CapturedToolCallback,
	parseToolResult,
	registerToolCallbacks,
} from "./helpers/tool-registry.js";

const BASE_URL = "https://api.example.com/v1";

interface CapturedFetch {
	input: RequestInfo | URL;
	init?: RequestInit;
}

interface QueuedResponse {
	body?: unknown;
	status: number;
}

let capturedFetches: CapturedFetch[] = [];
let queuedResponses: QueuedResponse[] = [];
let originalFetch: typeof globalThis.fetch;

function enqueue(body: unknown = {}, status = 200): void {
	queuedResponses.push({ body, status });
}

function capturedUrl(index: number): URL {
	return new URL(String(capturedFetches[index]?.input));
}

function capturedQuery(index: number): Record<string, string> {
	return Object.fromEntries(capturedUrl(index).searchParams);
}

function capturedBody(index: number): unknown {
	const body = capturedFetches[index]?.init?.body;
	return body === undefined ? undefined : JSON.parse(String(body));
}

beforeEach(() => {
	originalFetch = globalThis.fetch;
	capturedFetches = [];
	queuedResponses = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		capturedFetches.push({ input, init });
		const queued = queuedResponses.shift() ?? { body: {}, status: 200 };
		if (queued.status === 204) {
			return new Response(null, { status: 204 });
		}
		return Response.json(queued.body, { status: queued.status });
	}) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("ConfigsService guards", () => {
	it("sends both pagination parameters", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		await service.listConfigs({ page_size: 10, current_page: 2 });
		assert.deepEqual(capturedQuery(0), { page_size: "10", current_page: "2" });
	});

	it("treats an empty string config as an empty object", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		enqueue({ id: "c1", slug: "c", config: "" });
		assert.deepEqual((await service.getConfig("c")).config, {});
	});

	it("keeps the non-config fields of a get response", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		enqueue({ id: "c1", slug: "c-slug", name: "Named", config: "{}" });
		const result = await service.getConfig("c");
		assert.equal(result.slug, "c-slug");
		assert.equal(result.name, "Named");
	});

	it("prefers the enveloped ids over bare ones on create", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		enqueue({
			id: "bare-id",
			version_id: "bare-version",
			data: { id: "inner-id", version_id: "inner-version" },
		});
		const result = await service.createConfig({
			name: "Both",
			config: {},
		});
		assert.equal(result.id, "inner-id");
		assert.equal(result.version_id, "inner-version");
		assert.equal("note" in result, false);
	});

	it("adds a note when only one of id and version_id comes back on create", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		enqueue({ data: { id: "only-id" } });
		const idOnly = await service.createConfig({ name: "A", config: {} });
		assert.equal(idOnly.id, "only-id");
		assert.equal(idOnly.version_id, undefined);
		assert.match(String(idOnly.note), /did not include both id and version_id/);

		enqueue({ data: { version_id: "only-version" } });
		const versionOnly = await service.createConfig({ name: "B", config: {} });
		assert.equal(versionOnly.id, undefined);
		assert.equal(versionOnly.version_id, "only-version");
		assert.match(String(versionOnly.note), /did not include both id and/);
	});

	it("defaults update success to true and honours an explicit false", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		enqueue({});
		const bare = await service.updateConfig("c", { name: "x" });
		assert.equal(bare.success, true);
		assert.match(String(bare.note), /did not include a version_id/);

		enqueue({ success: false, version_id: "v9" });
		const failed = await service.updateConfig("c", { name: "x" });
		assert.equal(failed.success, false);
		assert.equal(failed.version_id, "v9");
		assert.equal("note" in failed, false);
	});

	it("treats an empty version config as an empty object and keeps the envelope", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		enqueue({
			object: "list",
			total: 2,
			data: [
				{ version_id: "v1", config: "", created_at: "t1" },
				{ version_id: "v2", config: '{"retry":{"attempts":3}}' },
			],
		});
		const result = await service.listConfigVersions("c");
		assert.equal(result.object, "list");
		assert.equal(result.total, 2);
		assert.deepEqual(result.data[0], {
			version_id: "v1",
			config: {},
			created_at: "t1",
		});
		assert.deepEqual(result.data[1]?.config, { retry: { attempts: 3 } });
	});
});

describe("DeploymentsService blank id guards", () => {
	it("rejects whitespace ids before any request", async () => {
		const service = new DeploymentsService("test-key", BASE_URL);
		await assert.rejects(
			service.getDeployment("  "),
			/Deployment ID is required/,
		);
		await assert.rejects(
			service.updateDeployment("  ", {}),
			/Deployment ID is required/,
		);
		await assert.rejects(
			service.archiveDeployment("  "),
			/Deployment ID is required/,
		);
		await assert.rejects(
			service.pingDeployment("  "),
			/Deployment ID is required/,
		);
		assert.equal(capturedFetches.length, 0);
	});

	it("rejects empty ids with the required message", async () => {
		const service = new DeploymentsService("test-key", BASE_URL);
		await assert.rejects(
			service.getDeployment(""),
			/Deployment ID is required/,
		);
		await assert.rejects(
			service.updateDeployment("", {}),
			/Deployment ID is required/,
		);
		await assert.rejects(
			service.archiveDeployment(""),
			/Deployment ID is required/,
		);
	});

	it("returns an empty object when archive gets no content", async () => {
		const service = new DeploymentsService("test-key", BASE_URL);
		enqueue(undefined, 204);
		assert.deepEqual(await service.archiveDeployment("dep-1"), {});
	});
});

describe("GuardrailsService guards", () => {
	it("routes input and output exclusions by direction", async () => {
		const service = new GuardrailsService("test-key", BASE_URL);
		await service.listWorkspaceExclusions("output", { organisation_id: "o1" });
		await service.listWorkspaceExclusions("input", { organisation_id: "o1" });
		assert.equal(
			capturedUrl(0).pathname,
			"/v1/workspace-exclusions/output-guardrails",
		);
		assert.equal(
			capturedUrl(1).pathname,
			"/v1/workspace-exclusions/input-guardrails",
		);
		assert.deepEqual(capturedQuery(0), { organisation_id: "o1" });
	});

	it("sends every list filter", async () => {
		const service = new GuardrailsService("test-key", BASE_URL);
		await service.listGuardrails({
			workspace_id: "w1",
			organisation_id: "o1",
			page_size: 5,
			current_page: 3,
		});
		assert.deepEqual(capturedQuery(0), {
			workspace_id: "w1",
			organisation_id: "o1",
			page_size: "5",
			current_page: "3",
		});
	});

	it("rejects blank ids for the MCP server mapping calls", async () => {
		const service = new GuardrailsService("test-key", BASE_URL);
		await assert.rejects(
			service.listGuardrailMcpServerMappings("  "),
			/Guardrail ID is required/,
		);
		await assert.rejects(
			service.replaceGuardrailMcpServerMappings("  ", {} as never),
			/Guardrail ID is required/,
		);
		await assert.rejects(
			service.upsertGuardrailMcpServerMapping("  ", "srv", {} as never),
			/Guardrail ID is required/,
		);
		await assert.rejects(
			service.upsertGuardrailMcpServerMapping("g1", "  ", {} as never),
			/MCP server ID is required/,
		);
		assert.equal(capturedFetches.length, 0);
	});
});

describe("OrganisationService guards", () => {
	it("encodes ids in auth domain and SCIM mapping paths", async () => {
		const service = new OrganisationService("test-key", BASE_URL);
		await service.updateAuthDomain("a/b", {} as never);
		await service.verifyAuthDomain("a/b", {} as never);
		enqueue(undefined, 204);
		const deletedDomain = await service.deleteAuthDomain("a/b");
		enqueue({
			object: "organisation_scim_mapping",
			id: "m1",
			workspace_id: "w1",
			scim_group: null,
			role: "member",
			scim_group_id: "g1",
		});
		await service.updateScimGroupMapping("a/b", { role: "member" });
		enqueue(undefined, 204);
		const deletedMapping = await service.deleteScimGroupMapping("a/b");

		assert.equal(
			capturedUrl(0).pathname,
			"/v2/admin/organisation/auth-settings/domains/a%2Fb",
		);
		assert.equal(
			capturedUrl(1).pathname,
			"/v2/admin/organisation/auth-settings/domains/a%2Fb/verify",
		);
		assert.equal(
			capturedUrl(2).pathname,
			"/v2/admin/organisation/auth-settings/domains/a%2Fb",
		);
		assert.equal(
			capturedUrl(3).pathname,
			"/v2/admin/organisation/auth-settings/scim/mappings/a%2Fb",
		);
		assert.equal(
			capturedUrl(4).pathname,
			"/v2/admin/organisation/auth-settings/scim/mappings/a%2Fb",
		);
		assert.deepEqual(deletedDomain, {});
		assert.deepEqual(deletedMapping, {});
	});
});

describe("McpServersService guards", () => {
	it("sends every list filter", async () => {
		const service = new McpServersService("test-key", BASE_URL);
		await service.listMcpServers({
			current_page: 2,
			page_size: 15,
			workspace_id: "w1",
			id: "srv-1",
			search: "needle",
			tags: { env: "prod" },
		} as never);
		assert.deepEqual(capturedQuery(0), {
			current_page: "2",
			page_size: "15",
			workspace_id: "w1",
			id: "srv-1",
			search: "needle",
			tags: JSON.stringify({ env: "prod" }),
		});
	});

	it("posts an empty JSON object when testing a server", async () => {
		const service = new McpServersService("test-key", BASE_URL);
		await service.testMcpServer("srv-1");
		assert.deepEqual(capturedBody(0), {});
	});
});

describe("UsersService guards", () => {
	it("sends every grouped analytics filter", async () => {
		const service = new UsersService("test-key", BASE_URL);
		const params = {
			time_of_generation_min: "2026-08-01T00:00:00Z",
			time_of_generation_max: "2026-08-02T00:00:00Z",
			total_units_min: 1,
			total_units_max: 2,
			cost_min: 3,
			cost_max: 4,
			prompt_token_min: 5,
			prompt_token_max: 6,
			completion_token_min: 7,
			completion_token_max: 8,
			status_code: "200",
			weighted_feedback_min: -1,
			weighted_feedback_max: 1,
			virtual_keys: "vk-1",
			configs: "cfg-1",
			workspace_slug: "ws",
			api_key_ids: "key-1",
			current_page: 2,
			page_size: 25,
			metadata: "team:a",
			ai_org_model: "openai/gpt-5",
			trace_id: "trace-1",
			span_id: "span-1",
		};
		await service.getUserGroupedData(params as never);
		assert.deepEqual(
			capturedQuery(0),
			Object.fromEntries(
				Object.entries(params).map(([k, v]) => [k, String(v)]),
			),
		);
	});

	it("sends every invite list filter", async () => {
		const service = new UsersService("test-key", BASE_URL);
		await service.listUserInvites({
			page_size: 5,
			current_page: 1,
			role: "admin",
			email: "a@example.com",
			status: "pending",
		} as never);
		assert.deepEqual(capturedQuery(0), {
			pageSize: "5",
			currentPage: "1",
			role: "admin",
			email: "a@example.com",
			status: "pending",
		});
	});

	it("omits invite_link unless the resend response carries a non-empty string", async () => {
		const service = new UsersService("test-key", BASE_URL);
		enqueue({ inviteLink: "" });
		assert.deepEqual(await service.resendUserInvite("i1"), { success: true });
		enqueue({ inviteLink: ["https://example.com/invite"] });
		assert.deepEqual(await service.resendUserInvite("i1"), { success: true });
		enqueue({ inviteLink: "https://example.com/invite" });
		assert.deepEqual(await service.resendUserInvite("i1"), {
			success: true,
			invite_link: "https://example.com/invite",
		});
	});
});

describe("McpIntegrationsService guards", () => {
	it("sends every list filter", async () => {
		const service = new McpIntegrationsService("test-key", BASE_URL);
		await service.listMcpIntegrations({
			current_page: 2,
			page_size: 15,
			organisation_id: "o1",
			type: "workspace",
			workspace_id: "w1",
			search: "needle",
		} as never);
		assert.deepEqual(capturedQuery(0), {
			current_page: "2",
			page_size: "15",
			organisation_id: "o1",
			type: "workspace",
			workspace_id: "w1",
			search: "needle",
		});
	});
});

describe("KeysService guards", () => {
	it("sends pagination on virtual key and API key lists", async () => {
		const service = new KeysService("test-key", BASE_URL);
		await service.listVirtualKeys({ page_size: 5, current_page: 2 });
		await service.listApiKeys({
			page_size: 6,
			current_page: 3,
			workspace_id: "w1",
		});
		assert.deepEqual(capturedQuery(0), { page_size: "5", current_page: "2" });
		assert.deepEqual(capturedQuery(1), {
			page_size: "6",
			current_page: "3",
			workspace_id: "w1",
		});
	});

	it("encodes both segments of the create API key path", async () => {
		const service = new KeysService("test-key", BASE_URL);
		await service.createApiKey("a/b" as never, "c/d" as never, {} as never);
		assert.equal(capturedUrl(0).pathname, "/v1/api-keys/a%2Fb/c%2Fd");
		await assert.rejects(
			service.createApiKey("" as never, "user", {} as never),
			/Invalid path segment/,
		);
		await assert.rejects(
			service.createApiKey("workspace", ".." as never, {} as never),
			/Invalid path segment/,
		);
	});

	it("only sends reveal when it is true", async () => {
		const service = new KeysService("test-key", BASE_URL);
		await service.getApiKey("k1", { reveal: false });
		await service.getApiKey("k1");
		await service.getApiKey("k1", { reveal: true });
		assert.deepEqual(capturedQuery(0), {});
		assert.deepEqual(capturedQuery(1), {});
		assert.deepEqual(capturedQuery(2), { reveal: "true" });
	});

	it("rotates with an empty body by default", async () => {
		const service = new KeysService("test-key", BASE_URL);
		await service.rotateApiKey("k1");
		assert.deepEqual(capturedBody(0), {});
	});
});

type ToolRegistrar = (server: never) => void;

function inputSchema(register: ToolRegistrar, name: string): z.ZodObject {
	let schema: Record<string, z.ZodType> | undefined;
	registerToolCallbacks((server) => {
		const original = server.registerTool.bind(server);
		server.registerTool = ((
			toolName: string,
			config: Record<string, unknown>,
			callback: CapturedToolCallback,
		) => {
			if (toolName === name) {
				schema = config.inputSchema as Record<string, z.ZodType>;
			}
			return original(toolName, config, callback);
		}) as never;
		register(server as never);
	});
	assert.ok(schema, `expected ${name} input schema`);
	return z.object(schema);
}

function toolCallback(
	register: ToolRegistrar,
	name: string,
): CapturedToolCallback {
	const callback = registerToolCallbacks((server) =>
		register(server as never),
	).get(name);
	assert.ok(callback, `expected ${name} to be registered`);
	return callback;
}

describe("deployments tool guards", () => {
	function deploymentTool(
		deployments: Record<string, unknown>,
		name: string,
	): CapturedToolCallback {
		return toolCallback(
			(server) => registerDeploymentsTools(server, { deployments } as never),
			name,
		);
	}

	const registerSchemaTarget: ToolRegistrar = (server) =>
		registerDeploymentsTools(server, { deployments: {} } as never);

	it("sends only create-time auth settings when registering", async () => {
		const calls: unknown[] = [];
		const tool = deploymentTool(
			{
				registerDeployment: async (data: unknown) => {
					calls.push(data);
					return { id: "d1" };
				},
			},
			"register_deployment",
		);
		await tool({
			name: "Prod",
			is_default: true,
			tags: { env: "prod" },
			gateway_base_url: "https://gw.example.com",
			is_playground_proxy_allowed: 1,
			jwt_sub_workspace_mapping: { sub: "ws" },
			allow_all_workspaces: true,
			remove_workspaces_allowed: ["w"],
			remove_subs_allowed: ["s"],
		});
		assert.deepEqual(calls[0], {
			name: "Prod",
			is_default: true,
			tags: { env: "prod" },
			auth_settings: {
				gateway_base_url: "https://gw.example.com",
				is_playground_proxy_allowed: 1,
				jwt_sub_workspace_mapping: { sub: "ws" },
			},
		});
	});

	it("omits auth_settings entirely when none are supplied", async () => {
		const calls: Array<Record<string, unknown>> = [];
		const tool = deploymentTool(
			{
				registerDeployment: async (data: Record<string, unknown>) => {
					calls.push(data);
					return { id: "d1" };
				},
			},
			"register_deployment",
		);
		await tool({ name: "Prod" });
		assert.equal("auth_settings" in (calls[0] ?? {}), false);
	});

	it("forwards every update field including update-only auth settings", async () => {
		const calls: unknown[][] = [];
		const tool = deploymentTool(
			{
				updateDeployment: async (id: string, data: unknown) => {
					calls.push([id, data]);
					return { id };
				},
			},
			"update_deployment",
		);
		await tool({
			id: "d1",
			name: "Renamed",
			type: "production",
			status: "archived",
			is_default: false,
			rotate_auth: true,
			override_existing: true,
			tags: null,
			allow_all_workspaces: true,
			remove_workspaces_allowed: ["w"],
			remove_subs_allowed: ["s"],
			is_playground_proxy_allowed: 0,
			jwt_sub_workspace_mapping: { sub: "ws" },
		});
		assert.deepEqual(calls[0], [
			"d1",
			{
				name: "Renamed",
				type: "production",
				status: "archived",
				is_default: false,
				rotate_auth: true,
				override_existing: true,
				tags: null,
				auth_settings: {
					is_playground_proxy_allowed: 0,
					jwt_sub_workspace_mapping: { sub: "ws" },
					allow_all_workspaces: true,
					remove_workspaces_allowed: ["w"],
					remove_subs_allowed: ["s"],
				},
			},
		]);
	});

	it("adds the handling note for client_auth or credentials alone, not for plain results", async () => {
		const results: Array<Record<string, unknown>> = [
			{ id: "d1", client_auth: "secret" },
			{ id: "d1", credentials: { username: "u", password: "p" } },
			{ id: "d1" },
		];
		const tool = deploymentTool(
			{ registerDeployment: async () => results.shift() },
			"register_deployment",
		);
		const authOnly = parseToolResult(await tool({ name: "A" }));
		const credentialsOnly = parseToolResult(await tool({ name: "A" }));
		const plain = parseToolResult(await tool({ name: "A" }));
		assert.match(String(authOnly.handling), /one-time credentials/);
		assert.match(String(credentialsOnly.handling), /one-time credentials/);
		assert.equal("handling" in plain, false);
	});

	it("reports total on list, status on archive and the organisation scope on get", async () => {
		const getCalls: unknown[][] = [];
		const tools = {
			list_deployments: deploymentTool(
				{ listDeployments: async () => ({ total: 7, data: [{ id: "d1" }] }) },
				"list_deployments",
			),
			archive_deployment: deploymentTool(
				{ archiveDeployment: async () => ({}) },
				"archive_deployment",
			),
			get_deployment: deploymentTool(
				{
					getDeployment: async (...args: unknown[]) => {
						getCalls.push(args);
						return { id: "d1" };
					},
				},
				"get_deployment",
			),
		};
		const list = parseToolResult(await tools.list_deployments({}));
		assert.equal(list.total, 7);
		assert.deepEqual(list.deployments, [{ id: "d1" }]);
		assert.deepEqual(
			parseToolResult(await tools.archive_deployment({ id: "d1" })),
			{ success: true, id: "d1", status: "archived" },
		);
		await tools.get_deployment({ id: "d1", organisation_id: "org-1" });
		assert.deepEqual(getCalls[0], ["d1", "org-1"]);
	});

	it("enforces the slug length and non-empty name and ids", () => {
		const register = inputSchema(registerSchemaTarget, "register_deployment");
		assert.equal(
			register.safeParse({ name: "ok", slug: "a".repeat(50) }).success,
			true,
		);
		assert.equal(
			register.safeParse({ name: "ok", slug: "a".repeat(51) }).success,
			false,
		);
		assert.equal(register.safeParse({ name: "" }).success, false);
		assert.equal(
			inputSchema(registerSchemaTarget, "ping_deployment").safeParse({ id: "" })
				.success,
			false,
		);
	});
});

describe("audit tool schema", () => {
	const registerAudit: ToolRegistrar = (server) =>
		registerAuditTools(server, { audit: {} } as never);
	const base = {
		start_time: "2026-01-01T00:00:00Z",
		end_time: "2026-01-02T00:00:00Z",
		organisation_id: "org-1",
	};

	it("accepts only integer status codes and the three mutating methods", () => {
		const schema = inputSchema(registerAudit, "list_audit_logs");
		assert.equal(
			schema.safeParse({ ...base, response_status_code: 200 }).success,
			true,
		);
		assert.equal(
			schema.safeParse({ ...base, response_status_code: "403" }).success,
			true,
		);
		assert.equal(
			schema.safeParse({ ...base, response_status_code: 200.5 }).success,
			false,
		);
		for (const method of ["POST", "PUT", "DELETE"]) {
			assert.equal(schema.safeParse({ ...base, method }).success, true, method);
		}
		assert.equal(schema.safeParse({ ...base, method: "GET" }).success, false);
	});
});

describe("labels tool guards", () => {
	const noService = {} as Record<string, unknown>;

	function labelTool(
		labels: Record<string, unknown>,
		name: string,
	): CapturedToolCallback {
		return toolCallback(
			(server) => registerLabelsTools(server, { labels } as never),
			name,
		);
	}

	it("requires an organisation_id or a workspace_id to create a label", async () => {
		const created: unknown[] = [];
		const tool = labelTool(
			{
				createLabel: async (data: unknown) => {
					created.push(data);
					return { id: "l1" };
				},
			},
			"create_prompt_label",
		);
		await assert.rejects(
			tool({ name: "x" }),
			/Either organisation_id or workspace_id/,
		);
		assert.equal(created.length, 0);
		await tool({ name: "x", organisation_id: "o1" });
		await tool({ name: "x", workspace_id: "w1" });
		await tool({ name: "x", organisation_id: "o1", workspace_id: "w1" });
		assert.equal(created.length, 3);
	});

	it("forwards workspace_id and description on create", async () => {
		const created: unknown[] = [];
		const tool = labelTool(
			{
				createLabel: async (data: unknown) => {
					created.push(data);
					return { id: "l1" };
				},
			},
			"create_prompt_label",
		);
		await tool({
			name: "x",
			workspace_id: "w1",
			description: "desc",
			color_code: "#FF5733",
		});
		assert.deepEqual(created[0], {
			name: "x",
			organisation_id: undefined,
			workspace_id: "w1",
			description: "desc",
			color_code: "#FF5733",
		});
	});

	it("anchors the colour code on both ends for create and update", () => {
		const registerLabels: ToolRegistrar = (server) =>
			registerLabelsTools(server, { labels: noService } as never);
		const create = inputSchema(registerLabels, "create_prompt_label");
		const update = inputSchema(registerLabels, "update_prompt_label");
		assert.equal(
			create.safeParse({ name: "x", color_code: "#FF5733" }).success,
			true,
		);
		assert.equal(
			create.safeParse({ name: "x", color_code: "#FF5733zz" }).success,
			false,
		);
		assert.equal(
			update.safeParse({ label_id: "l", color_code: "#ff5733" }).success,
			true,
		);
		assert.equal(
			update.safeParse({ label_id: "l", color_code: "#FF5733zz" }).success,
			false,
		);
	});

	it("shapes list, get, update and delete responses", async () => {
		const updates: unknown[][] = [];
		const getCalls: unknown[][] = [];
		const labels = {
			listLabels: async () => ({
				total: 4,
				data: [
					{
						id: "l1",
						name: "prod",
						description: "d",
						color_code: "#FFFFFF",
						is_universal: true,
						status: "active",
						created_at: "c",
						last_updated_at: "u",
					},
				],
			}),
			getLabel: async (...args: unknown[]) => {
				getCalls.push(args);
				return {
					id: "l1",
					name: "prod",
					organisation_id: "o1",
					workspace_id: "w1",
					is_universal: false,
				};
			},
			updateLabel: async (...args: unknown[]) => {
				updates.push(args);
			},
			deleteLabel: async () => undefined,
		};
		const list = parseToolResult(
			await labelTool(labels, "list_prompt_labels")({}),
		);
		assert.equal(list.total, 4);
		assert.equal(
			(list.labels as Array<Record<string, unknown>>)[0]?.is_universal,
			true,
		);
		const got = parseToolResult(
			await labelTool(
				labels,
				"get_prompt_label",
			)({ label_id: "l1", organisation_id: "o1", workspace_id: "w1" }),
		);
		assert.equal(got.organisation_id, "o1");
		assert.equal(got.workspace_id, "w1");
		assert.deepEqual(getCalls[0], [
			"l1",
			{ organisation_id: "o1", workspace_id: "w1" },
		]);
		await labelTool(
			labels,
			"update_prompt_label",
		)({
			label_id: "l1",
			name: "n",
			description: "d",
			color_code: "#123456",
		});
		assert.deepEqual(updates[0], [
			"l1",
			{ name: "n", description: "d", color_code: "#123456" },
		]);
		assert.deepEqual(
			parseToolResult(
				await labelTool(labels, "delete_prompt_label")({ label_id: "l1" }),
			),
			{ message: 'Successfully deleted label "l1"', success: true },
		);
	});
});

describe("collections tool guards", () => {
	function collectionTool(
		collections: Record<string, unknown>,
		name: string,
	): CapturedToolCallback {
		return toolCallback(
			(server) => registerCollectionsTools(server, { collections } as never),
			name,
		);
	}

	it("defaults current_page to 0 only when page_size is given alone", async () => {
		const seen: unknown[] = [];
		const tool = collectionTool(
			{
				listCollections: async (params: unknown) => {
					seen.push(params);
					return { total: 0, data: [] };
				},
			},
			"list_collections",
		);
		await tool({ page_size: 10 });
		await tool({ page_size: 10, current_page: 3 });
		await tool({ current_page: 3 });
		await tool({});
		assert.deepEqual(seen, [
			{ page_size: 10, current_page: 0 },
			{ page_size: 10, current_page: 3 },
			{ current_page: 3 },
			{},
		]);
	});

	it("forwards the parent collection and reports the real delete outcome", async () => {
		const created: unknown[] = [];
		const create = collectionTool(
			{
				createCollection: async (data: unknown) => {
					created.push(data);
					return { id: "c1", slug: "c-one" };
				},
			},
			"create_collection",
		);
		await create({ name: "n", workspace_id: "w1", parent_collection_id: "p1" });
		assert.deepEqual(created[0], {
			name: "n",
			workspace_id: "w1",
			parent_collection_id: "p1",
		});
		const remove = collectionTool(
			{ deleteCollection: async () => ({ success: false }) },
			"delete_collection",
		);
		assert.equal(
			parseToolResult(await remove({ collection_id: "c1" })).success,
			false,
		);
	});

	it("shapes get and update responses", async () => {
		const updates: unknown[][] = [];
		const collections = {
			getCollection: async () => ({
				id: "c1",
				name: "n",
				child_collections: [{ id: "c2" }],
			}),
			updateCollection: async (...args: unknown[]) => {
				updates.push(args);
			},
		};
		const got = parseToolResult(
			await collectionTool(
				collections,
				"get_collection",
			)({ collection_id: "c1" }),
		);
		assert.deepEqual(got.child_collections, [{ id: "c2" }]);
		await collectionTool(
			collections,
			"update_collection",
		)({ collection_id: "c1", name: "n", description: "d" });
		assert.deepEqual(updates[0], ["c1", { name: "n", description: "d" }]);
	});
});
