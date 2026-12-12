import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { registerPromptsTools } from "../src/tools/prompts.tools.js";
import {
	type CapturedToolCallback,
	parseToolResult,
	registerToolCallbacks,
} from "./helpers/tool-registry.js";

function promptCallbacks(
	prompts: Record<string, unknown>,
): Map<string, CapturedToolCallback> {
	return registerToolCallbacks((server) => {
		registerPromptsTools(server as never, { prompts } as never);
	});
}

function promptTool(
	prompts: Record<string, unknown>,
	name: string,
): CapturedToolCallback {
	const callback = promptCallbacks(prompts).get(name);
	assert.ok(callback, `expected ${name} to be registered`);
	return callback;
}

function promptInputSchema(name: string): z.ZodObject {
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
		registerPromptsTools(server as never, { prompts: {} } as never);
	});
	assert.ok(schema, `expected ${name} input schema`);
	return z.object(schema);
}

const MESSAGES = [
	{ role: "system", content: [{ type: "text", text: "From messages" }] },
];
const MESSAGES_JSON = JSON.stringify(MESSAGES);

const BASE_CREATE = {
	name: "Support Prompt",
	collection_id: "collection-1",
	string: "Hello",
	parameters: {},
	virtual_key: "vk-support",
};

const BASE_MIGRATE = {
	name: "Support Prompt",
	app: "support",
	env: "prod",
	collection_id: "collection-1",
	parameters: {},
	virtual_key: "vk-support",
};

function getPromptStub(
	currentVersion: Record<string, unknown> | undefined,
	versions: Array<Record<string, unknown>> = [],
): Record<string, unknown> {
	return {
		getPrompt: async () => ({
			id: "prompt-1",
			name: "Support Prompt",
			slug: "support-prompt",
			collection_id: "collection-1",
			created_at: "2026-01-01T00:00:00.000Z",
			last_updated_at: "2026-01-02T00:00:00.000Z",
			current_version: currentVersion,
		}),
		listPromptVersions: async () => versions,
	};
}

describe("create_prompt model identifier guard", () => {
	it("accepts ai_model_id as the only model identifier", async () => {
		let received: Record<string, unknown> | undefined;
		const callback = promptTool(
			{
				createPrompt: async (payload: Record<string, unknown>) => {
					received = payload;
					return { id: "p", slug: "s", version_id: "v" };
				},
			},
			"create_prompt",
		);
		await callback({ ...BASE_CREATE, ai_model_id: "ai-model-1" });
		assert.equal(received?.ai_model_id, "ai-model-1");
		assert.equal("model" in (received ?? {}), false);
	});

	it("accepts finetune_id as the only model identifier", async () => {
		let received: Record<string, unknown> | undefined;
		const callback = promptTool(
			{
				createPrompt: async (payload: Record<string, unknown>) => {
					received = payload;
					return { id: "p", slug: "s", version_id: "v" };
				},
			},
			"create_prompt",
		);
		await callback({ ...BASE_CREATE, finetune_id: "ft-1" });
		assert.equal(received?.finetune_id, "ft-1");
	});

	it("rejects a create with no model identifier at all", async () => {
		const callback = promptTool({}, "create_prompt");
		await assert.rejects(callback({ ...BASE_CREATE }), /At least one of model/);
	});
});

describe("template string normalization", () => {
	it("prefers string over messages when both are supplied on create", async () => {
		let received: Record<string, unknown> | undefined;
		const callback = promptTool(
			{
				createPrompt: async (payload: Record<string, unknown>) => {
					received = payload;
					return { id: "p", slug: "s", version_id: "v" };
				},
			},
			"create_prompt",
		);
		await callback({
			...BASE_CREATE,
			model: "gpt-4.1",
			string: "Plain wins",
			messages: MESSAGES,
		});
		assert.equal(received?.string, "Plain wins");
	});

	it("prefers string over messages when both are supplied on migrate", async () => {
		let received: Record<string, unknown> | undefined;
		const callback = promptTool(
			{
				migratePrompt: async (payload: Record<string, unknown>) => {
					received = payload;
					return { action: "created", dry_run: false, message: "ok" };
				},
			},
			"migrate_prompt",
		);
		await callback({
			...BASE_MIGRATE,
			string: "Plain wins",
			messages: MESSAGES,
		});
		assert.equal(received?.string, "Plain wins");
	});

	it("serializes messages when string is absent on update", async () => {
		let received: Record<string, unknown> | undefined;
		const callback = promptTool(
			{
				updatePrompt: async (_id: string, payload: Record<string, unknown>) => {
					received = payload;
					return { id: "p", slug: "s", prompt_version_id: "v2" };
				},
			},
			"update_prompt",
		);
		await callback({ prompt_id: "prompt-1", messages: MESSAGES });
		assert.equal(received?.string, MESSAGES_JSON);
	});

	it("prefers string over messages on update", async () => {
		let received: Record<string, unknown> | undefined;
		const callback = promptTool(
			{
				updatePrompt: async (_id: string, payload: Record<string, unknown>) => {
					received = payload;
					return { id: "p", slug: "s", prompt_version_id: "v2" };
				},
			},
			"update_prompt",
		);
		await callback({
			prompt_id: "prompt-1",
			string: "Plain wins",
			messages: MESSAGES,
		});
		assert.equal(received?.string, "Plain wins");
	});

	it("sends no template string when an update has neither string nor messages", async () => {
		let received: Record<string, unknown> | undefined;
		const callback = promptTool(
			{
				updatePrompt: async (_id: string, payload: Record<string, unknown>) => {
					received = payload;
					return { id: "p", slug: "s", prompt_version_id: "v2" };
				},
			},
			"update_prompt",
		);
		await callback({ prompt_id: "prompt-1", name: "Renamed" });
		assert.deepEqual(received, { name: "Renamed" });
	});

	it("rejects a migrate with neither string nor messages", async () => {
		const callback = promptTool({}, "migrate_prompt");
		await assert.rejects(
			callback({ ...BASE_MIGRATE }),
			/Provide either string or messages/,
		);
	});
});

describe("update_prompt dry-run and execution switch", () => {
	const dryRunStub = {
		getPrompt: async () => ({
			name: "Support Prompt",
			current_version: { version_number: 3 },
		}),
	};

	it("performs the update when dry_run is explicitly false", async () => {
		let updateCalled = false;
		const callback = promptTool(
			{
				...dryRunStub,
				updatePrompt: async () => {
					updateCalled = true;
					return { id: "p", slug: "s", prompt_version_id: "v2" };
				},
			},
			"update_prompt",
		);
		const payload = parseToolResult(
			await callback({
				prompt_id: "prompt-1",
				name: "Renamed",
				dry_run: false,
			}),
		);
		assert.equal(updateCalled, true);
		assert.equal(payload.dry_run, undefined);
		assert.equal(payload.new_version_id, "v2");
	});

	it("lists only supplied fields and reports the current version number", async () => {
		const callback = promptTool(dryRunStub, "update_prompt");
		const payload = parseToolResult(
			await callback({ prompt_id: "prompt-1", name: "Renamed", dry_run: true }),
		);
		assert.deepEqual(payload.changes, ["name"]);
		assert.equal(payload.current_version, 3);
	});

	it("lists string once when both string and messages are supplied", async () => {
		const callback = promptTool(dryRunStub, "update_prompt");
		const payload = parseToolResult(
			await callback({
				prompt_id: "prompt-1",
				string: "Plain",
				messages: MESSAGES,
				dry_run: true,
			}),
		);
		assert.deepEqual(payload.changes, ["string"]);
	});

	it("reports a null current version when the prompt has none", async () => {
		const callback = promptTool(
			{ getPrompt: async () => ({ name: "Empty Prompt" }) },
			"update_prompt",
		);
		const payload = parseToolResult(
			await callback({ prompt_id: "prompt-1", name: "x", dry_run: true }),
		);
		assert.equal(payload.current_version, null);
	});
});

describe("create_prompt dry-run switch", () => {
	it("creates the prompt when dry_run is explicitly false", async () => {
		let createCalled = false;
		const callback = promptTool(
			{
				createPrompt: async () => {
					createCalled = true;
					return { id: "p", slug: "s", version_id: "v" };
				},
			},
			"create_prompt",
		);
		const payload = parseToolResult(
			await callback({ ...BASE_CREATE, model: "gpt-4.1", dry_run: false }),
		);
		assert.equal(createCalled, true);
		assert.equal(payload.dry_run, undefined);
		assert.equal(payload.id, "p");
	});
});

describe("list_prompts pagination guards", () => {
	function promptRow(id: string): Record<string, unknown> {
		return {
			id,
			name: id,
			slug: id,
			collection_id: "collection-1",
			model: "gpt-4.1",
			status: "active",
			created_at: "2026-01-01T00:00:00.000Z",
			last_updated_at: "2026-01-02T00:00:00.000Z",
		};
	}

	function listPrompts(
		response: { total: number; data: Array<Record<string, unknown>> },
		onParams?: (params: Record<string, unknown>) => void,
	): CapturedToolCallback {
		return promptTool(
			{
				listPrompts: async (params: Record<string, unknown>) => {
					onParams?.(params);
					return response;
				},
			},
			"list_prompts",
		);
	}

	it("does not invent a page when no paging params are given", async () => {
		let forwarded: Record<string, unknown> | undefined;
		const callback = listPrompts(
			{ total: 10, data: [promptRow("a"), promptRow("b")] },
			(params) => {
				forwarded = params;
			},
		);
		const payload = parseToolResult(await callback({}));
		assert.deepEqual(forwarded, {});
		assert.equal(payload.current_page, 0);
		assert.equal(payload.page_size, 2);
		assert.equal(payload.returned_count, 2);
		assert.equal(payload.has_more, false);
		assert.equal(payload.next_offset, null);
		assert.equal(payload.next_page, null);
	});

	it("has no next page when the next offset equals the total", async () => {
		const callback = listPrompts({
			total: 4,
			data: [promptRow("c"), promptRow("d")],
		});
		const payload = parseToolResult(
			await callback({ current_page: 1, page_size: 2 }),
		);
		assert.equal(payload.has_more, false);
		assert.equal(payload.next_offset, null);
		assert.equal(payload.next_page, null);
	});

	it("reports a next page when the next offset is below the total", async () => {
		const callback = listPrompts({
			total: 5,
			data: [promptRow("c"), promptRow("d")],
		});
		const payload = parseToolResult(
			await callback({ current_page: 1, page_size: 2 }),
		);
		assert.equal(payload.has_more, true);
		assert.equal(payload.next_offset, 4);
		assert.equal(payload.next_page, 2);
	});

	it("has no next page for an empty page past the end", async () => {
		const callback = listPrompts({ total: 100, data: [] });
		const payload = parseToolResult(
			await callback({ current_page: 5, page_size: 10 }),
		);
		assert.equal(payload.returned_count, 0);
		assert.equal(payload.has_more, false);
		assert.equal(payload.next_page, null);
	});
});

describe("get_prompt template and capability flags", () => {
	it("returns an empty template when the version has no string", async () => {
		const callback = promptTool(getPromptStub({ id: "v1" }), "get_prompt");
		const payload = parseToolResult(await callback({ prompt_id: "prompt-1" }));
		const version = payload.current_version as Record<string, unknown>;
		assert.equal(version.template, "");
		assert.equal(version.template_format, "plain string");
	});

	it("detects a messages array behind leading whitespace", async () => {
		const callback = promptTool(
			getPromptStub({ id: "v1", string: `  \n${MESSAGES_JSON}` }),
			"get_prompt",
		);
		const payload = parseToolResult(await callback({ prompt_id: "prompt-1" }));
		const version = payload.current_version as Record<string, unknown>;
		assert.equal(
			version.template_format,
			"multi-message (JSON messages array)",
		);
	});

	it("reports no tools or functions for empty arrays", async () => {
		const callback = promptTool(
			getPromptStub({ id: "v1", string: "Hi", tools: [], functions: [] }),
			"get_prompt",
		);
		const payload = parseToolResult(await callback({ prompt_id: "prompt-1" }));
		const version = payload.current_version as Record<string, unknown>;
		assert.equal(version.has_tools, false);
		assert.equal(version.has_functions, false);
	});

	it("reports tools and functions when they are present", async () => {
		const callback = promptTool(
			getPromptStub({
				id: "v1",
				string: "Hi",
				tools: [{ type: "function", function: { name: "t" } }],
				functions: [{ name: "f" }],
			}),
			"get_prompt",
		);
		const payload = parseToolResult(await callback({ prompt_id: "prompt-1" }));
		const version = payload.current_version as Record<string, unknown>;
		assert.equal(version.has_tools, true);
		assert.equal(version.has_functions, true);
	});

	it("coerces numeric is_raw_template flags on the version list to booleans", async () => {
		const callback = promptTool(
			getPromptStub({ id: "v1", string: "Hi" }, [
				{ id: "a", prompt_version: 1, is_raw_template: 1 },
				{ id: "b", prompt_version: 2, is_raw_template: 0 },
				{ id: "c", prompt_version: 3 },
			]),
			"get_prompt",
		);
		const payload = parseToolResult(await callback({ prompt_id: "prompt-1" }));
		const versions = payload.versions as Array<Record<string, unknown>>;
		assert.equal(versions[0]?.is_raw_template, true);
		assert.equal(versions[1]?.is_raw_template, false);
		assert.equal("is_raw_template" in (versions[2] ?? {}), false);
	});
});

describe("list_prompt_versions template preview guards", () => {
	function previewFor(template: unknown): Promise<string> {
		const callback = promptTool(
			{
				listPromptVersions: async () => [
					{ id: "v1", prompt_version: 1, prompt_template: template },
				],
			},
			"list_prompt_versions",
		);
		return callback({ prompt_id: "prompt-1" }).then(
			(result) =>
				(
					parseToolResult(result).versions as Array<{
						template_preview: string;
					}>
				)[0]?.template_preview ?? "",
		);
	}

	it("does not add an ellipsis at exactly 200 characters", async () => {
		const exact = "x".repeat(200);
		assert.equal(await previewFor(exact), exact);
	});

	it("truncates at 200 characters with an ellipsis for 201", async () => {
		assert.equal(await previewFor("x".repeat(201)), `${"x".repeat(200)}...`);
	});

	it("stringifies a null template instead of throwing", async () => {
		assert.equal(await previewFor(null), "null");
	});

	it("stringifies an object template without a string key", async () => {
		assert.equal(await previewFor({ a: 1 }), '{"a":1}');
	});

	it("stringifies an array template", async () => {
		assert.equal(await previewFor([1, 2]), "[1,2]");
	});

	it("unwraps a nested string template", async () => {
		assert.equal(await previewFor({ string: "Nested" }), "Nested");
	});
});

describe("get_prompt_version template extraction", () => {
	function templateFor(template: unknown): Promise<unknown> {
		const callback = promptTool(
			{
				getPromptVersion: async () => ({
					id: "prompt-1",
					name: "n",
					slug: "s",
					collection_id: "c",
					string: template,
					created_at: "t",
					last_updated_at: "t",
				}),
			},
			"get_prompt_version",
		);
		return callback({ prompt_id: "prompt-1", version_id: "v" }).then(
			(result) =>
				(parseToolResult(result).version as Record<string, unknown>).template,
		);
	}

	it("returns an empty string for a missing template", async () => {
		assert.equal(await templateFor(undefined), "");
	});

	it("stringifies a non-string template", async () => {
		assert.equal(await templateFor([{ role: "user" }]), '[{"role":"user"}]');
	});

	it("unwraps a nested string", async () => {
		assert.equal(await templateFor({ string: "Nested" }), "Nested");
	});

	it("stringifies a null template", async () => {
		assert.equal(await templateFor(null), "null");
	});
});

describe("run_prompt_completion tool call guards", () => {
	it("omits tool_calls when the model returned an empty array", async () => {
		const callback = promptTool(
			{
				runPromptCompletion: async () => ({
					id: "run-1",
					model: "gpt-4.1",
					choices: [
						{
							message: { content: "Hi", tool_calls: [] },
							finish_reason: "stop",
						},
					],
				}),
			},
			"run_prompt_completion",
		);
		const payload = parseToolResult(
			await callback({
				prompt_id: "prompt-1",
				variables: {},
				metadata: { client_id: "c", app: "support", env: "prod" },
			}),
		);
		assert.equal("tool_calls" in payload, false);
		assert.equal(payload.response, "Hi");
	});
});

describe("migrate_prompt result presentation", () => {
	it("omits identifiers the service reports as null", async () => {
		const callback = promptTool(
			{
				migratePrompt: async () => ({
					action: "unchanged",
					dry_run: true,
					message: "Would do nothing",
					prompt_id: null,
					slug: null,
					version_id: null,
				}),
			},
			"migrate_prompt",
		);
		const payload = parseToolResult(
			await callback({ ...BASE_MIGRATE, string: "Hi", dry_run: true }),
		);
		assert.equal("prompt_id" in payload, false);
		assert.equal("slug" in payload, false);
		assert.equal("version_id" in payload, false);
		assert.equal(payload.action, "unchanged");
	});
});

describe("publish_prompt version schema", () => {
	const schema = promptInputSchema("publish_prompt");

	it("coerces a numeric string version", () => {
		const parsed = schema.parse({ prompt_id: "p", version: "2" });
		assert.equal(parsed.version, 2);
	});

	it("rejects zero and negative versions", () => {
		assert.equal(
			schema.safeParse({ prompt_id: "p", version: 0 }).success,
			false,
		);
		assert.equal(
			schema.safeParse({ prompt_id: "p", version: -1 }).success,
			false,
		);
	});

	it("accepts a positive version", () => {
		assert.equal(
			schema.safeParse({ prompt_id: "p", version: 1 }).success,
			true,
		);
	});
});
