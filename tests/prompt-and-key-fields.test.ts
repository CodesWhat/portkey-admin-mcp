/**
 * Fields the prompt, key, provider and workspace tools used to drop without a
 * word. Drives a real createMcpServer through an in-memory client, so the input
 * schemas run the way they do for a caller, and asserts the body on the wire.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { mergeUsageLimitsUpdate } from "../src/lib/limits.js";
import { createMcpServer } from "../src/lib/mcp-server.js";

const ORIGINAL_ENV = { ...process.env };

const MARKER = "[REDACTED]";

type Json = Record<string, unknown>;
type Call = { method: string; path: string; body?: Json };

let originalFetch: typeof globalThis.fetch;
let calls: Call[];
/** What a GET on a path returns; anything else reads as `storedRecord`. */
let routes: Record<string, unknown>;
let storedRecord: unknown;
let readFailure: boolean;
let writeFailure: string | undefined;

beforeEach(() => {
	process.env.PORTKEY_API_KEY = "test-key-prompt-and-key-fields";
	delete process.env.PORTKEY_TOOL_DOMAINS;
	originalFetch = globalThis.fetch;
	calls = [];
	routes = {};
	storedRecord = {};
	readFailure = false;
	writeFailure = undefined;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		const body =
			init?.body === undefined
				? undefined
				: (JSON.parse(String(init.body)) as Json);
		const path = new URL(String(input)).pathname;
		calls.push({ method, path, body });
		if (method === "GET") {
			if (readFailure) {
				return Response.json(
					{ error: { message: "not allowed to read" } },
					{ status: 403 },
				);
			}
			return Response.json(routes[path] ?? storedRecord);
		}
		if (writeFailure !== undefined) {
			return Response.json(
				{ error: { message: writeFailure } },
				{ status: 400 },
			);
		}
		return Response.json({
			id: "id-1",
			slug: "s",
			version_id: "v-1",
			prompt_version_id: "v-2",
			success: true,
			data: { slug: "vk-1", messages: [] },
			choices: [],
			defaults: null,
			users: [],
		});
	}) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
	process.env = { ...ORIGINAL_ENV };
});

async function withClient<T>(
	run: (client: Client) => Promise<T>,
	toolMode?: "discover",
): Promise<T> {
	const { server } = createMcpServer({
		toolDomains: ["prompts", "keys", "providers", "workspaces", "configs"],
		...(toolMode ? { toolMode } : {}),
	});
	const client = new Client({ name: "fields-test", version: "1.0.0" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		return await run(client);
	} finally {
		await Promise.allSettled([client.close(), server.close()]);
	}
}

async function callTool(
	name: string,
	args: Json,
	toolMode?: "discover",
): Promise<{ isError: boolean; text: string; data: Json }> {
	const result = (await withClient(
		(client) => client.callTool({ name, arguments: args }),
		toolMode,
	)) as { isError?: boolean; structuredContent?: { data?: Json } };
	return {
		isError: result.isError === true,
		text: JSON.stringify(result),
		data: result.structuredContent?.data ?? {},
	};
}

async function ok(name: string, args: Json): Promise<Json> {
	const result = await callTool(name, args);
	assert.equal(result.isError, false, result.text);
	return result.data;
}

async function refused(
	name: string,
	args: Json,
	message: RegExp,
): Promise<void> {
	const result = await callTool(name, args);
	assert.equal(result.isError, true, result.text);
	assert.match(result.text, message);
}

/** Refused before anything goes over the wire. */
async function refusedUnsent(
	name: string,
	args: Json,
	message: RegExp,
): Promise<void> {
	calls = [];
	await refused(name, args, message);
	assert.deepEqual(calls, [], `${name} must not send anything`);
}

function writes(): Call[] {
	return calls.filter((call) => call.method !== "GET");
}

function reads(): Call[] {
	return calls.filter((call) => call.method === "GET");
}

function sentBody(): Json {
	const [write, ...more] = writes();
	assert.ok(write?.body, "expected a write");
	assert.equal(more.length, 0, "expected exactly one write");
	return write.body;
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

// ===== 1 and 2: prompt tools and functions =====

function strictTools(): Json[] {
	return [
		{
			type: "function",
			cache_control: { type: "ephemeral" },
			function: {
				name: "login",
				description: "Log in",
				strict: true,
				x_vendor: { keep: 1 },
				parameters: {
					type: "object",
					properties: {
						password: { type: "string", description: "Account password" },
						api_key: { type: "string" },
					},
					required: ["password", "api_key"],
					additionalProperties: false,
				},
			},
		},
	];
}

function strictFunctions(): Json[] {
	return [
		{
			name: "f",
			strict: true,
			cache_control: { type: "ephemeral" },
			parameters: { type: "object" },
		},
	];
}

const CREATE_ARGS = {
	name: "P",
	collection_id: "c1",
	string: "hi",
	parameters: { model: "m" },
	virtual_key: "vk",
	model: "m",
};

const MIGRATE_ARGS = {
	name: "P",
	app: "a",
	env: "dev",
	collection_id: "c1",
	string: "hi",
	parameters: {},
	virtual_key: "vk",
};

function promptRecord(extra: Json = {}): Json {
	return {
		id: "p1",
		name: "P",
		slug: "p",
		collection_id: "c1",
		string: "hi",
		parameters: {},
		virtual_key: "vk",
		prompt_version_id: "v-1",
		prompt_version: 1,
		template_metadata: { app: "a", env: "dev" },
		created_at: "2026-01-01T00:00:00Z",
		last_updated_at: "2026-01-01T00:00:00Z",
		...extra,
	};
}

function storePrompt(extra: Json = {}): void {
	routes = {
		"/v1/prompts": { total: 1, data: [{ id: "p1", name: "P", slug: "p" }] },
		"/v1/prompts/p1": promptRecord(extra),
		"/v1/prompts/p1/versions": { object: "list", total: 0, data: [] },
		"/v1/prompts/p1/versions/v-1": promptRecord(extra),
	};
}

describe("prompt tools and functions are sent whole", () => {
	it("create_prompt keeps strict, cache_control and unlisted keys", async () => {
		await ok("create_prompt", {
			...CREATE_ARGS,
			tools: strictTools(),
			functions: strictFunctions(),
		});

		assert.deepEqual(sentBody().tools, strictTools());
		assert.deepEqual(sentBody().functions, strictFunctions());
	});

	it("update_prompt keeps them, and a tool type other than function", async () => {
		const tools = [
			...strictTools(),
			{ type: "web_search_20250305", name: "web_search", max_uses: 3 },
		];
		await ok("update_prompt", { prompt_id: "p1", tools });

		assert.deepEqual(sentBody().tools, tools);
	});

	it("a function tool still needs its function", async () => {
		await refusedUnsent(
			"create_prompt",
			{ ...CREATE_ARGS, tools: [{ type: "function" }] },
			/function is required/,
		);
		await refusedUnsent(
			"create_prompt",
			{ ...CREATE_ARGS, tools: [{ type: "function", function: null }] },
			/function is required/,
		);
	});

	it("migrate_prompt is unchanged when the stored tools match", async () => {
		storePrompt({ tools: strictTools(), functions: strictFunctions() });
		const data = await ok("migrate_prompt", {
			...MIGRATE_ARGS,
			tools: strictTools(),
			functions: strictFunctions(),
		});

		assert.equal(data.action, "unchanged");
		assert.deepEqual(writes(), []);
	});

	it("migrate_prompt writes a new version when strict is added", async () => {
		const loose = strictTools();
		delete (loose[0] as { function: Json }).function.strict;
		storePrompt({ tools: loose });
		const data = await ok("migrate_prompt", {
			...MIGRATE_ARGS,
			tools: strictTools(),
		});

		assert.equal(data.action, "updated");
		assert.deepEqual(sentBody().tools, strictTools());
	});
});

describe("prompt reads return the definitions", () => {
	const nonFunction = { type: "web_search_20250305", name: "web_search" };

	it("get_prompt_version returns them, ready to write back", async () => {
		const tools = [...strictTools(), nonFunction];
		storePrompt({ tools, functions: strictFunctions() });
		const version = (
			await ok("get_prompt_version", { prompt_id: "p1", version_id: "v-1" })
		).version as Json;

		assert.deepEqual(version.tools, tools);
		assert.deepEqual(version.functions, strictFunctions());
		assert.deepEqual(version.tool_names, ["login", "web_search_20250305"]);
		assert.deepEqual(version.function_names, ["f"]);
		calls = [];

		await ok("update_prompt", {
			prompt_id: "p1",
			tools: version.tools,
			functions: version.functions,
		});
		assert.deepEqual(sentBody().tools, tools);
	});

	it("get_prompt returns them for the current version", async () => {
		storePrompt({ tools: strictTools(), functions: strictFunctions() });
		const current = (await ok("get_prompt", { prompt_id: "p1" }))
			.current_version as Json;

		assert.deepEqual(current.tools, strictTools());
		assert.deepEqual(current.functions, strictFunctions());
		assert.equal(current.has_tools, true);
		assert.equal(current.has_functions, true);
	});

	it("masks what holds a secret and leaves parameter schemas readable", async () => {
		storePrompt({
			tools: [
				{
					type: "mcp",
					server_url: "https://user:pw-in-url@mcp.example.com/sse",
					headers: { "x-anything": "header-secret" },
					authorization: "auth-secret",
				},
				{
					type: "function",
					function: {
						name: "f",
						parameters: {
							type: "object",
							properties: {
								password: {
									type: "string",
									default: "default-secret",
									enum: ["readable-choice"],
								},
								api_key: {
									type: "object",
									properties: {
										value: { type: "string", const: "const-secret" },
									},
								},
								region: { type: "string", default: "eu" },
								options: {
									type: "object",
									default: { api_key: "nested-secret" },
								},
							},
							$defs: { secret: { type: "string", examples: ["ex-secret"] } },
						},
					},
				},
			],
		});
		const result = await callTool("get_prompt_version", {
			prompt_id: "p1",
			version_id: "v-1",
		});

		for (const secret of [
			"pw-in-url",
			"header-secret",
			"auth-secret",
			"default-secret",
			"const-secret",
			"nested-secret",
			"ex-secret",
		]) {
			assert.ok(!result.text.includes(secret), `${secret} leaked`);
		}
		const tools = (result.data.version as Json).tools as Json[];
		const parameters = (tools[1] as { function: Json }).function
			.parameters as Json;
		assert.deepEqual(parameters.properties, {
			password: { type: "string", default: MARKER, enum: ["readable-choice"] },
			api_key: {
				type: "object",
				properties: { value: { type: "string", const: MARKER } },
			},
			region: { type: "string", default: "eu" },
			options: { type: "object", default: { api_key: MARKER } },
		});
	});
});

describe("prompt writes refuse the redaction marker in tools and functions", () => {
	const masked = [
		{ type: "mcp", server_url: "https://x.example", authorization: MARKER },
	];

	for (const [name, args] of [
		["create_prompt", CREATE_ARGS],
		["create_prompt", { ...CREATE_ARGS, dry_run: true }],
		["update_prompt", { prompt_id: "p1" }],
		["update_prompt", { prompt_id: "p1", dry_run: true }],
		["migrate_prompt", MIGRATE_ARGS],
	] as const) {
		it(`${name}${"dry_run" in args ? " dry_run" : ""}`, async () => {
			await refusedUnsent(
				name,
				{ ...args, tools: masked },
				/Refusing to send \[REDACTED\] at tools\[0\]\.authorization/,
			);
			await refusedUnsent(
				name,
				{ ...args, functions: [{ name: "f", api_key: MARKER }] },
				/functions\[0\]\.api_key/,
			);
		});
	}

	it("still accepts prompt text that mentions it", async () => {
		await ok("create_prompt", {
			...CREATE_ARGS,
			string: MARKER,
			tools: [
				{
					type: "function",
					function: { name: "f", description: `Never print ${MARKER}` },
				},
			],
		});

		assert.equal(sentBody().string, MARKER);
	});
});

// ===== 3: hyperparameters and billing metadata =====

const HYPERPARAMETERS = {
	temperature: 0,
	response_format: { type: "json_object" },
	max_completion_tokens: 5,
	seed: 1,
	stop: "END",
	logprobs: true,
};

const METADATA = { client_id: "c", app: "sample-app", env: "dev" };

describe("hyperparameters and billing metadata", () => {
	it("run_prompt_completion sends every hyperparameter and custom metadata", async () => {
		const metadata = { ...METADATA, team: "t", _user: "u" };
		await ok("run_prompt_completion", {
			prompt_id: "p",
			variables: { a: "b" },
			metadata,
			hyperparameters: HYPERPARAMETERS,
		});

		assert.deepEqual(sentBody(), {
			...HYPERPARAMETERS,
			variables: { a: "b" },
			metadata,
			stream: false,
		});
	});

	it("render_prompt sends every hyperparameter", async () => {
		await ok("render_prompt", {
			prompt_id: "p",
			variables: {},
			hyperparameters: { ...HYPERPARAMETERS, stop: ["a", "b"] },
		});

		assert.deepEqual(sentBody(), {
			...HYPERPARAMETERS,
			stop: ["a", "b"],
			variables: {},
		});
	});

	for (const field of ["variables", "stream", "metadata"]) {
		it(`a hyperparameter can't set ${field}`, async () => {
			const hyperparameters = { [field]: field === "stream" ? true : {} };
			await refusedUnsent(
				"run_prompt_completion",
				{
					prompt_id: "p",
					variables: {},
					metadata: METADATA,
					hyperparameters,
				},
				new RegExp(`hyperparameters can't set ${field}`),
			);
			await refusedUnsent(
				"render_prompt",
				{ prompt_id: "p", variables: {}, hyperparameters },
				new RegExp(`hyperparameters can't set ${field}`),
			);
		});
	}

	it("a custom metadata value must be a string", async () => {
		await refusedUnsent(
			"run_prompt_completion",
			{ prompt_id: "p", variables: {}, metadata: { ...METADATA, n: 1 } },
			/metadata\.n/,
		);
		await refused("validate_completion_metadata", { ...METADATA, n: 1 }, /n:/);
	});

	it("validate_completion_metadata keeps custom keys", async () => {
		const data = await ok("validate_completion_metadata", {
			...METADATA,
			team: "t",
		});

		assert.equal(data.valid, true);
		assert.deepEqual(data.metadata, { ...METADATA, team: "t" });
	});
});

// ===== 4: nested argument names on create =====

const API_KEY_ARGS = {
	type: "organisation",
	sub_type: "service",
	name: "k",
	scopes: ["logs.read"],
};

const PROVIDER_ARGS = { name: "p", integration_id: "openai" };

const NESTED: Array<[tool: string, args: Json, name: string, flat: RegExp]> = [
	[
		"create_api_key",
		API_KEY_ARGS,
		"usage_limits",
		/credit_limit, alert_threshold, usage_limit_type, periodic_reset/,
	],
	[
		"create_api_key",
		API_KEY_ARGS,
		"defaults",
		/default_config_id, default_metadata or default_allow_config_override/,
	],
	["create_provider", PROVIDER_ARGS, "usage_limits", /credit_limit/],
	[
		"create_provider",
		PROVIDER_ARGS,
		"rate_limits",
		/rate_limit_value and rate_limit_unit/,
	],
	["create_workspace", { name: "w" }, "defaults", /metadata and is_default/],
];

describe("create tools refuse the nested names they don't take", () => {
	for (const [tool, args, name, flat] of NESTED) {
		it(`${tool} ${name}`, async () => {
			calls = [];
			const result = await callTool(tool, {
				...args,
				[name]: { credit_limit: 5 },
			});

			assert.equal(result.isError, true, result.text);
			assert.match(result.text, new RegExp(`doesn't take ${name}`));
			assert.match(result.text, flat);
			assert.deepEqual(calls, []);
		});
	}

	it("tools/list doesn't advertise the refused names", async () => {
		const { tools } = await withClient((client) => client.listTools());
		const properties = (name: string) =>
			Object.keys(
				(tools.find((tool) => tool.name === name)?.inputSchema.properties ??
					{}) as Json,
			);

		for (const [tool, , name] of NESTED) {
			assert.ok(!properties(tool).includes(name), `${tool} lists ${name}`);
		}
		for (const name of ["awsAccessKeyId", "vertexRegion"]) {
			assert.ok(!properties("create_virtual_key").includes(name));
		}
		assert.ok(properties("create_api_key").includes("rate_limits"));
		assert.ok(properties("create_workspace").includes("usage_limits"));
	});

	it("discover mode's call_tool refuses them too", async () => {
		const result = await callTool(
			"call_tool",
			{
				name: "create_api_key",
				arguments: { ...API_KEY_ARGS, usage_limits: { credit_limit: 5 } },
			},
			"discover",
		);

		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /doesn't take usage_limits/);
		assert.deepEqual(calls, []);

		const described = await callTool(
			"describe_tool",
			{ name: "create_api_key" },
			"discover",
		);
		assert.match(described.text, /default_config_id/);
		assert.doesNotMatch(described.text, /usage_limits/);
	});
});

// ===== 5: virtual key provider credentials =====

const PROVIDER_CREDENTIALS = {
	aws_auth_type: "accessKey",
	aws_access_key_id: "AKIA-EXAMPLE-ID-1",
	aws_secret_access_key: "aws-secret-value-1",
	aws_region: "us-east-1",
	aws_role_arn: "arn:aws:iam::1:role/r",
	aws_external_id: "external-id-value-1",
	vertex_project_id: "proj",
	vertex_region: "us-central1",
	vertex_service_account_json: { private_key: "vertex-private-value-1" },
	workers_ai_account_id: "acct",
};

const WIRE_CREDENTIALS = {
	awsAuthType: "accessKey",
	awsAccessKeyId: "AKIA-EXAMPLE-ID-1",
	awsSecretAccessKey: "aws-secret-value-1",
	awsRegion: "us-east-1",
	awsRoleArn: "arn:aws:iam::1:role/r",
	awsExternalId: "external-id-value-1",
	vertexProjectId: "proj",
	vertexRegion: "us-central1",
	vertexServiceAccountJson: { private_key: "vertex-private-value-1" },
	workersAiAccountId: "acct",
};

const SECRET_VALUES = [
	"provider-key-value-1",
	"AKIA-EXAMPLE-ID-1",
	"aws-secret-value-1",
	"external-id-value-1",
	"vertex-private-value-1",
];

describe("create_virtual_key provider credentials", () => {
	it("sends them as the API names them", async () => {
		await ok("create_virtual_key", {
			name: "v",
			provider: "bedrock",
			key: "provider-key-value-1",
			...PROVIDER_CREDENTIALS,
		});

		assert.deepEqual(sentBody(), {
			name: "v",
			provider: "bedrock",
			key: "provider-key-value-1",
			...WIRE_CREDENTIALS,
		});
	});

	it("needs no key when a role or service account stands in for it", async () => {
		await ok("create_virtual_key", {
			name: "v",
			provider: "bedrock",
			aws_role_arn: "arn:aws:iam::1:role/r",
			aws_region: "us-east-1",
		});

		assert.deepEqual(sentBody(), {
			name: "v",
			provider: "bedrock",
			awsRegion: "us-east-1",
			awsRoleArn: "arn:aws:iam::1:role/r",
		});
	});

	it("refuses the API's camelCase spellings instead of dropping them", async () => {
		await refusedUnsent(
			"create_virtual_key",
			{ name: "v", provider: "bedrock", key: "k", awsAccessKeyId: "a" },
			/doesn't take awsAccessKeyId.*aws_access_key_id/,
		);
	});

	it("keeps them out of errors and log lines", async () => {
		writeFailure = `rejected ${SECRET_VALUES.join(" and ")}`;
		let text = "";
		const logged = await capturingLogs(async () => {
			const result = await callTool("create_virtual_key", {
				name: "v",
				provider: "bedrock",
				key: "provider-key-value-1",
				...PROVIDER_CREDENTIALS,
			});
			assert.equal(result.isError, true);
			text = result.text;
		});

		assert.match(logged, /HTTP request failed/);
		for (const secret of SECRET_VALUES) {
			assert.ok(!text.includes(secret), `${secret} in the error`);
			assert.ok(!logged.includes(secret), `${secret} in a log line`);
		}
	});

	it("masks them on reads", async () => {
		storedRecord = { slug: "v", model_config: WIRE_CREDENTIALS };
		const data = await ok("get_virtual_key", { slug: "v" });

		assert.deepEqual(data.model_config, {
			...WIRE_CREDENTIALS,
			awsAccessKeyId: MARKER,
			awsSecretAccessKey: MARKER,
			awsExternalId: MARKER,
			vertexServiceAccountJson: MARKER,
		});
	});
});

// ===== 5b: which AWS credential combinations are complete =====

const ROLE_ARN = "arn:aws:iam::1:role/r";

const mapping = (target_field: string) => ({
	target_field,
	secret_reference_id: "ref-1",
});

const ID_MAPPING = mapping("model_config.awsAccessKeyId");
const SECRET_MAPPING = mapping("model_config.awsSecretAccessKey");
const ROLE_MAPPING = mapping("model_config.awsRoleArn");

/** [case, arguments, what goes on the wire besides name and provider] */
const COMPLETE_AWS: Array<[string, Json, Json]> = [
	[
		"serviceRole on its own",
		{ aws_auth_type: "serviceRole" },
		{ awsAuthType: "serviceRole" },
	],
	[
		"serviceRole with a region",
		{ aws_auth_type: "serviceRole", aws_region: "us-east-1" },
		{ awsAuthType: "serviceRole", awsRegion: "us-east-1" },
	],
	[
		"access keys inline, no auth type or region",
		{ aws_access_key_id: "id", aws_secret_access_key: "s" },
		{ awsAccessKeyId: "id", awsSecretAccessKey: "s" },
	],
	[
		"the secret carried in key",
		{ aws_auth_type: "accessKey", aws_access_key_id: "id", key: "s" },
		{ awsAuthType: "accessKey", awsAccessKeyId: "id", key: "s" },
	],
	[
		"the secret mapped to key",
		{ aws_access_key_id: "id", secret_mappings: [mapping("key")] },
		{ awsAccessKeyId: "id", secret_mappings: [mapping("key")] },
	],
	[
		"the secret mapped to its own field",
		{ aws_access_key_id: "id", secret_mappings: [SECRET_MAPPING] },
		{ awsAccessKeyId: "id", secret_mappings: [SECRET_MAPPING] },
	],
	[
		"both access keys mapped",
		{
			aws_auth_type: "accessKey",
			secret_mappings: [ID_MAPPING, SECRET_MAPPING],
		},
		{
			awsAuthType: "accessKey",
			secret_mappings: [ID_MAPPING, SECRET_MAPPING],
		},
	],
	[
		"both access keys mapped, no auth type",
		{ secret_mappings: [ID_MAPPING, SECRET_MAPPING] },
		{ secret_mappings: [ID_MAPPING, SECRET_MAPPING] },
	],
	[
		"a mapped role ARN",
		{ aws_auth_type: "assumedRole", secret_mappings: [ROLE_MAPPING] },
		{ awsAuthType: "assumedRole", secret_mappings: [ROLE_MAPPING] },
	],
	[
		"a mapped role ARN, no auth type",
		{ secret_mappings: [ROLE_MAPPING] },
		{ secret_mappings: [ROLE_MAPPING] },
	],
	[
		"a role ARN beside a lone access key ID",
		{ aws_role_arn: ROLE_ARN, aws_access_key_id: "id" },
		{ awsRoleArn: ROLE_ARN, awsAccessKeyId: "id" },
	],
	[
		"a Bedrock API key",
		{ aws_auth_type: "apiKey", key: "k", aws_region: "us-east-1" },
		{ awsAuthType: "apiKey", key: "k", awsRegion: "us-east-1" },
	],
	[
		"an auth type this server doesn't know",
		{ aws_auth_type: "other", aws_access_key_id: "id" },
		{ awsAuthType: "other", awsAccessKeyId: "id" },
	],
	[
		"a blank auth type beside both access keys",
		{
			aws_auth_type: " ",
			aws_access_key_id: "id",
			aws_secret_access_key: "s",
		},
		{ awsAuthType: "", awsAccessKeyId: "id", awsSecretAccessKey: "s" },
	],
	[
		"a mapping behind a blank inline secret",
		{
			aws_access_key_id: "id",
			aws_secret_access_key: "",
			secret_mappings: [SECRET_MAPPING],
		},
		{
			awsAccessKeyId: "id",
			awsSecretAccessKey: "",
			secret_mappings: [SECRET_MAPPING],
		},
	],
	[
		"a wrong-case accessKey that was already sent",
		{ aws_auth_type: "AccessKey", aws_access_key_id: "id" },
		{ awsAuthType: "AccessKey", awsAccessKeyId: "id" },
	],
	[
		"a wrong-case assumedRole that was already sent",
		{ aws_auth_type: "assumedrole", aws_role_arn: ROLE_ARN },
		{ awsAuthType: "assumedrole", awsRoleArn: ROLE_ARN },
	],
];

/** [case, arguments, what the refusal has to name] */
const INCOMPLETE_AWS: Array<[string, Json, RegExp]> = [
	[
		"an access key ID alone",
		{ aws_access_key_id: "id" },
		/missing aws_secret_access_key/,
	],
	[
		"a mapped access key ID alone",
		{ secret_mappings: [ID_MAPPING] },
		/missing aws_secret_access_key/,
	],
	[
		"a secret without an ID",
		{ key: "k", aws_secret_access_key: "s" },
		/missing aws_access_key_id/,
	],
	[
		"a mapped secret without an ID",
		{ secret_mappings: [SECRET_MAPPING] },
		/missing aws_access_key_id/,
	],
	[
		"accessKey with neither",
		{ aws_auth_type: "accessKey" },
		/missing aws_access_key_id[^"]*and aws_secret_access_key/,
	],
	[
		"assumedRole without a role ARN",
		{ aws_auth_type: "assumedRole", key: "k" },
		/missing aws_role_arn/,
	],
	[
		"apiKey without a key",
		{ aws_auth_type: "apiKey", aws_region: "us-east-1" },
		/missing key/,
	],
	[
		"a region alone",
		{ aws_region: "us-east-1" },
		/key or a secret_mappings entry targeting key is required/,
	],
	[
		"an empty secret beside an ID",
		{ aws_access_key_id: "id", aws_secret_access_key: "" },
		/missing aws_secret_access_key/,
	],
	[
		"a blank secret beside an ID",
		{
			aws_auth_type: "accessKey",
			aws_access_key_id: "id",
			aws_secret_access_key: "  ",
		},
		/missing aws_secret_access_key/,
	],
	[
		"an empty key standing in for the secret",
		{ aws_auth_type: "accessKey", aws_access_key_id: "id", key: "" },
		/missing aws_secret_access_key/,
	],
	[
		"an empty ID beside a secret",
		{ aws_access_key_id: "", aws_secret_access_key: "s" },
		/missing aws_access_key_id/,
	],
	[
		"an empty role ARN for assumedRole",
		{ aws_auth_type: "assumedRole", aws_role_arn: "" },
		/missing aws_role_arn/,
	],
	[
		"an empty role ARN on its own",
		{ aws_role_arn: "" },
		/key or a secret_mappings entry targeting key is required/,
	],
	[
		"an empty key for apiKey",
		{ aws_auth_type: "apiKey", key: "" },
		/missing key/,
	],
	[
		"a blank auth type beside a lone ID",
		{ aws_auth_type: "", aws_access_key_id: "id" },
		/AWS accessKey auth is missing aws_secret_access_key/,
	],
	[
		"a wrong-case serviceRole",
		{ aws_auth_type: "servicerole" },
		/aws_auth_type is case-sensitive, use serviceRole/,
	],
	[
		"a wrong-case accessKey",
		{ aws_auth_type: "AccessKey", aws_secret_access_key: "s" },
		/aws_auth_type is case-sensitive, use accessKey/,
	],
	[
		"a wrong-case assumedRole",
		{ aws_auth_type: "ASSUMEDROLE" },
		/aws_auth_type is case-sensitive, use assumedRole/,
	],
	[
		"a wrong-case apiKey",
		{ aws_auth_type: "apikey" },
		/aws_auth_type is case-sensitive, use apiKey/,
	],
];

describe("create_virtual_key AWS auth combinations", () => {
	for (const provider of ["bedrock", "sagemaker"]) {
		for (const [name, args, wire] of COMPLETE_AWS) {
			it(`sends ${name} (${provider})`, async () => {
				await ok("create_virtual_key", { name: "v", provider, ...args });

				assert.deepEqual(sentBody(), { name: "v", provider, ...wire });
			});
		}
		for (const [name, args, message] of INCOMPLETE_AWS) {
			it(`refuses ${name} (${provider})`, async () => {
				await refusedUnsent(
					"create_virtual_key",
					{ name: "v", provider, ...args },
					message,
				);
			});
		}
	}
});

describe("create_virtual_key credentials outside AWS auth", () => {
	it("still sends an empty key for a provider that needs none", async () => {
		await ok("create_virtual_key", { name: "v", provider: "ollama", key: "" });

		assert.deepEqual(sentBody(), { name: "v", provider: "ollama", key: "" });
	});

	for (const [provider, field] of [
		["vertex-ai", "model_config.vertexServiceAccountJson"],
		["azure-openai", "model_config.azureEntraClientSecret"],
	] as const) {
		it(`sends a mapped ${field} on its own`, async () => {
			const secret_mappings = [mapping(field)];
			await ok("create_virtual_key", {
				name: "v",
				provider,
				secret_mappings,
			});

			assert.deepEqual(sentBody(), {
				name: "v",
				provider,
				secret_mappings,
			});
		});
	}

	it("refuses a mapping that targets no credential", async () => {
		await refusedUnsent(
			"create_virtual_key",
			{
				name: "v",
				provider: "azure-openai",
				secret_mappings: [mapping("model_config.azureEntraTenantId")],
			},
			/key or a secret_mappings entry targeting key is required/,
		);
	});
});

// ===== 6: rate limits on update =====

const STORED_LIMITS = [
	{ type: "requests", unit: "rpm", value: 10 },
	{ type: "tokens", unit: "rpm", value: 1000 },
	{ type: "requests", unit: "rpd", value: 500 },
];

const KEY_ID = "550e8400-e29b-41d4-a716-446655440000";

/** Each tool that updates limits, with its target and its flat request limit. */
const RATE_LIMIT_TOOLS: Array<[tool: string, target: Json, flat: Json]> = [
	["update_virtual_key", { slug: "v" }, { rate_limit_rpm: 20 }],
	[
		"update_provider",
		{ slug: "v" },
		{ rate_limit_value: 20, rate_limit_unit: "rpm" },
	],
	["update_api_key", { id: KEY_ID }, { rate_limit_rpm: 20 }],
];

for (const [tool, target, flat] of RATE_LIMIT_TOOLS) {
	describe(`${tool} rate limits`, () => {
		const stored = () => ({
			slug: "v",
			rate_limits: STORED_LIMITS,
			usage_limits: { type: "cost", credit_limit: 5, alert_threshold: 1 },
		});

		it("changes only the matching requests entry", async () => {
			storedRecord = stored();
			await ok(tool, { ...target, ...flat });

			assert.deepEqual(sentBody().rate_limits, [
				{ type: "requests", unit: "rpm", value: 20 },
				STORED_LIMITS[1],
				STORED_LIMITS[2],
			]);
			assert.equal(reads().length, 1);
		});

		it("adds the entry when there isn't one", async () => {
			storedRecord = { slug: "v", rate_limits: [STORED_LIMITS[1]] };
			await ok(tool, { ...target, ...flat });

			assert.deepEqual(sentBody().rate_limits, [
				STORED_LIMITS[1],
				{ type: "requests", unit: "rpm", value: 20 },
			]);
		});

		it("shares one read with the usage limit merge", async () => {
			storedRecord = stored();
			await ok(tool, { ...target, ...flat, credit_limit: 9 });

			assert.equal(reads().length, 1);
			assert.equal((sentBody().usage_limits as Json).credit_limit, 9);
			assert.equal((sentBody().rate_limits as Json[]).length, 3);
		});

		it("writes nothing when the read fails", async () => {
			readFailure = true;
			await refused(tool, { ...target, ...flat }, /not allowed to read/);
			assert.deepEqual(writes(), []);
		});

		it("sends a rate_limits array as given", async () => {
			const rate_limits = [{ type: "tokens", unit: "rph", value: 7 }];
			await ok(tool, { ...target, rate_limits });

			assert.deepEqual(sentBody(), { rate_limits });
			assert.deepEqual(reads(), []);
		});

		it("refuses the array together with the flat field", async () => {
			await refusedUnsent(
				tool,
				{ ...target, ...flat, rate_limits: [] },
				/rate_limits.*not both/,
			);
		});
	});
}

describe("update_api_key rate limits beside its other merges", () => {
	it("reads the key once for defaults, usage and rate limits", async () => {
		storedRecord = {
			rate_limits: STORED_LIMITS,
			usage_limits: { type: "cost", credit_limit: 5 },
			defaults: { config_id: "pc-old", metadata: { a: "b" } },
		};
		await ok("update_api_key", {
			id: KEY_ID,
			rate_limit_rpm: 20,
			credit_limit: 9,
			default_config_id: "pc-new",
		});

		assert.equal(reads().length, 1);
		assert.equal((sentBody().rate_limits as Json[]).length, 3);
		assert.deepEqual(sentBody().defaults, {
			config_id: "pc-new",
			metadata: { a: "b" },
		});
	});

	it("refuses clearing the limits and setting one at once", async () => {
		await refusedUnsent(
			"update_api_key",
			{ id: KEY_ID, rate_limit_rpm: 20, rate_limits: null },
			/rate_limits.*not both/,
		);
	});
});

// ===== The stored reset date on a usage limit update =====

const FUTURE = "2099-05-01T00:00:00Z";

function storedUsage(extra: Json = {}): Json {
	return {
		type: "cost",
		credit_limit: 5,
		alert_threshold: 1,
		periodic_reset: "monthly",
		next_usage_reset_at: FUTURE,
		...extra,
	};
}

for (const [tool, target] of RATE_LIMIT_TOOLS) {
	describe(`${tool} keeps the next reset date`, () => {
		const sent = async (usage_limits: Json, args: Json): Promise<Json> => {
			calls = [];
			storedRecord = { usage_limits };
			await ok(tool, { ...target, ...args });
			return sentBody().usage_limits as Json;
		};

		it("when only the credit limit changes", async () => {
			assert.deepEqual(
				await sent(storedUsage(), { credit_limit: 9 }),
				storedUsage({ credit_limit: 9 }),
			);
		});

		it("when the caller restates the stored cadence", async () => {
			const limits = await sent(storedUsage(), { periodic_reset: "monthly" });
			assert.equal(limits.next_usage_reset_at, FUTURE);
		});

		it("but not when the cadence changes", async () => {
			for (const change of [
				{ periodic_reset: "weekly" },
				{ periodic_reset_days: 10 },
			]) {
				const limits = await sent(storedUsage(), change);
				assert.ok(!("next_usage_reset_at" in limits), JSON.stringify(limits));
			}
		});

		it("but not a null or past one", async () => {
			for (const stored of [null, "2000-01-01T00:00:00Z"]) {
				const limits = await sent(
					storedUsage({ next_usage_reset_at: stored }),
					{ credit_limit: 9 },
				);
				assert.ok(!("next_usage_reset_at" in limits), JSON.stringify(limits));
			}
		});
	});
}

describe("mergeUsageLimitsUpdate reset date", () => {
	it("leaves a date the caller sent in place", async () => {
		const own = "2098-01-01T00:00:00Z";
		const supplied = { credit_limit: 9, next_usage_reset_at: own };
		const merged = await mergeUsageLimitsUpdate(supplied, async () =>
			storedUsage(),
		);

		assert.equal(merged?.next_usage_reset_at, own);
	});
});

// ===== Azure and Oracle fields on create_virtual_key =====

const OTHER_PROVIDER_FIELDS: Array<[name: string, hint: RegExp]> = [
	["azureAuthMode", /configurations\.azure_auth_mode/],
	["azureEntraClientId", /configurations\.azure_entra_client_id/],
	["azureEntraClientSecret", /configurations\.azure_entra_client_secret/],
	["azureEntraTenantId", /configurations\.azure_entra_tenant_id/],
	["azureEntraScope", /create_integration/],
	["azureManagedClientId", /configurations\.azure_managed_client_id/],
	["oraclePrivateKey", /configurations\.oracle_private_key/],
	["oracleKeyPassphrase", /create_integration/],
	["oracleTenancy", /create_integration/],
	["oracleUser", /create_integration/],
	["oracleFingerprint", /create_integration/],
	["oracleRegion", /create_integration/],
	["oracleCompartmentId", /create_integration/],
	["oracleApiVersion", /create_integration/],
];

describe("create_virtual_key refuses the Azure and Oracle fields", () => {
	for (const [name, hint] of OTHER_PROVIDER_FIELDS) {
		it(name, async () => {
			calls = [];
			const result = await callTool("create_virtual_key", {
				name: "v",
				provider: "azure-openai",
				key: "k",
				[name]: "value-not-to-echo",
			});

			assert.equal(result.isError, true, result.text);
			assert.match(result.text, new RegExp(`doesn't take ${name} `));
			assert.match(result.text, hint);
			assert.doesNotMatch(result.text, /value-not-to-echo/);
			assert.deepEqual(calls, []);
		});
	}

	it("tools/list doesn't advertise them", async () => {
		const { tools } = await withClient((client) => client.listTools());
		const schema = tools.find((tool) => tool.name === "create_virtual_key");
		const properties = Object.keys(
			(schema?.inputSchema.properties ?? {}) as Json,
		);

		for (const [name] of OTHER_PROVIDER_FIELDS) {
			assert.ok(!properties.includes(name), name);
		}
	});
});

// ===== Credentials in tool definitions on a failed prompt write =====

describe("failed prompt writes scrub the definitions' credentials", () => {
	const secrets = [
		"hdr-value-111111",
		"auth-value-222222",
		"url-value-333333",
		"dflt-value-444444",
		"fn-value-555555",
	];
	const definitions = {
		tools: [
			{
				type: "mcp",
				server_url: `https://u:${secrets[2]}@mcp.example.com/sse`,
				headers: { "x-team": secrets[0] },
				authorization: secrets[1],
			},
			{
				type: "function",
				function: {
					name: "f",
					parameters: {
						type: "object",
						properties: {
							password: {
								type: "string",
								description: "Account password",
								default: secrets[3],
							},
						},
					},
				},
			},
		],
		functions: [{ name: "g", api_key: secrets[4] }],
	};
	const readable =
		"expected a string for Account password in the prompt You are a helpful bot";

	for (const [name, args] of [
		["create_prompt", CREATE_ARGS],
		["update_prompt", { prompt_id: "p1", string: "You are a helpful bot" }],
		["migrate_prompt", MIGRATE_ARGS],
	] as const) {
		it(name, async () => {
			routes = { "/v1/prompts": { total: 0, data: [] } };
			writeFailure = `rejected ${secrets.join(" and ")}, ${readable}`;
			const result = await callTool(name, { ...args, ...definitions });

			assert.equal(result.isError, true, result.text);
			assert.equal(writes().length, 1);
			for (const secret of secrets) {
				assert.ok(!result.text.includes(secret), `${secret} in the error`);
			}
			assert.ok(result.text.includes(readable), result.text);
		});
	}
});

describe("update_virtual_key secret_mappings", () => {
	it("says the list replaces the stored one", async () => {
		const { tools } = await withClient((client) => client.listTools());
		const properties = tools.find((tool) => tool.name === "update_virtual_key")
			?.inputSchema.properties as Record<string, { description: string }>;

		assert.match(
			properties.secret_mappings?.description ?? "",
			/replaces the stored list.*include the existing mappings/i,
		);
	});
});

// ===== 7: workspace leftovers =====

function workspaceRecord(): Json {
	return {
		id: "ws-1",
		name: "Core",
		slug: "core",
		is_default: 1,
		defaults: {
			is_default: 0,
			metadata: { env: "prod" },
			user_api_key_config: "pc-stored-1",
		},
		users: [],
	};
}

describe("workspace leftovers", () => {
	it("leaves a bad config slug readable in an update_workspace error", async () => {
		storedRecord = workspaceRecord();
		writeFailure =
			"Config pc-missing-9 was not found, and pc-stored-1 is unused; saw metadata-secret-1";
		const result = await callTool("update_workspace", {
			workspace_id: "ws-1",
			user_api_key_config: "pc-missing-9",
			metadata: { api_key: "metadata-secret-1" },
		});

		assert.equal(result.isError, true);
		assert.match(result.text, /pc-missing-9/);
		assert.ok(!result.text.includes("metadata-secret-1"), result.text);
	});

	it("shows the top-level is_default in defaults when they differ", async () => {
		storedRecord = workspaceRecord();
		const one = await ok("get_workspace", { workspace_id: "ws-1" });
		assert.equal(one.is_default, 1);
		assert.equal((one.defaults as Json).is_default, 1);

		storedRecord = { total: 1, data: [workspaceRecord()] };
		const listed = (await ok("list_workspaces", {})).workspaces as Json[];
		const [first] = listed as [Json];
		assert.equal((first.defaults as Json).is_default, 1);
	});
});

// ===== Nested names and Azure names, refused on create and update =====

const MORE_NESTED: Array<
	[tool: string, args: Json, name: string, use: RegExp, after: RegExp]
> = [
	...(
		[
			["usage_limits", /credit_limit/],
			["rate_limits", /rate_limit_rpm/],
			["resourceName", /resource_name/],
			["deploymentName", /deployment_name/],
			["apiVersion", /api_version/],
			["deploymentConfig", /deployment_configurations/],
		] as const
	).map(([name, use]): (typeof MORE_NESTED)[number] => [
		"create_virtual_key",
		{ name: "v", provider: "azure-openai", key: "k" },
		name,
		use,
		/Nothing was created/,
	]),
	...(
		[
			["update_api_key", { id: KEY_ID, name: "k" }],
			["update_virtual_key", { slug: "v", name: "k" }],
			["update_provider", { slug: "v", name: "k" }],
		] as const
	).map(([tool, args]): (typeof MORE_NESTED)[number] => [
		tool,
		args,
		"usage_limits",
		/credit_limit/,
		/Nothing was changed/,
	]),
];

const mapped = (name: string): RegExp =>
	new RegExp(`secret_mappings with target_field model_config\\.${name}\\b`);

MORE_NESTED.push([
	"update_api_key",
	{ id: KEY_ID, name: "k" },
	"defaults",
	/default_config_id, default_metadata or default_allow_config_override/,
	/Nothing was changed/,
]);
MORE_NESTED.push([
	"update_workspace",
	{ workspace_id: "w1", name: "k" },
	"defaults",
	/metadata, input_guardrails, output_guardrails, user_api_key_config or is_default/,
	/Nothing was changed/,
]);
for (const [name, use] of [
	["deploymentConfig", /deployment_configurations/],
	["apiVersion", /deployment_configurations/],
	["deploymentName", /deployment_configurations/],
	...[
		"resourceName",
		"awsAuthType",
		"awsAccessKeyId",
		"awsSecretAccessKey",
		"awsRegion",
		"awsRoleArn",
		"awsExternalId",
		"vertexProjectId",
		"vertexRegion",
		"vertexServiceAccountJson",
		"workersAiAccountId",
		"azureAuthMode",
		"azureEntraClientId",
		"azureEntraClientSecret",
		"azureEntraTenantId",
		"azureEntraScope",
		"azureManagedClientId",
		"oraclePrivateKey",
		"oracleKeyPassphrase",
		"oracleTenancy",
		"oracleUser",
		"oracleFingerprint",
		"oracleRegion",
		"oracleCompartmentId",
		"oracleApiVersion",
	].map((name) => [name, mapped(name)] as const),
] as const) {
	MORE_NESTED.push([
		"update_virtual_key",
		{ slug: "v", name: "k" },
		name,
		use,
		/Nothing was changed/,
	]);
}

describe("key and provider tools refuse more nested names", () => {
	for (const [tool, args, name, use, after] of MORE_NESTED) {
		it(`${tool} refuses ${name}`, async () => {
			calls = [];
			const result = await callTool(tool, {
				...args,
				[name]: { credit_limit: 5 },
			});

			assert.equal(result.isError, true, result.text);
			assert.match(result.text, new RegExp(`doesn't take ${name} `));
			assert.match(result.text, use);
			assert.match(result.text, after);
			assert.deepEqual(calls, []);
		});

		it(`${tool} ignores a null ${name} and doesn't advertise it`, async () => {
			await ok(tool, { ...args, [name]: null });

			const { tools } = await withClient((client) => client.listTools());
			const schema = tools.find((entry) => entry.name === tool);
			assert.ok(!(name in ((schema?.inputSchema.properties ?? {}) as Json)));
		});
	}
});

// ===== Credentials in the log line of a failed write =====

const LOGGED = "logged-credential-777777";

const FAILING_WRITES: Array<
	[label: string, tool: string, args: Json, setup?: () => void]
> = [
	[
		"create_prompt",
		"create_prompt",
		{ ...CREATE_ARGS, tools: [{ type: "mcp", authorization: LOGGED }] },
	],
	[
		"update_prompt",
		"update_prompt",
		{
			prompt_id: "p1",
			functions: [{ name: "f", headers: { "x-team": LOGGED } }],
		},
	],
	[
		"migrate_prompt, new prompt",
		"migrate_prompt",
		{ ...MIGRATE_ARGS, tools: [{ type: "mcp", authorization: LOGGED }] },
		() => {
			routes = { "/v1/prompts": { total: 0, data: [] } };
		},
	],
	[
		"migrate_prompt, existing prompt",
		"migrate_prompt",
		{ ...MIGRATE_ARGS, tools: [{ type: "mcp", authorization: LOGGED }] },
		() => storePrompt(),
	],
	[
		"create_config",
		"create_config",
		{ name: "c", targets: [{ provider: "openai", api_key: LOGGED }] },
	],
	[
		"update_config",
		"update_config",
		{ slug: "c", targets: [{ provider: "openai", api_key: LOGGED }] },
	],
	[
		"create_workspace",
		"create_workspace",
		{ name: "w", metadata: { api_key: LOGGED } },
	],
	[
		"update_workspace",
		"update_workspace",
		{ workspace_id: "w1", metadata: { api_key: LOGGED } },
	],
	[
		"update_api_key",
		"update_api_key",
		{ id: KEY_ID, default_metadata: { api_key: LOGGED } },
	],
	["update_virtual_key", "update_virtual_key", { slug: "v", key: LOGGED }],
];

describe("a failed write keeps credentials out of the log", () => {
	for (const [label, tool, args, setup] of FAILING_WRITES) {
		it(label, async () => {
			setup?.();
			writeFailure = `upstream rejected ${LOGGED} here`;
			let text = "";

			const logged = await capturingLogs(async () => {
				const result = await callTool(tool, args);
				assert.equal(result.isError, true, result.text);
				text = result.text;
			});

			assert.match(logged, /HTTP request failed/);
			assert.match(logged, /upstream rejected/);
			assert.ok(!logged.includes(LOGGED), logged);
			assert.ok(!text.includes(LOGGED), text);
		});
	}
});

describe("a write that fails on the network keeps credentials out of the log", () => {
	const WRITES: Array<[tool: string, args: Json]> = [
		["create_config", { name: "c", targets: [{ api_key: LOGGED }] }],
		["create_virtual_key", { name: "v", provider: "openai", key: LOGGED }],
		["update_virtual_key", { slug: "v", key: LOGGED }],
	];

	for (const [tool, args] of WRITES) {
		it(tool, async () => {
			globalThis.fetch = (async () => {
				throw new TypeError(`socket closed after ${LOGGED} here`);
			}) as typeof globalThis.fetch;
			let text = "";

			const logged = await capturingLogs(async () => {
				const result = await callTool(tool, args);
				assert.equal(result.isError, true, result.text);
				text = result.text;
			});

			assert.match(logged, /HTTP request error/);
			assert.match(logged, /socket closed/);
			assert.ok(!logged.includes(LOGGED), logged);
			assert.ok(!text.includes(LOGGED), text);
		});
	}
});

// ===== `auth` in a definition =====

describe("definitions mask credentials under auth", () => {
	const tool = (auth: unknown, extra: Json = {}): Json => ({
		type: "mcp",
		auth,
		...extra,
	});
	const readTools = async (tools: Json[]): Promise<Json[]> => {
		storePrompt({ tools });
		const data = await ok("get_prompt", { prompt_id: "p1" });
		return (data.current_version as { tools: Json[] }).tools;
	};

	it("masks a string auth and an auth object's strings but not type", async () => {
		assert.deepEqual(
			await readTools([
				tool("sk-live-1"),
				tool({ type: "bearer", value: "sk-live-2" }),
				tool({ type: "api_key", key: "sk-live-3", in: { header: "h" } }),
				tool(""),
				{ type: "x", server: { auth: ["sk-live-4"] } },
				{ type: "function", function: { name: "f", auth: "sk-live-5" } },
			]),
			[
				tool(MARKER),
				tool({ type: "bearer", value: MARKER }),
				tool({ type: "api_key", key: MARKER, in: { header: MARKER } }),
				tool(""),
				{ type: "x", server: { auth: [MARKER] } },
				{ type: "function", function: { name: "f", auth: MARKER } },
			],
		);
	});

	it("leaves a parameter named auth readable", async () => {
		const parameters = {
			type: "object",
			properties: { auth: { type: "string", description: "Which login" } },
		};
		const tools = [
			{ type: "function", function: { name: "f", parameters } },
			{ type: "custom", name: "x", input_schema: parameters },
		];

		assert.deepEqual(await readTools(tools), tools);
	});

	it("removes them from a failed write's error and log", async () => {
		writeFailure = "rejected sk-live-222222 here";
		let text = "";
		const logged = await capturingLogs(async () => {
			const result = await callTool("update_prompt", {
				prompt_id: "p1",
				tools: [tool({ type: "bearer", value: "sk-live-222222" })],
			});
			text = result.text;
		});

		assert.match(text, /rejected/);
		assert.ok(!text.includes("sk-live-222222"), text);
		assert.ok(!logged.includes("sk-live-222222"), logged);
	});
});

const SCHEMA_SECRET = "s3cretKEY-998877";

/** A schema holding the secret under `auth`, given the value to hold. */
const AUTH_IN_SCHEMA: Array<[label: string, schema: (auth: string) => Json]> = [
	["inside examples", (auth) => ({ type: "object", examples: [{ auth }] })],
	[
		"inside a default",
		(auth) => ({
			type: "object",
			properties: {
				conf: { type: "object", default: { auth: { value: auth } } },
			},
		}),
	],
	["as a string member", (auth) => ({ auth })],
	["as an object member", (auth) => ({ auth: { value: auth } })],
	[
		"in a list given as a property",
		(auth) => ({ type: "object", properties: { conf: [{ auth }] } }),
	],
];

for (const key of ["parameters", "output_schema"]) {
	describe(`${key} mask credentials under auth`, () => {
		const tools = (schema: Json): Json[] => [
			{ type: "function", function: { name: "f", [key]: schema } },
		];

		for (const [label, schema] of AUTH_IN_SCHEMA) {
			it(`on a read, ${label}`, async () => {
				storePrompt({ tools: tools(schema(SCHEMA_SECRET)) });
				const data = await ok("get_prompt", { prompt_id: "p1" });

				assert.deepEqual(
					(data.current_version as { tools: Json[] }).tools,
					tools(schema(MARKER)),
				);
			});

			it(`on a failed write's error and log, ${label}`, async () => {
				writeFailure = `rejected ${SCHEMA_SECRET} here`;
				let text = "";

				const logged = await capturingLogs(async () => {
					const result = await callTool("update_prompt", {
						prompt_id: "p1",
						tools: tools(schema(SCHEMA_SECRET)),
					});
					assert.equal(result.isError, true, result.text);
					text = result.text;
				});

				assert.match(text, /rejected/);
				assert.match(logged, /HTTP request failed/);
				assert.ok(!text.includes(SCHEMA_SECRET), text);
				assert.ok(!logged.includes(SCHEMA_SECRET), logged);
			});
		}
	});
}

// ===== `discriminator.mapping` holds names and references =====

describe("discriminator.mapping in a tool's schema", () => {
	const mapping = {
		auth: "#/a",
		password: "#/components/schemas/Password",
		api_key: "./schemas/key.json",
		secret: "../secret.yaml#/$defs/S",
		cookie: "/schemas/cookie.yml",
		credential: "schemas/credential.json",
		token: "https://h.example/schemas/token.json?v=2#/a",
		Cat: "CatShape",
		Dog: "#/components/schemas/Dog",
	};
	const schema = (map: Json): Json => ({
		type: "object",
		properties: {
			login: {
				oneOf: [{ $ref: "#/a" }],
				discriminator: { propertyName: "kind", mapping: map },
			},
		},
		discriminator: { propertyName: "kind", mapping: map },
	});
	const tools = (key: string, value: Json): Json[] => [
		{ type: "function", function: { name: "f", [key]: value } },
	];
	const readSchema = async (value: Json, key = "parameters") => {
		storePrompt({ tools: tools(key, value) });
		const data = await ok("get_prompt", { prompt_id: "p1" });
		return (data.current_version as { tools: Json[] }).tools;
	};

	for (const key of ["parameters", "output_schema"]) {
		it(`keeps its values on read and accepts them on write, in ${key}`, async () => {
			const read = await readSchema(schema(mapping), key);
			assert.deepEqual(read, tools(key, schema(mapping)));

			await ok("update_prompt", { prompt_id: "p1", tools: read });
			assert.deepEqual(sentBody().functions ?? sentBody().tools, read);
		});
	}

	it("doesn't blank its references in a failed write's error", async () => {
		writeFailure = "unknown ref #/components/schemas/Login";
		const result = await callTool("update_prompt", {
			prompt_id: "p1",
			tools: tools(
				"parameters",
				schema({ auth: "#/components/schemas/Login" }),
			),
		});

		assert.match(result.text, /unknown ref #\/components\/schemas\/Login/);
	});

	const SECRET = "s3cretKEY-998877";
	const stillMasked: Array<[label: string, value: Json, shown: Json]> = [
		[
			"mapping outside a discriminator",
			{ mapping: { auth: SECRET } },
			{ mapping: { auth: MARKER } },
		],
		[
			"a level below mapping",
			{ discriminator: { mapping: { x: { auth: SECRET } } } },
			{ discriminator: { mapping: { x: { auth: MARKER } } } },
		],
		[
			"a discriminator member beside mapping",
			{ discriminator: { auth: SECRET, mapping: { a: "#/a" } } },
			{ discriminator: { auth: MARKER, mapping: { a: "#/a" } } },
		],
		[
			"a discriminator inside a default",
			{ default: { discriminator: { mapping: { auth: SECRET } } } },
			{ default: { discriminator: { mapping: { auth: MARKER } } } },
		],
		[
			"a discriminator inside examples",
			{ examples: [{ discriminator: { mapping: { auth: SECRET } } }] },
			{ examples: [{ discriminator: { mapping: { auth: MARKER } } }] },
		],
		[
			"a property named discriminator",
			{ properties: { discriminator: { mapping: { auth: SECRET } } } },
			{ properties: { discriminator: { mapping: { auth: MARKER } } } },
		],
		[
			"a bare secret under auth",
			{ discriminator: { mapping: { auth: SECRET } } },
			{ discriminator: { mapping: { auth: MARKER } } },
		],
		[
			"a key-shaped string under api_key",
			{ discriminator: { mapping: { api_key: `sk-${SECRET}` } } },
			{ discriminator: { mapping: { api_key: MARKER } } },
		],
		[
			"an auth scheme and a value",
			{ discriminator: { mapping: { auth: `Bearer ${SECRET}` } } },
			{ discriminator: { mapping: { auth: MARKER } } },
		],
		[
			"a string with a slash that isn't a schema path",
			{ discriminator: { mapping: { api_key: `${SECRET}/K7MDENG` } } },
			{ discriminator: { mapping: { api_key: MARKER } } },
		],
		[
			"a string that opens with a slash",
			{ discriminator: { mapping: { password: `/9j/${SECRET}` } } },
			{ discriminator: { mapping: { password: MARKER } } },
		],
		[
			"a fragment that isn't a local pointer",
			{ discriminator: { mapping: { auth: `#${SECRET}` } } },
			{ discriminator: { mapping: { auth: MARKER } } },
		],
		[
			"a scheme-less password before a schema path",
			{ discriminator: { mapping: { auth: `u:${SECRET}@h.example/a.json` } } },
			{ discriminator: { mapping: { auth: MARKER } } },
		],
		[
			"a schema URL with a password",
			{
				discriminator: {
					mapping: { auth: `https://u:${SECRET}@h.example/a.json` },
				},
			},
			{ discriminator: { mapping: { auth: MARKER } } },
		],
		[
			"a schema URL with a query credential",
			{
				discriminator: {
					mapping: { auth: `https://h.example/a.json?sig=${SECRET}` },
				},
			},
			{ discriminator: { mapping: { auth: MARKER } } },
		],
		[
			"a schema path with a query",
			{ discriminator: { mapping: { auth: `a.json?sig=${SECRET}.json` } } },
			{ discriminator: { mapping: { auth: MARKER } } },
		],
		[
			"a local pointer with a query credential",
			{ discriminator: { mapping: { auth: `#/a?api_key=${SECRET}` } } },
			{ discriminator: { mapping: { auth: MARKER } } },
		],
		[
			"a reference with a space after it",
			{ discriminator: { mapping: { auth: `#/a ${SECRET}` } } },
			{ discriminator: { mapping: { auth: MARKER } } },
		],
		[
			"a URL with a password under an ordinary key",
			{
				discriminator: {
					mapping: { a: `https://u:${SECRET}@h.example/s?sig=${SECRET}` },
				},
			},
			{
				discriminator: {
					mapping: { a: `https://${MARKER}@h.example/s?sig=${MARKER}` },
				},
			},
		],
	];
	for (const [label, value, shown] of stillMasked) {
		it(`still masks ${label}`, async () => {
			assert.deepEqual(await readSchema(value), tools("parameters", shown));

			// The upstream repeats the whole string that was sent.
			const [, echoed] = /"([^"]*s3cretKEY[^"]*)"/.exec(
				JSON.stringify(value),
			) as RegExpExecArray;
			writeFailure = `rejected ${echoed} here`;
			let text = "";
			const logged = await capturingLogs(async () => {
				const result = await callTool("update_prompt", {
					prompt_id: "p1",
					tools: tools("parameters", value),
				});
				text = result.text;
			});
			assert.match(text, /rejected/);
			assert.ok(!text.includes(SECRET), text);
			assert.ok(!logged.includes(SECRET), logged);
		});
	}

	it("still masks a discriminator outside a schema position", async () => {
		const value = {
			type: "mcp",
			discriminator: { mapping: { auth: SECRET } },
		};
		storePrompt({ tools: [value] });
		const data = await ok("get_prompt", { prompt_id: "p1" });

		assert.ok(!JSON.stringify(data).includes(SECRET));
	});
});

// ===== A body that isn't JSON =====

describe("a response that is not valid JSON", () => {
	const CALLS: Array<[tool: string, args: Json, sent: string]> = [
		[
			"create_virtual_key",
			{ name: "v", provider: "openai", key: LOGGED },
			LOGGED,
		],
		["update_virtual_key", { slug: "v", key: LOGGED }, LOGGED],
		[
			"update_virtual_key",
			{ slug: "v", name: "n" },
			"test-key-prompt-and-key-fields",
		],
		["list_virtual_keys", {}, "test-key-prompt-and-key-fields"],
	];

	for (const [tool, args, sent] of CALLS) {
		const which = sent === LOGGED ? "the sent key" : "the API key";
		it(`${tool} quotes none of ${which}`, async () => {
			globalThis.fetch = (async () =>
				new Response(`${sent} was not accepted`, {
					status: 200,
				})) as typeof globalThis.fetch;
			let text = "";

			const logged = await capturingLogs(async () => {
				const result = await callTool(tool, args);
				assert.equal(result.isError, true, result.text);
				text = result.text;
			});

			assert.match(text, /not valid JSON \(HTTP 200\)/);
			assert.match(logged, /not valid JSON \(HTTP 200\)/);
			// The parse error quotes the first few characters, so check a prefix.
			const prefix = sent.slice(0, 6);
			assert.ok(!text.includes(prefix), text);
			assert.ok(!logged.includes(prefix), logged);
		});
	}
});

// ===== Definitions that read back and write back =====

const withProperties = (properties: Json): Json => ({
	type: "function",
	function: { name: "f", parameters: { type: "object", properties } },
});

const WRITE_BACK: Array<[label: string, tool: Json]> = [
	[
		"a null description",
		{ type: "function", function: { name: "f", description: null } },
	],
	[
		"null parameters",
		{ type: "function", function: { name: "f", parameters: null } },
	],
	[
		"the flat function form",
		{ type: "function", name: "f", parameters: { type: "object" } },
	],
	[
		"the flat function form with a null function",
		{
			type: "function",
			name: "f",
			function: null,
			parameters: { type: "object" },
		},
	],
	[
		"an enum under a credential name",
		withProperties({
			credential_type: { type: "string", enum: ["oauth", "api_key"] },
		}),
	],
	[
		"a headers parameter",
		withProperties({
			headers: {
				type: "object",
				properties: { accept: { type: "string", enum: ["json", "xml"] } },
				additionalProperties: { type: "string" },
			},
		}),
	],
	...["output_schema", "outputSchema"].map((key): [string, Json] => [
		`a password property under ${key}`,
		{
			type: "custom",
			name: "x",
			[key]: {
				type: "object",
				properties: {
					password: { type: "string" },
					auth: { type: "string", description: "Which login" },
				},
			},
		},
	]),
	[
		"a password property under inputSchema",
		{
			type: "custom",
			name: "x",
			inputSchema: {
				type: "object",
				properties: { password: { type: "string" } },
			},
		},
	],
];

describe("a read definition writes back", () => {
	for (const [label, tool] of WRITE_BACK) {
		it(label, async () => {
			storePrompt({ tools: [tool] });
			const data = await ok("get_prompt", { prompt_id: "p1" });
			const { tools } = data.current_version as { tools: Json[] };
			assert.deepEqual(tools, [tool]);

			calls = [];
			await ok("update_prompt", { prompt_id: "p1", tools });
			assert.deepEqual(sentBody().tools, [tool]);
		});
	}

	it("a function with a null description and parameters", async () => {
		const functions = [{ name: "f", description: null, parameters: null }];
		await ok("update_prompt", { prompt_id: "p1", functions });

		assert.deepEqual(sentBody().functions, functions);
	});

	for (const key of ["output_schema", "outputSchema"]) {
		it(`still masks a default under ${key}`, async () => {
			const tool = (value: string): Json => ({
				type: "custom",
				name: "x",
				[key]: {
					type: "object",
					properties: { auth: { type: "string", default: value } },
				},
			});
			storePrompt({ tools: [tool("s3cret")] });
			const data = await ok("get_prompt", { prompt_id: "p1" });

			assert.deepEqual((data.current_version as { tools: Json[] }).tools, [
				tool(MARKER),
			]);
		});
	}

	it("lists the flat form's name", async () => {
		storePrompt({ tools: [{ type: "function", name: "flat_one" }] });
		const data = await ok("get_prompt_version", {
			prompt_id: "p1",
			version_id: "v-1",
		});

		assert.deepEqual((data.version as Json).tool_names, ["flat_one"]);
	});

	for (const name of ["password", "headers", "auth"]) {
		it(`still masks default, const and examples under ${name}`, async () => {
			const schema = (value: string) => ({
				type: "string",
				enum: ["a", "b"],
				default: value,
				const: value,
				examples: [value],
			});
			storePrompt({ tools: [withProperties({ [name]: schema("s3cret") })] });
			const data = await ok("get_prompt", { prompt_id: "p1" });

			assert.deepEqual((data.current_version as { tools: Json[] }).tools, [
				withProperties({ [name]: schema(MARKER) }),
			]);
		});
	}
});

// ===== Null hyperparameters =====

describe("null hyperparameters", () => {
	const nulls = Object.fromEntries(
		[
			"max_tokens",
			"temperature",
			"top_p",
			"top_k",
			"presence_penalty",
			"frequency_penalty",
			"stop",
			"max_completion_tokens",
			"seed",
			"response_format",
		].map((name) => [name, null]),
	);

	for (const tool of ["run_prompt_completion", "render_prompt"]) {
		it(`${tool} sends them as null`, async () => {
			await ok(tool, {
				prompt_id: "p1",
				variables: {},
				// Only a completion takes billing metadata.
				...(tool === "run_prompt_completion" ? { metadata: METADATA } : {}),
				hyperparameters: nulls,
			});

			const body = sentBody();
			for (const name of Object.keys(nulls)) {
				assert.equal(body[name], null, name);
			}
		});
	}
});

// ===== Smaller ones =====

describe("a changed rate limit keeps the stored entry's other fields", () => {
	for (const [tool, target, flat] of RATE_LIMIT_TOOLS) {
		it(tool, async () => {
			const entry = { type: "requests", unit: "rpm", value: 1, id: "keep" };
			storedRecord = { rate_limits: [entry] };
			await ok(tool, { ...target, ...flat });

			assert.deepEqual(sentBody().rate_limits, [{ ...entry, value: 20 }]);
		});
	}
});

describe("migrate_prompt treats an empty list and none as equal", () => {
	for (const stored of [null, []]) {
		it(`stored ${JSON.stringify(stored)}`, async () => {
			storePrompt({ tools: stored, functions: stored });
			const data = await ok("migrate_prompt", {
				...MIGRATE_ARGS,
				tools: [],
				functions: [],
				dry_run: true,
			});

			assert.equal(data.action, "unchanged");
		});
	}

	it("but still sees every tool being removed", async () => {
		storePrompt({ tools: strictTools() });
		const data = await ok("migrate_prompt", {
			...MIGRATE_ARGS,
			tools: [],
			dry_run: true,
		});

		assert.equal(data.action, "updated");
	});
});

describe("create_virtual_key without a key", () => {
	it("names the AWS and Vertex alternatives", async () => {
		for (const name of [
			"aws_access_key_id",
			"aws_role_arn",
			"vertex_service_account_json",
		]) {
			await refusedUnsent(
				"create_virtual_key",
				{ name: "v", provider: "bedrock" },
				new RegExp(name),
			);
		}
	});
});

// ===== A failed promote =====

describe("a failed promote_prompt keeps the source's credentials out", () => {
	for (const [path, target_name, method] of [
		["update", "P", "PUT"],
		["create", "Brand new", "POST"],
	] as const) {
		it(`on the ${path} path`, async () => {
			storePrompt({
				model: "m",
				tools: [{ type: "mcp", authorization: LOGGED }],
				functions: [{ name: "f", headers: { "x-team": `${LOGGED}-fn` } }],
				parameters: { api_key: "made-up-stored-param" },
				template_metadata: { password: "made-up-stored-meta" },
			});
			writeFailure = `upstream rejected ${LOGGED} and ${LOGGED}-fn here, made-up-stored-param, made-up-stored-meta`;
			let text = "";

			const logged = await capturingLogs(async () => {
				const result = await callTool("promote_prompt", {
					source_prompt_id: "p1",
					target_collection_id: "c1",
					target_name,
					target_env: "prod",
				});
				assert.equal(result.isError, true, result.text);
				text = result.text;
			});

			assert.deepEqual(
				writes().map((call) => call.method),
				[method],
			);
			assert.match(logged, /upstream rejected/);
			assert.match(text, /upstream rejected/);
			assert.ok(!logged.includes(LOGGED), logged);
			assert.ok(!text.includes(LOGGED), text);
			assert.ok(!logged.includes("made-up-stored"), logged);
			assert.ok(!text.includes("made-up-stored"), text);
		});
	}
});
