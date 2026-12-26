import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	assertNoRedactedMarkers,
	findRedactedMarkers,
	REDACTED,
	redactCredentials,
	redactLogHeaders,
	redactToolDefinition,
} from "../src/lib/credential-redaction.js";
import { ConfigsService } from "../src/services/configs.service.js";
import { GuardrailsService } from "../src/services/guardrails.service.js";
import { IntegrationsService } from "../src/services/integrations.service.js";
import { KeysService } from "../src/services/keys.service.js";
import { McpIntegrationsService } from "../src/services/mcp-integrations.service.js";
import { OrganisationService } from "../src/services/organisation.service.js";
import { SecretReferencesService } from "../src/services/secret-references.service.js";
import { registerConfigsTools } from "../src/tools/configs.tools.js";
import { registerGuardrailsTools } from "../src/tools/guardrails.tools.js";
import { registerIntegrationsTools } from "../src/tools/integrations.tools.js";
import { registerKeysTools } from "../src/tools/keys.tools.js";
import { registerMcpIntegrationsTools } from "../src/tools/mcp-integrations.tools.js";
import { registerOrganisationTools } from "../src/tools/organisation.tools.js";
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
const mcpIntegrationTool = (name: string) =>
	tool(name, (server) =>
		registerMcpIntegrationsTools(server, {
			mcpIntegrations: new McpIntegrationsService("test-key", BASE_URL),
		} as never),
	);
const keyTool = (name: string) =>
	tool(name, (server) =>
		registerKeysTools(server, {
			keys: new KeysService("test-key", BASE_URL),
		} as never),
	);
const organisationTool = (name: string) =>
	tool(name, (server) =>
		registerOrganisationTools(server, {
			organisation: new OrganisationService("test-key", BASE_URL),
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

	it("ignores the marker inside prose, in another case or as a key", () => {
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

describe("findRedactedMarkers on a marker inside a longer string", () => {
	const refused: Array<[string, string]> = [
		["the whole value", "[REDACTED]"],
		["masked userinfo", "https://[REDACTED]@hook.example/x"],
		["scheme-less userinfo", "[REDACTED]@llm.example:8443/v1"],
		["bare // userinfo", "//[REDACTED]@llm.example"],
		["a special scheme with no slashes", "https:[REDACTED]@hook.example"],
		["userinfo in prose", "post to https://[REDACTED]@hook.example/x today"],
		["userinfo with no URL around it", "[REDACTED]@example.com"],
		["a query value", "https://hook.example/x?key=[REDACTED]"],
		["a path segment", "https://hook.example/[REDACTED]/x"],
		["a marker before the ://", "[REDACTED]://hook.example"],
		["a later run", "see\nhttps://hook.example/?k=[REDACTED] please"],
		["encoded userinfo", "https://%5BREDACTED%5D@hook.example/x"],
		["encoded userinfo, lower case hex", "%5bREDACTED%5d@llm.example"],
		["encoded userinfo, mixed hex", "https://%5bREDACTED%5D@hook.example"],
		["an encoded query value", "https://hook.example/?k=%5bREDACTED%5d"],
		["what new URL writes", new URL("https://[REDACTED]@h.example").href],
	];
	for (const [label, value] of refused) {
		it(`reports ${label}`, () => {
			assert.deepEqual(findRedactedMarkers({ a: [value] }), ["a[0]"]);
		});
	}

	const passed: Array<[string, string]> = [
		["a marker glued between letters", "x[REDACTED]x"],
		["another case", "[redacted]"],
		["another case before @", "https://[redacted]@hook.example"],
		["prose", "replace it with [REDACTED] please"],
		["prose next to a URL", "see https://docs.example and drop [REDACTED]"],
		["a marker and a URL split by a tab", "[REDACTED]\thttps://a.example"],
		["a marker and a URL split by a no-break space", "[REDACTED]\u00a0a://b"],
		["a marker apart from the @", "[REDACTED] @example.com"],
		["the encoded marker alone", "%5BREDACTED%5D"],
		["the encoded marker in prose", "the mask is %5BREDACTED%5D here"],
		["the encoded word in another case", "https://h/%5Bredacted%5D"],
		["a half encoded marker", "https://h/%5BREDACTED]"],
		["a real URL with userinfo", "https://u:p@hook.example/x"],
		["an empty string", ""],
	];
	for (const [label, value] of passed) {
		it(`lets ${label} through`, () => {
			assert.deepEqual(findRedactedMarkers({ a: [value] }), []);
			assert.doesNotThrow(() => assertNoRedactedMarkers({ a: value }));
		});
	}

	it("never reads a key as a marker", () => {
		assert.deepEqual(
			findRedactedMarkers({ "https://[REDACTED]@hook.example": "x" }),
			[],
		);
	});

	it("stays fast on long strings", () => {
		const size = 1024 * 1024;
		const fill = (unit: string) => unit.repeat(Math.ceil(size / unit.length));
		const cases: Array<[string, number]> = [
			[fill("a"), 0],
			[`${fill("a")}REDACTED://`, 0],
			[fill("[REDACTED] "), 0],
			[fill("[REDACTED]"), 0],
			[`://${fill(" [REDACTED]")}`, 0],
			[`[REDACTED] ${fill("a:// ")}`, 0],
			[fill("%5BREDACTED%5"), 0],
			[`${fill("a")}://[REDACTED]`, 1],
			[`${fill("a ")}[REDACTED]@h`, 1],
		];
		const started = performance.now();
		for (const [value, expected] of cases) {
			assert.equal(findRedactedMarkers(value).length, expected);
		}
		const elapsed = performance.now() - started;
		assert.ok(elapsed < 2_000, `took ${elapsed.toFixed(0)} ms`);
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

describe("a guardrail check's JSON schema on read", () => {
	const checks = (schema: unknown, jsonSchema: unknown = schema) => [
		{ id: "default.jsonSchema", parameters: { schema, not: true } },
		{ id: "default.jsonSchema", parameters: { jsonSchema } },
	];
	const plain = {
		type: "object",
		properties: {
			password: { type: "string", minLength: 8, description: "Login" },
			api_key: {
				anyOf: [{ type: "string", format: "uuid" }, { type: "null" }],
			},
			token_type: { type: "string", enum: ["a", "b"] },
			credentials: {
				type: "object",
				properties: { user: { type: "string", default: null } },
				required: ["user"],
			},
		},
		required: ["password"],
		dependentRequired: { password: ["api_key"] },
	};
	const loaded = {
		type: "object",
		properties: {
			password: {
				type: "string",
				default: "made-up-default-261",
				const: "made-up-const-262",
				examples: ["made-up-example-263"],
				value: "made-up-unknown-264",
				"x-samples": ["made-up-extension-265"],
			},
			api_key: ["made-up-not-a-schema-266"],
			credentials: {
				type: "object",
				properties: {
					user: { type: "string", default: "made-up-nested-267" },
				},
			},
			endpoint_url: "https://u:made-up-url-268@h.example",
			secret: { enum: [{ value: "made-up-enum-270" }] },
		},
		default: { password: "made-up-object-269" },
		dependencies: { password: [{ value: "made-up-list-271" }] },
	};
	const masked = {
		type: "object",
		properties: {
			password: {
				type: "string",
				default: REDACTED,
				const: REDACTED,
				examples: [REDACTED],
				value: REDACTED,
				"x-samples": REDACTED,
			},
			api_key: REDACTED,
			credentials: {
				type: "object",
				properties: { user: { type: "string", default: REDACTED } },
			},
			endpoint_url: `https://${REDACTED}@h.example`,
			secret: { enum: REDACTED },
		},
		default: { password: REDACTED },
		dependencies: { password: REDACTED },
	};

	const readChecks = async (stored: unknown) => {
		getResponse = { id: "guard_abc", name: "g", checks: stored };
		const result = await guardrailTool("get_guardrail")({
			guardrail_id: "guard_abc",
		});
		return parseToolResult(result).checks;
	};

	it("shows a credential-named property's schema and writes it back", async () => {
		const shown = await readChecks(checks(plain));
		assert.deepEqual(shown, checks(plain));

		calls = [];
		await guardrailTool("update_guardrail")({
			guardrail_id: "guard_abc",
			checks: shown,
		});
		assert.deepEqual(calls[0]?.body, { checks: checks(plain) });
	});

	it("masks the values and refuses them on write", async () => {
		const shown = await readChecks(checks(loaded));
		assert.deepEqual(shown, checks(masked));

		calls = [];
		await assertRejectedBeforeNetwork(
			() =>
				guardrailTool("update_guardrail")({
					guardrail_id: "guard_abc",
					checks: shown,
				}),
			[
				"checks[0].parameters.schema.properties.password.default",
				"checks[1].parameters.jsonSchema.properties.password.const",
				"checks[1].parameters.jsonSchema.properties.api_key",
			],
		);
	});

	it("reads a dry run the same way", async () => {
		getResponse = { id: "guard_abc", name: "g", checks: checks(loaded) };
		const result = await guardrailTool("update_guardrail")({
			guardrail_id: "guard_abc",
			checks: checks(plain),
			dry_run: true,
		});
		const shown = parseToolResult(result) as {
			would_send: { checks: unknown };
			current: { checks: unknown };
		};

		assert.deepEqual(shown.would_send.checks, checks(plain));
		assert.deepEqual(shown.current.checks, checks(masked));
		assert.ok(!JSON.stringify(shown).includes("made-up-"));
	});

	const dryRun = async (stored: unknown, sent: unknown) => {
		getResponse = { id: "guard_abc", name: "g", checks: stored };
		const result = await guardrailTool("update_guardrail")({
			guardrail_id: "guard_abc",
			checks: sent,
			dry_run: true,
		});
		return parseToolResult(result).changes;
	};
	const check = (properties: unknown) => ({
		id: "default.jsonSchema",
		parameters: { schema: { type: "object", properties } },
	});
	const AT = "checks[0].parameters.schema.properties";

	it("lists a changed default under auth without showing it", async () => {
		const properties = (value: string) => ({
			auth: { type: "string", default: value },
			password: { type: "string", default: "made-up-kept-281" },
		});

		assert.deepEqual(
			await dryRun(
				[check(properties("made-up-old-282"))],
				[check(properties("made-up-new-283"))],
			),
			[
				{
					path: `${AT}.auth.default`,
					op: "replace",
					before: REDACTED,
					after: REDACTED,
				},
			],
		);
	});

	it("shows a changed keyword under a credential name", async () => {
		assert.deepEqual(
			await dryRun(
				[check({ password: { type: "string", minLength: 8 } })],
				[check({ password: { type: "string", minLength: 12 } })],
			),
			[
				{
					path: `${AT}.password.minLength`,
					op: "replace",
					before: 8,
					after: 12,
				},
			],
		);
	});

	it("reports a change inside a hidden value where the value is hidden", async () => {
		const properties = (name: string) => ({
			api_key: [name],
			password: { type: "string", value: { [name]: 1 } },
			secret: { enum: ["a", { value: name }] },
		});

		assert.deepEqual(
			await dryRun(
				[check(properties("made-up-old-284"))],
				[check(properties("made-up-new-285"))],
			),
			["api_key", "password.value", "secret.enum"].map((path) => ({
				path: `${AT}.${path}`,
				op: "replace",
				before: REDACTED,
				after: REDACTED,
			})),
		);
		assert.deepEqual(
			await dryRun(
				[check(properties("made-up-old-284"))],
				[check(properties("made-up-old-284"))],
			),
			[],
		);
	});

	it("shows an added or removed check as a read does", async () => {
		const kept = check({});

		assert.deepEqual(await dryRun([kept], [kept, ...checks(loaded)]), [
			...checks(masked).map((after, index) => ({
				path: `checks[${index + 1}]`,
				op: "add",
				after,
			})),
		]);
		assert.deepEqual(await dryRun([kept, ...checks(loaded)], [kept]), [
			...checks(masked).map((before, index) => ({
				path: `checks[${index + 1}]`,
				op: "remove",
				before,
			})),
		]);
	});

	it("leaves a schema sent as a JSON string as it was", async () => {
		const stored = checks(JSON.stringify(plain));

		assert.deepEqual(await readChecks(stored), stored);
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

	it("sends every target field, not only provider and virtual_key", async () => {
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
			[
				{ provider: "openai", api_key: "real-key", weight: 1 },
				{ virtual_key: "vk-1" },
			],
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

/** Runs a read tool against `upstream` and clears the recorded calls. */
async function read(
	run: (params: unknown) => Promise<unknown>,
	params: unknown,
	upstream: unknown,
): Promise<Record<string, unknown>> {
	getResponse = upstream;
	const result = parseToolResult(await run(params));
	calls = [];
	return result;
}

const methods = () => calls.map((call) => call.method);

describe("a read then a write of a masked URL", () => {
	const storedUrl = "https://u:p@hook.example/x";
	const maskedUrl = `https://${REDACTED}@hook.example/x`;
	const webhook = (webhookURL: string) => [
		{ id: "default.webhook", parameters: { webhookURL } },
	];

	it("update_guardrail refuses what get_guardrail returned", async () => {
		const guardrail = await read(
			guardrailTool("get_guardrail"),
			{ guardrail_id: "guard_abc" },
			{ id: "guard_abc", checks: webhook(storedUrl), actions: {} },
		);
		assert.deepEqual(guardrail.checks, webhook(maskedUrl));

		for (const dry_run of [false, true]) {
			await assertRejectedBeforeNetwork(
				() =>
					guardrailTool("update_guardrail")({
						guardrail_id: "guard_abc",
						checks: guardrail.checks,
						dry_run,
					}),
				["checks[0].parameters.webhookURL"],
			);
		}
	});

	it("update_guardrail still sends a real URL", async () => {
		writeResponse = { id: "guard_abc", slug: "g", version_id: "v2" };
		await guardrailTool("update_guardrail")({
			guardrail_id: "guard_abc",
			checks: webhook(storedUrl),
		});

		assert.deepEqual(methods(), ["PUT"]);
		const body = calls[0]?.body as { checks?: unknown } | undefined;
		assert.deepEqual(body?.checks, webhook(storedUrl));
	});

	for (const [label, stored, masked] of [
		[
			"with a scheme",
			"https://u:p@llm.example/v1",
			`https://${REDACTED}@llm.example/v1`,
		],
		["without a scheme", "u:p@llm.example/v1", `${REDACTED}@llm.example/v1`],
	] as const) {
		const target = (custom_host: string) => ({
			provider: "openai",
			custom_host,
		});
		const storedConfig = { targets: [target(stored)] };

		it(`update_config refuses a custom_host ${label} read from list_config_versions`, async () => {
			const listed = await read(
				configTool("list_config_versions"),
				{ slug: "pc-demo" },
				{
					total: 1,
					data: [{ version_id: "v1", config: storedConfig }],
				},
			);
			const [version] = listed.versions as Array<{
				config: { targets: unknown[] };
			}>;
			assert.deepEqual(version?.config.targets, [target(masked)]);

			for (const dry_run of [false, true]) {
				await assertRejectedBeforeNetwork(
					() =>
						configTool("update_config")({
							slug: "pc-demo",
							targets: version?.config.targets,
							dry_run,
						}),
					["targets[0].custom_host"],
				);
			}
		});

		it(`update_config still goes through with a real custom_host ${label}`, async () => {
			getResponse = {
				id: "conf_1",
				slug: "pc-demo",
				name: "demo",
				status: "active",
				config: storedConfig,
			};
			writeResponse = { version_id: "v2" };
			await configTool("update_config")({
				slug: "pc-demo",
				targets: [target(stored)],
			});

			assert.deepEqual(methods(), ["GET", "PUT"]);
			// Targets replace whole, and a real custom_host is sent as given.
			const body = calls[1]?.body as { config?: unknown } | undefined;
			assert.deepEqual(body?.config, storedConfig);
		});
	}

	it("MCP integration writes refuse the url get_mcp_integration returned", async () => {
		const integration = await read(
			mcpIntegrationTool("get_mcp_integration"),
			{ id: "mcp_1" },
			{ id: "mcp_1", name: "m", url: storedUrl },
		);
		assert.equal(integration.url, maskedUrl);

		await assertRejectedBeforeNetwork(
			() =>
				mcpIntegrationTool("update_mcp_integration")({
					id: "mcp_1",
					url: integration.url,
				}),
			["url"],
		);
		await assertRejectedBeforeNetwork(
			() =>
				mcpIntegrationTool("create_mcp_integration")({
					name: "copy",
					url: integration.url,
					auth_type: "none",
					transport: "http",
				}),
			["url"],
		);
		await assertRejectedBeforeNetwork(
			() =>
				mcpIntegrationTool("update_mcp_integration")({
					id: "mcp_1",
					configurations: { oauth_metadata: { issuer: maskedUrl } },
				}),
			["configurations.oauth_metadata.issuer"],
		);
		await assertRejectedBeforeNetwork(
			() =>
				mcpIntegrationTool("update_mcp_integration")({
					id: "mcp_1",
					custom_headers: { Authorization: REDACTED },
				}),
			["custom_headers.Authorization"],
		);
	});

	it("MCP integration writes still send a real url", async () => {
		writeResponse = { id: "mcp_1", slug: "m" };
		await mcpIntegrationTool("update_mcp_integration")({
			id: "mcp_1",
			url: storedUrl,
		});
		await mcpIntegrationTool("create_mcp_integration")({
			name: "copy",
			url: storedUrl,
			auth_type: "none",
			transport: "http",
		});

		assert.deepEqual(methods(), ["PUT", "POST"]);
	});

	// list_audit_logs masks the bare `key` on a virtual key write, so a body
	// replayed from the audit log carries the marker.
	it("virtual key writes refuse a masked key", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				keyTool("update_virtual_key")({
					slug: "vk-1",
					key: REDACTED,
					credit_limit: 5,
				}),
			["key"],
		);
		await assertRejectedBeforeNetwork(
			() =>
				keyTool("create_virtual_key")({
					name: "copy",
					provider: "openai",
					key: REDACTED,
				}),
			["key"],
		);
	});
});

describe("organisation auth settings writes reject the redaction marker", () => {
	// list_audit_logs masks client_secret, so a replayed body would overwrite
	// the stored SSO secret.
	it("refuses a masked client_secret and names the field", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				organisationTool("update_organisation_auth_settings")({
					sso_settings: { type: "oidc", client_secret: REDACTED },
				}),
			["sso_settings.client_secret"],
		);
	});

	it("refuses a masked URL in issuer_url", async () => {
		await assertRejectedBeforeNetwork(
			() =>
				organisationTool("update_organisation_auth_settings")({
					sso_settings: { issuer_url: `https://${REDACTED}@idp.example` },
				}),
			["sso_settings.issuer_url"],
		);
	});

	it("still sends a real client_secret unchanged", async () => {
		writeResponse = {
			object: "organisation_auth_settings",
			is_email_enabled: 1,
			is_social_enabled: 0,
			is_sso_enabled: 1,
			disable_auto_provision_user: 0,
			oauth_pattern: null,
			session_settings: null,
		};
		const settings = {
			sso_settings: { type: "oidc", client_secret: "real-client-secret" },
		};
		await organisationTool("update_organisation_auth_settings")(settings);

		assert.deepEqual(methods(), ["PUT"]);
		assert.deepEqual(calls[0]?.body, settings);
	});
});

type Node = Record<string, unknown>;

/** A schema whose credential-named properties hold no values. */
const plainSchema = {
	type: "object",
	properties: {
		password: { type: "string", minLength: 8, description: "Login" },
		api_key: { type: "string" },
	},
	required: ["password"],
};

/** The same property with a made-up credential everywhere a value can sit. */
const loadedSchema = {
	type: "object",
	properties: {
		password: {
			type: "string",
			default: "made-up-default-301",
			const: "made-up-const-302",
			examples: ["made-up-example-303"],
			value: "made-up-unknown-304",
		},
		api_key: ["made-up-not-a-schema-305"],
	},
};

const maskedSchema = {
	type: "object",
	properties: {
		password: {
			type: "string",
			default: REDACTED,
			const: REDACTED,
			examples: [REDACTED],
			value: REDACTED,
		},
		api_key: REDACTED,
	},
};

const tools = (tool: Node) => ({ override_params: { tools: [tool] } });
const hook = (id: string, parameters: Node) => [
	{ id: "h", type: "guardrail", checks: [{ id, parameters }] },
];
const override = (params: Node) => ({ override_params: params });

/** Every place a config or target holds a JSON schema. */
const SCHEMA_PLACES: Array<[string, (schema: unknown) => Node]> = [
	[
		"override_params.response_format.json_schema.schema",
		(schema) =>
			override({
				response_format: {
					type: "json_schema",
					json_schema: { name: "a", schema },
				},
			}),
	],
	[
		"override_params.response_format.schema",
		(schema) => override({ response_format: { type: "json_object", schema } }),
	],
	[
		"override_params.tools[0].function.parameters",
		(parameters) =>
			tools({ type: "function", function: { name: "f", parameters } }),
	],
	[
		"override_params.tools[0].parameters",
		(parameters) => tools({ type: "function", name: "f", parameters }),
	],
	[
		"override_params.tools[0].input_schema",
		(input_schema) => tools({ name: "f", input_schema }),
	],
	[
		"override_params.functions[0].parameters",
		(parameters) => override({ functions: [{ name: "f", parameters }] }),
	],
	["override_params.guided_json", (guided_json) => override({ guided_json })],
	[
		"override_params.structured_outputs.json",
		(json) => override({ structured_outputs: { json } }),
	],
	[
		"default_params.structured_outputs.json",
		(json) => ({ default_params: { structured_outputs: { json } } }),
	],
	[
		"override_params.generationConfig.responseFormat.text.schema",
		(schema) =>
			override({ generationConfig: { responseFormat: { text: { schema } } } }),
	],
	[
		"default_params.generationConfig.responseFormat.text.schema",
		(schema) => ({
			default_params: {
				generationConfig: { responseFormat: { text: { schema } } },
			},
		}),
	],
	[
		"override_params.generationConfig.responseSchema",
		(responseSchema) => override({ generationConfig: { responseSchema } }),
	],
	[
		"override_params.generationConfig.responseJsonSchema",
		(responseJsonSchema) =>
			override({ generationConfig: { responseJsonSchema } }),
	],
	[
		"override_params.output_format.schema",
		(schema) => override({ output_format: { type: "json_schema", schema } }),
	],
	[
		"override_params.output_config.format.schema",
		(schema) => override({ output_config: { format: { schema } } }),
	],
	[
		"override_params.text.format.schema",
		(schema) => override({ text: { format: { schema } } }),
	],
	[
		"default_params.response_format.json_schema.schema",
		(schema) => ({
			default_params: { response_format: { json_schema: { schema } } },
		}),
	],
	[
		"default_params.tools[0].function.parameters",
		(parameters) => ({
			default_params: { tools: [{ function: { parameters } }] },
		}),
	],
	[
		"before_request_hooks[0].checks[0].parameters.schema",
		(schema) => ({
			before_request_hooks: hook("default.jsonSchema", { schema }),
		}),
	],
	[
		"after_request_hooks[0].checks[0].parameters.jsonSchema",
		(jsonSchema) => ({
			after_request_hooks: hook("default.jsonSchema", { jsonSchema }),
		}),
	],
	[
		'input_guardrails[0]["default.jsonSchema"].schema',
		(schema) => ({
			input_guardrails: [{ "default.jsonSchema": { schema }, deny: true }],
		}),
	],
	[
		"output_guardrails[0].jsonSchema.schema",
		(schema) => ({
			output_guardrails: ["guardrail-slug", { jsonSchema: { schema } }],
		}),
	],
	[
		"output_guardrails[0].mine.schema",
		(schema) => ({
			output_guardrails: [{ mine: { id: "default.jsonSchema", schema } }],
		}),
	],
];

// What a read shows beside the schemas, all of it masked as it always was.
const storedNeighbours = {
	provider: "openai",
	api_key: "made-up-provider-key-311",
	virtual_key: "vk-slug-312",
	custom_host: "https://u:made-up-host-313@llm.example/v1",
	forward_headers: ["x-session"],
	custom_headers: { "x-auth": "made-up-header-314" },
	metadata: {
		password: { type: "made-up-metadata-315" },
		properties: { password: { type: "made-up-metadata-316" } },
	},
};
const shownNeighbours = {
	provider: "openai",
	api_key: REDACTED,
	virtual_key: "vk-slug-312",
	custom_host: `https://${REDACTED}@llm.example/v1`,
	forward_headers: ["x-session"],
	custom_headers: { "x-auth": REDACTED },
	metadata: {
		password: REDACTED,
		properties: { password: REDACTED },
	},
};

const storedConfigRecord = (config: unknown) => ({
	id: "cfg-1",
	slug: "pc-demo",
	name: "demo",
	status: "active",
	config,
});

/** `config` as get_config shows it, checked against list_config_versions. */
async function readConfig(config: unknown): Promise<Node> {
	getResponse = storedConfigRecord(JSON.stringify(config));
	const got = parseToolResult(
		await configTool("get_config")({ slug: "pc-demo" }),
	).config as Node;

	getResponse = {
		total: 1,
		data: [{ version_id: "v1", config: JSON.stringify(config) }],
	};
	const listed = parseToolResult(
		await configTool("list_config_versions")({ slug: "pc-demo" }),
	);
	const [version] = listed.versions as Array<{ config: Node }>;
	assert.deepEqual(version?.config, got);
	return got;
}

const nested = (target: Node, neighbours: Node) => ({
	...neighbours,
	strategy: { mode: "fallback" },
	targets: [{ strategy: { mode: "loadbalance" }, targets: [target] }],
});

describe("a config's JSON schemas on read", () => {
	for (const [label, at] of SCHEMA_PLACES) {
		it(`shows a credential-named property in ${label} and writes it back`, async () => {
			const stored = nested(at(plainSchema), at(plainSchema));
			const shown = await readConfig(stored);
			assert.deepEqual(shown, stored);

			for (const write of ["update_config", "create_config"]) {
				calls = [];
				getResponse = storedConfigRecord(stored);
				writeResponse = { id: "cfg-1", version_id: "v2" };
				await configTool(write)({
					slug: "pc-demo",
					name: "demo",
					targets: shown.targets,
				});
				const sent = calls.find((call) => call.method !== "GET")?.body as {
					config: Node;
				};
				assert.deepEqual(sent.config.targets, stored.targets);
			}
		});

		it(`masks the values in ${label} and refuses them on write`, async () => {
			const shown = await readConfig(
				nested(
					{ ...at(loadedSchema), ...storedNeighbours },
					{ ...at(loadedSchema), ...storedNeighbours },
				),
			);

			assert.deepEqual(
				shown,
				nested(
					{ ...at(maskedSchema), ...shownNeighbours },
					{ ...at(maskedSchema), ...shownNeighbours },
				),
			);
			assert.ok(!JSON.stringify(shown).includes("made-up-"));
			calls = [];
			for (const dry_run of [false, true]) {
				await assert.rejects(
					configTool("update_config")({
						slug: "pc-demo",
						targets: [at(maskedSchema)],
						dry_run,
					}),
					/Refusing to send \[REDACTED\]/,
				);
			}
			assert.equal(calls.length, 0);
		});

		it(`reads ${label} the same way in a dry run`, async () => {
			const stored = nested(at(loadedSchema), storedNeighbours);
			getResponse = storedConfigRecord(stored);
			const dry = parseToolResult(
				await configTool("update_config")({
					slug: "pc-demo",
					targets: [at(plainSchema)],
					dry_run: true,
				}),
			) as {
				would_send: { config: Node };
				current: { config: Node };
				changes: Array<{ path: string; before?: unknown; after?: unknown }>;
			};
			const masked = nested(at(maskedSchema), shownNeighbours);

			assert.deepEqual(dry.current.config, masked);
			assert.deepEqual(dry.would_send.config, {
				...shownNeighbours,
				strategy: { mode: "fallback" },
				targets: [at(plainSchema)],
			});
			assert.ok(!JSON.stringify(dry).includes("made-up-"));
			// The nested target goes, and the schema comes in one level up, so each
			// change holds what `current` or `would_send` holds at its path.
			const [was] = masked.targets as Node[];
			const [now] = dry.would_send.config.targets as Node[];
			for (const change of dry.changes) {
				assert.ok(change.path.startsWith("config.targets[0]"), change.path);
			}
			assert.deepEqual(
				dry.changes.find(
					(change) => change.path === "config.targets[0].targets",
				),
				{
					path: "config.targets[0].targets",
					op: "remove",
					before: was?.targets,
				},
			);
			const added = Object.keys(now ?? {})[0] as string;
			assert.deepEqual(
				dry.changes.find(
					(change) => change.path === `config.targets[0].${added}`,
				)?.after,
				now?.[added],
			);
		});
	}

	it("lists a changed schema value and keyword as the reads show them", async () => {
		const target = (value: string, minLength: number) =>
			override({
				response_format: {
					json_schema: {
						schema: {
							properties: {
								password: { type: "string", minLength, default: value },
								auth: { type: "string", default: value },
							},
						},
					},
				},
			});
		getResponse = storedConfigRecord({
			targets: [target("made-up-old-321", 8)],
		});
		const dry = parseToolResult(
			await configTool("update_config")({
				slug: "pc-demo",
				targets: [target("made-up-new-322", 12)],
				dry_run: true,
			}),
		);
		const AT =
			"config.targets[0].override_params.response_format.json_schema.schema.properties";

		assert.deepEqual(dry.changes, [
			{
				path: `${AT}.auth.default`,
				op: "replace",
				before: REDACTED,
				after: REDACTED,
			},
			{
				path: `${AT}.password.default`,
				op: "replace",
				before: REDACTED,
				after: REDACTED,
			},
			{ path: `${AT}.password.minLength`, op: "replace", before: 8, after: 12 },
		]);
	});

	// Nothing here is a known place for a schema, so it reads as any value does.
	const credential = { password: { type: "made-up-lookalike-331" } };
	const lookalike = { type: "object", properties: credential };
	const hidden = { type: "object", properties: { password: REDACTED } };
	const NOT_SCHEMAS: Array<[string, (value: unknown) => Node]> = [
		["a schema key of its own", (schema) => ({ schema })],
		["a parameters key of its own", (parameters) => ({ parameters })],
		["override_params.schema", (schema) => override({ schema })],
		["override_params.parameters", (parameters) => override({ parameters })],
		[
			"response_format.json_schema with no schema member",
			(json_schema) => override({ response_format: { json_schema } }),
		],
		[
			"a tool's parameters with no function type",
			(parameters) => tools({ name: "f", parameters }),
		],
		[
			"another type of tool's parameters",
			(parameters) => tools({ type: "mcp", parameters }),
		],
		["a tool's inputSchema", (inputSchema) => tools({ inputSchema })],
		[
			"function_declarations",
			(parameters) => tools({ function_declarations: [{ parameters }] }),
		],
		[
			"a logged stream event's response",
			(schema) => override({ response: { text: { format: { schema } } } }),
		],
		[
			"metadata",
			(schema) => ({
				metadata: { response_format: { json_schema: { schema } } },
			}),
		],
		[
			"another check's schema",
			(schema) => ({
				before_request_hooks: hook("default.webhook", { schema }),
			}),
		],
		[
			"a raw check with no plugin name",
			(schema) => ({
				before_request_hooks: hook("jsonSchema", { schema }),
			}),
		],
		[
			"another guardrail check's schema",
			(schema) => ({
				input_guardrails: [{ "default.webhook": { schema } }],
			}),
		],
		[
			"a guardrail key renamed by its id",
			(schema) => ({
				input_guardrails: [{ jsonSchema: { id: "default.webhook", schema } }],
			}),
		],
		[
			"a guardrail action",
			(schema) => ({
				input_guardrails: [{ on_fail: { id: "default.jsonSchema", schema } }],
			}),
		],
		[
			"a mutator",
			(schema) => ({ input_mutators: [{ jsonSchema: { schema } }] }),
		],
	];
	for (const [label, at] of NOT_SCHEMAS) {
		it(`keeps ${label} masked`, async () => {
			const stored = nested(at(lookalike), at(lookalike));

			assert.deepEqual(
				await readConfig(stored),
				nested(at(hidden), at(hidden)),
			);
		});
	}

	it("keeps a guardrail check under a credential name masked whole", async () => {
		const shown = await readConfig({
			input_guardrails: [
				{ api_key: { id: "default.jsonSchema", schema: lookalike } },
			],
		});

		assert.deepEqual(shown, { input_guardrails: [{ api_key: REDACTED }] });
	});

	it("leaves a schema sent as a JSON string as it was", async () => {
		const stored = override({ guided_json: JSON.stringify(loadedSchema) });

		assert.deepEqual(await readConfig(stored), stored);
	});

	it("leaves a structured_outputs.json sent as a JSON string as it was", async () => {
		const stored = override({
			structured_outputs: { json: JSON.stringify(loadedSchema) },
		});

		assert.deepEqual(await readConfig(stored), stored);
	});

	it("keeps a schema nested past the depth cap masked", async () => {
		let target: Node = override({ guided_json: loadedSchema });
		for (let level = 0; level < 40; level += 1) target = { targets: [target] };

		const shown = JSON.stringify(await readConfig(target));

		assert.ok(!shown.includes("made-up-"));
		assert.ok(!shown.includes("properties"));
	});
});

// Only the list's member name marks its strings as hosts or URLs.
describe("a list of hosts or URLs with no scheme", () => {
	const host = "svcuser:made-up-list-371@llm.example";
	const hidden = `${REDACTED}@llm.example`;
	const url = "/v1?api_key=made-up-list-372&mode=a";
	const hiddenUrl = `/v1?api_key=${REDACTED}&mode=a`;
	const stored = {
		custom_host: [host, "llm.example"],
		customHost: [host],
		host: [[host]],
		url: [url],
		uri: [url],
		endpoint: [[url]],
		base_url: [url, "https://a.example/v1"],
	};
	const shown = {
		custom_host: [hidden, "llm.example"],
		customHost: [hidden],
		host: [[hidden]],
		url: [hiddenUrl],
		uri: [hiddenUrl],
		endpoint: [[hiddenUrl]],
		base_url: [hiddenUrl, "https://a.example/v1"],
	};
	// No credential, or no member name that makes it a host or a URL.
	const plain = {
		custom_host: ["llm.example", "llm.example:8080/v1"],
		host: [["*.example.com", "10.0.0.1"]],
		url: ["/v1/chat?mode=a", "https://a.example", "a.example/x@y"],
		endpoint: ["", null, 3, true],
		allowed: [host, url],
		description: [host],
		dependentRequired: { host: ["@type", "@context"] },
	};

	it("is masked on get_config and list_config_versions", async () => {
		assert.deepEqual(await readConfig({ targets: [stored, plain] }), {
			targets: [shown, plain],
		});
	});

	it("is masked inside a config's JSON schemas", async () => {
		const schema = (members: unknown) => ({
			override_params: {
				guided_json: {
					type: "object",
					properties: members,
					...(members as object),
				},
			},
		});

		assert.deepEqual(await readConfig(schema(stored)), schema(shown));
		assert.deepEqual(await readConfig(schema(plain)), schema(plain));
	});

	it("is masked in a tool definition's schema", () => {
		assert.deepEqual(redactToolDefinition({ parameters: stored }), {
			parameters: shown,
		});
		assert.deepEqual(redactToolDefinition({ parameters: plain }), {
			parameters: plain,
		});
	});

	it("is masked under a property named for one in a tool's schema", () => {
		const url = "h.example?api_key=made-up-list-373";
		const hidden = `h.example?api_key=${REDACTED}`;
		for (const keyword of ["properties", "dependentRequired", "$defs"]) {
			const parameters = (list: string[]) => ({
				[keyword]: { endpoint: list },
			});

			assert.deepEqual(
				redactToolDefinition({ parameters: parameters([url]) }),
				{ parameters: parameters([hidden]) },
			);
		}
		// Schema words and the names they list aren't URLs with a credential.
		const words = {
			type: "object",
			required: ["endpoint", "url"],
			properties: { endpoint: { type: "string", enum: ["a", "b"] } },
			dependentRequired: { url: ["region", "@type"], host: ["@id"] },
			dependencies: { headers: ["authorization"] },
		};
		assert.deepEqual(redactToolDefinition({ parameters: words }), {
			parameters: words,
		});
	});

	it("is masked on get_guardrail and get_integration", async () => {
		getResponse = {
			id: "g",
			checks: [{ id: "default.webhook", parameters: stored }],
			actions: plain,
		};
		const guardrail = parseToolResult(
			await guardrailTool("get_guardrail")({ guardrail_id: "g" }),
		) as { checks: Array<{ parameters: unknown }>; actions: unknown };
		getResponse = { slug: "i", configurations: stored };
		const integration = parseToolResult(
			await integrationTool("get_integration")({ slug: "i" }),
		);

		assert.deepEqual(guardrail.checks[0]?.parameters, shown);
		assert.deepEqual(guardrail.actions, plain);
		assert.deepEqual(integration.configurations, shown);
	});

	it("masks a host list in a log", () => {
		const hosts = (all: typeof stored | typeof shown) => ({
			custom_host: all.custom_host,
			customHost: all.customHost,
			host: all.host,
		});

		assert.deepEqual(redactLogHeaders({ request: hosts(stored) }), {
			request: hosts(shown),
		});
		assert.deepEqual(
			redactLogHeaders({ custom_host: plain.custom_host, host: plain.host }),
			{ custom_host: plain.custom_host, host: plain.host },
		);
	});

	it("still walks an object in a host list", () => {
		const log = {
			host: [{ headers: { authorization: "made-up-list-373" } }],
		};

		assert.deepEqual(redactLogHeaders(log), {
			host: [{ headers: { authorization: REDACTED } }],
		});
	});

	it("shows the same in a dry run's changes", async () => {
		const target = (hosts: string[]) => ({ custom_host: hosts });
		getResponse = storedConfigRecord({ targets: [target(["a.example"])] });
		const dry = parseToolResult(
			await configTool("update_config")({
				slug: "pc-demo",
				targets: [target([host])],
				dry_run: true,
			}),
		);

		assert.deepEqual(dry.changes, [
			{
				path: "config.targets[0].custom_host[0]",
				op: "replace",
				before: "a.example",
				after: hidden,
			},
		]);
		assert.ok(!JSON.stringify(dry).includes("made-up-"));
	});

	it("is refused on write with the mask in it", async () => {
		for (const dry_run of [false, true]) {
			await assert.rejects(
				configTool("update_config")({
					slug: "pc-demo",
					targets: [redactCredentials(stored)],
					dry_run,
				}),
				/Refusing to send \[REDACTED\]/,
			);
		}
		assert.equal(calls.length, 0);
	});

	// A URL member is one URL from end to end, so a name in it can hold a space.
	it("finds the mask a list's name puts there", () => {
		const masked = redactCredentials({ url: ["/v1?my api_key=made-up-374"] });

		assert.deepEqual(masked, { url: [`/v1?my api_key=${REDACTED}`] });
		assert.deepEqual(findRedactedMarkers(masked), ["url[0]"]);
		assert.deepEqual(
			findRedactedMarkers({ notes: [`/v1?my api_key=${REDACTED}`] }),
			[],
		);
	});
});
