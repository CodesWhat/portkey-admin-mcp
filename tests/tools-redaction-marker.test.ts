import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	findRedactedMarkers,
	REDACTED,
} from "../src/lib/credential-redaction.js";
import { ConfigsService } from "../src/services/configs.service.js";
import { GuardrailsService } from "../src/services/guardrails.service.js";
import { IntegrationsService } from "../src/services/integrations.service.js";
import { SecretReferencesService } from "../src/services/secret-references.service.js";
import { registerConfigsTools } from "../src/tools/configs.tools.js";
import { registerGuardrailsTools } from "../src/tools/guardrails.tools.js";
import { registerIntegrationsTools } from "../src/tools/integrations.tools.js";
import { registerSecretReferencesTools } from "../src/tools/secret-references.tools.js";
import {
	parseToolResult,
	registerToolCallbacks,
} from "./helpers/tool-registry.js";

const BASE_URL = "https://api.example.com/v1";

type FetchCall = { method: string; url: string; body?: unknown };

let originalFetch: typeof globalThis.fetch;
let calls: FetchCall[] = [];
let getResponse: unknown = {};
let writeResponse: unknown = {};

beforeEach(() => {
	originalFetch = globalThis.fetch;
	calls = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		calls.push({
			method,
			url: String(input),
			body:
				init?.body === undefined ? undefined : JSON.parse(String(init.body)),
		});
		return Response.json(method === "GET" ? getResponse : writeResponse);
	}) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
});

function tool(
	name: string,
	register: (server: never) => void,
): (params: unknown) => Promise<unknown> {
	const callback = registerToolCallbacks((server) =>
		register(server as never),
	).get(name);
	assert.ok(callback, `expected ${name} to be registered`);
	return callback;
}

const guardrailTool = (name: string) =>
	tool(name, (server) =>
		registerGuardrailsTools(server, {
			guardrails: new GuardrailsService("test-key", BASE_URL),
		} as never),
	);
const configTool = (name: string) =>
	tool(name, (server) =>
		registerConfigsTools(server, {
			configs: new ConfigsService("test-key", BASE_URL),
		} as never),
	);
const integrationTool = (name: string) =>
	tool(name, (server) =>
		registerIntegrationsTools(server, {
			integrations: new IntegrationsService("test-key", BASE_URL),
		} as never),
	);
const secretReferenceTool = (name: string) =>
	tool(name, (server) =>
		registerSecretReferencesTools(server, {
			secretReferences: new SecretReferencesService("test-key", BASE_URL),
		} as never),
	);

describe("findRedactedMarkers", () => {
	it("returns the path of every value that is exactly the marker", () => {
		assert.deepEqual(
			findRedactedMarkers({
				name: "ok",
				checks: [
					{ id: "a", parameters: { headers: { Authorization: REDACTED } } },
					{ id: "b", parameters: { api_key: REDACTED, retries: 3 } },
				],
				actions: { on_fail: { metadata: { token: REDACTED } } },
			}),
			[
				"checks[0].parameters.headers.Authorization",
				"checks[1].parameters.api_key",
				"actions.on_fail.metadata.token",
			],
		);
	});

	it("quotes keys that are not plain identifiers and reports array values", () => {
		assert.deepEqual(
			findRedactedMarkers({ "x y": { "a.b": REDACTED }, list: [REDACTED] }),
			['["x y"]["a.b"]', "list[0]"],
		);
	});

	it("matches the marker exactly, not as a substring or a key", () => {
		assert.deepEqual(
			findRedactedMarkers({
				a: `${REDACTED} suffix`,
				b: `prefix ${REDACTED}`,
				c: "[redacted]",
				d: 1,
				e: null,
				f: true,
				[REDACTED]: "value",
			}),
			[],
		);
	});

	it("returns an empty list for a clean value and for non-objects", () => {
		assert.deepEqual(findRedactedMarkers(undefined), []);
		assert.deepEqual(findRedactedMarkers(null), []);
		assert.deepEqual(findRedactedMarkers({ a: [{ b: "real" }] }), []);
		assert.deepEqual(findRedactedMarkers("plain"), []);
	});
});

const MASKED_CHECKS = [
	{
		id: "default.webhook",
		parameters: {
			webhookURL: "https://hooks.example.com/check",
			headers: { Authorization: REDACTED, "X-Trace": "real-trace" },
			api_key: REDACTED,
		},
	},
];
const MARKER_PATHS = [
	"checks[0].parameters.headers.Authorization",
	"checks[0].parameters.api_key",
];

async function assertRejectedBeforeNetwork(
	run: () => Promise<unknown>,
	paths: string[],
): Promise<void> {
	await assert.rejects(run, (error: Error) => {
		assert.match(error.message, /\[REDACTED\]/);
		for (const path of paths) {
			assert.ok(
				error.message.includes(path),
				`expected the error to name ${path}: ${error.message}`,
			);
		}
		return true;
	});
	assert.deepEqual(calls, [], "no request should reach the network");
}

describe("guardrail writes reject the redaction marker", () => {
	it("update_guardrail makes no PUT and names every marker path", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				guardrailTool("update_guardrail")({
					guardrail_id: "guard_abc",
					checks: MASKED_CHECKS,
				}),
			MARKER_PATHS,
		);
	});

	it("update_guardrail rejects a marker in actions", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				guardrailTool("update_guardrail")({
					guardrail_id: "guard_abc",
					actions: { on_fail: { metadata: { api_key: REDACTED } } },
				}),
			["actions.on_fail.metadata.api_key"],
		);
	});

	it("update_guardrail dry_run reports the marker as an error and reads nothing", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				guardrailTool("update_guardrail")({
					guardrail_id: "guard_abc",
					checks: MASKED_CHECKS,
					dry_run: true,
				}),
			MARKER_PATHS,
		);
	});

	it("create_guardrail makes no POST", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				guardrailTool("create_guardrail")({
					name: "Webhook guard",
					checks: MASKED_CHECKS,
					actions: { deny: true },
				}),
			MARKER_PATHS,
		);
	});

	it("update_guardrail still sends real values and unrelated text", async () => {
		writeResponse = { id: "g-1", slug: "guard_abc", version_id: "v-2" };
		await guardrailTool("update_guardrail")({
			guardrail_id: "guard_abc",
			name: "About [REDACTED] values",
			checks: [
				{
					id: "default.webhook",
					parameters: { headers: { Authorization: "Bearer real" } },
				},
			],
		});
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.method, "PUT");
		assert.deepEqual(calls[0]?.body, {
			name: "About [REDACTED] values",
			checks: [
				{
					id: "default.webhook",
					parameters: { headers: { Authorization: "Bearer real" } },
				},
			],
		});
	});
});

describe("config writes reject the redaction marker", () => {
	const targets = [{ provider: "openai" }, { virtual_key: REDACTED }];

	it("update_config makes no request and names the target path", async () => {
		await assertRejectedBeforeNetwork(
			() => configTool("update_config")({ slug: "production", targets }),
			["targets[1].virtual_key"],
		);
	});

	it("update_config dry_run reports the marker as an error and reads nothing", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				configTool("update_config")({
					slug: "production",
					targets,
					dry_run: true,
				}),
			["targets[1].virtual_key"],
		);
	});

	it("create_config makes no POST", async () => {
		await assertRejectedBeforeNetwork(
			() => configTool("create_config")({ name: "New", targets }),
			["targets[1].virtual_key"],
		);
	});

	it("rejects a marker under a target key the schema does not define", async () => {
		const masked = [{ provider: "openai", api_key: REDACTED }];
		for (const run of [
			() => configTool("create_config")({ name: "New", targets: masked }),
			() =>
				configTool("update_config")({ slug: "production", targets: masked }),
			() =>
				configTool("update_config")({
					slug: "production",
					targets: masked,
					dry_run: true,
				}),
		]) {
			await assertRejectedBeforeNetwork(run, ["targets[0].api_key"]);
		}
	});

	it("sends only provider and virtual_key for each target", async () => {
		writeResponse = { id: "cfg-2", version_id: "v-1" };
		await configTool("create_config")({
			name: "New",
			targets: [
				{ provider: "openai", api_key: "real-key", weight: 1 },
				{ virtual_key: "vk-1" },
			],
		});
		const post = calls.find((call) => call.method === "POST");
		assert.ok(post, "create_config should POST");
		assert.deepEqual(
			(post.body as { config: { targets: unknown } }).config.targets,
			[{ provider: "openai" }, { virtual_key: "vk-1" }],
		);
	});

	it("update_config writes the stored credentials back, never the marker", async () => {
		getResponse = {
			id: "cfg-1",
			slug: "production",
			name: "Production",
			status: "active",
			config: JSON.stringify({
				cache: { mode: "simple" },
				targets: [{ provider: "openai", api_key: "stored-secret" }],
			}),
		};
		writeResponse = { success: true, version_id: "v-2" };
		await configTool("update_config")({
			slug: "production",
			cache_mode: "semantic",
		});
		const put = calls.find((call) => call.method === "PUT");
		assert.deepEqual(put?.body, {
			config: {
				cache: { mode: "semantic" },
				targets: [{ provider: "openai", api_key: "stored-secret" }],
			},
		});
		assert.ok(!JSON.stringify(put?.body).includes(REDACTED));
	});
});

describe("integration writes reject the redaction marker", () => {
	it("update_integration rejects a masked configuration and key", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				integrationTool("update_integration")({
					slug: "azure-prod",
					key: REDACTED,
					configurations: {
						resource_name: "my-resource",
						azure_entra_client_secret: REDACTED,
						custom_headers: { "x-auth": REDACTED },
					},
				}),
			[
				"key",
				"configurations.azure_entra_client_secret",
				"configurations.custom_headers.x-auth",
			],
		);
	});

	it("create_integration rejects a masked configuration", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				integrationTool("create_integration")({
					name: "Azure",
					ai_provider_id: "azure-openai",
					configurations: { custom_headers: { "x-auth": REDACTED } },
				}),
			["configurations.custom_headers.x-auth"],
		);
	});

	it("update_integration rejects a marker in a convenience credential field", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				integrationTool("update_integration")({
					slug: "bedrock",
					aws_secret_access_key: REDACTED,
				}),
			["aws_secret_access_key"],
		);
	});

	it("update_integration_models rejects a masked custom header", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				integrationTool("update_integration_models")({
					slug: "openai",
					models: [
						{
							slug: "gpt-4o",
							enabled: true,
							configurations: { custom_headers: { Authorization: REDACTED } },
						},
					],
				}),
			["models[0].configurations.custom_headers.Authorization"],
		);
	});

	it("list_integration_models masks custom header credentials", async () => {
		getResponse = {
			object: "list",
			total: 1,
			data: [
				{
					id: "m-1",
					slug: "gpt-4o",
					enabled: true,
					configurations: {
						custom_host: "https://llm.example.com",
						custom_headers: {
							Authorization: "Bearer sk-live-model-1",
							"X-Region": "us",
						},
					},
				},
			],
		};
		const result = JSON.stringify(
			await integrationTool("list_integration_models")({ slug: "openai" }),
		);
		assert.ok(!result.includes("sk-live-model-1"));
		assert.ok(result.includes("https://llm.example.com"));
		assert.ok(result.includes(REDACTED));
	});
});

describe("secret reference writes reject the redaction marker", () => {
	it("update_secret_reference rejects a masked auth_config", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				secretReferenceTool("update_secret_reference")({
					id: "aws-prod",
					auth_config: {
						aws_auth_type: "accessKey",
						aws_secret_access_key: REDACTED,
					},
				}),
			["auth_config.aws_secret_access_key"],
		);
	});

	it("create_secret_reference rejects a masked auth_config", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				secretReferenceTool("create_secret_reference")({
					name: "AWS",
					manager_type: "aws_sm",
					secret_path: "prod/openai",
					auth_config: {
						aws_auth_type: "accessKey",
						aws_access_key_id: "AKIAREAL",
						aws_secret_access_key: REDACTED,
						aws_region: "us-east-1",
					},
				}),
			["auth_config.aws_secret_access_key"],
		);
	});

	it("update_secret_reference still sends real values", async () => {
		writeResponse = {};
		const result = parseToolResult(
			await secretReferenceTool("update_secret_reference")({
				id: "aws-prod",
				auth_config: { aws_secret_access_key: "real-secret" },
			}),
		);
		assert.equal(result.success, true);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.method, "PUT");
	});
});
