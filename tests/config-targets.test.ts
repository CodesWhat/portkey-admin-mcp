/**
 * Routing targets must reach Portkey with every field they were given. PUT
 * /configs/{slug} replaces the whole config, so a field dropped on the way is
 * deleted upstream. Drives a real createMcpServer through an in-memory client,
 * so the input schemas run the way they do for a caller.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createMcpServer } from "../src/lib/mcp-server.js";

const ORIGINAL_ENV = { ...process.env };

type Json = Record<string, unknown>;
type Call = { method: string; body?: Json };

let originalFetch: typeof globalThis.fetch;
let calls: Call[];
let storedConfig: Json;
let writeFailure: string | undefined;

beforeEach(() => {
	process.env.PORTKEY_API_KEY = "test-key-config-targets";
	delete process.env.PORTKEY_TOOL_DOMAINS;
	originalFetch = globalThis.fetch;
	calls = [];
	storedConfig = {};
	writeFailure = undefined;
	globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		const body =
			init?.body === undefined
				? undefined
				: (JSON.parse(String(init.body)) as Json);
		calls.push({ method, body });
		if (method === "GET") {
			return Response.json({
				id: "cfg-1",
				slug: "production",
				name: "Production",
				status: "active",
				config: JSON.stringify(storedConfig),
			});
		}
		if (writeFailure !== undefined) {
			return Response.json(
				{ error: { message: writeFailure } },
				{ status: 400 },
			);
		}
		return Response.json({ id: "cfg-1", version_id: "v-2", success: true });
	}) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
	process.env = { ...ORIGINAL_ENV };
});

async function callTool(
	name: string,
	args: Json,
): Promise<{ isError: boolean; text: string; data: Json }> {
	const { server } = createMcpServer({ toolDomains: ["configs"] });
	const client = new Client({ name: "config-targets-test", version: "1.0.0" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		const result = (await client.callTool({ name, arguments: args })) as {
			isError?: boolean;
			structuredContent?: { data?: Json };
		};
		return {
			isError: result.isError === true,
			text: JSON.stringify(result),
			data: result.structuredContent?.data ?? {},
		};
	} finally {
		await Promise.allSettled([client.close(), server.close()]);
	}
}

function writes(): Call[] {
	return calls.filter((call) => call.method !== "GET");
}

function sentTargets(): Json[] {
	const [write] = writes();
	assert.ok(write?.body, "expected one write");
	return (write.body.config as { targets: Json[] }).targets;
}

/** Every documented target field, plus one Portkey hasn't documented. */
function fullTarget(): Json {
	return {
		strategy: { mode: "fallback", on_status_codes: [429] },
		provider: "openai",
		api_key: "sk-target-secret-value",
		virtual_key: "vk-openai",
		cache: { mode: "semantic", max_age: 90 },
		retry: {
			attempts: 2,
			on_status_codes: [500, 502],
			use_retry_after_headers: true,
		},
		weight: 0.25,
		on_status_codes: [503],
		targets: [
			{
				provider: "anthropic",
				weight: 0.5,
				targets: [{ virtual_key: "vk-deep", nested_unknown: { a: [1, null] } }],
			},
		],
		request_timeout: 4500,
		custom_host: "https://llm.internal.example/v1",
		forward_headers: ["x-trace-id"],
		passthrough: false,
		override_params: { model: "gpt-4o", max_tokens: 64, stop: null },
		default_params: { temperature: 0.2 },
		drop_params: ["logit_bias"],
		azure_api_version: "2024-02-01",
		a_future_field: { enabled: true },
	};
}

function assertSameFields(actual: Json | undefined, expected: Json): void {
	assert.ok(actual, "expected a target");
	assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
	for (const [key, value] of Object.entries(expected)) {
		assert.equal(JSON.stringify(actual[key]), JSON.stringify(value), key);
	}
}

const WRITES = [
	["create_config", { name: "New" }],
	["update_config", { slug: "production" }],
] as const;

describe("config target fields survive writes", () => {
	for (const [tool, base] of WRITES) {
		it(`${tool} sends every target field unchanged, unknown keys included`, async () => {
			const result = await callTool(tool, {
				...base,
				targets: [fullTarget(), { provider: "openai", weight: 0.75 }],
			});

			assert.equal(result.isError, false, result.text);
			const [first, second] = sentTargets();
			assertSameFields(first, fullTarget());
			assert.deepEqual(second, { provider: "openai", weight: 0.75 });
			assert.ok(!result.text.includes("sk-target-secret-value"));
		});

		it(`${tool} accepts a target with only nested targets or passthrough`, async () => {
			const targets = [
				{
					strategy: { mode: "loadbalance" },
					targets: [{ provider: "openai" }],
				},
				{ passthrough: true },
			];
			const result = await callTool(tool, { ...base, targets });

			assert.equal(result.isError, false, result.text);
			assert.deepEqual(sentTargets(), targets);
		});

		it(`${tool} refuses a target that routes nowhere`, async () => {
			for (const target of [
				{},
				{ weight: 1, api_key: "sk-target-secret-value" },
				{ passthrough: false },
				{ targets: [] },
			]) {
				const result = await callTool(tool, { ...base, targets: [target] });
				assert.equal(result.isError, true, JSON.stringify(target));
				assert.match(result.text, /at least provider or virtual_key/);
				assert.ok(!result.text.includes("sk-target-secret-value"));
			}
			assert.equal(calls.length, 0);
		});
	}

	it("refuses a marker inside nested targets before any request", async () => {
		const targets = [{ targets: [{ targets: [{ api_key: "[REDACTED]" }] }] }];
		for (const [tool, args] of [
			["create_config", { name: "New", targets }],
			["update_config", { slug: "production", targets }],
			["update_config", { slug: "production", targets, dry_run: true }],
		] as const) {
			const result = await callTool(tool, args);
			assert.equal(result.isError, true, tool);
			assert.match(
				result.text,
				/targets\[0\]\.targets\[0\]\.targets\[0\]\.api_key/,
			);
		}
		assert.equal(calls.length, 0);
	});
});

describe("get_config shows the whole config", () => {
	it("returns every key with credentials masked, old fields at old paths", async () => {
		storedConfig = {
			auto_caching: true,
			request_timeout: 3000,
			cache: { mode: "simple", max_age: 60 },
			retry: { attempts: 3, on_status_codes: [429] },
			strategy: { mode: "fallback", on_status_codes: [500] },
			targets: [
				{
					provider: "openai",
					virtual_key: "vk-openai",
					api_key: "sk-target-secret-value",
					custom_host: "https://user:hunter2-password@llm.example/v1",
					weight: 2,
					targets: [{ api_key: "sk-nested-secret-value", weight: 1 }],
				},
			],
		};
		const result = await callTool("get_config", { slug: "production" });

		assert.equal(result.isError, false, result.text);
		for (const secret of [
			"sk-target-secret-value",
			"sk-nested-secret-value",
			"hunter2-password",
		]) {
			assert.ok(!result.text.includes(secret), secret);
		}
		assert.deepEqual(result.data, {
			id: "cfg-1",
			slug: "production",
			name: "Production",
			status: "active",
			config: {
				...storedConfig,
				targets: [
					{
						provider: "openai",
						virtual_key: "vk-openai",
						api_key: "[REDACTED]",
						custom_host: "https://[REDACTED]@llm.example/v1",
						weight: 2,
						targets: [{ api_key: "[REDACTED]", weight: 1 }],
					},
				],
			},
		});
	});

	it("targets read with get_config can be written back without loss", async () => {
		const targets = [
			{
				provider: "openai",
				weight: 0.7,
				custom_host: "https://llm.internal.example/v1",
				override_params: { model: "gpt-4o", temperature: 0 },
			},
			{ virtual_key: "vk-backup", weight: 0.3 },
		];
		storedConfig = { strategy: { mode: "loadbalance" }, targets };
		const read = await callTool("get_config", { slug: "production" });

		const result = await callTool("update_config", {
			slug: "production",
			targets: (read.data.config as { targets: Json[] }).targets,
		});

		assert.equal(result.isError, false, result.text);
		assert.deepEqual(writes()[0]?.body, { config: storedConfig });
	});
});

describe("stored nulls and string status codes round trip", () => {
	it("targets with null fields and string codes are written back as stored", async () => {
		const unset = Object.fromEntries(
			Object.keys(fullTarget()).map((key) => [key, null]),
		);
		const targets = [
			{ ...unset, provider: "openai" },
			{
				...unset,
				virtual_key: "vk-backup",
				on_status_codes: ["429", 503],
				retry: { attempts: 2, on_status_codes: ["500"] },
			},
		];
		storedConfig = { strategy: { mode: "fallback" }, targets };
		const read = await callTool("get_config", { slug: "production" });
		const shown = (read.data.config as { targets: Json[] }).targets;
		assert.deepEqual(shown, targets);

		const result = await callTool("update_config", {
			slug: "production",
			targets: shown,
		});

		assert.equal(result.isError, false, result.text);
		assert.deepEqual(writes()[0]?.body, { config: storedConfig });
	});

	for (const [tool, base] of WRITES) {
		it(`${tool} refuses a target whose routing fields are null`, async () => {
			for (const target of [
				{ provider: null },
				{ virtual_key: null },
				{ targets: null },
				{ passthrough: null },
				{
					provider: null,
					virtual_key: null,
					targets: null,
					passthrough: null,
				},
			]) {
				const result = await callTool(tool, { ...base, targets: [target] });
				assert.equal(result.isError, true, JSON.stringify(target));
				assert.match(result.text, /at least provider or virtual_key/);
			}
			assert.equal(calls.length, 0);
		});
	}
});

describe("target api_key never comes back", () => {
	it("is masked on both sides of a dry run", async () => {
		storedConfig = {
			targets: [{ provider: "openai", api_key: "sk-stored-secret-value" }],
		};
		const result = await callTool("update_config", {
			slug: "production",
			targets: [
				{
					provider: "openai",
					api_key: "sk-new-secret-value",
					targets: [{ api_key: "sk-nested-secret-value" }],
				},
			],
			dry_run: true,
		});

		assert.equal(result.isError, false, result.text);
		assert.equal(writes().length, 0);
		for (const secret of [
			"sk-stored-secret-value",
			"sk-new-secret-value",
			"sk-nested-secret-value",
		]) {
			assert.ok(!result.text.includes(secret), secret);
		}
		assert.match(result.text, /\[REDACTED\]/);
	});

	for (const [tool, base] of WRITES) {
		it(`is scrubbed from a ${tool} error that echoes it`, async () => {
			writeFailure =
				'Rejected sk-bare-secret-value, got {"api_key":"sk-bare-secret-value"} and sk-nested-secret-value';
			const result = await callTool(tool, {
				...base,
				targets: [
					{
						provider: "openai",
						api_key: "sk-bare-secret-value",
						targets: [{ api_key: "sk-nested-secret-value" }],
					},
				],
			});

			assert.equal(result.isError, true);
			assert.match(result.text, /Rejected \[REDACTED\]/);
			assert.ok(!result.text.includes("sk-bare-secret-value"), result.text);
			assert.ok(!result.text.includes("sk-nested-secret-value"), result.text);
		});
	}

	it("is scrubbed from an error echoing a stored key on a settings-only update", async () => {
		storedConfig = {
			targets: [{ provider: "openai", api_key: "sk-stored-secret-value" }],
		};
		writeFailure = "Rejected sk-stored-secret-value";
		const result = await callTool("update_config", {
			slug: "production",
			cache_mode: "simple",
		});

		assert.equal(result.isError, true);
		assert.ok(!result.text.includes("sk-stored-secret-value"), result.text);
	});
});
