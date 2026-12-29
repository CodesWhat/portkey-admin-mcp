/**
 * Behavioral unit tests for src/tools/keys.tools.ts.
 *
 * The generic schema/annotation sweeps (tools-catalog / contract tests) only
 * confirm every keys tool is registered with a valid schema. They never
 * invoke a callback, so payload assembly and response curation bugs in
 * formatVirtualKey/formatApiKeySummary/formatApiKey were invisible. This
 * file exercises each callback against a stubbed PortkeyService.keys and
 * asserts:
 *   - the exact outbound payload sent to the service method
 *   - the curated response shape (fields kept vs dropped)
 *   - the deliberate list/get asymmetry: list_api_keys omits reset_usage,
 *     get_api_key includes it between expires_at and created_at.
 *
 * rotate_api_key already has coverage in tests/tools-platform.test.ts and is
 * not duplicated here.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { KeysService } from "../src/services/keys.service.js";
import { registerAllTools } from "../src/tools/index.js";
import { registerKeysTools } from "../src/tools/keys.tools.js";
import { registerToolCallbacks } from "./helpers/tool-registry.js";

// ---------------------------------------------------------------------------
// list_virtual_keys
// ---------------------------------------------------------------------------

describe("list_virtual_keys", () => {
	it("forwards pagination params and returns curated virtual key summaries", async () => {
		let capturedParams: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						listVirtualKeys: async (params: unknown) => {
							capturedParams = params;
							return {
								object: "list" as const,
								total: 1,
								data: [
									{
										name: "OpenAI Prod",
										slug: "openai-prod",
										status: "active" as const,
										note: "primary",
										usage_limits: {
											type: "cost" as const,
											credit_limit: 100,
											alert_threshold: 80,
											periodic_reset: "monthly" as const,
										},
										rate_limits: [
											{
												type: "requests" as const,
												unit: "rpm" as const,
												value: 60,
											},
											{
												type: "tokens" as const,
												unit: "rps" as const,
												value: 20,
											},
											{
												type: "tokens" as const,
												unit: "rpw" as const,
												value: 500,
											},
										],
										reset_usage: null,
										created_at: "2026-01-01T00:00:00.000Z",
										slug_extra: "should-not-leak",
										model_config: { foo: "bar" },
										object: "virtual-key" as const,
									},
								],
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("list_virtual_keys");
		assert.ok(cb, "list_virtual_keys should be registered");

		const result = (await cb({ current_page: 2, page_size: 10 })) as {
			content: Array<{ text: string }>;
		};

		assert.deepEqual(capturedParams, { current_page: 2, page_size: 10 });

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			total?: number;
			virtual_keys?: Array<Record<string, unknown>>;
		};

		assert.equal(payload.total, 1);
		// raw/unknown fields must not leak through
		assert.equal(payload.virtual_keys?.[0]?.object, undefined);
		assert.equal(payload.virtual_keys?.[0]?.slug_extra, undefined);
		assert.deepEqual(payload.virtual_keys, [
			{
				name: "OpenAI Prod",
				slug: "openai-prod",
				status: "active",
				note: "primary",
				usage_limits: {
					type: "cost",
					credit_limit: 100,
					alert_threshold: 80,
					periodic_reset: "monthly",
				},
				rate_limits: [
					{ type: "requests", unit: "rpm", value: 60 },
					{ type: "tokens", unit: "rps", value: 20 },
					{ type: "tokens", unit: "rpw", value: 500 },
				],
				reset_usage: null,
				created_at: "2026-01-01T00:00:00.000Z",
				model_config: { foo: "bar" },
			},
		]);
	});
});

// ---------------------------------------------------------------------------
// create_virtual_key
// ---------------------------------------------------------------------------

describe("create_virtual_key", () => {
	it("maps azure fields, builds usage/rate limits, and extracts slug from result.data.slug", async () => {
		let capturedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						createVirtualKey: async (payload: unknown) => {
							capturedPayload = payload;
							return { success: true, data: { slug: "azure-prod" } };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_virtual_key");
		assert.ok(cb, "create_virtual_key should be registered");

		const result = (await cb({
			name: "Azure Prod",
			provider: "azure-openai",
			key: "raw-provider-key",
			note: "prod key",
			workspace_id: "ws_1",
			api_version: "2024-02-01",
			resource_name: "my-resource",
			deployment_name: "gpt4",
			deployment_configurations: [
				{
					api_version: "2024-10-01",
					deployment_name: "gpt-5",
					alias: "primary",
					is_default: true,
				},
			],
			expires_at: "2027-01-01T00:00:00Z",
			secret_mappings: [
				{ target_field: "key", secret_reference_id: "secret-1" },
			],
			credit_limit: 500,
			alert_threshold: 90,
			rate_limit_rpm: 120,
		})) as { content: Array<{ text: string }> };

		assert.deepEqual(capturedPayload, {
			name: "Azure Prod",
			provider: "azure-openai",
			key: "raw-provider-key",
			note: "prod key",
			workspace_id: "ws_1",
			apiVersion: "2024-02-01",
			resourceName: "my-resource",
			deploymentName: "gpt4",
			deploymentConfig: [
				{
					apiVersion: "2024-10-01",
					deploymentName: "gpt-5",
					alias: "primary",
					is_default: true,
				},
			],
			expires_at: "2027-01-01T00:00:00Z",
			secret_mappings: [
				{ target_field: "key", secret_reference_id: "secret-1" },
			],
			usage_limits: {
				type: "cost",
				periodic_reset: "monthly",
				credit_limit: 500,
				alert_threshold: 90,
			},
			rate_limits: [{ type: "requests", unit: "rpm", value: 120 }],
		});

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			message?: string;
			success?: boolean;
			slug?: string;
		};
		assert.equal(payload.success, true);
		assert.equal(payload.slug, "azure-prod");
		assert.match(payload.message ?? "", /Azure Prod/);
	});

	it("falls back to a top-level result.slug when data.slug is absent", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						createVirtualKey: async () => ({
							success: true,
							slug: "flat-response-slug",
						}),
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_virtual_key");
		assert.ok(cb);

		const result = (await cb({
			name: "Flat",
			provider: "openai",
			key: "k",
		})) as { content: Array<{ text: string }> };

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			slug?: string;
		};
		assert.equal(payload.slug, "flat-response-slug");
	});

	it("omits usage_limits and rate_limits when no limit params are given", async () => {
		let capturedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						createVirtualKey: async (payload: unknown) => {
							capturedPayload = payload;
							return { success: true, data: { slug: "bare" } };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_virtual_key");
		assert.ok(cb);
		await cb({ name: "Bare", provider: "openai", key: "k" });

		const payload = capturedPayload as {
			usage_limits?: unknown;
			rate_limits?: unknown;
		};
		assert.equal(payload.usage_limits, undefined);
		assert.equal(payload.rate_limits, undefined);
	});

	it("reports the key and secret_mappings alternative at the input root", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(server as never, {} as never);
		});
		const cb = callbacks.get("create_virtual_key");
		assert.ok(cb);

		await assert.rejects(
			() => cb({ name: "Missing credential", provider: "openai" }),
			(error: unknown) => {
				assert.ok(error instanceof z.ZodError);
				assert.deepEqual(error.issues[0]?.path, []);
				assert.match(error.issues[0]?.message ?? "", /key.*secret_mappings/);
				return true;
			},
		);
	});
});

// ---------------------------------------------------------------------------
// get_virtual_key
// ---------------------------------------------------------------------------

describe("get_virtual_key", () => {
	it("fetches by slug and returns the curated virtual key shape", async () => {
		let capturedSlug: string | undefined;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						getVirtualKey: async (slug: string) => {
							capturedSlug = slug;
							return {
								name: "OpenAI Prod",
								slug: "openai-prod",
								status: "active" as const,
								note: null,
								usage_limits: null,
								rate_limits: null,
								reset_usage: null,
								created_at: "2026-01-01T00:00:00.000Z",
								model_config: {},
								object: "virtual-key" as const,
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_virtual_key");
		assert.ok(cb, "get_virtual_key should be registered");

		const result = (await cb({ slug: "openai-prod" })) as {
			content: Array<{ text: string }>;
		};

		assert.equal(capturedSlug, "openai-prod");
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			name?: string;
			slug?: string;
			object?: string;
		};
		assert.equal(payload.name, "OpenAI Prod");
		assert.equal(payload.slug, "openai-prod");
		assert.equal(payload.object, undefined);
	});
});

// ---------------------------------------------------------------------------
// update_virtual_key
// ---------------------------------------------------------------------------

describe("update_virtual_key", () => {
	it("describes the success acknowledgement returned by the tool", () => {
		let description = "";
		registerKeysTools(
			{
				registerTool(
					name: string,
					config: Record<string, unknown>,
					callback: (...args: unknown[]) => Promise<unknown>,
				): never {
					const rest: unknown[] = [
						config.description,
						(config.inputSchema as { shape?: unknown } | undefined)?.shape ??
							config.inputSchema,
						config.annotations,
						callback,
					];
					if (name === "update_virtual_key") {
						description = String(rest[0]);
					}
					return {} as never;
				},
			} as never,
			{} as never,
		);

		assert.match(description, /Returns success/);
		assert.doesNotMatch(description, /updated name, slug, and status/);
	});

	it("sends slug-addressed update payload and returns the updated summary", async () => {
		let capturedSlug: string | undefined;
		let capturedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						getVirtualKey: async () => ({ usage_limits: null }),
						updateVirtualKey: async (slug: string, payload: unknown) => {
							capturedSlug = slug;
							capturedPayload = payload;
							return { success: true };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("update_virtual_key");
		assert.ok(cb, "update_virtual_key should be registered");

		const result = (await cb({
			slug: "openai-prod",
			name: "Renamed",
			credit_limit: 200,
			alert_threshold: 75,
			rate_limit_rpm: 30,
			deployment_configurations: [
				{ api_version: "2024-10-01", deployment_name: "gpt-5-mini" },
			],
			secret_mappings: [
				{ target_field: "key", secret_reference_id: "secret-2" },
			],
		})) as { content: Array<{ text: string }> };

		assert.equal(capturedSlug, "openai-prod");
		assert.deepEqual(capturedPayload, {
			name: "Renamed",
			key: undefined,
			note: undefined,
			usage_limits: {
				type: "cost",
				periodic_reset: "monthly",
				credit_limit: 200,
				alert_threshold: 75,
			},
			rate_limits: [{ type: "requests", unit: "rpm", value: 30 }],
			deploymentConfig: [
				{ apiVersion: "2024-10-01", deploymentName: "gpt-5-mini" },
			],
			secret_mappings: [
				{ target_field: "key", secret_reference_id: "secret-2" },
			],
		});

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			success?: boolean;
		};
		assert.equal(payload.success, true);
	});

	it("keeps an existing periodic_reset_days on an alert-only update", async () => {
		let capturedPayload: { usage_limits?: unknown } = {};
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						getVirtualKey: async () => ({
							usage_limits: {
								type: "cost",
								credit_limit: 100,
								periodic_reset: null,
								periodic_reset_days: 30,
							},
						}),
						updateVirtualKey: async (_slug: string, payload: unknown) => {
							capturedPayload = payload as { usage_limits?: unknown };
							return { success: true };
						},
					},
				} as never,
			);
		});
		const cb = callbacks.get("update_virtual_key");
		assert.ok(cb);
		await cb({ slug: "openai-prod", alert_threshold: 50 });
		assert.deepEqual(capturedPayload.usage_limits, {
			type: "cost",
			credit_limit: 100,
			alert_threshold: 50,
			periodic_reset_days: 30,
		});
	});
});

// ---------------------------------------------------------------------------
// delete_virtual_key
// ---------------------------------------------------------------------------

describe("delete_virtual_key", () => {
	it("deletes by slug and returns a success confirmation", async () => {
		let capturedSlug: string | undefined;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						deleteVirtualKey: async (slug: string) => {
							capturedSlug = slug;
							return { success: true };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("delete_virtual_key");
		assert.ok(cb, "delete_virtual_key should be registered");

		const result = (await cb({ slug: "openai-prod" })) as {
			content: Array<{ text: string }>;
		};

		assert.equal(capturedSlug, "openai-prod");
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			message?: string;
			success?: boolean;
		};
		assert.equal(payload.success, true);
		assert.match(payload.message ?? "", /openai-prod/);
	});
});

// ---------------------------------------------------------------------------
// create_api_key
// ---------------------------------------------------------------------------

describe("create_api_key", () => {
	it("reports mutually exclusive rotation fields at the rotation policy root", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(server as never, {} as never);
		});
		const cb = callbacks.get("create_api_key");
		assert.ok(cb);

		await assert.rejects(
			() =>
				cb({
					type: "organisation",
					sub_type: "service",
					name: "Rotating key",
					scopes: [],
					rotation_policy: {
						rotation_period: "weekly",
						next_rotation_at: "2027-01-01T00:00:00Z",
					},
				}),
			(error: unknown) => {
				assert.ok(error instanceof z.ZodError);
				assert.deepEqual(error.issues[0]?.path, ["rotation_policy"]);
				assert.match(
					error.issues[0]?.message ?? "",
					/rotation_period.*next_rotation_at|next_rotation_at.*rotation_period/,
				);
				return true;
			},
		);
	});

	it("sends assembled defaults and limits, keyed by type/sub_type", async () => {
		let capturedArgs: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						createApiKey: async (
							type: unknown,
							subType: unknown,
							payload: unknown,
						) => {
							capturedArgs = [type, subType, payload];
							return { id: "key_1", key: "secret-value" };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_api_key");
		assert.ok(cb, "create_api_key should be registered");

		const result = (await cb({
			type: "workspace",
			sub_type: "user",
			name: "My Key",
			workspace_id: "ws_1",
			user_id: "user_1",
			scopes: ["logs.read"],
			credit_limit: 50,
			alert_threshold: 90,
			rate_limit_rpm: 10,
			default_config_id: "cfg_1",
			default_metadata: { env: "prod" },
			alert_emails: ["ops@example.com"],
			expires_at: "2027-01-01T00:00:00.000Z",
			organisation_id: "org-1",
			rate_limits: [{ type: "tokens", unit: "rps", value: 20 }],
			default_allow_config_override: false,
			rotation_policy: {
				rotation_period: "weekly",
				key_transition_period_ms: 1_800_000,
			},
		})) as { content: Array<{ text: string }> };

		assert.deepEqual(capturedArgs[0], "workspace");
		assert.deepEqual(capturedArgs[1], "user");
		assert.deepEqual(capturedArgs[2], {
			name: "My Key",
			description: undefined,
			workspace_id: "ws_1",
			user_id: "user_1",
			scopes: ["logs.read"],
			usage_limits: {
				type: "cost",
				periodic_reset: "monthly",
				credit_limit: 50,
				alert_threshold: 90,
			},
			rate_limits: [{ type: "tokens", unit: "rps", value: 20 }],
			defaults: {
				config_id: "cfg_1",
				metadata: { env: "prod" },
				allow_config_override: false,
			},
			alert_emails: ["ops@example.com"],
			expires_at: "2027-01-01T00:00:00.000Z",
			organisation_id: "org-1",
			rotation_policy: {
				rotation_period: "weekly",
				key_transition_period_ms: 1_800_000,
			},
		});

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			id?: string;
			key?: string;
		};
		assert.equal(payload.id, "key_1");
		assert.equal(payload.key, "secret-value");
	});

	it("omits defaults when neither default_config_id nor default_metadata is given", async () => {
		let capturedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						createApiKey: async (
							_type: unknown,
							_subType: unknown,
							payload: unknown,
						) => {
							capturedPayload = payload;
							return { id: "key_2", key: "secret" };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_api_key");
		assert.ok(cb);
		await cb({
			type: "organisation",
			sub_type: "service",
			name: "Service Key",
			scopes: [],
		});

		const payload = capturedPayload as { defaults?: unknown };
		assert.equal(payload.defaults, undefined);
	});

	it("preserves an explicit null rate-limit value over the legacy RPM input", async () => {
		let capturedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						createApiKey: async (
							_type: unknown,
							_subType: unknown,
							payload: unknown,
						) => {
							capturedPayload = payload;
							return { id: "key_3", key: "secret" };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_api_key");
		assert.ok(cb);
		await cb({
			type: "organisation",
			sub_type: "service",
			name: "No limits",
			scopes: [],
			rate_limits: null,
			rate_limit_rpm: 60,
		});

		assert.equal(
			(capturedPayload as { rate_limits?: unknown }).rate_limits,
			null,
		);
	});

	it("rejects a workspace-type key without workspace_id", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						createApiKey: async () => {
							throw new Error("should not be called");
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_api_key");
		assert.ok(cb);
		await assert.rejects(
			() =>
				cb({
					type: "workspace",
					sub_type: "service",
					name: "Missing workspace",
					scopes: [],
				}),
			(error: Error) => {
				// Without this the stub's own throw would satisfy assert.rejects,
				// so the test would still pass if validation stopped rejecting.
				assert.doesNotMatch(error.message, /should not be called/);
				assert.match(error.message, /workspace_id/i);
				return true;
			},
		);
	});

	it("rejects a user sub_type key without user_id", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						createApiKey: async () => {
							throw new Error("should not be called");
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_api_key");
		assert.ok(cb);
		await assert.rejects(
			() =>
				cb({
					type: "organisation",
					sub_type: "user",
					name: "Missing user",
					scopes: [],
				}),
			(error: Error) => {
				assert.doesNotMatch(error.message, /should not be called/);
				assert.match(error.message, /user_id/i);
				return true;
			},
		);
	});

	it("surfaces the raw superRefine rejection as a clean client-visible message once routed through registerAllTools", async () => {
		// The tests above call registerKeysTools directly, so cb() rejects with
		// the raw z.ZodError thrown by createApiKeySchema.parse(). That raw
		// error only becomes the client-visible "Invalid arguments for ..."
		// text once it passes through wrapToolCallback, which registerAllTools
		// applies and registerKeysTools alone does not. See
		// tests/unit.test.ts's "ZodError formatting through wrapToolCallback"
		// for the formatting rules (message joining, path prefixing).
		const callbacks = new Map<
			string,
			(...args: unknown[]) => Promise<unknown>
		>();

		registerAllTools(
			{
				registerTool(
					name: string,
					config: Record<string, unknown>,
					callback: (...args: unknown[]) => Promise<unknown>,
				): never {
					const rest: unknown[] = [
						config.description,
						(config.inputSchema as { shape?: unknown } | undefined)?.shape ??
							config.inputSchema,
						config.annotations,
						callback,
					];
					callbacks.set(
						name,
						rest[rest.length - 1] as (...args: unknown[]) => Promise<unknown>,
					);
					return {} as never;
				},
			} as never,
			{
				keys: {
					createApiKey: async () => {
						throw new Error("should not be called");
					},
				},
			} as never,
		);

		const cb = callbacks.get("create_api_key");
		assert.ok(cb);

		const result = (await cb({
			type: "workspace",
			sub_type: "service",
			name: "Missing workspace",
			scopes: [],
		})) as {
			content: Array<{ type: string; text: string }>;
			isError?: boolean;
		};
		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			error?: { message?: string };
		};

		assert.equal(result.isError, true);
		assert.equal(
			payload.error?.message,
			"Invalid arguments for \"create_api_key\": workspace_id is required when type is 'workspace'",
		);
		assert.doesNotMatch(payload.error?.message || "", /"code"/);
		assert.doesNotMatch(payload.error?.message || "", /\[\{/);
	});
});

// ---------------------------------------------------------------------------
// list_api_keys / get_api_key — the deliberate reset_usage asymmetry
// ---------------------------------------------------------------------------

describe("list_api_keys", () => {
	it("forwards pagination/workspace filter and omits reset_usage from summaries", async () => {
		let capturedParams: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						listApiKeys: async (params: unknown) => {
							capturedParams = params;
							return {
								total: 1,
								object: "list" as const,
								data: [
									{
										id: "key_1",
										name: "My Key",
										description: "desc",
										type: "workspace-user" as const,
										status: "active" as const,
										organisation_id: "org_1",
										workspace_id: "ws_1",
										user_id: "user_1",
										scopes: ["logs.read"],
										usage_limits: null,
										rate_limits: null,
										defaults: null,
										alert_emails: [],
										expires_at: null,
										reset_usage: 12345,
										created_at: "2026-01-01T00:00:00.000Z",
										last_updated_at: "2026-01-02T00:00:00.000Z",
										creation_mode: "api" as const,
										key: "must-not-leak",
										object: "api-key" as const,
									},
								],
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("list_api_keys");
		assert.ok(cb, "list_api_keys should be registered");

		const result = (await cb({
			page_size: 25,
			current_page: 1,
			workspace_id: "ws_1",
		})) as { content: Array<{ text: string }> };

		assert.deepEqual(capturedParams, {
			page_size: 25,
			current_page: 1,
			workspace_id: "ws_1",
		});

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			total?: number;
			api_keys?: Array<Record<string, unknown>>;
		};

		assert.equal(payload.total, 1);
		const summary = payload.api_keys?.[0];
		assert.ok(summary);
		// The asymmetry this refactor deliberately preserves: list summaries
		// never include reset_usage, unlike the single-key get_api_key shape.
		assert.equal("reset_usage" in summary, false);
		assert.equal(summary.key, undefined);
		assert.equal(summary.object, undefined);
		assert.deepEqual(summary, {
			id: "key_1",
			name: "My Key",
			description: "desc",
			type: "workspace-user",
			status: "active",
			organisation_id: "org_1",
			workspace_id: "ws_1",
			user_id: "user_1",
			scopes: ["logs.read"],
			usage_limits: null,
			rate_limits: null,
			defaults: null,
			alert_emails: [],
			expires_at: null,
			created_at: "2026-01-01T00:00:00.000Z",
			last_updated_at: "2026-01-02T00:00:00.000Z",
			creation_mode: "api",
		});
	});
});

describe("get_api_key", () => {
	it("returns the single-key shape including reset_usage between expires_at and created_at", async () => {
		let capturedId: string | undefined;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						getApiKey: async (id: string) => {
							capturedId = id;
							return {
								id: "key_1",
								name: "My Key",
								description: "desc",
								type: "workspace-user" as const,
								status: "active" as const,
								organisation_id: "org_1",
								workspace_id: "ws_1",
								user_id: "user_1",
								scopes: ["logs.read"],
								usage_limits: null,
								rate_limits: null,
								defaults: null,
								alert_emails: [],
								expires_at: null,
								reset_usage: 999,
								created_at: "2026-01-01T00:00:00.000Z",
								last_updated_at: "2026-01-02T00:00:00.000Z",
								creation_mode: "api" as const,
								key: "must-not-leak",
								object: "api-key" as const,
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_api_key");
		assert.ok(cb, "get_api_key should be registered");

		const result = (await cb({
			id: "550e8400-e29b-41d4-a716-446655440000",
		})) as { content: Array<{ text: string }> };

		assert.equal(capturedId, "550e8400-e29b-41d4-a716-446655440000");

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as Record<
			string,
			unknown
		>;
		assert.equal("reset_usage" in payload, true);
		assert.equal(payload.reset_usage, 999);
		assert.equal(payload.key, undefined);
		assert.equal(payload.object, undefined);

		// reset_usage sits between expires_at and created_at in JSON field order,
		// per formatApiKey's literal — this is the counterpart assertion to the
		// list_api_keys omission above.
		const keys = Object.keys(payload);
		const expiresAtIndex = keys.indexOf("expires_at");
		const resetUsageIndex = keys.indexOf("reset_usage");
		const createdAtIndex = keys.indexOf("created_at");
		assert.ok(expiresAtIndex < resetUsageIndex);
		assert.ok(resetUsageIndex < createdAtIndex);
	});
});

// ---------------------------------------------------------------------------
// update_api_key
// ---------------------------------------------------------------------------

describe("update_api_key", () => {
	it("sends id-addressed update payload with assembled defaults and limits", async () => {
		let capturedId: string | undefined;
		let capturedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						getApiKey: async () => ({ usage_limits: null }),
						updateApiKey: async (id: string, payload: unknown) => {
							capturedId = id;
							capturedPayload = payload;
							return { success: true };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("update_api_key");
		assert.ok(cb, "update_api_key should be registered");

		const result = (await cb({
			id: "550e8400-e29b-41d4-a716-446655440000",
			name: "Renamed Key",
			scopes: ["logs.read", "analytics.read"],
			credit_limit: 300,
			alert_threshold: 85,
			rate_limit_rpm: 45,
			default_config_id: "cfg_2",
			expires_at: null,
		})) as { content: Array<{ text: string }> };

		assert.equal(capturedId, "550e8400-e29b-41d4-a716-446655440000");
		assert.deepEqual(capturedPayload, {
			name: "Renamed Key",
			description: undefined,
			scopes: ["logs.read", "analytics.read"],
			usage_limits: {
				type: "cost",
				periodic_reset: "monthly",
				credit_limit: 300,
				alert_threshold: 85,
			},
			rate_limits: [{ type: "requests", unit: "rpm", value: 45 }],
			defaults: { config_id: "cfg_2" },
			alert_emails: undefined,
			expires_at: null,
		});

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			message?: string;
			success?: boolean;
		};
		assert.equal(payload.success, true);
		assert.match(payload.message ?? "", /550e8400-e29b-41d4-a716-446655440000/);
	});

	it("omits defaults when neither default_config_id nor default_metadata is provided", async () => {
		let capturedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						updateApiKey: async (_id: string, payload: unknown) => {
							capturedPayload = payload;
							return { success: true };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("update_api_key");
		assert.ok(cb);
		await cb({
			id: "550e8400-e29b-41d4-a716-446655440000",
			name: "Just rename",
		});

		const payload = capturedPayload as { defaults?: unknown };
		assert.equal(payload.defaults, undefined);
	});

	it("forwards reset_usage as a boolean", async () => {
		let capturedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						updateApiKey: async (_id: string, payload: unknown) => {
							capturedPayload = payload;
							return { success: true };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("update_api_key");
		assert.ok(cb);
		await cb({
			id: "550e8400-e29b-41d4-a716-446655440000",
			reset_usage: true,
		});

		assert.equal(
			(capturedPayload as { reset_usage?: unknown }).reset_usage,
			true,
		);
	});

	it("refuses a null rate-limit clear beside the RPM input", async () => {
		let capturedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						updateApiKey: async (_id: string, payload: unknown) => {
							capturedPayload = payload;
							return { success: true };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("update_api_key");
		assert.ok(cb);
		await assert.rejects(
			async () =>
				cb({
					id: "550e8400-e29b-41d4-a716-446655440000",
					rate_limits: null,
					rate_limit_rpm: 60,
				}),
			/not both/,
		);

		assert.equal(capturedPayload, undefined);
	});
});

describe("key limit updates preserve existing budgets", () => {
	const existing = {
		type: "tokens",
		credit_limit: 5000,
		alert_threshold: 4000,
		periodic_reset: "weekly",
	};

	function setup() {
		const reads: string[] = [];
		const writes: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						getVirtualKey: async (slug: string) => {
							reads.push(`virtual:${slug}`);
							return { usage_limits: existing };
						},
						updateVirtualKey: async (_slug: string, payload: unknown) => {
							writes.push(payload);
							return { success: true };
						},
						getApiKey: async (id: string) => {
							reads.push(`api:${id}`);
							return { usage_limits: existing };
						},
						updateApiKey: async (_id: string, payload: unknown) => {
							writes.push(payload);
							return { success: true };
						},
					},
				} as never,
			);
		});
		return { callbacks, reads, writes };
	}

	const usageLimitsOf = (payload: unknown) =>
		(payload as { usage_limits?: unknown }).usage_limits;

	it("merges an alert-only virtual key update onto the existing limits", async () => {
		const { callbacks, reads, writes } = setup();
		await callbacks.get("update_virtual_key")?.({
			slug: "vk",
			alert_threshold: 80,
		});
		assert.deepEqual(reads, ["virtual:vk"]);
		assert.deepEqual(usageLimitsOf(writes[0]), {
			...existing,
			alert_threshold: 80,
		});
	});

	it("merges a credit-only API key update onto the existing limits", async () => {
		const { callbacks, reads, writes } = setup();
		await callbacks.get("update_api_key")?.({
			id: "key-1",
			credit_limit: 9000,
		});
		assert.deepEqual(reads, ["api:key-1"]);
		assert.deepEqual(usageLimitsOf(writes[0]), {
			...existing,
			credit_limit: 9000,
		});
	});

	it("does no read and sends no usage_limits on unrelated updates", async () => {
		const { callbacks, reads, writes } = setup();
		await callbacks.get("update_virtual_key")?.({ slug: "vk", name: "New" });
		await callbacks.get("update_api_key")?.({ id: "key-1", name: "New" });
		assert.deepEqual(reads, []);
		assert.equal(usageLimitsOf(writes[0]), undefined);
		assert.equal(usageLimitsOf(writes[1]), undefined);
	});
});

describe("usage limit type in key output", () => {
	const tokensLimit = {
		type: "tokens" as const,
		credit_limit: 5000,
		alert_threshold: 4000,
		periodic_reset: "weekly" as const,
	};

	async function call(
		tool: string,
		keys: Record<string, unknown>,
		args: Record<string, unknown>,
	) {
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(server as never, { keys } as never);
		});
		const result = (await callbacks.get(tool)?.(args)) as {
			content: Array<{ text: string }>;
		};
		return JSON.parse(result.content[0]?.text ?? "{}") as Record<
			string,
			unknown
		>;
	}

	it("includes type for get_virtual_key", async () => {
		const payload = await call(
			"get_virtual_key",
			{
				getVirtualKey: async () => ({
					name: "vk",
					slug: "vk",
					status: "active",
					note: null,
					usage_limits: tokensLimit,
					rate_limits: null,
					reset_usage: null,
					created_at: "2026-01-01T00:00:00.000Z",
					model_config: {},
				}),
			},
			{ slug: "vk" },
		);
		assert.deepEqual(payload.usage_limits, tokensLimit);
	});

	it("includes type for get_api_key and list_api_keys", async () => {
		const apiKey = {
			id: "key_1",
			name: "k",
			type: "workspace-user",
			status: "active",
			organisation_id: "org_1",
			scopes: [],
			usage_limits: tokensLimit,
			rate_limits: null,
			defaults: null,
			alert_emails: [],
			expires_at: null,
			reset_usage: null,
			created_at: "2026-01-01T00:00:00.000Z",
			last_updated_at: "2026-01-02T00:00:00.000Z",
			creation_mode: "api",
		};
		const detail = await call(
			"get_api_key",
			{ getApiKey: async () => apiKey },
			{ id: "key_1" },
		);
		assert.deepEqual(detail.usage_limits, tokensLimit);
		const list = await call(
			"list_api_keys",
			{ listApiKeys: async () => ({ total: 1, data: [apiKey] }) },
			{},
		);
		assert.deepEqual(
			(list.api_keys as Array<Record<string, unknown>>)[0]?.usage_limits,
			tokensLimit,
		);
	});
});

// ---------------------------------------------------------------------------
// usage limit type and reset cadence
// ---------------------------------------------------------------------------

describe("key usage limit type and reset cadence", () => {
	function setupKeys(existing: unknown) {
		const captured: Record<string, unknown> = {};
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						createVirtualKey: async (payload: unknown) => {
							captured.createVirtualKey = payload;
							return { success: true, data: { slug: "vk" } };
						},
						updateVirtualKey: async (_slug: string, payload: unknown) => {
							captured.updateVirtualKey = payload;
							return { success: true };
						},
						getVirtualKey: async () => ({ usage_limits: existing }),
						createApiKey: async (
							_type: string,
							_subType: string,
							payload: unknown,
						) => {
							captured.createApiKey = payload;
							return { success: true };
						},
						updateApiKey: async (_id: string, payload: unknown) => {
							captured.updateApiKey = payload;
							return { success: true };
						},
						getApiKey: async () => ({ usage_limits: existing }),
					},
				} as never,
			);
		});
		return { callbacks, captured };
	}

	const usage = (payload: unknown) =>
		(payload as { usage_limits?: unknown }).usage_limits;

	it("sends type and periodic_reset on create_virtual_key", async () => {
		const { callbacks, captured } = setupKeys(null);
		await callbacks.get("create_virtual_key")?.({
			name: "k",
			provider: "openai",
			key: "sk",
			credit_limit: 5,
			usage_limit_type: "tokens",
			periodic_reset: "weekly",
		});
		assert.deepEqual(usage(captured.createVirtualKey), {
			type: "tokens",
			periodic_reset: "weekly",
			credit_limit: 5,
		});
	});

	it("drops the monthly default when create_virtual_key gets periodic_reset_days", async () => {
		const { callbacks, captured } = setupKeys(null);
		await callbacks.get("create_virtual_key")?.({
			name: "k",
			provider: "openai",
			key: "sk",
			credit_limit: 5,
			periodic_reset_days: 14,
		});
		assert.deepEqual(usage(captured.createVirtualKey), {
			type: "cost",
			periodic_reset_days: 14,
			credit_limit: 5,
		});
	});

	it("rejects periodic_reset together with periodic_reset_days on create", async () => {
		const { callbacks } = setupKeys(null);
		await assert.rejects(
			async () =>
				callbacks.get("create_virtual_key")?.({
					name: "k",
					provider: "openai",
					key: "sk",
					periodic_reset: "weekly",
					periodic_reset_days: 14,
				}),
			/mutually exclusive/,
		);
	});

	it("rejects periodic_reset together with periodic_reset_days on create_api_key", async () => {
		const { callbacks, captured } = setupKeys(null);
		await assert.rejects(
			async () =>
				callbacks.get("create_api_key")?.({
					type: "organisation",
					sub_type: "service",
					name: "k",
					scopes: ["logs.read"],
					periodic_reset: "weekly",
					periodic_reset_days: 14,
				}),
			(error: unknown) => {
				assert.ok(error instanceof z.ZodError);
				const issue = error.issues.find(
					(candidate) => candidate.path[0] === "periodic_reset_days",
				);
				assert.equal(
					issue?.message,
					"periodic_reset and periodic_reset_days are mutually exclusive",
				);
				return true;
			},
		);
		assert.equal(captured.createApiKey, undefined);
	});

	it("forwards only the deployment fields that were set on create_virtual_key", async () => {
		const { callbacks, captured } = setupKeys(null);
		await callbacks.get("create_virtual_key")?.({
			name: "k",
			provider: "azure-openai",
			key: "sk",
			deployment_configurations: [
				{ api_version: "v1", deployment_name: "a", alias: "only-alias" },
				{ api_version: "v2", deployment_name: "b", is_default: false },
				{ api_version: "v3", deployment_name: "c" },
			],
		});
		assert.deepEqual(
			(captured.createVirtualKey as { deploymentConfig: unknown })
				.deploymentConfig,
			[
				{ apiVersion: "v1", deploymentName: "a", alias: "only-alias" },
				{ apiVersion: "v2", deploymentName: "b", is_default: false },
				{ apiVersion: "v3", deploymentName: "c" },
			],
		);
	});

	it("forwards alias and is_default on update_virtual_key deployment configs", async () => {
		const { callbacks, captured } = setupKeys(null);
		await callbacks.get("update_virtual_key")?.({
			slug: "vk",
			deployment_configurations: [
				{
					api_version: "v1",
					deployment_name: "a",
					alias: "primary",
					is_default: true,
				},
				{ api_version: "v2", deployment_name: "b", is_default: false },
				{ api_version: "v3", deployment_name: "c", alias: "only-alias" },
			],
		});
		assert.deepEqual(
			(captured.updateVirtualKey as { deploymentConfig: unknown })
				.deploymentConfig,
			[
				{
					apiVersion: "v1",
					deploymentName: "a",
					alias: "primary",
					is_default: true,
				},
				{ apiVersion: "v2", deploymentName: "b", is_default: false },
				{ apiVersion: "v3", deploymentName: "c", alias: "only-alias" },
			],
		);
	});

	it("sends type and periodic_reset_days on create_api_key", async () => {
		const { callbacks, captured } = setupKeys(null);
		await callbacks.get("create_api_key")?.({
			type: "organisation",
			sub_type: "service",
			name: "k",
			scopes: ["logs.read"],
			credit_limit: 9,
			usage_limit_type: "tokens",
			periodic_reset_days: 30,
		});
		assert.deepEqual(usage(captured.createApiKey), {
			type: "tokens",
			periodic_reset_days: 30,
			credit_limit: 9,
		});
	});

	it("update_virtual_key swaps an existing cadence for periodic_reset_days", async () => {
		const { callbacks, captured } = setupKeys({
			type: "cost",
			credit_limit: 100,
			alert_threshold: 80,
			periodic_reset: "monthly",
		});
		await callbacks.get("update_virtual_key")?.({
			slug: "vk",
			periodic_reset_days: 7,
		});
		assert.deepEqual(usage(captured.updateVirtualKey), {
			type: "cost",
			credit_limit: 100,
			alert_threshold: 80,
			periodic_reset_days: 7,
		});
	});

	it("update_api_key changes only the type and keeps the rest", async () => {
		const { callbacks, captured } = setupKeys({
			type: "cost",
			credit_limit: 100,
			periodic_reset: "weekly",
		});
		await callbacks.get("update_api_key")?.({
			id: "550e8400-e29b-41d4-a716-446655440000",
			usage_limit_type: "tokens",
		});
		assert.deepEqual(usage(captured.updateApiKey), {
			type: "tokens",
			credit_limit: 100,
			periodic_reset: "weekly",
		});
	});

	it("rejects both cadences on update", async () => {
		const { callbacks } = setupKeys(null);
		await assert.rejects(
			async () =>
				callbacks.get("update_virtual_key")?.({
					slug: "vk",
					periodic_reset: "weekly",
					periodic_reset_days: 3,
				}),
			/mutually exclusive/,
		);
	});

	it("projects periodic_reset_days on get_virtual_key", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						getVirtualKey: async () => ({
							name: "k",
							slug: "vk",
							status: "active",
							note: null,
							usage_limits: {
								type: "cost",
								credit_limit: 10,
								alert_threshold: 5,
								periodic_reset: null,
								periodic_reset_days: 30,
							},
							rate_limits: null,
							reset_usage: null,
							created_at: "2026-01-01T00:00:00.000Z",
							model_config: {},
						}),
					},
				} as never,
			);
		});
		const result = (await callbacks.get("get_virtual_key")?.({
			slug: "vk",
		})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text ?? "{}");
		assert.deepEqual(payload.usage_limits, {
			type: "cost",
			credit_limit: 10,
			alert_threshold: 5,
			periodic_reset: null,
			periodic_reset_days: 30,
		});
	});

	it("projects next_usage_reset_at on get_virtual_key", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: {
						getVirtualKey: async () => ({
							name: "k",
							slug: "vk",
							status: "active",
							note: null,
							usage_limits: {
								type: "cost",
								credit_limit: 10,
								alert_threshold: 5,
								periodic_reset: null,
								periodic_reset_days: 30,
								next_usage_reset_at: "2026-12-01T00:00:00Z",
							},
							rate_limits: null,
							reset_usage: null,
							created_at: "2026-01-01T00:00:00.000Z",
							model_config: {},
						}),
					},
				} as never,
			);
		});
		const result = (await callbacks.get("get_virtual_key")?.({
			slug: "vk",
		})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text ?? "{}");
		assert.deepEqual(payload.usage_limits, {
			type: "cost",
			credit_limit: 10,
			alert_threshold: 5,
			periodic_reset: null,
			periodic_reset_days: 30,
			next_usage_reset_at: "2026-12-01T00:00:00Z",
		});
	});
});

// ---------------------------------------------------------------------------
// allowed_ips and get_api_key
// ---------------------------------------------------------------------------

describe("api key allowed_ips and get_api_key", () => {
	const KEY_ID = "550e8400-e29b-41d4-a716-446655440000";

	function setupFetch(responseBody: unknown) {
		const calls: Array<{ url: string; method: string; body?: string }> = [];
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			calls.push({
				url: String(input),
				method: init?.method ?? "GET",
				body: init?.body === undefined ? undefined : String(init.body),
			});
			return Response.json(responseBody);
		}) as typeof globalThis.fetch;
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(
				server as never,
				{
					keys: new KeysService("test-key", "https://api.example.com/v1"),
				} as never,
			);
		});
		return {
			calls,
			callbacks,
			restore: () => {
				globalThis.fetch = originalFetch;
			},
		};
	}

	it("create_api_key sends allowed_ips", async () => {
		const ctx = setupFetch({ id: "key_1", key: "secret" });
		try {
			await ctx.callbacks.get("create_api_key")?.({
				type: "organisation",
				sub_type: "service",
				name: "Pinned",
				scopes: [],
				allowed_ips: ["203.0.113.10", "198.51.100.0/24"],
			});
			const body = JSON.parse(ctx.calls[0]?.body ?? "{}");
			assert.deepEqual(body.allowed_ips, ["203.0.113.10", "198.51.100.0/24"]);
		} finally {
			ctx.restore();
		}
	});

	it("update_api_key sends an explicit null allowed_ips", async () => {
		const ctx = setupFetch({});
		try {
			await ctx.callbacks.get("update_api_key")?.({
				id: KEY_ID,
				allowed_ips: null,
			});
			const body = JSON.parse(ctx.calls[0]?.body ?? "{}");
			assert.equal("allowed_ips" in body, true);
			assert.equal(body.allowed_ips, null);
		} finally {
			ctx.restore();
		}
	});

	it("update_api_key omits allowed_ips when not provided", async () => {
		const ctx = setupFetch({});
		try {
			await ctx.callbacks.get("update_api_key")?.({ id: KEY_ID, name: "n" });
			const body = JSON.parse(ctx.calls[0]?.body ?? "{}");
			assert.equal("allowed_ips" in body, false);
		} finally {
			ctx.restore();
		}
	});

	it("get_api_key sends no query string and never returns the key value", async () => {
		const ctx = setupFetch({
			id: KEY_ID,
			key: "pk-made-up-raw-value",
			allowed_ips: ["203.0.113.10"],
		});
		try {
			const result = (await ctx.callbacks.get("get_api_key")?.({
				id: KEY_ID,
				reveal: true,
			})) as { content: Array<{ text: string }> };
			assert.equal(
				ctx.calls[0]?.url,
				`https://api.example.com/v1/api-keys/${KEY_ID}`,
			);
			const text = result.content[0]?.text ?? "{}";
			assert.equal(text.includes("pk-made-up-raw-value"), false);
			const payload = JSON.parse(text);
			assert.equal("key" in payload, false);
			assert.deepEqual(payload.allowed_ips, ["203.0.113.10"]);
		} finally {
			ctx.restore();
		}
	});

	it("get_api_key does not declare a reveal argument", () => {
		let schema: Record<string, unknown> = {};
		registerKeysTools(
			{
				registerTool(name: string, config: { inputSchema?: object }) {
					if (name === "get_api_key") {
						const input = config.inputSchema as {
							shape?: Record<string, unknown>;
						};
						schema = input.shape ?? (input as Record<string, unknown>);
					}
					return {};
				},
			} as never,
			{ keys: {} } as never,
		);
		assert.deepEqual(Object.keys(schema), ["id"]);
	});

	it("list_api_keys keeps allowed_ips in the lean projection", async () => {
		const ctx = setupFetch({
			total: 1,
			object: "list",
			data: [{ id: "key_1", allowed_ips: ["203.0.113.10"] }],
		});
		try {
			const result = (await ctx.callbacks.get("list_api_keys")?.({})) as {
				content: Array<{ text: string }>;
			};
			const payload = JSON.parse(result.content[0]?.text ?? "{}");
			assert.deepEqual(payload.api_keys[0].allowed_ips, ["203.0.113.10"]);
		} finally {
			ctx.restore();
		}
	});
});

// ---------------------------------------------------------------------------
// MT7: guards that hand mutation testing found unpinned
// ---------------------------------------------------------------------------

describe("keys tools mutation-testing guards", () => {
	const KEY_ID = "550e8400-e29b-41d4-a716-446655440000";

	function setup(keys: Record<string, unknown>) {
		return registerToolCallbacks((server) => {
			registerKeysTools(server as never, { keys } as never);
		});
	}

	function text(result: unknown): Record<string, unknown> {
		const content = (result as { content: Array<{ text: string }> }).content;
		return JSON.parse(content[0]?.text ?? "{}") as Record<string, unknown>;
	}

	describe("create_virtual_key secret_mappings key requirement", () => {
		const keyless = {
			name: "n",
			provider: "openai",
		};

		it("rejects a model_config-only mapping when key is omitted", async () => {
			const callbacks = setup({
				createVirtualKey: async () => {
					throw new Error("should not be called");
				},
			});
			await assert.rejects(
				() =>
					callbacks.get("create_virtual_key")?.({
						...keyless,
						secret_mappings: [
							{
								target_field: "model_config.api_key",
								secret_reference_id: "s1",
							},
						],
					}) as Promise<unknown>,
				(error: Error) => {
					assert.doesNotMatch(error.message, /should not be called/);
					assert.match(error.message, /key or a secret_mappings entry/);
					return true;
				},
			);
		});

		it("accepts a key mapping alongside a model_config mapping", async () => {
			const callbacks = setup({
				createVirtualKey: async () => ({ success: true, data: { slug: "s" } }),
			});
			const result = await callbacks.get("create_virtual_key")?.({
				...keyless,
				secret_mappings: [
					{ target_field: "model_config.region", secret_reference_id: "s0" },
					{ target_field: "key", secret_reference_id: "s1" },
				],
			});
			assert.equal(text(result).slug, "s");
		});

		it("rejects a target_field that only shares the model_config prefix", async () => {
			const callbacks = setup({
				createVirtualKey: async () => {
					throw new Error("should not be called");
				},
			});
			await assert.rejects(
				() =>
					callbacks.get("create_virtual_key")?.({
						...keyless,
						key: "sk-test",
						secret_mappings: [
							{ target_field: "model_configX", secret_reference_id: "s1" },
						],
					}) as Promise<unknown>,
				(error: Error) => {
					assert.doesNotMatch(error.message, /should not be called/);
					assert.match(error.message, /target_field/);
					return true;
				},
			);
		});
	});

	it("create_virtual_key prefers data.slug over a top-level slug", async () => {
		const callbacks = setup({
			createVirtualKey: async () => ({
				success: true,
				data: { slug: "nested" },
				slug: "top",
			}),
		});
		const result = await callbacks.get("create_virtual_key")?.({
			name: "n",
			provider: "openai",
			key: "sk-test",
		});
		assert.equal(text(result).slug, "nested");
	});

	it("update_api_key rejects both reset cadences before reading or writing", async () => {
		const callbacks = setup({
			getApiKey: async () => {
				throw new Error("should not read");
			},
			updateApiKey: async () => {
				throw new Error("should not write");
			},
		});
		await assert.rejects(
			() =>
				callbacks.get("update_api_key")?.({
					id: KEY_ID,
					periodic_reset: "weekly",
					periodic_reset_days: 3,
				}) as Promise<unknown>,
			/mutually exclusive/,
		);
	});

	describe("update_api_key payload", () => {
		function capture() {
			const state: { payload?: Record<string, unknown> } = {};
			const callbacks = setup({
				getApiKey: async () => ({ usage_limits: null }),
				updateApiKey: async (_id: string, payload: Record<string, unknown>) => {
					state.payload = payload;
					return { success: true };
				},
			});
			return { state, callbacks };
		}

		it("forwards reset_usage=false", async () => {
			const { state, callbacks } = capture();
			await callbacks.get("update_api_key")?.({
				id: KEY_ID,
				reset_usage: false,
			});
			assert.equal("reset_usage" in (state.payload ?? {}), true);
			assert.equal(state.payload?.reset_usage, false);
		});

		it("builds defaults from default_metadata alone", async () => {
			const { state, callbacks } = capture();
			await callbacks.get("update_api_key")?.({
				id: KEY_ID,
				default_metadata: { team: "a" },
			});
			assert.deepEqual(state.payload?.defaults, {
				metadata: { team: "a" },
			});
		});

		it("builds defaults from default_allow_config_override alone, including false", async () => {
			const { state, callbacks } = capture();
			await callbacks.get("update_api_key")?.({
				id: KEY_ID,
				default_allow_config_override: false,
			});
			assert.deepEqual(state.payload?.defaults, {
				allow_config_override: false,
			});
		});

		it("leaves defaults undefined when no default_* field is given", async () => {
			const { state, callbacks } = capture();
			await callbacks.get("update_api_key")?.({ id: KEY_ID, name: "n" });
			assert.equal(state.payload?.defaults, undefined);
		});

		it("forwards an explicit null rotation_policy and omits it when absent", async () => {
			const { state, callbacks } = capture();
			await callbacks.get("update_api_key")?.({
				id: KEY_ID,
				rotation_policy: null,
			});
			assert.equal("rotation_policy" in (state.payload ?? {}), true);
			assert.equal(state.payload?.rotation_policy, null);

			await callbacks.get("update_api_key")?.({ id: KEY_ID, name: "n" });
			assert.equal("rotation_policy" in (state.payload ?? {}), false);
		});
	});

	it("rotate_api_key forwards key_transition_period_ms and returns the expiry", async () => {
		let captured: unknown[] = [];
		const callbacks = setup({
			rotateApiKey: async (...args: unknown[]) => {
				captured = args;
				return {
					id: KEY_ID,
					key: "new-secret",
					key_transition_expires_at: "2026-12-12T01:00:00.000Z",
				};
			},
		});
		const payload = text(
			await callbacks.get("rotate_api_key")?.({
				id: KEY_ID,
				key_transition_period_ms: 3_600_000,
			}),
		);
		assert.deepEqual(captured, [
			KEY_ID,
			{ key_transition_period_ms: 3_600_000 },
		]);
		assert.equal(payload.id, KEY_ID);
		assert.equal(payload.key, "new-secret");
		assert.equal(payload.key_transition_expires_at, "2026-12-12T01:00:00.000Z");
	});
});

describe("key next_usage_reset_at", () => {
	const AT = "2031-01-01T00:00:00Z";
	const STORED = "2030-01-01T00:00:00Z";
	const ID = "550e8400-e29b-41d4-a716-446655440000";
	const stored = {
		type: "cost",
		credit_limit: 10,
		periodic_reset: "monthly",
		next_usage_reset_at: STORED,
	};

	const tools = [
		{
			name: "create_virtual_key",
			args: { name: "k", provider: "openai", key: "made-up" },
		},
		{ name: "update_virtual_key", args: { slug: "vk" } },
		{
			name: "create_api_key",
			args: {
				name: "k",
				type: "organisation",
				sub_type: "service",
				organisation_id: "org-1",
				scopes: ["logs.view"],
			},
		},
		{ name: "update_api_key", args: { id: ID } },
	];

	function setup() {
		const sent: Array<Record<string, unknown> | undefined> = [];
		const schemas = new Map<string, z.ZodRawShape>();
		const write = async (...args: unknown[]) => {
			const body = args.at(-1) as { usage_limits?: Record<string, unknown> };
			sent.push(body.usage_limits);
			return { success: true, data: { slug: "vk" } };
		};
		const keys = {
			createVirtualKey: write,
			updateVirtualKey: write,
			createApiKey: write,
			updateApiKey: write,
			getVirtualKey: async () => ({ usage_limits: stored }),
			getApiKey: async () => ({ usage_limits: stored }),
		};
		const callbacks = registerToolCallbacks((server) => {
			registerKeysTools(server as never, { keys } as never);
		});
		registerKeysTools(
			{
				registerTool(name: string, config: { inputSchema: z.ZodRawShape }) {
					schemas.set(name, config.inputSchema);
					return {};
				},
			} as never,
			{ keys } as never,
		);
		return { sent, callbacks, schemas };
	}

	for (const { name, args } of tools) {
		it(`${name} sends a supplied value and validates it`, async () => {
			const { sent, callbacks, schemas } = setup();
			await callbacks.get(name)?.({ ...args, next_usage_reset_at: AT });
			assert.equal(sent[0]?.next_usage_reset_at, AT);

			const field = schemas.get(name)?.next_usage_reset_at as z.ZodType;
			assert.equal(field.safeParse(AT).success, true);
			assert.equal(field.safeParse(undefined).success, true);
			for (const bad of ["tomorrow", "2031-01-01", null]) {
				assert.equal(field.safeParse(bad).success, false, String(bad));
			}
		});
	}

	for (const { name, args } of tools.filter((tool) =>
		tool.name.startsWith("create_"),
	)) {
		it(`${name} leaves it out when not supplied`, async () => {
			const { sent, callbacks } = setup();
			await callbacks.get(name)?.({ ...args, credit_limit: 5 });
			assert.ok(sent[0] && !("next_usage_reset_at" in sent[0]));
		});
	}

	for (const { name, args } of tools.filter((tool) =>
		tool.name.startsWith("update_"),
	)) {
		it(`${name} keeps the stored value, and a supplied one wins with a cadence change`, async () => {
			const { sent, callbacks } = setup();
			await callbacks.get(name)?.({ ...args, credit_limit: 5 });
			assert.equal(sent[0]?.next_usage_reset_at, STORED);
			await callbacks.get(name)?.({
				...args,
				periodic_reset: "weekly",
				next_usage_reset_at: AT,
			});
			assert.equal(sent[1]?.next_usage_reset_at, AT);
			assert.equal(sent[1]?.periodic_reset, "weekly");
		});
	}
});
