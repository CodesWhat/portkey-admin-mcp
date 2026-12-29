/**
 * Unit tests for tool modules that previously had zero coverage:
 * - collections.tools.ts
 * - labels.tools.ts
 * - partials.tools.ts
 * - providers.tools.ts
 * - integrations.tools.ts
 *
 * Each module is exercised against a stubbed service following the same
 * stub-service pattern as unit.test.ts.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BaseService } from "../src/services/base.service.js";
import { CollectionsService } from "../src/services/collections.service.js";
import { IntegrationsService } from "../src/services/integrations.service.js";
import { LabelsService } from "../src/services/labels.service.js";
import { PartialsService } from "../src/services/partials.service.js";
import { ProvidersService } from "../src/services/providers.service.js";
import { registerCollectionsTools } from "../src/tools/collections.tools.js";
import { registerIntegrationsTools } from "../src/tools/integrations.tools.js";
import { registerLabelsTools } from "../src/tools/labels.tools.js";
import { registerPartialsTools } from "../src/tools/partials.tools.js";
import { registerPromptsTools } from "../src/tools/prompts.tools.js";
import { registerProvidersTools } from "../src/tools/providers.tools.js";
import {
	parseToolResult,
	registerToolCallbacks,
} from "./helpers/tool-registry.js";

// ---------------------------------------------------------------------------
// Shared test helpers (mirrors the pattern in unit.test.ts)
// ---------------------------------------------------------------------------

type CapturedRequest = {
	method: "GET" | "POST" | "PUT" | "DELETE";
	path: string;
	params?: object;
	body?: unknown;
};

async function captureServiceRequest(
	invoke: () => Promise<unknown>,
): Promise<CapturedRequest> {
	const basePrototype = BaseService.prototype as unknown as {
		get: (path: string, params?: object) => Promise<unknown>;
		post: (path: string, body?: unknown) => Promise<unknown>;
		put: (path: string, body?: unknown) => Promise<unknown>;
		delete: (path: string, params?: object) => Promise<unknown>;
	};
	const originalMethods = {
		get: basePrototype.get,
		post: basePrototype.post,
		put: basePrototype.put,
		delete: basePrototype.delete,
	};
	let captured: CapturedRequest | undefined;

	basePrototype.get = async (path: string, params?: object) => {
		captured = { method: "GET", path, params };
		return {};
	};
	basePrototype.post = async (path: string, body?: unknown) => {
		captured = { method: "POST", path, body };
		return {};
	};
	basePrototype.put = async (path: string, body?: unknown) => {
		captured = { method: "PUT", path, body };
		return {};
	};
	basePrototype.delete = async (path: string, params?: object) => {
		captured = { method: "DELETE", path, params };
		return {};
	};

	// Alias the /v2 helpers onto the same capture functions so a service that
	// moves to the /v2 base cannot fall through to a real network request.
	const v2Prototype = basePrototype as unknown as Record<string, unknown>;
	const originalV2Methods = {
		getV2: v2Prototype.getV2,
		postV2: v2Prototype.postV2,
		putV2: v2Prototype.putV2,
		deleteV2: v2Prototype.deleteV2,
	};
	v2Prototype.getV2 = basePrototype.get;
	v2Prototype.postV2 = basePrototype.post;
	v2Prototype.putV2 = basePrototype.put;
	v2Prototype.deleteV2 = basePrototype.delete;

	try {
		await invoke();
		assert.ok(captured, "expected a service request to be captured");
		return captured;
	} finally {
		basePrototype.get = originalMethods.get;
		basePrototype.post = originalMethods.post;
		basePrototype.put = originalMethods.put;
		basePrototype.delete = originalMethods.delete;
		Object.assign(v2Prototype, originalV2Methods);
	}
}

// ---------------------------------------------------------------------------
// prompts.tools.ts
// ---------------------------------------------------------------------------

describe("prompts tools — pagination defaults", () => {
	it("starts at page 0 when page_size is provided without current_page", async () => {
		const listCalls: unknown[] = [];
		const allPrompts = ["one", "two", "three"].map((slug, index) => ({
			id: `prompt-${index + 1}`,
			name: `Prompt ${index + 1}`,
			slug,
			collection_id: "collection-1",
			created_at: "2026-01-01T00:00:00.000Z",
			last_updated_at: "2026-01-02T00:00:00.000Z",
			object: "prompt" as const,
		}));
		const callbacks = registerToolCallbacks((server) => {
			registerPromptsTools(
				server as never,
				{
					prompts: {
						listPrompts: async (params: {
							current_page?: number;
							page_size?: number;
						}) => {
							listCalls.push(params);
							return {
								object: "list" as const,
								total: allPrompts.length,
								data:
									params.current_page === undefined
										? allPrompts
										: allPrompts.slice(0, params.page_size),
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("list_prompts");
		assert.ok(cb, "list_prompts should be registered");

		const result = (await cb({ page_size: 2 })) as {
			content: Array<{ text: string }>;
		};
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			current_page?: number;
			returned_count?: number;
			has_more?: boolean;
			prompts?: Array<Record<string, unknown>>;
		};

		assert.deepEqual(listCalls, [{ page_size: 2, current_page: 0 }]);
		assert.equal(payload.current_page, 0);
		assert.equal(payload.returned_count, 2);
		assert.equal(payload.has_more, true);
		assert.equal(payload.prompts?.length, 2);
	});
});

// ---------------------------------------------------------------------------
// collections.tools.ts
// ---------------------------------------------------------------------------

describe("collections tools — request payload assembly", () => {
	it("create_collection sends name and workspace_id to the service", async () => {
		const createCalls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerCollectionsTools(
				server as never,
				{
					collections: {
						createCollection: async (payload: unknown) => {
							createCalls.push(payload);
							return {
								id: "col_abc",
								slug: "my-collection",
								object: "collection",
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_collection");
		assert.ok(cb, "create_collection should be registered");

		await cb({ name: "my-collection", workspace_id: "ws_123" });

		assert.deepEqual(createCalls, [
			{ name: "my-collection", workspace_id: "ws_123" },
		]);
	});

	it("update_collection forwards only the provided fields", async () => {
		const updateCalls: Array<{ id: string; body: unknown }> = [];
		const callbacks = registerToolCallbacks((server) => {
			registerCollectionsTools(
				server as never,
				{
					collections: {
						updateCollection: async (id: string, body: unknown) => {
							updateCalls.push({ id, body });
							return {};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("update_collection");
		assert.ok(cb, "update_collection should be registered");

		await cb({ collection_id: "col_abc", name: "renamed" });

		assert.equal(updateCalls.length, 1);
		assert.equal(updateCalls[0]?.id, "col_abc");
		assert.deepEqual(updateCalls[0]?.body, {
			name: "renamed",
			description: undefined,
		});
	});
});

describe("collections tools — curated list_collections response", () => {
	it("returns only curated fields (no raw object wrapper)", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerCollectionsTools(
				server as never,
				{
					collections: {
						listCollections: async () => ({
							object: "list",
							total: 1,
							data: [
								{
									id: "col_1",
									name: "Sample app",
									slug: "sample-app",
									workspace_id: "ws_1",
									created_at: "2026-01-01T00:00:00.000Z",
									last_updated_at: "2026-01-02T00:00:00.000Z",
									description: "sample-app prompts",
									object: "collection",
								},
							],
						}),
					},
				} as never,
			);
		});

		const cb = callbacks.get("list_collections");
		assert.ok(cb, "list_collections should be registered");

		const result = (await cb({})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			total?: number;
			object?: string;
			collections?: Array<Record<string, unknown>>;
		};

		assert.equal(payload.total, 1);
		assert.equal(payload.object, undefined);
		assert.deepEqual(payload.collections, [
			{
				id: "col_1",
				name: "Sample app",
				slug: "sample-app",
				workspace_id: "ws_1",
				created_at: "2026-01-01T00:00:00.000Z",
				last_updated_at: "2026-01-02T00:00:00.000Z",
			},
		]);
	});
});

describe("collections tools — list_collections pagination", () => {
	const listCalls = async (params: Record<string, unknown>) => {
		const calls: Array<Record<string, unknown> | undefined> = [];
		const callbacks = registerToolCallbacks((server) => {
			registerCollectionsTools(
				server as never,
				{
					collections: {
						listCollections: async (p?: Record<string, unknown>) => {
							calls.push(p);
							return { object: "list", total: 0, data: [] };
						},
					},
				} as never,
			);
		});
		const cb = callbacks.get("list_collections");
		assert.ok(cb, "list_collections should be registered");
		await cb(params);
		return calls;
	};

	it("sends current_page 0 when page_size is set alone", async () => {
		const calls = await listCalls({ page_size: 1 });
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.page_size, 1);
		assert.equal(calls[0]?.current_page, 0);
	});

	it("preserves an explicit current_page", async () => {
		const calls = await listCalls({ page_size: 5, current_page: 2 });
		assert.equal(calls[0]?.page_size, 5);
		assert.equal(calls[0]?.current_page, 2);
	});

	it("preserves search and workspace_id filters", async () => {
		const calls = await listCalls({
			page_size: 3,
			search: "hour",
			workspace_id: "ws_1",
		});
		assert.deepEqual(calls[0], {
			page_size: 3,
			current_page: 0,
			search: "hour",
			workspace_id: "ws_1",
		});
	});

	it("sends no current_page when no paging params are given", async () => {
		const calls = await listCalls({});
		assert.equal(calls[0]?.current_page, undefined);
		assert.equal(calls[0]?.page_size, undefined);
	});
});

describe("collections tools — get_collection curated response", () => {
	it("returns the curated collection fields", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerCollectionsTools(
				server as never,
				{
					collections: {
						getCollection: async (_id: string) => ({
							id: "col_1",
							name: "Sample app",
							slug: "sample-app",
							workspace_id: "ws_1",
							created_at: "2026-01-01T00:00:00.000Z",
							last_updated_at: "2026-01-02T00:00:00.000Z",
							description: "hidden",
							object: "collection",
						}),
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_collection");
		assert.ok(cb, "get_collection should be registered");

		const result = (await cb({ collection_id: "col_1" })) as {
			content: Array<{ text: string }>;
		};
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			id?: string;
			name?: string;
			object?: string;
			description?: string;
		};

		assert.equal(payload.id, "col_1");
		assert.equal(payload.name, "Sample app");
		assert.equal(payload.object, undefined);
		assert.equal(payload.description, undefined);
	});
});

describe("collections tools — path encoding", () => {
	it("encodes collection_id with slashes and spaces in getCollection path", async () => {
		const req = await captureServiceRequest(() =>
			new CollectionsService("test-key").getCollection("col/one two"),
		);
		assert.equal(req.method, "GET");
		assert.equal(req.path, "/collections/col%2Fone%20two");
	});

	it("encodes collection_id with slashes and spaces in deleteCollection path", async () => {
		const req = await captureServiceRequest(() =>
			new CollectionsService("test-key").deleteCollection("col/one two"),
		);
		assert.equal(req.method, "DELETE");
		assert.equal(req.path, "/collections/col%2Fone%20two");
	});
});

// ---------------------------------------------------------------------------
// labels.tools.ts
// ---------------------------------------------------------------------------

describe("labels tools — create_prompt_label payload assembly", () => {
	it("sends all fields to the service when both scope ids provided", async () => {
		const createCalls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerLabelsTools(
				server as never,
				{
					labels: {
						createLabel: async (payload: unknown) => {
							createCalls.push(payload);
							return { id: "lbl_1" };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_prompt_label");
		assert.ok(cb, "create_prompt_label should be registered");

		await cb({
			name: "production",
			organisation_id: "org_1",
			workspace_id: "ws_1",
			description: "live traffic",
			color_code: "#FF5733",
		});

		assert.deepEqual(createCalls, [
			{
				name: "production",
				organisation_id: "org_1",
				workspace_id: "ws_1",
				description: "live traffic",
				color_code: "#FF5733",
			},
		]);
	});

	it("returns an error result when neither organisation_id nor workspace_id is provided", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerLabelsTools(
				server as never,
				{
					labels: {
						createLabel: async () => {
							throw new Error("should not be called");
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_prompt_label");
		assert.ok(cb, "create_prompt_label should be registered");

		// registerLabelsTools alone (unlike registerAllTools) does not apply
		// wrapToolCallback, so the raw z.ZodError from
		// createPromptLabelSchema.parse() rejects the call directly instead of
		// being formatted into an isError result. See tests/unit.test.ts's
		// "ZodError formatting through wrapToolCallback" for the formatted
		// client-visible message.
		await assert.rejects(
			() => cb({ name: "missing-scope" }),
			(error: Error) => {
				assert.doesNotMatch(error.message, /should not be called/);
				assert.match(error.message, /organisation_id|workspace_id/);
				return true;
			},
		);
	});
});

describe("labels tools — curated list_prompt_labels response", () => {
	it("returns curated label fields with pagination total", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerLabelsTools(
				server as never,
				{
					labels: {
						listLabels: async () => ({
							total: 2,
							data: [
								{
									id: "lbl_1",
									name: "production",
									description: "live",
									color_code: "#FF5733",
									is_universal: true,
									status: "active",
									organisation_id: "org_1",
									workspace_id: "ws_1",
									created_at: "2026-01-01T00:00:00.000Z",
									last_updated_at: "2026-01-02T00:00:00.000Z",
								},
								{
									id: "lbl_2",
									name: "staging",
									description: undefined,
									color_code: undefined,
									is_universal: false,
									status: "active",
									organisation_id: "org_1",
									workspace_id: undefined,
									created_at: "2026-01-03T00:00:00.000Z",
									last_updated_at: "2026-01-04T00:00:00.000Z",
								},
							],
						}),
					},
				} as never,
			);
		});

		const cb = callbacks.get("list_prompt_labels");
		assert.ok(cb, "list_prompt_labels should be registered");

		const result = (await cb({})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			total?: number;
			labels?: Array<Record<string, unknown>>;
		};

		assert.equal(payload.total, 2);
		assert.equal(payload.labels?.length, 2);
		assert.equal(payload.labels?.[0]?.id, "lbl_1");
		assert.equal(payload.labels?.[0]?.name, "production");
		assert.equal(payload.labels?.[0]?.is_universal, true);
		assert.equal(payload.labels?.[1]?.id, "lbl_2");
	});
});

describe("labels tools — path encoding", () => {
	it("encodes label_id with slashes and spaces in getLabel path", async () => {
		const req = await captureServiceRequest(() =>
			new LabelsService("test-key").getLabel("lbl/one two", {}),
		);
		assert.equal(req.method, "GET");
		assert.equal(req.path, "/labels/lbl%2Fone%20two");
	});

	it("encodes label_id with slashes and spaces in deleteLabel path", async () => {
		const req = await captureServiceRequest(() =>
			new LabelsService("test-key").deleteLabel("lbl/one two"),
		);
		assert.equal(req.method, "DELETE");
		assert.equal(req.path, "/labels/lbl%2Fone%20two");
	});
});

// ---------------------------------------------------------------------------
// partials.tools.ts
// ---------------------------------------------------------------------------

describe("partials tools — create_prompt_partial payload assembly", () => {
	it("sends all fields including optional workspace_id and version_description", async () => {
		const createCalls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerPartialsTools(
				server as never,
				{
					partials: {
						createPromptPartial: async (payload: unknown) => {
							createCalls.push(payload);
							return {
								id: "par_1",
								slug: "system-prompt",
								version_id: "pv_1",
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_prompt_partial");
		assert.ok(cb, "create_prompt_partial should be registered");

		await cb({
			name: "system-prompt",
			string: "You are a helpful assistant.",
			workspace_id: "ws_1",
			version_description: "initial draft",
		});

		assert.deepEqual(createCalls, [
			{
				name: "system-prompt",
				string: "You are a helpful assistant.",
				workspace_id: "ws_1",
				version_description: "initial draft",
			},
		]);
	});
});

describe("partials tools — curated list_prompt_partials response", () => {
	it("returns total count and curated partial fields without raw object wrapper", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerPartialsTools(
				server as never,
				{
					partials: {
						listPromptPartials: async () => [
							{
								id: "par_1",
								slug: "sys-prompt",
								name: "System Prompt",
								collection_id: "col_1",
								status: "active",
								created_at: "2026-01-01T00:00:00.000Z",
								last_updated_at: "2026-01-02T00:00:00.000Z",
								object: "partial" as const,
							},
						],
					},
				} as never,
			);
		});

		const cb = callbacks.get("list_prompt_partials");
		assert.ok(cb, "list_prompt_partials should be registered");

		const result = (await cb({})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			total?: number;
			partials?: Array<Record<string, unknown>>;
		};

		assert.equal(payload.total, 1);
		assert.deepEqual(payload.partials, [
			{
				id: "par_1",
				slug: "sys-prompt",
				name: "System Prompt",
				collection_id: "col_1",
				status: "active",
				created_at: "2026-01-01T00:00:00.000Z",
				last_updated_at: "2026-01-02T00:00:00.000Z",
			},
		]);
	});
});

describe("partials tools — get_prompt_partial curated response", () => {
	it("returns the full partial detail including string and version metadata", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerPartialsTools(
				server as never,
				{
					partials: {
						getPromptPartial: async (_id: string) => ({
							id: "par_1",
							slug: "sys-prompt",
							name: "System Prompt",
							collection_id: "col_1",
							string: "You are a helpful assistant.",
							version: 2,
							version_description: "refined",
							prompt_partial_version_id: "pv_2",
							status: "active",
							created_at: "2026-01-01T00:00:00.000Z",
							last_updated_at: "2026-01-02T00:00:00.000Z",
						}),
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_prompt_partial");
		assert.ok(cb, "get_prompt_partial should be registered");

		const result = (await cb({
			prompt_partial_id: "par_1",
		})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			id?: string;
			slug?: string;
			string?: string;
			version?: number;
			prompt_partial_version_id?: string;
		};

		assert.equal(payload.id, "par_1");
		assert.equal(payload.slug, "sys-prompt");
		assert.equal(payload.string, "You are a helpful assistant.");
		assert.equal(payload.version, 2);
		assert.equal(payload.prompt_partial_version_id, "pv_2");
	});
});

describe("partials tools — list_partial_versions content preview truncation", () => {
	it("truncates strings longer than 200 characters in content_preview", async () => {
		const longString = "x".repeat(300);
		const callbacks = registerToolCallbacks((server) => {
			registerPartialsTools(
				server as never,
				{
					partials: {
						listPartialVersions: async (_id: string) => [
							{
								prompt_partial_id: "par_1",
								prompt_partial_version_id: "pv_1",
								slug: "sys-prompt",
								version: "1",
								string: longString,
								description: "first",
								created_at: "2026-01-01T00:00:00.000Z",
								prompt_version_status: "active",
								object: "partial" as const,
							},
						],
					},
				} as never,
			);
		});

		const cb = callbacks.get("list_partial_versions");
		assert.ok(cb, "list_partial_versions should be registered");

		const result = (await cb({
			prompt_partial_id: "par_1",
		})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			versions?: Array<{ content_preview?: string }>;
		};

		const preview = payload.versions?.[0]?.content_preview ?? "";
		assert.equal(preview.length, 203); // 200 chars + "..."
		assert.ok(preview.endsWith("..."));
	});

	it("does not truncate strings at or under 200 characters", async () => {
		const shortString = "short content";
		const callbacks = registerToolCallbacks((server) => {
			registerPartialsTools(
				server as never,
				{
					partials: {
						listPartialVersions: async (_id: string) => [
							{
								prompt_partial_id: "par_1",
								prompt_partial_version_id: "pv_1",
								slug: "sys-prompt",
								version: "1",
								string: shortString,
								description: "first",
								created_at: "2026-01-01T00:00:00.000Z",
								prompt_version_status: "active",
								object: "partial" as const,
							},
						],
					},
				} as never,
			);
		});

		const cb = callbacks.get("list_partial_versions");
		assert.ok(cb, "list_partial_versions should be registered");

		const result = (await cb({
			prompt_partial_id: "par_1",
		})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			versions?: Array<{ content_preview?: string }>;
		};

		assert.equal(payload.versions?.[0]?.content_preview, shortString);
	});
});

describe("partials tools — path encoding", () => {
	it("encodes prompt_partial_id with slashes and spaces in getPromptPartial path", async () => {
		const req = await captureServiceRequest(() =>
			new PartialsService("test-key").getPromptPartial("par/one two"),
		);
		assert.equal(req.method, "GET");
		assert.equal(req.path, "/prompts/partials/par%2Fone%20two");
	});

	it("encodes prompt_partial_id with slashes and spaces in deletePromptPartial path", async () => {
		const req = await captureServiceRequest(() =>
			new PartialsService("test-key").deletePromptPartial("par/one two"),
		);
		assert.equal(req.method, "DELETE");
		assert.equal(req.path, "/prompts/partials/par%2Fone%20two");
	});
});

// ---------------------------------------------------------------------------
// providers.tools.ts
// ---------------------------------------------------------------------------

describe("providers tools — create_provider payload assembly", () => {
	it("sends name, integration_id, and usage/rate limits to the service", async () => {
		const createCalls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerProvidersTools(
				server as never,
				{
					providers: {
						createProvider: async (payload: unknown) => {
							createCalls.push(payload);
							return { id: "prov_1", slug: "my-openai" };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_provider");
		assert.ok(cb, "create_provider should be registered");

		await cb({
			name: "My OpenAI",
			integration_id: "openai",
			workspace_id: "ws_1",
			slug: "my-openai",
			note: "primary key",
			credit_limit: 100,
			alert_threshold: 80,
			usage_limit_type: "cost",
			periodic_reset: "monthly",
			rate_limit_value: 60,
			rate_limit_unit: "rpm",
			expires_at: "2027-01-01T00:00:00.000Z",
		});

		assert.deepEqual(createCalls, [
			{
				name: "My OpenAI",
				integration_id: "openai",
				workspace_id: "ws_1",
				slug: "my-openai",
				note: "primary key",
				usage_limits: {
					type: "cost",
					credit_limit: 100,
					alert_threshold: 80,
					periodic_reset: "monthly",
				},
				rate_limits: [
					{
						type: "requests",
						unit: "rpm",
						value: 60,
					},
				],
				expires_at: "2027-01-01T00:00:00.000Z",
			},
		]);
	});

	it("rejects a half rate-limit pair before calling the service", async () => {
		const createCalls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerProvidersTools(
				server as never,
				{
					providers: {
						createProvider: async (payload: unknown) => {
							createCalls.push(payload);
							return { id: "prov_2", slug: "no-rl" };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_provider");
		assert.ok(cb, "create_provider should be registered");

		await assert.rejects(
			async () =>
				cb({ name: "Half", integration_id: "openai", rate_limit_value: 60 }),
			/rate_limit_value and rate_limit_unit must be provided together/,
		);
		await assert.rejects(async () =>
			cb({ name: "Half", integration_id: "openai", rate_limit_unit: "rpm" }),
		);
		assert.equal(createCalls.length, 0);
	});
});

describe("providers tools — update_provider limit inputs", () => {
	let readCount = 0;
	const existing = {
		type: "tokens",
		credit_limit: 1000,
		alert_threshold: 900,
		periodic_reset: "weekly",
	};

	function setup() {
		const updateCalls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerProvidersTools(
				server as never,
				{
					providers: {
						getProvider: async () => {
							readCount += 1;
							return { usage_limits: existing };
						},
						updateProvider: async (slug: string, payload: unknown) => {
							updateCalls.push({ slug, payload });
							return { id: "prov_1", slug };
						},
					},
				} as never,
			);
		});
		const cb = callbacks.get("update_provider");
		assert.ok(cb, "update_provider should be registered");
		return { cb, updateCalls };
	}

	it("forwards modifier-only updates merged onto the existing limits", async () => {
		readCount = 0;
		const { cb, updateCalls } = setup();
		await cb({ slug: "my-openai", periodic_reset: "monthly" });
		await cb({ slug: "my-openai", usage_limit_type: "cost" });
		await cb({ slug: "my-openai", alert_threshold: 50 });
		assert.equal(readCount, 3);
		assert.deepEqual(
			updateCalls.map((call) =>
				JSON.parse(
					JSON.stringify(
						(call as { payload: { usage_limits: unknown } }).payload
							.usage_limits,
					),
				),
			),
			[
				{ ...existing, periodic_reset: "monthly" },
				{ ...existing, type: "cost" },
				{ ...existing, alert_threshold: 50 },
			],
		);
	});

	it("keeps periodic_reset_days and drops it for an explicit periodic_reset", async () => {
		const days = {
			type: "cost",
			credit_limit: 10,
			periodic_reset: null,
			periodic_reset_days: 30,
		};
		const calls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerProvidersTools(
				server as never,
				{
					providers: {
						getProvider: async () => ({ usage_limits: days }),
						updateProvider: async (_slug: string, payload: unknown) => {
							calls.push(payload);
							return { id: "prov_1" };
						},
					},
				} as never,
			);
		});
		const cb = callbacks.get("update_provider");
		assert.ok(cb);
		await cb({ slug: "my-openai", alert_threshold: 5 });
		await cb({ slug: "my-openai", periodic_reset: "weekly" });
		const sent = calls.map((c) => JSON.parse(JSON.stringify(c)).usage_limits);
		assert.deepEqual(sent, [
			{
				type: "cost",
				credit_limit: 10,
				alert_threshold: 5,
				periodic_reset_days: 30,
			},
			{ type: "cost", credit_limit: 10, periodic_reset: "weekly" },
		]);
	});

	it("does no read and sends no usage_limits on unrelated updates", async () => {
		readCount = 0;
		const { cb, updateCalls } = setup();
		await cb({ slug: "my-openai", name: "Renamed" });
		assert.equal(readCount, 0);
		assert.equal(
			(updateCalls[0] as { payload: { usage_limits?: unknown } }).payload
				.usage_limits,
			undefined,
		);
	});

	it("rejects a half rate-limit pair before calling the service", async () => {
		const { cb, updateCalls } = setup();
		await assert.rejects(
			async () => cb({ slug: "my-openai", rate_limit_value: 60 }),
			/must be provided together/,
		);
		await assert.rejects(async () =>
			cb({ slug: "my-openai", rate_limit_unit: "rph" }),
		);
		assert.equal(updateCalls.length, 0);
	});

	it("forwards a complete rate-limit pair", async () => {
		const { cb, updateCalls } = setup();
		await cb({
			slug: "my-openai",
			rate_limit_value: 30,
			rate_limit_unit: "rph",
		});
		assert.deepEqual(
			(updateCalls[0] as { payload: { rate_limits: unknown } }).payload
				.rate_limits,
			[{ type: "requests", unit: "rph", value: 30 }],
		);
	});
});

describe("providers tools — curated get_provider response", () => {
	it("returns provider fields with usage and rate limits, omits raw API wrapper", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerProvidersTools(
				server as never,
				{
					providers: {
						getProvider: async (_slug: string, _wsId?: string) => ({
							name: "My OpenAI",
							slug: "my-openai",
							integration_id: "openai",
							status: "active" as const,
							note: "primary",
							usage_limits: {
								credit_limit: 100,
								alert_threshold: 80,
								periodic_reset: "monthly" as const,
								type: "cost" as const,
							},
							rate_limits: [
								{
									type: "requests" as const,
									unit: "rpm" as const,
									value: 60,
								},
							],
							reset_usage: null,
							expires_at: null,
							created_at: "2026-01-01T00:00:00.000Z",
							object: "provider" as const,
						}),
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_provider");
		assert.ok(cb, "get_provider should be registered");

		const result = (await cb({ slug: "my-openai" })) as {
			content: Array<{ text: string }>;
		};
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			name?: string;
			slug?: string;
			object?: string;
			usage_limits?: Record<string, unknown>;
			rate_limits?: Array<Record<string, unknown>>;
		};

		assert.equal(payload.name, "My OpenAI");
		assert.equal(payload.slug, "my-openai");
		assert.equal(payload.object, undefined);
		assert.deepEqual(payload.usage_limits, {
			type: "cost",
			credit_limit: 100,
			alert_threshold: 80,
			periodic_reset: "monthly",
		});
		assert.deepEqual(payload.rate_limits, [
			{ type: "requests", unit: "rpm", value: 60 },
		]);
	});
});

describe("providers tools — update_provider path encoding", () => {
	it("encodes slug with slashes and spaces in updateProvider path", async () => {
		const req = await captureServiceRequest(() =>
			new ProvidersService("test-key").updateProvider(
				"prov/one two",
				{},
				undefined,
			),
		);
		assert.equal(req.method, "PUT");
		assert.equal(req.path, "/providers/prov%2Fone%20two");
	});
});

// ---------------------------------------------------------------------------
// integrations.tools.ts
// ---------------------------------------------------------------------------

describe("integrations tools — create_integration payload assembly", () => {
	it("sends all required and optional fields including configurations object", async () => {
		const createCalls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerIntegrationsTools(
				server as never,
				{
					integrations: {
						createIntegration: async (payload: unknown) => {
							createCalls.push(payload);
							return { id: "int_1", slug: "my-azure" };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_integration");
		assert.ok(cb, "create_integration should be registered");

		await cb({
			name: "My Azure",
			ai_provider_id: "azure-openai",
			slug: "my-azure",
			key: "secret-key",
			description: "Azure integration",
			workspace_id: "ws_1",
			api_version: "2024-02-01",
			resource_name: "my-resource",
			deployment_name: "gpt4",
		});

		assert.deepEqual(createCalls, [
			{
				name: "My Azure",
				ai_provider_id: "azure-openai",
				slug: "my-azure",
				key: "secret-key",
				description: "Azure integration",
				workspace_id: "ws_1",
				configurations: {
					api_version: "2024-02-01",
					resource_name: "my-resource",
					deployment_name: "gpt4",
				},
			},
		]);
	});

	it("preserves empty-string custom_host in configurations (not dropped as falsy)", async () => {
		const createCalls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerIntegrationsTools(
				server as never,
				{
					integrations: {
						createIntegration: async (payload: unknown) => {
							createCalls.push(payload);
							return { id: "int_2", slug: "custom-host-int" };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_integration");
		assert.ok(cb, "create_integration should be registered");

		// Passing empty string for custom_host — should be preserved (recent fix:
		// the check was changed from truthy to !== undefined)
		await cb({
			name: "Custom Host Integration",
			ai_provider_id: "openai",
			custom_host: "",
		});

		const payload = createCalls[0] as {
			configurations?: Record<string, unknown>;
		};
		assert.ok(
			payload.configurations !== undefined,
			"configurations should be present even when custom_host is empty string",
		);
		assert.equal(
			payload.configurations?.custom_host,
			"",
			"empty-string custom_host must be preserved in configurations",
		);
	});

	it("omits configurations when no provider-specific fields are given", async () => {
		const createCalls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerIntegrationsTools(
				server as never,
				{
					integrations: {
						createIntegration: async (payload: unknown) => {
							createCalls.push(payload);
							return { id: "int_3", slug: "bare-int" };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("create_integration");
		assert.ok(cb, "create_integration should be registered");

		await cb({ name: "Bare Integration", ai_provider_id: "openai" });

		const payload = createCalls[0] as { configurations?: unknown };
		assert.equal(
			payload.configurations,
			undefined,
			"configurations should be omitted when no provider-specific fields are given",
		);
	});
});

describe("integrations tools — update_integration preserves empty-string custom_host", () => {
	it("includes empty-string custom_host in update configurations", async () => {
		const updateCalls: Array<{ slug: string; body: unknown }> = [];
		const callbacks = registerToolCallbacks((server) => {
			registerIntegrationsTools(
				server as never,
				{
					integrations: {
						updateIntegration: async (slug: string, body: unknown) => {
							updateCalls.push({ slug, body });
							return { success: true };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("update_integration");
		assert.ok(cb, "update_integration should be registered");

		await cb({ slug: "my-int", custom_host: "" });

		assert.equal(updateCalls.length, 1);
		const body = updateCalls[0]?.body as {
			configurations?: Record<string, unknown>;
		};
		assert.ok(
			body.configurations !== undefined,
			"configurations should be present",
		);
		assert.equal(body.configurations?.custom_host, "");
	});
});

describe("integrations tools — curated list_integrations response", () => {
	it("returns curated integration fields without raw API wrapper", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerIntegrationsTools(
				server as never,
				{
					integrations: {
						listIntegrations: async () => ({
							object: "list",
							total: 1,
							data: [
								{
									id: "int_1",
									name: "My OpenAI",
									slug: "my-openai",
									ai_provider_id: "openai",
									status: "active" as const,
									description: "primary openai",
									organisation_id: "org_1",
									created_at: "2026-01-01T00:00:00.000Z",
									last_updated_at: "2026-01-02T00:00:00.000Z",
									masked_key: "sk-...xxxx",
									object: "integration" as const,
								},
							],
						}),
					},
				} as never,
			);
		});

		const cb = callbacks.get("list_integrations");
		assert.ok(cb, "list_integrations should be registered");

		const result = (await cb({})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			total?: number;
			object?: string;
			integrations?: Array<Record<string, unknown>>;
		};

		assert.equal(payload.total, 1);
		assert.equal(payload.object, undefined);
		assert.equal(payload.integrations?.length, 1);
		const integration = payload.integrations?.[0];
		assert.equal(integration?.id, "int_1");
		assert.equal(integration?.slug, "my-openai");
		assert.equal(integration?.ai_provider_id, "openai");
		// masked_key should not leak into the list response
		assert.equal(integration?.masked_key, undefined);
	});
});

describe("integrations tools — curated get_integration response", () => {
	it("returns integration detail including masked_key and configurations", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerIntegrationsTools(
				server as never,
				{
					integrations: {
						getIntegration: async (_slug: string) => ({
							id: "int_1",
							name: "My Azure",
							slug: "my-azure",
							ai_provider_id: "azure-openai",
							status: "active" as const,
							description: "azure integration",
							organisation_id: "org_1",
							masked_key: "sk-...xxxx",
							configurations: {
								api_version: "2024-02-01",
								resource_name: "my-resource",
								deployment_name: "gpt4",
							},
							global_workspace_access_settings: null,
							allow_all_models: true,
							workspace_count: 3,
							created_at: "2026-01-01T00:00:00.000Z",
							last_updated_at: "2026-01-02T00:00:00.000Z",
							object: "integration" as const,
						}),
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_integration");
		assert.ok(cb, "get_integration should be registered");

		const result = (await cb({ slug: "my-azure" })) as {
			content: Array<{ text: string }>;
		};
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			id?: string;
			masked_key?: string;
			configurations?: Record<string, unknown>;
			workspace_count?: number;
			object?: string;
		};

		assert.equal(payload.id, "int_1");
		assert.equal(payload.masked_key, "sk-...xxxx");
		assert.deepEqual(payload.configurations, {
			api_version: "2024-02-01",
			resource_name: "my-resource",
			deployment_name: "gpt4",
		});
		assert.equal(payload.workspace_count, 3);
		assert.equal(payload.object, undefined);
	});
});

describe("integrations tools — get_integration provider configuration fields", () => {
	it("keeps provider fields and redacts credential-like values", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerIntegrationsTools(
				server as never,
				{
					integrations: {
						getIntegration: async (_slug: string) => ({
							id: "int_2",
							name: "Anthropic OAuth",
							slug: "anthropic-oauth",
							ai_provider_id: "anthropic",
							status: "active" as const,
							description: null,
							organisation_id: "org_1",
							configurations: {
								provider_auth_type: "oauthClientCredentials",
								oauth_token_endpoint: "https://idp.example.com/token",
								oauth_client_id: "client-1",
								oauth_client_secret: "super-secret",
								oauth_scope: "api",
								oauth_audience: "aud",
								anthropic_workspace_id: "ws_1",
								anthropic_organization_id: "org_a",
								anthropic_service_account_id: "sa_1",
								anthropic_federation_rule_id: "fr_1",
								openai_service_account_id: "oa_sa",
								openai_identity_provider_id: "oa_idp",
								azure_foundry_url: "https://r.services.ai.azure.com/anthropic",
								azure_entra_client_secret: "entra-secret",
								azure_deployment_config: [
									{
										azure_api_version: "2024-02-01",
										azure_deployment_name: "gpt4",
										azure_model_slug: "gpt-4",
										is_default: true,
									},
								],
								custom_headers: { Authorization: "Bearer abc" },
								secret_reference_id: "sr_1",
								aws_access_key_id: "AKIA123",
							},
							created_at: "2026-01-01T00:00:00.000Z",
							last_updated_at: null,
							object: "integration" as const,
						}),
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_integration");
		assert.ok(cb);
		const result = (await cb({ slug: "anthropic-oauth" })) as {
			content: Array<{ text: string }>;
		};
		const text = result.content[0]?.text ?? "{}";
		const config = (
			JSON.parse(text) as { configurations: Record<string, unknown> }
		).configurations;

		assert.equal(config.oauth_client_id, "client-1");
		assert.equal(config.oauth_token_endpoint, "https://idp.example.com/token");
		assert.equal(config.oauth_scope, "api");
		assert.equal(config.oauth_audience, "aud");
		assert.equal(config.anthropic_workspace_id, "ws_1");
		assert.equal(config.anthropic_organization_id, "org_a");
		assert.equal(config.anthropic_service_account_id, "sa_1");
		assert.equal(config.anthropic_federation_rule_id, "fr_1");
		assert.equal(config.openai_service_account_id, "oa_sa");
		assert.equal(config.openai_identity_provider_id, "oa_idp");
		assert.equal(
			config.azure_foundry_url,
			"https://r.services.ai.azure.com/anthropic",
		);
		assert.equal(config.secret_reference_id, "sr_1");
		assert.deepEqual(config.azure_deployment_config, [
			{
				azure_api_version: "2024-02-01",
				azure_deployment_name: "gpt4",
				azure_model_slug: "gpt-4",
				is_default: true,
			},
		]);
		assert.equal(config.oauth_client_secret, "[REDACTED]");
		assert.equal(config.azure_entra_client_secret, "[REDACTED]");
		assert.equal(config.aws_access_key_id, "[REDACTED]");
		assert.deepEqual(config.custom_headers, { Authorization: "[REDACTED]" });
		for (const leaked of [
			"super-secret",
			"entra-secret",
			"Bearer abc",
			"AKIA123",
		]) {
			assert.ok(!text.includes(leaked), `${leaked} leaked`);
		}
	});

	it("returns no configurations when the integration has none", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerIntegrationsTools(
				server as never,
				{
					integrations: {
						getIntegration: async (_slug: string) => ({
							id: "int_3",
							name: "Bare",
							slug: "bare",
							ai_provider_id: "openai",
							status: "active" as const,
							description: null,
							organisation_id: "org_1",
							created_at: "2026-01-01T00:00:00.000Z",
							last_updated_at: null,
							object: "integration" as const,
						}),
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_integration");
		assert.ok(cb);
		const result = (await cb({ slug: "bare" })) as {
			content: Array<{ text: string }>;
		};
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as Record<
			string,
			unknown
		>;

		assert.equal(payload.id, "int_3");
		assert.equal("configurations" in payload, false);
	});
});

describe("integrations tools — path encoding", () => {
	it("encodes integration slug in deleteIntegrationModel path", async () => {
		const req = await captureServiceRequest(() =>
			new IntegrationsService("test-key").deleteIntegrationModel(
				"int/one two",
				"model-slug",
			),
		);
		assert.equal(req.method, "DELETE");
		assert.equal(req.path, "/integrations/int%2Fone%20two/models");
		assert.deepEqual(req.params, { slugs: "model-slug" });
	});

	it("encodes model slug with special characters in deleteIntegrationModel path", async () => {
		const req = await captureServiceRequest(() =>
			new IntegrationsService("test-key").deleteIntegrationModel(
				"my-integration",
				"model/three?",
			),
		);
		assert.equal(req.method, "DELETE");
		assert.equal(req.path, "/integrations/my-integration/models");
		assert.deepEqual(req.params, { slugs: "model/three?" });
	});
});

describe("providers tools — periodic_reset_days", () => {
	it("sends periodic_reset_days on create without the monthly default", async () => {
		let captured: { usage_limits?: unknown } = {};
		const callbacks = registerToolCallbacks((server) => {
			registerProvidersTools(
				server as never,
				{
					providers: {
						createProvider: async (payload: unknown) => {
							captured = payload as { usage_limits?: unknown };
							return { id: "p", slug: "s" };
						},
					},
				} as never,
			);
		});
		await callbacks.get("create_provider")?.({
			name: "p",
			integration_id: "int",
			credit_limit: 10,
			periodic_reset_days: 10,
		});
		assert.deepEqual(captured.usage_limits, {
			type: "cost",
			periodic_reset_days: 10,
			credit_limit: 10,
		});
	});

	it("rejects both cadences on update_provider", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerProvidersTools(server as never, { providers: {} } as never);
		});
		await assert.rejects(
			async () =>
				callbacks.get("update_provider")?.({
					slug: "s",
					periodic_reset: "weekly",
					periodic_reset_days: 3,
				}),
			/mutually exclusive/,
		);
	});
});

// ---------------------------------------------------------------------------
// providers.tools.ts: guard-mutant kills (MT16)
// ---------------------------------------------------------------------------

function providerCallbacks(providers: Record<string, unknown>) {
	return registerToolCallbacks((server) => {
		registerProvidersTools(server as never, { providers } as never);
	});
}

async function rejectionIssues(
	run: () => Promise<unknown>,
): Promise<Array<{ path: PropertyKey[]; message: string }> | undefined> {
	try {
		await run();
	} catch (error) {
		return (
			error as { issues?: Array<{ path: PropertyKey[]; message: string }> }
		).issues;
	}
	return undefined;
}

const PROVIDER_BOUNDS = [
	{ field: "credit_limit", ok: [0.5, 1], bad: [0, -1] },
	{ field: "alert_threshold", ok: [0, 100], bad: [-1, 101] },
	{ field: "usage_limit_type", ok: ["cost", "tokens"], bad: ["bogus"] },
	{ field: "periodic_reset", ok: ["monthly", "weekly"], bad: ["yearly"] },
	{ field: "periodic_reset_days", ok: [1, 365], bad: [0, 366, 1.5] },
	{
		field: "rate_limit_value",
		extra: { rate_limit_unit: "rpm" },
		ok: [0.5, 1],
		bad: [0, -1],
	},
	{
		field: "rate_limit_unit",
		extra: { rate_limit_value: 5 },
		ok: ["rpm", "rph", "rpd"],
		bad: ["rpw"],
	},
] as const;

describe("providers tools — create_provider schema bounds", () => {
	for (const { field, ok, bad, ...rest } of PROVIDER_BOUNDS) {
		const extra = "extra" in rest ? rest.extra : {};
		it(`enforces the ${field} enum or numeric bounds`, async () => {
			const created: unknown[] = [];
			const cb = providerCallbacks({
				createProvider: async (payload: unknown) => {
					created.push(payload);
					return { id: "prov_b", slug: "bounds" };
				},
			}).get("create_provider");
			assert.ok(cb);
			const base = { name: "Bounds", integration_id: "openai", ...extra };

			for (const value of bad) {
				await assert.rejects(
					async () => cb({ ...base, [field]: value }),
					(error) => error instanceof Error,
					`${field}=${String(value)} must be rejected`,
				);
			}
			assert.equal(created.length, 0);

			for (const value of ok) {
				await cb({ ...base, [field]: value });
			}
			assert.equal(created.length, ok.length);
		});
	}

	it("rejects both reset cadences with the exclusivity issue", async () => {
		let created = 0;
		const cb = providerCallbacks({
			createProvider: async () => {
				created += 1;
				return { id: "prov_x", slug: "x" };
			},
		}).get("create_provider");
		assert.ok(cb);

		const issues = await rejectionIssues(async () =>
			cb({
				name: "Both",
				integration_id: "openai",
				periodic_reset: "weekly",
				periodic_reset_days: 3,
			}),
		);
		assert.deepEqual(
			issues?.map((issue) => ({ path: issue.path, message: issue.message })),
			[
				{
					path: ["periodic_reset_days"],
					message:
						"periodic_reset and periodic_reset_days are mutually exclusive",
				},
			],
		);
		assert.equal(created, 0);
	});

	it("reports a half rate-limit pair on rate_limit_unit", async () => {
		const cb = providerCallbacks({}).get("create_provider");
		assert.ok(cb);
		const issues = await rejectionIssues(async () =>
			cb({ name: "Half", integration_id: "openai", rate_limit_value: 9 }),
		);
		assert.deepEqual(
			issues?.map((issue) => ({ path: issue.path, message: issue.message })),
			[
				{
					path: ["rate_limit_unit"],
					message:
						"rate_limit_value and rate_limit_unit must be provided together",
				},
			],
		);
	});

	it("returns only the message, id and slug and never the raw response", async () => {
		const cb = providerCallbacks({
			createProvider: async () => ({
				id: "id-created",
				slug: "slug-created",
				api_key: "sk-do-not-leak",
				configurations: { api_key: "sk-do-not-leak-2" },
			}),
		}).get("create_provider");
		assert.ok(cb);

		const result = await cb({
			name: "Display Name",
			integration_id: "int-openai",
		});
		const payload = parseToolResult(result);
		assert.deepEqual(payload, {
			message: 'Successfully created provider "Display Name"',
			id: "id-created",
			slug: "slug-created",
		});
		assert.doesNotMatch(JSON.stringify(result), /sk-do-not-leak/);
	});
});

describe("providers tools — update_provider schema bounds", () => {
	for (const { field, ok, bad, ...rest } of PROVIDER_BOUNDS) {
		const extra = "extra" in rest ? rest.extra : {};
		it(`enforces the ${field} enum or numeric bounds`, async () => {
			let updates = 0;
			const cb = providerCallbacks({
				getProvider: async () => ({ usage_limits: null }),
				updateProvider: async (slug: string) => {
					updates += 1;
					return { id: "prov_b", slug };
				},
			}).get("update_provider");
			assert.ok(cb);
			const base = { slug: "bounds", ...extra };

			for (const value of bad) {
				await assert.rejects(
					async () => cb({ ...base, [field]: value }),
					(error) => error instanceof Error,
					`${field}=${String(value)} must be rejected`,
				);
			}
			assert.equal(updates, 0);

			for (const value of ok) {
				await cb({ ...base, [field]: value });
			}
			assert.equal(updates, ok.length);
		});
	}

	it("reports a half rate-limit pair on rate_limit_unit", async () => {
		const cb = providerCallbacks({}).get("update_provider");
		assert.ok(cb);
		const issues = await rejectionIssues(async () =>
			cb({ slug: "half", rate_limit_unit: "rpd" }),
		);
		assert.deepEqual(
			issues?.map((issue) => ({ path: issue.path, message: issue.message })),
			[
				{
					path: ["rate_limit_unit"],
					message:
						"rate_limit_value and rate_limit_unit must be provided together",
				},
			],
		);
	});

	it("reports both reset cadences on periodic_reset_days", async () => {
		const cb = providerCallbacks({}).get("update_provider");
		assert.ok(cb);
		const issues = await rejectionIssues(async () =>
			cb({ slug: "both", periodic_reset: "monthly", periodic_reset_days: 2 }),
		);
		assert.deepEqual(
			issues?.map((issue) => ({ path: issue.path, message: issue.message })),
			[
				{
					path: ["periodic_reset_days"],
					message:
						"periodic_reset and periodic_reset_days are mutually exclusive",
				},
			],
		);
	});
});

describe("providers tools — update_provider wiring and response", () => {
	it("reads limits by slug and workspace, merges supplied days, and returns the slug message", async () => {
		const reads: unknown[][] = [];
		const updates: unknown[][] = [];
		const cb = providerCallbacks({
			getProvider: async (...args: unknown[]) => {
				reads.push(args);
				return {
					usage_limits: {
						type: "cost",
						credit_limit: 10,
						periodic_reset: "weekly",
					},
				};
			},
			updateProvider: async (...args: unknown[]) => {
				updates.push(args);
				return {
					id: "id-updated",
					slug: "slug-updated",
					api_key: "sk-do-not-leak",
				};
			},
		}).get("update_provider");
		assert.ok(cb);

		const result = await cb({
			slug: "target-slug",
			workspace_id: "ws-target",
			name: "New Name",
			periodic_reset_days: 14,
		});

		assert.deepEqual(reads, [["target-slug", "ws-target"]]);
		assert.deepEqual(
			JSON.parse(JSON.stringify((updates[0] as unknown[])[1])).usage_limits,
			{ type: "cost", credit_limit: 10, periodic_reset_days: 14 },
		);
		assert.deepEqual(parseToolResult(result), {
			message: 'Successfully updated provider "target-slug"',
			id: "id-updated",
			slug: "slug-updated",
		});
		assert.doesNotMatch(JSON.stringify(result), /sk-do-not-leak/);
	});
});

describe("providers tools — delete_provider response", () => {
	it("deletes by slug in the given workspace and reports the slug", async () => {
		const deletes: unknown[][] = [];
		const cb = providerCallbacks({
			deleteProvider: async (...args: unknown[]) => {
				deletes.push(args);
			},
		}).get("delete_provider");
		assert.ok(cb);

		const result = await cb({ slug: "del-slug", workspace_id: "ws-del" });

		assert.deepEqual(deletes, [["del-slug", "ws-del"]]);
		assert.deepEqual(parseToolResult(result), {
			message: 'Successfully deleted provider "del-slug"',
			success: true,
		});
	});
});

const FULL_PROVIDER = {
	name: "Prod OpenAI",
	slug: "prod-openai",
	integration_id: "int-openai",
	status: "active",
	note: "main key",
	usage_limits: {
		type: "tokens",
		credit_limit: 1000,
		alert_threshold: 90,
		periodic_reset: null,
		periodic_reset_days: 14,
		next_usage_reset_at: "2027-02-01T00:00:00.000Z",
	},
	rate_limits: [{ type: "requests", unit: "rph", value: 600 }],
	reset_usage: true,
	expires_at: "2027-03-01T00:00:00.000Z",
	created_at: "2026-01-02T00:00:00.000Z",
};

const LEAKY_EXTRAS = {
	api_key: "sk-do-not-leak",
	secret_mappings: [{ secret_key: "sk-do-not-leak" }],
	configurations: { api_key: "sk-do-not-leak" },
	object: "provider",
};

describe("providers tools — list_providers and get_provider curated output", () => {
	it("list_providers maps every field and never forwards raw extras", async () => {
		const requests: unknown[] = [];
		const cb = providerCallbacks({
			listProviders: async (params: unknown) => {
				requests.push(params);
				return {
					total: 7,
					data: [
						{ ...FULL_PROVIDER, ...LEAKY_EXTRAS },
						{
							name: "Bare",
							slug: "bare",
							integration_id: "int-bare",
							status: "exhausted",
							note: null,
							reset_usage: null,
							expires_at: null,
							created_at: "2026-02-02T00:00:00.000Z",
						},
					],
				};
			},
		}).get("list_providers");
		assert.ok(cb);

		const result = await cb({ current_page: 3, page_size: 2 });
		const payload = parseToolResult(result);

		assert.deepEqual(requests, [
			{ current_page: 3, page_size: 2, workspace_id: undefined },
		]);
		assert.equal(payload.total, 7);
		assert.deepEqual(payload.providers, [
			FULL_PROVIDER,
			{
				name: "Bare",
				slug: "bare",
				integration_id: "int-bare",
				status: "exhausted",
				note: null,
				usage_limits: null,
				rate_limits: null,
				reset_usage: null,
				expires_at: null,
				created_at: "2026-02-02T00:00:00.000Z",
			},
		]);
		assert.doesNotMatch(JSON.stringify(result), /sk-do-not-leak/);
	});

	it("get_provider maps every field, forwards slug and workspace, and never forwards raw extras", async () => {
		const reads: unknown[][] = [];
		const cb = providerCallbacks({
			getProvider: async (...args: unknown[]) => {
				reads.push(args);
				return { ...FULL_PROVIDER, ...LEAKY_EXTRAS };
			},
		}).get("get_provider");
		assert.ok(cb);

		const result = await cb({ slug: "slug-get", workspace_id: "ws-get" });

		assert.deepEqual(reads, [["slug-get", "ws-get"]]);
		assert.deepEqual(parseToolResult(result), FULL_PROVIDER);
		assert.doesNotMatch(JSON.stringify(result), /sk-do-not-leak/);
	});

	it("get_provider returns null limits when the provider has none", async () => {
		const cb = providerCallbacks({
			getProvider: async () => ({
				name: "Bare",
				slug: "bare",
				integration_id: "int-bare",
				status: "active",
			}),
		}).get("get_provider");
		assert.ok(cb);

		const payload = parseToolResult(await cb({ slug: "bare" }));
		assert.equal(payload.usage_limits, null);
		assert.equal(payload.rate_limits, null);
	});
});

describe("provider next_usage_reset_at", () => {
	const AT = "2031-01-01T00:00:00Z";
	const STORED = "2030-01-01T00:00:00Z";

	function setup() {
		const sent: Array<Record<string, unknown> | undefined> = [];
		const write = async (...args: unknown[]) => {
			const body = (args.length > 1 ? args[1] : args[0]) as {
				usage_limits?: Record<string, unknown>;
			};
			sent.push(body.usage_limits);
			return { id: "p1", slug: "p" };
		};
		const callbacks = registerToolCallbacks((server) => {
			registerProvidersTools(
				server as never,
				{
					providers: {
						createProvider: write,
						updateProvider: write,
						getProvider: async () => ({
							usage_limits: {
								type: "cost",
								periodic_reset: "monthly",
								next_usage_reset_at: STORED,
							},
						}),
					},
				} as never,
			);
		});
		return { sent, callbacks };
	}

	const create = { name: "p", integration_id: "int-1" };

	it("sends it on create, only when supplied", async () => {
		const { sent, callbacks } = setup();
		const call = callbacks.get("create_provider");
		await call?.({ ...create, next_usage_reset_at: AT });
		await call?.({ ...create, credit_limit: 5 });
		assert.equal(sent[0]?.next_usage_reset_at, AT);
		assert.ok(sent[1] && !("next_usage_reset_at" in sent[1]));
	});

	it("keeps the stored value on update, and a supplied one wins with a cadence change", async () => {
		const { sent, callbacks } = setup();
		const call = callbacks.get("update_provider");
		await call?.({ slug: "p", credit_limit: 5 });
		await call?.({
			slug: "p",
			periodic_reset: "weekly",
			next_usage_reset_at: AT,
		});
		assert.equal(sent[0]?.next_usage_reset_at, STORED);
		assert.equal(sent[1]?.next_usage_reset_at, AT);
		assert.equal(sent[1]?.periodic_reset, "weekly");
	});

	it("rejects a bad value and names the field when usage_limits is passed", async () => {
		const { sent, callbacks } = setup();
		for (const [name, args] of [
			["create_provider", create],
			["update_provider", { slug: "p" }],
		] as const) {
			await assert.rejects(
				async () =>
					callbacks.get(name)?.({ ...args, next_usage_reset_at: "tomorrow" }),
				/next_usage_reset_at/,
			);
			await assert.rejects(
				async () => callbacks.get(name)?.({ ...args, usage_limits: {} }),
				/periodic_reset_days or next_usage_reset_at/,
			);
		}
		assert.deepEqual(sent, []);
	});
});
