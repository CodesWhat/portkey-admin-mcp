// MT38: the scoped Stryker run over src/services left 72 survivors in 13
// files. 71 are killed by the "MT38" describes and the prompt migration and
// promotion cases in this file: list calls with no params, query names for
// every filter, null JSON bodies, the `{ success: true }` returns, the
// access-policy object name, and the update bodies handed to put and
// updatePrompt. One is recorded as equivalent:
//
// - health.service.ts:54 `if (this.inFlight === probe)` -> `true`. ping() only
//   reaches `this.inFlight = probe` when inFlight is null, and a second caller
//   that arrives while a probe runs returns the existing promise before it can
//   assign. Nothing else writes inFlight, so when the finally block runs
//   inFlight is always still `probe`; the guard can't be false and no input
//   tells the two apart.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { FetchError } from "../src/lib/fetch.js";
import { Logger } from "../src/lib/logger.js";
import { AccessPoliciesService } from "../src/services/access-policies.service.js";
import { AnalyticsService } from "../src/services/analytics.service.js";
import {
	BaseService,
	isPrivateOrLocalHost,
	validateUrl,
} from "../src/services/base.service.js";
import { CollectionsService } from "../src/services/collections.service.js";
import { ConfigsService } from "../src/services/configs.service.js";
import { DeploymentsService } from "../src/services/deployments.service.js";
import { GuardrailsService } from "../src/services/guardrails.service.js";
import { HealthService } from "../src/services/health.service.js";
import { IntegrationsService } from "../src/services/integrations.service.js";
import { KeysService } from "../src/services/keys.service.js";
import { LabelsService } from "../src/services/labels.service.js";
import { LimitsService } from "../src/services/limits.service.js";
import { LoggingService } from "../src/services/logging.service.js";
import { McpIntegrationsService } from "../src/services/mcp-integrations.service.js";
import { McpServersService } from "../src/services/mcp-servers.service.js";
import { PartialsService } from "../src/services/partials.service.js";
import { PromptsService } from "../src/services/prompts.service.js";
import { ProvidersService } from "../src/services/providers.service.js";
import { SecretReferencesService } from "../src/services/secret-references.service.js";
import { TracingService } from "../src/services/tracing.service.js";
import { UsersService } from "../src/services/users.service.js";
import { WorkspacesService } from "../src/services/workspaces.service.js";

const BASE_URL = "https://api.example.com/v1";

interface QueuedResponse {
	body?: unknown;
	error?: unknown;
	status: number;
}

interface CapturedFetch {
	input: RequestInfo | URL;
	init?: RequestInit;
}

let capturedFetches: CapturedFetch[] = [];
let queuedResponses: QueuedResponse[] = [];
let originalFetch: typeof globalThis.fetch;

class TestBaseClient extends BaseService {
	request(path: string): Promise<unknown> {
		return this.get(path);
	}
}

function enqueue(body: unknown = {}, status = 200): void {
	queuedResponses.push({ body, status });
}

function enqueueError(error: unknown): void {
	queuedResponses.push({ error, status: 0 });
}

function capturedUrl(index: number): URL {
	return new URL(String(capturedFetches[index]?.input));
}

/** Assert every captured call, in order, by method and pathname. */
function assertRoutes(
	expected: ReadonlyArray<readonly [string, string]>,
): void {
	assert.deepEqual(
		capturedFetches.map((call) => [
			call.init?.method ?? "GET",
			new URL(String(call.input)).pathname,
		]),
		expected,
	);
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
		if (queued.error !== undefined) {
			throw queued.error;
		}
		if (queued.status === 204) {
			return new Response(null, { status: 204 });
		}
		return Response.json(queued.body, { status: queued.status });
	}) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("AnalyticsService request routing", () => {
	it("routes every graph endpoint with the complete filter set", async () => {
		const service = new AnalyticsService("test-key", BASE_URL);
		const params = {
			time_of_generation_min: "2026-08-01T00:00:00Z",
			time_of_generation_max: "2026-08-02T00:00:00Z",
			total_units_min: 0,
			total_units_max: 10,
			cost_min: 0,
			cost_max: 5,
			prompt_token_min: 1,
			prompt_token_max: 20,
			completion_token_min: 2,
			completion_token_max: 30,
			status_code: "200",
			weighted_feedback_min: -1,
			weighted_feedback_max: 1,
			virtual_keys: "vk-1",
			configs: "cfg-1",
			workspace_slug: "workspace",
			api_key_ids: "key-1",
			metadata: "team:platform",
			ai_org_model: "openai/gpt-5",
			trace_id: "trace-1",
			span_id: "span-1",
			prompt_slug: "support-agent",
		};

		await service.getCostAnalytics(params);
		await service.getRequestAnalytics(params);
		await service.getTokenAnalytics(params);
		await service.getLatencyAnalytics(params);
		await service.getErrorAnalytics(params);
		await service.getErrorRateAnalytics(params);
		await service.getCacheHitLatency(params);
		await service.getCacheHitRate(params);
		await service.getUsersAnalytics(params);
		await service.getErrorStacksAnalytics(params);
		await service.getErrorStatusCodesAnalytics(params);
		await service.getUserRequestsAnalytics(params);
		await service.getRescuedRequestsAnalytics(params);
		await service.getFeedbackAnalytics(params);
		await service.getFeedbackModelsAnalytics(params);
		await service.getFeedbackScoresAnalytics(params);
		await service.getFeedbackWeightedAnalytics(params);

		assert.deepEqual(
			capturedFetches.map((_, index) => capturedUrl(index).pathname),
			[
				"/v1/analytics/graphs/cost",
				"/v1/analytics/graphs/requests",
				"/v1/analytics/graphs/tokens",
				"/v1/analytics/graphs/latency",
				"/v1/analytics/graphs/errors",
				"/v1/analytics/graphs/errors/rate",
				"/v1/analytics/graphs/cache/latency",
				"/v1/analytics/graphs/cache/hit-rate",
				"/v1/analytics/graphs/users",
				"/v1/analytics/graphs/errors/stacks",
				"/v1/analytics/graphs/errors/status-codes",
				"/v1/analytics/graphs/users/requests",
				"/v1/analytics/graphs/requests/rescued",
				"/v1/analytics/graphs/feedbacks",
				"/v1/analytics/graphs/feedbacks/ai-models",
				"/v1/analytics/graphs/feedbacks/scores",
				"/v1/analytics/graphs/feedbacks/weighted",
			],
		);
		assert.equal(capturedUrl(0).searchParams.get("total_units_min"), "0");
		assert.equal(
			capturedUrl(0).searchParams.get("prompt_slug"),
			"support-agent",
		);
		const headers = capturedFetches[0]?.init?.headers as Record<string, string>;
		assert.equal(headers["x-portkey-api-key"], "test-key");
		assertRoutes([
			["GET", "/v1/analytics/graphs/cost"],
			["GET", "/v1/analytics/graphs/requests"],
			["GET", "/v1/analytics/graphs/tokens"],
			["GET", "/v1/analytics/graphs/latency"],
			["GET", "/v1/analytics/graphs/errors"],
			["GET", "/v1/analytics/graphs/errors/rate"],
			["GET", "/v1/analytics/graphs/cache/latency"],
			["GET", "/v1/analytics/graphs/cache/hit-rate"],
			["GET", "/v1/analytics/graphs/users"],
			["GET", "/v1/analytics/graphs/errors/stacks"],
			["GET", "/v1/analytics/graphs/errors/status-codes"],
			["GET", "/v1/analytics/graphs/users/requests"],
			["GET", "/v1/analytics/graphs/requests/rescued"],
			["GET", "/v1/analytics/graphs/feedbacks"],
			["GET", "/v1/analytics/graphs/feedbacks/ai-models"],
			["GET", "/v1/analytics/graphs/feedbacks/scores"],
			["GET", "/v1/analytics/graphs/feedbacks/weighted"],
		]);
	});

	it("routes paginated groups and rejects an empty metadata key", async () => {
		const service = new AnalyticsService("test-key", BASE_URL);
		const params = {
			time_of_generation_min: "2026-08-01T00:00:00Z",
			time_of_generation_max: "2026-08-02T00:00:00Z",
			current_page: 2,
			page_size: 25,
		};

		await service.getAnalyticsGroupUsers(params);
		await service.getAnalyticsGroupModels(params);
		await service.getAnalyticsGroupMetadata("team/name", params);

		assert.deepEqual(
			capturedFetches.map((_, index) => capturedUrl(index).pathname),
			[
				"/v1/analytics/groups/users",
				"/v1/analytics/groups/ai-models",
				"/v1/analytics/groups/metadata/team%2Fname",
			],
		);
		assert.equal(capturedUrl(2).searchParams.get("current_page"), "2");
		assert.equal(capturedUrl(2).searchParams.get("page_size"), "25");
		await assert.rejects(
			service.getAnalyticsGroupMetadata("  ", params),
			/metadataKey is required/,
		);
		assert.equal(capturedFetches.length, 3);
	});

	it("serializes organisation workspace scope on graph, summary, and grouped analytics", async () => {
		const service = new AnalyticsService("test-key", BASE_URL);
		const params = {
			time_of_generation_min: "2026-10-01T00:00:00Z",
			time_of_generation_max: "2026-10-02T00:00:00Z",
			include_all_workspaces: true,
			exclude_workspace_slugs: "ws-legacy,ws-archived",
		};
		await service.getCostAnalytics(params);
		await service.getCacheSummary(params);
		await service.getAnalyticsGroupProviders(params);
		await service.getRequestAnalytics({
			...params,
			include_all_workspaces: false,
			workspace_slug: "ws-current",
		});
		for (let index = 0; index < capturedFetches.length; index += 1) {
			assert.equal(
				capturedUrl(index).searchParams.get("include_all_workspaces"),
				index === 3 ? "false" : "true",
			);
			assert.equal(
				capturedUrl(index).searchParams.get("exclude_workspace_slugs"),
				"ws-legacy,ws-archived",
			);
		}
		assert.equal(
			capturedUrl(3).searchParams.get("workspace_slug"),
			"ws-current",
		);
		assertRoutes([
			["GET", "/v1/analytics/graphs/cost"],
			["GET", "/v1/analytics/summary/cache"],
			["GET", "/v1/analytics/groups/provider"],
			["GET", "/v1/analytics/graphs/requests"],
		]);
	});

	it("sends deployment_id on graph, summary, and group routes and routes the MCP, A2A, and workspace groups", async () => {
		const service = new AnalyticsService("test-key", BASE_URL);
		const deploymentId =
			"123e4567-e89b-12d3-a456-426614174000,223e4567-e89b-12d3-a456-426614174001";
		const params = {
			time_of_generation_min: "2026-08-01T00:00:00Z",
			time_of_generation_max: "2026-08-02T00:00:00Z",
			deployment_id: deploymentId,
			current_page: 1,
			page_size: 10,
		};

		await service.getCostAnalytics(params);
		await service.getCacheSummary({ ...params, workspace_slug: "workspace" });
		await service.getAnalyticsGroupUsers(params);
		await service.getAnalyticsGroupMcp(params);
		await service.getAnalyticsGroupA2a(params);
		await service.getAnalyticsGroupWorkspaces(params);

		assert.deepEqual(
			capturedFetches.map((_, index) => capturedUrl(index).pathname),
			[
				"/v1/analytics/graphs/cost",
				"/v1/analytics/summary/cache",
				"/v1/analytics/groups/users",
				"/v1/analytics/groups/mcp",
				"/v1/analytics/groups/a2a",
				"/v1/analytics/groups/workspaces",
			],
		);
		for (let index = 0; index < capturedFetches.length; index += 1) {
			assert.equal(
				capturedUrl(index).searchParams.get("deployment_id"),
				deploymentId,
			);
		}
		assert.equal(capturedUrl(3).searchParams.get("current_page"), "1");
		assert.equal(capturedUrl(5).searchParams.get("page_size"), "10");
		assertRoutes([
			["GET", "/v1/analytics/graphs/cost"],
			["GET", "/v1/analytics/summary/cache"],
			["GET", "/v1/analytics/groups/users"],
			["GET", "/v1/analytics/groups/mcp"],
			["GET", "/v1/analytics/groups/a2a"],
			["GET", "/v1/analytics/groups/workspaces"],
		]);
	});

	it("routes cache summary and provider grouped analytics with current options", async () => {
		const service = new AnalyticsService("test-key", BASE_URL);
		const base = {
			workspace_slug: "workspace",
			time_of_generation_min: "2026-08-01T00:00:00Z",
			time_of_generation_max: "2026-08-02T00:00:00Z",
		};

		await service.getCacheSummary({ ...base, trace_id: "trace-1" });
		await service.getAnalyticsGroupProviders({
			...base,
			current_page: 0,
			page_size: 0,
			order_by: "requests",
			order_by_type: "desc",
			columns: "requests,cost,p95_latency",
			include_total: "false",
		});

		assert.equal(capturedUrl(0).pathname, "/v1/analytics/summary/cache");
		assert.equal(capturedUrl(0).searchParams.get("trace_id"), "trace-1");
		assert.equal(capturedUrl(1).pathname, "/v1/analytics/groups/provider");
		assert.equal(capturedUrl(1).searchParams.get("current_page"), "0");
		assert.equal(capturedUrl(1).searchParams.get("page_size"), "0");
		assert.equal(
			capturedUrl(1).searchParams.get("columns"),
			"requests,cost,p95_latency",
		);
		assert.equal(capturedUrl(1).searchParams.get("include_total"), "false");
	});
});

describe("DeploymentsService request routing", () => {
	it("uses current deployment filters, request bodies, encoded ids, and archival delete", async () => {
		const service = new DeploymentsService("test-key", BASE_URL);

		enqueue({ object: "list", total: 0, data: [] });
		await service.listDeployments({
			organisation_id: "org-1",
			status: "active",
			type: "production",
			workspace_slug: ["primary", "secondary"],
			search: "edge",
			tags: { cloud: "aws", region: "us-west-2" },
		});
		enqueue({ id: "dep-1", client_auth: "one-time-secret" });
		await service.registerDeployment({
			name: "Edge",
			type: "production",
			auth_settings: { gateway_base_url: "https://edge.example.com" },
			tags: { cloud: "aws" },
		});
		enqueue({ id: "dep-1" });
		await service.getDeployment("dep/one", "org-1");
		enqueue({ client_auth: "rotated-secret" });
		await service.updateDeployment("dep/one", {
			rotate_auth: true,
			tags: null,
		});
		enqueue({});
		await service.archiveDeployment("dep/one");
		enqueue({ object: "deployment", status: "healthy" });
		await service.pingDeployment("dep/one");

		const listUrl = capturedUrl(0);
		assert.equal(listUrl.pathname, "/v2/deployments");
		assert.deepEqual(listUrl.searchParams.getAll("workspace_slug"), [
			"primary",
			"secondary",
		]);
		assert.equal(listUrl.searchParams.get("organisation_id"), "org-1");
		assert.equal(listUrl.searchParams.get("status"), "active");
		assert.equal(listUrl.searchParams.get("type"), "production");
		assert.equal(listUrl.searchParams.get("search"), "edge");
		assert.equal(
			listUrl.searchParams.get("tags"),
			JSON.stringify({ cloud: "aws", region: "us-west-2" }),
		);
		assert.deepEqual(capturedBody(1), {
			name: "Edge",
			type: "production",
			auth_settings: { gateway_base_url: "https://edge.example.com" },
			tags: { cloud: "aws" },
		});
		assert.equal(capturedUrl(2).pathname, "/v2/deployments/dep%2Fone");
		assert.equal(capturedUrl(2).searchParams.get("organisation_id"), "org-1");
		assert.equal(capturedFetches[3]?.init?.method, "PUT");
		assert.deepEqual(capturedBody(3), { rotate_auth: true, tags: null });
		assert.equal(capturedFetches[4]?.init?.method, "DELETE");
		assertRoutes([
			["GET", "/v2/deployments"],
			["POST", "/v2/deployments"],
			["GET", "/v2/deployments/dep%2Fone"],
			["PUT", "/v2/deployments/dep%2Fone"],
			["DELETE", "/v2/deployments/dep%2Fone"],
			["GET", "/v2/deployments/dep%2Fone/ping"],
		]);
	});
});

describe("IntegrationsService tags", () => {
	it("serializes the list tags filter as JSON and forwards tag bodies", async () => {
		const service = new IntegrationsService("test-key", BASE_URL);
		await service.listIntegrations({ tags: { env: "prod", team: "ml" } });
		await service.listIntegrations({ page_size: 5 });
		await service.createIntegration({
			name: "OpenAI",
			ai_provider_id: "openai",
			tags: { env: "prod" },
		});
		await service.updateIntegration("integration/one", {
			tags: { env: "staging" },
		});
		await service.updateIntegration("integration/one", { tags: null });

		assert.equal(capturedUrl(0).pathname, "/v1/integrations");
		assert.equal(
			capturedUrl(0).searchParams.get("tags"),
			JSON.stringify({ env: "prod", team: "ml" }),
		);
		assert.equal(capturedUrl(1).searchParams.has("tags"), false);
		assert.deepEqual(capturedBody(2), {
			name: "OpenAI",
			ai_provider_id: "openai",
			tags: { env: "prod" },
		});
		assert.deepEqual(capturedBody(3), { tags: { env: "staging" } });
		assert.deepEqual(capturedBody(4), { tags: null });
		assertRoutes([
			["GET", "/v1/integrations"],
			["GET", "/v1/integrations"],
			["POST", "/v1/integrations"],
			["PUT", "/v1/integrations/integration%2Fone"],
			["PUT", "/v1/integrations/integration%2Fone"],
		]);
	});
});

describe("PromptsService workflows", () => {
	it("maps the direct prompt API and normalizes responses", async () => {
		const service = new PromptsService("test-key", BASE_URL);
		const rawPrompt = {
			id: "prompt-1",
			name: "Support dev",
			slug: "support-dev",
			collection_id: "collection-1",
			workspace_id: "workspace-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-02T00:00:00Z",
			prompt_version_id: "version-1",
			prompt_version: 3,
			prompt_version_description: "current",
			string: "Hello {{name}}",
			parameters: { name: "Ada" },
			model: "openai/gpt-5",
			virtual_key: "vk-1",
			template_metadata: { app: "support", env: "dev" },
			prompt_version_label_id: "label-1",
		};

		enqueue({ id: "prompt-1", slug: "support-dev", version_id: "version-1" });
		await service.createPrompt({
			name: "Support dev",
			collection_id: "collection-1",
			string: "Hello {{name}}",
			parameters: { name: "Ada" },
			virtual_key: "vk-1",
		} as never);
		enqueue({ object: "list", total: 0, data: [] });
		await service.listPrompts({
			search: "support",
			current_page: 1,
			page_size: 10,
		});
		enqueue(rawPrompt);
		const prompt = await service.getPrompt("prompt/one");
		assert.equal(prompt.current_version?.version_number, 3);
		assert.equal(prompt.current_version?.prompt_version_label_id, "label-1");
		enqueue({
			id: "prompt-1",
			slug: "support-dev",
			prompt_version_id: "version-2",
		});
		await service.updatePrompt("prompt/one", {
			string: "Updated",
			template_metadata: { env: "prod" },
		});
		enqueue(undefined, 204);
		assert.deepEqual(await service.deletePrompt("prompt/one"), {});
		enqueue({ deleted: true });
		assert.deepEqual(await service.deletePrompt("prompt/two"), {
			deleted: true,
		});
		enqueue({ success: true });
		await service.publishPrompt("prompt/one", {
			version_id: "version-2",
		} as never);
		enqueue(rawPrompt);
		await service.getPromptVersion("prompt/one", "version/two");
		enqueue({});
		assert.deepEqual(
			await service.updatePromptVersion("prompt/one", "version/two", {
				label_id: "label-1",
			}),
			{ success: true },
		);
		enqueue({ object: "list", total: 1, data: [{ id: "version-1" }] });
		assert.deepEqual(await service.listPromptVersions("prompt/one"), [
			{ id: "version-1" },
		]);
		enqueue({ rendered_prompt: "Hello Ada" });
		await service.renderPrompt("prompt/one", {
			variables: { name: "Ada" },
			hyperparameters: { temperature: 0 },
		} as never);
		enqueue({ id: "completion-1" });
		await service.runPromptCompletion("prompt/one", {
			variables: { name: "Ada" },
			hyperparameters: { temperature: 0 },
			metadata: { client_id: "client", app: "support", env: "test" },
		} as never);

		assert.equal(capturedUrl(2).pathname, "/v1/prompts/prompt%2Fone");
		assert.deepEqual(capturedBody(3), {
			string: "Updated",
			patch: true,
			prompt_metadata: { env: "prod" },
		});
		assert.deepEqual(capturedBody(10), {
			temperature: 0,
			variables: { name: "Ada" },
		});
		assert.deepEqual(capturedBody(11), {
			temperature: 0,
			variables: { name: "Ada" },
			metadata: { client_id: "client", app: "support", env: "test" },
			stream: false,
		});
		assertRoutes([
			["POST", "/v1/prompts"],
			["GET", "/v1/prompts"],
			["GET", "/v1/prompts/prompt%2Fone"],
			["PUT", "/v1/prompts/prompt%2Fone"],
			["DELETE", "/v1/prompts/prompt%2Fone"],
			["DELETE", "/v1/prompts/prompt%2Ftwo"],
			["PUT", "/v1/prompts/prompt%2Fone/makeDefault"],
			["GET", "/v1/prompts/prompt%2Fone/versions/version%2Ftwo"],
			["PUT", "/v1/prompts/prompt%2Fone/versions/version%2Ftwo"],
			["GET", "/v1/prompts/prompt%2Fone/versions"],
			["POST", "/v1/prompts/prompt%2Fone/render"],
			["POST", "/v1/prompts/prompt%2Fone/completions"],
		]);
	});

	it("rejects prompt completions without valid billing metadata", async () => {
		const service = new PromptsService("test-key", BASE_URL);
		await assert.rejects(
			service.runPromptCompletion("prompt-1", {} as never),
			/Billing metadata is required/,
		);
		await assert.rejects(
			service.runPromptCompletion("prompt-1", {
				metadata: { client_id: "client" },
			} as never),
			/Billing metadata validation failed: Missing required field: app, Missing required field: env/,
		);
		assert.equal(capturedFetches.length, 0);
	});

	it("preserves raw-template semantics across prompt writes and reads", async () => {
		const service = new PromptsService("test-key", BASE_URL);
		enqueue({ id: "prompt-1", slug: "prompt-1", version_id: "version-1" });
		await service.createPrompt({
			name: "Structural",
			collection_id: "collection-1",
			string: '{"role":"{{role}}"}',
			parameters: {},
			virtual_key: "vk-1",
			is_raw_template: true,
		} as never);
		assert.equal(
			(capturedBody(0) as Record<string, unknown>).is_raw_template,
			1,
		);

		enqueue({
			id: "prompt-1",
			name: "Structural",
			slug: "structural",
			collection_id: "collection-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-01T00:00:00Z",
			prompt_version_id: "version-1",
			prompt_version: 1,
			string: '{"role":"{{role}}"}',
			parameters: {},
			is_raw_template: 1,
		});
		assert.equal(
			(await service.getPrompt("prompt-1")).current_version?.is_raw_template,
			true,
		);

		enqueue({
			id: "prompt-1",
			slug: "structural",
			prompt_version_id: "version-2",
		});
		await service.updatePrompt("prompt-1", { is_raw_template: false } as never);
		assert.equal(
			(capturedBody(2) as Record<string, unknown>).is_raw_template,
			0,
		);
	});

	it("handles dry-run, unchanged, update, and create migrations", async () => {
		const service = new PromptsService("test-key", BASE_URL);
		const migration = {
			name: "Support dev",
			collection_id: "collection-1",
			string: "Hello",
			parameters: { locale: "en" },
			virtual_key: "vk-1",
			app: "support",
			env: "dev",
		};
		const existing = {
			id: "prompt-1",
			name: "Support dev",
			slug: "support-dev",
		};
		const rawPrompt = {
			...existing,
			collection_id: "collection-1",
			workspace_id: "workspace-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-02T00:00:00Z",
			prompt_version_id: "version-1",
			prompt_version: 1,
			string: "Hello",
			parameters: { locale: "en" },
			virtual_key: "vk-1",
			template_metadata: { app: "support", env: "dev" },
		};

		enqueue({ object: "list", total: 0, data: [] });
		assert.equal(
			(await service.migratePrompt({ ...migration, dry_run: true } as never))
				.action,
			"created",
		);
		enqueue({ object: "list", total: 1, data: [existing] });
		enqueue(rawPrompt);
		assert.equal(
			(await service.migratePrompt(migration as never)).action,
			"unchanged",
		);
		enqueue({ object: "list", total: 1, data: [existing] });
		enqueue({ ...rawPrompt, string: "Old" });
		assert.equal(
			(await service.migratePrompt({ ...migration, dry_run: true } as never))
				.action,
			"updated",
		);
		enqueue({ object: "list", total: 1, data: [existing] });
		enqueue({ ...rawPrompt, string: "Old" });
		enqueue({
			id: "prompt-1",
			slug: "support-dev",
			prompt_version_id: "version-2",
		});
		const updated = await service.migratePrompt(migration as never);
		assert.deepEqual(
			{ action: updated.action, version_id: updated.version_id },
			{ action: "updated", version_id: "version-2" },
		);
		enqueue({ object: "list", total: 0, data: [] });
		enqueue({ id: "prompt-2", slug: "support-new", version_id: "version-1" });
		const created = await service.migratePrompt({
			...migration,
			name: "Support new",
		} as never);
		assert.deepEqual(
			{ action: created.action, prompt_id: created.prompt_id },
			{ action: "created", prompt_id: "prompt-2" },
		);
		const updateBody = capturedBody(7) as Record<string, unknown>;
		assert.equal(updateBody.patch, true);
		const promptMetadata = updateBody.prompt_metadata as Record<
			string,
			unknown
		>;
		assert.equal(promptMetadata.app, "support");
		assert.equal(promptMetadata.env, "dev");
		assert.match(
			String(promptMetadata.migrated_at),
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
		);

		enqueue({ object: "list", total: 1, data: [existing] });
		enqueue({ ...rawPrompt, prompt_version_id: undefined });
		await assert.rejects(
			service.migratePrompt(migration as never),
			/exists but has no active version/,
		);
	});

	it("pages exact-name prompt migration lookups", async () => {
		const service = new PromptsService("test-key", BASE_URL);
		const filler = Array.from({ length: 100 }, (_, index) => ({
			id: `other-${index}`,
			name: `Other ${index}`,
			slug: `other-${index}`,
		}));
		enqueue({ object: "list", total: 101, data: filler });
		enqueue({
			object: "list",
			total: 101,
			data: [{ id: "prompt-1", name: "Support dev", slug: "support-dev" }],
		});
		enqueue({
			id: "prompt-1",
			name: "Support dev",
			slug: "support-dev",
			collection_id: "collection-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-02T00:00:00Z",
			prompt_version_id: "version-1",
			prompt_version: 1,
			string: "Hello",
			parameters: {},
			virtual_key: "vk-1",
			template_metadata: { app: "support", env: "dev" },
		});
		const result = await service.migratePrompt({
			name: "Support dev",
			collection_id: "collection-1",
			string: "Hello",
			parameters: {},
			virtual_key: "vk-1",
			app: "support",
			env: "dev",
		} as never);
		assert.equal(result.action, "unchanged");
		assert.equal(capturedUrl(0).searchParams.get("page_size"), "100");
		// The API pages from 0, so the lookup must start at page 0 and the
		// second request must be page 1. Starting at 1 skipped the first page.
		assert.equal(capturedUrl(0).searchParams.get("current_page"), "0");
		assert.equal(capturedUrl(1).searchParams.get("current_page"), "1");
		assert.equal(
			capturedFetches.some((call) => call.init?.method === "POST"),
			false,
		);
	});

	it("promotes to existing and new target prompts and enforces a virtual key", async () => {
		const service = new PromptsService("test-key", BASE_URL);
		const source = {
			id: "source-1",
			name: "support-dev",
			slug: "support-dev",
			collection_id: "collection-1",
			workspace_id: "workspace-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-02T00:00:00Z",
			prompt_version_id: "source-version",
			prompt_version: 4,
			string: "Hello",
			model: "gpt-4o",
			parameters: {},
			virtual_key: "vk-source",
			template_metadata: { app: "support", env: "dev" },
		};
		const target = {
			id: "target-1",
			name: "support-prod",
			slug: "support-prod",
		};

		enqueue(source);
		enqueue({ object: "list", total: 1, data: [target] });
		enqueue({
			id: "target-1",
			slug: "support-prod",
			prompt_version_id: "target-v2",
		});
		const updated = await service.promotePrompt({
			source_prompt_id: "source-1",
			target_collection_id: "collection-2",
			target_env: "prod",
		} as never);
		assert.equal(updated.action, "updated");

		enqueue(source);
		enqueue({ object: "list", total: 0, data: [] });
		enqueue({
			id: "target-2",
			slug: "support-staging",
			version_id: "target-v1",
		});
		const created = await service.promotePrompt({
			source_prompt_id: "source-1",
			target_collection_id: "collection-2",
			target_env: "staging",
		} as never);
		assert.equal(created.action, "created");

		enqueue({ ...source, prompt_version_id: undefined });
		await assert.rejects(
			service.promotePrompt({ source_prompt_id: "source-1" } as never),
			/Source prompt has no active version/,
		);
		enqueue({ ...source, virtual_key: undefined });
		enqueue({ object: "list", total: 0, data: [] });
		await assert.rejects(
			service.promotePrompt({
				source_prompt_id: "source-1",
				target_collection_id: "collection-2",
				target_env: "prod",
			} as never),
			/source version has no virtual_key/,
		);
	});
});

describe("prompt promotion into a new target", () => {
	const source = {
		id: "source-1",
		name: "support-dev",
		slug: "support-dev",
		collection_id: "collection-1",
		workspace_id: "workspace-1",
		created_at: "2026-08-01T00:00:00Z",
		last_updated_at: "2026-08-02T00:00:00Z",
		prompt_version_id: "source-version",
		prompt_version: 4,
		string: "Hello",
		parameters: {},
		virtual_key: "vk-source",
		template_metadata: { app: "support", env: "dev" },
	};

	async function promote(sourceOverrides: Record<string, unknown>) {
		capturedFetches.length = 0;
		queuedResponses.length = 0;
		enqueue({ ...source, ...sourceOverrides });
		enqueue({ object: "list", total: 0, data: [] });
		enqueue({ id: "target-2", slug: "support-prod", version_id: "target-v1" });
		return new PromptsService("test-key", BASE_URL).promotePrompt({
			source_prompt_id: "source-1",
			target_collection_id: "collection-2",
			target_env: "prod",
		});
	}

	function postedBody() {
		const index = capturedFetches.findIndex(
			(call) => call.init?.method === "POST",
		);
		return capturedBody(index) as Record<string, unknown>;
	}

	it("carries only ai_model_id when that is the only model selection", async () => {
		const result = await promote({ ai_model_id: "aim-1" });
		assert.equal(result.action, "created");
		const body = postedBody();
		assert.equal(body.ai_model_id, "aim-1");
		assert.equal("model" in body, false);
		assert.equal("finetune_id" in body, false);
	});

	it("carries only finetune_id when that is the only model selection", async () => {
		await promote({ finetune_id: "ft-1" });
		const body = postedBody();
		assert.equal(body.finetune_id, "ft-1");
		assert.equal("model" in body, false);
		assert.equal("ai_model_id" in body, false);
	});

	it("carries model, ai_model_id and finetune_id when all are set", async () => {
		await promote({
			model: "gpt-4o",
			ai_model_id: "aim-1",
			finetune_id: "ft-1",
		});
		const body = postedBody();
		assert.equal(body.model, "gpt-4o");
		assert.equal(body.ai_model_id, "aim-1");
		assert.equal(body.finetune_id, "ft-1");
	});

	it("still carries a plain model", async () => {
		await promote({ model: "gpt-4o" });
		const body = postedBody();
		assert.equal(body.model, "gpt-4o");
		assert.equal("ai_model_id" in body, false);
		assert.equal("finetune_id" in body, false);
	});

	it("rejects before any POST when the source has no model selection", async () => {
		await assert.rejects(promote({}), /Cannot promote prompt/);
		assert.equal(
			capturedFetches.some((call) => call.init?.method === "POST"),
			false,
		);
	});
});

describe("deep-review service regressions", () => {
	it("translates one workspace member into the current users-array contract", async () => {
		enqueue({});
		const service = new WorkspacesService("test-key", BASE_URL);

		const result = await service.addWorkspaceMember("workspace-1", {
			user_id: "00000000-0000-0000-0000-000000000001",
			role: "member",
		});

		assert.deepEqual(capturedBody(0), {
			users: [
				{
					id: "00000000-0000-0000-0000-000000000001",
					role: "member",
				},
			],
		});
		assert.deepEqual(result, {
			success: true,
			workspace_id: "workspace-1",
			user_id: "00000000-0000-0000-0000-000000000001",
			role: "member",
		});
	});

	it("updates a migrated prompt for every supplied execution field", async () => {
		const desired = {
			name: "Support dev",
			collection_id: "collection-1",
			string: "Hello",
			parameters: { locale: "en" },
			virtual_key: "vk-new",
			model: "openai/gpt-5",
			version_description: "Desired version",
			template_metadata: { source_file: "prompts/support.json" },
			functions: [{ name: "lookup", description: "Look up a customer" }],
			tools: [
				{
					type: "function" as const,
					function: { name: "lookup", description: "Look up a customer" },
				},
			],
			tool_choice: { type: "function" as const, function: { name: "lookup" } },
			app: "support",
			env: "dev",
		};
		const existing = {
			id: "prompt-1",
			name: desired.name,
			slug: "support-dev",
		};
		const current = {
			...existing,
			collection_id: desired.collection_id,
			workspace_id: "workspace-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-02T00:00:00Z",
			prompt_version_id: "version-1",
			prompt_version: 1,
			prompt_version_description: desired.version_description,
			string: desired.string,
			parameters: desired.parameters,
			virtual_key: desired.virtual_key,
			model: desired.model,
			functions: desired.functions,
			tools: desired.tools,
			tool_choice: desired.tool_choice,
			template_metadata: {
				...desired.template_metadata,
				app: desired.app,
				env: desired.env,
				migrated_at: "2026-08-01T00:00:00Z",
			},
		};
		const cases: Array<[string, Record<string, unknown>]> = [
			["virtual_key", { virtual_key: "vk-old" }],
			["version_description", { prompt_version_description: "Old version" }],
			["functions", { functions: [{ name: "old" }] }],
			["tools", { tools: [{ type: "function", function: { name: "old" } }] }],
			["tool_choice", { tool_choice: "auto" }],
			[
				"template_metadata",
				{
					template_metadata: {
						...current.template_metadata,
						source_file: "prompts/old.json",
					},
				},
			],
			[
				"app/env metadata",
				{
					template_metadata: {
						...current.template_metadata,
						app: "old-app",
						env: "old-env",
					},
				},
			],
		];

		for (const [field, difference] of cases) {
			const start = capturedFetches.length;
			enqueue({ object: "list", total: 1, data: [existing] });
			enqueue({ ...current, ...difference });
			enqueue({
				id: "prompt-1",
				slug: "support-dev",
				prompt_version_id: "version-2",
			});

			const result = await new PromptsService(
				"test-key",
				BASE_URL,
			).migratePrompt(desired);

			assert.equal(result.action, "updated", `${field} must trigger an update`);
			assert.equal(
				(capturedBody(start + 2) as Record<string, unknown>).virtual_key,
				"vk-new",
			);
		}
	});

	it("uses an explicit virtual key while promoting to an existing target", async () => {
		enqueue({
			id: "source-1",
			name: "support-dev",
			slug: "support-dev",
			collection_id: "collection-1",
			workspace_id: "workspace-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-02T00:00:00Z",
			prompt_version_id: "source-version",
			prompt_version: 4,
			string: "Hello",
			model: "gpt-4o",
			parameters: {},
			virtual_key: "vk-staging",
			template_metadata: { app: "support", env: "dev" },
		});
		enqueue({
			object: "list",
			total: 1,
			data: [{ id: "target-1", name: "support-prod", slug: "support-prod" }],
		});
		enqueue({
			id: "target-1",
			slug: "support-prod",
			prompt_version_id: "target-v2",
		});

		await new PromptsService("test-key", BASE_URL).promotePrompt({
			source_prompt_id: "source-1",
			target_collection_id: "collection-2",
			target_env: "prod",
			virtual_key: "vk-production",
		});

		assert.equal(
			(capturedBody(2) as Record<string, unknown>).virtual_key,
			"vk-production",
		);
	});

	it("falls back to the source virtual key for an empty promotion override", async () => {
		enqueue({
			id: "source-1",
			name: "support-dev",
			slug: "support-dev",
			collection_id: "collection-1",
			workspace_id: "workspace-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-02T00:00:00Z",
			prompt_version_id: "source-version",
			prompt_version: 4,
			string: "Hello",
			model: "gpt-4o",
			parameters: {},
			virtual_key: "vk-staging",
			template_metadata: { app: "support", env: "dev" },
		});
		enqueue({
			object: "list",
			total: 1,
			data: [{ id: "target-1", name: "support-prod", slug: "support-prod" }],
		});
		enqueue({
			id: "target-1",
			slug: "support-prod",
			prompt_version_id: "target-v2",
		});

		await new PromptsService("test-key", BASE_URL).promotePrompt({
			source_prompt_id: "source-1",
			target_collection_id: "collection-2",
			target_env: "prod",
			virtual_key: "",
		});

		assert.equal(
			(capturedBody(2) as Record<string, unknown>).virtual_key,
			"vk-staging",
		);
	});
});

describe("prompt promotion into an existing target", () => {
	const source = {
		id: "source-1",
		name: "support-dev",
		slug: "support-dev",
		collection_id: "collection-1",
		workspace_id: "workspace-1",
		created_at: "2026-08-01T00:00:00Z",
		last_updated_at: "2026-08-02T00:00:00Z",
		prompt_version_id: "source-version",
		prompt_version: 4,
		string: "Hello",
		parameters: { temperature: 0.2 },
		model: "gpt-4o",
		virtual_key: "vk-source",
		template_metadata: { app: "support", env: "dev" },
	};

	async function promote(sourceOverrides: Record<string, unknown>) {
		capturedFetches.length = 0;
		queuedResponses.length = 0;
		enqueue({ ...source, ...sourceOverrides });
		enqueue({
			object: "list",
			total: 1,
			data: [{ id: "target-1", name: "support-prod", slug: "support-prod" }],
		});
		enqueue({
			id: "target-1",
			slug: "support-prod",
			prompt_version_id: "target-v2",
		});
		return new PromptsService("test-key", BASE_URL).promotePrompt({
			source_prompt_id: "source-1",
			target_collection_id: "collection-2",
			target_env: "prod",
		});
	}

	it("replaces the target version instead of patching it", async () => {
		await promote({});
		const body = capturedBody(2) as Record<string, unknown>;
		assert.equal(body.patch, false);
		assert.equal(body.string, "Hello");
		assert.equal(body.model, "gpt-4o");
		assert.equal(body.virtual_key, "vk-source");
		assert.deepEqual(body.parameters, { temperature: 0.2 });
	});

	it("sends empty tool lists and no tool_choice when the source has none", async () => {
		for (const overrides of [
			{},
			{ tools: null, functions: null, tool_choice: null },
			{ tools: [], functions: [] },
		]) {
			await promote(overrides);
			const body = capturedBody(2) as Record<string, unknown>;
			assert.deepEqual(body.tools, []);
			assert.deepEqual(body.functions, []);
			assert.equal("tool_choice" in body, false);
		}
	});

	it("keeps populated source tools and tool_choice", async () => {
		const tools = [
			{
				type: "function",
				function: { name: "lookup", parameters: { type: "object" } },
			},
		];
		await promote({ tools, tool_choice: "auto" });
		const body = capturedBody(2) as Record<string, unknown>;
		assert.deepEqual(body.tools, tools);
		assert.equal(body.tool_choice, "auto");
	});

	it("promotes a source that has only ai_model_id or finetune_id", async () => {
		for (const [field, value] of [
			["ai_model_id", "aim-1"],
			["finetune_id", "ft-1"],
		] as const) {
			await promote({ model: undefined, [field]: value });
			const body = capturedBody(2) as Record<string, unknown>;
			assert.equal(body[field], value);
			assert.equal("model" in body, false);
			assert.equal(body.patch, false);
		}
	});

	it("carries model, ai_model_id and finetune_id when all are set", async () => {
		await promote({ ai_model_id: "aim-1", finetune_id: "ft-1" });
		const body = capturedBody(2) as Record<string, unknown>;
		assert.equal(body.model, "gpt-4o");
		assert.equal(body.ai_model_id, "aim-1");
		assert.equal(body.finetune_id, "ft-1");
	});

	it("fails before any write when the source version is incomplete", async () => {
		for (const overrides of [
			{ model: undefined },
			{ string: "" },
			{ virtual_key: undefined },
		]) {
			await assert.rejects(promote(overrides), /Cannot promote prompt/);
			assert.equal(
				capturedFetches.some((call) => call.init?.method === "PUT"),
				false,
			);
		}
	});

	it("leaves ordinary partial updates in patch mode", async () => {
		enqueue({ id: "p1", slug: "p1", prompt_version_id: "v2" });
		await new PromptsService("test-key", BASE_URL).updatePrompt("p1", {
			string: "Hi",
		});
		assert.equal((capturedBody(0) as Record<string, unknown>).patch, true);
	});

	it("hands updatePrompt no tool_choice key when the source has none", async () => {
		const service = new PromptsService("test-key", BASE_URL);
		const sent: Array<Record<string, unknown>> = [];
		const original = service.updatePrompt.bind(service);
		service.updatePrompt = (promptId, data, options) => {
			sent.push(data as Record<string, unknown>);
			return original(promptId, data, options);
		};
		enqueue({ ...source, tool_choice: null });
		enqueue({
			object: "list",
			total: 1,
			data: [{ id: "target-1", name: "support-prod", slug: "support-prod" }],
		});
		enqueue({
			id: "target-1",
			slug: "support-prod",
			prompt_version_id: "target-v2",
		});
		await service.promotePrompt({
			source_prompt_id: "source-1",
			target_collection_id: "collection-2",
			target_env: "prod",
		});

		assert.equal(sent.length, 1);
		assert.equal("tool_choice" in (sent[0] ?? {}), false);
	});
});

describe("PromptsService request and response guards", () => {
	const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
	const functionDefs = [{ name: "lookup", description: "Look up a customer" }];
	const toolDefs = [{ type: "function", function: { name: "lookup" } }];
	const listed = { id: "prompt-1", name: "Support dev", slug: "support-dev" };
	const currentPrompt = {
		...listed,
		collection_id: "collection-1",
		workspace_id: "workspace-1",
		created_at: "2026-08-01T00:00:00Z",
		last_updated_at: "2026-08-02T00:00:00Z",
		prompt_version_id: "version-1",
		prompt_version: 1,
		string: "Hello",
		parameters: { locale: "en" },
		virtual_key: "vk-1",
		template_metadata: { app: "support", env: "dev" },
	};
	const migration = {
		name: "Support dev",
		collection_id: "collection-1",
		string: "Hello",
		parameters: { locale: "en" },
		virtual_key: "vk-1",
		app: "support",
		env: "dev",
	};

	function service(): PromptsService {
		return new PromptsService("test-key", BASE_URL);
	}

	function reset(): void {
		capturedFetches.length = 0;
		queuedResponses.length = 0;
	}

	function fillers(count: number, prefix: string) {
		return Array.from({ length: count }, (_, index) => ({
			id: `${prefix}-${index}`,
			name: `${prefix} ${index}`,
			slug: `${prefix}-${index}`,
		}));
	}

	/** Dry-run a migration against a stored prompt and return the result. */
	async function dryRunMigration(
		currentOverrides: Record<string, unknown>,
		migrationOverrides: Record<string, unknown> = {},
	) {
		reset();
		enqueue({ object: "list", total: 1, data: [listed] });
		enqueue({ ...currentPrompt, ...currentOverrides });
		return service().migratePrompt({
			...migration,
			dry_run: true,
			...migrationOverrides,
		} as never);
	}

	function withoutPromotedAt(body: Record<string, unknown>, key: string) {
		const metadata = { ...(body[key] as Record<string, unknown>) };
		assert.match(String(metadata.promoted_at), ISO);
		delete metadata.promoted_at;
		return { ...body, [key]: metadata };
	}

	it("omits is_raw_template from create bodies unless it is set", async () => {
		enqueue({ id: "p1", slug: "p1", version_id: "v1" });
		await service().createPrompt({
			name: "Plain",
			collection_id: "collection-1",
			string: "Hello",
			parameters: {},
			virtual_key: "vk-1",
		});
		assert.deepEqual(capturedBody(0), {
			name: "Plain",
			collection_id: "collection-1",
			string: "Hello",
			parameters: {},
			virtual_key: "vk-1",
		});

		enqueue({ id: "p2", slug: "p2", version_id: "v2" });
		await service().createPrompt({
			name: "Plain",
			collection_id: "collection-1",
			string: "Hello",
			parameters: {},
			virtual_key: "vk-1",
			is_raw_template: false,
		});
		assert.equal(
			(capturedBody(1) as Record<string, unknown>).is_raw_template,
			0,
		);
	});

	it("sends every list filter as a query parameter and none by default", async () => {
		enqueue({ object: "list", total: 0, data: [] });
		await service().listPrompts({
			collection_id: "collection/1",
			workspace_id: "workspace-1",
			current_page: 2,
			page_size: 25,
			search: "support bot",
		});
		assert.equal(capturedUrl(0).pathname, "/v1/prompts");
		assert.deepEqual(Object.fromEntries(capturedUrl(0).searchParams), {
			collection_id: "collection/1",
			workspace_id: "workspace-1",
			current_page: "2",
			page_size: "25",
			search: "support bot",
		});

		enqueue({ object: "list", total: 0, data: [] });
		await service().listPrompts();
		assert.equal(capturedUrl(1).search, "");
	});

	it("nests the flattened prompt response into a current version", async () => {
		enqueue({
			id: "prompt-1",
			name: "Support Dev",
			slug: "support-dev-slug",
			collection_id: "collection-1",
			workspace_id: "workspace-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-02T00:00:00Z",
			prompt_version_id: "version-3",
			prompt_version: 3,
			prompt_version_description: "current",
			string: "Hello {{name}}",
			parameters: { name: "Ada" },
			model: "gpt-5",
			ai_model_id: "aim-1",
			finetune_id: "ft-1",
			virtual_key: "vk-1",
			functions: functionDefs,
			tools: toolDefs,
			tool_choice: "auto",
			template_metadata: { app: "support", env: "dev" },
			is_raw_template: 1,
			prompt_version_label_id: "label-1",
		});
		assert.deepEqual(await service().getPrompt("prompt-1"), {
			id: "prompt-1",
			name: "Support Dev",
			slug: "support-dev-slug",
			collection_id: "collection-1",
			workspace_id: "workspace-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-02T00:00:00Z",
			current_version: {
				id: "version-3",
				version_number: 3,
				version_description: "current",
				string: "Hello {{name}}",
				parameters: { name: "Ada" },
				model: "gpt-5",
				ai_model_id: "aim-1",
				finetune_id: "ft-1",
				virtual_key: "vk-1",
				functions: functionDefs,
				tools: toolDefs,
				tool_choice: "auto",
				template_metadata: { app: "support", env: "dev" },
				is_raw_template: true,
				prompt_version_label_id: "label-1",
				created_at: "2026-08-01T00:00:00Z",
			},
			object: "prompt",
		});
	});

	it("defaults missing version fields and turns null tool fields into undefined", async () => {
		enqueue({
			id: "prompt-1",
			name: "Sparse",
			slug: "sparse",
			collection_id: "collection-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-02T00:00:00Z",
			prompt_version_id: "version-1",
			functions: null,
			tools: null,
			tool_choice: null,
		});
		const version = (await service().getPrompt("prompt-1")).current_version;
		assert.ok(version);
		assert.equal(version.version_number, 0);
		assert.equal(version.string, "");
		assert.deepEqual(version.parameters, {});
		assert.equal(version.functions, undefined);
		assert.equal(version.tools, undefined);
		assert.equal(version.tool_choice, undefined);
		assert.equal(version.is_raw_template, undefined);
	});

	it("sends the publish and version update bodies unchanged", async () => {
		enqueue({});
		await service().publishPrompt("prompt-1", { version: 3 });
		assert.deepEqual(capturedBody(0), { version: 3 });

		enqueue({});
		await service().updatePromptVersion("prompt-1", "version-1", {
			label_id: "label-1",
		});
		assert.deepEqual(capturedBody(1), { label_id: "label-1" });

		enqueue({});
		await service().updatePromptVersion("prompt-1", "version-1", {
			label_id: null,
		});
		assert.deepEqual(capturedBody(2), { label_id: null });
	});

	it("looks up an existing prompt by name inside the collection", async () => {
		enqueue({ object: "list", total: 0, data: [] });
		await service().migratePrompt({ ...migration, dry_run: true });
		assert.deepEqual(Object.fromEntries(capturedUrl(0).searchParams), {
			collection_id: "collection-1",
			search: "Support dev",
			page_size: "100",
			current_page: "0",
		});
	});

	it("matches the prompt name case-insensitively on both sides", async () => {
		reset();
		enqueue({
			object: "list",
			total: 1,
			data: [{ id: "prompt-1", name: "sUPPORT-dev", slug: "support-dev" }],
		});
		enqueue(currentPrompt);
		const result = await service().migratePrompt({
			...migration,
			name: "Support-DEV",
			dry_run: true,
		});
		assert.equal(result.action, "unchanged");
		assert.equal(result.prompt_id, "prompt-1");
	});

	it("stops paging when a page comes back empty even if the total is larger", async () => {
		enqueue({ object: "list", total: 500, data: [] });
		const result = await service().migratePrompt({
			...migration,
			dry_run: true,
		});
		assert.equal(result.action, "created");
		assert.equal(capturedFetches.length, 1);
	});

	it("stops paging once the reported total has been read", async () => {
		enqueue({ object: "list", total: 100, data: fillers(100, "other") });
		const exact = await service().migratePrompt({
			...migration,
			dry_run: true,
		});
		assert.equal(exact.action, "created");
		assert.equal(capturedFetches.length, 1);

		reset();
		enqueue({ object: "list", total: 101, data: fillers(100, "first") });
		enqueue({ object: "list", total: 101, data: fillers(1, "second") });
		const paged = await service().migratePrompt({
			...migration,
			dry_run: true,
		});
		assert.equal(paged.action, "created");
		assert.equal(capturedFetches.length, 2);
		assert.equal(capturedUrl(1).searchParams.get("current_page"), "1");
	});

	it("treats a migration as unchanged when only unspecified fields differ", async () => {
		const unchanged: Array<
			[string, Record<string, unknown>, Record<string, unknown>?]
		> = [
			["unspecified model", { model: "gpt-5" }],
			["same model", { model: "gpt-5" }, { model: "gpt-5" }],
			["unspecified description", { prompt_version_description: "Old" }],
			["unspecified functions", { functions: [{ name: "old" }] }],
			["unspecified tools", { tools: toolDefs }],
			["unspecified tool_choice", { tool_choice: "auto" }],
			["unspecified raw template", { is_raw_template: 1 }],
			[
				"extra stored metadata",
				{
					template_metadata: {
						app: "support",
						env: "dev",
						source_file: "prompts/support.json",
					},
				},
			],
			[
				"explicit app in template_metadata",
				{},
				{ template_metadata: { app: "other" } },
			],
			["equal parameters by value", { parameters: { locale: "en" } }],
			[
				"same description",
				{ prompt_version_description: "Old" },
				{ version_description: "Old" },
			],
			[
				"same raw template on",
				{ is_raw_template: 1 },
				{ is_raw_template: true },
			],
			[
				"same raw template off",
				{ is_raw_template: 0 },
				{ is_raw_template: false },
			],
		];
		for (const [label, current, requested] of unchanged) {
			const result = await dryRunMigration(current, requested);
			assert.equal(result.action, "unchanged", label);
		}
	});

	it("flags a migration as updated when a specified field differs", async () => {
		const changed: Array<
			[string, Record<string, unknown>, Record<string, unknown>?]
		> = [
			["parameters", { parameters: { locale: "fr" } }],
			["model", { model: "gpt-5" }, { model: "gpt-5-mini" }],
			["model added", {}, { model: "gpt-5-mini" }],
			[
				"raw template cleared",
				{ is_raw_template: 1 },
				{ is_raw_template: false },
			],
			["raw template set", {}, { is_raw_template: true }],
			["app", { template_metadata: { app: "old", env: "dev" } }],
			["env", { template_metadata: { app: "support", env: "old" } }],
			["no stored metadata", { template_metadata: undefined }],
		];
		for (const [label, current, requested] of changed) {
			const result = await dryRunMigration(current, requested);
			assert.equal(result.action, "updated", label);
		}
	});

	it("reports unchanged migrations with the stored prompt and the dry-run flag", async () => {
		assert.deepEqual(await dryRunMigration({}), {
			action: "unchanged",
			prompt_id: "prompt-1",
			slug: "support-dev",
			dry_run: true,
			message: 'Prompt "Support dev" already exists and is up to date',
		});

		reset();
		enqueue({ object: "list", total: 1, data: [listed] });
		enqueue(currentPrompt);
		assert.deepEqual(await service().migratePrompt(migration), {
			action: "unchanged",
			prompt_id: "prompt-1",
			slug: "support-dev",
			dry_run: false,
			message: 'Prompt "Support dev" already exists and is up to date',
		});
	});

	it("dry-runs an update without writing anything", async () => {
		assert.deepEqual(await dryRunMigration({ string: "Old" }), {
			action: "updated",
			prompt_id: "prompt-1",
			slug: "support-dev",
			dry_run: true,
			message: 'Would update prompt "Support dev" (changes detected)',
		});
		assert.deepEqual(
			capturedFetches.map((call) => call.init?.method ?? "GET"),
			["GET", "GET"],
		);
	});

	it("dry-runs a create without writing anything", async () => {
		enqueue({ object: "list", total: 0, data: [] });
		assert.deepEqual(
			await service().migratePrompt({ ...migration, dry_run: true }),
			{
				action: "created",
				prompt_id: "",
				slug: "",
				dry_run: true,
				message: 'Would create new prompt "Support dev"',
			},
		);
		assert.deepEqual(
			capturedFetches.map((call) => call.init?.method ?? "GET"),
			["GET"],
		);
	});

	it("writes every migrated field when updating an existing prompt", async () => {
		reset();
		enqueue({ object: "list", total: 1, data: [listed] });
		enqueue({ ...currentPrompt, string: "Old" });
		enqueue({
			id: "prompt-9",
			slug: "support-dev-9",
			prompt_version_id: "version-9",
		});
		const result = await service().migratePrompt({
			...migration,
			model: "gpt-5",
			version_description: "Desired",
			template_metadata: { source_file: "prompts/support.json" },
			functions: functionDefs,
			tools: toolDefs as never,
			tool_choice: "auto",
			is_raw_template: true,
		});

		const body = capturedBody(2) as Record<string, unknown>;
		const metadata = body.prompt_metadata as Record<string, unknown>;
		assert.match(String(metadata.migrated_at), ISO);
		delete metadata.migrated_at;
		assert.deepEqual(body, {
			string: "Hello",
			parameters: { locale: "en" },
			model: "gpt-5",
			virtual_key: "vk-1",
			version_description: "Desired",
			functions: functionDefs,
			tools: toolDefs,
			tool_choice: "auto",
			is_raw_template: 1,
			patch: true,
			prompt_metadata: {
				source_file: "prompts/support.json",
				app: "support",
				env: "dev",
			},
		});
		assert.deepEqual(result, {
			action: "updated",
			prompt_id: "prompt-9",
			slug: "support-dev-9",
			version_id: "version-9",
			dry_run: false,
			message: 'Updated prompt "Support dev" with new version',
		});
	});

	it("writes every migrated field when creating a prompt", async () => {
		reset();
		enqueue({ object: "list", total: 0, data: [] });
		enqueue({ id: "prompt-9", slug: "support-dev-9", version_id: "version-9" });
		const result = await service().migratePrompt({
			...migration,
			model: "gpt-5",
			version_description: "Desired",
			template_metadata: { source_file: "prompts/support.json" },
			functions: functionDefs,
			tools: toolDefs as never,
			tool_choice: "auto",
			is_raw_template: true,
		});

		const body = capturedBody(1) as Record<string, unknown>;
		const metadata = body.template_metadata as Record<string, unknown>;
		assert.match(String(metadata.migrated_at), ISO);
		delete metadata.migrated_at;
		assert.deepEqual(body, {
			name: "Support dev",
			collection_id: "collection-1",
			string: "Hello",
			parameters: { locale: "en" },
			virtual_key: "vk-1",
			model: "gpt-5",
			version_description: "Desired",
			functions: functionDefs,
			tools: toolDefs,
			tool_choice: "auto",
			is_raw_template: 1,
			template_metadata: {
				source_file: "prompts/support.json",
				app: "support",
				env: "dev",
			},
		});
		assert.deepEqual(result, {
			action: "created",
			prompt_id: "prompt-9",
			slug: "support-dev-9",
			version_id: "version-9",
			dry_run: false,
			message: 'Created new prompt "Support dev"',
		});
	});

	describe("promotion", () => {
		const source = {
			id: "source-1",
			name: "support-dev",
			slug: "support-dev-slug",
			collection_id: "collection-1",
			workspace_id: "workspace-1",
			created_at: "2026-08-01T00:00:00Z",
			last_updated_at: "2026-08-02T00:00:00Z",
			prompt_version_id: "source-version",
			prompt_version: 4,
			string: "Hello",
			parameters: { temperature: 0.2 },
			model: "gpt-4o",
			virtual_key: "vk-source",
			functions: functionDefs,
			tools: toolDefs,
			tool_choice: "auto",
			is_raw_template: 1,
			template_metadata: {
				app: "support",
				env: "dev",
				source_file: "prompts/support.json",
			},
		};

		function promoteToNew(
			sourceOverrides: Record<string, unknown> = {},
			requestOverrides: Record<string, unknown> = {},
		) {
			reset();
			enqueue({ ...source, ...sourceOverrides });
			enqueue({ object: "list", total: 0, data: [] });
			enqueue({
				id: "target-9",
				slug: "support-prod",
				version_id: "target-v9",
			});
			return service().promotePrompt({
				source_prompt_id: "source-1",
				target_collection_id: "collection-2",
				target_env: "prod",
				...requestOverrides,
			});
		}

		function promoteToExisting(sourceOverrides: Record<string, unknown> = {}) {
			reset();
			enqueue({ ...source, ...sourceOverrides });
			enqueue({
				object: "list",
				total: 1,
				data: [{ id: "target-1", name: "support-prod", slug: "support-prod" }],
			});
			enqueue({
				id: "target-9",
				slug: "support-prod",
				prompt_version_id: "target-v9",
			});
			return service().promotePrompt({
				source_prompt_id: "source-1",
				target_collection_id: "collection-2",
				target_env: "prod",
			});
		}

		it("derives the target name from the source name and environment", async () => {
			const cases: Array<[string, string, string | undefined, string]> = [
				["support-dev", "prod", undefined, "support-prod"],
				["support-staging", "prod", undefined, "support-prod"],
				["support-prod", "staging", undefined, "support-staging"],
				["my-dev-app-dev", "prod", undefined, "my-dev-app-prod"],
				["support", "prod", undefined, "support-prod"],
				["support-dev", "prod", "custom-name", "custom-name"],
			];
			for (const [name, env, targetName, expected] of cases) {
				await promoteToNew(
					{ name },
					{ target_env: env, target_name: targetName },
				);
				assert.equal(
					capturedUrl(1).searchParams.get("search"),
					expected,
					`${name} -> ${expected}`,
				);
				assert.equal(
					capturedUrl(1).searchParams.get("collection_id"),
					"collection-2",
				);
				assert.equal(
					(capturedBody(2) as Record<string, unknown>).name,
					expected,
				);
			}
		});

		it("creates the target with every source field and promotion metadata", async () => {
			const result = await promoteToNew();
			const body = capturedBody(2) as Record<string, unknown>;
			assert.deepEqual(withoutPromotedAt(body, "template_metadata"), {
				name: "support-prod",
				collection_id: "collection-2",
				string: "Hello",
				parameters: { temperature: 0.2 },
				virtual_key: "vk-source",
				model: "gpt-4o",
				functions: functionDefs,
				tools: toolDefs,
				tool_choice: "auto",
				is_raw_template: 1,
				version_description: "Promoted from support-dev-slug v4",
				template_metadata: {
					app: "support",
					env: "prod",
					source_file: "prompts/support.json",
					promoted_from: "support-dev-slug",
					promoted_from_version: "4",
				},
			});
			assert.match(result.promoted_at, ISO);
			assert.deepEqual(
				{ ...result, promoted_at: "" },
				{
					source_prompt_id: "source-1",
					source_version_id: "source-version",
					target_prompt_id: "target-9",
					target_version_id: "target-v9",
					action: "created",
					promoted_at: "",
				},
			);
		});

		it("uses an explicit virtual key for a new target when the source has none", async () => {
			await promoteToNew(
				{ virtual_key: undefined },
				{ virtual_key: "vk-override" },
			);
			assert.equal(
				(capturedBody(2) as Record<string, unknown>).virtual_key,
				"vk-override",
			);
		});

		it("rejects an empty source template for a new target without creating a prompt", async () => {
			await assert.rejects(
				promoteToNew({ string: "" }),
				new Error(
					"Cannot promote prompt: source version needs a string, a model (model, ai_model_id or finetune_id) and a virtual_key (or a virtual_key override)",
				),
			);
			const createCalls = capturedFetches.filter(
				(call) => call.init?.method === "POST",
			).length;
			assert.equal(createCalls, 0);
		});

		it("replaces an existing target with every source field and promotion metadata", async () => {
			const result = await promoteToExisting();
			const body = capturedBody(2) as Record<string, unknown>;
			assert.deepEqual(withoutPromotedAt(body, "prompt_metadata"), {
				string: "Hello",
				parameters: { temperature: 0.2 },
				model: "gpt-4o",
				virtual_key: "vk-source",
				functions: functionDefs,
				tools: toolDefs,
				tool_choice: "auto",
				is_raw_template: 1,
				version_description: "Promoted from support-dev-slug v4",
				patch: false,
				prompt_metadata: {
					app: "support",
					env: "prod",
					source_file: "prompts/support.json",
					promoted_from: "support-dev-slug",
					promoted_from_version: "4",
				},
			});
			assert.match(result.promoted_at, ISO);
			assert.deepEqual(
				{ ...result, promoted_at: "" },
				{
					source_prompt_id: "source-1",
					source_version_id: "source-version",
					target_prompt_id: "target-9",
					target_version_id: "target-v9",
					action: "updated",
					promoted_at: "",
				},
			);
		});

		it("writes is_raw_template as 0 when the source never set it", async () => {
			await promoteToExisting({ is_raw_template: undefined });
			assert.equal(
				(capturedBody(2) as Record<string, unknown>).is_raw_template,
				0,
			);
		});
	});
});

describe("UsersService request contracts", () => {
	it("routes user, invite, and grouped analytics operations", async () => {
		const service = new UsersService("test-key", BASE_URL);
		await service.listUsers({
			page_size: 25,
			current_page: 0,
			role: "owner",
			email: "ada@example.com",
		});
		await service.inviteUser({
			email: "ada@example.com",
			role: "member",
			workspaces: [{ id: "workspace-1", role: "member" }],
		});
		await service.getUserGroupedData({
			time_of_generation_min: "2026-08-01T00:00:00Z",
			time_of_generation_max: "2026-08-02T00:00:00Z",
			total_units_min: 0,
			current_page: 3,
			page_size: 10,
		});
		await service.getUser("user/one");
		await service.updateUser("user/one", { first_name: "Ada" });
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteUser("user/one"), { success: true });
		await service.listUserInvites({
			page_size: 10,
			current_page: 0,
			role: "member",
			email: "grace@example.com",
			status: "pending",
		});
		await service.getUserInvite("invite/one");
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteUserInvite("invite/one"), {
			success: true,
		});
		enqueue({ inviteLink: "https://app.portkey.ai/invite/resent" });
		assert.deepEqual(await service.resendUserInvite("invite/one"), {
			success: true,
			invite_link: "https://app.portkey.ai/invite/resent",
		});

		assert.deepEqual(
			capturedFetches.map((_, index) => capturedUrl(index).pathname),
			[
				"/v1/admin/users",
				"/v1/admin/users/invites",
				"/v1/analytics/groups/users",
				"/v1/admin/users/user%2Fone",
				"/v1/admin/users/user%2Fone",
				"/v1/admin/users/user%2Fone",
				"/v1/admin/users/invites",
				"/v1/admin/users/invites/invite%2Fone",
				"/v1/admin/users/invites/invite%2Fone",
				"/v1/admin/users/invites/invite%2Fone/resend",
			],
		);
		assert.equal(capturedUrl(2).searchParams.get("total_units_min"), "0");
		assert.equal(capturedUrl(0).searchParams.get("pageSize"), "25");
		assert.equal(capturedUrl(0).searchParams.get("currentPage"), "0");
		assert.equal(capturedUrl(0).searchParams.has("page_size"), false);
		assert.equal(capturedUrl(0).searchParams.get("role"), "owner");
		assert.equal(capturedUrl(0).searchParams.get("email"), "ada@example.com");
		assert.equal(capturedUrl(6).searchParams.get("pageSize"), "10");
		assert.equal(capturedUrl(6).searchParams.get("currentPage"), "0");
		assert.equal(capturedUrl(6).searchParams.get("role"), "member");
		assert.equal(capturedUrl(6).searchParams.get("status"), "pending");
		assert.deepEqual(capturedBody(4), { first_name: "Ada" });
		assertRoutes([
			["GET", "/v1/admin/users"],
			["POST", "/v1/admin/users/invites"],
			["GET", "/v1/analytics/groups/users"],
			["GET", "/v1/admin/users/user%2Fone"],
			["PUT", "/v1/admin/users/user%2Fone"],
			["DELETE", "/v1/admin/users/user%2Fone"],
			["GET", "/v1/admin/users/invites"],
			["GET", "/v1/admin/users/invites/invite%2Fone"],
			["DELETE", "/v1/admin/users/invites/invite%2Fone"],
			["POST", "/v1/admin/users/invites/invite%2Fone/resend"],
		]);
	});
});

describe("LimitsService validation and routing", () => {
	it("routes rate and usage limit lifecycles", async () => {
		const service = new LimitsService("test-key", BASE_URL);
		const condition = { key: "model", value: ["gpt-5", "gpt-5-mini"] };
		await service.listRateLimits({
			workspace_id: "workspace-1",
			status: "active",
			type: "requests",
			unit: "rpw",
			target: "mcp_tools",
			page_size: 25,
			current_page: 0,
		});
		await service.getRateLimit("rate/one", "archived");
		await service.createRateLimit({
			conditions: [condition],
			group_by: [{ key: "mcp_tool" }],
			type: "requests",
			unit: "rpw",
			value: 10,
			target: "mcp_tools",
		});
		await service.updateRateLimit("rate/one", {
			value: 20,
			conditions: [{ key: "mcp_server", value: "server-1" }],
		});
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteRateLimit("rate/one"), {
			success: true,
		});
		await service.listUsageLimits({
			workspace_id: "workspace-1",
			status: "active",
			type: "cost",
			page_size: 25,
			current_page: 0,
		});
		await service.getUsageLimit("usage/one", {
			status: "active",
			include_usage: true,
		});
		await service.createUsageLimit({
			conditions: [condition],
			group_by: [{ key: "model" }],
			type: "cost",
			credit_limit: 100,
		});
		await service.updateUsageLimit("usage/one", {
			name: "Quarterly budget",
			description: "Budget for production models",
			conditions: [{ key: "workspace_id", value: "workspace-1" }],
			credit_limit: 200,
			alert_threshold: null,
			periodic_reset: null,
			periodic_reset_days: 90,
			next_usage_reset_at: "2026-12-01T00:00:00Z",
			reset_usage_for_value: "workspace-1",
		});
		enqueue({});
		assert.deepEqual(await service.deleteUsageLimit("usage/one"), {
			success: true,
		});
		await service.listUsageLimitEntities("usage/one", {
			status: "exhausted",
			search: "metadata._user:ada",
			page_size: 100,
			current_page: 0,
		});
		await service.resetUsageLimitEntity("usage/one", "entity-1");

		assert.equal(
			capturedUrl(1).pathname,
			"/v1/policies/rate-limits/rate%2Fone",
		);
		assert.equal(
			capturedUrl(10).pathname,
			"/v1/policies/usage-limits/usage%2Fone/entities",
		);
		assert.equal(capturedUrl(0).searchParams.get("target"), "mcp_tools");
		assert.equal(capturedUrl(1).searchParams.get("status"), "archived");
		assert.equal(capturedUrl(6).searchParams.get("include_usage"), "true");
		assert.deepEqual(capturedBody(8), {
			name: "Quarterly budget",
			description: "Budget for production models",
			conditions: [{ key: "workspace_id", value: "workspace-1" }],
			credit_limit: 200,
			alert_threshold: null,
			periodic_reset: null,
			periodic_reset_days: 90,
			next_usage_reset_at: "2026-12-01T00:00:00Z",
			reset_usage_for_value: "workspace-1",
		});
		assert.equal(capturedUrl(10).searchParams.get("status"), "exhausted");
		assert.equal(
			capturedUrl(11).pathname,
			"/v1/policies/usage-limits/usage%2Fone/entities/entity-1/reset",
		);
		assert.equal(capturedFetches[11]?.init?.method, "PUT");
		assert.equal(capturedBody(11), undefined);
		assertRoutes([
			["GET", "/v1/policies/rate-limits"],
			["GET", "/v1/policies/rate-limits/rate%2Fone"],
			["POST", "/v1/policies/rate-limits"],
			["PUT", "/v1/policies/rate-limits/rate%2Fone"],
			["DELETE", "/v1/policies/rate-limits/rate%2Fone"],
			["GET", "/v1/policies/usage-limits"],
			["GET", "/v1/policies/usage-limits/usage%2Fone"],
			["POST", "/v1/policies/usage-limits"],
			["PUT", "/v1/policies/usage-limits/usage%2Fone"],
			["DELETE", "/v1/policies/usage-limits/usage%2Fone"],
			["GET", "/v1/policies/usage-limits/usage%2Fone/entities"],
			["PUT", "/v1/policies/usage-limits/usage%2Fone/entities/entity-1/reset"],
		]);
	});

	it("rejects blank resource identifiers before issuing a request", async () => {
		const service = new LimitsService("test-key", BASE_URL);
		await assert.rejects(
			service.getRateLimit(" "),
			/Rate limit ID is required/,
		);
		await assert.rejects(
			service.updateRateLimit("", {}),
			/Rate limit ID is required/,
		);
		await assert.rejects(
			service.deleteRateLimit(" "),
			/Rate limit ID is required/,
		);
		await assert.rejects(
			service.getUsageLimit(""),
			/Usage limit ID is required/,
		);
		await assert.rejects(
			service.updateUsageLimit(" ", {}),
			/Usage limit ID is required/,
		);
		await assert.rejects(
			service.deleteUsageLimit(""),
			/Usage limit ID is required/,
		);
		await assert.rejects(
			service.listUsageLimitEntities(" "),
			/Usage limit ID is required/,
		);
		await assert.rejects(
			service.resetUsageLimitEntity("", "entity-1"),
			/Usage limit ID is required/,
		);
		await assert.rejects(
			service.resetUsageLimitEntity("usage-1", " "),
			/Entity ID is required/,
		);
		assert.equal(capturedFetches.length, 0);
	});

	it("rejects whitespace-only identifiers on every guarded method", async () => {
		const service = new LimitsService("test-key", BASE_URL);
		await assert.rejects(
			service.updateRateLimit(" ", {}),
			/Rate limit ID is required/,
		);
		await assert.rejects(
			service.getUsageLimit(" "),
			/Usage limit ID is required/,
		);
		await assert.rejects(
			service.deleteUsageLimit(" "),
			/Usage limit ID is required/,
		);
		await assert.rejects(
			service.resetUsageLimitEntity(" ", "entity-1"),
			/Usage limit ID is required/,
		);
		assert.equal(capturedFetches.length, 0);
	});

	it("forwards list filters, request bodies and encoded entity ids", async () => {
		const service = new LimitsService("test-key", BASE_URL);
		const condition = { key: "model", value: "gpt-5" };
		await service.listUsageLimits({
			workspace_id: "workspace-1",
			status: "archived",
			type: "tokens",
			page_size: 10,
			current_page: 2,
		});
		await service.createRateLimit({
			conditions: [condition],
			group_by: [{ key: "model" }],
			type: "tokens",
			unit: "rph",
			value: 5,
			name: "Hourly",
		});
		await service.updateRateLimit("rate-one", { name: "Renamed", value: 9 });
		await service.createUsageLimit({
			conditions: [condition],
			group_by: [{ key: "model" }],
			type: "tokens",
			credit_limit: 50,
			periodic_reset: "weekly",
		});
		assert.deepEqual(
			await service.resetUsageLimitEntity("usage/one", "entity/one"),
			{
				success: true,
			},
		);

		const query = capturedUrl(0).searchParams;
		assert.equal(query.get("workspace_id"), "workspace-1");
		assert.equal(query.get("status"), "archived");
		assert.equal(query.get("type"), "tokens");
		assert.equal(query.get("page_size"), "10");
		assert.equal(query.get("current_page"), "2");
		assert.deepEqual(capturedBody(1), {
			conditions: [condition],
			group_by: [{ key: "model" }],
			type: "tokens",
			unit: "rph",
			value: 5,
			name: "Hourly",
		});
		assert.deepEqual(capturedBody(2), { name: "Renamed", value: 9 });
		assert.deepEqual(capturedBody(3), {
			conditions: [condition],
			group_by: [{ key: "model" }],
			type: "tokens",
			credit_limit: 50,
			periodic_reset: "weekly",
		});
		assert.equal(
			capturedUrl(4).pathname,
			"/v1/policies/usage-limits/usage%2Fone/entities/entity%2Fone/reset",
		);
	});

	it("surfaces upstream failures from deletes and entity resets", async () => {
		const service = new LimitsService("test-key", BASE_URL);
		const calls = [
			() => service.deleteRateLimit("rate-one"),
			() => service.deleteUsageLimit("usage-one"),
			() => service.resetUsageLimitEntity("usage-one", "entity-one"),
		];
		for (const call of calls) {
			enqueue({ error: { message: "forbidden" } }, 403);
			await assert.rejects(call());
		}
		assert.equal(capturedFetches.length, calls.length);
	});
});

describe("Catalog service request contracts", () => {
	it("routes collection CRUD and normalizes no-content deletion", async () => {
		const service = new CollectionsService("test-key", BASE_URL);
		await service.listCollections({ search: "support", page_size: 10 });
		await service.createCollection({
			name: "Support",
			workspace_id: "workspace-1",
			parent_collection_id: "parent-1",
		});
		await service.getCollection("collection/one");
		await service.updateCollection("collection/one", {
			description: "Production",
		});
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteCollection("collection/one"), {
			success: true,
		});
		assert.deepEqual(capturedBody(1), {
			name: "Support",
			workspace_id: "workspace-1",
			parent_collection_id: "parent-1",
		});
		assert.equal(capturedUrl(2).pathname, "/v1/collections/collection%2Fone");
		assert.deepEqual(capturedBody(3), { description: "Production" });
		assertRoutes([
			["GET", "/v1/collections"],
			["POST", "/v1/collections"],
			["GET", "/v1/collections/collection%2Fone"],
			["PUT", "/v1/collections/collection%2Fone"],
			["DELETE", "/v1/collections/collection%2Fone"],
		]);
	});

	it("unwraps partial lists and remaps update descriptions", async () => {
		const service = new PartialsService("test-key", BASE_URL);
		await service.createPromptPartial({
			name: "Greeting",
			string: "Hello",
		} as never);
		enqueue({ object: "list", total: 1, data: [{ id: "partial-1" }] });
		assert.deepEqual(
			await service.listPromptPartials({ collection_id: "c-1" }),
			[{ id: "partial-1" }],
		);
		await service.getPromptPartial("partial/one");
		await service.updatePromptPartial("partial/one", {
			description: "Version two",
			string: "Hi",
		} as never);
		enqueue(undefined, 204);
		assert.deepEqual(await service.deletePromptPartial("partial/one"), {});
		enqueue({ object: "list", total: 1, data: [{ id: "version-1" }] });
		assert.deepEqual(await service.listPartialVersions("partial/one"), [
			{ id: "version-1" },
		]);
		await service.publishPartial("partial/one", {
			version_id: "version-1",
		} as never);
		assert.deepEqual(capturedBody(3), {
			string: "Hi",
			version_description: "Version two",
		});
		assertRoutes([
			["POST", "/v1/prompts/partials"],
			["GET", "/v1/prompts/partials"],
			["GET", "/v1/prompts/partials/partial%2Fone"],
			["PUT", "/v1/prompts/partials/partial%2Fone"],
			["DELETE", "/v1/prompts/partials/partial%2Fone"],
			["GET", "/v1/prompts/partials/partial%2Fone/versions"],
			["PUT", "/v1/prompts/partials/partial%2Fone/makeDefault"],
		]);
	});

	it("handles provider workspace scoping and deletion responses", async () => {
		const service = new ProvidersService("test-key", BASE_URL);
		await service.listProviders({ workspace_id: "workspace-1", page_size: 10 });
		await service.createProvider({ name: "OpenAI", integration_id: "int-1" });
		await service.getProvider("provider/one", "workspace-1");
		await service.updateProvider(
			"provider/one",
			{ note: "Primary" },
			"workspace/one",
		);
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteProvider("provider/one"), {});
		enqueue({ deleted: true });
		assert.deepEqual(
			await service.deleteProvider("provider/one", "workspace/one"),
			{ deleted: true },
		);
		assert.equal(
			capturedUrl(2).searchParams.get("workspace_id"),
			"workspace-1",
		);
		assert.equal(
			capturedUrl(3).searchParams.get("workspace_id"),
			"workspace/one",
		);
		assertRoutes([
			["GET", "/v1/providers"],
			["POST", "/v1/providers"],
			["GET", "/v1/providers/provider%2Fone"],
			["PUT", "/v1/providers/provider%2Fone"],
			["DELETE", "/v1/providers/provider%2Fone"],
			["DELETE", "/v1/providers/provider%2Fone"],
		]);
	});
});

describe("ProvidersService workspace query", () => {
	const cases: Array<[string, string | undefined, string | null]> = [
		["omitted", undefined, null],
		["empty", "", null],
		["space", "work space", "work space"],
		["reserved characters", "a&b=c/d?e#f", "a&b=c/d?e#f"],
	];

	for (const [label, workspaceId, expected] of cases) {
		it(`sends workspace_id on update and delete (${label})`, async () => {
			const service = new ProvidersService("test-key", BASE_URL);
			await service.updateProvider("provider/one", { note: "x" }, workspaceId);
			enqueue({ deleted: true });
			await service.deleteProvider("provider/one", workspaceId);

			for (const [index, method] of [
				[0, "PUT"],
				[1, "DELETE"],
			] as const) {
				const url = capturedUrl(index);
				assert.equal(capturedFetches[index]?.init?.method, method);
				assert.equal(url.pathname, "/v1/providers/provider%2Fone");
				assert.equal(url.searchParams.get("workspace_id"), expected);
				assert.deepEqual(
					[...url.searchParams.keys()].length,
					expected === null ? 0 : 1,
				);
			}
		});
	}
});

describe("KeysService request contracts", () => {
	it("routes virtual and API key lifecycles", async () => {
		const service = new KeysService("test-key", BASE_URL);
		await service.listVirtualKeys({ page_size: 25, current_page: 2 });
		await service.createVirtualKey({
			name: "Primary",
			provider: "azure-openai",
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
		});
		await service.getVirtualKey("virtual/key");
		await service.updateVirtualKey("virtual/key", {
			name: "Updated",
			deploymentConfig: [
				{ apiVersion: "2024-10-01", deploymentName: "gpt-5-mini" },
			],
			secret_mappings: [
				{ target_field: "key", secret_reference_id: "secret-2" },
			],
		});
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteVirtualKey("virtual/key"), {
			success: true,
		});
		await service.createApiKey("workspace", "service", {
			name: "Automation",
			workspace_id: "workspace-1",
			scopes: ["logs.read"],
			organisation_id: "org-1",
			rate_limits: [{ type: "tokens", unit: "rps", value: 5 }],
			defaults: { allow_config_override: false },
			rotation_policy: {
				rotation_period: "weekly",
				key_transition_period_ms: 1_800_000,
			},
		});
		await service.listApiKeys({ workspace_id: "workspace-1", page_size: 10 });
		await service.getApiKey("api/key");
		await service.updateApiKey("api/key", {
			name: "Renamed",
			reset_usage: true,
			rate_limits: [{ type: "requests", unit: "rpw", value: 500 }],
			rotation_policy: null,
		});
		await service.rotateApiKey("api/key", {
			key_transition_period_ms: 1_800_000,
		});
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteApiKey("api/key"), { success: true });

		assert.equal(capturedUrl(2).pathname, "/v1/virtual-keys/virtual%2Fkey");
		assert.equal(capturedUrl(5).pathname, "/v1/api-keys/workspace/service");
		assert.equal(capturedUrl(9).pathname, "/v1/api-keys/api%2Fkey/rotate");
		assert.deepEqual(capturedBody(1), {
			name: "Primary",
			provider: "azure-openai",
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
		});
		assert.deepEqual(capturedBody(5), {
			name: "Automation",
			workspace_id: "workspace-1",
			scopes: ["logs.read"],
			organisation_id: "org-1",
			rate_limits: [{ type: "tokens", unit: "rps", value: 5 }],
			defaults: { allow_config_override: false },
			rotation_policy: {
				rotation_period: "weekly",
				key_transition_period_ms: 1_800_000,
			},
		});
		assert.deepEqual(capturedBody(8), {
			name: "Renamed",
			reset_usage: true,
			rate_limits: [{ type: "requests", unit: "rpw", value: 500 }],
			rotation_policy: null,
		});
		assertRoutes([
			["GET", "/v1/virtual-keys"],
			["POST", "/v1/virtual-keys"],
			["GET", "/v1/virtual-keys/virtual%2Fkey"],
			["PUT", "/v1/virtual-keys/virtual%2Fkey"],
			["DELETE", "/v1/virtual-keys/virtual%2Fkey"],
			["POST", "/v1/api-keys/workspace/service"],
			["GET", "/v1/api-keys"],
			["GET", "/v1/api-keys/api%2Fkey"],
			["PUT", "/v1/api-keys/api%2Fkey"],
			["POST", "/v1/api-keys/api%2Fkey/rotate"],
			["DELETE", "/v1/api-keys/api%2Fkey"],
		]);
	});
});

describe("HealthService cache behavior", () => {
	it("caches a successful health check for the TTL window", async () => {
		const service = new HealthService("test-key", BASE_URL);
		enqueue({ object: "list", data: [] });
		const first = await service.ping();
		const second = await service.ping();

		assert.equal(first.status, "ok");
		assert.equal(first.cached, undefined);
		assert.equal(second.status, "ok");
		assert.equal(second.cached, true);
		assert.equal(capturedFetches.length, 1);
	});

	it("briefly caches upstream failures before retrying", async () => {
		const originalNow = Date.now;
		let now = 1_000;
		Date.now = () => now;
		const service = new HealthService("test-key", BASE_URL);
		try {
			enqueueError(new Error("network unavailable"));
			await assert.rejects(
				service.ping(),
				/Health check failed: network unavailable/,
			);
			enqueue({ object: "list", data: [] });
			await assert.rejects(
				service.ping(),
				/Health check failed: network unavailable/,
			);
			assert.equal(capturedFetches.length, 1);

			now += 1_001;
			assert.equal((await service.ping()).status, "ok");
			assert.equal(capturedFetches.length, 2);
		} finally {
			Date.now = originalNow;
		}
	});

	it("keeps the upstream FetchError as the cause of a failed ping", async () => {
		const service = new HealthService("test-key", BASE_URL);
		enqueueError(new FetchError("HTTP error! status: 503", 503));
		await assert.rejects(service.ping(), (error: unknown) => {
			assert.ok(error instanceof Error);
			assert.match(error.message, /^Health check failed: /);
			assert.ok(error.cause instanceof FetchError);
			assert.equal(error.cause.status, 503);
			return true;
		});
	});

	it("coalesces concurrent cache misses into one upstream probe", async () => {
		const service = new HealthService("test-key", BASE_URL);
		enqueue({ object: "list", data: [] });

		const results = await Promise.all(
			Array.from({ length: 20 }, () => service.ping()),
		);

		assert.equal(
			results.every((result) => result.status === "ok"),
			true,
		);
		assert.equal(capturedFetches.length, 1);
	});

	it("serves the cache until the 10s TTL elapses exactly", async () => {
		const originalNow = Date.now;
		let now = 1_000;
		Date.now = () => now;
		const service = new HealthService("test-key", BASE_URL);
		try {
			assert.equal((await service.ping()).cached, undefined);

			now = 1_000 + 9_999;
			assert.equal((await service.ping()).cached, true);
			assert.equal(capturedFetches.length, 1);

			now = 1_000 + 10_000;
			assert.equal((await service.ping()).cached, undefined);
			assert.equal(capturedFetches.length, 2);
		} finally {
			Date.now = originalNow;
		}
	});

	it("retries a failed probe once the 1s failure window elapses exactly", async () => {
		const originalNow = Date.now;
		let now = 1_000;
		Date.now = () => now;
		const service = new HealthService("test-key", BASE_URL);
		try {
			enqueueError(new Error("network unavailable"));
			await assert.rejects(service.ping(), /network unavailable/);

			now = 1_000 + 999;
			await assert.rejects(service.ping(), /network unavailable/);
			assert.equal(capturedFetches.length, 1);

			now = 1_000 + 1_000;
			enqueue({ object: "list", data: [] });
			assert.equal((await service.ping()).status, "ok");
			assert.equal(capturedFetches.length, 2);
		} finally {
			Date.now = originalNow;
		}
	});

	it("reports the latency of successful and failed probes", async (t) => {
		t.mock.method(Logger, "error", () => {});
		const originalNow = Date.now;
		let now = 5_000;
		Date.now = () => now;
		const baseFetch = globalThis.fetch;
		globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
			now += 250;
			return baseFetch(input, init);
		}) as typeof globalThis.fetch;
		try {
			assert.deepEqual(await new HealthService("test-key", BASE_URL).ping(), {
				status: "ok",
				latency_ms: 250,
			});

			enqueueError(new Error("network unavailable"));
			await assert.rejects(new HealthService("test-key", BASE_URL).ping(), {
				message: "Health check failed: network unavailable (250ms)",
			});
		} finally {
			Date.now = originalNow;
		}
	});

	it("reports an unknown error when the failure is not an Error", async (t) => {
		t.mock.method(Logger, "error", () => {});
		const service = new HealthService("test-key", BASE_URL);
		enqueueError("connection reset");
		await assert.rejects(service.ping(), (error: unknown) => {
			assert.ok(error instanceof Error);
			assert.match(
				error.message,
				/^Health check failed: Unknown error \(\d+ms\)$/,
			);
			assert.equal(error.cause, "connection reset");
			return true;
		});
	});

	it("probes GET /configs with a 5s timeout", async (t) => {
		const timeouts: number[] = [];
		const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
		t.mock.method(AbortSignal, "timeout", (ms: number) => {
			timeouts.push(ms);
			return originalTimeout(ms);
		});

		await new HealthService("test-key", BASE_URL).ping();

		assertRoutes([["GET", "/v1/configs"]]);
		assert.deepEqual(timeouts, [5_000]);
	});
});

describe("BaseService URL and client safety", () => {
	it("classifies literal private, local, and public hosts", () => {
		for (const host of [
			"localhost",
			"api.localhost",
			"::1",
			"::",
			"fe80::1",
			"fe9f::1",
			"febf::1",
			"fc00::1",
			"fd00::1",
			"::ffff:192.168.1.1",
			"::ffff:c0a8:101",
			"::ffff:a9fe:a9fe",
			"::ffff:7f00:1",
			"0.1.2.3",
			"10.1.2.3",
			"127.0.0.2",
			"169.254.169.254",
			"172.16.0.1",
			"172.31.255.255",
			"192.168.1.1",
			"100.64.0.1",
			"100.127.255.255",
		]) {
			assert.equal(isPrivateOrLocalHost(host), true, host);
		}
		for (const host of [
			"api.portkey.ai",
			"gateway.internal",
			"2001:4860:4860::8888",
			"8.8.8.8",
			"172.32.0.1",
			"100.128.0.1",
		]) {
			assert.equal(isPrivateOrLocalHost(host), false, host);
		}
	});

	it("rejects malformed, non-HTTP, private, and insecure base URLs", () => {
		const originalPrivate = process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL;
		const originalInsecure = process.env.PORTKEY_ALLOW_INSECURE_HTTP;
		delete process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL;
		delete process.env.PORTKEY_ALLOW_INSECURE_HTTP;
		try {
			assert.throws(() => validateUrl("not a URL"), /Invalid base URL/);
			assert.throws(
				() => validateUrl("ftp://api.example.com"),
				/Invalid URL protocol/,
			);
			assert.throws(
				() => validateUrl("https://127.0.0.1"),
				/loopback or private-network/,
			);
			assert.throws(
				() => validateUrl("http://api.example.com"),
				/Refusing insecure HTTP/,
			);
			process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL = "yes";
			process.env.PORTKEY_ALLOW_INSECURE_HTTP = "true";
			assert.doesNotThrow(() => validateUrl("http://127.0.0.1:8787"));
		} finally {
			if (originalPrivate === undefined) {
				delete process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL;
			} else {
				process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL = originalPrivate;
			}
			if (originalInsecure === undefined) {
				delete process.env.PORTKEY_ALLOW_INSECURE_HTTP;
			} else {
				process.env.PORTKEY_ALLOW_INSECURE_HTTP = originalInsecure;
			}
		}
	});

	it("does not treat a no-content read as successful JSON", async () => {
		const service = new TestBaseClient("test-key", BASE_URL);
		enqueue(undefined, 204);
		await assert.rejects(
			service.request("/configs"),
			/returned a response that is not valid JSON \(HTTP 204\)/,
		);
	});
});

describe("Configuration and platform service contracts", () => {
	it("normalizes config responses across the full lifecycle", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		await service.listConfigs({ page_size: 10, current_page: 2 });
		enqueue({
			id: "config-1",
			slug: "config-one",
			config: '{"strategy":{"mode":"fallback"}}',
		});
		assert.deepEqual((await service.getConfig("config/one")).config, {
			strategy: { mode: "fallback" },
		});
		enqueue({ data: { id: "config-2", version_id: "version-1" } });
		assert.deepEqual(
			await service.createConfig({ name: "Config two", config: {} } as never),
			{ id: "config-2", version_id: "version-1" },
		);
		enqueue({ success: true, data: { version_id: "version-2" } });
		assert.deepEqual(
			await service.updateConfig("config/one", { name: "Renamed" } as never),
			{ success: true, version_id: "version-2" },
		);
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteConfig("config/one"), {
			success: true,
		});
		enqueue({ success: false });
		assert.deepEqual(await service.deleteConfig("config/two"), {
			success: false,
		});
		enqueue({
			object: "list",
			total: 1,
			data: [
				{
					version_id: "version-2",
					config: '{"strategy":{"mode":"fallback"}}',
					created_at: "2026-08-01T00:00:00Z",
					updated_by: "user-1",
				},
			],
		});
		assert.deepEqual((await service.listConfigVersions("config/one")).data, [
			{
				version_id: "version-2",
				config: { strategy: { mode: "fallback" } },
				created_at: "2026-08-01T00:00:00Z",
				updated_by: "user-1",
			},
		]);
		assert.equal(capturedUrl(1).pathname, "/v1/configs/config%2Fone");
		assert.equal(capturedUrl(6).pathname, "/v1/configs/config%2Fone/versions");
		assertRoutes([
			["GET", "/v1/configs"],
			["GET", "/v1/configs/config%2Fone"],
			["POST", "/v1/configs"],
			["PUT", "/v1/configs/config%2Fone"],
			["DELETE", "/v1/configs/config%2Fone"],
			["DELETE", "/v1/configs/config%2Ftwo"],
			["GET", "/v1/configs/config%2Fone/versions"],
		]);
	});

	it("accepts an object or null config in get responses", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		enqueue({
			id: "config-1",
			slug: "config-one",
			config: { strategy: { mode: "loadbalance" } },
		});
		assert.deepEqual((await service.getConfig("config/one")).config, {
			strategy: { mode: "loadbalance" },
		});
		enqueue({ id: "config-1", slug: "config-one", config: null });
		assert.deepEqual((await service.getConfig("config/one")).config, {});
	});

	it("accepts bare and incomplete config write responses", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		// Bare (non-enveloped) responses are accepted too.
		enqueue({ id: "config-3", version_id: "version-9" });
		assert.deepEqual(
			await service.createConfig({ name: "Config three", config: {} } as never),
			{ id: "config-3", version_id: "version-9" },
		);
		enqueue({ success: true, version_id: "version-10" });
		assert.deepEqual(
			await service.updateConfig("config/one", { name: "Again" } as never),
			{ success: true, version_id: "version-10" },
		);
		// Missing ids return what's there plus a note instead of throwing.
		enqueue({ success: true });
		const created = await service.createConfig({
			name: "Config four",
			config: {},
		} as never);
		assert.equal(created.id, undefined);
		assert.match(created.note ?? "", /did not include/);
		enqueue({ success: true });
		const updated = await service.updateConfig("config/one", {
			name: "Again",
		} as never);
		assert.equal(updated.success, true);
		assert.equal(updated.version_id, undefined);
		assert.match(updated.note ?? "", /did not include/);
	});

	it("routes organisation defaults, exclusions, and guardrail CRUD", async () => {
		const service = new GuardrailsService("test-key", BASE_URL);
		await service.getOrganisationDefaults();
		await service.updateOrganisationDefaults({
			input_guardrails: ["guardrail-1"],
		});
		await service.listWorkspaceExclusions("input", {
			organisation_id: "org-1",
		});
		await service.updateWorkspaceExclusions("output", {
			organisation_id: "org-1",
			workspaces: [],
		});
		await service.listGuardrails({
			workspace_id: "workspace-1",
			page_size: 10,
		});
		await service.getGuardrail("guardrail/one");
		await service.createGuardrail({ name: "PII" } as never);
		await service.updateGuardrail("guardrail/one", { name: "PII v2" } as never);
		await service.listGuardrailMcpServerMappings("guardrail/one");
		await service.replaceGuardrailMcpServerMappings("guardrail/one", {
			mcp_servers: {
				"4fc595a8-15f9-4f1b-83cf-3f881873ad1d": {
					run_on: ["input", "output"],
					mcp_integration_capability_ids: [
						"25a0ea52-e89f-43cd-8e15-267004cd1564",
					],
				},
			},
		});
		await service.upsertGuardrailMcpServerMapping(
			"guardrail/one",
			"server/two",
			{ run_on: ["output"] },
		);
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteGuardrail("guardrail/one"), {
			success: true,
		});
		assert.deepEqual(
			capturedFetches.map((captured, index) => [
				captured.init?.method ?? "GET",
				capturedUrl(index).pathname,
			]),
			[
				["GET", "/v2/admin/organisation/defaults"],
				["PUT", "/v2/admin/organisation/defaults"],
				["GET", "/v1/workspace-exclusions/input-guardrails"],
				["PUT", "/v1/workspace-exclusions/output-guardrails"],
				["GET", "/v1/guardrails"],
				["GET", "/v1/guardrails/guardrail%2Fone"],
				["POST", "/v1/guardrails"],
				["PUT", "/v1/guardrails/guardrail%2Fone"],
				["GET", "/v1/guardrails/guardrail%2Fone/mcp-servers"],
				["PUT", "/v1/guardrails/guardrail%2Fone/mcp-servers"],
				["PUT", "/v1/guardrails/guardrail%2Fone/mcp-servers/server%2Ftwo"],
				["DELETE", "/v1/guardrails/guardrail%2Fone"],
			],
		);
		assert.deepEqual(capturedBody(9), {
			mcp_servers: {
				"4fc595a8-15f9-4f1b-83cf-3f881873ad1d": {
					run_on: ["input", "output"],
					mcp_integration_capability_ids: [
						"25a0ea52-e89f-43cd-8e15-267004cd1564",
					],
				},
			},
		});
		assert.deepEqual(capturedBody(10), { run_on: ["output"] });
		assertRoutes([
			["GET", "/v2/admin/organisation/defaults"],
			["PUT", "/v2/admin/organisation/defaults"],
			["GET", "/v1/workspace-exclusions/input-guardrails"],
			["PUT", "/v1/workspace-exclusions/output-guardrails"],
			["GET", "/v1/guardrails"],
			["GET", "/v1/guardrails/guardrail%2Fone"],
			["POST", "/v1/guardrails"],
			["PUT", "/v1/guardrails/guardrail%2Fone"],
			["GET", "/v1/guardrails/guardrail%2Fone/mcp-servers"],
			["PUT", "/v1/guardrails/guardrail%2Fone/mcp-servers"],
			["PUT", "/v1/guardrails/guardrail%2Fone/mcp-servers/server%2Ftwo"],
			["DELETE", "/v1/guardrails/guardrail%2Fone"],
		]);
	});

	it("routes labels and maps a no-content deletion", async () => {
		const service = new LabelsService("test-key", BASE_URL);
		await service.createLabel({ name: "Production" } as never);
		await service.listLabels({ search: "prod", page_size: 10 });
		await service.getLabel("label/one", { workspace_id: "workspace-1" });
		await service.updateLabel("label/one", { name: "Prod" } as never);
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteLabel("label/one"), {});
		assert.equal(capturedUrl(2).pathname, "/v1/labels/label%2Fone");
		assertRoutes([
			["POST", "/v1/labels"],
			["GET", "/v1/labels"],
			["GET", "/v1/labels/label%2Fone"],
			["PUT", "/v1/labels/label%2Fone"],
			["DELETE", "/v1/labels/label%2Fone"],
		]);
	});
});

describe("Integration service contracts", () => {
	it("routes integrations and normalizes alternate model and workspace lists", async () => {
		const service = new IntegrationsService("test-key", BASE_URL);
		await service.listIntegrations({
			workspace_id: "workspace-1",
			page_size: 10,
		});
		await service.createIntegration({
			name: "OpenAI",
			provider: "openai",
		} as never);
		await service.getIntegration("integration/one");
		assert.deepEqual(
			await service.updateIntegration("integration/one", {
				name: "OpenAI 2",
			} as never),
			{ success: true },
		);
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteIntegration("integration/one"), {
			success: true,
		});
		enqueue({ models: [{ id: "model-1" }] });
		assert.deepEqual(await service.listIntegrationModels("integration/one"), {
			object: "list",
			total: 1,
			data: [{ id: "model-1" }],
		});
		assert.deepEqual(
			await service.updateIntegrationModels("integration/one", {
				models: ["gpt-5"],
			} as never),
			{ success: true },
		);
		assert.deepEqual(
			await service.deleteIntegrationModel("integration/one", "model/one"),
			{ success: true },
		);
		enqueue({ object: "workspace-list", total: 4, data: [] });
		assert.deepEqual(
			await service.listIntegrationWorkspaces("integration/one"),
			{
				object: "workspace-list",
				total: 4,
				data: [],
			},
		);
		assert.deepEqual(
			await service.updateIntegrationWorkspaces("integration/one", {
				workspace_ids: ["workspace-1"],
			} as never),
			{ success: true },
		);
		assert.equal(capturedUrl(7).searchParams.get("slugs"), "model/one");
		assertRoutes([
			["GET", "/v1/integrations"],
			["POST", "/v1/integrations"],
			["GET", "/v1/integrations/integration%2Fone"],
			["PUT", "/v1/integrations/integration%2Fone"],
			["DELETE", "/v1/integrations/integration%2Fone"],
			["GET", "/v1/integrations/integration%2Fone/models"],
			["PUT", "/v1/integrations/integration%2Fone/models"],
			["DELETE", "/v1/integrations/integration%2Fone/models"],
			["GET", "/v1/integrations/integration%2Fone/workspaces"],
			["PUT", "/v1/integrations/integration%2Fone/workspaces"],
		]);
	});

	it("passes integration model deletion as an encoded query parameter", async () => {
		const service = new IntegrationsService("test-key", BASE_URL);
		enqueue(undefined, 204);
		await service.deleteIntegrationModel("integration/one", "model & secret");
		assert.equal(
			capturedUrl(0).pathname,
			"/v1/integrations/integration%2Fone/models",
		);
		assert.equal(capturedUrl(0).searchParams.get("slugs"), "model & secret");
	});

	it("forwards every list filter and page option as a query parameter", async () => {
		const service = new IntegrationsService("test-key", BASE_URL);
		await service.listIntegrations({
			current_page: 2,
			page_size: 25,
			workspace_id: "workspace-1",
			type: "workspace",
		});
		const query = capturedUrl(0).searchParams;
		assert.equal(query.get("current_page"), "2");
		assert.equal(query.get("page_size"), "25");
		assert.equal(query.get("workspace_id"), "workspace-1");
		assert.equal(query.get("type"), "workspace");
		assert.equal(query.has("tags"), false);
	});

	it("lists integrations, models and workspaces without any params", async () => {
		const service = new IntegrationsService("test-key", BASE_URL);
		await service.listIntegrations();
		await service.listIntegrationModels("integration-one");
		await service.listIntegrationWorkspaces("integration-one");
		assert.deepEqual(
			capturedFetches.map((call) => new URL(String(call.input)).search),
			["", "", ""],
		);
	});

	it("forwards model and workspace paging and prefers data over the legacy keys", async () => {
		const service = new IntegrationsService("test-key", BASE_URL);
		enqueue({ total: 9, data: [{ slug: "a" }], models: [{ slug: "b" }] });
		assert.deepEqual(
			await service.listIntegrationModels("integration-one", {
				current_page: 1,
				page_size: 50,
			}),
			{ object: "list", total: 9, data: [{ slug: "a" }] },
		);
		enqueue({ total: 7, data: [{ id: "w1" }], workspaces: [{ id: "w2" }] });
		assert.deepEqual(
			await service.listIntegrationWorkspaces("integration-one", {
				current_page: 3,
				page_size: 40,
			}),
			{ object: "list", total: 7, data: [{ id: "w1" }] },
		);
		assert.equal(capturedUrl(0).searchParams.get("current_page"), "1");
		assert.equal(capturedUrl(0).searchParams.get("page_size"), "50");
		assert.equal(capturedUrl(1).searchParams.get("current_page"), "3");
		assert.equal(capturedUrl(1).searchParams.get("page_size"), "40");
	});

	it("falls back to empty lists and derives totals from the returned rows", async () => {
		const service = new IntegrationsService("test-key", BASE_URL);
		enqueue({});
		assert.deepEqual(await service.listIntegrationModels("integration-one"), {
			object: "list",
			total: 0,
			data: [],
		});
		enqueue({});
		assert.deepEqual(
			await service.listIntegrationWorkspaces("integration-one"),
			{ object: "list", total: 0, data: [] },
		);
		enqueue({ models: [{ slug: "a" }, { slug: "b" }] });
		assert.equal(
			(await service.listIntegrationModels("integration-one")).total,
			2,
		);
		enqueue({ workspaces: [{ id: "w1" }, { id: "w2" }] });
		assert.equal(
			(await service.listIntegrationWorkspaces("integration-one")).total,
			2,
		);
	});

	it("sends the model and workspace update bodies unchanged", async () => {
		const service = new IntegrationsService("test-key", BASE_URL);
		await service.updateIntegrationModels("integration-one", {
			models: [{ slug: "gpt-5", enabled: true }],
		});
		await service.updateIntegrationWorkspaces("integration-one", {
			workspaces: [{ id: "workspace-1", enabled: true }],
		});
		assert.deepEqual(capturedBody(0), {
			models: [{ slug: "gpt-5", enabled: true }],
		});
		assert.deepEqual(capturedBody(1), {
			workspaces: [{ id: "workspace-1", enabled: true }],
		});
	});

	it("surfaces upstream failures from every integration mutation", async () => {
		const service = new IntegrationsService("test-key", BASE_URL);
		const calls = [
			() => service.updateIntegration("integration-one", { name: "x" }),
			() => service.deleteIntegration("integration-one"),
			() => service.updateIntegrationModels("integration-one", { models: [] }),
			() => service.deleteIntegrationModel("integration-one", "model-one"),
			() =>
				service.updateIntegrationWorkspaces("integration-one", {
					workspaces: [],
				}),
		];
		for (const call of calls) {
			enqueue({ error: { message: "forbidden" } }, 403);
			await assert.rejects(call());
		}
		assert.equal(capturedFetches.length, calls.length);
	});
});

describe("MCP administration service contracts", () => {
	it("routes MCP integration lifecycle and access configuration", async () => {
		const service = new McpIntegrationsService("test-key", BASE_URL);
		await service.listMcpIntegrations({
			workspace_id: "workspace-1",
			page_size: 10,
			current_page: 0,
			organisation_id: "org-1",
			type: "all",
			search: "github",
		});
		await service.createMcpIntegration({ name: "GitHub" } as never);
		await service.getMcpIntegration("integration/one");
		assert.deepEqual(
			await service.updateMcpIntegration("integration/one", {
				name: "GitHub 2",
			} as never),
			{ success: true },
		);
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteMcpIntegration("integration/one"), {
			success: true,
		});
		await service.getMcpIntegrationMetadata("integration/one");
		await service.listMcpIntegrationCapabilities("integration/one");
		assert.deepEqual(
			await service.updateMcpIntegrationCapabilities("integration/one", {
				capability_ids: ["tools"],
			} as never),
			{ success: true },
		);
		await service.listMcpIntegrationWorkspaces("integration/one");
		assert.deepEqual(
			await service.updateMcpIntegrationWorkspaces("integration/one", {
				workspace_ids: ["workspace-1"],
			} as never),
			{ success: true },
		);
		assert.equal(
			capturedUrl(9).pathname,
			"/v1/mcp-integrations/integration%2Fone/workspaces",
		);
		assert.equal(capturedUrl(0).searchParams.get("organisation_id"), "org-1");
		assert.equal(capturedUrl(0).searchParams.get("type"), "all");
		assert.equal(capturedUrl(0).searchParams.get("search"), "github");
		assertRoutes([
			["GET", "/v1/mcp-integrations"],
			["POST", "/v1/mcp-integrations"],
			["GET", "/v1/mcp-integrations/integration%2Fone"],
			["PUT", "/v1/mcp-integrations/integration%2Fone"],
			["DELETE", "/v1/mcp-integrations/integration%2Fone"],
			["GET", "/v1/mcp-integrations/integration%2Fone/metadata"],
			["GET", "/v1/mcp-integrations/integration%2Fone/capabilities"],
			["PUT", "/v1/mcp-integrations/integration%2Fone/capabilities"],
			["GET", "/v1/mcp-integrations/integration%2Fone/workspaces"],
			["PUT", "/v1/mcp-integrations/integration%2Fone/workspaces"],
		]);
	});

	it("routes MCP server lifecycle, connections, capabilities, and access", async () => {
		const service = new McpServersService("test-key", BASE_URL);
		await service.listMcpServerConnections("server/one", { page_size: 10 });
		assert.deepEqual(
			await service.disconnectMcpServerConnection("server/one", {
				user_id: "user-1",
			}),
			{ success: true },
		);
		await service.listMcpServers({
			workspace_id: "workspace-1",
			page_size: 10,
		});
		await service.createMcpServer({ name: "GitHub" } as never);
		await service.getMcpServer("server/one");
		assert.deepEqual(
			await service.updateMcpServer("server/one", {
				name: "GitHub 2",
			} as never),
			{ success: true },
		);
		enqueue(undefined, 204);
		assert.deepEqual(await service.deleteMcpServer("server/one"), {
			success: true,
		});
		await service.testMcpServer("server/one");
		await service.listMcpServerCapabilities("server/one", {
			current_page: 2,
			page_size: 25,
		});
		assert.deepEqual(
			await service.updateMcpServerCapabilities("server/one", {
				capability_ids: ["tools"],
			} as never),
			{ success: true },
		);
		await service.listMcpServerUserAccess("server/one", {
			current_page: 1,
			page_size: 10,
		});
		assert.deepEqual(
			await service.updateMcpServerUserAccess("server/one", {
				user_ids: ["user-1"],
			} as never),
			{ success: true },
		);
		assert.equal(
			capturedUrl(0).pathname,
			"/v1/mcp-servers/server%2Fone/connections",
		);
		assert.equal(capturedUrl(8).searchParams.get("page"), "3");
		assertRoutes([
			["GET", "/v1/mcp-servers/server%2Fone/connections"],
			["DELETE", "/v1/mcp-servers/server%2Fone/connections"],
			["GET", "/v1/mcp-servers"],
			["POST", "/v1/mcp-servers"],
			["GET", "/v1/mcp-servers/server%2Fone"],
			["PUT", "/v1/mcp-servers/server%2Fone"],
			["DELETE", "/v1/mcp-servers/server%2Fone"],
			["POST", "/v1/mcp-servers/server%2Fone/test"],
			["GET", "/v1/mcp-servers/server%2Fone/capabilities"],
			["PUT", "/v1/mcp-servers/server%2Fone/capabilities"],
			["GET", "/v1/mcp-servers/server%2Fone/user-access"],
			["PUT", "/v1/mcp-servers/server%2Fone/user-access"],
		]);
	});
});

describe("Observability and workspace service contracts", () => {
	it("getLog returns the full log object with query params", async () => {
		const log = {
			_id: "log-1",
			request: { url: "https://x.test", method: "POST", portkeyHeaders: {} },
			response: { status: 200, responseTime: 5, lastUsedOptionJsonPath: "$" },
			organisation_id: "org-1",
			created_at: "2024-01-15T10:30:00.000Z",
			metrics: { cost: 0.5, "metadata.key": ["a"] },
			transformedRequest: { body: { a: 1 } },
			extra: true,
		};
		enqueue(log);
		const service = new LoggingService("test-key", BASE_URL);
		const result = await service.getLog("log-1", {
			path_format: "v2",
			created_at: "2024-01-15T10:30:00.000Z",
			type: "hooks",
		});
		assert.deepEqual(result, log);
		const url = capturedUrl(0);
		assert.equal(url.pathname, "/v1/logs/log-1");
		assert.equal(url.searchParams.get("path_format"), "v2");
		assert.equal(url.searchParams.get("type"), "hooks");
	});

	it("routes log ingestion and export lifecycle operations", async () => {
		const service = new LoggingService("test-key", BASE_URL);
		await service.getLog("log/one", { path_format: "v2" });
		await service.getLogExportFieldRestrictions({
			workspace_id: "workspace-1",
		});
		await service.insertLog({ request: { method: "POST" } } as never);
		await service.createLogExport({ workspace_id: "workspace-1" } as never);
		await service.listLogExports({ workspace_id: "workspace-1" } as never);
		await service.getLogExport("export/one");
		await service.startLogExport("export/one");
		await service.cancelLogExport("export/one");
		await service.downloadLogExport("export/one");
		await service.updateLogExport("export/one", { name: "August" } as never);
		assert.equal(capturedUrl(0).pathname, "/v1/logs/log%2Fone");
		assert.equal(capturedUrl(9).pathname, "/v1/logs/exports/export%2Fone");
		assertRoutes([
			["GET", "/v1/logs/log%2Fone"],
			["GET", "/v1/logs/exports/field-restrictions"],
			["POST", "/v1/logs"],
			["POST", "/v1/logs/exports"],
			["GET", "/v1/logs/exports"],
			["GET", "/v1/logs/exports/export%2Fone"],
			["POST", "/v1/logs/exports/export%2Fone/start"],
			["POST", "/v1/logs/exports/export%2Fone/cancel"],
			["GET", "/v1/logs/exports/export%2Fone/download"],
			["PUT", "/v1/logs/exports/export%2Fone"],
		]);
	});

	it("routes SCIM, workspace, and membership lifecycles", async () => {
		const service = new WorkspacesService("test-key", BASE_URL);
		await service.listScimWorkspaceMappings({ page_size: 10 });
		await service.createScimWorkspaceMapping({
			scim_group_id: "group-1",
			workspace_id: "workspace-1",
		} as never);
		assert.deepEqual(await service.deleteScimWorkspaceMapping("mapping/one"), {
			success: true,
		});
		await service.listScimGroups({ page_size: 10 });
		await service.listWorkspaces({
			page_size: 10,
			current_page: 0,
			name: "Platform",
			exact_name: "Platform Production",
			status: "active",
		});
		await service.getWorkspace("workspace/one");
		await service.createWorkspace({
			name: "Platform",
			users: ["user-1"],
			usage_limits: [
				{ type: "cost", credit_limit: 100, periodic_reset: "monthly" },
			],
			rate_limits: [{ type: "requests", unit: "rpm", value: 50 }],
		});
		await service.updateWorkspace("workspace/one", {
			name: "Platform 2",
			defaults: {
				input_guardrails: ["guardrail-in"],
				output_guardrails: ["guardrail-out"],
				user_api_key_config: "pc-default",
			},
			usage_limits: [],
			rate_limits: [],
		});
		assert.deepEqual(await service.deleteWorkspace("workspace/one"), {
			success: true,
		});
		await service.addWorkspaceMember("workspace/one", {
			user_id: "user-1",
			role: "member",
		});
		await service.listWorkspaceMembers("workspace/one", {
			current_page: 0,
			page_size: 50,
			role: "manager",
			email: "ada@example.com",
		});
		await service.getWorkspaceMember("workspace/one", "user/one");
		await service.updateWorkspaceMember("workspace/one", "user/one", {
			role: "admin",
		});
		assert.deepEqual(
			await service.removeWorkspaceMember("workspace/one", "user/one"),
			{ success: true },
		);
		assert.equal(
			capturedUrl(5).pathname,
			"/v1/admin/workspaces/workspace%2Fone",
		);
		assert.equal(
			capturedUrl(11).pathname,
			"/v1/admin/workspaces/workspace%2Fone/users/user%2Fone",
		);
		assert.equal(
			capturedUrl(4).searchParams.get("exact_name"),
			"Platform Production",
		);
		assert.equal(capturedUrl(4).searchParams.get("status"), "active");
		assert.equal(capturedUrl(10).searchParams.get("role"), "manager");
		assert.deepEqual(capturedBody(6), {
			name: "Platform",
			users: ["user-1"],
			usage_limits: [
				{ type: "cost", credit_limit: 100, periodic_reset: "monthly" },
			],
			rate_limits: [{ type: "requests", unit: "rpm", value: 50 }],
		});
		assertRoutes([
			["GET", "/v1/scim/workspaces"],
			["POST", "/v1/scim/workspaces"],
			["DELETE", "/v1/scim/workspaces/mapping%2Fone"],
			["GET", "/v2/scim/groups"],
			["GET", "/v1/admin/workspaces"],
			["GET", "/v1/admin/workspaces/workspace%2Fone"],
			["POST", "/v1/admin/workspaces"],
			["PUT", "/v1/admin/workspaces/workspace%2Fone"],
			["DELETE", "/v1/admin/workspaces/workspace%2Fone"],
			["POST", "/v1/admin/workspaces/workspace%2Fone/users"],
			["GET", "/v1/admin/workspaces/workspace%2Fone/users"],
			["GET", "/v1/admin/workspaces/workspace%2Fone/users/user%2Fone"],
			["PUT", "/v1/admin/workspaces/workspace%2Fone/users/user%2Fone"],
			["DELETE", "/v1/admin/workspaces/workspace%2Fone/users/user%2Fone"],
		]);
	});

	it("routes secret references and trace feedback", async () => {
		const secrets = new SecretReferencesService("test-key", BASE_URL);
		await secrets.createSecretReference({
			name: "OpenAI",
			secret: "value",
		} as never);
		await secrets.listSecretReferences({ search: "openai", page_size: 10 });
		await secrets.getSecretReference("secret/one");
		await secrets.updateSecretReference("secret/one", {
			name: "OpenAI 2",
		} as never);
		assert.deepEqual(await secrets.deleteSecretReference("secret/one"), {
			success: true,
		});

		const tracing = new TracingService("test-key", BASE_URL);
		await tracing.createFeedback({ trace_id: "trace-1", value: 1 });
		await tracing.updateFeedback("feedback/one", { value: -1 });
		assert.equal(capturedUrl(2).pathname, "/v1/secret-references/secret%2Fone");
		assert.equal(capturedUrl(6).pathname, "/v1/feedback/feedback%2Fone");
		assertRoutes([
			["POST", "/v1/secret-references"],
			["GET", "/v1/secret-references"],
			["GET", "/v1/secret-references/secret%2Fone"],
			["PUT", "/v1/secret-references/secret%2Fone"],
			["DELETE", "/v1/secret-references/secret%2Fone"],
			["POST", "/v1/feedback"],
			["PUT", "/v1/feedback/feedback%2Fone"],
		]);
	});
});

describe("MCP sub-resource paging", () => {
	it("maps zero-based current_page to the spec's 1-based page", async () => {
		const servers = new McpServersService("test-key", BASE_URL);
		const integrations = new McpIntegrationsService("test-key", BASE_URL);
		await servers.listMcpServerUserAccess("s1", {
			current_page: 0,
			page_size: 500,
			search: "ann",
		});
		await servers.listMcpServerUserAccess("s1", { current_page: 1 });
		await servers.listMcpServerCapabilities("s1", {
			current_page: 2,
			page_size: 25,
			type: "tool",
		});
		await integrations.listMcpIntegrationCapabilities("i1", {
			current_page: 0,
			page_size: 50,
			type: "prompt",
		});
		await integrations.listMcpIntegrationCapabilities("i1");

		const q = (i: number) => Object.fromEntries(capturedUrl(i).searchParams);
		assert.deepEqual(q(0), { page: "1", page_size: "500", search: "ann" });
		assert.deepEqual(q(1), { page: "2" });
		assert.deepEqual(q(2), { page: "3", page_size: "25", type: "tool" });
		assert.deepEqual(q(3), { page: "1", page_size: "50", type: "prompt" });
		assert.deepEqual(q(4), {});
	});
});

describe("AccessPoliciesService list normalization", () => {
	it("passes a list response without a data array through unchanged", async () => {
		enqueue({ object: "list", total: 0 });
		const result = await new AccessPoliciesService(
			"test-key",
			BASE_URL,
		).listAccessPolicies({ workspace_id: "ws-main" });

		assert.deepEqual(result, { object: "list", total: 0 });
		assert.equal(capturedUrl(0).pathname, "/v1/policies/access");
		assert.equal(capturedUrl(0).searchParams.get("workspace_id"), "ws-main");
	});

	it("normalizes numeric flags and the truncated object name on each listed policy", async () => {
		enqueue({
			object: "list",
			total: 1,
			data: [
				{
					id: "6d1f7f0e-8f4d-4d5e-9a4b-1c2d3e4f5a6b",
					object: "acces",
					enabled: 1,
				},
			],
		});
		const result = await new AccessPoliciesService(
			"test-key",
			BASE_URL,
		).listAccessPolicies();

		assert.equal(result.data?.[0]?.enabled, true);
		assert.equal(result.data?.[0]?.object, "access");
	});
});

describe("MT38 list query contracts", () => {
	function query(index: number): Record<string, string> {
		return Object.fromEntries(capturedUrl(index).searchParams);
	}

	it("sends no query string when a list is called without params", async () => {
		await new CollectionsService("test-key", BASE_URL).listCollections();
		await new ConfigsService("test-key", BASE_URL).listConfigs();
		await new GuardrailsService("test-key", BASE_URL).listGuardrails();
		await new KeysService("test-key", BASE_URL).listVirtualKeys();
		await new KeysService("test-key", BASE_URL).listApiKeys();
		await new LabelsService("test-key", BASE_URL).listLabels();
		await new LabelsService("test-key", BASE_URL).getLabel("label-1");
		await new McpIntegrationsService(
			"test-key",
			BASE_URL,
		).listMcpIntegrations();
		await new McpServersService("test-key", BASE_URL).listMcpServers();
		await new McpServersService("test-key", BASE_URL).listMcpServerCapabilities(
			"server-1",
		);
		await new McpServersService("test-key", BASE_URL).listMcpServerUserAccess(
			"server-1",
		);
		await new PartialsService("test-key", BASE_URL).listPromptPartials();
		await new UsersService("test-key", BASE_URL).listUsers();
		await new UsersService("test-key", BASE_URL).listUserInvites();

		assertRoutes([
			["GET", "/v1/collections"],
			["GET", "/v1/configs"],
			["GET", "/v1/guardrails"],
			["GET", "/v1/virtual-keys"],
			["GET", "/v1/api-keys"],
			["GET", "/v1/labels"],
			["GET", "/v1/labels/label-1"],
			["GET", "/v1/mcp-integrations"],
			["GET", "/v1/mcp-servers"],
			["GET", "/v1/mcp-servers/server-1/capabilities"],
			["GET", "/v1/mcp-servers/server-1/user-access"],
			["GET", "/v1/prompts/partials"],
			["GET", "/v1/admin/users"],
			["GET", "/v1/admin/users/invites"],
		]);
		for (let index = 0; index < capturedFetches.length; index++) {
			assert.equal(capturedUrl(index).search, "", `call ${index}`);
		}
	});

	it("sends every collection, label and partial filter by its own name", async () => {
		await new CollectionsService("test-key", BASE_URL).listCollections({
			workspace_id: "ws-1",
			current_page: 2,
			page_size: 10,
			search: "support",
		});
		const labels = new LabelsService("test-key", BASE_URL);
		await labels.listLabels({
			organisation_id: "org-1",
			workspace_id: "ws-1",
			search: "prod",
			current_page: 1,
			page_size: 5,
		});
		await labels.getLabel("label/one", {
			organisation_id: "org-1",
			workspace_id: "ws-1",
		});
		await new PartialsService("test-key", BASE_URL).listPromptPartials({
			collection_id: "c-1",
		});

		assert.deepEqual(query(0), {
			workspace_id: "ws-1",
			current_page: "2",
			page_size: "10",
			search: "support",
		});
		assert.deepEqual(query(1), {
			organisation_id: "org-1",
			workspace_id: "ws-1",
			search: "prod",
			current_page: "1",
			page_size: "5",
		});
		assert.deepEqual(query(2), {
			organisation_id: "org-1",
			workspace_id: "ws-1",
		});
		assert.deepEqual(query(3), { collection_id: "c-1" });
	});

	it("sends the config, guardrail, key and user paging filters by their own names", async () => {
		await new ConfigsService("test-key", BASE_URL).listConfigs({
			page_size: 10,
			current_page: 2,
		});
		await new GuardrailsService("test-key", BASE_URL).listGuardrails({
			workspace_id: "ws-1",
			organisation_id: "org-1",
			page_size: 10,
			current_page: 2,
		});
		const keys = new KeysService("test-key", BASE_URL);
		await keys.listVirtualKeys({ page_size: 10, current_page: 2 });
		await keys.listApiKeys({
			page_size: 10,
			current_page: 2,
			workspace_id: "ws-1",
		});
		const users = new UsersService("test-key", BASE_URL);
		await users.listUsers({
			page_size: 10,
			current_page: 2,
			role: "admin",
			email: "a@example.com",
		});
		await users.listUserInvites({
			page_size: 10,
			current_page: 2,
			role: "member",
			email: "a@example.com",
			status: "pending",
		});

		assert.deepEqual(query(0), { page_size: "10", current_page: "2" });
		assert.deepEqual(query(1), {
			workspace_id: "ws-1",
			organisation_id: "org-1",
			page_size: "10",
			current_page: "2",
		});
		assert.deepEqual(query(2), { page_size: "10", current_page: "2" });
		assert.deepEqual(query(3), {
			page_size: "10",
			current_page: "2",
			workspace_id: "ws-1",
		});
		assert.deepEqual(query(4), {
			pageSize: "10",
			currentPage: "2",
			role: "admin",
			email: "a@example.com",
		});
		assert.deepEqual(query(5), {
			pageSize: "10",
			currentPage: "2",
			role: "member",
			email: "a@example.com",
			status: "pending",
		});
	});

	it("sends every MCP integration and server filter, with tags as JSON", async () => {
		await new McpIntegrationsService("test-key", BASE_URL).listMcpIntegrations({
			current_page: 1,
			page_size: 20,
			organisation_id: "org-1",
			type: "workspace",
			workspace_id: "ws-1",
			search: "git",
			tags: { team: "core" },
		});
		await new McpServersService("test-key", BASE_URL).listMcpServers({
			current_page: 1,
			page_size: 20,
			workspace_id: "ws-1",
			id: "server-1",
			search: "git",
			tags: { team: "core" },
		});
		await new McpIntegrationsService("test-key", BASE_URL).listMcpIntegrations({
			page_size: 20,
		});
		await new McpServersService("test-key", BASE_URL).listMcpServers({
			page_size: 20,
		});

		assert.deepEqual(query(0), {
			current_page: "1",
			page_size: "20",
			organisation_id: "org-1",
			type: "workspace",
			workspace_id: "ws-1",
			search: "git",
			tags: '{"team":"core"}',
		});
		assert.deepEqual(query(1), {
			current_page: "1",
			page_size: "20",
			workspace_id: "ws-1",
			id: "server-1",
			search: "git",
			tags: '{"team":"core"}',
		});
		assert.deepEqual(query(2), { page_size: "20" });
		assert.deepEqual(query(3), { page_size: "20" });
	});

	it("leaves page off an MCP sub-resource list when no current_page is given", async () => {
		const servers = new McpServersService("test-key", BASE_URL);
		await servers.listMcpServerCapabilities("s1", { page_size: 5 });
		await servers.listMcpServerUserAccess("s1", { search: "ann" });

		assert.deepEqual(query(0), { page_size: "5" });
		assert.deepEqual(query(1), { search: "ann" });
	});
});

describe("MT38 response contracts", () => {
	it("falls back to the bare ids when the create response has no data envelope", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		enqueue({ id: "config-9", version_id: "version-9" });
		assert.deepEqual(await service.createConfig({ name: "N", config: {} }), {
			id: "config-9",
			version_id: "version-9",
		});
		enqueue({ data: { id: "config-8" }, version_id: "version-8" });
		const mixed = await service.createConfig({ name: "N", config: {} });
		assert.equal(mixed.id, "config-8");
		assert.equal(mixed.version_id, "version-8");
		assert.equal("note" in mixed, false);
	});

	it("falls back to the bare version_id when the update response has no data envelope", async () => {
		const service = new ConfigsService("test-key", BASE_URL);
		enqueue({ version_id: "version-7" });
		assert.deepEqual(await service.updateConfig("c", { name: "x" }), {
			success: true,
			version_id: "version-7",
		});
	});

	it("survives a null JSON body on create, update and resend", async () => {
		const configs = new ConfigsService("test-key", BASE_URL);
		enqueue(null);
		const created = await configs.createConfig({ name: "N", config: {} });
		assert.equal(created.id, undefined);
		assert.equal(created.version_id, undefined);
		assert.match(
			String(created.note),
			/did not include both id and version_id/,
		);

		enqueue(null);
		const updated = await configs.updateConfig("c", { name: "x" });
		assert.equal(updated.success, true);
		assert.equal(updated.version_id, undefined);
		assert.match(String(updated.note), /did not include a version_id/);

		enqueue(null);
		assert.deepEqual(
			await new UsersService("test-key", BASE_URL).resendUserInvite("i1"),
			{ success: true },
		);
	});

	it("returns success true from the virtual key, API key and workspace updates", async () => {
		assert.deepEqual(
			await new KeysService("test-key", BASE_URL).updateVirtualKey("vk-1", {
				name: "Renamed",
			} as never),
			{ success: true },
		);
		assert.deepEqual(
			await new KeysService("test-key", BASE_URL).updateApiKey("key-1", {
				name: "Renamed",
			} as never),
			{ success: true },
		);
		assert.deepEqual(
			await new WorkspacesService("test-key", BASE_URL).updateWorkspace(
				"ws-1",
				{ name: "Renamed" } as never,
			),
			{ success: true },
		);
	});

	it("leaves a policy's object name alone unless it is the truncated one", async () => {
		const service = new AccessPoliciesService("test-key", BASE_URL);
		enqueue({
			object: "list",
			total: 2,
			data: [
				{ id: "6d1f7f0e-8f4d-4d5e-9a4b-1c2d3e4f5a6b", object: "access" },
				{ id: "7d1f7f0e-8f4d-4d5e-9a4b-1c2d3e4f5a6b" },
			],
		});
		const result = await service.listAccessPolicies();
		assert.equal(result.data?.[0]?.object, "access");
		assert.equal("object" in (result.data?.[1] ?? {}), false);

		// An unrecognised object name must reach the schema as sent, not be
		// rewritten into a valid one.
		enqueue({
			object: "list",
			total: 1,
			data: [{ id: "6d1f7f0e-8f4d-4d5e-9a4b-1c2d3e4f5a6b", object: "policy" }],
		});
		await assert.rejects(service.listAccessPolicies());
	});

	it("keeps version_description off the partial update body when none is given", async () => {
		const service = new PartialsService("test-key", BASE_URL);
		const spied = service as unknown as {
			put: (path: string, body: Record<string, unknown>) => Promise<unknown>;
		};
		const bodies: Array<Record<string, unknown>> = [];
		const original = spied.put.bind(service);
		spied.put = (path, body) => {
			bodies.push(body);
			return original(path, body);
		};
		await service.updatePromptPartial("p1", { string: "Hi" } as never);
		await service.updatePromptPartial("p1", {
			string: "Hi",
			description: "Two",
		} as never);

		assert.equal("version_description" in (bodies[0] ?? {}), false);
		assert.deepEqual(bodies[1], { string: "Hi", version_description: "Two" });
	});
});

// CV34 branches recorded as unreachable. The scratch lcov run (dev/0.16,
// ea88621) showed these as the only uncovered branches in src/services:
//
// - prompts.service.ts `sourceVersion.parameters ?? {}` in promotePrompt:
//   sourceVersion is `getPrompt().current_version`, and the getPrompt
//   normalizer already writes `parameters: raw.parameters ?? {}`, so the value
//   is never undefined by the time promotePrompt reads it.
// - base.service.ts `halves[0] ?? ""`: documented in the MT31 comment in
//   base-services.test.ts (`split("::")` never returns an empty array).

describe("LoggingService.deleteLogExport", () => {
	it("sends DELETE to the encoded export path and accepts HTTP 204", async () => {
		enqueue(undefined, 204);
		await new LoggingService("test-key", BASE_URL).deleteLogExport(
			"export/one",
		);
		assertRoutes([["DELETE", "/v1/logs/exports/export%2Fone"]]);
	});

	it("accepts a successful response with an empty body", async () => {
		globalThis.fetch = (async () =>
			new Response("", { status: 200 })) as typeof globalThis.fetch;
		await new LoggingService("test-key", BASE_URL).deleteLogExport("e1");
	});

	it("surfaces an upstream error", async () => {
		enqueue({ message: "export is in progress" }, 400);
		await assert.rejects(
			new LoggingService("test-key", BASE_URL).deleteLogExport("e1"),
			/export is in progress/,
		);
	});
});
