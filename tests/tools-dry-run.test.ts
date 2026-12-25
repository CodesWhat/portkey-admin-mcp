import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ConfigsService } from "../src/services/configs.service.js";
import { GuardrailsService } from "../src/services/guardrails.service.js";
import { registerConfigsTools } from "../src/tools/configs.tools.js";
import { registerGuardrailsTools } from "../src/tools/guardrails.tools.js";
import {
	parseToolResult,
	registerToolCallbacks,
} from "./helpers/tool-registry.js";

const BASE_URL = "https://api.example.com/v1";

type FetchCall = { method: string; url: string; body?: unknown };

let originalFetch: typeof globalThis.fetch;
let calls: FetchCall[] = [];
let getResponse: unknown = {};
let putResponse: unknown = {};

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
		return Response.json(method === "GET" ? getResponse : putResponse);
	}) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
});

function countByMethod(method: string): number {
	return calls.filter((call) => call.method === method).length;
}

function writeCalls(): FetchCall[] {
	return calls.filter((call) => call.method !== "GET");
}

function updateConfig(): (params: unknown) => Promise<unknown> {
	const callbacks = registerToolCallbacks((server) => {
		registerConfigsTools(
			server as never,
			{ configs: new ConfigsService("test-key", BASE_URL) } as never,
		);
	});
	const callback = callbacks.get("update_config");
	assert.ok(callback, "expected update_config to be registered");
	return callback;
}

function updateGuardrail(): (params: unknown) => Promise<unknown> {
	const callbacks = registerToolCallbacks((server) => {
		registerGuardrailsTools(
			server as never,
			{ guardrails: new GuardrailsService("test-key", BASE_URL) } as never,
		);
	});
	const callback = callbacks.get("update_guardrail");
	assert.ok(callback, "expected update_guardrail to be registered");
	return callback;
}

const CURRENT_CONFIG = {
	auto_caching: true,
	cache: { mode: "simple", max_age: 60 },
	retry: { attempts: 3, on_status_codes: [500] },
	targets: [{ provider: "openai" }, { provider: "anthropic" }],
};

function configResponse(config: unknown): Record<string, unknown> {
	return {
		id: "cfg-1",
		slug: "production",
		name: "Production",
		status: "active",
		config,
	};
}

describe("update_config dry_run", () => {
	it("reads once, writes nothing, and returns the body and a structural diff", async () => {
		getResponse = configResponse(CURRENT_CONFIG);
		const result = parseToolResult(
			await updateConfig()({
				slug: "production",
				name: "Renamed",
				cache_mode: "semantic",
				strategy_mode: "fallback",
				targets: [{ provider: "openai" }],
				dry_run: true,
			}),
		);

		assert.equal(countByMethod("GET"), 1);
		assert.equal(countByMethod("PUT"), 0);
		assert.equal(countByMethod("PATCH"), 0);
		assert.equal(writeCalls().length, 0);

		const wouldSend = {
			name: "Renamed",
			config: {
				auto_caching: true,
				cache: { mode: "semantic", max_age: 60 },
				retry: { attempts: 3, on_status_codes: [500] },
				strategy: { mode: "fallback" },
				targets: [{ provider: "openai" }],
			},
		};
		assert.deepEqual(result, {
			dry_run: true,
			slug: "production",
			message: 'Would update configuration "production"',
			would_send: wouldSend,
			current: {
				name: "Production",
				status: "active",
				config: CURRENT_CONFIG,
			},
			changes: [
				{
					path: "config.cache.mode",
					op: "replace",
					before: "simple",
					after: "semantic",
				},
				{ path: "config.strategy", op: "add", after: { mode: "fallback" } },
				{
					path: "config.targets[1]",
					op: "remove",
					before: { provider: "anthropic" },
				},
				{ path: "name", op: "replace", before: "Production", after: "Renamed" },
			],
		});
	});

	it("reports an array element change and an added array element", async () => {
		getResponse = configResponse(CURRENT_CONFIG);
		const result = parseToolResult(
			await updateConfig()({
				slug: "production",
				targets: [
					{ provider: "openai" },
					{ virtual_key: "vk-new" },
					{ provider: "azure" },
				],
				dry_run: true,
			}),
		);

		assert.deepEqual(result.changes, [
			{ path: "config.targets[1].provider", op: "remove", before: "anthropic" },
			{ path: "config.targets[1].virtual_key", op: "add", after: "vk-new" },
			{ path: "config.targets[2]", op: "add", after: { provider: "azure" } },
		]);
		assert.equal(countByMethod("PUT"), 0);
	});

	it("reads once and writes nothing for a name-only dry run", async () => {
		getResponse = configResponse(CURRENT_CONFIG);
		const result = parseToolResult(
			await updateConfig()({
				slug: "production",
				status: "inactive",
				dry_run: true,
			}),
		);

		assert.equal(countByMethod("GET"), 1);
		assert.equal(writeCalls().length, 0);
		assert.deepEqual(result.would_send, { status: "inactive" });
		assert.deepEqual(result.changes, [
			{ path: "status", op: "replace", before: "active", after: "inactive" },
		]);
	});

	it("returns an empty change list when the update changes nothing", async () => {
		getResponse = configResponse(CURRENT_CONFIG);
		const result = parseToolResult(
			await updateConfig()({
				slug: "production",
				cache_mode: "simple",
				dry_run: true,
			}),
		);
		assert.deepEqual(result.changes, []);
		assert.equal(writeCalls().length, 0);
	});

	it("diffs a string-encoded config structurally", async () => {
		getResponse = configResponse(JSON.stringify(CURRENT_CONFIG));
		const result = parseToolResult(
			await updateConfig()({
				slug: "production",
				retry_attempts: 5,
				dry_run: true,
			}),
		);

		assert.deepEqual(result.changes, [
			{ path: "config.retry.attempts", op: "replace", before: 3, after: 5 },
		]);
		assert.deepEqual(
			(result.current as { config: unknown }).config,
			CURRENT_CONFIG,
		);
		assert.equal(writeCalls().length, 0);
	});

	it("redacts credential-like fields in current, would_send and changes", async () => {
		getResponse = configResponse({
			cache: { mode: "simple" },
			targets: [{ provider: "openai", api_key: "sk-live-SECRET-1" }],
		});
		const result = parseToolResult(
			await updateConfig()({
				slug: "production",
				cache_mode: "semantic",
				dry_run: true,
			}),
		);

		const serialized = JSON.stringify(result);
		assert.equal(serialized.includes("sk-live-SECRET-1"), false);
		assert.deepEqual(
			(result.current as { config: { targets: unknown } }).config.targets,
			[{ provider: "openai", api_key: "[REDACTED]" }],
		);
		assert.deepEqual(
			(result.would_send as { config: { targets: unknown } }).config.targets,
			[{ provider: "openai", api_key: "[REDACTED]" }],
		);
	});

	// Targets carry only provider and virtual_key upstream, so replacing the
	// targets drops a stored api_key; the preview says so, masked.
	it("reports a credential-only change with masked values", async () => {
		getResponse = configResponse({
			targets: [{ provider: "openai", api_key: "sk-live-OLD-1" }],
		});
		const result = parseToolResult(
			await updateConfig()({
				slug: "production",
				targets: [{ provider: "openai", api_key: "sk-live-NEW-2" }],
				dry_run: true,
			}),
		);

		const serialized = JSON.stringify(result);
		assert.equal(serialized.includes("sk-live-OLD-1"), false);
		assert.equal(serialized.includes("sk-live-NEW-2"), false);
		assert.deepEqual(result.changes, [
			{
				path: "config.targets[0].api_key",
				op: "replace",
				before: "[REDACTED]",
				after: "[REDACTED]",
			},
		]);
		assert.equal(writeCalls().length, 0);
	});

	it("still reads then PUTs the merged config when dry_run is false or absent", async () => {
		for (const extra of [{ dry_run: false }, {}]) {
			calls = [];
			getResponse = configResponse(CURRENT_CONFIG);
			putResponse = { success: true, version_id: "ver-2" };
			const result = parseToolResult(
				await updateConfig()({
					slug: "production",
					retry_attempts: 2,
					...extra,
				}),
			);

			assert.equal(countByMethod("GET"), 1);
			assert.equal(countByMethod("PUT"), 1);
			assert.deepEqual(writeCalls()[0]?.body, {
				config: {
					...CURRENT_CONFIG,
					retry: { attempts: 2, on_status_codes: [500] },
				},
			});
			assert.equal(result.success, true);
			assert.equal(result.version_id, "ver-2");
			assert.equal("dry_run" in result, false);
		}
	});

	it("does not read when a real update has no config settings", async () => {
		putResponse = { success: true, version_id: "ver-3" };
		await updateConfig()({ slug: "production", name: "Renamed" });
		assert.equal(countByMethod("GET"), 0);
		assert.deepEqual(
			writeCalls().map((call) => call.body),
			[{ name: "Renamed" }],
		);
	});
});

const CURRENT_GUARDRAIL = {
	id: "guard-1",
	slug: "my-guard",
	name: "My Guard",
	checks: [
		{ id: "default.pii", is_enabled: true },
		{ id: "default.jwt", is_enabled: true },
	],
	actions: { deny: true, message: "Blocked", async: false },
};

describe("update_guardrail dry_run", () => {
	it("reads once, writes nothing, and returns the body and a structural diff", async () => {
		getResponse = CURRENT_GUARDRAIL;
		const result = parseToolResult(
			await updateGuardrail()({
				guardrail_id: "my-guard",
				name: "Renamed Guard",
				checks: [
					{
						id: "default.pii",
						is_enabled: false,
						parameters: { categories: ["email"] },
					},
				],
				actions: { deny: true, on_fail_action: "block" },
				dry_run: true,
			}),
		);

		assert.equal(countByMethod("GET"), 1);
		assert.equal(countByMethod("PUT"), 0);
		assert.equal(countByMethod("PATCH"), 0);
		assert.equal(writeCalls().length, 0);

		assert.deepEqual(result, {
			dry_run: true,
			guardrail_id: "my-guard",
			id: "guard-1",
			slug: "my-guard",
			message: 'Would update guardrail "my-guard"',
			would_send: {
				name: "Renamed Guard",
				checks: [
					{
						id: "default.pii",
						is_enabled: false,
						parameters: { categories: ["email"] },
					},
				],
				actions: { deny: true, on_fail_action: "block" },
			},
			current: {
				name: "My Guard",
				checks: CURRENT_GUARDRAIL.checks,
				actions: CURRENT_GUARDRAIL.actions,
			},
			changes: [
				{ path: "actions.async", op: "remove", before: false },
				{ path: "actions.message", op: "remove", before: "Blocked" },
				{ path: "actions.on_fail_action", op: "add", after: "block" },
				{
					path: "checks[0].is_enabled",
					op: "replace",
					before: true,
					after: false,
				},
				{
					path: "checks[0].parameters",
					op: "add",
					after: { categories: ["email"] },
				},
				{
					path: "checks[1]",
					op: "remove",
					before: { id: "default.jwt", is_enabled: true },
				},
				{
					path: "name",
					op: "replace",
					before: "My Guard",
					after: "Renamed Guard",
				},
			],
		});
	});

	it("leaves untouched fields out of the body and the diff", async () => {
		getResponse = CURRENT_GUARDRAIL;
		const result = parseToolResult(
			await updateGuardrail()({
				guardrail_id: "my-guard",
				name: "Only Name",
				dry_run: true,
			}),
		);

		assert.deepEqual(result.would_send, { name: "Only Name" });
		assert.deepEqual(result.changes, [
			{ path: "name", op: "replace", before: "My Guard", after: "Only Name" },
		]);
		assert.equal(writeCalls().length, 0);
	});

	it("redacts credential-like fields in current, would_send and changes", async () => {
		getResponse = {
			...CURRENT_GUARDRAIL,
			checks: [
				{
					id: "default.webhook",
					parameters: { url: "https://hook.example", api_key: "sk-OLD-SECRET" },
				},
			],
		};
		const result = parseToolResult(
			await updateGuardrail()({
				guardrail_id: "my-guard",
				checks: [
					{
						id: "default.webhook",
						parameters: {
							url: "https://hook.example/v2",
							api_key: "sk-NEW-SECRET",
						},
					},
				],
				dry_run: true,
			}),
		);

		const serialized = JSON.stringify(result);
		assert.equal(serialized.includes("sk-OLD-SECRET"), false);
		assert.equal(serialized.includes("sk-NEW-SECRET"), false);
		assert.ok(serialized.includes("[REDACTED]"));
		assert.deepEqual(result.changes, [
			{
				path: "checks[0].parameters.api_key",
				op: "replace",
				before: "[REDACTED]",
				after: "[REDACTED]",
			},
			{
				path: "checks[0].parameters.url",
				op: "replace",
				before: "https://hook.example",
				after: "https://hook.example/v2",
			},
		]);
	});

	it("masks webhook header values in current, would_send and changes", async () => {
		getResponse = {
			...CURRENT_GUARDRAIL,
			checks: [
				{
					id: "default.webhook",
					parameters: {
						url: "https://hook.example",
						headers: { "X-Auth": "old-private-value" },
					},
				},
			],
		};
		const nameOnly = parseToolResult(
			await updateGuardrail()({
				guardrail_id: "my-guard",
				name: "Renamed",
				dry_run: true,
			}),
		);
		assert.equal(JSON.stringify(nameOnly).includes("old-private-value"), false);

		const result = parseToolResult(
			await updateGuardrail()({
				guardrail_id: "my-guard",
				checks: [
					{
						id: "default.webhook",
						parameters: {
							url: "https://hook.example",
							headers: { "X-Auth": "new-private-value" },
						},
					},
				],
				dry_run: true,
			}),
		);
		const serialized = JSON.stringify(result);
		assert.equal(serialized.includes("old-private-value"), false);
		assert.equal(serialized.includes("new-private-value"), false);
		assert.deepEqual(result.changes, [
			{
				path: "checks[0].parameters.headers.X-Auth",
				op: "replace",
				before: "[REDACTED]",
				after: "[REDACTED]",
			},
		]);
	});

	it("masks userinfo in a replaced webhook URL on both sides of changes, as current does", async () => {
		getResponse = {
			...CURRENT_GUARDRAIL,
			checks: [
				{
					id: "default.webhook",
					parameters: {
						webhookURL: "https://old-user:old-pass@hook.example/old",
					},
				},
			],
		};
		const result = parseToolResult(
			await updateGuardrail()({
				guardrail_id: "my-guard",
				checks: [
					{
						id: "default.webhook",
						parameters: {
							webhookURL: "https://new-user:new-pass@hook.example/new",
						},
					},
				],
				dry_run: true,
			}),
		);

		const serialized = JSON.stringify(result);
		for (const secret of ["old-user", "old-pass", "new-user", "new-pass"]) {
			assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
		}
		assert.deepEqual(result.changes, [
			{
				path: "checks[0].parameters.webhookURL",
				op: "replace",
				before: "https://[REDACTED]@hook.example/old",
				after: "https://[REDACTED]@hook.example/new",
			},
		]);
	});

	it("still PUTs only the provided fields when dry_run is false or absent", async () => {
		for (const extra of [{ dry_run: false }, {}]) {
			calls = [];
			getResponse = CURRENT_GUARDRAIL;
			putResponse = { id: "guard-1", slug: "my-guard", version_id: "ver-2" };
			const result = parseToolResult(
				await updateGuardrail()({
					guardrail_id: "my-guard",
					name: "Renamed Guard",
					...extra,
				}),
			);

			assert.equal(countByMethod("GET"), 0);
			assert.equal(countByMethod("PUT"), 1);
			assert.deepEqual(writeCalls()[0]?.body, { name: "Renamed Guard" });
			assert.deepEqual(result, {
				message: 'Successfully updated guardrail "my-guard"',
				id: "guard-1",
				slug: "my-guard",
				version_id: "ver-2",
			});
		}
	});
});
