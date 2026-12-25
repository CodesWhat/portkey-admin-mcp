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
		toolDomains: ["prompts", "keys", "providers", "workspaces"],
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
									enum: ["enum-secret"],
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
			"enum-secret",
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
			password: { type: "string", default: MARKER, enum: [MARKER] },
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

const METADATA = { client_id: "c", app: "hourlink", env: "dev" };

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
