/**
 * A failed write's error and log line must not repeat the credentials it sent,
 * masked values must not be written back, and create_virtual_key must refuse a
 * blank AWS credential. Drives a real createMcpServer through an in-memory
 * client. Every credential here is made up.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import {
	maskedSecrets,
	redactCredentials,
} from "../src/lib/credential-redaction.js";
import { createMcpServer } from "../src/lib/mcp-server.js";
import { configSecrets, schemaSecrets } from "../src/lib/secret-shapes.js";
import { scrubSentCredentials } from "../src/lib/sent-credentials.js";

const ORIGINAL_ENV = { ...process.env };

const MARKER = "[REDACTED]";

type Json = Record<string, unknown>;
type Call = { method: string; path: string; body?: Json };

let originalFetch: typeof globalThis.fetch;
let calls: Call[];
let writeFailure: string | undefined;
let networkFailure: string | undefined;
/** When set, a GET succeeds with this, so only the write after it fails. */
let storedRecord: Json | undefined;

beforeEach(() => {
	process.env.PORTKEY_API_KEY = "test-key-write-credential-cleanup";
	delete process.env.PORTKEY_TOOL_DOMAINS;
	originalFetch = globalThis.fetch;
	calls = [];
	writeFailure = undefined;
	networkFailure = undefined;
	storedRecord = undefined;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		const body =
			init?.body === undefined
				? undefined
				: (JSON.parse(String(init.body)) as Json);
		calls.push({ method, path: new URL(String(input)).pathname, body });
		if (networkFailure !== undefined) throw new TypeError(networkFailure);
		if (method === "GET" && storedRecord) return Response.json(storedRecord);
		if (writeFailure !== undefined) {
			return Response.json(
				{ error: { message: writeFailure } },
				{ status: 400 },
			);
		}
		return Response.json({
			id: "id-1",
			slug: "s",
			success: true,
			data: { slug: "vk-1" },
		});
	}) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
	process.env = { ...ORIGINAL_ENV };
});

async function callTool(
	name: string,
	args: Json,
): Promise<{ isError: boolean; text: string }> {
	const { server } = createMcpServer();
	const client = new Client({ name: "cleanup-test", version: "1.0.0" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		const result = (await client.callTool({ name, arguments: args })) as {
			isError?: boolean;
		};
		return {
			isError: result.isError === true,
			text: JSON.stringify(result),
		};
	} finally {
		await Promise.allSettled([client.close(), server.close()]);
	}
}

/** Runs `run` and returns everything it wrote to stderr, where logs go. */
async function capturingLogs(run: () => Promise<void>): Promise<string> {
	const original = process.stderr.write;
	let logged = "";
	process.stderr.write = ((chunk: string | Uint8Array) => {
		logged += String(chunk);
		return true;
	}) as typeof process.stderr.write;
	try {
		await run();
	} finally {
		process.stderr.write = original;
	}
	return logged;
}

async function failing(
	name: string,
	args: Json,
): Promise<{ text: string; logged: string }> {
	let text = "";
	const logged = await capturingLogs(async () => {
		const result = await callTool(name, args);
		assert.equal(result.isError, true, result.text);
		text = result.text;
	});
	const reads = storedRecord ? 1 : 0;
	assert.equal(calls.length, reads + 1, `${name} should send one write`);
	return { text, logged };
}

interface Write {
	label: string;
	tool: string;
	args: Json;
	/** Every credential in `args`. */
	secrets: string[];
	/** An upstream message with no credential, naming what `args` also holds. */
	ordinary: string;
}

const WRITES: Write[] = [
	{
		label: "create_integration",
		tool: "create_integration",
		args: {
			name: "team-llm",
			ai_provider_id: "bedrock",
			key: "made-up-int-key-101",
			aws_region: "us-east-1",
			aws_access_key_id: "made-up-int-id-102",
			aws_secret_access_key: "made-up-int-aws-103",
			custom_host: "https://u:made-up-int-host-104@llm.example.com/v1",
			configurations: {
				aws_external_id: "made-up-int-ext-105",
				aws_session_token: "made-up-int-sess-106",
				vertex_service_account_json: "made-up-int-sa-107",
				custom_headers: { "x-team": "made-up-int-hdr-108" },
				oauth_client_secret: "made-up-int-oauth-109",
			},
			secret_mappings: [
				{ target_field: "key", secret_reference_id: "ref-plain-1" },
			],
			pricing_adjustments: { multiplier: { request_token: 0.75 } },
		},
		secrets: [
			"made-up-int-key-101",
			"made-up-int-id-102",
			"made-up-int-aws-103",
			"made-up-int-host-104",
			"made-up-int-ext-105",
			"made-up-int-sess-106",
			"made-up-int-sa-107",
			"made-up-int-hdr-108",
			"made-up-int-oauth-109",
		],
		ordinary:
			"team-llm in us-east-1 cannot map key from ref-plain-1 at 0.75 pricing",
	},
	{
		label: "update_integration",
		tool: "update_integration",
		args: {
			slug: "team-llm",
			key: "made-up-upd-key-111",
			configurations: {
				azure_entra_client_secret: "made-up-upd-entra-112",
				aws_external_id: "made-up-upd-ext-113",
			},
			pricing_adjustments: { multiplier: { response_token: 0.85 } },
		},
		secrets: [
			"made-up-upd-key-111",
			"made-up-upd-entra-112",
			"made-up-upd-ext-113",
		],
		ordinary: "integration team-llm rejected a 0.85 multiplier",
	},
	{
		label: "update_integration_models",
		tool: "update_integration_models",
		args: {
			slug: "team-llm",
			models: [
				{
					slug: "gpt-plain",
					enabled: true,
					configurations: {
						custom_headers: { "x-team": "made-up-mod-hdr-121" },
						custom_host: "https://u:made-up-mod-host-122@llm.example.com/v1",
					},
					pricing_config: {
						type: "static",
						pay_as_you_go: { request_token: { price: 0.25 } },
					},
				},
			],
		},
		secrets: ["made-up-mod-hdr-121", "made-up-mod-host-122"],
		ordinary: "model gpt-plain cannot be priced at 0.25",
	},
	{
		label: "create_secret_reference",
		tool: "create_secret_reference",
		args: {
			name: "llm-ref",
			manager_type: "aws_sm",
			auth_config: {
				aws_auth_type: "accessKey",
				aws_access_key_id: "made-up-ref-id-131",
				aws_secret_access_key: "made-up-ref-aws-132",
				aws_region: "us-east-1",
			},
			secret_path: "team/llm/provider",
			secret_key: "api-field",
		},
		secrets: ["made-up-ref-id-131", "made-up-ref-aws-132"],
		ordinary: "no api-field at team/llm/provider in us-east-1 for accessKey",
	},
	{
		label: "create_secret_reference, external ID",
		tool: "create_secret_reference",
		args: {
			name: "llm-ref",
			manager_type: "aws_sm",
			auth_config: {
				aws_auth_type: "assumedRole",
				aws_role_arn: "arn:aws:iam::1:role/plain",
				aws_external_id: "made-up-ref-ext-133",
				aws_region: "us-east-1",
			},
			secret_path: "team/llm/provider",
		},
		secrets: ["made-up-ref-ext-133"],
		ordinary: "cannot assume arn:aws:iam::1:role/plain for team/llm/provider",
	},
	{
		label: "update_secret_reference",
		tool: "update_secret_reference",
		args: {
			id: "ref-plain-1",
			auth_config: {
				vault_auth_type: "approle",
				vault_addr: "https://u:made-up-ref-url-134@vault.example.com",
				vault_role_id: "plain-role-id",
				vault_secret_id: "made-up-ref-vault-135",
			},
			secret_path: "team/llm/provider",
		},
		secrets: ["made-up-ref-url-134", "made-up-ref-vault-135"],
		ordinary: "approle plain-role-id cannot read team/llm/provider",
	},
	{
		label: "create_guardrail",
		tool: "create_guardrail",
		args: {
			name: "hook",
			workspace_id: "ws-plain",
			checks: [
				{
					id: "default.webhook",
					parameters: {
						webhookURL:
							"https://u:made-up-grd-url-141@hook.example.com/check?api-key=made-up-grd-query-142",
						headers: { Authorization: "Bearer made-up-grd-hdr-143" },
						apiKey: "made-up-grd-key-144",
					},
				},
			],
			actions: { deny: true },
		},
		secrets: [
			"made-up-grd-url-141",
			"made-up-grd-query-142",
			"made-up-grd-hdr-143",
			"made-up-grd-key-144",
		],
		ordinary: "check default.webhook is not allowed in ws-plain",
	},
	{
		label: "update_guardrail",
		tool: "update_guardrail",
		args: {
			guardrail_id: "guard_plain",
			checks: [
				{
					id: "default.webhook",
					parameters: { headers: { "x-team": "made-up-grd-hdr-145" } },
				},
			],
		},
		secrets: ["made-up-grd-hdr-145"],
		ordinary: "guard_plain check default.webhook timed out",
	},
	{
		label: "create_mcp_integration",
		tool: "create_mcp_integration",
		args: {
			name: "tools-mcp",
			url: "https://u:made-up-mcp-url-151@mcp.example.com/sse?api-key=made-up-mcp-query-152",
			auth_type: "headers",
			transport: "sse",
			custom_headers: { "x-team": "made-up-mcp-hdr-153" },
			configurations: { client_secret: "made-up-mcp-oauth-154" },
			secret_mappings: [
				{
					target_field: "configurations.oauth_metadata",
					secret_reference_id: "ref-plain-1",
				},
			],
		},
		secrets: [
			"made-up-mcp-url-151",
			"made-up-mcp-query-152",
			"made-up-mcp-hdr-153",
			"made-up-mcp-oauth-154",
		],
		ordinary:
			"tools-mcp cannot resolve configurations.oauth_metadata from ref-plain-1",
	},
	{
		label: "update_mcp_integration",
		tool: "update_mcp_integration",
		args: {
			id: "mcp-plain",
			custom_headers: { "x-team": "made-up-mcp-hdr-155" },
		},
		secrets: ["made-up-mcp-hdr-155"],
		ordinary: "integration mcp-plain is archived",
	},
	{
		label: "insert_log",
		tool: "insert_log",
		args: {
			request_url:
				"https://u:made-up-log-url-161@llm.example.com/v1?api-key=made-up-log-query-162",
			request_provider: "openai",
			request_headers: {
				authorization: "Bearer made-up-log-auth-163",
				"x-portkey-virtual-key": "made-up-log-vk-164",
				"x-portkey-config": '{"api_key":"made-up-log-config-165"}',
				"x-portkey-provider": "openai",
				"content-type": "application/json",
			},
			response_headers: { "set-cookie": "made-up-log-cookie-166" },
		},
		secrets: [
			"made-up-log-url-161",
			"made-up-log-query-162",
			"made-up-log-auth-163",
			"made-up-log-vk-164",
			"made-up-log-config-165",
			"made-up-log-cookie-166",
		],
		ordinary: "openai is not a configured integration for application/json",
	},
	{
		label: "insert_log, a custom host header",
		tool: "insert_log",
		args: {
			request_headers: {
				"X-Portkey-Custom-Host":
					"made-up-log-user-168:made-up-log-pass-169@llm.example.com:8080",
			},
		},
		secrets: ["made-up-log-user-168", "made-up-log-pass-169"],
		ordinary: "cannot reach llm.example.com:8080",
	},
	{
		label: "insert_log, a custom host header that joins two hosts",
		tool: "insert_log",
		args: {
			request_headers: {
				"x-portkey-custom-host":
					"made-up-log-user-186:made-up-log-pass-187@a.example.com, made-up-log-user-188:made-up-log-pass-189@b.example.com",
			},
		},
		secrets: [
			"made-up-log-user-186",
			"made-up-log-pass-187",
			"made-up-log-user-188",
			"made-up-log-pass-189",
		],
		ordinary: "cannot reach a.example.com or b.example.com",
	},
	{
		label: "insert_log, a config ID header",
		tool: "insert_log",
		args: {
			request_headers: {
				"x-portkey-config": "pc-plain-123",
				"x-api-key": "made-up-log-key-167",
			},
		},
		secrets: ["made-up-log-key-167"],
		ordinary: "config pc-plain-123 does not exist",
	},
	{
		label: "insert_log, bodies",
		tool: "insert_log",
		args: {
			request_body: {
				api_key: "made-up-log-body-168",
				tools: [{ type: "mcp", authorization: "made-up-log-tool-169" }],
				response_format: {
					type: "json_schema",
					json_schema: { properties: { password: { type: "string" } } },
				},
			},
			response_body: { client_secret: "made-up-log-resp-170" },
		},
		secrets: [
			"made-up-log-body-168",
			"made-up-log-tool-169",
			"made-up-log-resp-170",
		],
		ordinary: "json_schema wants a string",
	},
	{
		label: "run_prompt_completion",
		tool: "run_prompt_completion",
		args: {
			prompt_id: "p1",
			variables: { password: "made-up-run-var-171", topic: "billing" },
			metadata: { client_id: "c", app: "sample-app", env: "dev" },
			hyperparameters: {
				tools: [
					{
						type: "mcp",
						server_url: "https://u:made-up-run-url-172@mcp.example.com/sse",
						authorization: "made-up-run-auth-173",
					},
				],
				extra_headers: { "x-team": "made-up-run-hdr-174" },
				response_format: {
					type: "json_schema",
					json_schema: { properties: { password: { type: "string" } } },
				},
			},
		},
		secrets: [
			"made-up-run-var-171",
			"made-up-run-url-172",
			"made-up-run-auth-173",
			"made-up-run-hdr-174",
		],
		ordinary: "expected a string for billing in json_schema",
	},
	{
		label: "render_prompt",
		tool: "render_prompt",
		args: {
			prompt_id: "p1",
			variables: { api_key: "made-up-render-var-175", topic: "billing" },
			hyperparameters: {
				functions: [{ name: "f", api_key: "made-up-render-fn-176" }],
			},
		},
		secrets: ["made-up-render-var-175", "made-up-render-fn-176"],
		ordinary: "prompt p1 has no variable billing",
	},
	{
		label: "create_prompt",
		tool: "create_prompt",
		args: {
			name: "n",
			collection_id: "c",
			string: "hi",
			model: "m",
			virtual_key: "vk-plain",
			parameters: { api_key: "made-up-prompt-param-177", max_tokens: 4096 },
			template_metadata: { password: "made-up-prompt-meta-178" },
		},
		secrets: ["made-up-prompt-param-177", "made-up-prompt-meta-178"],
		ordinary: "vk-plain cannot serve m with 4096 output",
	},
	{
		label: "update_prompt",
		tool: "update_prompt",
		args: {
			prompt_id: "p1",
			parameters: { api_key: "made-up-prompt-param-179" },
		},
		secrets: ["made-up-prompt-param-179"],
		ordinary: "prompt p1 is locked",
	},
	{
		label: "create_feedback",
		tool: "create_feedback",
		args: {
			trace_id: "trace-plain",
			value: 1,
			metadata: { api_key: "made-up-fb-182", source: "review" },
		},
		secrets: ["made-up-fb-182"],
		ordinary: "trace trace-plain from review is unknown",
	},
	{
		label: "update_feedback",
		tool: "update_feedback",
		args: { id: "fb-1", metadata: { password: "made-up-fb-183" } },
		secrets: ["made-up-fb-183"],
		ordinary: "feedback fb-1 is unknown",
	},
	{
		label: "create_log_export",
		tool: "create_log_export",
		args: {
			workspace_id: "ws-plain",
			time_min: "2026-01-01",
			time_max: "2026-01-31",
			requested_fields: ["id"],
			prompt_token_min: 4096,
			metadata: { api_key: "made-up-exp-184" },
		},
		secrets: ["made-up-exp-184"],
		ordinary: "ws-plain may not export 4096",
	},
	{
		label: "update_log_export",
		tool: "update_log_export",
		args: {
			export_id: "exp-1",
			metadata: { api_key: "made-up-exp-185" },
		},
		secrets: ["made-up-exp-185"],
		ordinary: "export exp-1 is already running",
	},
	{
		label: "create_api_key",
		tool: "create_api_key",
		args: {
			type: "organisation",
			sub_type: "service",
			name: "ci",
			scopes: ["logs.write"],
			default_metadata: { api_key: "made-up-akey-181", team: "platform" },
		},
		secrets: ["made-up-akey-181"],
		ordinary: "platform may not hold logs.write",
	},
	{
		label: "invite_user",
		tool: "invite_user",
		args: {
			email: "person@example.com",
			role: "member",
			workspaces: [{ id: "ws-plain", role: "member" }],
			workspace_api_key_details: {
				scopes: ["logs.write"],
				metadata: { api_key: "made-up-invite-191" },
			},
		},
		secrets: ["made-up-invite-191"],
		ordinary: "person@example.com is already a member of ws-plain",
	},
	{
		label: "register_deployment",
		tool: "register_deployment",
		args: {
			name: "edge",
			gateway_base_url: "https://u:made-up-dep-url-201@gw.example.com",
			deployment_config: { redis: { password: "made-up-dep-redis-202" } },
		},
		secrets: ["made-up-dep-url-201", "made-up-dep-redis-202"],
		ordinary: "a deployment named edge already exists",
	},
	{
		label: "update_deployment",
		tool: "update_deployment",
		args: {
			id: "dep-plain",
			mcp_gateway_base_url:
				"https://gw.example.com/mcp?api-key=made-up-dep-query-203",
			deployment_config: { client_secret: "made-up-dep-cfg-204" },
		},
		secrets: ["made-up-dep-query-203", "made-up-dep-cfg-204"],
		ordinary: "deployment dep-plain is archived",
	},
	{
		label: "update_organisation_settings",
		tool: "update_organisation_settings",
		args: {
			name: "Plain Org",
			dashboard_gateway_url:
				"https://u:made-up-org-url-205@gw.example.com/dashboard",
		},
		secrets: ["made-up-org-url-205"],
		ordinary: "Plain Org can't set a dashboard URL on this plan",
	},
	{
		label: "update_organisation_auth_settings",
		tool: "update_organisation_auth_settings",
		args: {
			sso_settings: {
				type: "oidc",
				client_id: "plain-client-id",
				client_secret: "made-up-sso-secret-206",
				jwks: {
					keys: [
						{
							kty: "RSA",
							kid: "plain-kid",
							d: "made-up-sso-d-207",
							p: "made-up-sso-p-208",
							oth: [{ r: "made-up-sso-oth-209" }],
						},
					],
				},
			},
		},
		secrets: [
			"made-up-sso-secret-206",
			"made-up-sso-d-207",
			"made-up-sso-p-208",
			"made-up-sso-oth-209",
		],
		ordinary: "client plain-client-id has no RSA key plain-kid",
	},
	{
		label: "update_jwt_auth_settings",
		tool: "update_jwt_auth_settings",
		args: {
			jwks_url:
				"https://u:made-up-jwt-url-210@id.example.com/jwks.json?key=made-up-jwt-query-211",
		},
		secrets: ["made-up-jwt-url-210", "made-up-jwt-query-211"],
		ordinary: "id.example.com returned no RS256 key",
	},
];

function assertNoSecrets(text: string, secrets: string[], where: string): void {
	for (const secret of secrets) {
		assert.ok(!text.includes(secret), `${secret} in ${where}: ${text}`);
	}
}

describe("a failed write keeps what it sent out of the error and log", () => {
	for (const { label, tool, args, secrets, ordinary } of WRITES) {
		it(`${label}: upstream error`, async () => {
			writeFailure = `rejected ${secrets.join(" and ")}; ${ordinary}`;

			const { text, logged } = await failing(tool, args);

			assert.match(logged, /HTTP request failed/);
			assertNoSecrets(text, secrets, "the error");
			assertNoSecrets(logged, secrets, "the log");
			assert.ok(text.includes(ordinary), text);
			assert.ok(logged.includes(ordinary), logged);
		});

		it(`${label}: network error`, async () => {
			networkFailure = `socket closed after ${secrets.join(" and ")}`;

			const { text, logged } = await failing(tool, args);

			assert.match(logged, /HTTP request error/);
			assertNoSecrets(text, secrets, "the error");
			assertNoSecrets(logged, secrets, "the log");
		});

		it(`${label}: an ordinary error is unchanged`, async () => {
			writeFailure = ordinary;

			const { text, logged } = await failing(tool, args);

			assert.ok(text.includes(ordinary), text);
			assert.ok(logged.includes(ordinary), logged);
			assert.ok(!text.includes(MARKER), text);
		});
	}
});

// Upstream text is also pattern-scrubbed, which stops a value at `&` or `;`.
// A name inside the value after a harmless one is only seen by the last pattern
// pass, so the sent secrets have to be removed before it, or the rest of one
// stays.
describe("a secret holding & and ; is removed whole", () => {
	const secret = "made-up-cut&q7;zx9";

	for (const [tool, args] of [
		[
			"update_deployment",
			{ id: "dep-plain", deployment_config: { client_secret: secret } },
		],
		[
			"update_organisation_auth_settings",
			{ sso_settings: { type: "oidc", client_secret: secret } },
		],
		["update_feedback", { id: "fb-1", metadata: { client_secret: secret } }],
	] as Array<[string, Json]>) {
		it(tool, async () => {
			writeFailure = `rejected detail:client_secret=${secret} for this record`;

			const { text, logged } = await failing(tool, args);

			for (const [where, output] of [
				["the error", text],
				["the log", logged],
			] as const) {
				assert.ok(!output.includes("q7"), `${where}: ${output}`);
				assert.ok(!output.includes("zx9"), `${where}: ${output}`);
				assert.ok(output.includes("for this record"), `${where}: ${output}`);
			}
		});
	}
});

// ===== Values that only look like credentials =====

const HINT = /Send the real value, or leave the field out\./;

/**
 * A model's output tokens, the way `logprobs` and vLLM's ID lists hold them.
 * One entry in each shape, so 1,100 stay under the server's argument limit.
 */
function tokenBody(words: string[], ids: number[]): Json {
	return {
		choices: [
			{
				logprobs: {
					content: words.map((word) => ({ token: word, logprob: -0.5 })),
				},
				token_ids: ids,
			},
			{
				logprobs: {
					content: [{ logprob: -0.5, top_logprobs: [{ token: words.at(-1) }] }],
				},
				top_logprobs: [{ token: words[0] }],
			},
		],
		prompt_token_ids: ids,
	};
}

/** Credential-named properties, with `secret` as one's default. */
function schema(secret: string): Json {
	return {
		type: "object",
		properties: {
			password: { type: "string", description: "object", default: secret },
			access_token: { type: "object", description: "expected" },
		},
	};
}

const SCHEMA_ERROR = "answer field expected string, got object";

function typed(of: Json): Json {
	return { type: "json_schema", schema: of };
}

/** A credential-named property with a secret everywhere a value can sit. */
function loaded(): Json {
	return {
		type: "object",
		properties: {
			password: {
				type: "string",
				const: "made-up-const-241",
				examples: ["made-up-example-242"],
				value: "made-up-unknown-243",
				"x-samples": ["made-up-extension-244"],
			},
			api_key: ["made-up-not-a-schema-245"],
		},
	};
}

const LOADED_SECRETS = [
	"made-up-const-241",
	"made-up-example-242",
	"made-up-unknown-243",
	"made-up-extension-244",
	"made-up-not-a-schema-245",
];

/** A failure whose upstream text holds no credential reaches both as sent. */
async function assertReadable(
	tool: string,
	args: Json,
	message: string,
): Promise<void> {
	writeFailure = message;
	const { text, logged } = await failing(tool, args);
	assert.ok(text.includes(message), text);
	assert.ok(logged.includes(message), logged);
}

/** As `assertReadable`, after `secret` is taken out of the echo. */
async function assertRemoved(
	tool: string,
	args: Json,
	secrets: string[],
	ordinary: string,
): Promise<void> {
	writeFailure = `rejected ${secrets.join(" and ")}; ${ordinary}`;
	const { text, logged } = await failing(tool, args);
	assertNoSecrets(text, secrets, "the error");
	assertNoSecrets(logged, secrets, "the log");
	assert.ok(text.includes(ordinary), text);
	assert.ok(logged.includes(ordinary), logged);
}

describe("insert_log leaves the model's output tokens readable", () => {
	const message = "The request is missing a trace id.";

	it("a few tokens", async () => {
		const words = ["The", " request", " is", " missing", " a", " trace", " id"];

		await assertReadable(
			"insert_log",
			{
				request_body: tokenBody(words, [101, 102]),
				response_body: tokenBody(words, [103, 104]),
			},
			message,
		);
	});

	it("over a thousand distinct tokens", async () => {
		const words = Array.from({ length: 1100 }, (_, i) => `word${i} `);
		const ids = Array.from({ length: 1100 }, (_, i) => 10_000 + i);

		await assertReadable(
			"insert_log",
			{ response_body: tokenBody(words, ids) },
			`${message} word7 at 10007`,
		);
	});

	it("still removes a credential beside them", async () => {
		await assertRemoved(
			"insert_log",
			{
				request_body: { api_key: "made-up-beside-231" },
				response_body: tokenBody(["The"], [1]),
			},
			["made-up-beside-231"],
			message,
		);
	});
});

const SCHEMA_WRITES: Array<
	[label: string, tool: string, args: (secret: string) => Json]
> = [
	[
		"a prompt's response_format",
		"update_prompt",
		(secret) => ({
			prompt_id: "p1",
			parameters: {
				response_format: {
					type: "json_schema",
					json_schema: { name: "answer", schema: schema(secret) },
				},
			},
		}),
	],
	[
		"a new guardrail's jsonSchema check",
		"create_guardrail",
		(secret) => ({
			name: "hook",
			checks: [
				{ id: "default.jsonSchema", parameters: { schema: schema(secret) } },
			],
			actions: { deny: true },
		}),
	],
	[
		"an updated guardrail's jsonSchema check",
		"update_guardrail",
		(secret) => ({
			guardrail_id: "guard_plain",
			checks: [
				{
					id: "default.jsonSchema",
					parameters: { jsonSchema: schema(secret) },
				},
			],
		}),
	],
	[
		"a logged response_format",
		"insert_log",
		(secret) => ({
			request_body: {
				response_format: {
					type: "json_schema",
					json_schema: { name: "answer", schema: schema(secret) },
				},
			},
		}),
	],
	[
		"a logged text.format.schema",
		"insert_log",
		(secret) => ({
			request_body: {
				text: { format: { type: "json_schema", schema: schema(secret) } },
			},
			response_body: {
				text: { format: { type: "json_schema", schema: schema(secret) } },
			},
		}),
	],
	...(
		[
			["output_format.schema", (s) => ({ output_format: typed(s) })],
			[
				"output_config.format.schema",
				(s) => ({ output_config: { format: typed(s) } }),
			],
			[
				"generationConfig.responseSchema",
				(s) => ({ generationConfig: { responseSchema: s } }),
			],
			[
				"generationConfig.responseJsonSchema",
				(s) => ({ generationConfig: { responseJsonSchema: s } }),
			],
			["guided_json", (s) => ({ guided_json: s })],
			["structured_outputs.json", (s) => ({ structured_outputs: { json: s } })],
			[
				"generationConfig.responseFormat.text.schema",
				(s) => ({
					generationConfig: { responseFormat: { text: { schema: s } } },
				}),
			],
			[
				"response.text.format.schema",
				(s) => ({
					type: "response.completed",
					response: { text: { format: typed(s) } },
				}),
			],
		] as Array<[string, (schema: Json) => Json]>
	).map(([path, body]): (typeof SCHEMA_WRITES)[number] => [
		`a logged ${path}`,
		"insert_log",
		(secret) => ({
			request_body: body(schema(secret)),
			response_body: body(schema(secret)),
		}),
	]),
];

describe("a JSON schema's property names aren't credentials", () => {
	for (const [label, tool, args] of SCHEMA_WRITES) {
		it(`${label} leaves the error readable`, async () => {
			await assertReadable(
				tool,
				args("made-up-schema-default-232"),
				SCHEMA_ERROR,
			);
		});

		it(`${label} still has its default removed`, async () => {
			await assertRemoved(
				tool,
				args("made-up-schema-default-232"),
				["made-up-schema-default-232"],
				SCHEMA_ERROR,
			);
		});
	}
});

describe("a value in a credential-named property is still removed", () => {
	const cases: Array<[string, string, Json]> = [
		[
			"a guardrail's jsonSchema check",
			"update_guardrail",
			{
				guardrail_id: "guard_plain",
				checks: [
					{ id: "default.jsonSchema", parameters: { schema: loaded() } },
				],
			},
		],
		[
			"a logged output_config.format.schema",
			"insert_log",
			{ request_body: { output_config: { format: typed(loaded()) } } },
		],
		[
			"a logged guided_json",
			"insert_log",
			{ request_body: { guided_json: loaded() } },
		],
	];
	for (const [label, tool, args] of cases) {
		it(label, async () => {
			await assertRemoved(tool, args, LOADED_SECRETS, SCHEMA_ERROR);
		});
	}
});

describe("insert_log leaves other providers' output tokens readable", () => {
	const words = ["The", " request", " is", " missing", " a", " trace", " id"];
	const message = "The request is missing a trace id. See 101 and 102.";
	const shapes: Array<[string, Json]> = [
		[
			"Gemini logprobsResult",
			{
				candidates: [
					{
						logprobsResult: {
							chosenCandidates: words.map((token) => ({ token })),
							topCandidates: [
								{ candidates: words.map((token) => ({ token })) },
							],
						},
					},
				],
			},
		],
		[
			"llama.cpp completion_probabilities",
			{
				completion_probabilities: words.map((token) => ({
					id: 1,
					token,
					top_probs: [{ token, prob: 0.5 }],
				})),
			},
		],
		[
			"vLLM prompt_logprobs",
			{
				prompt_logprobs: [
					null,
					...words.map((decoded_token) => ({ 5: { decoded_token } })),
				],
			},
		],
		["vLLM stop_token_ids", { stop_token_ids: [101, 102] }],
	];

	for (const [label, body] of shapes) {
		it(label, async () => {
			await assertReadable(
				"insert_log",
				{ request_body: body, response_body: body },
				message,
			);
		});
	}

	it("still removes a credential inside those lists", async () => {
		const secrets = [
			"made-up-gemini-251",
			"made-up-llama-252",
			"made-up-vllm-253",
			"made-up-stop-254",
		];
		await assertRemoved(
			"insert_log",
			{
				request_body: {
					logprobsResult: { api_key: secrets[0] },
					completion_probabilities: [{ password: secrets[1] }],
					prompt_logprobs: [{ 5: { client_secret: secrets[2] } }],
					stop_token_ids: secrets[3],
				},
			},
			secrets,
			"The request is missing a trace id.",
		);
	});
});

describe("MCP OAuth metadata stays readable", () => {
	const oauth_metadata = {
		issuer: "https://auth.example.com",
		authorization_endpoint:
			"https://u:made-up-oauth-url-233@auth.example.com/authorize",
		authorization_servers: ["https://auth.example.com"],
		bearer_methods_supported: ["header"],
		id_token_signing_alg_values_supported: ["RS256"],
		authorization_signing_alg_values_supported: ["ES256"],
		client_secret: "made-up-oauth-secret-234",
	};

	for (const [tool, id] of [
		["create_mcp_integration", { name: "m", url: "https://mcp.example.com" }],
		["update_mcp_integration", { id: "mcp-plain" }],
	] as Array<[string, Json]>) {
		it(tool, async () => {
			await assertRemoved(
				tool,
				{
					...id,
					...(tool === "create_mcp_integration"
						? { auth_type: "oauth_auto", transport: "http" }
						: {}),
					configurations: { oauth_metadata },
				},
				["made-up-oauth-url-233", "made-up-oauth-secret-234"],
				"https://auth.example.com/authorize offers header, RS256 and ES256",
			);
		});
	}
});

const ACCOUNT = {
	type: "service_account",
	project_id: "made-up-project-42",
	private_key_id: "made-up-vertex-kid-235",
	private_key: "made-up-vertex-pk-236",
	client_email: "svc@made-up-project-42.iam.gserviceaccount.com",
};
const ACCOUNT_SECRETS = [ACCOUNT.private_key_id, ACCOUNT.private_key];
const ACCOUNT_ORDINARY = `${ACCOUNT.client_email} has no role in made-up-project-42`;

const VERTEX_WRITES: Array<
	[label: string, tool: string, args: (account: unknown) => Json]
> = [
	[
		"create_virtual_key",
		"create_virtual_key",
		(account) => ({
			name: "v",
			provider: "vertex-ai",
			vertex_service_account_json: account,
		}),
	],
	[
		"create_integration",
		"create_integration",
		(account) => ({
			name: "v",
			ai_provider_id: "vertex-ai",
			configurations: { vertex_service_account_json: account },
		}),
	],
	[
		"update_integration_models",
		"update_integration_models",
		(account) => ({
			slug: "v",
			models: [
				{
					slug: "gemini",
					enabled: true,
					configurations: { vertex_service_account_json: account },
				},
			],
		}),
	],
];

describe("a Vertex service account's project stays readable", () => {
	for (const [label, tool, args] of VERTEX_WRITES) {
		it(label, async () => {
			await assertRemoved(
				tool,
				args(ACCOUNT),
				ACCOUNT_SECRETS,
				ACCOUNT_ORDINARY,
			);
		});
	}

	// create_virtual_key only takes the object.
	for (const [label, tool, args] of VERTEX_WRITES.slice(1)) {
		it(`${label}, as a string: the private key alone`, async () => {
			await assertRemoved(
				tool,
				args(JSON.stringify(ACCOUNT)),
				ACCOUNT_SECRETS,
				ACCOUNT_ORDINARY,
			);
		});

		it(`${label}, as a string: the whole of it`, async () => {
			const account = JSON.stringify(ACCOUNT);

			await assertRemoved(tool, args(account), [account], "was refused");
		});
	}

	it("a string that isn't JSON is removed", async () => {
		await assertRemoved(
			"create_integration",
			{
				name: "v",
				ai_provider_id: "vertex-ai",
				configurations: {
					vertex_service_account_json: "made-up-vertex-raw-237",
				},
			},
			["made-up-vertex-raw-237"],
			"was refused",
		);
	});
});

describe("run_prompt_completion keeps a metadata credential out", () => {
	it("removes it", async () => {
		await assertRemoved(
			"run_prompt_completion",
			{
				prompt_id: "p1",
				variables: {},
				metadata: {
					client_id: "client-plain",
					app: "sample-app",
					env: "dev",
					password: "made-up-meta-238",
				},
			},
			["made-up-meta-238"],
			"client-plain has no quota for sample-app",
		);
	});
});

describe("the marker refusal on a create doesn't promise a stored value", () => {
	for (const [tool, args] of [
		[
			"create_feedback",
			{ trace_id: "t", value: 1, metadata: { api_key: MARKER } },
		],
		[
			"create_api_key",
			{
				type: "organisation",
				sub_type: "service",
				name: "ci",
				scopes: [],
				default_metadata: { api_key: MARKER },
			},
		],
		[
			"invite_user",
			{
				email: "person@example.com",
				role: "member",
				workspaces: [],
				workspace_api_key_details: {
					scopes: [],
					metadata: { api_key: MARKER },
				},
			},
		],
		[
			"create_log_export",
			{
				workspace_id: "ws",
				requested_fields: ["id"],
				time_min: "2026-01-01",
				time_max: "2026-01-31",
				metadata: { api_key: MARKER },
			},
		],
		[
			"register_deployment",
			{ name: "edge", deployment_config: { redis: { password: MARKER } } },
		],
	] as Array<[string, Json]>) {
		it(tool, async () => {
			const result = await callTool(tool, args);

			assert.equal(result.isError, true, result.text);
			assert.match(result.text, HINT);
			assert.doesNotMatch(result.text, /stored one/);
			assert.deepEqual(calls, []);
		});
	}
});

// ===== Masked values written back =====

const MASKED_WRITES: Array<
	[label: string, tool: string, args: Json, path: RegExp]
> = [
	[
		"update_jwt_auth_settings",
		"update_jwt_auth_settings",
		{ jwks_url: `https://${MARKER}@id.example.com/jwks.json` },
		/at jwks_url/,
	],
	[
		"update_organisation_settings",
		"update_organisation_settings",
		{ dashboard_gateway_url: `https://gw.example.com/?key=${MARKER}` },
		/at dashboard_gateway_url/,
	],
	[
		"register_deployment",
		"register_deployment",
		{ name: "edge", deployment_config: { redis: { password: MARKER } } },
		/at deployment_config\.redis\.password/,
	],
	[
		"update_deployment",
		"update_deployment",
		{ id: "d1", gateway_base_url: `https://${MARKER}@gw.example.com` },
		/at gateway_base_url/,
	],
	[
		"update_prompt parameters",
		"update_prompt",
		{ prompt_id: "p1", parameters: { api_key: MARKER } },
		/at parameters\.api_key/,
	],
	[
		"update_prompt template_metadata, dry run",
		"update_prompt",
		{ prompt_id: "p1", template_metadata: { token: MARKER }, dry_run: true },
		/at template_metadata\.token/,
	],
	[
		"migrate_prompt parameters",
		"migrate_prompt",
		{
			name: "n",
			app: "sample-app",
			env: "dev",
			collection_id: "c",
			string: "hi",
			virtual_key: "vk",
			parameters: { api_key: MARKER },
		},
		/at parameters\.api_key/,
	],
	[
		"create_prompt template_metadata",
		"create_prompt",
		{
			name: "n",
			collection_id: "c",
			string: "hi",
			model: "m",
			virtual_key: "vk",
			parameters: {},
			template_metadata: { api_key: MARKER },
		},
		/at template_metadata\.api_key/,
	],
	[
		"create_api_key",
		"create_api_key",
		{
			type: "organisation",
			sub_type: "service",
			name: "ci",
			scopes: [],
			default_metadata: { api_key: MARKER },
		},
		/at default_metadata\.api_key/,
	],
	[
		"invite_user",
		"invite_user",
		{
			email: "person@example.com",
			role: "member",
			workspaces: [],
			workspace_api_key_details: {
				scopes: [],
				metadata: { api_key: MARKER },
			},
		},
		/at workspace_api_key_details\.metadata\.api_key/,
	],
	[
		"create_feedback",
		"create_feedback",
		{ trace_id: "t", value: 1, metadata: { api_key: MARKER } },
		/at metadata\.api_key/,
	],
	[
		"update_feedback",
		"update_feedback",
		{ id: "fb-1", metadata: { api_key: MARKER } },
		/at metadata\.api_key/,
	],
	[
		"create_log_export",
		"create_log_export",
		{
			workspace_id: "ws",
			time_min: "2026-01-01",
			time_max: "2026-01-31",
			requested_fields: ["id"],
			metadata: { api_key: MARKER },
		},
		/at metadata\.api_key/,
	],
	[
		"update_log_export",
		"update_log_export",
		{ export_id: "exp-1", metadata: { api_key: MARKER } },
		/at metadata\.api_key/,
	],
];

describe("writes refuse the mask a read shows", () => {
	for (const [label, tool, args, path] of MASKED_WRITES) {
		it(label, async () => {
			const result = await callTool(tool, args);

			assert.equal(result.isError, true, result.text);
			assert.match(result.text, /Refusing to send \[REDACTED\]/);
			assert.match(result.text, path);
			assert.deepEqual(calls, []);
		});
	}
});

// ===== create_virtual_key =====

const BLANK_AWS: Json = {
	aws_auth_type: " ",
	aws_access_key_id: "",
	aws_secret_access_key: "  ",
	aws_role_arn: "",
};

async function virtualKey(args: Json): Promise<string> {
	const result = await callTool("create_virtual_key", { name: "v", ...args });
	assert.equal(result.isError, false, result.text);
	return JSON.stringify(calls.at(-1)?.body);
}

async function refusedKey(args: Json): Promise<string> {
	const result = await callTool("create_virtual_key", { name: "v", ...args });
	assert.equal(result.isError, true, result.text);
	assert.deepEqual(calls, []);
	return result.text;
}

describe("create_virtual_key with a blank key", () => {
	for (const provider of ["bedrock", "sagemaker"]) {
		for (const [label, args] of [
			["an empty key alone", { key: "" }],
			["a blank key alone", { key: "  " }],
			["an empty key beside blank AWS fields", { key: "", ...BLANK_AWS }],
			["an empty key beside a region", { key: "", aws_region: "us-east-1" }],
		] as Array<[string, Json]>) {
			it(`refuses ${label} (${provider})`, async () => {
				assert.match(
					await refusedKey({ provider, ...args }),
					/key or a secret_mappings entry targeting key is required/,
				);
			});
		}
	}

	it("still sends it for a self-hosted provider", async () => {
		assert.deepEqual(
			JSON.parse(await virtualKey({ provider: "self-hosted", key: "" })),
			{ name: "v", provider: "self-hosted", key: "" },
		);
	});
});

describe("create_virtual_key trims aws_auth_type", () => {
	it("sends the trimmed value", async () => {
		const sent = JSON.parse(
			await virtualKey({
				provider: "bedrock",
				aws_auth_type: "  serviceRole\n",
			}),
		) as Json;

		assert.equal(sent.awsAuthType, "serviceRole");
	});

	it("checks the trimmed value", async () => {
		assert.match(
			await refusedKey({
				provider: "bedrock",
				aws_auth_type: " assumedRole ",
				key: "made-up-vk-221",
			}),
			/AWS assumedRole auth is missing aws_role_arn/,
		);
	});
});

describe("create_virtual_key's generic refusal", () => {
	it("says Vertex and Azure Entra credentials can be mapped", async () => {
		const text = await refusedKey({ provider: "azure-openai" });

		assert.match(text, /secret_mappings targeting/);
		assert.match(text, /model_config\.vertexServiceAccountJson/);
		assert.match(text, /model_config\.azureEntraClientSecret/);
	});
});

/** A config's JSON schemas, in each kind of place one can be. */
const CONFIG_SCHEMAS: Array<[string, (schema: Json) => Json]> = [
	[
		"response_format",
		(s) => ({
			override_params: {
				response_format: { json_schema: { schema: s } },
			},
		}),
	],
	[
		"tool parameters",
		(s) => ({
			override_params: {
				tools: [{ type: "function", function: { parameters: s } }],
			},
		}),
	],
	[
		"functions",
		(s) => ({ default_params: { functions: [{ parameters: s }] } }),
	],
	[
		"hook check",
		(s) => ({
			before_request_hooks: [
				{
					id: "h",
					checks: [{ id: "default.jsonSchema", parameters: { schema: s } }],
				},
			],
		}),
	],
	[
		"guardrail shorthand",
		(s) => ({ output_guardrails: [{ jsonSchema: { schema: s } }] }),
	],
	[
		"structured_outputs.json",
		(s) => ({ override_params: { structured_outputs: { json: s } } }),
	],
	[
		"responseFormat schema",
		(s) => ({
			default_params: {
				generationConfig: { responseFormat: { text: { schema: s } } },
			},
		}),
	],
];

describe("a config's JSON schemas in a failed write", () => {
	for (const [place, at] of CONFIG_SCHEMAS) {
		const writes: Array<[string, (schema: Json) => [string, Json]]> = [
			[
				"create_config",
				(s) => ["create_config", { name: "new", targets: [at(s)] }],
			],
			[
				"update_config with targets",
				(s) => {
					storedRecord = { slug: "pc-1", config: {} };
					return [
						"update_config",
						{ slug: "pc-1", targets: [{ targets: [at(s)] }] },
					];
				},
			],
			[
				"update_config of a stored config",
				(s) => {
					storedRecord = { slug: "pc-1", config: at(s) };
					return ["update_config", { slug: "pc-1", cache_mode: "simple" }];
				},
			],
		];
		for (const [write, build] of writes) {
			it(`${write} leaves the error readable with a ${place}`, async () => {
				const [tool, args] = build(schema("made-up-schema-default-341"));

				await assertReadable(tool, args, SCHEMA_ERROR);
			});

			it(`${write} still removes the values in a ${place}`, async () => {
				const [tool, args] = build(loaded());

				await assertRemoved(tool, args, LOADED_SECRETS, SCHEMA_ERROR);
			});
		}
	}

	it("still removes the credentials beside and inside a schema", async () => {
		const secrets = [
			"made-up-target-key-342",
			"made-up-header-343",
			"made-up-url-password-344",
			"made-up-host-password-345",
		];
		const [key, header, password, host] = secrets;

		await assertRemoved(
			"create_config",
			{
				name: "new",
				targets: [
					{
						api_key: key,
						custom_headers: { "x-auth": header },
						custom_host: `https://u:${host}@llm.example`,
						override_params: {
							guided_json: {
								type: "object",
								description: `see https://u:${password}@docs.example`,
							},
						},
					},
				],
			},
			secrets,
			SCHEMA_ERROR,
		);
	});

	it("removes a guardrail check's strings under a credential name", async () => {
		await assertRemoved(
			"create_config",
			{
				name: "new",
				targets: [
					{
						input_guardrails: [
							{
								api_key: {
									id: "default.jsonSchema",
									schema: { description: "made-up-named-check-346" },
								},
							},
						],
					},
				],
			},
			["made-up-named-check-346"],
			SCHEMA_ERROR,
		);
	});
});

// A host written with no scheme, which only its member name marks as one.
const SCHEMELESS = "svcuser:zqx-1-made-up-val@llm.example";
const SCHEMELESS_SECRETS = ["svcuser", "zqx-1-made-up-val"];
const HOST_ERROR = "could not resolve the upstream host";

const HOST_SCHEMAS: Array<[string, Json]> = [
	["a custom_host", { type: "object", custom_host: SCHEMELESS }],
	["a host", { type: "object", host: SCHEMELESS }],
	[
		"a custom_host under a header map",
		{ type: "object", headers: { custom_host: SCHEMELESS } },
	],
	[
		"a list of custom hosts under a header map",
		{ type: "object", headers: { custom_host: [SCHEMELESS] } },
	],
	["a list of custom hosts", { type: "object", custom_host: [SCHEMELESS] }],
	["a nested list of hosts", { type: "object", host: [[SCHEMELESS]] }],
	[
		"a list of hosts beside a credential's name",
		{
			type: "object",
			properties: {
				password: { type: "object", dependentRequired: { host: [SCHEMELESS] } },
			},
		},
	],
	[
		"a custom_host under a credential name",
		{
			type: "object",
			properties: {
				password: { type: "string", custom_host: SCHEMELESS },
			},
		},
	],
	[
		"a custom_host in a credential's default",
		{
			type: "object",
			properties: {
				password: {
					type: "string",
					default: { custom_host: SCHEMELESS },
				},
			},
		},
	],
];

const logged = (body: Json): [string, Json] => [
	"insert_log",
	{
		request_url: "https://a.example",
		request_method: "POST",
		response_status: 200,
		request_body: body,
	},
];
const toolOf = (parameters: Json) => [
	{ type: "function", function: { name: "f", parameters } },
];

/** Every write that walks a JSON schema as a schema. */
const HOST_WRITES: Array<[string, (schema: Json) => [string, Json]]> = [
	[
		"create_config",
		(s) => [
			"create_config",
			{ name: "n", targets: [{ override_params: { guided_json: s } }] },
		],
	],
	[
		"update_config of a stored config",
		(s) => {
			storedRecord = {
				slug: "pc-1",
				config: { override_params: { guided_json: s } },
			};
			return ["update_config", { slug: "pc-1", cache_mode: "simple" }];
		},
	],
	[
		"a guardrail write",
		(s) => [
			"create_guardrail",
			{
				name: "hook",
				checks: [{ id: "default.jsonSchema", parameters: { schema: s } }],
				actions: { deny: true },
			},
		],
	],
	[
		"a prompt's tools",
		(s) => ["update_prompt", { prompt_id: "p1", tools: toolOf(s) }],
	],
	[
		"a prompt's functions",
		(s) => [
			"update_prompt",
			{ prompt_id: "p1", functions: [{ name: "f", parameters: s }] },
		],
	],
	[
		"a prompt's response_format",
		(s) => [
			"update_prompt",
			{
				prompt_id: "p1",
				parameters: {
					response_format: {
						type: "json_schema",
						json_schema: { name: "a", schema: s },
					},
				},
			},
		],
	],
	[
		"a completion's tools",
		(s) => [
			"run_prompt_completion",
			{
				prompt_id: "p1",
				variables: {},
				metadata: { client_id: "c", app: "a", env: "dev" },
				hyperparameters: { tools: toolOf(s) },
			},
		],
	],
	["a logged guided_json", (s) => logged({ guided_json: s })],
	[
		"a logged response_format",
		(s) =>
			logged({
				response_format: {
					type: "json_schema",
					json_schema: { name: "a", schema: s },
				},
			}),
	],
	["a logged tool", (s) => logged({ tools: toolOf(s) })],
];

describe("a host with no scheme inside a schema", () => {
	for (const [write, build] of HOST_WRITES) {
		for (const [label, hostSchema] of HOST_SCHEMAS) {
			it(`${write} removes the password of ${label}`, async () => {
				const [tool, args] = build(hostSchema);

				await assertRemoved(tool, args, SCHEMELESS_SECRETS, HOST_ERROR);
			});
		}

		// Only a host member marks such a string as a host, so nothing else is cut.
		it(`${write} leaves the same words elsewhere`, async () => {
			const [tool, args] = build({
				type: "object",
				description: SCHEMELESS,
				custom_host: "llm.example",
			});

			await assertReadable(
				tool,
				args,
				"llm.example refused svcuser with zqx-1-made-up-val",
			);
		});
	}
});

// A URL member's query is read with no scheme too, again because of its name.
describe("a query credential in a schema's URL member under a credential name", () => {
	const query = "/v1?api_key=made-up-query-361";
	const under = (member: Json) => ({
		type: "object",
		properties: { password: { type: "string", ...member } },
	});
	const schemas: Array<[string, Json]> = [
		["a url", under({ url: query })],
		["an endpoint", under({ endpoint: query })],
		["a redirect_uri", { type: "object", headers: { redirect_uri: query } }],
	];
	for (const [write, build] of HOST_WRITES) {
		for (const [label, urlSchema] of schemas) {
			it(`${write} removes the one in ${label}`, async () => {
				const [tool, args] = build(urlSchema);

				await assertRemoved(tool, args, ["made-up-query-361"], HOST_ERROR);
			});
		}
	}
});

describe("a query credential in a schema's list of URLs with no scheme", () => {
	const query = "/v1?api_key=made-up-query-362";
	const schemas: Array<[string, Json]> = [
		["url", { type: "object", url: [query] }],
		["uri", { type: "object", uri: [query] }],
		["endpoint", { type: "object", endpoint: [[query]] }],
		["base_url", { type: "object", base_url: [query] }],
	];
	for (const [write, build] of HOST_WRITES) {
		for (const [member, urlSchema] of schemas) {
			it(`${write} removes the one under ${member}`, async () => {
				const [tool, args] = build(urlSchema);

				await assertRemoved(tool, args, ["made-up-query-362"], HOST_ERROR);
			});
		}

		it(`${write} leaves a plain list and other lists readable`, async () => {
			const [tool, args] = build({
				type: "object",
				url: ["llm.example/v1/chat"],
				description: [query],
			});

			await assertReadable(
				tool,
				args,
				"llm.example/v1/chat refused made-up-query-362",
			);
		});
	}
});

// The read masks each of these whole, so no member name says it holds a URL.
describe("a query credential in a schema value masked whole", () => {
	const encoded =
		"?api_key=made-up-query-363&next=https%3A%2F%2Fa.example&mode=batch";
	const bare = "/v1?api_key=made-up-query-363&mode=batch";
	const under = (value: unknown) => ({
		type: "object",
		properties: { headers: { "x-extra": value } },
	});
	const schemas: Array<[string, Json]> = [
		["a string with an encoded URL", under(encoded)],
		["a string with no URL in it", under(bare)],
		["an object", under({ next: encoded })],
		["a list", under([[encoded]])],
	];
	// A tool's parameters are read loosely, and show a string with no URL in it.
	const loose = new Set([
		"a prompt's tools",
		"a prompt's functions",
		"a completion's tools",
		"a logged tool",
	]);
	for (const [write, build] of HOST_WRITES) {
		for (const [label, masked] of schemas) {
			if (label === "a string with no URL in it" && loose.has(write)) continue;
			it(`${write} removes the one in ${label}`, async () => {
				const [tool, args] = build(masked);

				await assertRemoved(
					tool,
					args,
					["made-up-query-363"],
					"the batch mode is not on",
				);
			});
		}

		it(`${write} leaves other words of such a value readable`, async () => {
			const [tool, args] = build(under("batch mode, not streaming"));

			await assertReadable(tool, args, "the batch mode is not on");
		});
	}
});

// A string where a schema goes keeps the rules for any string. vLLM takes
// `structured_outputs.json` that way.
describe("an output schema sent as a string", () => {
	const value = "http:made-up-user-347:made-up-password-348@llm.example";
	const places: Array<[string, Json]> = [
		["structured_outputs.json", { structured_outputs: { json: value } }],
		[
			"responseFormat schema",
			{ generationConfig: { responseFormat: { text: { schema: value } } } },
		],
	];
	for (const [place, params] of places) {
		const writes: Array<[string, Json]> = [
			[
				"create_config",
				{ name: "new", targets: [{ override_params: params }] },
			],
			logged(params),
			[
				"run_prompt_completion",
				{
					prompt_id: "p1",
					variables: {},
					metadata: { client_id: "c", app: "a", env: "dev" },
					hyperparameters: params,
				},
			],
		];
		for (const [tool, args] of writes) {
			it(`${tool} still removes a URL password from a ${place}`, async () => {
				await assertRemoved(
					tool,
					args,
					["made-up-user-347", "made-up-password-348"],
					SCHEMA_ERROR,
				);
			});
		}
	}
});

// Only a string that can hold a URL credential is also read as a URL, so a large
// value masked whole doesn't use up the scrub budget.
describe("a large schema value masked whole", () => {
	const values = [
		...Array<string>(30_000).fill("made-up-default-364"),
		"h.example/x?api_key=made-up-query-365",
		"made-up-user-366@h.example",
		// No `=` or `@` in these, only the percent-encoded forms.
		"h.example/x%3Fapi_key%3Dmade-up-query-367",
		"h.example/y%3fapi_key%3dmade-up-query-369",
		"https%3A%2F%2Fu%3Amade-up-password-368%40h",
	];
	const sent = { type: "object", properties: { password: values } };
	const echo = [
		"made-up-default-364",
		"made-up-query-365",
		"made-up-query-367",
		"made-up-query-369",
		"made-up-password-368",
	];

	it("leaves the error readable, without its secrets", () => {
		const text = scrubSentCredentials(
			`rejected ${echo.join(" and ")}; ${SCHEMA_ERROR}`,
			schemaSecrets([sent]),
		);

		assertNoSecrets(text, echo, "the error");
		assert.ok(text.endsWith(SCHEMA_ERROR), text);
	});

	// A userinfo is found in the whole value too, so only the list itself shows
	// that `@` and `%40` are read.
	it("reads as URLs only the strings that can hold a URL credential", () => {
		const read = ["a=1", "u@h", "x%3Dy", "x%3dy", "u%40h"];
		const { url } = maskedSecrets(
			[{ password: [...read, "plain", "a%3Ab", ""] }],
			redactCredentials,
		) as { url: string[] };

		assert.deepEqual(url.sort(), [...read].sort());
	});
});

// configSecrets runs before every config write, so a large stored config can't
// be allowed to stall one.
describe("a stored config with very many checks", () => {
	const check = { id: "default.jsonSchema", schema: { type: "string" } };
	const many = (length: number) =>
		Object.fromEntries(
			Array.from({ length }, (_, index) => [`c${index}`, check]),
		);
	const shapes: Array<[string, Json]> = [
		["in one input_guardrails entry", { input_guardrails: [many(20_000)] }],
		[
			"in as many entries",
			{ input_guardrails: Array.from({ length: 20_000 }, () => many(1)) },
		],
	];
	for (const [label, config] of shapes) {
		it(`is read in linear time with its checks ${label}`, () => {
			const before = JSON.stringify(config);
			const started = performance.now();

			const { sent } = configSecrets(config) as { sent: Json };

			assert.ok(performance.now() - started < 5000);
			assert.ok(!JSON.stringify(sent).includes('"schema"'));
			assert.equal(JSON.stringify(config), before);
		});
	}

	it("copes with a schema nested 3,000 levels", () => {
		let deep: Json = { type: "string" };
		for (let level = 0; level < 3000; level += 1) {
			deep = { type: "object", properties: { child: deep } };
		}
		const config = { override_params: { guided_json: deep } };

		const { sent } = configSecrets(config) as { sent: Json };

		assert.deepEqual(sent, { override_params: {} });
		assert.equal(config.override_params.guided_json, deep);
	});
});

// The read takes this string for a URL, which a `description` name alone would not.
describe("a query credential in a schema string with an encoded URL", () => {
	it("is still removed", async () => {
		await assertRemoved(
			"create_guardrail",
			{
				name: "hook",
				checks: [
					{
						id: "default.jsonSchema",
						parameters: {
							schema: {
								type: "object",
								description:
									"?api_key=made-up-query-351&next=https%3A%2F%2Fa.example",
							},
						},
					},
				],
				actions: { deny: true },
			},
			["made-up-query-351"],
			HOST_ERROR,
		);
	});
});

describe("a deeply nested stored config", () => {
	it("is still written by update_config", async () => {
		let deep: Json = { type: "string" };
		for (let level = 0; level < 1500; level += 1) {
			deep = { type: "object", properties: { child: deep } };
		}
		const config = {
			targets: [{ provider: "openai" }],
			override_params: { guided_json: deep },
		};
		storedRecord = { slug: "pc-1", config };

		const result = await callTool("update_config", {
			slug: "pc-1",
			cache_mode: "simple",
		});

		assert.equal(result.isError, false, result.text.slice(0, 300));
		const put = calls.find((call) => call.method === "PUT");
		assert.equal(
			JSON.stringify(put?.body?.config),
			JSON.stringify({ ...config, cache: { mode: "simple" } }),
		);
	});
});
