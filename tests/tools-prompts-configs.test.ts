import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { registerConfigsTools } from "../src/tools/configs.tools.js";
import { registerPromptsTools } from "../src/tools/prompts.tools.js";
import {
	parseToolResult,
	registerToolCallbacks,
} from "./helpers/tool-registry.js";

function promptCallbacks(
	prompts: Record<string, unknown>,
): ReturnType<typeof registerToolCallbacks> {
	return registerToolCallbacks((server) => {
		registerPromptsTools(server as never, { prompts } as never);
	});
}

function configCallbacks(
	configs: Record<string, unknown>,
): ReturnType<typeof registerToolCallbacks> {
	return registerToolCallbacks((server) => {
		registerConfigsTools(server as never, { configs } as never);
	});
}

describe("prompt update dry runs", () => {
	it("reports a structured messages alias as a template change", async () => {
		let updateCalled = false;
		const callbacks = registerToolCallbacks((server) => {
			registerPromptsTools(
				server as never,
				{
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
							object: "prompt" as const,
						}),
						updatePrompt: async () => {
							updateCalled = true;
							return {
								id: "prompt-1",
								slug: "support-prompt",
								prompt_version_id: "version-2",
								object: "prompt" as const,
							};
						},
					},
				} as never,
			);
		});

		const callback = callbacks.get("update_prompt");
		assert.ok(callback, "expected update_prompt to be registered");

		const payload = parseToolResult(
			await callback({
				prompt_id: "prompt-1",
				dry_run: true,
				messages: [
					{
						role: "system",
						content: [{ type: "text", text: "New template" }],
					},
				],
			}),
		);

		assert.deepEqual(payload.changes, ["string"]);
		assert.equal(updateCalled, false);
	});
});

describe("prompt creation tools", () => {
	it("returns a preview without creating a prompt during a dry run", async () => {
		let createCalled = false;
		const callback = promptCallbacks({
			createPrompt: async () => {
				createCalled = true;
			},
		}).get("create_prompt");
		assert.ok(callback, "expected create_prompt to be registered");

		const payload = parseToolResult(
			await callback({
				name: "Support Prompt",
				collection_id: "collection-1",
				string: "Hello {{name}}",
				parameters: { name: "Ada" },
				virtual_key: "vk-support",
				model: "gpt-4.1",
				dry_run: true,
			}),
		);

		assert.equal(payload.dry_run, true);
		assert.equal(payload.action, "create");
		assert.deepEqual(payload.prompt_preview, {
			name: "Support Prompt",
			collection_id: "collection-1",
			model: "gpt-4.1",
			template_length: 14,
			parameter_count: 1,
		});
		assert.equal(createCalled, false);
	});

	it("forwards optional model, metadata, function, and tool settings", async () => {
		let received: Record<string, unknown> | undefined;
		const callback = promptCallbacks({
			createPrompt: async (payload: Record<string, unknown>) => {
				received = payload;
				return {
					id: "prompt-1",
					slug: "support-prompt",
					version_id: "version-1",
					object: "prompt",
				};
			},
		}).get("create_prompt");
		assert.ok(callback, "expected create_prompt to be registered");

		const toolDefinition = {
			type: "function",
			function: {
				name: "search_docs",
				description: "Search support documentation",
				parameters: { type: "object" },
			},
		};
		const payload = parseToolResult(
			await callback({
				name: "Support Prompt",
				collection_id: "collection-1",
				string: "Help the customer",
				parameters: {},
				virtual_key: "vk-support",
				ai_model_id: "model-1",
				finetune_id: "finetune-1",
				version_description: "Initial version",
				template_metadata: { app: "support", env: "prod" },
				functions: [toolDefinition.function],
				tools: [toolDefinition],
				tool_choice: { mode: "function", function_name: "search_docs" },
			}),
		);

		assert.deepEqual(received, {
			name: "Support Prompt",
			collection_id: "collection-1",
			string: "Help the customer",
			parameters: {},
			virtual_key: "vk-support",
			ai_model_id: "model-1",
			finetune_id: "finetune-1",
			version_description: "Initial version",
			template_metadata: { app: "support", env: "prod" },
			functions: [toolDefinition.function],
			tools: [toolDefinition],
			tool_choice: {
				type: "function",
				function: { name: "search_docs" },
			},
		});
		assert.equal(payload.id, "prompt-1");
		assert.equal(payload.version_id, "version-1");
	});

	it("forwards is_raw_template on create, including an explicit false", async () => {
		const received: Array<Record<string, unknown>> = [];
		const callback = promptCallbacks({
			createPrompt: async (payload: Record<string, unknown>) => {
				received.push(payload);
				return {
					id: "prompt-1",
					slug: "support-prompt",
					version_id: "version-1",
					object: "prompt",
				};
			},
		}).get("create_prompt");
		assert.ok(callback, "expected create_prompt to be registered");

		const base = {
			name: "Support Prompt",
			collection_id: "collection-1",
			string: "Help the customer",
			parameters: {},
			virtual_key: "vk-support",
			model: "gpt-4.1",
		};
		await callback({ ...base, is_raw_template: true });
		await callback({ ...base, is_raw_template: false });
		await callback(base);

		assert.equal(received[0]?.is_raw_template, true);
		assert.equal(received[1]?.is_raw_template, false);
		assert.equal("is_raw_template" in (received[2] ?? {}), false);
	});

	it("rejects creation without a model or template before calling the service", async () => {
		let createCalled = false;
		const callback = promptCallbacks({
			createPrompt: async () => {
				createCalled = true;
			},
		}).get("create_prompt");
		assert.ok(callback, "expected create_prompt to be registered");

		await assert.rejects(
			() =>
				callback({
					name: "Invalid Prompt",
					collection_id: "collection-1",
					parameters: {},
					virtual_key: "vk-support",
				}),
			(error: Error) => {
				assert.match(error.message, /model, ai_model_id, or finetune_id/);
				assert.match(error.message, /either string or messages/);
				return true;
			},
		);
		assert.equal(createCalled, false);
	});
});

describe("prompt update and lifecycle tools", () => {
	it("forwards every supported update field and normalizes tool choice", async () => {
		let received:
			| { promptId: string; payload: Record<string, unknown> }
			| undefined;
		const callback = promptCallbacks({
			updatePrompt: async (
				promptId: string,
				payload: Record<string, unknown>,
			) => {
				received = { promptId, payload };
				return {
					id: promptId,
					slug: "renamed-prompt",
					prompt_version_id: "version-2",
					object: "prompt",
				};
			},
		}).get("update_prompt");
		assert.ok(callback, "expected update_prompt to be registered");

		const fn = { name: "lookup_ticket", description: "Find a ticket" };
		const tool = { type: "function", function: fn };
		const payload = parseToolResult(
			await callback({
				prompt_id: "prompt-1",
				name: "Renamed Prompt",
				collection_id: "collection-2",
				string: "New template",
				parameters: { locale: "en" },
				model: "gpt-4.1",
				is_raw_template: true,
				virtual_key: "vk-support",
				version_description: "Second version",
				template_metadata: { env: "prod" },
				functions: [fn],
				tools: [tool],
				tool_choice: { mode: "none" },
			}),
		);

		assert.deepEqual(received, {
			promptId: "prompt-1",
			payload: {
				name: "Renamed Prompt",
				collection_id: "collection-2",
				string: "New template",
				parameters: { locale: "en" },
				model: "gpt-4.1",
				is_raw_template: true,
				virtual_key: "vk-support",
				version_description: "Second version",
				template_metadata: { env: "prod" },
				functions: [fn],
				tools: [tool],
				tool_choice: "none",
			},
		});
		assert.equal(payload.new_version_id, "version-2");
	});

	it("deletes a prompt and returns an explicit success result", async () => {
		const deleted: string[] = [];
		const callback = promptCallbacks({
			deletePrompt: async (promptId: string) => {
				deleted.push(promptId);
				return {};
			},
		}).get("delete_prompt");
		assert.ok(callback, "expected delete_prompt to be registered");

		const payload = parseToolResult(await callback({ prompt_id: "prompt-1" }));
		assert.deepEqual(deleted, ["prompt-1"]);
		assert.equal(payload.success, true);
	});

	it("publishes the requested prompt version", async () => {
		let received: unknown;
		const callback = promptCallbacks({
			publishPrompt: async (promptId: string, payload: unknown) => {
				received = { promptId, payload };
				return {};
			},
		}).get("publish_prompt");
		assert.ok(callback, "expected publish_prompt to be registered");

		const payload = parseToolResult(
			await callback({ prompt_id: "prompt-1", version: 3 }),
		);
		assert.deepEqual(received, {
			promptId: "prompt-1",
			payload: { version: 3 },
		});
		assert.equal(payload.published_version, 3);
	});

	it("updates a prompt version label, including clearing it with null", async () => {
		let received: unknown;
		const callback = promptCallbacks({
			updatePromptVersion: async (
				promptId: string,
				versionId: string,
				payload: unknown,
			) => {
				received = { promptId, versionId, payload };
				return { success: true };
			},
		}).get("update_prompt_version");
		assert.ok(callback, "expected update_prompt_version to be registered");

		const payload = parseToolResult(
			await callback({
				prompt_id: "prompt-1",
				version_id: "version-2",
				label_id: null,
			}),
		);
		assert.deepEqual(received, {
			promptId: "prompt-1",
			versionId: "version-2",
			payload: { label_id: null },
		});
		assert.equal(payload.success, true);
	});
});

describe("prompt rendering and execution tools", () => {
	it("renders variables with hyperparameter overrides", async () => {
		let received: unknown;
		const callback = promptCallbacks({
			renderPrompt: async (promptId: string, payload: unknown) => {
				received = { promptId, payload };
				return {
					success: true,
					data: {
						messages: [{ role: "user", content: "Hello Ada" }],
						model: "gpt-4.1",
						max_tokens: 300,
						temperature: 0.2,
						top_p: 0.9,
					},
				};
			},
		}).get("render_prompt");
		assert.ok(callback, "expected render_prompt to be registered");

		const payload = parseToolResult(
			await callback({
				prompt_id: "prompt-1",
				variables: { name: "Ada", active: true, retries: 2 },
				hyperparameters: { max_tokens: 300, temperature: 0.2 },
			}),
		);
		assert.deepEqual(received, {
			promptId: "prompt-1",
			payload: {
				variables: { name: "Ada", active: true, retries: 2 },
				hyperparameters: { max_tokens: 300, temperature: 0.2 },
			},
		});
		assert.deepEqual(payload.rendered_messages, [
			{ role: "user", content: "Hello Ada" },
		]);
		assert.deepEqual(payload.hyperparameters, {
			max_tokens: 300,
			temperature: 0.2,
			top_p: 0.9,
		});
	});

	it("passes newer render parameters through to hyperparameters", async () => {
		const callback = promptCallbacks({
			renderPrompt: async () => ({
				success: true,
				data: {
					messages: [{ role: "user", content: "Hi" }],
					model: "gpt-5",
					max_completion_tokens: 500,
					parallel_tool_calls: false,
					seed: 7,
					logprobs: true,
					top_logprobs: 3,
					thinking: { type: "enabled", budget_tokens: 1024 },
					response_format: { type: "json_schema", json_schema: { name: "x" } },
					stream_options: { include_usage: true },
				},
			}),
		}).get("render_prompt");
		assert.ok(callback, "expected render_prompt to be registered");

		const payload = parseToolResult(
			await callback({ prompt_id: "prompt-1", variables: {} }),
		);
		assert.deepEqual(payload.hyperparameters, {
			max_completion_tokens: 500,
			parallel_tool_calls: false,
			seed: 7,
			logprobs: true,
			top_logprobs: 3,
			thinking: { type: "enabled", budget_tokens: 1024 },
			response_format: { type: "json_schema", json_schema: { name: "x" } },
			stream_options: { include_usage: true },
		});
	});

	it("returns usage details and system_fingerprint from a completion", async () => {
		const callback = promptCallbacks({
			runPromptCompletion: async () => ({
				id: "completion-1",
				object: "chat.completion",
				created: 1,
				model: "gpt-5",
				system_fingerprint: "fp_123",
				choices: [
					{
						index: 0,
						message: { role: "assistant", content: "Hi" },
						finish_reason: "stop",
					},
				],
				usage: {
					prompt_tokens: 10,
					completion_tokens: 2,
					total_tokens: 12,
					completion_tokens_details: { reasoning_tokens: 1 },
					prompt_tokens_details: { cached_tokens: 4 },
				},
			}),
		}).get("run_prompt_completion");
		assert.ok(callback, "expected run_prompt_completion to be registered");

		const payload = parseToolResult(
			await callback({
				prompt_id: "prompt-1",
				variables: {},
				metadata: { client_id: "c", app: "a", env: "prod" },
			}),
		);
		assert.equal(payload.system_fingerprint, "fp_123");
		assert.deepEqual(payload.usage, {
			prompt_tokens: 10,
			completion_tokens: 2,
			total_tokens: 12,
			completion_tokens_details: { reasoning_tokens: 1 },
			prompt_tokens_details: { cached_tokens: 4 },
		});
	});

	it("returns the first completion choice and token usage", async () => {
		let received: unknown;
		const callback = promptCallbacks({
			runPromptCompletion: async (promptId: string, payload: unknown) => {
				received = { promptId, payload };
				return {
					id: "completion-1",
					object: "chat.completion",
					created: 1,
					model: "gpt-4.1",
					choices: [
						{
							index: 0,
							message: { role: "assistant", content: "Hello Ada" },
							finish_reason: "stop",
						},
					],
					usage: {
						prompt_tokens: 10,
						completion_tokens: 2,
						total_tokens: 12,
					},
				};
			},
		}).get("run_prompt_completion");
		assert.ok(callback, "expected run_prompt_completion to be registered");

		const metadata = { client_id: "client-1", app: "support", env: "prod" };
		const payload = parseToolResult(
			await callback({
				prompt_id: "prompt-1",
				variables: { name: "Ada" },
				metadata,
				hyperparameters: { temperature: 0 },
			}),
		);
		assert.deepEqual(received, {
			promptId: "prompt-1",
			payload: {
				variables: { name: "Ada" },
				metadata,
				hyperparameters: { temperature: 0 },
				stream: false,
			},
		});
		assert.equal(payload.response, "Hello Ada");
		assert.equal(payload.finish_reason, "stop");
		assert.deepEqual(payload.usage, {
			prompt_tokens: 10,
			completion_tokens: 2,
			total_tokens: 12,
		});
	});

	it("returns tool calls and legacy function calls without executing them", async () => {
		const toolCalls = [
			{
				id: "call_1",
				type: "function",
				function: { name: "lookup", arguments: '{"id":7}' },
			},
		];
		const functionCall = { name: "legacy", arguments: "{}" };
		const cases = [
			{
				message: { role: "assistant", content: null, tool_calls: toolCalls },
				expected: { response: null, tool_calls: toolCalls },
			},
			{
				message: {
					role: "assistant",
					content: "Checking",
					tool_calls: toolCalls,
				},
				expected: { response: "Checking", tool_calls: toolCalls },
			},
			{
				message: {
					role: "assistant",
					content: null,
					function_call: functionCall,
				},
				expected: { response: null, function_call: functionCall },
			},
			{
				message: { role: "assistant", content: "Hi" },
				expected: { response: "Hi" },
			},
		];
		for (const { message, expected } of cases) {
			const callback = promptCallbacks({
				runPromptCompletion: async () => ({
					id: "completion-tools",
					object: "chat.completion",
					created: 1,
					model: "gpt-4.1",
					choices: [{ index: 0, message, finish_reason: "tool_calls" }],
					usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
				}),
			}).get("run_prompt_completion");
			assert.ok(callback);
			const payload = parseToolResult(
				await callback({
					prompt_id: "prompt-1",
					variables: {},
					metadata: { client_id: "client-1", app: "support", env: "prod" },
				}),
			);
			assert.equal(payload.response, expected.response);
			assert.deepEqual(
				payload.tool_calls,
				"tool_calls" in expected ? expected.tool_calls : undefined,
			);
			assert.deepEqual(
				payload.function_call,
				"function_call" in expected ? expected.function_call : undefined,
			);
		}
	});

	it("returns null response metadata when completion choices and usage are absent", async () => {
		const callback = promptCallbacks({
			runPromptCompletion: async () => ({
				id: "completion-empty",
				model: "gpt-4.1",
				choices: [],
				usage: undefined,
			}),
		}).get("run_prompt_completion");
		assert.ok(callback, "expected run_prompt_completion to be registered");

		const payload = parseToolResult(
			await callback({
				prompt_id: "prompt-1",
				variables: {},
				metadata: { client_id: "client-1", app: "support", env: "prod" },
			}),
		);
		assert.equal(payload.response, null);
		assert.equal(payload.finish_reason, null);
		assert.equal(payload.usage, null);
	});
});

describe("prompt workflow tools", () => {
	it("summarizes prompt version history and truncates long templates", async () => {
		const callback = promptCallbacks({
			listPromptVersions: async () => [
				{
					id: "version-1",
					prompt_id: "prompt-1",
					prompt_template: "x".repeat(201),
					prompt_version: 1,
					prompt_description: "Initial",
					label_id: "label-1",
					created_at: "2026-01-01T00:00:00.000Z",
					status: "active",
					object: "prompt",
				},
				{
					id: "version-2",
					prompt_id: "prompt-1",
					prompt_template: { string: "Short template" },
					prompt_version: 2,
					created_at: "2026-01-02T00:00:00.000Z",
					status: "archived",
					object: "prompt",
				},
			],
		}).get("list_prompt_versions");
		assert.ok(callback, "expected list_prompt_versions to be registered");

		const payload = parseToolResult(await callback({ prompt_id: "prompt-1" }));
		const versions = payload.versions as Array<Record<string, unknown>>;
		const longPreview = versions[0]?.template_preview;
		assert.equal(payload.total_versions, 2);
		assert.ok(typeof longPreview === "string");
		assert.equal(longPreview.length, 203);
		assert.match(longPreview, /\.\.\.$/);
		assert.equal(versions[1]?.template_preview, "Short template");
	});

	it("forwards migration options and presents the resulting action", async () => {
		let received: Record<string, unknown> | undefined;
		const callback = promptCallbacks({
			migratePrompt: async (payload: Record<string, unknown>) => {
				received = payload;
				return {
					action: "updated",
					dry_run: false,
					message: "Updated prompt",
					prompt_id: "prompt-1",
					slug: "support-prompt",
					version_id: "version-2",
				};
			},
		}).get("migrate_prompt");
		assert.ok(callback, "expected migrate_prompt to be registered");

		const fn = { name: "search_docs" };
		const tool = { type: "function", function: fn };
		const payload = parseToolResult(
			await callback({
				name: "Support Prompt",
				app: "support",
				env: "prod",
				collection_id: "collection-1",
				string: "Help the customer",
				parameters: {},
				virtual_key: "vk-support",
				model: "gpt-4.1",
				is_raw_template: true,
				version_description: "Release",
				template_metadata: { owner: "support-team" },
				functions: [fn],
				tools: [tool],
				tool_choice: { mode: "auto" },
				dry_run: false,
			}),
		);

		assert.deepEqual(received, {
			name: "Support Prompt",
			app: "support",
			env: "prod",
			collection_id: "collection-1",
			string: "Help the customer",
			parameters: {},
			virtual_key: "vk-support",
			model: "gpt-4.1",
			is_raw_template: true,
			version_description: "Release",
			template_metadata: { owner: "support-team" },
			functions: [fn],
			tools: [tool],
			tool_choice: "auto",
			dry_run: false,
		});
		assert.equal(payload.action, "updated");
		assert.equal(payload.version_id, "version-2");
	});

	it("promotes a prompt and returns source and target version identifiers", async () => {
		let received: unknown;
		const callback = promptCallbacks({
			promotePrompt: async (payload: unknown) => {
				received = payload;
				return {
					source_prompt_id: "source-1",
					source_version_id: "source-version-2",
					target_prompt_id: "target-1",
					target_version_id: "target-version-3",
					action: "updated",
					promoted_at: "2026-08-11T00:00:00.000Z",
				};
			},
		}).get("promote_prompt");
		assert.ok(callback, "expected promote_prompt to be registered");

		const payload = parseToolResult(
			await callback({
				source_prompt_id: "source-1",
				target_collection_id: "production",
				target_name: "Support Production",
				target_env: "prod",
				virtual_key: "vk-prod",
			}),
		);
		assert.deepEqual(received, {
			source_prompt_id: "source-1",
			target_collection_id: "production",
			target_name: "Support Production",
			target_env: "prod",
			virtual_key: "vk-prod",
		});
		assert.deepEqual(payload.source, {
			prompt_id: "source-1",
			version_id: "source-version-2",
		});
		assert.deepEqual(payload.target, {
			prompt_id: "target-1",
			version_id: "target-version-3",
			action: "updated",
		});
	});

	it("returns billing metadata validation errors and warnings", async () => {
		let received: unknown;
		const callback = promptCallbacks({
			validateBillingMetadata: (payload: unknown) => {
				received = payload;
				return {
					valid: false,
					errors: ["client_id is required"],
					warnings: ["project_id is recommended"],
				};
			},
		}).get("validate_completion_metadata");
		assert.ok(
			callback,
			"expected validate_completion_metadata to be registered",
		);

		const input = { app: "support", env: "prod" };
		const payload = parseToolResult(await callback(input));
		assert.deepEqual(received, input);
		assert.equal(payload.valid, false);
		assert.deepEqual(payload.errors, ["client_id is required"]);
		assert.deepEqual(payload.warnings, ["project_id is recommended"]);
		assert.deepEqual(payload.metadata, input);
	});
});

describe("configuration query tools", () => {
	it("returns curated configuration summaries", async () => {
		let received: unknown;
		const callback = configCallbacks({
			listConfigs: async (params: unknown) => {
				received = params;
				return {
					total: 1,
					data: [
						{
							id: "config-1",
							name: "Production",
							slug: "production",
							workspace_id: "workspace-1",
							status: "active",
							is_default: 1,
							created_at: "2026-01-01T00:00:00.000Z",
							last_updated_at: "2026-01-02T00:00:00.000Z",
							owner_id: "user-1",
							updated_by: "user-2",
							object: "config",
						},
					],
				};
			},
		}).get("list_configs");
		assert.ok(callback, "expected list_configs to be registered");

		const payload = parseToolResult(
			await callback({ current_page: 2, page_size: 25 }),
		);
		assert.deepEqual(received, { current_page: 2, page_size: 25 });
		assert.equal(payload.total, 1);
		assert.deepEqual(payload.configurations, [
			{
				id: "config-1",
				name: "Production",
				slug: "production",
				workspace_id: "workspace-1",
				status: "active",
				is_default: 1,
				created_at: "2026-01-01T00:00:00.000Z",
				last_updated_at: "2026-01-02T00:00:00.000Z",
				owner_id: "user-1",
				updated_by: "user-2",
			},
		]);
	});

	it("describes list_configs paging inputs as ignored by Portkey", () => {
		let inputSchema: Record<string, { description?: string }> | undefined;
		registerConfigsTools(
			{
				registerTool: (
					name: string,
					config: { inputSchema?: Record<string, { description?: string }> },
				) => {
					if (name === "list_configs") inputSchema = config.inputSchema;
				},
			} as never,
			{ configs: {} } as never,
		);
		assert.ok(inputSchema, "expected list_configs to be registered");
		assert.match(inputSchema.current_page?.description ?? "", /ignores it/);
		assert.match(inputSchema.page_size?.description ?? "", /ignores it/);
	});

	it("returns nested routing, retry, cache, and target details", async () => {
		const callback = configCallbacks({
			getConfig: async () => ({
				id: "config-1",
				slug: "production",
				name: "Production",
				status: "active",
				config: {
					cache: { mode: "semantic", max_age: 600 },
					retry: { attempts: 3, on_status_codes: [429, 500] },
					strategy: { mode: "fallback" },
					targets: [{ provider: "openai", virtual_key: "vk-openai" }],
				},
			}),
		}).get("get_config");
		assert.ok(callback, "expected get_config to be registered");

		const payload = parseToolResult(await callback({ slug: "production" }));
		assert.deepEqual(payload.config, {
			cache: { mode: "semantic", max_age: 600 },
			retry: { attempts: 3, on_status_codes: [429, 500] },
			strategy: { mode: "fallback" },
			targets: [{ provider: "openai", virtual_key: "vk-openai" }],
		});
	});
});

describe("configuration mutation tools", () => {
	it("builds every supported configuration setting for creation", async () => {
		let received: unknown;
		const callback = configCallbacks({
			createConfig: async (payload: unknown) => {
				received = payload;
				return { id: "config-1", version_id: "version-1" };
			},
		}).get("create_config");
		assert.ok(callback, "expected create_config to be registered");

		const payload = parseToolResult(
			await callback({
				name: "Production",
				workspace_id: "workspace-1",
				cache_mode: "semantic",
				cache_max_age: 600,
				retry_attempts: 3,
				retry_on_status_codes: [429, 500],
				strategy_mode: "fallback",
				targets: [{ provider: "openai", virtual_key: "vk-openai" }],
			}),
		);
		assert.deepEqual(received, {
			name: "Production",
			workspace_id: "workspace-1",
			config: {
				cache: { mode: "semantic", max_age: 600 },
				retry: { attempts: 3, on_status_codes: [429, 500] },
				strategy: { mode: "fallback" },
				targets: [{ provider: "openai", virtual_key: "vk-openai" }],
			},
		});
		assert.equal(payload.id, "config-1");
		assert.equal(payload.version_id, "version-1");
	});

	it("rejects creation without settings or with an empty routing target", async () => {
		let createCalled = false;
		const callback = configCallbacks({
			createConfig: async () => {
				createCalled = true;
			},
		}).get("create_config");
		assert.ok(callback, "expected create_config to be registered");

		await assert.rejects(
			() => callback({ name: "Empty" }),
			/At least one config setting/,
		);
		await assert.rejects(
			() => callback({ name: "Invalid Target", targets: [{}] }),
			/at least one field that isn't null/,
		);
		assert.equal(createCalled, false);
	});

	it("updates name and status without replacing untouched config settings", async () => {
		let received: unknown;
		const callback = configCallbacks({
			updateConfig: async (slug: string, payload: unknown) => {
				received = { slug, payload };
				return {
					success: true,
					version_id: "version-2",
				};
			},
		}).get("update_config");
		assert.ok(callback, "expected update_config to be registered");

		const payload = parseToolResult(
			await callback({
				slug: "production",
				name: "Production v2",
				status: "inactive",
			}),
		);
		assert.deepEqual(received, {
			slug: "production",
			payload: { name: "Production v2", status: "inactive" },
		});
		assert.equal(payload.success, true);
		assert.equal(payload.version_id, "version-2");
	});

	it("reads the current config then writes the merged config on update", async () => {
		const calls: unknown[] = [];
		const callback = configCallbacks({
			getConfig: async (slug: string) => {
				calls.push({ get: slug });
				return {
					config: {
						cache: { mode: "simple", max_age: 600 },
						retry: { attempts: 3, on_status_codes: [429, 503] },
						strategy: { mode: "fallback" },
						targets: [{ provider: "openai" }],
					},
				};
			},
			updateConfig: async (slug: string, payload: unknown) => {
				calls.push({ put: slug, payload });
				return { success: true, version_id: "version-3" };
			},
		}).get("update_config");
		assert.ok(callback, "expected update_config to be registered");

		await callback({ slug: "production", retry_attempts: 2 });
		await callback({ slug: "production", cache_mode: "semantic" });
		await callback({
			slug: "production",
			name: "Renamed",
			strategy_mode: "loadbalance",
			targets: [{ virtual_key: "vk-1" }],
		});

		assert.deepEqual(calls, [
			{ get: "production" },
			{
				put: "production",
				payload: {
					config: {
						cache: { mode: "simple", max_age: 600 },
						retry: { attempts: 2, on_status_codes: [429, 503] },
						strategy: { mode: "fallback" },
						targets: [{ provider: "openai" }],
					},
				},
			},
			{ get: "production" },
			{
				put: "production",
				payload: {
					config: {
						cache: { mode: "semantic", max_age: 600 },
						retry: { attempts: 3, on_status_codes: [429, 503] },
						strategy: { mode: "fallback" },
						targets: [{ provider: "openai" }],
					},
				},
			},
			{ get: "production" },
			{
				put: "production",
				payload: {
					name: "Renamed",
					config: {
						cache: { mode: "simple", max_age: 600 },
						retry: { attempts: 3, on_status_codes: [429, 503] },
						strategy: { mode: "loadbalance" },
						targets: [{ virtual_key: "vk-1" }],
					},
				},
			},
		]);
	});

	it("keeps other strategy fields when only strategy_mode is set", async () => {
		const puts: unknown[] = [];
		const callback = configCallbacks({
			getConfig: async () => ({
				config: {
					strategy: {
						mode: "fallback",
						on_status_codes: [429, 500],
						conditions: [{ query: { "metadata.tier": "pro" }, target: "a" }],
					},
					targets: [{ provider: "openai" }],
				},
			}),
			updateConfig: async (_slug: string, payload: unknown) => {
				puts.push(payload);
				return { success: true, version_id: "v" };
			},
		}).get("update_config");
		assert.ok(callback, "expected update_config to be registered");

		await callback({ slug: "production", strategy_mode: "loadbalance" });

		assert.deepEqual(puts, [
			{
				config: {
					strategy: {
						mode: "loadbalance",
						on_status_codes: [429, 500],
						conditions: [{ query: { "metadata.tier": "pro" }, target: "a" }],
					},
					targets: [{ provider: "openai" }],
				},
			},
		]);
	});

	it("does not read or send config for a name-only or status-only update", async () => {
		let getCalled = false;
		const puts: unknown[] = [];
		const callback = configCallbacks({
			getConfig: async () => {
				getCalled = true;
				return { config: {} };
			},
			updateConfig: async (_slug: string, payload: unknown) => {
				puts.push(payload);
				return { success: true, version_id: "v" };
			},
		}).get("update_config");
		assert.ok(callback, "expected update_config to be registered");

		await callback({ slug: "production", name: "Only name" });
		await callback({ slug: "production", status: "inactive" });
		assert.equal(getCalled, false);
		assert.deepEqual(puts, [{ name: "Only name" }, { status: "inactive" }]);
	});

	it("fails the update without writing when the config read fails", async () => {
		let putCalled = false;
		const callback = configCallbacks({
			getConfig: async () => {
				throw new Error("read failed");
			},
			updateConfig: async () => {
				putCalled = true;
				return { success: true };
			},
		}).get("update_config");
		assert.ok(callback, "expected update_config to be registered");

		await assert.rejects(
			() => callback({ slug: "production", retry_attempts: 2 }),
			/read failed/,
		);
		assert.equal(putCalled, false);
	});

	it("deletes a configuration and preserves the service success flag", async () => {
		const deleted: string[] = [];
		const callback = configCallbacks({
			deleteConfig: async (slug: string) => {
				deleted.push(slug);
				return { success: true };
			},
		}).get("delete_config");
		assert.ok(callback, "expected delete_config to be registered");

		const payload = parseToolResult(await callback({ slug: "production" }));
		assert.deepEqual(deleted, ["production"]);
		assert.equal(payload.success, true);
	});

	it("returns curated configuration version history", async () => {
		const callback = configCallbacks({
			listConfigVersions: async () => ({
				total: 1,
				data: [
					{
						version_id: "version-1",
						config: { strategy: { mode: "fallback" } },
						created_at: "2026-01-01T00:00:00.000Z",
						updated_by: "user-1",
					},
				],
			}),
		}).get("list_config_versions");
		assert.ok(callback, "expected list_config_versions to be registered");

		const payload = parseToolResult(await callback({ slug: "production" }));
		assert.equal(payload.total, 1);
		assert.deepEqual(payload.versions, [
			{
				version_id: "version-1",
				config: { strategy: { mode: "fallback" } },
				created_at: "2026-01-01T00:00:00.000Z",
				updated_by: "user-1",
			},
		]);
	});
});

function configToolRegistration(name: string): {
	inputSchema: z.ZodRawShape;
	annotations?: Record<string, unknown>;
} {
	const registered = new Map<
		string,
		{ inputSchema: z.ZodRawShape; annotations?: Record<string, unknown> }
	>();
	registerConfigsTools(
		{
			registerTool: (
				toolName: string,
				config: {
					inputSchema: z.ZodRawShape;
					annotations?: Record<string, unknown>;
				},
			) => {
				registered.set(toolName, config);
			},
		} as never,
		{ configs: {} } as never,
	);
	const tool = registered.get(name);
	assert.ok(tool, `expected ${name} to be registered`);
	return tool;
}

function configInputSchema(name: string): z.ZodType {
	return z.object(configToolRegistration(name).inputSchema);
}

function parsedData(
	schema: z.ZodType,
	input: unknown,
): Record<string, unknown> {
	const result = schema.safeParse(input);
	assert.ok(result.success, JSON.stringify(result.error?.issues));
	return result.data as Record<string, unknown>;
}

function issueMessages(schema: z.ZodType, input: unknown): string[] {
	const result = schema.safeParse(input);
	assert.equal(result.success, false, JSON.stringify(input));
	return (result.error?.issues ?? []).map((issue) => issue.message);
}

const TARGET_MESSAGE =
	"Each target needs at least one field that isn't null; an empty target is refused";

describe("configuration tool input schemas", () => {
	for (const [tool, required, base] of [
		["create_config", "name", { name: "Production" }],
		["update_config", "slug", { slug: "production" }],
	] as const) {
		describe(tool, () => {
			const schema = configInputSchema(tool);

			it("requires only the identifying field", () => {
				const result = schema.safeParse({});
				assert.equal(result.success, false);
				assert.deepEqual(
					result.error?.issues.map((issue) => issue.path),
					[[required]],
				);
				assert.ok(schema.safeParse(base).success);
			});

			it("accepts each enum value and rejects others", () => {
				for (const cache_mode of ["simple", "semantic"]) {
					assert.equal(
						parsedData(schema, { ...base, cache_mode }).cache_mode,
						cache_mode,
					);
				}
				for (const strategy_mode of [
					"single",
					"loadbalance",
					"fallback",
					"conditional",
				]) {
					assert.equal(
						parsedData(schema, { ...base, strategy_mode }).strategy_mode,
						strategy_mode,
					);
				}
				assert.equal(
					schema.safeParse({ ...base, cache_mode: "exact" }).success,
					false,
				);
				assert.equal(
					schema.safeParse({ ...base, strategy_mode: "random" }).success,
					false,
				);
			});

			it("coerces numeric strings and enforces the numeric bounds", () => {
				assert.equal(
					parsedData(schema, { ...base, cache_max_age: "30" }).cache_max_age,
					30,
				);
				assert.equal(
					schema.safeParse({ ...base, cache_max_age: 0 }).success,
					false,
				);
				assert.equal(
					schema.safeParse({ ...base, cache_max_age: -1 }).success,
					false,
				);

				assert.equal(
					parsedData(schema, { ...base, retry_attempts: "5" }).retry_attempts,
					5,
				);
				assert.equal(
					parsedData(schema, { ...base, retry_attempts: 1 }).retry_attempts,
					1,
				);
				assert.equal(
					schema.safeParse({ ...base, retry_attempts: 6 }).success,
					false,
				);
				assert.equal(
					schema.safeParse({ ...base, retry_attempts: 0 }).success,
					false,
				);
				assert.equal(
					schema.safeParse({ ...base, retry_attempts: "many" }).success,
					false,
				);

				assert.deepEqual(
					parsedData(schema, { ...base, retry_on_status_codes: ["429", 503] })
						.retry_on_status_codes,
					[429, 503],
				);
			});

			it("accepts targets with either routing field and rejects an empty one", () => {
				const targets = [
					{ provider: "openai" },
					{ virtual_key: "vk-1" },
					{ provider: "anthropic", virtual_key: "vk-2" },
				];
				assert.deepEqual(
					parsedData(schema, { ...base, targets }).targets,
					targets,
				);
				assert.deepEqual(issueMessages(schema, { ...base, targets: [{}] }), [
					TARGET_MESSAGE,
				]);
			});
		});
	}

	it("update_config accepts both status values and optional name", () => {
		const schema = configInputSchema("update_config");
		for (const status of ["active", "inactive"]) {
			assert.equal(
				parsedData(schema, { slug: "production", status }).status,
				status,
			);
		}
		assert.equal(
			schema.safeParse({ slug: "production", status: "paused" }).success,
			false,
		);
		assert.equal(
			parsedData(schema, { slug: "production", name: "Renamed" }).name,
			"Renamed",
		);
		assert.equal(
			parsedData(schema, { slug: "production", auto_caching: false })
				.auto_caching,
			false,
		);
	});

	it("create_config treats workspace_id and auto_caching as optional", () => {
		const schema = configInputSchema("create_config");
		const data = parsedData(schema, {
			name: "Production",
			workspace_id: "workspace-1",
			auto_caching: true,
		});
		assert.equal(data.workspace_id, "workspace-1");
		assert.equal(data.auto_caching, true);
	});

	it("requires a slug on get, delete and version listing", () => {
		for (const tool of [
			"get_config",
			"delete_config",
			"list_config_versions",
		]) {
			const schema = configInputSchema(tool);
			assert.equal(schema.safeParse({}).success, false, tool);
			assert.equal(
				parsedData(schema, { slug: "production" }).slug,
				"production",
				tool,
			);
		}
	});

	it("declares update_config as a non-read-only, non-idempotent, closed-world write", () => {
		assert.deepEqual(configToolRegistration("update_config").annotations, {
			readOnlyHint: false,
			idempotentHint: false,
			openWorldHint: false,
		});
	});
});

describe("configuration tool guard mutants", () => {
	it("create_config reports the exact validation messages without calling the service", async () => {
		let createCalls = 0;
		const callback = configCallbacks({
			createConfig: async () => {
				createCalls += 1;
				return { id: "config-1" };
			},
		}).get("create_config");
		assert.ok(callback, "expected create_config to be registered");

		const messagesFor = async (input: unknown) => {
			const error = (await callback(input).then(
				() => undefined,
				(caught: unknown) => caught,
			)) as { issues?: Array<{ message: string }> } | undefined;
			return error?.issues?.map((issue) => issue.message);
		};
		assert.deepEqual(await messagesFor({ name: "Empty" }), [
			"At least one config setting (config, auto_caching, cache_mode, retry_attempts, strategy_mode, or targets) must be provided",
		]);
		assert.deepEqual(await messagesFor({ name: "Bad", targets: [{}] }), [
			TARGET_MESSAGE,
		]);
		assert.equal(createCalls, 0);
	});

	it("create_config accepts a single setting of any kind", async () => {
		const payloads: unknown[] = [];
		const callback = configCallbacks({
			createConfig: async (payload: unknown) => {
				payloads.push(payload);
				return { id: "config-1", version_id: "version-1" };
			},
		}).get("create_config");
		assert.ok(callback, "expected create_config to be registered");

		const settings: Array<[Record<string, unknown>, Record<string, unknown>]> =
			[
				[{ auto_caching: false }, { auto_caching: false }],
				[{ cache_max_age: 30 }, { cache: { max_age: 30 } }],
				[
					{ retry_on_status_codes: [429] },
					{ retry: { on_status_codes: [429] } },
				],
				[
					{ strategy_mode: "loadbalance" },
					{ strategy: { mode: "loadbalance" } },
				],
				[
					{ targets: [{ provider: "openai" }] },
					{ targets: [{ provider: "openai" }] },
				],
				[
					{ targets: [{ virtual_key: "vk-1" }] },
					{ targets: [{ virtual_key: "vk-1" }] },
				],
			];
		for (const [input, expected] of settings) {
			await callback({ name: "Solo", ...input });
			const sent = payloads.at(-1) as {
				name: string;
				config: Record<string, unknown>;
			};
			assert.equal(sent.name, "Solo");
			assert.deepEqual(JSON.parse(JSON.stringify(sent.config)), expected);
		}
		assert.equal(payloads.length, settings.length);
	});

	it("create_config echoes the exact message and only includes a non-empty note", async () => {
		const results: Array<Record<string, unknown>> = [
			{
				id: "config-1",
				version_id: "version-1",
				note: "Use list_config_versions",
			},
			{ id: "config-2", version_id: "version-2" },
			{ id: "config-3", version_id: "version-3", note: "" },
		];
		const callback = configCallbacks({
			createConfig: async () => results.shift(),
		}).get("create_config");
		assert.ok(callback, "expected create_config to be registered");

		const withNote = parseToolResult(
			await callback({ name: "Production", auto_caching: true }),
		);
		assert.deepEqual(withNote, {
			message: 'Successfully created configuration "Production"',
			id: "config-1",
			version_id: "version-1",
			note: "Use list_config_versions",
		});
		const withoutNote = parseToolResult(
			await callback({ name: "Staging", auto_caching: true }),
		);
		assert.deepEqual(withoutNote, {
			message: 'Successfully created configuration "Staging"',
			id: "config-2",
			version_id: "version-2",
		});
		const emptyNote = parseToolResult(
			await callback({ name: "Dev", auto_caching: true }),
		);
		assert.equal("note" in emptyNote, false);
	});

	it("update_config reads then writes the full merged config (D12 current behaviour)", async () => {
		const current = {
			config: {
				auto_caching: true,
				request_timeout: 3000,
				cache: { mode: "simple", max_age: 60, namespace: "ns" },
				retry: { attempts: 3, on_status_codes: [500] },
				strategy: { mode: "fallback", on_status_codes: [429] },
				targets: [{ provider: "openai" }, { provider: "anthropic" }],
			},
		};
		const settings = updateRecorder(current);
		await settings.callback({ slug: "production", retry_attempts: 2 });
		// A partial settings update still PUTs the whole config: every untouched
		// key, including ones this tool never exposes, is sent back unchanged.
		assert.deepEqual(settings.gets, ["production"]);
		assert.deepEqual(settings.puts, [
			{
				slug: "production",
				payload: {
					config: {
						...current.config,
						retry: { attempts: 2, on_status_codes: [500] },
					},
				},
			},
		]);

		// A name or status only update never reads the config and sends no config
		// key, so whether Portkey keeps the stored config for such a PUT is a
		// live API question (roadmap D12), not something this suite can settle.
		const nameOnly = updateRecorder(current);
		await nameOnly.callback({ slug: "production", name: "Renamed" });
		assert.deepEqual(nameOnly.gets, []);
		assert.equal(nameOnly.puts.length, 1);
		assert.deepEqual(nameOnly.puts[0], {
			slug: "production",
			payload: { name: "Renamed" },
		});
		assert.equal("config" in (nameOnly.puts[0].payload as object), false);
	});

	it("update_config replaces targets and keeps unrelated settings when only targets change", async () => {
		const recorder = updateRecorder({
			config: {
				cache: { mode: "simple" },
				strategy: { mode: "fallback" },
				targets: [{ provider: "openai" }],
			},
		});
		await recorder.callback({
			slug: "production",
			targets: [{ virtual_key: "vk-new" }],
		});
		assert.deepEqual(recorder.gets, ["production"]);
		assert.deepEqual(recorder.puts, [
			{
				slug: "production",
				payload: {
					config: {
						cache: { mode: "simple" },
						strategy: { mode: "fallback" },
						targets: [{ virtual_key: "vk-new" }],
					},
				},
			},
		]);
	});

	it("update_config sets auto_caching to the requested value in both directions", async () => {
		const turnOff = updateRecorder({ config: { auto_caching: true } });
		await turnOff.callback({ slug: "production", auto_caching: false });
		assert.deepEqual(turnOff.puts[0].payload, {
			config: { auto_caching: false },
		});

		const turnOn = updateRecorder({ config: { auto_caching: false } });
		await turnOn.callback({ slug: "production", auto_caching: true });
		assert.deepEqual(turnOn.puts[0].payload, {
			config: { auto_caching: true },
		});
	});

	it("update_config builds the settings from an empty config when the read returns none", async () => {
		const recorder = updateRecorder({});
		await recorder.callback({
			slug: "production",
			cache_mode: "semantic",
			retry_attempts: 2,
			strategy_mode: "fallback",
		});
		assert.deepEqual(recorder.puts[0].payload, {
			config: {
				cache: { mode: "semantic" },
				retry: { attempts: 2 },
				strategy: { mode: "fallback" },
			},
		});
	});

	it("update_config forwards an empty name and sends no config for it", async () => {
		const recorder = updateRecorder({ config: {} });
		await recorder.callback({ slug: "production", name: "" });
		assert.deepEqual(recorder.gets, []);
		assert.deepEqual(recorder.puts[0].payload, { name: "" });
	});

	it("update_config reports the slug, the service success flag, and a non-empty note", async () => {
		const results: Array<Record<string, unknown>> = [
			{
				success: false,
				version_id: "version-9",
				note: "Check list_config_versions",
			},
			{ success: true, version_id: "version-10" },
			{ success: true, version_id: "version-11", note: "" },
		];
		const callback = configCallbacks({
			updateConfig: async () => results.shift(),
		}).get("update_config");
		assert.ok(callback, "expected update_config to be registered");

		assert.deepEqual(
			parseToolResult(await callback({ slug: "production", name: "A" })),
			{
				message: 'Successfully updated configuration "production"',
				success: false,
				version_id: "version-9",
				note: "Check list_config_versions",
			},
		);
		assert.deepEqual(
			parseToolResult(await callback({ slug: "staging", name: "B" })),
			{
				message: 'Successfully updated configuration "staging"',
				success: true,
				version_id: "version-10",
			},
		);
		assert.equal(
			"note" in parseToolResult(await callback({ slug: "dev", name: "C" })),
			false,
		);
	});

	it("delete_config reports the exact message and a failed service result", async () => {
		const callback = configCallbacks({
			deleteConfig: async () => ({ success: false }),
		}).get("delete_config");
		assert.ok(callback, "expected delete_config to be registered");
		assert.deepEqual(parseToolResult(await callback({ slug: "production" })), {
			message: 'Successfully deleted configuration "production"',
			success: false,
		});
	});

	it("returns empty collections when the service omits data", async () => {
		const callbacks = configCallbacks({
			listConfigs: async () => ({ total: 0 }),
			listConfigVersions: async () => ({ total: 0 }),
		});
		const list = callbacks.get("list_configs");
		const versions = callbacks.get("list_config_versions");
		assert.ok(list && versions, "expected both tools to be registered");

		assert.deepEqual(parseToolResult(await list({})), {
			total: 0,
			configurations: [],
		});
		assert.deepEqual(parseToolResult(await versions({ slug: "production" })), {
			total: 0,
			versions: [],
		});
	});

	it("get_config echoes identifiers and returns every stored field", async () => {
		const callback = configCallbacks({
			getConfig: async () => ({
				id: "config-1",
				slug: "production",
				name: "Production",
				status: "active",
				config: {
					auto_caching: false,
					request_timeout: 3000,
					cache: { mode: "simple", max_age: 60, namespace: "ns" },
					retry: { attempts: 2, on_status_codes: [429], backoff: "exp" },
					strategy: {
						mode: "fallback",
						on_status_codes: [500],
						conditions: [],
					},
					targets: [{ provider: "openai", virtual_key: "vk-1", weight: 2 }],
				},
			}),
		}).get("get_config");
		assert.ok(callback, "expected get_config to be registered");

		assert.deepEqual(parseToolResult(await callback({ slug: "production" })), {
			id: "config-1",
			slug: "production",
			name: "Production",
			status: "active",
			config: {
				auto_caching: false,
				request_timeout: 3000,
				cache: { mode: "simple", max_age: 60, namespace: "ns" },
				retry: { attempts: 2, on_status_codes: [429], backoff: "exp" },
				strategy: {
					mode: "fallback",
					on_status_codes: [500],
					conditions: [],
				},
				targets: [{ provider: "openai", virtual_key: "vk-1", weight: 2 }],
			},
		});
	});

	it("get_config returns an empty config object when no settings exist", async () => {
		const callback = configCallbacks({
			getConfig: async () => ({
				id: "config-2",
				slug: "bare",
				name: "Bare",
				status: "inactive",
				config: {},
			}),
		}).get("get_config");
		assert.ok(callback, "expected get_config to be registered");

		assert.deepEqual(parseToolResult(await callback({ slug: "bare" })), {
			id: "config-2",
			slug: "bare",
			name: "Bare",
			status: "inactive",
			config: {},
		});
	});
});

function updateRecorder(
	current: unknown,
	result: unknown = { success: true, version_id: "version-2" },
) {
	const gets: string[] = [];
	const puts: Array<{ slug: string; payload: unknown }> = [];
	const callback = configCallbacks({
		getConfig: async (slug: string) => {
			gets.push(slug);
			return current;
		},
		updateConfig: async (slug: string, payload: unknown) => {
			puts.push({ slug, payload });
			return result;
		},
	}).get("update_config");
	assert.ok(callback, "expected update_config to be registered");
	return { callback, gets, puts };
}

describe("prompt version label ids", () => {
	it("surfaces prompt_version_label_id from get_prompt and get_prompt_version", async () => {
		const callbacks = promptCallbacks({
			getPrompt: async () => ({
				id: "prompt-1",
				name: "P",
				slug: "p",
				collection_id: "c",
				created_at: "2026-01-01T00:00:00.000Z",
				last_updated_at: "2026-01-02T00:00:00.000Z",
				current_version: {
					id: "v1",
					version_number: 1,
					string: "Hi",
					parameters: {},
					prompt_version_label_id: "label-1",
					created_at: "2026-01-01T00:00:00.000Z",
				},
				object: "prompt",
			}),
			listPromptVersions: async () => [],
			getPromptVersion: async () => ({
				id: "prompt-1",
				name: "P",
				slug: "p",
				collection_id: "c",
				created_at: "2026-01-01T00:00:00.000Z",
				last_updated_at: "2026-01-02T00:00:00.000Z",
				prompt_version_id: "v1",
				prompt_version_label_id: "label-1",
				string: "Hi",
				object: "prompt",
			}),
		});
		const getPrompt = callbacks.get("get_prompt");
		const getVersion = callbacks.get("get_prompt_version");
		assert.ok(getPrompt && getVersion, "expected both tools to be registered");

		const prompt = parseToolResult(await getPrompt({ prompt_id: "prompt-1" }));
		assert.equal(
			(prompt.current_version as Record<string, unknown>)
				.prompt_version_label_id,
			"label-1",
		);
		const version = parseToolResult(
			await getVersion({ prompt_id: "prompt-1", version_id: "v1" }),
		);
		assert.equal(
			(version.version as Record<string, unknown>).prompt_version_label_id,
			"label-1",
		);
	});
});
