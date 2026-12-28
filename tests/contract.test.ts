/**
 * Contract Tests — Validate Zod schemas against recorded API fixtures.
 *
 * These tests ensure our Zod contract schemas correctly parse actual Portkey API
 * responses. Fixtures are recorded from the live API via `tests/fixtures/record.ts`
 * and committed to the repo so contract tests run offline in CI.
 *
 * If a test fails after updating fixtures, it means the Portkey API response shape
 * has changed and the corresponding contract schema needs updating.
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	A2aGroupAnalyticsResponseSchema,
	CacheSummaryResponseSchema,
	McpGroupAnalyticsResponseSchema,
	ProviderGroupAnalyticsResponseSchema,
	WorkspaceGroupAnalyticsResponseSchema,
} from "../src/schemas/contracts/analytics.contract.js";
import {
	GetCollectionResponseSchema,
	ListCollectionsResponseSchema,
} from "../src/schemas/contracts/collections.contract.js";
// Contract schemas
import {
	ConfigDetailsSchema,
	ConfigVersionsResponseSchema,
	CreateConfigResponseSchema,
	GetConfigResponseSchema,
	ListConfigsResponseSchema,
} from "../src/schemas/contracts/configs.contract.js";
import {
	DeploymentListItemSchema,
	ListDeploymentsResponseSchema,
} from "../src/schemas/contracts/deployments.contract.js";
import {
	ApiKeySchema,
	CreateApiKeyResponseSchema,
	CreateVirtualKeyResponseSchema,
	ListApiKeysResponseSchema,
	ListVirtualKeysResponseSchema,
	RotateApiKeyResponseSchema,
	VirtualKeySchema,
} from "../src/schemas/contracts/keys.contract.js";
import {
	ListRateLimitsResponseSchema,
	ListUsageLimitEntitiesResponseSchema,
	ListUsageLimitsResponseSchema,
} from "../src/schemas/contracts/limits.contract.js";
import { ListMcpIntegrationsResponseSchema } from "../src/schemas/contracts/mcp-integrations.contract.js";
import {
	CreatePromptResponseSchema,
	GetPromptResponseSchema,
	ListPromptsResponseSchema,
	ListPromptVersionsResponseSchema,
	PromptListItemSchema,
	RawGetPromptResponseSchema,
	UpdatePromptResponseSchema,
} from "../src/schemas/contracts/prompts.contract.js";
import {
	CreateSecretReferenceResponseSchema,
	ListSecretReferencesResponseSchema,
	SecretReferenceDetailSchema,
} from "../src/schemas/contracts/secret-references.contract.js";
import { buildLiveCaptureStatus } from "./fixtures/capture-status.js";
import { scrub } from "./fixtures/scrub.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(__dirname, "fixtures", "responses");

function loadFixture(name: string): unknown {
	const filePath = join(FIXTURES_DIR, `${name}.json`);
	return JSON.parse(readFileSync(filePath, "utf-8"));
}

// ==================== Configs ====================

describe("Contract: Configs API", () => {
	it("ListConfigsResponse schema parses configs-list fixture", () => {
		const fixture = loadFixture("configs-list");
		const result = ListConfigsResponseSchema.safeParse(fixture);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
		assert.ok(result.data.data.length > 0, "Should have at least one config");
	});

	it("GetConfigResponse schema parses configs-get fixture", () => {
		const fixture = loadFixture("configs-get");
		const result = GetConfigResponseSchema.safeParse(fixture);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
	});

	it("ConfigDetails schema parses JSON-encoded config string from fixture", () => {
		const fixture = loadFixture("configs-get") as { config: string };
		const parsed = JSON.parse(fixture.config);
		const result = ConfigDetailsSchema.safeParse(parsed);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
	});

	it("CreateConfigResponse schema validates expected shape", () => {
		const synthetic = {
			success: true,
			data: {
				id: "cfg_test123",
				version_id: "ver_test456",
			},
		};
		const result = CreateConfigResponseSchema.safeParse(synthetic);
		assert.ok(result.success, "CreateConfigResponse should parse");
	});

	it("ConfigVersionsResponse schema validates expected shape", () => {
		const synthetic = {
			object: "list" as const,
			total: 1,
			data: [
				{
					id: "ver_001",
					version: 1,
					config: {
						cache: { mode: "simple", max_age: 3600 },
					},
					created_at: "2025-12-01T10:00:00.000Z",
					created_by: "user_001",
				},
			],
		};
		const result = ConfigVersionsResponseSchema.safeParse(synthetic);
		assert.ok(result.success, "ConfigVersionsResponse should parse");
	});
});

// ==================== Prompts ====================

describe("Contract: Prompts API", () => {
	it("ListPromptsResponse schema parses prompts-list fixture", () => {
		const fixture = loadFixture("prompts-list");
		const result = ListPromptsResponseSchema.safeParse(fixture);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
		assert.ok(result.data.data.length > 0, "Should have at least one prompt");
	});

	it("PromptListItem schema parses individual prompt from fixture", () => {
		const fixture = loadFixture("prompts-list") as {
			data: unknown[];
		};
		const result = PromptListItemSchema.safeParse(fixture.data[0]);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
	});

	it("GetPromptResponse schema validates expected shape", () => {
		const synthetic = {
			id: "pp_test123",
			name: "test-prompt",
			slug: "test-prompt-abc",
			collection_id: "coll_001",
			workspace_id: "ws_001",
			created_at: "2025-12-01T10:00:00.000Z",
			last_updated_at: "2025-12-15T14:00:00.000Z",
			current_version: {
				id: "pv_001",
				version_number: 1,
				string: "Hello {{name}}",
				parameters: { name: "world" },
				model: "gpt-4o",
				created_at: "2025-12-01T10:00:00.000Z",
			},
			versions: [
				{
					id: "pv_001",
					version_number: 1,
					string: "Hello {{name}}",
					parameters: { name: "world" },
					model: "gpt-4o",
					created_at: "2025-12-01T10:00:00.000Z",
				},
			],
			object: "prompt" as const,
		};
		const result = GetPromptResponseSchema.safeParse(synthetic);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
	});

	it("GetPromptResponse schema defaults versions to [] when omitted", () => {
		const synthetic = {
			id: "pp_test123",
			name: "test-prompt",
			slug: "test-prompt-abc",
			collection_id: "coll_001",
			created_at: "2025-12-01T10:00:00.000Z",
			last_updated_at: "2025-12-15T14:00:00.000Z",
			object: "prompt" as const,
		};
		const result = GetPromptResponseSchema.safeParse(synthetic);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
		assert.deepStrictEqual(result.data.versions, []);
	});

	it("CreatePromptResponse schema validates expected shape", () => {
		const synthetic = {
			id: "pp_test123",
			slug: "test-prompt-abc",
			version_id: "pv_001",
			object: "prompt" as const,
		};
		const result = CreatePromptResponseSchema.safeParse(synthetic);
		assert.ok(result.success, "CreatePromptResponse should parse");
	});

	it("UpdatePromptResponse schema validates expected shape", () => {
		const synthetic = {
			id: "pp_test123",
			slug: "test-prompt-abc",
			prompt_version_id: "pv_002",
			object: "prompt" as const,
		};
		const result = UpdatePromptResponseSchema.safeParse(synthetic);
		assert.ok(result.success, "UpdatePromptResponse should parse");
	});

	it("ListPromptVersionsResponse schema validates plain string template", () => {
		const synthetic = {
			object: "list" as const,
			total: 1,
			data: [
				{
					id: "pv_001",
					prompt_id: "pp_test123",
					prompt_template: "Hello {{name}}",
					prompt_version: 1,
					prompt_description: "Initial version",
					created_at: "2025-12-01T10:00:00.000Z",
					status: "active",
					object: "prompt" as const,
				},
			],
		};
		const result = ListPromptVersionsResponseSchema.safeParse(synthetic);
		assert.ok(
			result.success,
			"ListPromptVersionsResponse should parse plain string template",
		);
	});

	it("ListPromptVersionsResponse schema validates object-wrapped template", () => {
		const synthetic = {
			object: "list" as const,
			total: 1,
			data: [
				{
					id: "pv_001",
					prompt_id: "pp_test123",
					prompt_template: {
						string:
							'[{"role":"system","content":[{"type":"text","text":"Hello"}]}]',
					},
					prompt_version: 1,
					prompt_description: "Multi-message version",
					created_at: "2025-12-01T10:00:00.000Z",
					status: "active",
					object: "prompt" as const,
				},
			],
		};
		const result = ListPromptVersionsResponseSchema.safeParse(synthetic);
		assert.ok(
			result.success,
			"ListPromptVersionsResponse should parse object-wrapped template",
		);
	});

	it("RawGetPromptResponse schema parses prompts-get fixture", () => {
		const fixture = loadFixture("prompts-get");
		const result = RawGetPromptResponseSchema.safeParse(fixture);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
		assert.ok(result.data.id, "fixture should have an id");
		assert.ok(
			result.data.prompt_version_id,
			"fixture should have a prompt_version_id",
		);
	});
});

// ==================== Keys ====================

describe("Contract: Keys API", () => {
	it("accepts token rate limits across second and week windows", () => {
		const virtualKeys = loadFixture("virtual-keys-list") as {
			data: Array<Record<string, unknown>>;
		};
		const apiKeys = loadFixture("api-keys-list") as {
			data: Array<Record<string, unknown>>;
		};
		virtualKeys.data[0] = {
			...virtualKeys.data[0],
			rate_limits: [
				{ type: "tokens", unit: "rps", value: 20 },
				{ type: "tokens", unit: "rpw", value: 500 },
			],
		};
		apiKeys.data[0] = {
			...apiKeys.data[0],
			rate_limits: [
				{ type: "tokens", unit: "rps", value: 20 },
				{ type: "tokens", unit: "rpw", value: 500 },
			],
		};

		assert.equal(
			ListVirtualKeysResponseSchema.safeParse(virtualKeys).success,
			true,
		);
		assert.equal(ListApiKeysResponseSchema.safeParse(apiKeys).success, true);
	});

	it("ListVirtualKeysResponse schema parses virtual-keys-list fixture", () => {
		const fixture = loadFixture("virtual-keys-list");
		const result = ListVirtualKeysResponseSchema.safeParse(fixture);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
		assert.ok(
			result.data.data.length > 0,
			"Should have at least one virtual key",
		);
	});

	it("VirtualKey schema parses individual key from fixture", () => {
		const fixture = loadFixture("virtual-keys-list") as {
			data: unknown[];
		};
		const result = VirtualKeySchema.safeParse(fixture.data[0]);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
	});

	it("VirtualKey schema handles nullable fields correctly", () => {
		const fixture = loadFixture("virtual-keys-list") as {
			data: unknown[];
		};
		// All items should parse — validates that nullable fields work
		for (let i = 0; i < fixture.data.length; i++) {
			const result = VirtualKeySchema.safeParse(fixture.data[i]);
			assert.ok(
				result.success,
				`Item ${i} failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
			);
		}
	});

	it("CreateVirtualKeyResponse schema validates expected shape", () => {
		const synthetic = {
			success: true,
			data: { slug: "new-key-abc" },
		};
		const result = CreateVirtualKeyResponseSchema.safeParse(synthetic);
		assert.ok(result.success, "CreateVirtualKeyResponse should parse");
	});

	it("ListApiKeysResponse schema parses api-keys-list fixture", () => {
		const fixture = loadFixture("api-keys-list");
		const result = ListApiKeysResponseSchema.safeParse(fixture);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
		assert.ok(result.data.data.length > 0, "Should have at least one API key");
	});

	it("ApiKey schema parses individual key from fixture", () => {
		const fixture = loadFixture("api-keys-list") as {
			data: unknown[];
		};
		const result = ApiKeySchema.safeParse(fixture.data[0]);
		assert.ok(
			result.success,
			`Schema validation failed: ${JSON.stringify(result.error?.issues, null, 2)}`,
		);
	});

	it("CreateApiKeyResponse schema validates expected shape", () => {
		const synthetic = {
			id: "ak_new123",
			key: "pk-new-key-abc",
			object: "api-key" as const,
		};
		const result = CreateApiKeyResponseSchema.safeParse(synthetic);
		assert.ok(result.success, "CreateApiKeyResponse should parse");
	});
});

describe("Contract: newly documented control-plane fixtures", () => {
	it("includes API-key rotation and Secret Reference response fixtures", async () => {
		for (const fixtureName of [
			"api-keys-rotate",
			"secret-references-list",
			"secret-references-get",
		]) {
			assert.ok(
				existsSync(join(FIXTURES_DIR, `${fixtureName}.json`)),
				`missing fixture ${fixtureName}`,
			);
		}

		assert.equal(
			ListSecretReferencesResponseSchema.safeParse(
				loadFixture("secret-references-list"),
			).success,
			true,
		);
		assert.equal(
			SecretReferenceDetailSchema.safeParse(
				loadFixture("secret-references-get"),
			).success,
			true,
		);
		assert.equal(
			CreateSecretReferenceResponseSchema.safeParse(
				loadFixture("secret-references-create"),
			).success,
			true,
		);
		assert.equal(
			RotateApiKeyResponseSchema.safeParse(loadFixture("api-keys-rotate"))
				.success,
			true,
		);
	});
});

describe("Contract: current control-plane read fixtures", () => {
	it("validates deployments and MCP integrations", () => {
		assert.equal(
			ListDeploymentsResponseSchema.safeParse(loadFixture("deployments-list"))
				.success,
			true,
		);
		assert.equal(
			ListMcpIntegrationsResponseSchema.safeParse(
				loadFixture("mcp-integrations-list"),
			).success,
			true,
		);
	});

	it("validates deployment tags as flat string maps or null", () => {
		const base = {
			id: "dep-1",
			name: "Edge",
			slug: "edge",
			type: "production",
			status: "active",
			is_default: 0,
			connection_status: "healthy",
			created_by: "user-1",
			created_at: "2026-09-08T00:00:00Z",
			last_updated_at: "2026-09-08T00:00:00Z",
			last_synced_at: null,
			last_resynced_at: null,
			object: "deployment",
		};

		assert.equal(
			DeploymentListItemSchema.safeParse({
				...base,
				tags: { cloud: "aws", region: "us-west-2" },
			}).success,
			true,
		);
		assert.equal(
			DeploymentListItemSchema.safeParse({ ...base, tags: null }).success,
			true,
		);
		assert.equal(
			DeploymentListItemSchema.safeParse({
				...base,
				tags: { replicas: 3 },
			}).success,
			false,
		);
	});

	it("validates nested collection list and detail fixtures", () => {
		assert.equal(
			ListCollectionsResponseSchema.safeParse(loadFixture("collections-list"))
				.success,
			true,
		);
		const detail = GetCollectionResponseSchema.safeParse(
			loadFixture("collections-get"),
		);
		assert.equal(detail.success, true);
		assert.equal(detail.data?.child_collections?.length, 1);
		// The published schemas don't mark these fields required.
		const withoutNested = { ...(loadFixture("collections-get") as object) };
		delete (withoutNested as { child_collections?: unknown }).child_collections;
		assert.equal(
			GetCollectionResponseSchema.safeParse(withoutNested).success,
			true,
		);
		const list = loadFixture("collections-list") as {
			data: Array<Record<string, unknown>>;
		};
		assert.equal(
			ListCollectionsResponseSchema.safeParse({
				...list,
				data: list.data.map(({ collection_details: _omit, ...rest }) => rest),
			}).success,
			true,
		);
		assert.equal(
			GetCollectionResponseSchema.safeParse({
				...(loadFixture("collections-get") as object),
				child_collections: [{ id: 1 }],
			}).success,
			false,
		);
	});

	it("validates current rate and usage policy shapes", () => {
		assert.equal(
			ListRateLimitsResponseSchema.safeParse(loadFixture("rate-limits-list"))
				.success,
			true,
		);
		assert.equal(
			ListUsageLimitsResponseSchema.safeParse(loadFixture("usage-limits-list"))
				.success,
			true,
		);
		assert.equal(
			ListUsageLimitEntitiesResponseSchema.safeParse(
				loadFixture("usage-limit-entities-list"),
			).success,
			true,
		);
	});

	it("validates current cache and provider analytics shapes", () => {
		assert.equal(
			CacheSummaryResponseSchema.safeParse(
				loadFixture("analytics-cache-summary"),
			).success,
			true,
		);
		assert.equal(
			ProviderGroupAnalyticsResponseSchema.safeParse(
				loadFixture("analytics-providers-group"),
			).success,
			true,
		);
	});

	it("validates documentation-derived MCP, A2A, and workspace group shapes", () => {
		assert.equal(
			McpGroupAnalyticsResponseSchema.safeParse(
				loadFixture("analytics-mcp-group"),
			).success,
			true,
		);
		assert.equal(
			A2aGroupAnalyticsResponseSchema.safeParse(
				loadFixture("analytics-a2a-group"),
			).success,
			true,
		);
		assert.equal(
			WorkspaceGroupAnalyticsResponseSchema.safeParse(
				loadFixture("analytics-workspaces-group"),
			).success,
			true,
		);
		assert.equal(
			WorkspaceGroupAnalyticsResponseSchema.safeParse({
				object: "list",
				data: [{ workspace_slug: "engineering", requests: 1 }],
			}).success,
			false,
		);
	});
});

// ==================== Fixture provenance ====================

describe("Contract: fixtures manifest", () => {
	it("records when fixtures were captured", () => {
		const manifest = JSON.parse(
			readFileSync(join(__dirname, "fixtures", "manifest.json"), "utf-8"),
		);
		assert.ok(
			typeof manifest.recordedAt === "string" &&
				/^\d{4}-\d{2}-\d{2}/.test(manifest.recordedAt),
			"manifest.recordedAt must be an ISO date documenting fixture recency",
		);
	});

	it("records documentation-derived fixture provenance until live capture succeeds", () => {
		const manifest = JSON.parse(
			readFileSync(join(__dirname, "fixtures", "manifest.json"), "utf-8"),
		) as {
			documentationDerivedFixtures?: string[];
			liveCaptureStatus?: string;
		};
		const allowedDocumentationDerivedFixtures = [
			"access-policies-get",
			"access-policies-list",
			"egress-allowlist-get",
			"egress-allowlist-list",
			"api-keys-rotate",
			"analytics-a2a-group",
			"analytics-cache-summary",
			"analytics-mcp-group",
			"analytics-providers-group",
			"analytics-workspaces-group",
			"audit-logs-list",
			"collections-get",
			"collections-list",
			"deployments-list",
			"mcp-integrations-list",
			"organisation-data-plane-enforcement-get",
			"organisation-log-export-enforcement-get",
			"organisation-metadata-schema-enforcement-get",
			"organisation-settings-get",
			"organisation-user-api-key-enforcement-get",
			"organisation-scim-settings-get",
			"organisation-scim-mappings-list",
			"organisation-auth-domains-list",
			"organisation-auth-settings-get",
			"organisation-jwt-settings-get",
			"organisation-data-plane-security-get",
			"organisation-encryption-settings-get",
			"organisation-security-permissions-get",
			"rate-limits-list",
			"secret-references-create",
			"secret-references-get",
			"secret-references-list",
			"usage-limit-entities-list",
			"usage-limits-list",
		];
		for (const fixtureName of manifest.documentationDerivedFixtures ?? []) {
			assert.ok(
				allowedDocumentationDerivedFixtures.includes(fixtureName),
				`unexpected documentation-derived fixture: ${fixtureName}`,
			);
		}
		if ((manifest.documentationDerivedFixtures?.length ?? 0) > 0) {
			assert.ok(
				manifest.liveCaptureStatus?.includes("403"),
				"blocked documentation-derived fixtures must record the live-capture status",
			);
		}
	});

	it("generates liveCaptureStatus from the documentation-derived list", () => {
		const manifest = JSON.parse(
			readFileSync(join(__dirname, "fixtures", "manifest.json"), "utf-8"),
		) as {
			documentationDerivedFixtures?: string[];
			liveCaptureStatus?: string;
		};
		const derived = manifest.documentationDerivedFixtures ?? [];
		assert.equal(
			manifest.liveCaptureStatus,
			derived.length === 0 ? undefined : buildLiveCaptureStatus(derived),
		);

		const withoutJwt = buildLiveCaptureStatus([
			"organisation-auth-settings-get",
			"organisation-scim-settings-get",
		]);
		assert.match(withoutJwt, /The organisation-auth-settings-get fixture is /);
		assert.ok(!withoutJwt.includes("organisation-jwt-settings"));

		const withoutAuditLogs = buildLiveCaptureStatus(
			derived.filter((name) => name !== "audit-logs-list"),
		);
		assert.ok(!withoutAuditLogs.includes("audit-logs-list"));
		assert.ok(withoutAuditLogs.includes("403"));

		const oneAnalytics = buildLiveCaptureStatus(["analytics-cache-summary"]);
		assert.match(
			oneAnalytics,
			/while analytics-cache-summary fixture remains documentation-derived\./,
		);
		const twoAnalytics = buildLiveCaptureStatus([
			"analytics-cache-summary",
			"analytics-providers-group",
		]);
		assert.match(
			twoAnalytics,
			/while analytics-cache-summary and analytics-providers-group fixtures remain documentation-derived\./,
		);
	});

	it("records permission-blocked captures explicitly", () => {
		const manifest = JSON.parse(
			readFileSync(join(__dirname, "fixtures", "manifest.json"), "utf-8"),
		) as {
			captureOutcomes?: Record<
				string,
				{ status?: string; httpStatus?: number }
			>;
		};
		assert.deepEqual(manifest.captureOutcomes?.["users-list"], {
			status: "permission-blocked",
			httpStatus: 403,
			lastAttemptedAt: "2026-07-14",
		});
	});

	it("stays in sync with the fixtures on disk", () => {
		const manifest = JSON.parse(
			readFileSync(join(__dirname, "fixtures", "manifest.json"), "utf-8"),
		);
		const onDisk = readdirSync(FIXTURES_DIR)
			.filter((file) => file.endsWith(".json"))
			.map((file) => file.replace(/\.json$/, ""))
			.sort();
		const listed = [...manifest.fixtures].sort();
		assert.deepEqual(
			listed,
			onDisk,
			"manifest.fixtures must match the files in tests/fixtures/responses — re-run `npm run record:fixtures`",
		);
	});
});

describe("Fixture scrubbing", () => {
	it("leaves every live-capture fixture unchanged", () => {
		const manifest = JSON.parse(
			readFileSync(join(__dirname, "fixtures", "manifest.json"), "utf-8"),
		) as { fixtures: string[]; documentationDerivedFixtures: string[] };
		const live = manifest.fixtures.filter(
			(name) => !manifest.documentationDerivedFixtures.includes(name),
		);
		assert.ok(live.length > 0);
		for (const name of live) {
			const fixture = loadFixture(name);
			// A boolean assert, so a failure never prints the unscrubbed values.
			assert.ok(
				JSON.stringify(scrub(fixture)) === JSON.stringify(fixture),
				`${name} holds values that were not scrubbed`,
			);
		}
	});

	it("replaces values, keeps the shape and is idempotent", () => {
		const input = {
			id: "11111111-2222-3333-4444-555555555555",
			again: "11111111-2222-3333-4444-555555555555",
			name: "Example",
			slug: "pp-example-abc123",
			status: "active",
			created_at: "2026-01-01T00:00:00.000Z",
			total: 2,
			missing: null,
			email: "someone@somewhere.test",
			url: "https://somewhere.test/path",
			config: '{"cache":{"mode":"simple"},"note":"free words"}',
			metadata: { type: "custom-value" },
		};
		const output = scrub(input) as typeof input;

		assert.deepEqual(Object.keys(output), Object.keys(input));
		assert.equal(output.id, output.again);
		assert.match(output.id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
		assert.match(output.slug, /^pp-sample-/);
		assert.equal(output.status, "active");
		assert.equal(output.created_at, input.created_at);
		assert.equal(output.total, 2);
		assert.equal(output.missing, null);
		for (const key of ["id", "name", "slug", "email", "url"] as const) {
			assert.notEqual(output[key], input[key]);
		}
		assert.notEqual(output.metadata.type, input.metadata.type);
		const config = JSON.parse(output.config);
		assert.equal(config.cache.mode, "simple");
		assert.notEqual(config.note, "free words");
		assert.deepEqual(scrub(output), output);
	});
});
