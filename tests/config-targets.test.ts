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
import { scrubSentCredentials } from "../src/lib/sent-credentials.js";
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
let writeStatus: number;
let storedRecord: Json | undefined;

beforeEach(() => {
	process.env.PORTKEY_API_KEY = "test-key-config-targets";
	delete process.env.PORTKEY_TOOL_DOMAINS;
	originalFetch = globalThis.fetch;
	calls = [];
	storedConfig = {};
	writeFailure = undefined;
	writeStatus = 400;
	storedRecord = undefined;
	globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		const body =
			init?.body === undefined
				? undefined
				: (JSON.parse(String(init.body)) as Json);
		calls.push({ method, body });
		if (method === "GET") {
			if (storedRecord) return Response.json(storedRecord);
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
				{ status: writeStatus },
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
	domain:
		| "configs"
		| "integrations"
		| "guardrails"
		| "mcp-integrations" = "configs",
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
			assert.match(result.text, /HTTP 400/);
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

describe("a secret the pattern scrubber cuts or renames still goes", () => {
	// Each echo passes through the real error scrubber in fetch.ts first.
	const cases: ReadonlyArray<readonly [string, Json, string, string[]]> = [
		[
			"a key echoed without its auth scheme",
			{ custom_headers: { Authorization: "Bearer sk-live-abcdef123456" } },
			"Invalid credential sk-live-abcdef123456",
			["sk-live-abcdef123456"],
		],
		[
			"a short key echoed without its auth scheme",
			{ custom_headers: { Authorization: "apikey k9x7" } },
			"bad key k9x7",
			["k9x7"],
		],
		[
			"a cookie cut at its semicolon",
			{ custom_headers: { Cookie: "sid=abcdefgh1234; csrf=tail-secret-9" } },
			"Cookie: sid=abcdefgh1234; csrf=tail-secret-9",
			["abcdefgh1234", "tail-secret-9"],
		],
		[
			"a key cut at a semicolon",
			{ api_key: "abc123;def456tail" },
			"api_key=abc123;def456tail",
			["def456tail"],
		],
		[
			"a key cut by the Bearer pattern",
			{ api_key: "abcdefgh:tail-secret-10" },
			"sent Bearer abcdefgh:tail-secret-10",
			["tail-secret-10"],
		],
		[
			"a cookie the scrubber masks in two places",
			{
				custom_headers: {
					Cookie: "sid=abcdefgh1234; csrf=tail-secret-9; token=q1",
				},
			},
			"Cookie: sid=abcdefgh1234; csrf=tail-secret-9; token=q1",
			["tail-secret-9"],
		],
		[
			"numbers under a credential key and a header map",
			{ password: 98765432, custom_headers: { pin: 87654321 } },
			"rejected 98765432 and 87654321",
			["98765432", "87654321"],
		],
	];
	for (const [tool, base] of WRITES) {
		for (const [label, fields, echo, secrets] of cases) {
			it(`${tool} removes ${label}`, async () => {
				writeFailure = echo;
				writeStatus = 422;
				const result = await callTool(tool, {
					...base,
					targets: [{ provider: "openai", ...fields }],
				});

				assert.equal(result.isError, true);
				assert.equal(writes().length, 1);
				for (const secret of secrets) {
					assert.ok(!result.text.includes(secret), result.text);
				}
			});
		}
	}

	it("withholds the text for a value with too many cut points", () => {
		const started = performance.now();
		const text = scrubSentCredentials("bad request", {
			api_key: "abcdefgh;".repeat(20_000),
		});

		assert.match(text, /withheld/);
		assert.ok(performance.now() - started < 1000);
	});

	it("still scrubs a service account JSON sent as one string", () => {
		const account = JSON.stringify(
			{
				type: "service_account",
				project_id: "demo-project",
				private_key: `-----BEGIN PRIVATE KEY-----\n${`${"A".repeat(64)}\n`.repeat(26)}-----END PRIVATE KEY-----\n`,
				client_email: "svc@demo-project.iam.example",
			},
			null,
			2,
		);
		assert.equal(
			scrubSentCredentials("bad project", {
				vertex_service_account_json: { private_key: account },
			}),
			"bad project",
		);
	});
});

describe("userinfo and semicolons in URLs are masked", () => {
	const URLS = {
		proxy: "https://u:s3cr3t-p@h.example",
		file_urls: ["https://u:s3cr3t-f@h.example/f?sig=s3cr3t-q"],
	};
	const MASKED = {
		proxy: "https://[REDACTED]@h.example",
		file_urls: ["https://[REDACTED]@h.example/f?sig=[REDACTED]"],
	};

	it("masks userinfo wherever the string sits", async () => {
		assert.deepEqual(redactCredentials(URLS), MASKED);
		storedConfig = { targets: [{ provider: "openai", ...URLS }] };
		const read = await callTool("get_config", { slug: "production" });
		assert.ok(!read.text.includes("s3cr3t"), read.text);
		assert.throws(() => assertNoRedactedMarkers(MASKED), /Refusing/);
	});

	it("masks them in a dry run diff", async () => {
		storedConfig = { targets: [{ provider: "openai", ...URLS }] };
		const result = await callTool("update_config", {
			slug: "production",
			targets: [
				{
					provider: "openai",
					proxy: "https://u:s3cr3t-new@h.example",
					file_urls: ["https://u:s3cr3t-new@h.example/g"],
				},
			],
			dry_run: true,
		});
		assert.ok(!result.text.includes("s3cr3t"), result.text);
	});

	const cases: ReadonlyArray<readonly [string, string, string]> = [
		[
			"custom_host",
			"https://h.example/v1?a=1;key=s3cr3t-a",
			"https://h.example/v1?a=1;key=[REDACTED]",
		],
		[
			"custom_host",
			"h.example/v1;api_key=s3cr3t-b",
			"h.example/v1;api_key=[REDACTED]",
		],
		[
			"custom_host",
			"https://h.example/?key=s3cr3t;tail-c",
			"https://h.example/?key=[REDACTED]",
		],
		[
			"url",
			"https://h.example/?key=s3cr3t;tail;x=1&y=2",
			"https://h.example/?key=[REDACTED];x=1&y=2",
		],
		[
			"note",
			"see https://h.example/?a=1;sig=s3cr3t;tail-d now",
			"see https://h.example/?a=1;sig=[REDACTED] now",
		],
	];

	it("treats ; as a query separator without leaving a tail", () => {
		for (const [field, stored, shown] of cases) {
			const masked = redactCredentials({ [field]: stored });
			assert.deepEqual(masked, { [field]: shown }, stored);
			assert.deepEqual(redactCredentials(masked), masked, "idempotent");
			assert.throws(() => assertNoRedactedMarkers(masked), /Refusing/, shown);
		}
	});

	it("masks a long run of semicolons in linear time", () => {
		const started = performance.now();
		redactCredentials({ url: `https://h/?key=${";a".repeat(500_000)}` });
		redactCredentials({ url: `https://h/?${";".repeat(1_000_000)}` });
		assert.ok(performance.now() - started < 1000);
	});

	it("refuses a masked parameter whose name holds a space", () => {
		const masked = redactCredentials({
			custom_host: "https://h.example?my key=s3cr3t",
		});
		assert.deepEqual(masked, {
			custom_host: "https://h.example?my key=[REDACTED]",
		});
		for (const payload of [
			masked,
			{ url: "h.example/v1?x=1&my key=%5BREDACTED%5D" },
		]) {
			assert.throws(() => assertNoRedactedMarkers(payload), /Refusing/);
		}
	});

	it("still accepts prose that only looks like a parameter", () => {
		assertNoRedactedMarkers({
			note: "why? answer=[REDACTED]",
			description: "R&D budget=[REDACTED]",
			text: "# Config key=[REDACTED]",
		});
	});
});

describe("update_guardrail says what a partial checks or actions removes", () => {
	it("on a write and on a dry run", async () => {
		for (const extra of [{}, { dry_run: true }]) {
			const result = await callTool(
				"update_guardrail",
				{
					guardrail_id: "g-1",
					checks: [
						{ id: "default.jwt", parameters: { api_key: "[REDACTED]" } },
					],
					...extra,
				},
				"guardrails",
			);
			assert.equal(result.isError, true);
			assert.match(
				result.text,
				/omitting a field inside them removes it: send the real value or leave checks and actions out/,
			);
			assert.ok(!result.text.includes("to keep the stored one"), result.text);
		}
		assert.equal(calls.length, 0);
	});
});

describe("MCP integration URLs mask query credentials", () => {
	it("on read, and the masked URL is refused on write", async () => {
		storedRecord = {
			id: "mcp-1",
			slug: "mcp",
			url: "https://u:s3cr3t-a@h.example/mcp?api-key=s3cr3t-b&v=1",
		};
		const read = await callTool(
			"get_mcp_integration",
			{ id: "mcp-1" },
			"mcp-integrations",
		);
		assert.ok(!read.text.includes("s3cr3t"), read.text);
		assert.equal(
			read.data.url,
			"https://[REDACTED]@h.example/mcp?api-key=[REDACTED]&v=1",
		);

		const write = await callTool(
			"update_mcp_integration",
			{ id: "mcp-1", url: "https://h.example/mcp?api-key=[REDACTED]" },
			"mcp-integrations",
		);
		assert.match(write.text, /Refusing/);
		assert.equal(writes().length, 0);
	});
});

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

describe("tails of a header that carries no credential", () => {
	const AGENT = { "User-Agent": "acme-sync/1.0 provider" };
	const ECHO = "Unknown providers: provider_id is not valid";

	for (const [tool, base] of WRITES) {
		it(`${tool} leaves a longer word that only holds the tail`, async () => {
			writeFailure = ECHO;
			const result = await callTool(tool, {
				...base,
				targets: [{ provider: "openai", custom_headers: AGENT }],
			});

			assert.equal(result.isError, true);
			assert.ok(result.text.includes(ECHO), result.text);
		});

		it(`${tool} still removes the whole value and a tail that stands alone`, async () => {
			writeFailure = `rejected ${AGENT["User-Agent"]} then (provider) alone`;
			const result = await callTool(tool, {
				...base,
				targets: [{ provider: "openai", custom_headers: AGENT }],
			});

			assert.equal(result.isError, true);
			assert.ok(!result.text.includes("acme-sync"), result.text);
			assert.match(result.text, /then \(\[REDACTED\]\) alone/);
		});
	}

	// A letters-only tail, the one kind an ordinary header matches as a word.
	const WORD = "tailsecretzz";
	const kept: Array<[label: string, sent: unknown]> = [
		...[
			"Authorization",
			"x-api-key",
			"Cookie",
			"x-portkey-virtual-key",
			"X-Amz-Signature",
			"x-portkey-config",
		].map((name): [string, unknown] => [
			`the ${name} header`,
			{ custom_headers: { [name]: `abc ${WORD}` } },
		]),
		[
			"a value that names a credential",
			{ custom_headers: { "x-note": `api_key: ${WORD}` } },
		],
		[
			"a value with an auth scheme",
			{ custom_headers: { "x-note": `Token abc ${WORD}` } },
		],
		[
			"a header map under a credential key",
			{ credentials: { headers: { "x-note": `abc ${WORD}` } } },
		],
		["a header list", { headers: [{ name: "x-note", value: `abc ${WORD}` }] }],
		["a repeated header", { headers: { "x-note": [`abc ${WORD}`] } }],
		[
			"a value that is also an api_key",
			{
				custom_headers: { "x-note": `abc ${WORD}` },
				api_key: `abc ${WORD}`,
			},
		],
		[
			"an api_key that is also a header value",
			{
				api_key: `abc ${WORD}`,
				custom_headers: { "x-note": `abc ${WORD}` },
			},
		],
	];
	for (const [label, sent] of kept) {
		it(`keeps removing a glued word for ${label}`, () => {
			const out = scrubSentCredentials(`echo xx${WORD}yy`, sent);
			assert.ok(!out.includes(WORD), out);
		});
	}

	const notWords: Array<[label: string, tail: string]> = [
		["digits", "abc123def456"],
		["a hyphen", "tail-secret"],
		["an underscore", "tail_secret"],
		["mixed case", "tailSecretZz"],
		["a symbol", "tailsecret!"],
		["letters outside ASCII", "tailsécret"],
		["16 letters", "abcdefghijklmnop"],
		["a long run of letters", "qzjxkvwpmfhgtrnbdlsyc"],
	];
	for (const [label, tail] of notWords) {
		it(`keeps removing a glued tail with ${label}`, () => {
			const out = scrubSentCredentials(`echo xx${tail}yy`, {
				custom_headers: { "x-note": `Key ${tail}` },
			});
			assert.equal(out, "echo xx[REDACTED]yy");
		});
	}

	it("keeps removing every encoded spelling of a tail that isn't a word", () => {
		const tail = 'a+b/c="d" e';
		const spellings = [
			encodeURIComponent(tail),
			encodeURIComponent(tail).replace(/%[0-9A-F]{2}/g, (hex) =>
				hex.toLowerCase(),
			),
			new URLSearchParams({ k: tail }).toString().slice(2),
			JSON.stringify(tail).slice(1, -1),
		];
		for (const spelling of spellings) {
			const out = scrubSentCredentials(`echo xx${spelling}yy`, {
				custom_headers: { "x-note": `Key ${tail}` },
			});
			assert.equal(out, "echo xx[REDACTED]yy", spelling);
		}
	});

	it("matches a word of up to 15 letters as a word, in three shapes", () => {
		for (const word of [
			"provider",
			"Provider",
			"PROVIDER",
			"abcdefghijklmno",
		]) {
			const sent = { custom_headers: { "x-note": `agent ${word}` } };
			const glued = `echo ${word}s and ${word}_id`;

			assert.equal(scrubSentCredentials(glued, sent), glued);
			assert.equal(
				scrubSentCredentials(`echo ${word}.`, sent),
				"echo [REDACTED].",
			);
		}
	});

	it("keeps a header tail out of the error and the log", async () => {
		writeFailure = "rejected tail-secret-88.";
		let text = "";
		const logged = await capturingLogs(async () => {
			const result = await callTool("update_config", {
				slug: "production",
				targets: [
					{
						provider: "openai",
						custom_headers: { "x-note": "abc tail-secret-88" },
					},
				],
			});
			text = result.text;
		});

		assert.ok(!text.includes("tail-secret-88"), text);
		assert.ok(!logged.includes("tail-secret-88"), logged);
	});
});

describe("a credential in a URL nested in another URL's query", () => {
	const NESTED =
		"https://a.example/cb?next=https://user:s3cr3t-pw@b.example/x?api_key=s3cr3t-nested";
	const MASKED =
		"https://a.example/cb?next=https://[REDACTED]@b.example/x?api_key=[REDACTED]";

	it("is removed from a failed write's error", async () => {
		writeFailure = "rejected s3cr3t-nested for s3cr3t-pw";
		const result = await callTool("update_config", {
			slug: "production",
			targets: [{ provider: "openai", proxy: NESTED }],
		});

		assert.equal(result.isError, true);
		assert.ok(!result.text.includes("s3cr3t"), result.text);
	});

	it("is removed from a failed write's log", async () => {
		writeFailure = "rejected s3cr3t-nested for s3cr3t-pw";
		const logged = await capturingLogs(async () => {
			await callTool("update_config", {
				slug: "production",
				targets: [{ provider: "openai", proxy: NESTED }],
			});
		});

		assert.match(logged, /HTTP request failed|rejected/);
		assert.ok(!logged.includes("s3cr3t"), logged);
	});

	it("is masked by get_config, and refused when written back", async () => {
		storedConfig = {
			targets: [{ provider: "openai", custom_host: NESTED, note: NESTED }],
		};
		const read = await callTool("get_config", { slug: "production" });

		assert.ok(!read.text.includes("s3cr3t"), read.text);
		assert.ok(read.text.includes(MASKED), read.text);
		assert.throws(() => assertNoRedactedMarkers({ note: MASKED }), /Refusing/);
	});
});

describe("a password beside userinfo that holds no secret", () => {
	it("stays out of a failed write's error and log", async () => {
		writeFailure = "rejected s3cr3t-ssh-pw for ssh://git:s3cr3t-ssh-pw@host";
		let text = "";
		const logged = await capturingLogs(async () => {
			const result = await callTool("update_config", {
				slug: "production",
				targets: [
					{
						provider: "openai",
						repo: "ssh://git:s3cr3t-ssh-pw@host",
						docs: "https://a.com,ops@a.com",
					},
				],
			});
			text = result.text;
		});

		assert.match(text, /rejected/);
		assert.ok(!text.includes("s3cr3t"), text);
		assert.ok(!logged.includes("s3cr3t"), logged);
	});
});

describe("withheld error text keeps the HTTP status", () => {
	const headers = Object.fromEntries(
		Array.from({ length: 5000 }, (_, index) => [
			`h${index}`,
			`header-value-${index}`,
		]),
	);
	const args = {
		slug: "production",
		targets: [{ provider: "openai", custom_headers: headers }],
	};

	it("names it for a response that is not valid JSON", async () => {
		globalThis.fetch = (async () =>
			new Response("header-value-1 was not accepted", {
				status: 200,
			})) as typeof globalThis.fetch;
		const result = await callTool("create_config", {
			name: "New",
			targets: args.targets,
		});

		assert.equal(result.isError, true);
		assert.match(result.text, /withheld[^"]*\(HTTP 200\)/);
		assert.ok(!result.text.includes("header-value-"), result.text);
	});

	it("leaves it out when there was no response", () => {
		const out = scrubSentCredentials("socket hang up", {
			custom_headers: headers,
		});

		assert.match(out, /withheld/);
		assert.ok(!out.includes("HTTP"), out);
	});
});

describe("URL and header credentials in a failed write", () => {
	for (const [tool, base] of WRITES) {
		it(`${tool} masks a query credential Portkey repeats`, async () => {
			writeFailure = "see https://a.com/x?api_key=kkkk-made-up&page=2";
			let result = { isError: false, text: "" };
			const logged = await capturingLogs(async () => {
				result = await callTool(tool, {
					...base,
					targets: [{ provider: "openai" }],
				});
			});

			assert.equal(result.isError, true);
			for (const text of [result.text, logged]) {
				assert.ok(text.includes("api_key=[REDACTED]&page=2"), text);
				assert.ok(!text.includes("kkkk-made-up"), text);
			}
		});

		// The pattern scrubber must not cut a sent secret before it is matched.
		it(`${tool} removes a whole sent secret found inside a skipped value`, async () => {
			writeFailure = "detail: api_key=Made-up0ne&3x was refused";
			let result = { isError: false, text: "" };
			const logged = await capturingLogs(async () => {
				result = await callTool(tool, {
					...base,
					targets: [{ provider: "openai", api_key: "Made-up0ne&3x" }],
				});
			});

			assert.equal(result.isError, true);
			for (const text of [result.text, logged]) {
				assert.ok(text.includes("was refused"), text);
				assert.ok(!text.includes("&3x"), text);
				assert.ok(!text.includes("Made-up0ne"), text);
			}
		});

		it(`${tool} removes a percent-encoded nested credential repeated bare`, async () => {
			writeFailure = "upstream refused enc-made-up-value";
			const result = await callTool(tool, {
				...base,
				targets: [
					{
						provider: "openai",
						custom_host:
							"https://h.example/?to=https%3A%2F%2Fb.com%3Fapi_key%3Denc-made-up-value",
					},
				],
			});

			assert.equal(result.isError, true);
			assert.ok(!result.text.includes("enc-made-up-value"), result.text);
		});

		const tail = { "X-R": "zz;cut hunterword" };
		for (const [order, target] of [
			["key first", { api_key: "cut hunterword", custom_headers: tail }],
			["header first", { custom_headers: tail, api_key: "cut hunterword" }],
		] as const) {
			it(`${tool} removes a key's word that is also a header's tail, ${order}`, async () => {
				writeFailure = "got hunterwordx";
				let result = { isError: false, text: "" };
				const logged = await capturingLogs(async () => {
					result = await callTool(tool, {
						...base,
						targets: [{ provider: "openai", ...target }],
					});
				});

				assert.equal(result.isError, true);
				for (const text of [result.text, logged]) {
					assert.ok(text.includes("got [REDACTED]x"), text);
				}
			});
		}

		it(`${tool} removes a header's word after an encoded space`, async () => {
			writeFailure = "Bearer teamteam%20hunterword";
			let result = { isError: false, text: "" };
			const logged = await capturingLogs(async () => {
				result = await callTool(tool, {
					...base,
					targets: [
						{
							provider: "openai",
							custom_headers: { "X-Route": "teamteam hunterword" },
						},
					],
				});
			});

			assert.equal(result.isError, true);
			for (const text of [result.text, logged]) {
				assert.ok(text.includes("%20[REDACTED]"), text);
				assert.ok(!text.includes("hunterword"), text);
			}
		});
	}

	it("removes the word whichever key comes first, and after %XX", () => {
		const headers = { "X-R": "zz;cut hunterword" };
		for (const sent of [
			{ api_key: "cut hunterword", headers },
			{ headers, api_key: "cut hunterword" },
		]) {
			assert.equal(
				scrubSentCredentials("got hunterwordx", sent),
				"got [REDACTED]x",
			);
		}
		const sent = { headers: { "X-Route": "teamteam hunterword" } };
		assert.equal(
			scrubSentCredentials("a%2Fhunterword and 0hunterword", sent),
			"a%2F[REDACTED] and 0hunterword",
		);
	});
});

const SIGNALS = ["made-up-signal", "another-signal"];
const CONDITIONAL = {
	mode: "conditional",
	// biome-ignore lint/suspicious/noThenProperty: Portkey's condition field
	conditions: [{ query: { "metadata.tier": "pro" }, then: "a" }],
	default: "a",
};

function sentConfig(): Json {
	const [write] = writes();
	assert.ok(write?.body, "expected one write");
	return write.body.config as Json;
}

describe("config input sets any top-level key", () => {
	it("create_config sends a config-only request as given", async () => {
		const config = {
			signals: SIGNALS,
			input_guardrails: ["pg-made-up"],
			strategy: CONDITIONAL,
			targets: [{ name: "a", provider: "openai", a_future_field: 1 }],
		};
		const result = await callTool("create_config", { name: "New", config });

		assert.equal(result.isError, false, result.text);
		assert.deepEqual(writes()[0]?.body, { name: "New", config });
	});

	it("create_config leaves out null keys", async () => {
		const result = await callTool("create_config", {
			name: "New",
			config: { provider: "openai", cache: null },
		});

		assert.equal(result.isError, false, result.text);
		assert.deepEqual(sentConfig(), { provider: "openai" });
	});

	for (const config of [{}, { cache: null, signals: null }]) {
		it(`create_config refuses ${JSON.stringify(config)}`, async () => {
			const result = await callTool("create_config", { name: "New", config });

			assert.equal(result.isError, true);
			assert.match(result.text, /At least one config setting \(config, /);
			assert.equal(calls.length, 0);
		});
	}

	const stored = () => ({
		signals: ["old-signal"],
		output_guardrails: ["pg-old"],
		cache: { mode: "simple", max_age: 60 },
		request_timeout: null,
		a_future_field: { keep: true },
	});

	it("update_config sets, replaces whole and removes keys", async () => {
		storedConfig = stored();
		const result = await callTool("update_config", {
			slug: "production",
			config: {
				input_guardrails: ["pg-new"],
				cache: { mode: "semantic" },
				output_guardrails: null,
				never_stored: null,
			},
		});

		assert.equal(result.isError, false, result.text);
		assert.deepEqual(sentConfig(), {
			signals: ["old-signal"],
			cache: { mode: "semantic" },
			request_timeout: null,
			a_future_field: { keep: true },
			input_guardrails: ["pg-new"],
		});
	});

	it("update_config merges flat fields and config on different settings", async () => {
		storedConfig = stored();
		const result = await callTool("update_config", {
			slug: "production",
			cache_max_age: 90,
			config: { signals: SIGNALS },
		});

		assert.equal(result.isError, false, result.text);
		assert.deepEqual(sentConfig(), {
			...stored(),
			cache: { mode: "simple", max_age: 90 },
			signals: SIGNALS,
		});
	});

	it("create_config takes flat fields beside config", async () => {
		const result = await callTool("create_config", {
			name: "New",
			retry_attempts: 2,
			config: { signals: SIGNALS },
		});

		assert.equal(result.isError, false, result.text);
		assert.deepEqual(sentConfig(), {
			retry: { attempts: 2 },
			signals: SIGNALS,
		});
	});

	it("update_config with an empty config reads and writes no config", async () => {
		const result = await callTool("update_config", {
			slug: "production",
			name: "Renamed",
			config: {},
		});

		assert.equal(result.isError, false, result.text);
		assert.deepEqual(calls, [{ method: "PUT", body: { name: "Renamed" } }]);
	});

	it("update_config counts an all-null config as a change", async () => {
		storedConfig = stored();
		const result = await callTool("update_config", {
			slug: "production",
			config: { signals: null },
		});

		assert.equal(result.isError, false, result.text);
		const { signals: _signals, ...rest } = stored();
		assert.deepEqual(sentConfig(), rest);
	});

	const TWICE: Array<[string, Json, string]> = [
		["cache", { cache_mode: "simple" }, "cache_mode/cache_max_age"],
		["cache", { cache_max_age: 5 }, "cache_mode/cache_max_age"],
		["retry", { retry_attempts: 2 }, "retry_attempts/retry_on_status_codes"],
		[
			"retry",
			{ retry_on_status_codes: [429] },
			"retry_attempts/retry_on_status_codes",
		],
		["strategy", { strategy_mode: "single" }, "strategy_mode"],
		["targets", { targets: [{ provider: "openai" }] }, "targets"],
		["auto_caching", { auto_caching: false }, "auto_caching"],
	];
	for (const [key, flat, names] of TWICE) {
		it(`refuses config.${key} beside ${Object.keys(flat)[0]}`, async () => {
			for (const [tool, base] of [
				...WRITES,
				["update_config", { slug: "production", dry_run: true }],
			] as const) {
				const result = await callTool(tool, {
					...base,
					...flat,
					config: { [key]: null },
				});
				assert.equal(result.isError, true, tool);
				assert.ok(
					result.text.includes(`Pass config.${key} or ${names}, not both`),
					result.text,
				);
			}
			assert.equal(calls.length, 0);
		});
	}

	for (const [tool, base] of WRITES) {
		it(`${tool} checks config.targets like targets`, async () => {
			const result = await callTool(tool, {
				...base,
				config: { targets: [{}] },
			});

			assert.equal(result.isError, true);
			assert.match(result.text, /config\.targets/);
			assert.match(result.text, /at least one field that isn't null/);
			assert.equal(calls.length, 0);
		});

		it(`${tool} refuses config.targets that isn't a list`, async () => {
			const result = await callTool(tool, {
				...base,
				config: { targets: { provider: "openai" } },
			});

			assert.equal(result.isError, true);
			assert.match(result.text, /config\.targets/);
			assert.equal(calls.length, 0);
		});

		it(`${tool} refuses the marker inside config`, async () => {
			const result = await callTool(tool, {
				...base,
				config: { virtual_key: "vk-a", api_key: "[REDACTED]" },
			});

			assert.equal(result.isError, true);
			assert.match(result.text, /config\.api_key/);
			assert.equal(calls.length, 0);
		});

		it(`${tool} scrubs a credential in config from an echoed error`, async () => {
			writeFailure = "rejected sk-config-made-up-value";
			const result = await callTool(tool, {
				...base,
				config: { api_key: "sk-config-made-up-value" },
			});

			assert.equal(result.isError, true);
			assert.equal(writes().length, 1);
			assert.ok(!result.text.includes("sk-config-made-up-value"), result.text);
		});

		for (const mode of ["single", "conditional"]) {
			it(`${tool} accepts strategy_mode ${mode}`, async () => {
				const result = await callTool(tool, { ...base, strategy_mode: mode });

				assert.equal(result.isError, false, result.text);
				assert.deepEqual(sentConfig().strategy, { mode });
			});
		}

		it(`${tool} refuses an unknown strategy_mode`, async () => {
			const result = await callTool(tool, {
				...base,
				strategy_mode: "random",
			});

			assert.equal(result.isError, true);
			assert.equal(calls.length, 0);
		});
	}

	it("says how to fix a marker inside config", async () => {
		const result = await callTool("update_config", {
			slug: "production",
			config: { api_key: "[REDACTED]" },
		});

		assert.match(
			result.text,
			/A key in config is sent whole too: send the real value or leave that key out/,
		);
	});

	it("masks a credential in a dry run and writes nothing", async () => {
		storedConfig = stored();
		const result = await callTool("update_config", {
			slug: "production",
			config: { api_key: "sk-config-made-up-value", output_guardrails: null },
			dry_run: true,
		});

		assert.equal(result.isError, false, result.text);
		assert.equal(writes().length, 0);
		assert.ok(!result.text.includes("sk-config-made-up-value"), result.text);
		assert.deepEqual(result.data.changes, [
			{ path: "config.api_key", op: "add", after: "[REDACTED]" },
			{ path: "config.output_guardrails", op: "remove", before: ["pg-old"] },
		]);
	});

	it("takes what get_config showed back unchanged, less stored nulls", async () => {
		storedConfig = {
			...stored(),
			strategy: CONDITIONAL,
			targets: [{ name: "a", provider: "openai", api_key: null }],
		};
		const read = await callTool("get_config", { slug: "production" });

		const result = await callTool("update_config", {
			slug: "production",
			config: read.data.config,
		});

		assert.equal(result.isError, false, result.text);
		const { request_timeout: _unset, ...expected } = storedConfig;
		assert.deepEqual(sentConfig(), expected);
	});
});
