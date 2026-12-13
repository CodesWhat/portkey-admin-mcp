/**
 * Behavioral unit tests for src/tools/analytics.tools.ts.
 *
 * Analytics sat at ~39% function coverage because generic schema/annotation
 * sweeps register every tool but never invoke a callback, so
 * normalizeAnalyticsParams' query-param construction and each tool's
 * response-curation body were unverified.
 *
 * Covers 4 representative tools (get_cost_analytics, get_request_analytics,
 * get_users_analytics — which has a distinct summary/data-point shape — and
 * get_feedback_analytics, one of the 8 table-driven generic graph tools),
 * plus a full walk of GENERIC_GRAPH_ANALYTICS_TOOLS that asserts every
 * table entry registers under its expected name and calls its declared
 * AnalyticsService method. That walk is the regression guard for the
 * table-driven refactor: a swapped/duplicated method or a typo'd tool name
 * in the table would be invisible to schema sweeps but fails this test.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { registerAnalyticsTools } from "../src/tools/analytics.tools.js";
import { registerToolCallbacks } from "./helpers/tool-registry.js";

const TIME_RANGE = {
	time_of_generation_min: "2024-01-01T00:00:00Z",
	time_of_generation_max: "2024-02-01T00:00:00Z",
};

describe("organisation analytics scope", () => {
	it("accepts organisation scope for summary/provider tools and still requires a scope", async () => {
		const captured: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerAnalyticsTools(
				server as never,
				{
					analytics: {
						getCacheSummary: async (params: unknown) => {
							captured.push(params);
							return { summary: {} };
						},
						getAnalyticsGroupProviders: async (params: unknown) => {
							captured.push(params);
							return { data: [] };
						},
					},
				} as never,
			);
		});
		for (const name of ["get_cache_summary", "get_analytics_group_providers"]) {
			const callback = callbacks.get(name);
			assert.ok(callback);
			await assert.rejects(
				callback(TIME_RANGE),
				/workspace_slug.*include_all_workspaces.*exclude_workspace_slugs/,
			);
			await callback({ ...TIME_RANGE, include_all_workspaces: true });
			await callback({
				...TIME_RANGE,
				include_all_workspaces: false,
				exclude_workspace_slugs: "ws-old,ws-test",
			});
		}
		assert.equal(captured.length, 4);
		for (const params of captured as Array<Record<string, unknown>>) {
			assert.equal(typeof params.include_all_workspaces, "boolean");
		}
	});

	it("exposes strict workspace scope filters on every analytics tool", () => {
		const schemas = new Map<string, z.ZodRawShape>();
		registerAnalyticsTools(
			{
				registerTool(name: string, config: { inputSchema: z.ZodRawShape }) {
					schemas.set(name, config.inputSchema);
				},
			} as never,
			{} as never,
		);
		assert.equal(schemas.size, 25);
		for (const [name, shape] of schemas) {
			assert.ok(shape.include_all_workspaces, name);
			assert.ok(shape.exclude_workspace_slugs, name);
			assert.equal(
				z.safeParse(shape.include_all_workspaces, true).success,
				true,
			);
			assert.equal(
				z.safeParse(shape.include_all_workspaces, false).success,
				true,
			);
			assert.equal(
				z.safeParse(shape.include_all_workspaces, "false").success,
				false,
			);
			assert.equal(
				z.safeParse(shape.exclude_workspace_slugs, "ws-old,ws-test").success,
				true,
			);
		}
		for (const name of ["get_cache_summary", "get_analytics_group_providers"]) {
			const shape = schemas.get(name);
			assert.ok(shape);
			assert.equal(
				z
					.object(shape)
					.safeParse({ ...TIME_RANGE, include_all_workspaces: true }).success,
				true,
			);
		}
	});
});

describe("current summary and provider analytics", () => {
	it("normalizes provider columns and total selection without stripping metrics", async () => {
		let cacheParams: unknown;
		let providerParams: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerAnalyticsTools(
				server as never,
				{
					analytics: {
						getCacheSummary: async (params: unknown) => {
							cacheParams = params;
							return {
								object: "analytics-summary",
								summary: {
									hits: 10,
									avg_latency: 20,
									total_requests: 25,
									cache_speedup: 80,
								},
							};
						},
						getAnalyticsGroupProviders: async (params: unknown) => {
							providerParams = params;
							return {
								object: "list",
								total: 1,
								data: [
									{
										provider: "openai",
										requests: 12,
										cost: 4.5,
										p95_latency: 90,
									},
								],
							};
						},
					},
				} as never,
			);
		});

		const required = { ...TIME_RANGE, workspace_slug: "workspace" };
		const cacheResult = (await callbacks.get("get_cache_summary")?.(
			required,
		)) as {
			content: Array<{ text: string }>;
		};
		const providerResult = (await callbacks.get(
			"get_analytics_group_providers",
		)?.({
			...required,
			columns: ["requests", "cost", "p95_latency"],
			include_total: false,
			page_size: 0,
		})) as { content: Array<{ text: string }> };

		assert.deepEqual(cacheParams, required);
		assert.deepEqual(providerParams, {
			...required,
			columns: "requests,cost,p95_latency",
			include_total: "false",
			page_size: 0,
		});
		assert.deepEqual(JSON.parse(cacheResult.content[0]?.text ?? "{}"), {
			hits: 10,
			avg_latency: 20,
			total_requests: 25,
			cache_speedup: 80,
		});
		assert.deepEqual(JSON.parse(providerResult.content[0]?.text ?? "{}"), {
			total: 1,
			providers: [
				{ provider: "openai", requests: 12, cost: 4.5, p95_latency: 90 },
			],
		});
	});
});

// ---------------------------------------------------------------------------
// get_cost_analytics — structured-alias query-param normalization
// ---------------------------------------------------------------------------

describe("get_cost_analytics", () => {
	it("accepts zero-valued bounds", async () => {
		let capturedParams: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerAnalyticsTools(
				server as never,
				{
					analytics: {
						getCostAnalytics: async (params: unknown) => {
							capturedParams = params;
							return {
								object: "analytics-graph",
								summary: {},
								data_points: [],
							};
						},
					},
				} as never,
			);
		});
		const callback = callbacks.get("get_cost_analytics");
		assert.ok(callback);
		await callback({
			...TIME_RANGE,
			total_units_min: 0,
			cost_min: 0,
			prompt_token_min: 0,
			completion_token_min: 0,
		});
		assert.deepEqual(capturedParams, {
			...TIME_RANGE,
			total_units_min: 0,
			cost_min: 0,
			prompt_token_min: 0,
			completion_token_min: 0,
		});
	});

	it("normalizes structured aliases into the legacy comma-separated/JSON params", async () => {
		let capturedParams: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerAnalyticsTools(
				server as never,
				{
					analytics: {
						getCostAnalytics: async (params: unknown) => {
							capturedParams = params;
							return {
								object: "analytics-graph" as const,
								summary: { total: 500, avg: 2.5 },
								data_points: [
									{ timestamp: "2024-01-01T00:00:00Z", total: 100, avg: 2 },
								],
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_cost_analytics");
		assert.ok(cb, "get_cost_analytics should be registered");

		const result = (await cb({
			...TIME_RANGE,
			status_codes: ["400", "500"],
			virtual_key_slugs: ["vk1", "vk2"],
			config_slugs: ["c1", "c2"],
			api_key_ids: ["k1", "k2"],
			provider_models: ["openai__gpt-4", "anthropic__claude-3-opus"],
			trace_ids: ["t1", "t2"],
			span_ids: ["s1", "s2"],
			metadata_filter: { env: "prod", app: "myapp" },
		})) as { content: Array<{ text: string }> };

		assert.deepEqual(capturedParams, {
			...TIME_RANGE,
			status_code: "400,500",
			virtual_keys: "vk1,vk2",
			configs: "c1,c2",
			api_key_ids: "k1,k2",
			ai_org_model: "openai__gpt-4,anthropic__claude-3-opus",
			trace_id: "t1,t2",
			span_id: "s1,s2",
			metadata: JSON.stringify({ env: "prod", app: "myapp" }),
		});

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			summary?: Record<string, unknown>;
			point_count?: number;
			data_points?: Array<Record<string, unknown>>;
		};
		assert.deepEqual(payload.summary, {
			total_cost: 500,
			average_cost_per_request: 2.5,
		});
		assert.equal(payload.point_count, 1);
		assert.deepEqual(payload.data_points, [
			{ timestamp: "2024-01-01T00:00:00Z", total_cost: 100, average_cost: 2 },
		]);
	});

	it("prefers legacy comma-separated params when no structured alias is given", async () => {
		let capturedParams: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerAnalyticsTools(
				server as never,
				{
					analytics: {
						getCostAnalytics: async (params: unknown) => {
							capturedParams = params;
							return {
								object: "analytics-graph" as const,
								summary: { total: 0, avg: 0 },
								data_points: [],
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_cost_analytics");
		assert.ok(cb);
		await cb({ ...TIME_RANGE, status_code: "500", virtual_keys: "vk9" });

		assert.deepEqual(capturedParams, {
			...TIME_RANGE,
			status_code: "500",
			virtual_keys: "vk9",
		});
	});
});

// ---------------------------------------------------------------------------
// get_request_analytics — distinct response shape
// ---------------------------------------------------------------------------

describe("get_request_analytics", () => {
	it("passes through legacy params unmodified and curates total/success/failed", async () => {
		let capturedParams: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerAnalyticsTools(
				server as never,
				{
					analytics: {
						getRequestAnalytics: async (params: unknown) => {
							capturedParams = params;
							return {
								object: "analytics-graph" as const,
								summary: { total: 100, success: 90, failed: 10 },
								data_points: [
									{
										timestamp: "2024-01-01T00:00:00Z",
										total: 10,
										success: 9,
										failed: 1,
									},
								],
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_request_analytics");
		assert.ok(cb, "get_request_analytics should be registered");

		const result = (await cb({
			...TIME_RANGE,
			workspace_slug: "ws-1",
		})) as { content: Array<{ text: string }> };

		assert.deepEqual(capturedParams, { ...TIME_RANGE, workspace_slug: "ws-1" });

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			summary?: Record<string, unknown>;
			data_points?: Array<Record<string, unknown>>;
		};
		assert.deepEqual(payload.summary, {
			total_requests: 100,
			successful_requests: 90,
			failed_requests: 10,
		});
		assert.deepEqual(payload.data_points, [
			{ timestamp: "2024-01-01T00:00:00Z", total: 10, success: 9, failed: 1 },
		]);
	});
});

// ---------------------------------------------------------------------------
// get_users_analytics — distinct body (unique-user totals, not requests)
// ---------------------------------------------------------------------------

describe("get_users_analytics", () => {
	it("keeps the unique-user total from the spec's summary and per-bucket shape", async () => {
		let capturedParams: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerAnalyticsTools(
				server as never,
				{
					analytics: {
						getUsersAnalytics: async (params: unknown) => {
							capturedParams = params;
							return {
								object: "analytics-graph" as const,
								summary: { total: 42 },
								data_points: [
									{
										timestamp: "2024-01-01T00:00:00Z",
										total: 5,
									},
								],
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_users_analytics");
		assert.ok(cb, "get_users_analytics should be registered");

		const result = (await cb(TIME_RANGE)) as {
			content: Array<{ text: string }>;
		};

		assert.deepEqual(capturedParams, TIME_RANGE);

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			summary?: Record<string, unknown>;
			data_points?: Array<Record<string, unknown>>;
		};
		assert.deepEqual(payload.summary, { total: 42 });
		assert.deepEqual(payload.data_points, [
			{ timestamp: "2024-01-01T00:00:00Z", total: 5 },
		]);
	});
});

// ---------------------------------------------------------------------------
// get_feedback_analytics — one representative table-driven generic graph tool
// ---------------------------------------------------------------------------

describe("get_feedback_analytics (table-driven generic graph tool)", () => {
	it("calls getFeedbackAnalytics with normalized params and wraps the raw shape unchanged", async () => {
		let capturedParams: unknown;
		const rawSummary = { total_feedback: 12 };
		const rawDataPoints = [{ timestamp: "2024-01-01T00:00:00Z", count: 3 }];
		const callbacks = registerToolCallbacks((server) => {
			registerAnalyticsTools(
				server as never,
				{
					analytics: {
						getFeedbackAnalytics: async (params: unknown) => {
							capturedParams = params;
							return {
								object: "analytics-graph" as const,
								summary: rawSummary,
								data_points: rawDataPoints,
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_feedback_analytics");
		assert.ok(cb, "get_feedback_analytics should be registered");

		const result = (await cb({
			...TIME_RANGE,
			status_codes: ["200"],
		})) as { content: Array<{ text: string }> };

		assert.deepEqual(capturedParams, { ...TIME_RANGE, status_code: "200" });

		// Generic graph tools wrap the raw summary/data_points verbatim (no
		// per-field remapping like get_cost_analytics/get_request_analytics do).
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			summary?: Record<string, unknown>;
			point_count?: number;
			data_points?: Array<Record<string, unknown>>;
		};
		assert.deepEqual(payload.summary, rawSummary);
		assert.equal(payload.point_count, 1);
		assert.deepEqual(payload.data_points, rawDataPoints);
	});
});

// ---------------------------------------------------------------------------
// Full GENERIC_GRAPH_ANALYTICS_TOOLS table walk — refactor regression guard
// ---------------------------------------------------------------------------

describe("generic graph analytics tools table", () => {
	const EXPECTED_TABLE: ReadonlyArray<{ toolName: string; method: string }> = [
		{
			toolName: "get_error_stacks_analytics",
			method: "getErrorStacksAnalytics",
		},
		{
			toolName: "get_error_status_codes_analytics",
			method: "getErrorStatusCodesAnalytics",
		},
		{
			toolName: "get_user_requests_analytics",
			method: "getUserRequestsAnalytics",
		},
		{
			toolName: "get_rescued_requests_analytics",
			method: "getRescuedRequestsAnalytics",
		},
		{ toolName: "get_feedback_analytics", method: "getFeedbackAnalytics" },
		{
			toolName: "get_feedback_models_analytics",
			method: "getFeedbackModelsAnalytics",
		},
		{
			toolName: "get_feedback_scores_analytics",
			method: "getFeedbackScoresAnalytics",
		},
		{
			toolName: "get_feedback_weighted_analytics",
			method: "getFeedbackWeightedAnalytics",
		},
	];

	it("registers exactly the expected 8 tools, each invoking only its declared service method", async () => {
		const calledMethods: string[] = [];
		const canned = {
			object: "analytics-graph" as const,
			summary: { ok: true },
			data_points: [{ ok: true }],
		};

		const analyticsStub: Record<string, (params: unknown) => Promise<unknown>> =
			{};
		for (const { method } of EXPECTED_TABLE) {
			analyticsStub[method] = async () => {
				calledMethods.push(method);
				return canned;
			};
		}

		const callbacks = registerToolCallbacks((server) => {
			registerAnalyticsTools(
				server as never,
				{ analytics: analyticsStub } as never,
			);
		});

		for (const { toolName, method } of EXPECTED_TABLE) {
			const cb = callbacks.get(toolName);
			assert.ok(cb, `expected ${toolName} to be registered`);

			calledMethods.length = 0;
			const result = (await cb(TIME_RANGE)) as {
				content: Array<{ text: string }>;
			};

			assert.deepEqual(
				calledMethods,
				[method],
				`${toolName} should call exactly ${method} on the analytics service`,
			);

			const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
				summary?: unknown;
				point_count?: number;
				data_points?: unknown;
			};
			assert.deepEqual(payload.summary, { ok: true });
			assert.equal(payload.point_count, 1);
			assert.deepEqual(payload.data_points, [{ ok: true }]);
		}
	});
});

// ---------------------------------------------------------------------------
// Guard-mutation coverage (MT10): schema bounds, scope guard, normalization
// precedence, per-tool field mapping and grouped-response shape.
// ---------------------------------------------------------------------------

type ToolCallback = (...args: unknown[]) => Promise<unknown>;

const ALL_TOOL_NAMES = [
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

const PAGINATED_TOOL_NAMES = [
	"get_analytics_group_users",
	"get_analytics_group_models",
	"get_analytics_group_providers",
	"get_analytics_group_metadata",
	"get_analytics_group_mcp",
	"get_analytics_group_a2a",
	"get_analytics_group_workspaces",
];

function captureSchemas(): Map<string, z.ZodRawShape> {
	const schemas = new Map<string, z.ZodRawShape>();
	registerAnalyticsTools(
		{
			registerTool(name: string, config: { inputSchema: z.ZodRawShape }) {
				schemas.set(name, config.inputSchema);
			},
		} as never,
		{} as never,
	);
	return schemas;
}

/** Validate input against a tool's registered schema; returns the parsed data. */
function parseWith(
	schemas: Map<string, z.ZodRawShape>,
	name: string,
	input: Record<string, unknown>,
): { success: boolean; data?: Record<string, unknown> } {
	const shape = schemas.get(name);
	assert.ok(shape, `${name} should be registered`);
	const result = z.object(shape).safeParse(input);
	return result.success
		? { success: true, data: result.data as Record<string, unknown> }
		: { success: false };
}

function metaFor(name: string): Record<string, unknown> {
	return name === "get_analytics_group_metadata" ? { metadata_key: "env" } : {};
}

/** Records every analytics call as {method, args}; answers with canned data. */
function recordingAnalytics(canned: Record<string, unknown>) {
	const calls: Array<{ method: string; args: unknown[] }> = [];
	const analytics = new Proxy(
		{},
		{
			get(_target, method: string) {
				return async (...args: unknown[]) => {
					calls.push({ method, args });
					return canned[method];
				};
			},
		},
	);
	const callbacks = registerToolCallbacks((server) => {
		registerAnalyticsTools(server as never, { analytics } as never);
	});
	return { calls, callbacks };
}

function payloadOf(result: unknown): Record<string, unknown> {
	const content = (result as { content: Array<{ text: string }> }).content;
	return JSON.parse(content[0]?.text ?? "{}") as Record<string, unknown>;
}

function needCallback(
	callbacks: Map<string, ToolCallback>,
	name: string,
): ToolCallback {
	const cb = callbacks.get(name);
	assert.ok(cb, `${name} should be registered`);
	return cb;
}

describe("analytics schemas: time range and numeric bounds", () => {
	const schemas = captureSchemas();

	it("registers every analytics tool", () => {
		assert.deepEqual([...schemas.keys()].sort(), [...ALL_TOOL_NAMES].sort());
	});

	it("requires both time bounds as strings on every tool", () => {
		for (const name of ALL_TOOL_NAMES) {
			const extra = metaFor(name);
			assert.equal(
				parseWith(schemas, name, { ...TIME_RANGE, ...extra }).success,
				true,
				name,
			);
			assert.equal(
				parseWith(schemas, name, {
					time_of_generation_max: TIME_RANGE.time_of_generation_max,
					...extra,
				}).success,
				false,
				`${name} without min`,
			);
			assert.equal(
				parseWith(schemas, name, {
					time_of_generation_min: TIME_RANGE.time_of_generation_min,
					...extra,
				}).success,
				false,
				`${name} without max`,
			);
			assert.equal(
				parseWith(schemas, name, {
					...TIME_RANGE,
					...extra,
					cost_min: undefined,
				}).success,
				true,
				`${name} optional filters can be omitted`,
			);
		}
	});

	it("keeps non-negative numeric filters optional, coerced and bounded at zero", () => {
		const fields = [
			"total_units_min",
			"total_units_max",
			"cost_min",
			"cost_max",
			"prompt_token_min",
			"prompt_token_max",
			"completion_token_min",
			"completion_token_max",
		];
		for (const name of ALL_TOOL_NAMES) {
			for (const field of fields) {
				const base = { ...TIME_RANGE, ...metaFor(name) };
				assert.equal(
					parseWith(schemas, name, { ...base, [field]: -1 }).success,
					false,
					`${name}.${field} rejects negatives`,
				);
				assert.equal(
					parseWith(schemas, name, { ...base, [field]: -0.5 }).success,
					false,
					`${name}.${field} rejects small negatives`,
				);
				assert.equal(
					parseWith(schemas, name, { ...base, [field]: 0 }).success,
					true,
					`${name}.${field} accepts zero`,
				);
				const coerced = parseWith(schemas, name, { ...base, [field]: "5" });
				assert.equal(coerced.success, true, `${name}.${field} coerces strings`);
				assert.equal(coerced.data?.[field], 5);
			}
		}
	});

	it("bounds weighted feedback to -10..10 inclusive", () => {
		for (const name of ALL_TOOL_NAMES) {
			const base = { ...TIME_RANGE, ...metaFor(name) };
			for (const field of ["weighted_feedback_min", "weighted_feedback_max"]) {
				for (const ok of [-10, -9.5, 0, 9.5, 10]) {
					assert.equal(
						parseWith(schemas, name, { ...base, [field]: ok }).success,
						true,
						`${name}.${field}=${ok}`,
					);
				}
				for (const bad of [-10.5, -11, 10.5, 11]) {
					assert.equal(
						parseWith(schemas, name, { ...base, [field]: bad }).success,
						false,
						`${name}.${field}=${bad}`,
					);
				}
				const coerced = parseWith(schemas, name, { ...base, [field]: "3" });
				assert.equal(coerced.data?.[field], 3);
			}
		}
	});

	it("requires exclude_workspace_slugs to be non-empty when present", () => {
		for (const name of ALL_TOOL_NAMES) {
			const base = { ...TIME_RANGE, ...metaFor(name) };
			assert.equal(
				parseWith(schemas, name, { ...base, exclude_workspace_slugs: "" })
					.success,
				false,
				name,
			);
			assert.equal(
				parseWith(schemas, name, { ...base, exclude_workspace_slugs: "a" })
					.success,
				true,
				name,
			);
		}
	});

	it("requires a non-empty workspace_slug only on cache summary and provider groups", () => {
		for (const name of ALL_TOOL_NAMES) {
			const strict =
				name === "get_cache_summary" ||
				name === "get_analytics_group_providers";
			assert.equal(
				parseWith(schemas, name, {
					...TIME_RANGE,
					...metaFor(name),
					workspace_slug: "",
				}).success,
				!strict,
				name,
			);
			assert.equal(
				parseWith(schemas, name, {
					...TIME_RANGE,
					...metaFor(name),
					workspace_slug: "ws",
				}).success,
				true,
				name,
			);
		}
	});

	it("normalizes api_key_ids arrays to a comma-separated string", () => {
		for (const name of ALL_TOOL_NAMES) {
			const base = { ...TIME_RANGE, ...metaFor(name) };
			assert.equal(
				parseWith(schemas, name, { ...base, api_key_ids: ["k1", 2, null] }).data
					?.api_key_ids,
				"k1,2,null",
				name,
			);
			assert.equal(
				parseWith(schemas, name, { ...base, api_key_ids: "a,b" }).data
					?.api_key_ids,
				"a,b",
			);
			assert.equal(
				parseWith(schemas, name, { ...base, api_key_ids: [] }).data
					?.api_key_ids,
				"",
			);
			assert.equal(parseWith(schemas, name, base).success, true);
			assert.equal(
				parseWith(schemas, name, { ...base, api_key_ids: 5 }).success,
				false,
			);
		}
	});

	it("offers pagination only on grouped tools, with zero-based pages and 1..100 sizes", () => {
		for (const name of ALL_TOOL_NAMES) {
			const paginated = PAGINATED_TOOL_NAMES.includes(name);
			const shape = schemas.get(name);
			assert.ok(shape);
			assert.equal("current_page" in shape, paginated, name);
			assert.equal("page_size" in shape, paginated, name);
			if (!paginated) {
				continue;
			}
			const base = { ...TIME_RANGE, ...metaFor(name) };
			for (const page of [0, 1, "2"]) {
				assert.equal(
					parseWith(schemas, name, { ...base, current_page: page }).success,
					true,
					`${name} page ${page}`,
				);
			}
			for (const page of [-1, 1.5]) {
				assert.equal(
					parseWith(schemas, name, { ...base, current_page: page }).success,
					false,
					`${name} page ${page}`,
				);
			}
			for (const size of [1, 50, 100, "25"]) {
				assert.equal(
					parseWith(schemas, name, { ...base, page_size: size }).success,
					true,
					`${name} size ${size}`,
				);
			}
			for (const size of [0, -1, 101, 2.5]) {
				assert.equal(
					parseWith(schemas, name, { ...base, page_size: size }).success,
					false,
					`${name} size ${size}`,
				);
			}
			assert.equal(parseWith(schemas, name, base).success, true, name);
		}
	});

	it("requires metadata_key for the metadata group tool", () => {
		assert.equal(
			parseWith(schemas, "get_analytics_group_metadata", TIME_RANGE).success,
			false,
		);
		assert.equal(
			parseWith(schemas, "get_analytics_group_metadata", {
				...TIME_RANGE,
				metadata_key: 5,
			}).success,
			false,
		);
		assert.equal(
			parseWith(schemas, "get_analytics_group_metadata", {
				...TIME_RANGE,
				metadata_key: "env",
			}).success,
			true,
		);
	});

	it("accepts only known provider metrics and typed ordering/total options", () => {
		const metrics = [
			"requests",
			"cost",
			"total_tokens",
			"avg_tokens",
			"avg_input_tokens",
			"avg_output_tokens",
			"avg_latency",
			"p95_latency",
			"p99_latency",
			"success_rate",
			"error_count",
			"cache_hit_rate",
			"last_seen",
			"first_seen",
		];
		const name = "get_analytics_group_providers";
		for (const metric of metrics) {
			assert.equal(
				parseWith(schemas, name, { ...TIME_RANGE, columns: [metric] }).success,
				true,
				metric,
			);
		}
		assert.equal(
			parseWith(schemas, name, { ...TIME_RANGE, columns: metrics }).success,
			true,
		);
		assert.equal(
			parseWith(schemas, name, { ...TIME_RANGE, columns: [] }).success,
			true,
		);
		assert.equal(
			parseWith(schemas, name, { ...TIME_RANGE, columns: ["bogus"] }).success,
			false,
		);
		assert.equal(
			parseWith(schemas, name, { ...TIME_RANGE, columns: "requests" }).success,
			false,
		);
		for (const [key, ok, bad] of [
			["order_by", "cost", 5],
			["order_by_type", "desc", 5],
			["include_total", true, "true"],
		] as const) {
			assert.equal(
				parseWith(schemas, name, { ...TIME_RANGE, [key]: ok }).success,
				true,
				key,
			);
			assert.equal(
				parseWith(schemas, name, { ...TIME_RANGE, [key]: bad }).success,
				false,
				key,
			);
		}
		assert.equal(
			parseWith(schemas, name, { ...TIME_RANGE, include_total: false }).success,
			true,
		);
	});
});

describe("analytics workspace scope guard", () => {
	const SCOPED = ["get_cache_summary", "get_analytics_group_providers"];

	async function attempt(
		name: string,
		extra: Record<string, unknown>,
	): Promise<{ error?: Error; calls: number }> {
		let calls = 0;
		const bump = async () => {
			calls += 1;
			return { summary: {}, data: [] };
		};
		const callbacks = registerToolCallbacks((server) => {
			registerAnalyticsTools(
				server as never,
				{
					analytics: {
						getCacheSummary: bump,
						getAnalyticsGroupProviders: bump,
					},
				} as never,
			);
		});
		try {
			await needCallback(callbacks, name)({ ...TIME_RANGE, ...extra });
			return { calls };
		} catch (error) {
			return { error: error as Error, calls };
		}
	}

	it("accepts each single scope selector on its own", async () => {
		for (const name of SCOPED) {
			for (const extra of [
				{ workspace_slug: "ws" },
				{ include_all_workspaces: true },
				{ exclude_workspace_slugs: "ws-old" },
			]) {
				const outcome = await attempt(name, extra);
				assert.equal(
					outcome.error,
					undefined,
					`${name} ${JSON.stringify(extra)}`,
				);
				assert.equal(outcome.calls, 1);
			}
		}
	});

	it("rejects without reaching the service when no usable selector is given", async () => {
		for (const name of SCOPED) {
			for (const extra of [
				{},
				{ include_all_workspaces: false },
				{ workspace_slug: "" },
				{ exclude_workspace_slugs: "" },
				{
					workspace_slug: "",
					include_all_workspaces: false,
					exclude_workspace_slugs: "",
				},
			]) {
				const outcome = await attempt(name, extra);
				assert.match(
					outcome.error?.message ?? "",
					/^Provide workspace_slug, include_all_workspaces=true, or exclude_workspace_slugs to choose an analytics scope$/,
					`${name} ${JSON.stringify(extra)}`,
				);
				assert.equal(outcome.calls, 0);
			}
		}
	});

	it("does not impose the scope requirement on other analytics tools", async () => {
		const { calls, callbacks } = recordingAnalytics({
			getCostAnalytics: { summary: {}, data_points: [] },
			getAnalyticsGroupUsers: { data: [] },
		});
		await needCallback(callbacks, "get_cost_analytics")(TIME_RANGE);
		await needCallback(callbacks, "get_analytics_group_users")(TIME_RANGE);
		assert.equal(calls.length, 2);
	});
});

describe("analytics param normalization precedence", () => {
	async function normalized(
		input: Record<string, unknown>,
	): Promise<Record<string, unknown>> {
		const { calls, callbacks } = recordingAnalytics({
			getCostAnalytics: { summary: {}, data_points: [] },
		});
		await needCallback(
			callbacks,
			"get_cost_analytics",
		)({
			...TIME_RANGE,
			...input,
		});
		assert.equal(calls.length, 1);
		return calls[0]?.args[0] as Record<string, unknown>;
	}

	const PAIRS: ReadonlyArray<readonly [string, string, unknown, string]> = [
		["status_codes", "status_code", ["400", "500"], "400,500"],
		["virtual_key_slugs", "virtual_keys", ["a", "b"], "a,b"],
		["config_slugs", "configs", ["c1", "c2"], "c1,c2"],
		["provider_models", "ai_org_model", ["x__y", "z__w"], "x__y,z__w"],
		["deployment_ids", "deployment_id", ["d1", "d2"], "d1,d2"],
		["trace_ids", "trace_id", ["t1", "t2"], "t1,t2"],
		["span_ids", "span_id", ["s1", "s2"], "s1,s2"],
	];

	it("maps every alias onto its legacy key and drops the alias", async () => {
		for (const [alias, legacy, value, expected] of PAIRS) {
			const out = await normalized({ [alias]: value });
			assert.equal(out[legacy], expected, alias);
			assert.equal(alias in out, false, `${alias} should be stripped`);
		}
		const out = await normalized({ metadata_filter: { env: "prod" } });
		assert.equal(out.metadata, '{"env":"prod"}');
		assert.equal("metadata_filter" in out, false);
	});

	it("lets the alias win over the legacy key, even when the alias is empty", async () => {
		for (const [alias, legacy, value, expected] of PAIRS) {
			const out = await normalized({ [alias]: value, [legacy]: "legacy" });
			assert.equal(out[legacy], expected, alias);
			const emptied = await normalized({ [alias]: [], [legacy]: "legacy" });
			assert.equal(emptied[legacy], "", `${alias} empty array`);
		}
		const meta = await normalized({
			metadata_filter: { a: 1 },
			metadata: '{"b":2}',
		});
		assert.equal(meta.metadata, '{"a":1}');
	});

	it("falls back to the legacy key when the alias is null or absent", async () => {
		for (const [alias, legacy] of PAIRS) {
			const out = await normalized({ [alias]: null, [legacy]: "legacy" });
			assert.equal(out[legacy], "legacy", alias);
			const absent = await normalized({ [legacy]: "legacy" });
			assert.equal(absent[legacy], "legacy", alias);
		}
		const meta = await normalized({
			metadata_filter: null,
			metadata: '{"b":2}',
		});
		assert.equal(meta.metadata, '{"b":2}');
		const none = await normalized({ metadata_filter: undefined });
		assert.equal("metadata" in none, false);
	});

	it("stringifies array members and leaves non-string/non-array legacy values untouched", async () => {
		const out = await normalized({
			status_codes: [400, "500", null],
			span_id: 7,
		});
		assert.equal(out.status_code, "400,500,null");
		assert.equal(out.span_id, 7);
		const apiKeys = await normalized({ api_key_ids: ["k1", "k2"] });
		assert.equal(apiKeys.api_key_ids, "k1,k2");
		const apiString = await normalized({ api_key_ids: "k1" });
		assert.equal(apiString.api_key_ids, "k1");
		const apiNumber = await normalized({ api_key_ids: 5 });
		assert.equal("api_key_ids" in apiNumber, false);
	});

	it("passes string metadata_filter through and serializes arrays and objects", async () => {
		assert.equal(
			(await normalized({ metadata_filter: '{"raw":true}' })).metadata,
			'{"raw":true}',
		);
		assert.equal(
			(await normalized({ metadata_filter: ["a", 1] })).metadata,
			'["a",1]',
		);
		assert.equal(
			"metadata" in (await normalized({ metadata_filter: 5 })),
			false,
		);
		assert.equal((await normalized({ metadata: 5 })).metadata, 5);
	});

	it("does not mutate the caller's params and forwards unrelated keys", async () => {
		const input = {
			...TIME_RANGE,
			status_codes: ["1"],
			workspace_slug: "ws",
			prompt_slug: "p",
			total_units_min: 3,
		};
		const { calls, callbacks } = recordingAnalytics({
			getCostAnalytics: { summary: {}, data_points: [] },
		});
		await needCallback(callbacks, "get_cost_analytics")(input);
		assert.deepEqual(input.status_codes, ["1"]);
		assert.deepEqual(calls[0]?.args[0], {
			...TIME_RANGE,
			status_code: "1",
			workspace_slug: "ws",
			prompt_slug: "p",
			total_units_min: 3,
		});
	});
});

describe("analytics graph tools: per-tool field mapping", () => {
	const TS = "2024-01-01T00:00:00Z";
	const TS2 = "2024-01-02T00:00:00Z";
	const TS3 = "2024-01-03T00:00:00Z";

	const CASES: ReadonlyArray<{
		tool: string;
		method: string;
		summary: Record<string, unknown>;
		points: Array<Record<string, unknown>>;
		expectedSummary: Record<string, unknown>;
		expectedPoints: Array<Record<string, unknown>>;
	}> = [
		{
			tool: "get_cost_analytics",
			method: "getCostAnalytics",
			summary: { total: 11, avg: 12, junk: 1 },
			points: [
				{ timestamp: TS, total: 1, avg: 2, junk: 1 },
				{ timestamp: TS2, total: 3, avg: 4 },
				{ timestamp: TS3, total: 5, avg: 6 },
			],
			expectedSummary: { total_cost: 11, average_cost_per_request: 12 },
			expectedPoints: [
				{ timestamp: TS, total_cost: 1, average_cost: 2 },
				{ timestamp: TS2, total_cost: 3, average_cost: 4 },
				{ timestamp: TS3, total_cost: 5, average_cost: 6 },
			],
		},
		{
			tool: "get_request_analytics",
			method: "getRequestAnalytics",
			summary: { total: 11, success: 12, failed: 13 },
			points: [
				{ timestamp: TS, total: 1, success: 2, failed: 3 },
				{ timestamp: TS2, total: 4, success: 5, failed: 6 },
			],
			expectedSummary: {
				total_requests: 11,
				successful_requests: 12,
				failed_requests: 13,
			},
			expectedPoints: [
				{ timestamp: TS, total: 1, success: 2, failed: 3 },
				{ timestamp: TS2, total: 4, success: 5, failed: 6 },
			],
		},
		{
			tool: "get_token_analytics",
			method: "getTokenAnalytics",
			summary: { total: 11, avg: 12 },
			points: [
				{ timestamp: TS, total: 1, avg: 2 },
				{ timestamp: TS2, total: 3, avg: 4 },
			],
			expectedSummary: { total: 11, avg: 12 },
			expectedPoints: [
				{ timestamp: TS, total: 1, avg: 2 },
				{ timestamp: TS2, total: 3, avg: 4 },
			],
		},
		{
			tool: "get_latency_analytics",
			method: "getLatencyAnalytics",
			summary: { avg: 11, p50: 12, p90: 13, p99: 14 },
			points: [
				{ timestamp: TS, avg: 1, p50: 2, p90: 3, p99: 4 },
				{ timestamp: TS2, avg: 5, p50: 6, p90: 7, p99: 8 },
			],
			expectedSummary: {
				avg_latency_ms: 11,
				p50_latency_ms: 12,
				p90_latency_ms: 13,
				p99_latency_ms: 14,
			},
			expectedPoints: [
				{ timestamp: TS, avg: 1, p50: 2, p90: 3, p99: 4 },
				{ timestamp: TS2, avg: 5, p50: 6, p90: 7, p99: 8 },
			],
		},
		{
			tool: "get_error_analytics",
			method: "getErrorAnalytics",
			summary: { total: 11 },
			points: [
				{ timestamp: TS, total: 1 },
				{ timestamp: TS2, total: 2 },
			],
			expectedSummary: { total_errors: 11 },
			expectedPoints: [
				{ timestamp: TS, total_errors: 1 },
				{ timestamp: TS2, total_errors: 2 },
			],
		},
		{
			tool: "get_error_rate_analytics",
			method: "getErrorRateAnalytics",
			summary: { rate: 11 },
			points: [
				{ timestamp: TS, rate: 1 },
				{ timestamp: TS2, rate: 2 },
			],
			expectedSummary: { error_rate_percent: 11 },
			expectedPoints: [
				{ timestamp: TS, error_rate_percent: 1 },
				{ timestamp: TS2, error_rate_percent: 2 },
			],
		},
		{
			tool: "get_cache_hit_latency",
			method: "getCacheHitLatency",
			summary: { total: 11, avg: 12 },
			points: [
				{ timestamp: TS, total: 1, avg: 2 },
				{ timestamp: TS2, total: 3, avg: 4 },
			],
			expectedSummary: { total_latency: 11, avg_latency: 12 },
			expectedPoints: [
				{ timestamp: TS, total: 1, avg: 2 },
				{ timestamp: TS2, total: 3, avg: 4 },
			],
		},
		{
			tool: "get_cache_hit_rate",
			method: "getCacheHitRate",
			summary: { rate: 11, total: 12 },
			points: [
				{
					timestamp: TS,
					simple_hits: 1,
					semantic_hits: 2,
					rate: 3,
					cumulative_simple_cache_savings: 4,
					cumulative_semantic_cache_savings: 5,
				},
				{
					timestamp: TS2,
					simple_hits: 6,
					semantic_hits: 7,
					rate: 8,
					cumulative_simple_cache_savings: 9,
					cumulative_semantic_cache_savings: 10,
				},
			],
			expectedSummary: { hit_rate: 11, total_hits: 12 },
			expectedPoints: [
				{
					timestamp: TS,
					simple_hits: 1,
					semantic_hits: 2,
					rate: 3,
					cumulative_simple_cache_savings: 4,
					cumulative_semantic_cache_savings: 5,
				},
				{
					timestamp: TS2,
					simple_hits: 6,
					semantic_hits: 7,
					rate: 8,
					cumulative_simple_cache_savings: 9,
					cumulative_semantic_cache_savings: 10,
				},
			],
		},
		{
			tool: "get_users_analytics",
			method: "getUsersAnalytics",
			summary: { total: 11 },
			points: [
				{ timestamp: TS, total: 1 },
				{ timestamp: TS2, total: 2 },
				{ timestamp: TS3, total: 3 },
			],
			expectedSummary: { total: 11 },
			expectedPoints: [
				{ timestamp: TS, total: 1 },
				{ timestamp: TS2, total: 2 },
				{ timestamp: TS3, total: 3 },
			],
		},
	];

	for (const testCase of CASES) {
		it(`${testCase.tool} maps summary and per-bucket fields and counts points`, async () => {
			const { calls, callbacks } = recordingAnalytics({
				[testCase.method]: {
					object: "analytics-graph",
					summary: testCase.summary,
					data_points: testCase.points,
				},
			});
			const payload = payloadOf(
				await needCallback(callbacks, testCase.tool)(TIME_RANGE),
			);
			assert.deepEqual(
				calls.map((call) => call.method),
				[testCase.method],
			);
			assert.deepEqual(calls[0]?.args, [TIME_RANGE]);
			assert.deepEqual(payload, {
				summary: testCase.expectedSummary,
				point_count: testCase.points.length,
				data_points: testCase.expectedPoints,
			});
		});
	}

	it("every generic graph tool counts all points and keeps raw fields", async () => {
		const names = ALL_TOOL_NAMES.slice(10, 18);
		for (const name of names) {
			const method = name
				.split("_")
				.map((part, index) =>
					index === 0 ? part : part[0]?.toUpperCase() + part.slice(1),
				)
				.join("");
			const { calls, callbacks } = recordingAnalytics({
				[method]: {
					summary: { s: name },
					data_points: [{ a: 1 }, { a: 2 }, { a: 3 }],
				},
			});
			const payload = payloadOf(
				await needCallback(callbacks, name)(TIME_RANGE),
			);
			assert.equal(calls.length, 1, name);
			assert.equal(payload.point_count, 3, name);
			assert.deepEqual(payload.summary, { s: name });
			assert.deepEqual(payload.data_points, [{ a: 1 }, { a: 2 }, { a: 3 }]);
			assert.deepEqual(Object.keys(payload).sort(), [
				"data_points",
				"point_count",
				"summary",
			]);
		}
	});

	it("passes the exact cache summary object through unchanged", async () => {
		const summary = { hits: 1, avg_latency: 2, total_requests: 3, extra: "x" };
		const { calls, callbacks } = recordingAnalytics({
			getCacheSummary: { summary, ignored: true },
		});
		const payload = payloadOf(
			await needCallback(
				callbacks,
				"get_cache_summary",
			)({
				...TIME_RANGE,
				workspace_slug: "ws",
				status_codes: ["200"],
			}),
		);
		assert.deepEqual(payload, summary);
		assert.deepEqual(calls[0]?.args, [
			{ ...TIME_RANGE, workspace_slug: "ws", status_code: "200" },
		]);
	});
});

describe("analytics group tools: forwarding and response shape", () => {
	const PAGING = { current_page: 2, page_size: 7 };

	const GROUPS: ReadonlyArray<{
		tool: string;
		method: string;
		label: string;
	}> = [
		{
			tool: "get_analytics_group_users",
			method: "getAnalyticsGroupUsers",
			label: "users",
		},
		{
			tool: "get_analytics_group_models",
			method: "getAnalyticsGroupModels",
			label: "models",
		},
		{
			tool: "get_analytics_group_mcp",
			method: "getAnalyticsGroupMcp",
			label: "mcp_servers",
		},
		{
			tool: "get_analytics_group_a2a",
			method: "getAnalyticsGroupA2a",
			label: "agents",
		},
	];

	for (const group of GROUPS) {
		it(`${group.tool} forwards normalized params and shapes ${group.label}`, async () => {
			const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
			const { calls, callbacks } = recordingAnalytics({
				[group.method]: { total: 41, data: rows },
			});
			const payload = payloadOf(
				await needCallback(
					callbacks,
					group.tool,
				)({ ...TIME_RANGE, ...PAGING, trace_ids: ["t1", "t2"] }),
			);
			assert.deepEqual(
				calls.map((call) => call.method),
				[group.method],
			);
			assert.deepEqual(calls[0]?.args, [
				{ ...TIME_RANGE, ...PAGING, trace_id: "t1,t2" },
			]);
			assert.deepEqual(payload, {
				total_groups: 41,
				group_count: 3,
				[group.label]: rows,
			});
		});
	}

	it("get_analytics_group_metadata splits metadata_key from the normalized params", async () => {
		const rows = [{ k: 1 }, { k: 2 }];
		const { calls, callbacks } = recordingAnalytics({
			getAnalyticsGroupMetadata: { total: 9, data: rows },
		});
		const payload = payloadOf(
			await needCallback(
				callbacks,
				"get_analytics_group_metadata",
			)({
				...TIME_RANGE,
				...PAGING,
				metadata_key: "client_id",
				metadata_filter: { env: "prod" },
			}),
		);
		assert.deepEqual(calls[0]?.args, [
			"client_id",
			{ ...TIME_RANGE, ...PAGING, metadata: '{"env":"prod"}' },
		]);
		assert.deepEqual(payload, {
			total_groups: 9,
			group_count: 2,
			metadata_groups: rows,
		});
	});

	it("get_analytics_group_workspaces reports is_quota_exceeded alongside the groups", async () => {
		const rows = [{ workspace_slug: "a" }, { workspace_slug: "b" }];
		for (const quota of [true, false]) {
			const { calls, callbacks } = recordingAnalytics({
				getAnalyticsGroupWorkspaces: {
					total: 5,
					data: rows,
					is_quota_exceeded: quota,
				},
			});
			const payload = payloadOf(
				await needCallback(
					callbacks,
					"get_analytics_group_workspaces",
				)({
					...TIME_RANGE,
					...PAGING,
				}),
			);
			assert.deepEqual(calls[0]?.args, [{ ...TIME_RANGE, ...PAGING }]);
			assert.deepEqual(payload, {
				total_groups: 5,
				group_count: 2,
				workspaces: rows,
				is_quota_exceeded: quota,
			});
		}
		const { callbacks } = recordingAnalytics({
			getAnalyticsGroupWorkspaces: { total: 0, data: [] },
		});
		const bare = payloadOf(
			await needCallback(
				callbacks,
				"get_analytics_group_workspaces",
			)(TIME_RANGE),
		);
		assert.deepEqual(bare, { group_count: 0, workspaces: [], total_groups: 0 });
	});

	it("get_analytics_group_providers joins columns, stringifies include_total and returns total/providers only", async () => {
		const rows = [{ provider: "openai" }, { provider: "anthropic" }];
		const { calls, callbacks } = recordingAnalytics({
			getAnalyticsGroupProviders: { total: 2, data: rows, other: 1 },
		});
		const scope = { ...TIME_RANGE, workspace_slug: "ws" };
		const payload = payloadOf(
			await needCallback(
				callbacks,
				"get_analytics_group_providers",
			)({
				...scope,
				...PAGING,
				columns: ["requests", "cost"],
				include_total: true,
				order_by: "cost",
				order_by_type: "desc",
				provider_models: ["openai__gpt-4"],
			}),
		);
		assert.deepEqual(calls[0]?.args, [
			{
				...scope,
				...PAGING,
				columns: "requests,cost",
				include_total: "true",
				order_by: "cost",
				order_by_type: "desc",
				ai_org_model: "openai__gpt-4",
			},
		]);
		assert.deepEqual(payload, { total: 2, providers: rows });

		await needCallback(callbacks, "get_analytics_group_providers")(scope);
		const bareArgs = calls[1]?.args[0] as Record<string, unknown>;
		assert.equal(bareArgs.columns, undefined);
		assert.equal(bareArgs.include_total, undefined);
		assert.equal(bareArgs.workspace_slug, "ws");
	});

	it("reports group_count as zero for an empty page", async () => {
		const { callbacks } = recordingAnalytics({
			getAnalyticsGroupUsers: { total: 0, data: [] },
		});
		const payload = payloadOf(
			await needCallback(callbacks, "get_analytics_group_users")(TIME_RANGE),
		);
		assert.deepEqual(payload, { total_groups: 0, group_count: 0, users: [] });
	});
});
