import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ConfigsService } from "../src/services/configs.service.js";
import { GuardrailsService } from "../src/services/guardrails.service.js";
import { IntegrationsService } from "../src/services/integrations.service.js";
import { KeysService } from "../src/services/keys.service.js";
import { SecretReferencesService } from "../src/services/secret-references.service.js";
import { registerConfigsTools } from "../src/tools/configs.tools.js";
import { registerGuardrailsTools } from "../src/tools/guardrails.tools.js";
import { registerIntegrationsTools } from "../src/tools/integrations.tools.js";
import { registerKeysTools } from "../src/tools/keys.tools.js";
import { registerSecretReferencesTools } from "../src/tools/secret-references.tools.js";
import {
	parseToolResult,
	registerToolCallbacks,
} from "./helpers/tool-registry.js";

const BASE_URL = "https://api.example.com/v1";
const MASK = "[REDACTED]";

type ToolResult = {
	content?: Array<{ text?: string }>;
	structuredContent?: Record<string, unknown>;
};

let originalFetch: typeof globalThis.fetch;
let upstream: unknown = {};

beforeEach(() => {
	originalFetch = globalThis.fetch;
	globalThis.fetch = (async () =>
		Response.json(upstream)) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
});

function tool(
	name: string,
	register: (server: never, base: string) => void,
): (params: unknown) => Promise<ToolResult> {
	const callback = registerToolCallbacks((server) =>
		register(server as never, BASE_URL),
	).get(name);
	assert.ok(callback, `expected ${name} to be registered`);
	return callback as (params: unknown) => Promise<ToolResult>;
}

const guardrailTool = (name: string) =>
	tool(name, (server, base) =>
		registerGuardrailsTools(server, {
			guardrails: new GuardrailsService("test-key", base),
		} as never),
	);
const configTool = (name: string) =>
	tool(name, (server, base) =>
		registerConfigsTools(server, {
			configs: new ConfigsService("test-key", base),
		} as never),
	);
const keyTool = (name: string) =>
	tool(name, (server, base) =>
		registerKeysTools(server, {
			keys: new KeysService("test-key", base),
		} as never),
	);

/** Asserts no secret appears anywhere in the result, in either channel. */
function assertNoSecrets(result: ToolResult, secrets: string[]): void {
	assert.ok(result.structuredContent, "expected structuredContent");
	const channels = [
		result.content?.[0]?.text ?? "",
		JSON.stringify(result.structuredContent),
		JSON.stringify(result),
	];
	for (const channel of channels) {
		for (const secret of secrets) {
			assert.ok(
				!channel.includes(secret),
				`${secret} leaked into the tool result`,
			);
		}
	}
	assert.deepEqual(
		parseToolResult(result),
		JSON.parse(JSON.stringify(result.structuredContent)),
		"text and structuredContent should carry the same payload",
	);
}

const GUARDRAIL_SECRETS = [
	"SECRET-WEBHOOK-AUTH",
	"SECRET-WEBHOOK-TRACE",
	"SECRET-CHECK-API-KEY",
	"SECRET-ACTION-KEY",
];

function guardrailResponse(): Record<string, unknown> {
	return {
		id: "g-1",
		name: "Webhook guard",
		slug: "guard_abc",
		status: "active",
		workspace_id: "ws-1",
		organisation_id: "org-1",
		created_at: "2026-12-01T00:00:00Z",
		last_updated_at: "2026-12-02T00:00:00Z",
		owner_id: "u-1",
		updated_by: "u-2",
		target: "llm",
		checks: [
			{
				id: "default.webhook",
				name: "Webhook",
				is_enabled: true,
				parameters: {
					webhookURL: "https://hooks.example.com/check",
					timeout: 3000,
					headers: {
						Authorization: "Bearer SECRET-WEBHOOK-AUTH",
						"X-Trace": "SECRET-WEBHOOK-TRACE",
					},
					api_key: "SECRET-CHECK-API-KEY",
				},
			},
			{ id: "default.wordCount", parameters: { minWords: 1, maxWords: 50 } },
		],
		actions: {
			deny: true,
			message: "blocked",
			on_fail: { metadata: { api_key: "SECRET-ACTION-KEY", team: "ml" } },
		},
	};
}

describe("get_guardrail masks credentials in checks and actions", () => {
	it("masks webhook headers and credential-named parameters", async () => {
		upstream = guardrailResponse();
		const result = await guardrailTool("get_guardrail")({
			guardrail_id: "guard_abc",
		});

		assertNoSecrets(result, GUARDRAIL_SECRETS);
		const body = parseToolResult(result) as {
			checks: Array<{ parameters: Record<string, unknown> }>;
			actions: Record<string, unknown>;
		};
		assert.deepEqual(body.checks[0]?.parameters, {
			webhookURL: "https://hooks.example.com/check",
			timeout: 3000,
			headers: { Authorization: MASK, "X-Trace": MASK },
			api_key: MASK,
		});
		assert.deepEqual(body.checks[1], {
			id: "default.wordCount",
			parameters: { minWords: 1, maxWords: 50 },
		});
		assert.deepEqual(body.actions, {
			deny: true,
			message: "blocked",
			on_fail: { metadata: { api_key: MASK, team: "ml" } },
		});
	});

	it("leaves every non-credential field unchanged", async () => {
		upstream = guardrailResponse();
		const body = parseToolResult(
			await guardrailTool("get_guardrail")({ guardrail_id: "guard_abc" }),
		);
		assert.equal(body.id, "g-1");
		assert.equal(body.name, "Webhook guard");
		assert.equal(body.slug, "guard_abc");
		assert.equal(body.status, "active");
		assert.equal(body.workspace_id, "ws-1");
		assert.equal(body.organisation_id, "org-1");
		assert.equal(body.created_at, "2026-12-01T00:00:00Z");
		assert.equal(body.target, "llm");
	});
});

describe("list_guardrails leaks no check parameters", () => {
	it("returns only summary fields even when checks are present upstream", async () => {
		upstream = { total: 1, data: [guardrailResponse()] };
		const result = await guardrailTool("list_guardrails")({});
		assertNoSecrets(result, GUARDRAIL_SECRETS);
		const body = parseToolResult(result) as {
			guardrails: Array<Record<string, unknown>>;
		};
		assert.equal(body.guardrails[0]?.slug, "guard_abc");
		assert.equal("checks" in (body.guardrails[0] ?? {}), false);
	});
});

const CONFIG_SECRETS = [
	"SECRET-TARGET-KEY",
	"SECRET-CUSTOM-HEADER",
	"SECRET-OVERRIDE-KEY",
	"SECRET-AWS-ACCESS",
];

function versionConfig(): Record<string, unknown> {
	return {
		retry: { attempts: 3, on_status_codes: [429, 500] },
		cache: { mode: "simple", max_age: 60 },
		strategy: { mode: "fallback" },
		targets: [
			{
				provider: "openai",
				api_key: "SECRET-TARGET-KEY",
				custom_headers: { "x-gateway-auth": "SECRET-CUSTOM-HEADER" },
				override_params: { model: "gpt-4o", api_key: "SECRET-OVERRIDE-KEY" },
			},
			{
				virtual_key: "vk-bedrock",
				aws_access_key_id: "SECRET-AWS-ACCESS",
				weight: 0.5,
			},
		],
	};
}

describe("list_config_versions masks credentials in the config JSON", () => {
	it("masks target credentials in a string-encoded config", async () => {
		upstream = {
			object: "list",
			total: 1,
			data: [
				{
					version_id: "v-1",
					config: JSON.stringify(versionConfig()),
					created_at: "2026-12-01T00:00:00Z",
					updated_by: "u-1",
				},
			],
		};
		const result = await configTool("list_config_versions")({
			slug: "production",
		});

		assertNoSecrets(result, CONFIG_SECRETS);
		const body = parseToolResult(result) as {
			total: number;
			versions: Array<{
				version_id: string;
				created_at: string;
				updated_by: string;
				config: Record<string, unknown>;
			}>;
		};
		assert.equal(body.total, 1);
		const [version] = body.versions;
		assert.equal(version?.version_id, "v-1");
		assert.equal(version?.created_at, "2026-12-01T00:00:00Z");
		assert.equal(version?.updated_by, "u-1");
		assert.deepEqual(version?.config, {
			retry: { attempts: 3, on_status_codes: [429, 500] },
			cache: { mode: "simple", max_age: 60 },
			strategy: { mode: "fallback" },
			targets: [
				{
					provider: "openai",
					api_key: MASK,
					custom_headers: { "x-gateway-auth": MASK },
					override_params: { model: "gpt-4o", api_key: MASK },
				},
				{ virtual_key: "vk-bedrock", aws_access_key_id: MASK, weight: 0.5 },
			],
		});
	});
});

describe("get_config and list_configs leak no config credentials", () => {
	it("get_config returns every setting with credentials masked", async () => {
		upstream = {
			id: "cfg-1",
			slug: "production",
			name: "Production",
			status: "active",
			config: JSON.stringify(versionConfig()),
		};
		const result = await configTool("get_config")({ slug: "production" });
		assertNoSecrets(result, CONFIG_SECRETS);
		const body = parseToolResult(result) as {
			config: { targets: unknown[]; retry: unknown };
		};
		assert.deepEqual(body.config.targets, [
			{
				provider: "openai",
				api_key: MASK,
				custom_headers: { "x-gateway-auth": MASK },
				override_params: { model: "gpt-4o", api_key: MASK },
			},
			{ virtual_key: "vk-bedrock", aws_access_key_id: MASK, weight: 0.5 },
		]);
		assert.deepEqual(body.config.retry, {
			attempts: 3,
			on_status_codes: [429, 500],
		});
	});

	it("list_configs returns only summary fields", async () => {
		upstream = {
			total: 1,
			data: [
				{
					id: "cfg-1",
					slug: "production",
					name: "Production",
					status: "active",
					config: JSON.stringify(versionConfig()),
				},
			],
		};
		const result = await configTool("list_configs")({});
		assertNoSecrets(result, CONFIG_SECRETS);
	});
});

describe("virtual keys mask credentials in model_config", () => {
	const VK_SECRETS = ["SECRET-VK-AWS", "SECRET-VK-API-KEY"];
	const virtualKey = {
		name: "bedrock",
		slug: "vk-bedrock",
		status: "active",
		note: null,
		usage_limits: null,
		rate_limits: [],
		reset_usage: null,
		created_at: "2026-12-01T00:00:00Z",
		model_config: {
			awsRegion: "us-east-1",
			awsSecretAccessKey: "SECRET-VK-AWS",
			api_key: "SECRET-VK-API-KEY",
		},
		object: "virtual-key",
	};

	it("get_virtual_key masks model_config credentials only", async () => {
		upstream = virtualKey;
		const result = await keyTool("get_virtual_key")({ slug: "vk-bedrock" });
		assertNoSecrets(result, VK_SECRETS);
		const body = parseToolResult(result);
		assert.deepEqual(body.model_config, {
			awsRegion: "us-east-1",
			awsSecretAccessKey: MASK,
			api_key: MASK,
		});
		assert.equal(body.slug, "vk-bedrock");
		assert.equal(body.name, "bedrock");
	});

	it("list_virtual_keys masks model_config credentials only", async () => {
		upstream = { object: "list", total: 1, data: [virtualKey] };
		const result = await keyTool("list_virtual_keys")({});
		assertNoSecrets(result, VK_SECRETS);
		const body = parseToolResult(result) as {
			virtual_keys: Array<{ model_config: unknown }>;
		};
		assert.deepEqual(body.virtual_keys[0]?.model_config, {
			awsRegion: "us-east-1",
			awsSecretAccessKey: MASK,
			api_key: MASK,
		});
	});
});

describe("tools that already mask stay masked", () => {
	it("get_integration masks configuration credentials", async () => {
		upstream = {
			id: "i-1",
			name: "Azure",
			slug: "azure-prod",
			ai_provider_id: "azure-openai",
			status: "active",
			configurations: {
				resource_name: "my-resource",
				azure_entra_client_secret: "SECRET-INTEGRATION-SECRET",
				custom_headers: { "x-auth": "SECRET-INTEGRATION-HEADER" },
			},
		};
		const result = await tool("get_integration", (server, base) =>
			registerIntegrationsTools(server, {
				integrations: new IntegrationsService("test-key", base),
			} as never),
		)({ slug: "azure-prod" });
		assertNoSecrets(result, [
			"SECRET-INTEGRATION-SECRET",
			"SECRET-INTEGRATION-HEADER",
		]);
		assert.equal(
			(parseToolResult(result).configurations as Record<string, unknown>)
				.resource_name,
			"my-resource",
		);
	});

	it("get_secret_reference masks auth_config credentials", async () => {
		upstream = {
			id: "s-1",
			name: "AWS",
			slug: "aws-prod",
			manager_type: "aws_sm",
			status: "ACTIVE",
			auth_config: {
				aws_auth_type: "accessKey",
				aws_access_key_id: "SECRET-REF-ACCESS",
				aws_secret_access_key: "SECRET-REF-SECRET",
				aws_region: "us-east-1",
			},
		};
		const result = await tool("get_secret_reference", (server, base) =>
			registerSecretReferencesTools(server, {
				secretReferences: new SecretReferencesService("test-key", base),
			} as never),
		)({ id: "aws-prod" });
		assertNoSecrets(result, ["SECRET-REF-ACCESS", "SECRET-REF-SECRET"]);
		assert.equal(
			(parseToolResult(result).auth_config as Record<string, unknown>)
				.aws_region,
			"us-east-1",
		);
	});
});
