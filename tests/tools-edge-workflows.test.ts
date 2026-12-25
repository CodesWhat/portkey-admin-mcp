import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { registerGuardrailsTools } from "../src/tools/guardrails.tools.js";
import { registerAllTools, type ToolDomain } from "../src/tools/index.js";
import {
	type CapturedToolCallback,
	parseToolResult,
	registerToolCallbacks,
} from "./helpers/tool-registry.js";

function callbacksForDomain(
	domain: ToolDomain,
	service: Record<string, unknown>,
) {
	return registerToolCallbacks((server) => {
		registerAllTools(server as never, service as never, { domains: [domain] });
	});
}

function parseEnvelope(result: unknown): Record<string, unknown> {
	const envelope = parseToolResult(result) as {
		ok?: boolean;
		data?: Record<string, unknown>;
	};
	assert.equal(envelope.ok, true);
	assert.ok(envelope.data);
	return envelope.data;
}

const GUARDRAIL = {
	id: "guardrail-1",
	name: "PII filter",
	slug: "pii-filter",
	status: "active",
	workspace_id: "workspace-1",
	target: "llm",
	organisation_id: "organisation-1",
	created_at: "2026-01-01T00:00:00.000Z",
	last_updated_at: "2026-01-02T00:00:00.000Z",
	owner_id: "user-1",
	updated_by: "user-2",
};

describe("guardrail lifecycle through the safe tool server", () => {
	it("reads organisation defaults and both exclusion directions", async () => {
		const calls: unknown[] = [];
		const callbacks = callbacksForDomain("guardrails", {
			guardrails: {
				getOrganisationDefaults: async () => ({
					input_guardrails: [{ id: "guardrail-1", slug: "pii-filter" }],
					output_guardrails: [],
				}),
				listWorkspaceExclusions: async (direction: string, params: unknown) => {
					calls.push(["list", direction, params]);
					return {
						organisation_id: "organisation-1",
						workspaces: [{ workspace_id: "workspace-1", excluded: true }],
					};
				},
			},
		});
		const getDefaults = callbacks.get("get_organisation_defaults");
		const listInput = callbacks.get(
			"list_input_guardrail_workspace_exclusions",
		);
		const listOutput = callbacks.get(
			"list_output_guardrail_workspace_exclusions",
		);
		assert.ok(getDefaults && listInput && listOutput);

		const defaults = parseEnvelope(await getDefaults({}));
		const input = parseEnvelope(
			await listInput({ organisation_id: "organisation-1" }),
		);
		const output = parseEnvelope(
			await listOutput({ organisation_id: "organisation-1" }),
		);

		assert.deepEqual(defaults.input_guardrails, [
			{ id: "guardrail-1", slug: "pii-filter" },
		]);
		assert.deepEqual(input.workspaces, [
			{ workspace_id: "workspace-1", excluded: true },
		]);
		assert.deepEqual(output.workspaces, input.workspaces);
		assert.deepEqual(calls, [
			["list", "input", { organisation_id: "organisation-1" }],
			["list", "output", { organisation_id: "organisation-1" }],
		]);
	});

	it("updates organisation defaults and both exclusion directions", async () => {
		const calls: unknown[] = [];
		const callbacks = callbacksForDomain("guardrails", {
			guardrails: {
				updateOrganisationDefaults: async (params: unknown) => {
					calls.push(["defaults", params]);
					return {
						input_guardrails: [{ id: "guardrail-1", slug: "pii-filter" }],
						output_guardrails: [{ id: "guardrail-2", slug: "toxicity" }],
					};
				},
				updateWorkspaceExclusions: async (
					direction: string,
					params: unknown,
				) => {
					calls.push(["exclusions", direction, params]);
					return {
						organisation_id: "organisation-1",
						workspaces: [{ workspace_id: "workspace-1", excluded: false }],
					};
				},
			},
		});
		const updateDefaults = callbacks.get("update_organisation_defaults");
		const updateInput = callbacks.get(
			"update_input_guardrail_workspace_exclusions",
		);
		const updateOutput = callbacks.get(
			"update_output_guardrail_workspace_exclusions",
		);
		assert.ok(updateDefaults && updateInput && updateOutput);

		const defaultUpdate = {
			input_guardrails: ["pii-filter"],
			output_guardrails: ["toxicity"],
		};
		const exclusionUpdate = {
			organisation_id: "organisation-1",
			workspaces: [{ workspace_id: "workspace-1", excluded: false }],
			override_existing: true,
		};
		const defaults = parseEnvelope(await updateDefaults(defaultUpdate));
		const input = parseEnvelope(await updateInput(exclusionUpdate));
		const output = parseEnvelope(await updateOutput(exclusionUpdate));

		assert.equal(
			(defaults.output_guardrails as Array<Record<string, unknown>>)[0]?.slug,
			"toxicity",
		);
		assert.equal(
			(input.workspaces as Array<Record<string, unknown>>)[0]?.excluded,
			false,
		);
		assert.deepEqual(output.workspaces, input.workspaces);
		assert.deepEqual(calls, [
			["defaults", defaultUpdate],
			["exclusions", "input", exclusionUpdate],
			["exclusions", "output", exclusionUpdate],
		]);
	});

	it("lists and gets curated guardrail records", async () => {
		const calls: unknown[] = [];
		const callbacks = callbacksForDomain("guardrails", {
			guardrails: {
				listGuardrails: async (params: unknown) => {
					calls.push(["list", params]);
					return { total: 1, data: [{ ...GUARDRAIL, internal: "hidden" }] };
				},
				getGuardrail: async (id: string) => {
					calls.push(["get", id]);
					return {
						...GUARDRAIL,
						checks: [
							{
								id: "default.pii",
								name: "PII",
								is_enabled: true,
								parameters: { categories: ["email"] },
							},
						],
						actions: { deny: true, message: "PII detected" },
						internal: "hidden",
					};
				},
			},
		});
		const list = callbacks.get("list_guardrails");
		const get = callbacks.get("get_guardrail");
		assert.ok(list && get);

		const listParams = {
			workspace_id: "workspace-1",
			organisation_id: "organisation-1",
			current_page: 2,
			page_size: 20,
		};
		const listed = parseEnvelope(await list(listParams));
		const detail = parseEnvelope(await get({ guardrail_id: "pii-filter" }));

		assert.equal(listed.total, 1);
		assert.equal(
			(listed.guardrails as Array<Record<string, unknown>>)[0]?.internal,
			undefined,
		);
		assert.equal(
			(listed.guardrails as Array<Record<string, unknown>>)[0]?.target,
			"llm",
		);
		assert.equal(detail.target, "llm");
		assert.deepEqual(detail.actions, { deny: true, message: "PII detected" });
		assert.equal(detail.internal, undefined);
		assert.deepEqual(calls, [
			["list", listParams],
			["get", "pii-filter"],
		]);
	});

	it("creates, fully updates, minimally updates, and deletes guardrails", async () => {
		const calls: unknown[] = [];
		const mutationResult = {
			id: "guardrail-1",
			slug: "pii-filter",
			version_id: "version-2",
		};
		const callbacks = callbacksForDomain("guardrails", {
			guardrails: {
				createGuardrail: async (params: unknown) => {
					calls.push(["create", params]);
					return mutationResult;
				},
				updateGuardrail: async (id: string, params: unknown) => {
					calls.push(["update", id, params]);
					return mutationResult;
				},
				deleteGuardrail: async (id: string) => {
					calls.push(["delete", id]);
					return { success: true };
				},
			},
		});
		const create = callbacks.get("create_guardrail");
		const update = callbacks.get("update_guardrail");
		const remove = callbacks.get("delete_guardrail");
		assert.ok(create && update && remove);

		const checks = [
			{
				id: "default.pii",
				name: "PII",
				is_enabled: true,
				parameters: { categories: ["email"] },
			},
		];
		const actions = {
			deny: true,
			async: false,
			on_success: { value: 1, weight: 0.5, metadata: { result: "clean" } },
			on_fail: { value: -1, weight: 1, metadata: { result: "blocked" } },
			on_fail_action: "block",
			message: "PII detected",
		};
		const created = parseEnvelope(
			await create({
				name: "PII filter",
				checks,
				actions,
				workspace_id: "workspace-1",
				organisation_id: "organisation-1",
			}),
		);
		const fullyUpdated = parseEnvelope(
			await update({
				guardrail_id: "pii-filter",
				name: "PII filter v2",
				checks,
				actions,
			}),
		);
		await update({ guardrail_id: "pii-filter" });
		const deleted = parseEnvelope(await remove({ guardrail_id: "pii-filter" }));

		assert.equal(created.version_id, "version-2");
		assert.equal(fullyUpdated.slug, "pii-filter");
		assert.equal(deleted.success, true);
		assert.deepEqual(calls, [
			[
				"create",
				{
					name: "PII filter",
					checks,
					actions,
					workspace_id: "workspace-1",
					organisation_id: "organisation-1",
				},
			],
			["update", "pii-filter", { name: "PII filter v2", checks, actions }],
			["update", "pii-filter", {}],
			["delete", "pii-filter"],
		]);
	});

	it("lists, replaces, and upserts guardrail MCP-server mappings", async () => {
		const guardrailId = "pg-pii-filter-a1b2c3";
		const serverId = "4fc595a8-15f9-4f1b-83cf-3f881873ad1d";
		const capabilityId = "25a0ea52-e89f-43cd-8e15-267004cd1564";
		const calls: unknown[] = [];
		const callbacks = callbacksForDomain("guardrails", {
			guardrails: {
				listGuardrailMcpServerMappings: async (id: string) => {
					calls.push(["list", id]);
					return [
						{
							id: "41b0bd53-a071-4224-a4c6-a65925a4988a",
							guardrail_id: id,
							mcp_server_id: serverId,
							run_on: ["input", "output"],
							capability_ids: [capabilityId],
						},
					];
				},
				replaceGuardrailMcpServerMappings: async (
					id: string,
					params: unknown,
				) => {
					calls.push(["replace", id, params]);
					return { changed: true, added: 1, updated: 0, removed: 0 };
				},
				upsertGuardrailMcpServerMapping: async (
					id: string,
					mcpServerId: string,
					params: unknown,
				) => {
					calls.push(["upsert", id, mcpServerId, params]);
					return { map_id: "41b0bd53-a071-4224-a4c6-a65925a4988a" };
				},
			},
		});
		const list = callbacks.get("list_guardrail_mcp_servers");
		const replace = callbacks.get("replace_guardrail_mcp_servers");
		const upsert = callbacks.get("upsert_guardrail_mcp_server");
		assert.ok(list && replace && upsert);

		const listed = parseEnvelope(await list({ guardrail_id: guardrailId }));
		const replaced = parseEnvelope(
			await replace({
				guardrail_id: guardrailId,
				mcp_servers: {
					[serverId]: { mcp_integration_capability_ids: [capabilityId] },
				},
			}),
		);
		const upserted = parseEnvelope(
			await upsert({ guardrail_id: guardrailId, mcp_server_id: serverId }),
		);

		assert.equal(
			(listed.mappings as Array<Record<string, unknown>>)[0]?.mcp_server_id,
			serverId,
		);
		assert.equal(replaced.changed, true);
		assert.equal(upserted.map_id, "41b0bd53-a071-4224-a4c6-a65925a4988a");
		assert.deepEqual(calls, [
			["list", guardrailId],
			[
				"replace",
				guardrailId,
				{
					mcp_servers: {
						[serverId]: {
							run_on: ["input", "output"],
							mcp_integration_capability_ids: [capabilityId],
						},
					},
				},
			],
			["upsert", guardrailId, serverId, { run_on: ["input", "output"] }],
		]);
	});
});

function guardrailTools(guardrails: Record<string, unknown> = {}) {
	const configs = new Map<string, Record<string, unknown>>();
	const callbacks = registerToolCallbacks((server) => {
		const original = server.registerTool.bind(server);
		server.registerTool = ((
			name: string,
			config: Record<string, unknown>,
			callback: CapturedToolCallback,
		) => {
			configs.set(name, config);
			return original(name, config, callback);
		}) as never;
		registerGuardrailsTools(server as never, { guardrails } as never);
	});
	const tool = (name: string): CapturedToolCallback => {
		const callback = callbacks.get(name);
		assert.ok(callback, `expected ${name} to be registered`);
		return callback;
	};
	const schema = (name: string): z.ZodObject => {
		const config = configs.get(name);
		assert.ok(config, `expected ${name} config`);
		// A tool registers either a raw shape or a whole object schema.
		const input = config.inputSchema as z.ZodObject | Record<string, z.ZodType>;
		return input instanceof z.ZodObject ? input : z.object(input);
	};
	return { configs, schema, tool };
}

describe("guardrail tool schema guards", () => {
	const CHECK = { id: "default.pii" };

	it("requires check ids, names and non-empty check lists on create and update", () => {
		const { schema } = guardrailTools();
		const create = schema("create_guardrail");
		const update = schema("update_guardrail");

		assert.equal(
			create.safeParse({ name: "g", checks: [CHECK], actions: {} }).success,
			true,
		);
		assert.equal(create.safeParse({ checks: [CHECK] }).success, false);
		assert.equal(create.safeParse({ name: "g", checks: [{}] }).success, false);
		assert.equal(create.safeParse({ name: "g", checks: [] }).success, false);
		assert.equal(
			create.safeParse({ name: "g", target: "other" }).success,
			false,
		);
		assert.equal(
			update.safeParse({ guardrail_id: "g", checks: [] }).success,
			false,
		);
		assert.equal(
			update.safeParse({ guardrail_id: "g", checks: [{}] }).success,
			false,
		);
		assert.equal(
			update.safeParse({ guardrail_id: "g", name: "n" }).success,
			true,
		);
	});

	it("keeps action and feedback fields optional and coerces numeric feedback", () => {
		const { schema } = guardrailTools();
		const create = schema("create_guardrail");

		const bare = create.safeParse({
			name: "g",
			checks: [CHECK],
			actions: { on_success: {}, on_fail: {} },
		});
		assert.equal(bare.success, true);
		const parsed = create.parse({
			name: "g",
			checks: [CHECK],
			actions: {
				on_success: { value: "1", weight: "0.5" },
				on_fail: { value: "-1", weight: "2" },
			},
		});
		assert.deepEqual(parsed.actions, {
			on_success: { value: 1, weight: 0.5 },
			on_fail: { value: -1, weight: 2 },
		});
	});

	it("enforces required workspace exclusion fields and a non-empty list", () => {
		const { schema } = guardrailTools();
		for (const name of [
			"update_input_guardrail_workspace_exclusions",
			"update_output_guardrail_workspace_exclusions",
		]) {
			const update = schema(name);
			const workspaces = [{ workspace_id: "w1", excluded: false }];
			assert.equal(
				update.safeParse({ organisation_id: "o1", workspaces }).success,
				true,
				name,
			);
			assert.equal(update.safeParse({ workspaces }).success, false, name);
			assert.equal(
				update.safeParse({ organisation_id: "o1", workspaces: [] }).success,
				false,
				name,
			);
			assert.equal(
				update.safeParse({
					organisation_id: "o1",
					workspaces: [{ excluded: true }],
				}).success,
				false,
				name,
			);
			assert.equal(
				update.safeParse({
					organisation_id: "o1",
					workspaces: [{ workspace_id: "w1" }],
				}).success,
				false,
				name,
			);
		}
		for (const name of [
			"list_input_guardrail_workspace_exclusions",
			"list_output_guardrail_workspace_exclusions",
		]) {
			assert.equal(schema(name).safeParse({}).success, false, name);
			assert.equal(
				schema(name).safeParse({ organisation_id: "o1" }).success,
				true,
				name,
			);
		}
	});

	it("keeps organisation default lists optional", () => {
		const { schema } = guardrailTools();
		const update = schema("update_organisation_defaults");
		assert.equal(update.safeParse({}).success, true);
		assert.equal(update.safeParse({ input_guardrails: ["a"] }).success, true);
		assert.equal(update.safeParse({ output_guardrails: ["b"] }).success, true);
	});

	it("bounds list_guardrails pagination", () => {
		const { schema } = guardrailTools();
		const list = schema("list_guardrails");
		assert.equal(list.safeParse({ page_size: 100 }).success, true);
		assert.equal(list.safeParse({ page_size: "100" }).success, true);
		assert.equal(list.safeParse({ page_size: 101 }).success, false);
		assert.equal(list.safeParse({ page_size: 0 }).success, false);
		assert.equal(list.safeParse({ current_page: -1 }).success, false);
	});

	it("rejects path-rewriting guardrail ids on every id-taking tool", () => {
		const { schema } = guardrailTools();
		for (const name of [
			"get_guardrail",
			"update_guardrail",
			"delete_guardrail",
			"list_guardrail_mcp_servers",
			"replace_guardrail_mcp_servers",
			"upsert_guardrail_mcp_server",
		]) {
			const extra =
				name === "replace_guardrail_mcp_servers"
					? { mcp_servers: {} }
					: name === "upsert_guardrail_mcp_server"
						? { mcp_server_id: "4fc595a8-15f9-4f1b-83cf-3f881873ad1d" }
						: {};
			assert.equal(
				schema(name).safeParse({ guardrail_id: "pg-slug", ...extra }).success,
				true,
				name,
			);
			for (const bad of ["", ".", ".."]) {
				assert.equal(
					schema(name).safeParse({ guardrail_id: bad, ...extra }).success,
					false,
					`${name} ${JSON.stringify(bad)}`,
				);
			}
		}
	});

	it("advertises the expected annotations on every annotated guardrail tool", () => {
		const { configs } = guardrailTools();
		const read = { readOnlyHint: true, destructiveHint: false };
		const write = { readOnlyHint: false, destructiveHint: true };
		const expected: Array<[string, Record<string, unknown>]> = [
			[
				"get_organisation_defaults",
				{ title: "Get Organisation Guardrail Defaults", ...read },
			],
			[
				"update_organisation_defaults",
				{
					title: "Update Organisation Guardrail Defaults",
					readOnlyHint: false,
				},
			],
			[
				"list_input_guardrail_workspace_exclusions",
				{ title: "List Input Guardrail Workspace Exclusions", ...read },
			],
			[
				"update_input_guardrail_workspace_exclusions",
				{ title: "Update Input Guardrail Workspace Exclusions", ...write },
			],
			[
				"list_output_guardrail_workspace_exclusions",
				{ title: "List Output Guardrail Workspace Exclusions", ...read },
			],
			[
				"update_output_guardrail_workspace_exclusions",
				{ title: "Update Output Guardrail Workspace Exclusions", ...write },
			],
			[
				"list_guardrail_mcp_servers",
				{ title: "List Guardrail MCP Servers", ...read },
			],
			[
				"replace_guardrail_mcp_servers",
				{ title: "Replace Guardrail MCP Servers", ...write },
			],
			[
				"upsert_guardrail_mcp_server",
				{ title: "Upsert Guardrail MCP Server", ...write },
			],
		];
		for (const [name, annotations] of expected) {
			assert.deepEqual(
				configs.get(name)?.annotations,
				{ ...annotations, idempotentHint: true, openWorldHint: true },
				name,
			);
		}
	});
});

describe("guardrail create validation and response guards", () => {
	const CHECK = { id: "default.pii" };
	const MUTATION = { id: "guardrail-1", slug: "pii-filter", version_id: "v2" };

	it("rejects an LLM guardrail missing checks or actions before the service runs", async () => {
		let calls = 0;
		const { tool } = guardrailTools({
			createGuardrail: async () => {
				calls += 1;
				return MUTATION;
			},
		});
		const create = tool("create_guardrail");
		const message = /checks and actions are required when target is llm/;

		for (const params of [
			{ name: "g" },
			{ name: "g", checks: [CHECK] },
			{ name: "g", actions: {} },
			{ name: "g", target: "llm" },
			{ name: "g", target: "llm", checks: [CHECK] },
			{ name: "g", target: "llm", actions: {} },
		]) {
			await assert.rejects(create(params), message, JSON.stringify(params));
		}
		assert.equal(calls, 0);
	});

	it("lets MCP-tool guardrails through with partial LLM fields and forwards every field", async () => {
		const seen: unknown[] = [];
		const { tool } = guardrailTools({
			createGuardrail: async (params: unknown) => {
				seen.push(params);
				return MUTATION;
			},
		});
		const create = tool("create_guardrail");

		await create({ name: "g", target: "mcp_tools", checks: [CHECK] });
		await create({ name: "g", target: "mcp_tools", actions: { deny: true } });
		const full = parseToolResult(
			await create({
				name: "PII filter",
				target: "llm",
				checks: [CHECK],
				actions: { deny: true },
				workspace_id: "w1",
				organisation_id: "o1",
			}),
		);

		assert.deepEqual(seen, [
			{
				name: "g",
				target: "mcp_tools",
				checks: [CHECK],
				actions: undefined,
				workspace_id: undefined,
				organisation_id: undefined,
			},
			{
				name: "g",
				target: "mcp_tools",
				checks: undefined,
				actions: { deny: true },
				workspace_id: undefined,
				organisation_id: undefined,
			},
			{
				name: "PII filter",
				target: "llm",
				checks: [CHECK],
				actions: { deny: true },
				workspace_id: "w1",
				organisation_id: "o1",
			},
		]);
		assert.deepEqual(full, {
			message: 'Successfully created guardrail "PII filter"',
			...MUTATION,
		});
	});

	it("returns exact update and delete responses and only sends supplied update fields", async () => {
		const updates: unknown[] = [];
		const { tool } = guardrailTools({
			updateGuardrail: async (id: string, params: unknown) => {
				updates.push([id, params]);
				return MUTATION;
			},
			deleteGuardrail: async () => ({ success: false }),
		});

		const updated = parseToolResult(
			await tool("update_guardrail")({ guardrail_id: "guard_old", name: "n" }),
		);
		await tool("update_guardrail")({
			guardrail_id: "pii-filter",
			checks: [CHECK],
		});
		await tool("update_guardrail")({
			guardrail_id: "pii-filter",
			actions: { deny: false },
		});
		const deleted = parseToolResult(
			await tool("delete_guardrail")({ guardrail_id: "pii-filter" }),
		);

		assert.deepEqual(updated, {
			message: 'Successfully updated guardrail "guard_old"',
			...MUTATION,
		});
		assert.deepEqual(updates, [
			["guard_old", { name: "n" }],
			["pii-filter", { checks: [CHECK] }],
			["pii-filter", { actions: { deny: false } }],
		]);
		assert.deepEqual(deleted, {
			message: 'Successfully deleted guardrail "pii-filter"',
			success: false,
		});
	});

	it("projects exactly the documented list and detail fields", async () => {
		const record = {
			...GUARDRAIL,
			name: "PII filter",
			updated_by: "user-2",
			internal: "hidden",
		};
		const { tool } = guardrailTools({
			listGuardrails: async () => ({ total: 7, data: [record] }),
			getGuardrail: async () => ({
				...record,
				checks: [CHECK],
				actions: { deny: true },
				mcp_server_mappings: [{ id: "m1" }],
			}),
		});

		const { internal: _hidden, ...visible } = record;
		const listed = parseToolResult(await tool("list_guardrails")({}));
		const detail = parseToolResult(
			await tool("get_guardrail")({ guardrail_id: "g" }),
		);

		assert.deepEqual(listed, { total: 7, guardrails: [visible] });
		assert.deepEqual(detail, {
			...visible,
			checks: [CHECK],
			actions: { deny: true },
			mcp_server_mappings: [{ id: "m1" }],
		});
	});
});

describe("guardrail MCP-server mapping validation guards", () => {
	const serverId = "4fc595a8-15f9-4f1b-83cf-3f881873ad1d";
	const capabilityId = "25a0ea52-e89f-43cd-8e15-267004cd1564";

	it("rejects invalid run_on, ids and capability ids without calling the service", async () => {
		let calls = 0;
		const { tool } = guardrailTools({
			replaceGuardrailMcpServerMappings: async () => {
				calls += 1;
				return {};
			},
			upsertGuardrailMcpServerMapping: async () => {
				calls += 1;
				return {};
			},
		});
		const replace = tool("replace_guardrail_mcp_servers");
		const upsert = tool("upsert_guardrail_mcp_server");

		for (const mcp_servers of [
			{ [serverId]: { run_on: [] } },
			{ [serverId]: { run_on: ["outputs"] } },
			{ [serverId]: { mcp_integration_capability_ids: ["not-a-uuid"] } },
			{ "not-a-uuid": {} },
		]) {
			await assert.rejects(replace({ guardrail_id: "g", mcp_servers }));
		}
		await assert.rejects(upsert({ guardrail_id: "g", mcp_server_id: "slug" }));
		await assert.rejects(
			upsert({ guardrail_id: "g", mcp_server_id: serverId, run_on: [] }),
		);
		await assert.rejects(
			upsert({
				guardrail_id: "g",
				mcp_server_id: serverId,
				mcp_integration_capability_ids: ["not-a-uuid"],
			}),
		);
		assert.equal(calls, 0);
	});

	it("forwards explicit run_on phases and an empty clear-all map", async () => {
		const seen: unknown[] = [];
		const { tool } = guardrailTools({
			replaceGuardrailMcpServerMappings: async (
				id: string,
				params: unknown,
			) => {
				seen.push(["replace", id, params]);
				return { changed: false };
			},
			upsertGuardrailMcpServerMapping: async (
				id: string,
				server: string,
				params: unknown,
			) => {
				seen.push(["upsert", id, server, params]);
				return { map_id: "m1" };
			},
		});

		await tool("replace_guardrail_mcp_servers")({
			guardrail_id: "g",
			mcp_servers: { [serverId]: { run_on: ["output"] } },
		});
		await tool("replace_guardrail_mcp_servers")({
			guardrail_id: "g",
			mcp_servers: {},
		});
		await tool("upsert_guardrail_mcp_server")({
			guardrail_id: "g",
			mcp_server_id: serverId,
			run_on: ["input"],
			mcp_integration_capability_ids: [capabilityId],
		});

		assert.deepEqual(seen, [
			["replace", "g", { mcp_servers: { [serverId]: { run_on: ["output"] } } }],
			["replace", "g", { mcp_servers: {} }],
			[
				"upsert",
				"g",
				serverId,
				{ run_on: ["input"], mcp_integration_capability_ids: [capabilityId] },
			],
		]);
	});
});

describe("remaining collection behavior", () => {
	it("deletes a collection and preserves the service success result", async () => {
		const calls: unknown[] = [];
		const callback = callbacksForDomain("collections", {
			collections: {
				deleteCollection: async (id: string) => {
					calls.push(id);
					return { success: true };
				},
			},
		}).get("delete_collection");
		assert.ok(callback);

		const payload = parseEnvelope(
			await callback({ collection_id: "collection-1" }),
		);
		assert.equal(payload.success, true);
		assert.match(String(payload.message), /collection-1/);
		assert.deepEqual(calls, ["collection-1"]);
	});
});

describe("remaining API key behavior", () => {
	it("deletes an API key and returns the revocation result", async () => {
		const calls: unknown[] = [];
		const callback = callbacksForDomain("keys", {
			keys: {
				deleteApiKey: async (id: string) => {
					calls.push(id);
					return { success: true };
				},
			},
		}).get("delete_api_key");
		assert.ok(callback);

		const payload = parseEnvelope(
			await callback({ id: "6ba7b810-9dad-11d1-80b4-00c04fd430c8" }),
		);
		assert.equal(payload.success, true);
		assert.match(String(payload.message), /6ba7b810/);
		assert.deepEqual(calls, ["6ba7b810-9dad-11d1-80b4-00c04fd430c8"]);
	});
});

const SECRET_REFERENCE = {
	id: "3c90c3cc-0d44-4b50-8888-8dd25736052a",
	organisation_id: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
	name: "Production OpenAI",
	slug: "production-openai",
	description: "Production key",
	manager_type: "aws_sm",
	secret_path: "production/openai",
	secret_key: "api-key",
	allow_all_workspaces: false,
	tags: { environment: "production" },
	status: "ACTIVE",
	created_by: "user-1",
	created_at: "2026-01-01T00:00:00.000Z",
	last_updated_at: "2026-01-02T00:00:00.000Z",
	object: "secret-reference",
};

describe("Secret Reference lifecycle and redaction", () => {
	it("creates a manager-matched reference with scoped workspace access", async () => {
		let received: unknown;
		const callback = callbacksForDomain("secret-references", {
			secretReferences: {
				createSecretReference: async (params: unknown) => {
					received = params;
					return {
						id: SECRET_REFERENCE.id,
						slug: SECRET_REFERENCE.slug,
						object: "secret-reference",
					};
				},
			},
		}).get("create_secret_reference");
		assert.ok(callback);

		const request = {
			organisation_id: SECRET_REFERENCE.organisation_id,
			name: SECRET_REFERENCE.name,
			slug: SECRET_REFERENCE.slug,
			description: SECRET_REFERENCE.description,
			manager_type: "aws_sm",
			auth_config: {
				aws_auth_type: "accessKey",
				aws_access_key_id: "AKIA-example",
				aws_secret_access_key: "secret",
				aws_region: "us-east-1",
			},
			secret_path: SECRET_REFERENCE.secret_path,
			secret_key: SECRET_REFERENCE.secret_key,
			allow_all_workspaces: false,
			allowed_workspaces: ["workspace-1"],
			tags: SECRET_REFERENCE.tags,
		};
		const payload = parseEnvelope(await callback(request));

		assert.equal(payload.id, SECRET_REFERENCE.id);
		assert.equal(payload.slug, SECRET_REFERENCE.slug);
		assert.deepEqual(received, request);
	});

	it("serializes list tags before querying and curates returned references", async () => {
		let received: unknown;
		const callback = callbacksForDomain("secret-references", {
			secretReferences: {
				listSecretReferences: async (params: unknown) => {
					received = params;
					return {
						object: "list",
						total: 1,
						data: [
							{
								...SECRET_REFERENCE,
								auth_config: { aws_secret_access_key: "must-not-leak" },
							},
						],
					};
				},
			},
		}).get("list_secret_references");
		assert.ok(callback);

		const payload = parseEnvelope(
			await callback({
				manager_type: "aws_sm",
				tags: SECRET_REFERENCE.tags,
				search: "OpenAI",
				current_page: 0,
				page_size: 20,
			}),
		);
		assert.deepEqual(received, {
			manager_type: "aws_sm",
			tags: JSON.stringify(SECRET_REFERENCE.tags),
			search: "OpenAI",
			current_page: 0,
			page_size: 20,
		});
		assert.equal(payload.total, 1);
		assert.equal(
			(payload.secret_references as Array<Record<string, unknown>>)[0]
				?.auth_config,
			undefined,
		);
	});

	it("recursively redacts sensitive authentication fields without rewriting arrays", async () => {
		const callback = callbacksForDomain("secret-references", {
			secretReferences: {
				getSecretReference: async () => ({
					...SECRET_REFERENCE,
					auth_config: {
						aws_auth_type: "accessKey",
						aws_region: "us-east-1",
						credentials: {
							access_key_id: "AKIA-example",
							secret_access_key: "secret",
							role: "runtime",
						},
						fallback_regions: ["us-east-1", "us-west-2"],
					},
				}),
			},
		}).get("get_secret_reference");
		assert.ok(callback);

		const payload = parseEnvelope(
			await callback({ id: SECRET_REFERENCE.slug }),
		);
		assert.deepEqual(payload.auth_config, {
			aws_auth_type: "accessKey",
			aws_region: "us-east-1",
			credentials: "[REDACTED]",
			fallback_regions: ["us-east-1", "us-west-2"],
		});
	});

	it("updates one authentication family and deletes the reference", async () => {
		const calls: unknown[] = [];
		const callbacks = callbacksForDomain("secret-references", {
			secretReferences: {
				updateSecretReference: async (id: string, params: unknown) => {
					calls.push(["update", id, params]);
					return { object: "secret-reference" };
				},
				deleteSecretReference: async (id: string) => {
					calls.push(["delete", id]);
					return { success: true };
				},
			},
		});
		const update = callbacks.get("update_secret_reference");
		const remove = callbacks.get("delete_secret_reference");
		assert.ok(update && remove);

		const updates = {
			description: null,
			auth_config: {
				aws_access_key_id: "AKIA-replacement",
				aws_secret_access_key: "replacement",
			},
			secret_path: "production/openai-v2",
			secret_key: null,
			allow_all_workspaces: false,
			allowed_workspaces: ["workspace-2"],
			tags: null,
		};
		const updated = parseEnvelope(
			await update({ id: SECRET_REFERENCE.slug, ...updates }),
		);
		const deleted = parseEnvelope(await remove({ id: SECRET_REFERENCE.slug }));

		assert.equal(updated.success, true);
		assert.equal(deleted.success, true);
		assert.deepEqual(calls, [
			["update", SECRET_REFERENCE.slug, updates],
			["delete", SECRET_REFERENCE.slug],
		]);
	});
});

describe("MCP integration Secret Reference authentication", () => {
	it("accepts headers auth supplied by a runtime Secret Reference mapping", async () => {
		let received: unknown;
		const callback = callbacksForDomain("mcp-integrations", {
			mcpIntegrations: {
				createMcpIntegration: async (params: unknown) => {
					received = params;
					return { id: "mcp-integration-1", slug: "search-mcp" };
				},
			},
		}).get("create_mcp_integration");
		assert.ok(callback);

		const secretMappings = [
			{
				target_field: "configurations.custom_headers",
				secret_reference_id: SECRET_REFERENCE.id,
				secret_key: "headers",
				value_format: "json",
			},
		];
		const payload = parseEnvelope(
			await callback({
				name: "Search MCP",
				slug: "search-mcp",
				description: "Search production data",
				url: "https://mcp.example.com",
				auth_type: "headers",
				transport: "http",
				workspace_id: "workspace-1",
				secret_mappings: secretMappings,
			}),
		);

		assert.equal(payload.id, "mcp-integration-1");
		assert.deepEqual(received, {
			name: "Search MCP",
			slug: "search-mcp",
			description: "Search production data",
			url: "https://mcp.example.com",
			auth_type: "headers",
			transport: "http",
			workspace_id: "workspace-1",
			secret_mappings: secretMappings,
		});
	});
});

describe("prompt history and dry-run edge cases", () => {
	it("formats version history entries returned with a prompt", async () => {
		const callback = callbacksForDomain("prompts", {
			prompts: {
				getPrompt: async () => ({
					id: "prompt-1",
					name: "Support Prompt",
					slug: "support-prompt",
					collection_id: "collection-1",
					created_at: "2026-01-01T00:00:00.000Z",
					last_updated_at: "2026-01-03T00:00:00.000Z",
					current_version: {
						id: "version-2",
						version_number: 2,
						version_description: "Current",
						model: "gpt-5",
						string: "Hello {{name}}",
						parameters: { name: "Ada" },
						template_metadata: { app: "support", env: "production" },
						tools: [],
						functions: [],
						created_at: "2026-01-02T00:00:00.000Z",
					},
				}),
				listPromptVersions: async () => [
					{
						id: "version-1",
						prompt_id: "prompt-1",
						prompt_template: "Initial",
						prompt_version: 1,
						prompt_description: "Initial",
						created_at: "2026-01-01T00:00:00.000Z",
						status: "archived",
						object: "prompt",
					},
					{
						id: "version-2",
						prompt_id: "prompt-1",
						prompt_template: "Current",
						prompt_version: 2,
						prompt_description: "Current",
						created_at: "2026-01-02T00:00:00.000Z",
						status: "active",
						object: "prompt",
					},
					{
						id: "version-3",
						prompt_id: "prompt-1",
						prompt_template: "Third",
						prompt_version: 3,
						created_at: "2026-01-03T00:00:00.000Z",
						status: "archived",
						object: "prompt",
					},
					{
						id: "version-4",
						prompt_id: "prompt-1",
						prompt_template: "Fourth",
						prompt_version: 4,
						created_at: "2026-01-04T00:00:00.000Z",
						status: "archived",
						object: "prompt",
					},
				],
			},
		}).get("get_prompt");
		assert.ok(callback);

		const payload = parseEnvelope(await callback({ prompt_id: "prompt-1" }));
		assert.equal(payload.version_count, 4);
		assert.deepEqual(payload.versions, [
			{
				id: "version-1",
				version_number: 1,
				description: "Initial",
				created_at: "2026-01-01T00:00:00.000Z",
			},
			{
				id: "version-2",
				version_number: 2,
				description: "Current",
				created_at: "2026-01-02T00:00:00.000Z",
			},
			{
				id: "version-3",
				version_number: 3,
				created_at: "2026-01-03T00:00:00.000Z",
			},
			{
				id: "version-4",
				version_number: 4,
				created_at: "2026-01-04T00:00:00.000Z",
			},
		]);
	});

	it("reports each supplied update field during a dry run", async () => {
		let updateCalled = false;
		const callback = callbacksForDomain("prompts", {
			prompts: {
				getPrompt: async () => ({
					id: "prompt-1",
					name: "Support Prompt",
					slug: "support-prompt",
					collection_id: "collection-1",
					created_at: "2026-01-01T00:00:00.000Z",
					last_updated_at: "2026-01-02T00:00:00.000Z",
					current_version: {
						id: "version-1",
						version_number: 1,
						string: "Old template",
						parameters: {},
						created_at: "2026-01-01T00:00:00.000Z",
					},
					versions: [],
					object: "prompt",
				}),
				updatePrompt: async () => {
					updateCalled = true;
					return {
						id: "prompt-1",
						slug: "support-prompt",
						prompt_version_id: "version-2",
						object: "prompt",
					};
				},
			},
		}).get("update_prompt");
		assert.ok(callback);

		const payload = parseEnvelope(
			await callback({
				prompt_id: "prompt-1",
				dry_run: true,
				name: "Support Prompt v2",
				messages: [
					{
						role: "user",
						content: [{ type: "text", text: "Hello {{name}}" }],
					},
				],
			}),
		);

		assert.deepEqual(payload.changes, ["name", "string"]);
		assert.equal(updateCalled, false);
	});
});

describe("integration workspace access edge cases", () => {
	it("builds per-workspace limits while leaving global access unchanged", async () => {
		let received: unknown;
		const callback = callbacksForDomain("integrations", {
			workspaces: {
				getWorkspace: async (id: string) => ({ id, slug: id }),
			},
			integrations: {
				listIntegrationWorkspaces: async () => ({ total: 0, data: [] }),
				updateIntegrationWorkspaces: async (slug: string, params: unknown) => {
					received = [slug, params];
					return { success: true };
				},
			},
		}).get("update_integration_workspaces");
		assert.ok(callback);

		const payload = parseEnvelope(
			await callback({
				slug: "openai-production",
				workspaces: [
					{
						id: "workspace-1",
						enabled: true,
						credit_limit: 200,
						alert_threshold: 75,
						rate_limit_rpm: 600,
						reset_usage: false,
						create_default_provider: true,
						default_provider_slug: "openai-workspace-1",
					},
				],
				override_existing_workspace_access: false,
				create_default_provider: false,
				default_provider_slug: "openai-default",
			}),
		);

		assert.equal(payload.success, true);
		assert.equal(payload.workspaces_updated, 1);
		assert.deepEqual(received, [
			"openai-production",
			{
				workspaces: [
					{
						id: "workspace-1",
						enabled: true,
						usage_limits: [
							{
								type: "cost",
								credit_limit: 200,
								alert_threshold: 75,
								periodic_reset: "monthly",
							},
						],
						rate_limits: [{ type: "requests", unit: "rpm", value: 600 }],
						reset_usage: false,
						create_default_provider: true,
						default_provider_slug: "openai-workspace-1",
					},
				],
				global_workspace_access: undefined,
				override_existing_workspace_access: false,
				create_default_provider: false,
				default_provider_slug: "openai-default",
			},
		]);
	});
});

describe("workspace detail edge cases", () => {
	it("formats null defaults and a member with only a first name", async () => {
		const callback = callbacksForDomain("workspaces", {
			workspaces: {
				getWorkspace: async () => ({
					id: "workspace-1",
					name: "Production",
					slug: "production",
					description: null,
					created_at: "2026-01-01T00:00:00.000Z",
					last_updated_at: "2026-01-02T00:00:00.000Z",
					defaults: null,
					users: [
						{
							id: "user-1",
							first_name: "Ada",
							last_name: "",
							org_role: "member",
							role: "manager",
							status: "active",
							created_at: "2026-01-01T00:00:00.000Z",
							last_updated_at: "2026-01-02T00:00:00.000Z",
							object: "workspace-user",
						},
					],
					object: "workspace",
				}),
			},
		}).get("get_workspace");
		assert.ok(callback);

		const payload = parseEnvelope(
			await callback({ workspace_id: "workspace-1" }),
		);
		assert.equal(payload.defaults, null);
		assert.deepEqual(payload.users, [
			{
				id: "user-1",
				name: "Ada",
				organization_role: "member",
				workspace_role: "manager",
				status: "active",
				created_at: "2026-01-01T00:00:00.000Z",
				last_updated_at: "2026-01-02T00:00:00.000Z",
			},
		]);
	});
});

// Seeded corpus for credential masking in tool output (roadmap FZ4). Shapes
// the upstream contracts allow: integration `configurations` is an open record
// (IntegrationConfigurations has an index signature) that holds nested arrays
// of objects (azure_deployment_config) and `custom_headers` as a string record;
// a secret reference's `auth_config` is `z.record(z.string(), z.unknown())`.
// Masking is defense in depth, so the corpus also feeds shapes the spec does
// not name (camelCase and kebab-case keys, custom_headers as a JSON string or
// a list of {key, value} pairs, credentials inside arrays of objects). Every
// credential-named value carries a unique sentinel that must never reach the
// serialized output; non-secret fields must pass through unchanged.
const MASKING_SEED = 0x0f24_5eed;
const MASKING_CORPUS_SIZE = 3000;
const MASKED = "[REDACTED]";

function maskingRng(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const CREDENTIAL_WORDS: readonly (readonly string[])[] = [
	["x", "api", "key"],
	["api", "key"],
	["aws", "secret", "access", "key"],
	["aws", "access", "key", "id"],
	["client", "secret"],
	["password"],
	["token"],
	["access", "token"],
	["refresh", "token"],
	["session", "token"],
	["id", "token"],
	["private", "key"],
	["authorization"],
	["passphrase"],
	["service", "account", "json"],
	["credentials"],
	["bearer", "token"],
];
const CREDENTIAL_PREFIXES: readonly (readonly string[])[] = [
	[],
	[],
	["oauth"],
	["azure", "entra"],
	["vault"],
	["my"],
];
const CREDENTIAL_SUFFIXES: readonly (readonly string[])[] = [
	[],
	[],
	[],
	["value"],
	["v2"],
];
const SAFE_SCALAR_KEYS = [
	"id",
	"name",
	"slug",
	"aws_region",
	"vertex_region",
	"custom_host",
	"oauth_token_endpoint",
	"azure_foundry_url",
	"provider_auth_type",
	"is_default",
	"secret_reference_id",
	"description",
];
const SAFE_NUMERIC_KEYS = [
	"max_tokens",
	"maxTokens",
	"token_limit",
	"tokens_per_minute",
	"token_count",
	"rate_limit_tokens",
	"TokenBudget",
	"min-tokens",
];
const SAFE_CONTAINER_KEYS = [
	"azure_deployment_config",
	"models",
	"fallback_regions",
	"extra",
	"settings",
];

type Style = "snake" | "camel" | "pascal" | "kebab" | "upper" | "upper-kebab";
const STYLES: readonly Style[] = [
	"snake",
	"camel",
	"pascal",
	"kebab",
	"upper",
	"upper-kebab",
];

function styleKey(words: readonly string[], style: Style): string {
	const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
	switch (style) {
		case "snake":
			return words.join("_");
		case "kebab":
			return words.join("-");
		case "upper":
			return words.join("_").toUpperCase();
		case "upper-kebab":
			return words.join("-").toUpperCase();
		case "pascal":
			return words.map(cap).join("");
		case "camel":
			return words.map((w, i) => (i === 0 ? w : cap(w))).join("");
	}
}

type Generated = { input: unknown; expected: unknown };

function generateMaskingCase(rng: () => number, sentinels: string[]) {
	const pick = <T>(items: readonly T[]): T =>
		items[Math.floor(rng() * items.length)] as T;
	const sentinel = () => {
		const value = `SENTINEL-${sentinels.length}-${Math.floor(rng() * 0xffffff).toString(16)}`;
		sentinels.push(value);
		return value;
	};

	const credentialKey = () =>
		styleKey(
			[
				...pick(CREDENTIAL_PREFIXES),
				...pick(CREDENTIAL_WORDS),
				...pick(CREDENTIAL_SUFFIXES),
			],
			pick(STYLES),
		);

	const credentialValue = (): Generated => {
		const roll = rng();
		if (roll < 0.6) return { input: sentinel(), expected: MASKED };
		if (roll < 0.65) return { input: null, expected: null };
		if (roll < 0.7) return { input: "", expected: "" };
		if (roll < 0.8) return { input: 12345, expected: MASKED };
		if (roll < 0.85) return { input: true, expected: MASKED };
		if (roll < 0.93) {
			return {
				input: { inner: sentinel(), list: [sentinel()] },
				expected: MASKED,
			};
		}
		return { input: [sentinel(), { v: sentinel() }], expected: MASKED };
	};

	const safeScalar = (): unknown => {
		const roll = rng();
		if (roll < 0.5) return `safe-${Math.floor(rng() * 1e6)}`;
		if (roll < 0.65) return Math.floor(rng() * 1e6);
		if (roll < 0.8) return rng() < 0.5;
		return null;
	};

	const customHeaders = (): Generated => {
		const name = pick(["Authorization", "x-api-key", "X-Custom", "cookie"]);
		const shape = Math.floor(rng() * 4);
		if (shape === 0) {
			return { input: { [name]: sentinel() }, expected: { [name]: MASKED } };
		}
		if (shape === 3) {
			// Inside a header map every leaf is masked, null and empty included.
			return {
				input: { [name]: null, empty: "" },
				expected: { [name]: MASKED, empty: MASKED },
			};
		}
		if (shape === 1) {
			return {
				input: JSON.stringify({ [name]: sentinel() }),
				expected: MASKED,
			};
		}
		return {
			input: [{ key: name, value: sentinel() }],
			expected: [{ key: MASKED, value: MASKED }],
		};
	};

	const generateObject = (depth: number): Generated => {
		const input: Record<string, unknown> = {};
		const expected: Record<string, unknown> = {};
		const count = 2 + Math.floor(rng() * 5);
		for (let i = 0; i < count; i++) {
			const roll = rng();
			if (roll < 0.4) {
				const key = credentialKey();
				if (key in input) continue;
				const value = credentialValue();
				input[key] = value.input;
				expected[key] = value.expected;
			} else if (roll < 0.6) {
				const key = pick(SAFE_SCALAR_KEYS);
				if (key in input) continue;
				const value = safeScalar();
				input[key] = value;
				expected[key] = value;
			} else if (roll < 0.64) {
				const key = pick(SAFE_NUMERIC_KEYS);
				if (key in input) continue;
				const value = Math.floor(rng() * 1e6);
				input[key] = value;
				expected[key] = value;
			} else if (roll < 0.68) {
				const key = pick(["custom_headers"]);
				if (key in input) continue;
				const value = customHeaders();
				input[key] = value.input;
				expected[key] = value.expected;
			} else if (depth > 0 && roll < 0.86) {
				const key = pick(SAFE_CONTAINER_KEYS);
				if (key in input) continue;
				const child = generateObject(depth - 1);
				input[key] = child.input;
				expected[key] = child.expected;
			} else if (depth > 0) {
				const key = pick(SAFE_CONTAINER_KEYS);
				if (key in input) continue;
				const size = 1 + Math.floor(rng() * 3);
				const children = Array.from({ length: size }, () =>
					generateObject(depth - 1),
				);
				input[key] = children.map((child) => child.input);
				expected[key] = children.map((child) => child.expected);
			}
		}
		return { input, expected };
	};

	return generateObject(Math.floor(rng() * 5));
}

describe("credential masking corpus", () => {
	it("masks every credential-named value and passes the rest through", async () => {
		const rng = maskingRng(MASKING_SEED);
		let currentConfig: unknown;
		const integrations = callbacksForDomain("integrations", {
			integrations: {
				getIntegration: async () => ({
					id: "int_1",
					name: "Corpus",
					slug: "corpus",
					ai_provider_id: "openai",
					status: "active",
					organisation_id: "org_1",
					configurations: currentConfig,
				}),
			},
		}).get("get_integration");
		const secretRefs = callbacksForDomain("secret-references", {
			secretReferences: {
				getSecretReference: async () => ({
					...SECRET_REFERENCE,
					auth_config: currentConfig,
				}),
			},
		}).get("get_secret_reference");
		assert.ok(integrations && secretRefs);

		let sentinelCount = 0;
		for (let i = 0; i < MASKING_CORPUS_SIZE; i++) {
			const sentinels: string[] = [];
			const { input, expected } = generateMaskingCase(rng, sentinels);
			sentinelCount += sentinels.length;
			currentConfig = input;

			const integration = parseEnvelope(await integrations({ slug: "corpus" }));
			const reference = parseEnvelope(
				await secretRefs({ id: SECRET_REFERENCE.slug }),
			);
			for (const [label, output, masked] of [
				["integration", integration.configurations, integration],
				["secret reference", reference.auth_config, reference],
			] as const) {
				const serialized = JSON.stringify(masked);
				for (const sentinel of sentinels) {
					assert.ok(
						!serialized.includes(sentinel),
						`case ${i}: ${label} leaked ${sentinel}\ninput: ${JSON.stringify(input)}\noutput: ${JSON.stringify(output)}`,
					);
				}
				assert.deepEqual(
					output,
					expected,
					`case ${i}: ${label} output differs\ninput: ${JSON.stringify(input)}`,
				);
			}
		}
		assert.ok(sentinelCount > MASKING_CORPUS_SIZE, "corpus must carry secrets");
	});
});

describe("integrations tool guard corpus", () => {
	function integrationsWith(service: Record<string, unknown>) {
		return callbacksForDomain("integrations", { integrations: service });
	}

	it("sends tags to list_integrations only when supplied", async () => {
		const received: unknown[] = [];
		const callback = integrationsWith({
			listIntegrations: async (params: unknown) => {
				received.push(params);
				return { total: 0, data: [] };
			},
		}).get("list_integrations");
		assert.ok(callback);

		await callback({ current_page: 1, page_size: 10 });
		await callback({ current_page: 1, page_size: 10, tags: { team: "ml" } });

		assert.deepEqual(received, [
			{
				current_page: 1,
				page_size: 10,
				workspace_id: undefined,
				type: undefined,
			},
			{
				current_page: 1,
				page_size: 10,
				workspace_id: undefined,
				type: undefined,
				tags: { team: "ml" },
			},
		]);
		assert.equal(Object.hasOwn(received[0] as object, "tags"), false);
	});

	it("maps every flat provider field into configurations on create and update", async () => {
		const received: unknown[] = [];
		const callbacks = integrationsWith({
			createIntegration: async (params: unknown) => {
				received.push(["create", params]);
				return { id: "int-1", slug: "int-slug" };
			},
			updateIntegration: async (slug: string, params: unknown) => {
				received.push(["update", slug, params]);
				return { success: false };
			},
		});
		const create = callbacks.get("create_integration");
		const update = callbacks.get("update_integration");
		assert.ok(create && update);

		const flat = {
			api_version: "2024-02-01",
			resource_name: "res",
			deployment_name: "dep",
			aws_region: "us-east-1",
			aws_access_key_id: "AKIA-ID",
			aws_secret_access_key: "aws-secret-value",
			vertex_project_id: "project-1",
			vertex_region: "us-central1",
			custom_host: "https://llm.example.com",
		};
		const created = parseEnvelope(
			await create({ name: "Prod", ai_provider_id: "openai", ...flat }),
		);
		const updated = parseEnvelope(await update({ slug: "prod", ...flat }));

		assert.equal(created.id, "int-1");
		assert.equal(created.slug, "int-slug");
		assert.equal(created.message, 'Successfully created integration "Prod"');
		assert.equal(updated.success, false);
		assert.equal(updated.message, 'Successfully updated integration "prod"');
		const [createCall, updateCall] = received as [
			[string, { configurations: unknown }],
			[string, string, { configurations: unknown }],
		];
		assert.deepEqual(createCall[1].configurations, flat);
		assert.deepEqual(updateCall[2].configurations, flat);
	});

	it("reports the delete result and slug from delete_integration", async () => {
		const callback = integrationsWith({
			deleteIntegration: async () => ({ success: false }),
		}).get("delete_integration");
		assert.ok(callback);

		const payload = parseEnvelope(await callback({ slug: "old-openai" }));

		assert.equal(payload.success, false);
		assert.equal(
			payload.message,
			'Successfully deleted integration "old-openai"',
		);
	});

	it("falls back to legacy model fields when the current ones are absent", async () => {
		const callback = integrationsWith({
			listIntegrationModels: async () => ({
				total: 2,
				data: [
					{
						id: "m1",
						model_id: "legacy-id",
						model_name: "Legacy",
						custom: true,
					},
					{
						id: "m2",
						slug: "new",
						name: "New",
						is_custom: false,
						custom: true,
					},
				],
			}),
		}).get("list_integration_models");
		assert.ok(callback);

		const payload = parseEnvelope(
			await callback({ slug: "openai", current_page: 0, page_size: 10 }),
		);
		const models = payload.models as Array<Record<string, unknown>>;

		assert.equal(models[0]?.slug, "legacy-id");
		assert.equal(models[0]?.name, "Legacy");
		assert.equal(models[0]?.is_custom, true);
		assert.equal(models[1]?.slug, "new");
		assert.equal(models[1]?.name, "New");
		assert.equal(models[1]?.is_custom, false);
	});

	it("requires global_workspace_access_enabled whenever a global limit is set", async () => {
		let calls = 0;
		const callback = integrationsWith({
			getIntegration: async () => ({}),
			updateIntegrationWorkspaces: async () => {
				calls++;
				return { success: true };
			},
		}).get("update_integration_workspaces");
		assert.ok(callback);

		for (const limit of [
			{ global_credit_limit: 100 },
			{ global_alert_threshold: 50 },
			{ global_rate_limit_rpm: 10 },
		]) {
			const rejected = (await callback({
				slug: "openai",
				workspaces: [],
				...limit,
			})) as { isError?: boolean; content: Array<{ text: string }> };
			assert.equal(rejected.isError, true);
			assert.match(
				rejected.content[0]?.text ?? "",
				/global_workspace_access_enabled is required when setting global limits/,
			);
		}
		assert.equal(calls, 0);

		const accepted = parseEnvelope(
			await callback({
				slug: "openai",
				workspaces: [],
				global_workspace_access_enabled: false,
				global_credit_limit: 100,
			}),
		);
		assert.equal(accepted.success, true);
		assert.equal(calls, 1);
	});

	it("builds global usage limits from either credit limit or alert threshold alone", async () => {
		const received: Array<{ global_workspace_access?: unknown }> = [];
		const callback = integrationsWith({
			getIntegration: async () => ({}),
			updateIntegrationWorkspaces: async (
				_slug: string,
				params: { global_workspace_access?: unknown },
			) => {
				received.push(params);
				return { success: false };
			},
		}).get("update_integration_workspaces");
		assert.ok(callback);

		const base = {
			slug: "openai",
			global_workspace_access_enabled: false,
			workspaces: [{ id: "ws-off", enabled: false }],
		};
		const creditOnly = parseEnvelope(
			await callback({ ...base, global_credit_limit: 50 }),
		);
		await callback({ ...base, global_alert_threshold: 0 });
		await callback({ ...base, global_rate_limit_rpm: 5 });

		assert.equal(creditOnly.success, false);
		assert.equal(
			creditOnly.message,
			'Successfully updated workspace access for integration "openai"',
		);
		assert.deepEqual(received[0]?.global_workspace_access, {
			enabled: false,
			usage_limits: [
				{ type: "cost", credit_limit: 50, alert_threshold: undefined },
			],
			rate_limits: undefined,
		});
		assert.deepEqual(received[1]?.global_workspace_access, {
			enabled: false,
			usage_limits: [
				{ type: "cost", credit_limit: undefined, alert_threshold: 0 },
			],
			rate_limits: undefined,
		});
		assert.deepEqual(received[2]?.global_workspace_access, {
			enabled: false,
			usage_limits: undefined,
			rate_limits: [{ type: "requests", unit: "rpm", value: 5 }],
		});
		const sent = received[0] as unknown as {
			workspaces: Array<{ id: string; enabled: boolean }>;
		};
		assert.equal(sent.workspaces[0]?.id, "ws-off");
		assert.equal(sent.workspaces[0]?.enabled, false);
	});

	it("passes every curated field through the list and detail tools", async () => {
		const callbacks = integrationsWith({
			listIntegrations: async () => ({
				total: 7,
				data: [
					{
						id: "i1",
						name: "Prod",
						slug: "prod",
						ai_provider_id: "openai",
						status: "active",
						description: "d",
						organisation_id: "o1",
						created_at: "c",
						last_updated_at: "u",
						masked_key: "must-not-appear",
					},
				],
			}),
			listIntegrationModels: async () => ({
				total: 5,
				data: [
					{
						id: "m1",
						slug: "gpt",
						name: "GPT",
						enabled: true,
						is_custom: true,
						is_finetune: true,
						base_model_slug: "base",
						configurations: { custom_host: "https://h.example.com" },
						pricing_config: { type: "static" },
						created_at: "c",
						last_updated_at: "u",
					},
				],
			}),
			listIntegrationWorkspaces: async () => ({
				total: 4,
				data: [
					{
						id: "w1",
						workspace_id: "wid",
						workspace_name: "WS",
						enabled: false,
						usage_limits: [{ credit_limit: 1 }],
						rate_limits: [{ value: 2 }],
						created_at: "c",
						last_updated_at: "u",
					},
				],
			}),
			getIntegration: async () => ({
				id: "i1",
				name: "Prod",
				slug: "prod",
				ai_provider_id: "openai",
				status: "active",
				description: "d",
				organisation_id: "o1",
				masked_key: "sk-...abcd",
				configurations: { aws_region: "us-east-1" },
				global_workspace_access_settings: { enabled: true },
				allow_all_models: false,
				workspace_count: 9,
				secret_mappings: [{ target_field: "key", secret_reference_id: "s1" }],
				pricing_adjustments: { multiplier: { default: 0.8 } },
				created_at: "c",
				last_updated_at: "u",
			}),
		});
		const call = async (name: string, params: Record<string, unknown>) => {
			const callback = callbacks.get(name);
			assert.ok(callback, name);
			return parseEnvelope(await callback(params));
		};

		assert.deepEqual(
			await call("list_integrations", { current_page: 0, page_size: 5 }),
			{
				total: 7,
				integrations: [
					{
						id: "i1",
						name: "Prod",
						slug: "prod",
						ai_provider_id: "openai",
						status: "active",
						description: "d",
						organisation_id: "o1",
						created_at: "c",
						last_updated_at: "u",
					},
				],
			},
		);
		assert.deepEqual(
			await call("list_integration_models", {
				slug: "prod",
				current_page: 0,
				page_size: 5,
			}),
			{
				total: 5,
				integration_slug: "prod",
				models: [
					{
						id: "m1",
						slug: "gpt",
						name: "GPT",
						enabled: true,
						is_custom: true,
						is_finetune: true,
						base_model_slug: "base",
						configurations: { custom_host: "https://h.example.com" },
						pricing_config: { type: "static" },
						created_at: "c",
						last_updated_at: "u",
					},
				],
			},
		);
		assert.deepEqual(
			await call("list_integration_workspaces", {
				slug: "prod",
				current_page: 0,
				page_size: 5,
			}),
			{
				total: 4,
				integration_slug: "prod",
				workspaces: [
					{
						id: "w1",
						workspace_id: "wid",
						workspace_name: "WS",
						enabled: false,
						usage_limits: [{ credit_limit: 1 }],
						rate_limits: [{ value: 2 }],
						created_at: "c",
						last_updated_at: "u",
					},
				],
			},
		);
		assert.deepEqual(await call("get_integration", { slug: "prod" }), {
			id: "i1",
			name: "Prod",
			slug: "prod",
			ai_provider_id: "openai",
			status: "active",
			description: "d",
			organisation_id: "o1",
			masked_key: "sk-...abcd",
			configurations: { aws_region: "us-east-1" },
			global_workspace_access_settings: { enabled: true },
			allow_all_models: false,
			workspace_count: 9,
			secret_mappings: [{ target_field: "key", secret_reference_id: "s1" }],
			pricing_adjustments: { multiplier: { default: 0.8 } },
			created_at: "c",
			last_updated_at: "u",
		});
	});

	it("reports success, count and slugs from the model mutation tools", async () => {
		const calls: unknown[] = [];
		const callbacks = integrationsWith({
			updateIntegrationModels: async (slug: string, params: unknown) => {
				calls.push(["update-models", slug, params]);
				return { success: false };
			},
			deleteIntegrationModel: async (slug: string, modelSlug: string) => {
				calls.push(["delete-model", slug, modelSlug]);
				return { success: false };
			},
		});
		const updateModels = callbacks.get("update_integration_models");
		const deleteModel = callbacks.get("delete_integration_model");
		assert.ok(updateModels && deleteModel);

		const updated = parseEnvelope(
			await updateModels({
				slug: "prod",
				allow_all_models: false,
				models: [
					{ slug: "a", enabled: true },
					{ slug: "b", enabled: false },
				],
			}),
		);
		const deleted = parseEnvelope(
			await deleteModel({ slug: "prod", model_slug: "custom-a" }),
		);

		assert.deepEqual(updated, {
			message: 'Successfully updated models for integration "prod"',
			success: false,
			models_updated: 2,
		});
		assert.deepEqual(deleted, {
			message: 'Successfully deleted model "custom-a" from integration "prod"',
			success: false,
		});
		assert.deepEqual(calls, [
			[
				"update-models",
				"prod",
				{
					models: [
						{ slug: "a", enabled: true },
						{ slug: "b", enabled: false },
					],
					allow_all_models: false,
				},
			],
			["delete-model", "prod", "custom-a"],
		]);
	});
});
