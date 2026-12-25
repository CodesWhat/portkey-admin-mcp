/**
 * Routing targets must reach Portkey with every field they were given. PUT
 * /configs/{slug} replaces the whole config, so a field dropped on the way is
 * deleted upstream. Drives a real createMcpServer through an in-memory client,
 * so the input schemas run the way they do for a caller.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import {
	assertNoRedactedMarkers,
	redactCredentials,
} from "../src/lib/credential-redaction.js";
import { FetchError } from "../src/lib/fetch.js";
import { createMcpServer } from "../src/lib/mcp-server.js";
import { ConfigsService } from "../src/services/configs.service.js";
import { registerConfigsTools } from "../src/tools/configs.tools.js";
import { registerToolCallbacks } from "./helpers/tool-registry.js";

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
	domain: "configs" | "integrations" = "configs",
): Promise<{ isError: boolean; text: string; data: Json }> {
	const { server } = createMcpServer({ toolDomains: [domain] });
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

		it(`${tool} leaves a target without a provider for Portkey to judge`, async () => {
			const targets = [
				{ prompt_id: "pp-1" },
				{ cache: { mode: "simple" } },
				{ retry: { attempts: 2 } },
				{ forward_headers: ["x-trace-id"] },
				{ request_timeout: 1000 },
				{ weight: 1 },
				{ passthrough: false },
				{ targets: [] },
			];
			const result = await callTool(tool, { ...base, targets });

			assert.equal(result.isError, false, result.text);
			assert.deepEqual(sentTargets(), targets);
		});

		it(`${tool} refuses an empty target`, async () => {
			const result = await callTool(tool, { ...base, targets: [{}] });

			assert.equal(result.isError, true);
			assert.match(result.text, /at least one field that isn't null/);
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
		it(`${tool} refuses a target whose values are all null`, async () => {
			for (const target of [
				{ provider: null },
				{ targets: null },
				{ provider: null, virtual_key: null, weight: null, unknown: null },
			]) {
				const result = await callTool(tool, { ...base, targets: [target] });
				assert.equal(result.isError, true, JSON.stringify(target));
				assert.match(result.text, /at least one field that isn't null/);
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

type Callback = (params: unknown) => Promise<unknown>;

class QuickTimeoutConfigs extends ConfigsService {
	protected override readonly timeout = 20;
}

function directTool(name: string, service: ConfigsService): Callback {
	const callback = registerToolCallbacks((server) =>
		registerConfigsTools(server as never, { configs: service } as never),
	).get(name);
	assert.ok(callback, `expected ${name} to be registered`);
	return callback as Callback;
}

async function failureOf(run: () => Promise<unknown>): Promise<Error> {
	try {
		await run();
	} catch (error) {
		assert.ok(error instanceof Error, String(error));
		return error;
	}
	throw new Error("expected the call to fail");
}

/** Never answers, so the request ends when its own AbortSignal.timeout fires. */
function hangingFetch(): typeof globalThis.fetch {
	return ((_input: RequestInfo | URL, init?: RequestInit) =>
		new Promise((_resolve, reject) => {
			const signal = init?.signal;
			assert.ok(signal, "expected a timeout signal");
			const keepAlive = setTimeout(() => {}, 5000);
			signal.addEventListener("abort", () => {
				clearTimeout(keepAlive);
				reject(signal.reason);
			});
		})) as typeof globalThis.fetch;
}

describe("config write failures", () => {
	for (const [tool, base] of WRITES) {
		const run = (target: Json) => {
			globalThis.fetch = hangingFetch();
			// A settings-free update would read first, so write targets only.
			const service = new QuickTimeoutConfigs("test-key");
			if (tool === "update_config") {
				service.getConfig = async () => ({ config: {} }) as never;
			}
			return failureOf(() =>
				directTool(tool, service)({ ...base, targets: [target] }),
			);
		};

		it(`${tool} reports a timeout as a timeout`, async () => {
			const error = await run({
				provider: "openai",
				api_key: "sk-target-secret-value",
			});

			assert.equal(error.name, "TimeoutError");
			assert.match(error.message, /aborted due to timeout/);
		});

		it(`${tool} scrubs a timeout whose text holds a sent value`, async () => {
			const error = await run({ provider: "openai", api_key: "timeout" });

			assert.equal(
				error.message,
				"The operation was aborted due to [REDACTED]",
			);
		});

		it(`${tool} keeps FetchError and its status, without the raw text`, async () => {
			writeFailure = "Rejected sk-bare-secret-value";
			const error = await failureOf(() =>
				directTool(
					tool,
					new ConfigsService("test-key"),
				)({
					...base,
					targets: [{ provider: "openai", api_key: "sk-bare-secret-value" }],
				}),
			);

			assert.ok(error instanceof FetchError);
			assert.equal(error.status, 400);
			assert.equal(error.message, "Rejected [REDACTED]");
			const carried = `${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`;
			assert.ok(!carried.includes("sk-bare-secret-value"), carried);
		});

		it(`${tool} scrubs every credential leaf and URL credential`, async () => {
			const secrets = [
				"hdr-secret-value-1",
				"extra-header-secret",
				"pw-array-secret",
				"deep-secret-value",
				"svc-user-name",
				"p%40ss-word-99",
				"p@ss-word-99",
				"query-secret-value",
				"sk-prefix-value-and-longer-tail",
				"sk-prefix-value",
			];
			writeFailure = `Rejected ${secrets.join(" ")} and test, not the latest contest`;
			const result = await callTool(tool, {
				...base,
				targets: [
					{
						provider: "openai",
						api_key: "sk-prefix-value",
						aws_secret_access_key: "sk-prefix-value-and-longer-tail",
						session_token: "test",
						custom_headers: { "x-auth": "hdr-secret-value-1" },
						extra_headers: { "x-other": "extra-header-secret" },
						override_params: { password: ["pw-array-secret"] },
						credentials: { inner: { deep: "deep-secret-value" } },
						custom_host:
							"https://svc-user-name:p%40ss-word-99@llm.example/v1?sig=query-secret-value",
					},
				],
			});

			assert.equal(result.isError, true);
			for (const secret of secrets) {
				assert.ok(!result.text.includes(secret), `${secret}: ${result.text}`);
			}
			assert.ok(!result.text.includes("longer-tail"), result.text);
			assert.match(result.text, /and \[REDACTED\], not the latest contest/);
		});

		it(`${tool} withholds the error text when there is too much to scrub`, async () => {
			writeFailure = "Rejected header-value-4999";
			const headers = Object.fromEntries(
				Array.from({ length: 5000 }, (_, index) => [
					`h${index}`,
					`header-value-${index}`,
				]),
			);
			const result = await callTool(tool, {
				...base,
				targets: [{ provider: "openai", custom_headers: headers }],
			});

			assert.equal(result.isError, true);
			assert.ok(!result.text.includes("header-value-"), result.text);
			assert.match(result.text, /withheld/);
		});
	}
});

describe("the refusal to write the marker back", () => {
	const targets = [{ provider: "openai", api_key: "[REDACTED]" }];
	const usual =
		"Send the real value, or omit the field to keep the stored one.";

	it("tells update_config that omitting a target field removes it", async () => {
		for (const extra of [{}, { dry_run: true }]) {
			const result = await callTool("update_config", {
				slug: "production",
				targets,
				...extra,
			});
			assert.match(
				result.text,
				/omitting a field inside targets removes it: send the real value or leave targets out/,
			);
			assert.ok(!result.text.includes(usual), result.text);
		}
	});

	it("tells create_config there is nothing stored to keep", async () => {
		const result = await callTool("create_config", { name: "New", targets });

		assert.match(result.text, /A new config has nothing stored to keep/);
		assert.ok(!result.text.includes(usual), result.text);
	});

	it("keeps the usual text for other tools", async () => {
		const result = await callTool(
			"update_integration",
			{ slug: "azure", key: "[REDACTED]" },
			"integrations",
		);

		assert.ok(result.text.includes(usual), result.text);
		assert.throws(
			() => assertNoRedactedMarkers({ key: "[REDACTED]" }),
			(error: Error) => error.message.endsWith(usual),
		);
	});
});

describe("URL query credentials and extra_headers are masked", () => {
	const cases: ReadonlyArray<readonly [string, string, string]> = [
		[
			"custom_host",
			"https://h.example/v1?api-key=s3cr3t-a&api-version=2024",
			"https://h.example/v1?api-key=[REDACTED]&api-version=2024",
		],
		[
			"custom_host",
			"h.example/v1?x=1&sig=s3cr3t-b#frag",
			"h.example/v1?x=1&sig=[REDACTED]#frag",
		],
		[
			"url",
			"https://h.example/?code=s3cr3t-c",
			"https://h.example/?code=[REDACTED]",
		],
		[
			"note",
			"see https://h.example/?token=s3cr3t-d now",
			"see https://h.example/?token=[REDACTED] now",
		],
		[
			"webhookURL",
			"https://u:p@h.example/?key=s3cr3t-e&q=ok",
			"https://[REDACTED]@h.example/?key=[REDACTED]&q=ok",
		],
		[
			"note",
			"wss://h.example/?access_token=s3cr3t-f&subscription-key=s3cr3t-g",
			"wss://h.example/?access_token=[REDACTED]&subscription-key=[REDACTED]",
		],
		[
			"note",
			"https://h.example/?X-Amz-Signature=s3cr3t-h&api%5Fkey=s3cr3t-i",
			"https://h.example/?X-Amz-Signature=[REDACTED]&api%5Fkey=[REDACTED]",
		],
	];

	it("masks only the value, and the write guard refuses the result", () => {
		for (const [field, stored, shown] of cases) {
			const masked = redactCredentials({ [field]: stored });
			assert.deepEqual(masked, { [field]: shown }, stored);
			assert.deepEqual(redactCredentials(masked), masked, "idempotent");
			assert.throws(() => assertNoRedactedMarkers(masked), /Refusing/, shown);
		}
	});

	it("leaves ordinary URLs, params and fields alone", () => {
		const untouched = {
			url: "https://h.example/?api-version=1&max_tokens=5&idempotency-key=a&code=",
			note: "set code=5 and key=6",
			override_params: { key: "plain", code: "plain" },
		};
		assert.deepEqual(redactCredentials(untouched), untouched);
	});

	it("masks every value under extra_headers", () => {
		assert.deepEqual(
			redactCredentials({
				extra_headers: { "x-any": "s3cr3t", nested: { a: null } },
			}),
			{
				extra_headers: { "x-any": "[REDACTED]", nested: { a: "[REDACTED]" } },
			},
		);
	});

	it("applies to get_config and its round trip is refused", async () => {
		storedConfig = {
			targets: [
				{
					provider: "openai",
					custom_host: "h.example/v1?api-key=s3cr3t-a",
					extra_headers: { "x-any": "s3cr3t-b" },
					override_params: { key: "plain" },
				},
			],
		};
		const read = await callTool("get_config", { slug: "production" });
		assert.ok(!read.text.includes("s3cr3t"), read.text);
		const shown = (read.data.config as { targets: Json[] }).targets;
		assert.deepEqual(shown[0]?.override_params, { key: "plain" });

		const result = await callTool("update_config", {
			slug: "production",
			targets: shown,
		});
		assert.match(result.text, /targets\[0\]\.custom_host/);
		assert.equal(writes().length, 0);
	});
});

describe("empty and null credential values", () => {
	it("read back as stored and can be written again", async () => {
		storedConfig = {
			targets: [{ provider: "openai", api_key: "", virtual_key: null }],
		};
		const read = await callTool("get_config", { slug: "production" });
		const shown = (read.data.config as { targets: Json[] }).targets;
		assert.deepEqual(shown, storedConfig.targets);

		await callTool("update_config", { slug: "production", targets: shown });
		assert.deepEqual(writes()[0]?.body, { config: storedConfig });
	});

	it("show as themselves in a dry run diff, as they do in current", async () => {
		storedConfig = {
			strategy: { mode: "fallback" },
			targets: [
				{
					provider: "openai",
					api_key: null,
					password: "",
					custom_headers: { a: null },
				},
			],
		};
		const result = await callTool("update_config", {
			slug: "production",
			targets: [
				{
					provider: "openai",
					api_key: "sk-new-secret-value",
					password: null,
					custom_headers: { a: "header-secret-value" },
				},
			],
			dry_run: true,
		});

		assert.deepEqual(result.data.changes, [
			{
				path: "config.targets[0].api_key",
				op: "replace",
				before: null,
				after: "[REDACTED]",
			},
			{
				path: "config.targets[0].custom_headers.a",
				op: "replace",
				before: "[REDACTED]",
				after: "[REDACTED]",
			},
			{
				path: "config.targets[0].password",
				op: "replace",
				before: "",
				after: null,
			},
		]);
	});
});
