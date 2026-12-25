/**
 * An edit of one setting must leave the others stored. The workspace PUT
 * replaces the whole `defaults` object, guardrail actions and MCP-server
 * mappings are written whole, and API key defaults are sent merged. Drives a
 * real createMcpServer through an in-memory client, so the input schemas run
 * the way they do for a caller.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createMcpServer } from "../src/lib/mcp-server.js";

const ORIGINAL_ENV = { ...process.env };

const KEY_ID = "550e8400-e29b-41d4-a716-446655440000";
const SERVER_ID = "4fc595a8-15f9-4f1b-83cf-3f881873ad1d";
const OTHER_SERVER_ID = "7a1c2e90-3b5d-4f6a-9c8e-1d2f3a4b5c6d";
const CAPABILITY_ID = "25a0ea52-e89f-43cd-8e15-267004cd1564";
const OTHER_CAPABILITY_ID = "0b9d7c1e-2f43-4a5b-8c6d-9e0f1a2b3c4d";
const MARKER = "[REDACTED]";

type Json = Record<string, unknown>;
type Call = { method: string; path: string; body?: Json };

let originalFetch: typeof globalThis.fetch;
let calls: Call[];
let storedRecord: unknown;
let readFailure: boolean;
let writeFailure: string | undefined;

beforeEach(() => {
	process.env.PORTKEY_API_KEY = "test-key-update-keeps-settings";
	delete process.env.PORTKEY_TOOL_DOMAINS;
	originalFetch = globalThis.fetch;
	calls = [];
	storedRecord = {};
	readFailure = false;
	writeFailure = undefined;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		const body =
			init?.body === undefined
				? undefined
				: (JSON.parse(String(init.body)) as Json);
		calls.push({ method, path: new URL(String(input)).pathname, body });
		if (method === "GET") {
			if (readFailure) {
				return Response.json(
					{ error: { message: "not allowed to read" } },
					{ status: 403 },
				);
			}
			return Response.json(storedRecord);
		}
		if (writeFailure !== undefined) {
			return Response.json(
				{ error: { message: writeFailure } },
				{ status: 400 },
			);
		}
		if (method === "POST") {
			return Response.json(
				storedRecord && Object.keys(storedRecord).length > 0
					? storedRecord
					: { id: "g-1", slug: "g", version_id: "v-1" },
			);
		}
		return Response.json({ id: "id-1", version_id: "v-2", success: true });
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
	const { server } = createMcpServer({
		toolDomains: ["workspaces", "guardrails", "keys"],
	});
	const client = new Client({ name: "keeps-settings-test", version: "1.0.0" });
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

/** Every documented default, plus one this server has never heard of. */
function workspaceDefaults(): Json {
	return {
		is_default: 0,
		metadata: { env: "prod", team: "core" },
		input_guardrails: ["gr-in-1", "gr-in-2"],
		output_guardrails: ["gr-out"],
		user_api_key_config: "pc-default-1",
		object: "workspace",
		a_future_default: { enabled: true },
	};
}

function workspaceRecord(defaults: Json | null = workspaceDefaults()): Json {
	return {
		id: "ws-1",
		name: "Core",
		slug: "core",
		description: null,
		created_at: "2026-01-01T00:00:00Z",
		last_updated_at: "2026-01-01T00:00:00Z",
		is_default: 0,
		defaults,
		usage_limits: null,
		rate_limits: null,
		users: [],
	};
}

/** What a write sends back of them: everything but the `object` type tag. */
function writtenDefaults(): Json {
	const { object: _object, ...written } = workspaceDefaults();
	return written;
}

const DEFAULT_EDITS: Array<[string, unknown]> = [
	["is_default", 1],
	["metadata", { env: "staging" }],
	["input_guardrails", ["gr-new"]],
	["output_guardrails", ["gr-new"]],
	["user_api_key_config", "pc-other"],
];

describe("update_workspace keeps the other defaults", () => {
	for (const [field, value] of DEFAULT_EDITS) {
		it(`writes back every default when only ${field} changes`, async () => {
			storedRecord = workspaceRecord();
			await ok("update_workspace", { workspace_id: "ws-1", [field]: value });

			assert.deepEqual(sentBody(), {
				defaults: { ...writtenDefaults(), [field]: value },
			});
			assert.equal(reads().length, 1);
		});
	}

	for (const [field, empty] of [
		["input_guardrails", []],
		["output_guardrails", []],
		["user_api_key_config", null],
		["metadata", {}],
	] as const) {
		it(`still clears ${field} when asked to`, async () => {
			storedRecord = workspaceRecord();
			await ok("update_workspace", { workspace_id: "ws-1", [field]: empty });

			assert.deepEqual(sentBody(), {
				defaults: { ...writtenDefaults(), [field]: empty },
			});
		});
	}

	it("round trips what get_workspace shows", async () => {
		storedRecord = workspaceRecord();
		const shown = (await ok("get_workspace", { workspace_id: "ws-1" }))
			.defaults as Json;
		const { object: _object, ...expected } = workspaceDefaults();
		assert.deepEqual(shown, expected);
		calls = [];

		await ok("update_workspace", {
			workspace_id: "ws-1",
			is_default: shown.is_default,
			metadata: shown.metadata,
			input_guardrails: shown.input_guardrails,
			output_guardrails: shown.output_guardrails,
			user_api_key_config: shown.user_api_key_config,
		});
		assert.deepEqual(sentBody(), { defaults: writtenDefaults() });
	});

	it("shows every default in list_workspaces and the create result", async () => {
		const { object: _object, ...expected } = workspaceDefaults();
		storedRecord = { total: 1, data: [workspaceRecord()] };
		const listed = await ok("list_workspaces", {});
		assert.deepEqual((listed.workspaces as Json[])[0]?.defaults, expected);

		storedRecord = workspaceRecord();
		const created = await ok("create_workspace", { name: "Core" });
		assert.deepEqual((created.workspace as Json).defaults, expected);
	});

	it("masks credential-like values in the defaults it shows", async () => {
		storedRecord = workspaceRecord({
			metadata: { api_key: "sk-stored-in-metadata" },
			a_future_default: { client_secret: "shh-stored" },
		});
		const result = await callTool("get_workspace", { workspace_id: "ws-1" });

		assert.equal(result.isError, false, result.text);
		assert.ok(!result.text.includes("sk-stored-in-metadata"));
		assert.ok(!result.text.includes("shh-stored"));
	});

	it("writes only the passed field when defaults are null", async () => {
		storedRecord = workspaceRecord(null);
		await ok("update_workspace", {
			workspace_id: "ws-1",
			metadata: { env: "staging" },
		});

		assert.deepEqual(sentBody(), {
			defaults: { metadata: { env: "staging" } },
		});
	});

	it("leaves out defaults stored as null", async () => {
		storedRecord = workspaceRecord({
			metadata: { env: "prod" },
			input_guardrails: null,
			output_guardrails: ["gr-out"],
			user_api_key_config: null,
			a_future_default: null,
		});
		await ok("update_workspace", {
			workspace_id: "ws-1",
			metadata: { env: "staging" },
		});

		assert.deepEqual(sentBody(), {
			defaults: {
				metadata: { env: "staging" },
				output_guardrails: ["gr-out"],
			},
		});
	});

	it("still sends a null the caller passes over a stored null", async () => {
		storedRecord = workspaceRecord({ user_api_key_config: null });
		await ok("update_workspace", {
			workspace_id: "ws-1",
			user_api_key_config: null,
		});

		assert.deepEqual(sentBody(), {
			defaults: { user_api_key_config: null },
		});
	});

	for (const [label, topLevel, nested, sent] of [
		["the top-level flag over a stale stored one", 1, 0, { is_default: 1 }],
		["a top-level 0 over a stored 1", 0, 1, { is_default: 0 }],
		["no flag when the top-level one is null", null, 1, {}],
		[
			"the stored flag when there's no top-level one",
			undefined,
			1,
			{
				is_default: 1,
			},
		],
		["no flag the stored defaults didn't hold", 1, undefined, {}],
		["no flag stored as null", 1, null, {}],
	] as const) {
		it(`sends ${label}`, async () => {
			storedRecord = {
				...workspaceRecord({
					...(nested === undefined ? {} : { is_default: nested }),
					object: "workspace",
				}),
				is_default: topLevel,
			};
			await ok("update_workspace", { workspace_id: "ws-1", metadata: {} });

			assert.deepEqual(sentBody(), { defaults: { ...sent, metadata: {} } });
		});
	}

	it("scrubs a stored credential that a failed write repeats", async () => {
		storedRecord = workspaceRecord({
			metadata: { env: "prod" },
			a_future_default: { client_secret: "stored-value-4411" },
		});
		writeFailure = "rejected stored-value-4411";
		const result = await callTool("update_workspace", {
			workspace_id: "ws-1",
			input_guardrails: [],
		});

		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /rejected/);
		assert.ok(!result.text.includes("stored-value-4411"), result.text);
	});

	it("scrubs a sent credential that a failed create repeats", async () => {
		writeFailure = "rejected sent-value-5522";
		const result = await callTool("create_workspace", {
			name: "New",
			metadata: { api_key: "sent-value-5522" },
		});

		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /rejected/);
		assert.ok(!result.text.includes("sent-value-5522"), result.text);
	});

	for (const [tool, base] of [
		["update_workspace", { workspace_id: "ws-1" }],
		["create_workspace", { name: "New" }],
	] as const) {
		it(`${tool} gives advice that fits the field holding the mask`, async () => {
			const result = await callTool(tool, { ...base, description: MARKER });

			assert.equal(result.isError, true, result.text);
			assert.match(
				result.text,
				/Refusing to send \[REDACTED\] at description\./,
			);
			assert.match(result.text, /leave that argument out/);
			assert.ok(!result.text.includes("metadata"), result.text);
		});
	}

	it("doesn't write when the read fails", async () => {
		readFailure = true;
		await refused(
			"update_workspace",
			{ workspace_id: "ws-1", name: "New", metadata: { env: "x" } },
			/not allowed to read/,
		);
		assert.equal(writes().length, 0);
	});

	it("doesn't read when no default is passed", async () => {
		await ok("update_workspace", {
			workspace_id: "ws-1",
			name: "New",
			usage_limits: [],
		});

		assert.equal(reads().length, 0);
		assert.deepEqual(sentBody(), { name: "New", usage_limits: [] });
	});

	for (const [tool, base] of [
		["update_workspace", { workspace_id: "ws-1" }],
		["create_workspace", { name: "New" }],
	] as const) {
		it(`${tool} refuses a masked value before any request`, async () => {
			await refused(
				tool,
				{ ...base, metadata: { api_key: MARKER } },
				/Refusing to send \[REDACTED\] at metadata\.api_key/,
			);
			assert.equal(calls.length, 0);
		});
	}
});

/** The shape the OpenAPI documents, plus stored fields it doesn't. */
function guardrailActions(): Json {
	return {
		deny: true,
		async: false,
		sequential: true,
		on_success: {
			feedback: { value: 5, weight: 1, metadata: "ok", extra: "kept" },
			another: 1,
		},
		on_fail: { feedback: { value: -5, weight: 0.5, metadata: "bad" } },
		on_fail_action: "block",
		message: "blocked",
		onFail: "block",
	};
}

function guardrailRecord(actions: Json = guardrailActions()): Json {
	return {
		id: "g-1",
		slug: "g",
		name: "G",
		status: "active",
		checks: [{ id: "default.wordCount", parameters: { minWords: 1 } }],
		actions,
	};
}

describe("guardrail actions are sent whole", () => {
	it("create_guardrail sends the documented shape unchanged", async () => {
		const checks = [{ id: "default.wordCount" }];
		await ok("create_guardrail", {
			name: "G",
			checks,
			actions: guardrailActions(),
		});

		assert.deepEqual(sentBody(), {
			name: "G",
			checks,
			actions: guardrailActions(),
		});
	});

	it("update_guardrail keeps the rest when one action field changes", async () => {
		const actions = { ...guardrailActions(), deny: false };
		await ok("update_guardrail", { guardrail_id: "g", actions });

		assert.deepEqual(sentBody(), { actions });
		assert.equal(reads().length, 0);
	});

	it("round trips what get_guardrail shows", async () => {
		storedRecord = guardrailRecord();
		const shown = await ok("get_guardrail", { guardrail_id: "g" });
		calls = [];

		await ok("update_guardrail", {
			guardrail_id: "g",
			actions: shown.actions,
		});
		assert.deepEqual(sentBody(), { actions: guardrailActions() });
	});

	it("still sends the older feedback placement as given", async () => {
		const actions = {
			on_success: { value: 1, weight: 0.5, metadata: { result: "clean" } },
			on_fail: { value: -1, weight: 1, metadata: { result: "blocked" } },
		};
		await ok("update_guardrail", { guardrail_id: "g", actions });

		assert.deepEqual(sentBody(), { actions });
	});

	it("sends emptied feedback objects as they are", async () => {
		const actions = { on_success: { feedback: {} }, on_fail: {} };
		await ok("update_guardrail", { guardrail_id: "g", actions });

		assert.deepEqual(sentBody(), { actions });
	});

	it("masks credentials in get_guardrail and the dry run", async () => {
		const actions = {
			...guardrailActions(),
			on_fail: {
				feedback: { value: -5, weight: 1, metadata: "bad" },
				webhook: { secret: "whsec-stored" },
			},
		};
		storedRecord = guardrailRecord(actions);

		const read = await callTool("get_guardrail", { guardrail_id: "g" });
		const dryRun = await callTool("update_guardrail", {
			guardrail_id: "g",
			actions: { ...actions, deny: false },
			dry_run: true,
		});

		for (const result of [read, dryRun]) {
			assert.equal(result.isError, false, result.text);
			assert.ok(!result.text.includes("whsec-stored"));
		}
		assert.deepEqual(dryRun.data.changes, [
			{ path: "actions.deny", op: "replace", before: true, after: false },
		]);
		assert.equal(writes().length, 0);
	});

	it("refuses a masked value inside an unlisted action field", async () => {
		await refused(
			"update_guardrail",
			{
				guardrail_id: "g",
				actions: { on_fail: { feedback: { note: MARKER } } },
			},
			/Refusing to send \[REDACTED\] at actions\.on_fail\.feedback\.note/,
		);
		assert.equal(calls.length, 0);
	});
});

/** Every listed check field, plus ones this server doesn't list. */
function guardrailChecks(): Json[] {
	return [
		{
			id: "default.wordCount",
			name: "w",
			is_enabled: true,
			parameters: { minWords: 1 },
			execution_order: 2,
			a_future_field: { enabled: true },
		},
		{ id: "default.pii", on_fail: "block" },
	];
}

describe("guardrail checks are sent whole", () => {
	it("create_guardrail sends every check field unchanged", async () => {
		await ok("create_guardrail", {
			name: "G",
			checks: guardrailChecks(),
			actions: {},
		});

		assert.deepEqual(sentBody(), {
			name: "G",
			checks: guardrailChecks(),
			actions: {},
		});
	});

	it("update_guardrail keeps unlisted fields when one check changes", async () => {
		const [first, second] = guardrailChecks();
		const checks = [{ ...first, is_enabled: false }, second];
		await ok("update_guardrail", { guardrail_id: "g", checks });

		assert.deepEqual(sentBody(), { checks });
		assert.equal(reads().length, 0);
	});

	it("round trips the checks get_guardrail shows", async () => {
		storedRecord = { ...guardrailRecord(), checks: guardrailChecks() };
		const shown = await ok("get_guardrail", { guardrail_id: "g" });
		calls = [];

		await ok("update_guardrail", { guardrail_id: "g", checks: shown.checks });
		assert.deepEqual(sentBody(), { checks: guardrailChecks() });
	});

	it("masks credentials in unlisted check fields on reads and dry runs", async () => {
		const check = (secret: string, header: string) => ({
			id: "default.webhook",
			webhook_secret: secret,
			extra: { headers: { "x-auth": header } },
		});
		storedRecord = {
			...guardrailRecord(),
			checks: [check("whsec-stored", "hdr-stored")],
		};

		const read = await callTool("get_guardrail", { guardrail_id: "g" });
		const dryRun = await callTool("update_guardrail", {
			guardrail_id: "g",
			checks: [check("whsec-new", "hdr-new")],
			dry_run: true,
		});

		for (const result of [read, dryRun]) {
			assert.equal(result.isError, false, result.text);
			for (const secret of [
				"whsec-stored",
				"hdr-stored",
				"whsec-new",
				"hdr-new",
			]) {
				assert.ok(!result.text.includes(secret), secret);
			}
		}
		assert.deepEqual((dryRun.data.would_send as Json).checks, [
			check(MARKER, MARKER),
		]);
		assert.equal(writes().length, 0);
	});

	for (const [tool, base] of [
		["create_guardrail", { name: "G", actions: {} }],
		["update_guardrail", { guardrail_id: "g" }],
	] as const) {
		it(`${tool} refuses a masked value in an unlisted check field`, async () => {
			await refused(
				tool,
				{
					...base,
					checks: [{ id: "default.webhook", webhook_secret: MARKER }],
				},
				/Refusing to send \[REDACTED\] at checks\[0\]\.webhook_secret/,
			);
			assert.equal(calls.length, 0);
		});
	}
});

describe("guardrail feedback is written back as stored", () => {
	const nulls = { value: null, weight: null, metadata: null };
	const cases: Array<[string, Json]> = [
		[
			"nulls",
			{
				on_success: { feedback: nulls },
				on_fail: { ...nulls },
			},
		],
		["null outcomes", { on_success: null, on_fail: null }],
		["a null feedback object", { on_fail: { feedback: null } }],
		[
			"object metadata under feedback",
			{ on_fail: { feedback: { value: -1, metadata: { reason: "x" } } } },
		],
		[
			"string metadata in the older placement",
			{ on_fail: { value: -1, metadata: "bad" } },
		],
	];

	for (const [label, actions] of cases) {
		it(`round trips ${label}`, async () => {
			storedRecord = guardrailRecord(actions);
			const shown = await ok("get_guardrail", { guardrail_id: "g" });
			calls = [];

			await ok("update_guardrail", {
				guardrail_id: "g",
				actions: shown.actions,
			});
			assert.deepEqual(sentBody(), { actions });
		});

		it(`create_guardrail sends ${label} unchanged`, async () => {
			const checks = [{ id: "default.wordCount" }];
			await ok("create_guardrail", { name: "G", checks, actions });

			assert.deepEqual(sentBody(), { name: "G", checks, actions });
		});
	}
});

/** One mapping the way list_guardrail_mcp_servers returns it. */
function mapping(serverId: string = SERVER_ID): Json {
	return {
		id: "41b0bd53-a071-4224-a4c6-a65925a4988a",
		guardrail_id: "g-1",
		mcp_server_id: serverId,
		run_on: ["input"],
		capability_ids: [CAPABILITY_ID],
		created_at: "2026-01-01T00:00:00Z",
		last_updated_at: "2026-01-01T00:00:00Z",
	};
}

const WRITTEN_MAPPING = {
	run_on: ["input"],
	mcp_integration_capability_ids: [CAPABILITY_ID],
};

const MAPPING_WRITERS = [
	{
		tool: "replace_guardrail_mcp_servers",
		args: (entry: Json) => ({
			guardrail_id: "g",
			mcp_servers: { [SERVER_ID]: entry },
		}),
		sent: (entry: Json) => ({ mcp_servers: { [SERVER_ID]: entry } }),
	},
	{
		tool: "upsert_guardrail_mcp_server",
		args: (entry: Json) => ({
			...entry,
			guardrail_id: "g",
			mcp_server_id: SERVER_ID,
		}),
		sent: (entry: Json) => entry,
	},
];

describe("MCP-server mappings keep their capability scope", () => {
	for (const { tool, args, sent } of MAPPING_WRITERS) {
		it(`${tool} writes a mapping back the way it was read`, async () => {
			await ok(tool, args(mapping()));
			assert.deepEqual(sentBody(), sent(WRITTEN_MAPPING));
			assert.equal(reads().length, 0);
		});

		it(`${tool} keeps the scope when only run_on changes`, async () => {
			await ok(tool, args({ ...mapping(), run_on: ["output"] }));
			assert.deepEqual(
				sentBody(),
				sent({ ...WRITTEN_MAPPING, run_on: ["output"] }),
			);
		});

		it(`${tool} accepts both names when they agree`, async () => {
			const ids = [CAPABILITY_ID, OTHER_CAPABILITY_ID];
			await ok(
				tool,
				args({
					run_on: ["input"],
					capability_ids: ids,
					mcp_integration_capability_ids: [...ids].reverse(),
				}),
			);
			assert.deepEqual(
				sentBody(),
				sent({
					run_on: ["input"],
					mcp_integration_capability_ids: [...ids].reverse(),
				}),
			);
		});

		it(`${tool} refuses the two names when they differ`, async () => {
			await refused(
				tool,
				args({
					capability_ids: [CAPABILITY_ID],
					mcp_integration_capability_ids: [OTHER_CAPABILITY_ID],
				}),
				/capability_ids and mcp_integration_capability_ids differ/,
			);
			assert.equal(calls.length, 0);
		});

		it(`${tool} refuses an unknown key by name`, async () => {
			await refused(
				tool,
				args({ run_on: ["input"], tool_ids: [CAPABILITY_ID] }),
				/tool_ids/,
			);
			assert.equal(calls.length, 0);
		});

		it(`${tool} sends an explicit [] and omits what wasn't passed`, async () => {
			await ok(tool, args({ run_on: ["input"], capability_ids: [] }));
			assert.deepEqual(
				sentBody(),
				sent({ run_on: ["input"], mcp_integration_capability_ids: [] }),
			);

			calls = [];
			await ok(tool, args({ run_on: ["input"] }));
			assert.deepEqual(sentBody(), sent({ run_on: ["input"] }));
		});

		it(`${tool} refuses a masked value before any request`, async () => {
			await refused(
				tool,
				args({ run_on: ["input"], capability_ids: [MARKER] }),
				/capability_ids/,
			);
			assert.equal(calls.length, 0);
		});
	}

	for (const { tool, args, sent } of MAPPING_WRITERS) {
		for (const name of ["capability_ids", "mcp_integration_capability_ids"]) {
			it(`${tool} treats a null ${name} as left out`, async () => {
				await ok(tool, args({ run_on: ["input"], [name]: null }));
				assert.deepEqual(sentBody(), sent({ run_on: ["input"] }));
			});
		}

		it(`${tool} takes the list when the other name is null`, async () => {
			for (const entry of [
				{
					capability_ids: [CAPABILITY_ID],
					mcp_integration_capability_ids: null,
				},
				{
					capability_ids: null,
					mcp_integration_capability_ids: [CAPABILITY_ID],
				},
			]) {
				calls = [];
				await ok(tool, args({ run_on: ["input"], ...entry }));
				assert.deepEqual(sentBody(), sent(WRITTEN_MAPPING));
			}
		});
	}

	it("round trips list_guardrail_mcp_servers into a replace", async () => {
		storedRecord = [mapping(), mapping(OTHER_SERVER_ID)];
		const listed = (await ok("list_guardrail_mcp_servers", {
			guardrail_id: "g",
		})) as { mappings: Json[] };
		calls = [];

		await ok("replace_guardrail_mcp_servers", {
			guardrail_id: "g",
			mcp_servers: Object.fromEntries(
				listed.mappings.map((entry) => [entry.mcp_server_id, entry]),
			),
		});
		assert.deepEqual(sentBody(), {
			mcp_servers: {
				[SERVER_ID]: WRITTEN_MAPPING,
				[OTHER_SERVER_ID]: WRITTEN_MAPPING,
			},
		});
	});
});

function keyDefaults(): Json {
	return {
		config_id: "pc-1",
		metadata: { env: "prod" },
		allow_config_override: false,
		a_future_default: "kept",
	};
}

function keyRecord(defaults: Json | null = keyDefaults()): Json {
	return {
		id: KEY_ID,
		name: "K",
		type: "organisation-service",
		status: "active",
		organisation_id: "org-1",
		scopes: ["logs.view"],
		usage_limits: {
			type: "cost",
			credit_limit: 10,
			periodic_reset: "monthly",
		},
		rate_limits: null,
		defaults,
		alert_emails: [],
		expires_at: null,
	};
}

/** The GET response recorded from the API: nothing set, nested flag false. */
function recordedKey(): Json {
	return JSON.parse(
		readFileSync(
			new URL("./fixtures/responses/api-keys-get.json", import.meta.url),
			"utf8",
		),
	) as Json;
}

function overrideRecord(
	flag: number | boolean | null | undefined,
	nested: boolean | undefined,
): Json {
	return {
		...keyRecord({
			config_id: "pc-1",
			...(nested === undefined ? {} : { allow_config_override: nested }),
		}),
		...(flag === undefined ? {} : { allow_config_override: flag }),
	};
}

const KEY_EDITS: Array<[string, string, unknown]> = [
	["default_config_id", "config_id", "pc-2"],
	["default_metadata", "metadata", { env: "staging" }],
	["default_allow_config_override", "allow_config_override", true],
];

describe("update_api_key keeps the other defaults", () => {
	for (const [argument, field, value] of KEY_EDITS) {
		it(`writes back every default when only ${argument} changes`, async () => {
			storedRecord = keyRecord();
			await ok("update_api_key", { id: KEY_ID, [argument]: value });

			assert.deepEqual(sentBody(), {
				defaults: { ...keyDefaults(), [field]: value },
			});
			assert.equal(reads().length, 1);
		});
	}

	it("round trips what get_api_key shows", async () => {
		storedRecord = keyRecord();
		const shown = (await ok("get_api_key", { id: KEY_ID })).defaults as Json;
		calls = [];

		await ok("update_api_key", {
			id: KEY_ID,
			default_config_id: shown.config_id,
			default_metadata: shown.metadata,
			default_allow_config_override: shown.allow_config_override,
		});
		assert.deepEqual(sentBody(), { defaults: keyDefaults() });
	});

	it("still empties the default metadata when asked to", async () => {
		storedRecord = keyRecord();
		await ok("update_api_key", { id: KEY_ID, default_metadata: {} });

		assert.deepEqual(sentBody(), {
			defaults: { ...keyDefaults(), metadata: {} },
		});
	});

	it("writes only the passed field when defaults are null", async () => {
		storedRecord = keyRecord(null);
		await ok("update_api_key", { id: KEY_ID, default_config_id: "pc-2" });

		assert.deepEqual(sentBody(), { defaults: { config_id: "pc-2" } });
	});

	it("leaves out defaults stored as null", async () => {
		storedRecord = keyRecord({
			config_id: null,
			metadata: { env: "prod" },
			allow_config_override: null,
			a_future_default: null,
		});
		await ok("update_api_key", {
			id: KEY_ID,
			default_metadata: { env: "staging" },
		});

		assert.deepEqual(sentBody(), {
			defaults: { metadata: { env: "staging" } },
		});
	});

	it("leaves an unset override alone, as recorded from the API", async () => {
		storedRecord = recordedKey();
		await ok("update_api_key", { id: KEY_ID, default_config_id: "pc-2" });

		assert.deepEqual(sentBody(), { defaults: { config_id: "pc-2" } });
	});

	for (const [label, flag, nested, sent] of [
		["a top-level 0 with nothing nested", 0, undefined, false],
		["a top-level 1 with nothing nested", 1, undefined, true],
		["a top-level 0 over a nested true", 0, true, false],
		["a top-level 1 over a nested false", 1, false, true],
		["a top-level boolean", true, false, true],
		["a top-level null over a nested value", null, false, undefined],
		["the nested value without a top-level field", undefined, false, false],
	] as const) {
		it(`sends the override from ${label}`, async () => {
			storedRecord = overrideRecord(flag, nested);
			await ok("update_api_key", { id: KEY_ID, default_config_id: "pc-2" });

			assert.deepEqual(sentBody(), {
				defaults: {
					config_id: "pc-2",
					...(sent === undefined ? {} : { allow_config_override: sent }),
				},
			});
		});

		it(`shows the override from ${label}`, async () => {
			const record = overrideRecord(flag, nested);
			const expected = {
				config_id: "pc-1",
				...(sent === undefined ? {} : { allow_config_override: sent }),
			};
			storedRecord = record;
			const one = await ok("get_api_key", { id: KEY_ID });
			assert.deepEqual(one.defaults, expected);

			storedRecord = { total: 1, data: [record] };
			const listed = await ok("list_api_keys", {});
			assert.deepEqual((listed.api_keys as Json[])[0]?.defaults, expected);
		});
	}

	it("lets the caller's override win over the stored one", async () => {
		storedRecord = overrideRecord(0, undefined);
		await ok("update_api_key", {
			id: KEY_ID,
			default_allow_config_override: true,
		});

		assert.deepEqual(sentBody(), {
			defaults: { config_id: "pc-1", allow_config_override: true },
		});
	});

	it("scrubs a stored credential that a failed write repeats", async () => {
		storedRecord = keyRecord({ metadata: { api_key: "stored-value-6633" } });
		writeFailure = "rejected stored-value-6633";
		const result = await callTool("update_api_key", {
			id: KEY_ID,
			default_config_id: "pc-2",
		});

		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /rejected/);
		assert.ok(!result.text.includes("stored-value-6633"), result.text);
	});

	it("reads once when the usage limit is merged too", async () => {
		storedRecord = keyRecord();
		await ok("update_api_key", {
			id: KEY_ID,
			credit_limit: 20,
			default_config_id: "pc-2",
		});

		assert.equal(reads().length, 1);
		assert.deepEqual(sentBody(), {
			usage_limits: {
				type: "cost",
				credit_limit: 20,
				periodic_reset: "monthly",
			},
			defaults: { ...keyDefaults(), config_id: "pc-2" },
		});
	});

	it("doesn't write when the read fails", async () => {
		readFailure = true;
		await refused(
			"update_api_key",
			{ id: KEY_ID, name: "New", default_config_id: "pc-2" },
			/not allowed to read/,
		);
		assert.equal(writes().length, 0);
	});

	it("doesn't read when no default or limit is passed", async () => {
		await ok("update_api_key", { id: KEY_ID, name: "New" });

		assert.equal(reads().length, 0);
		assert.deepEqual(sentBody(), { name: "New" });
	});

	it("refuses a masked value before any request", async () => {
		await refused(
			"update_api_key",
			{ id: KEY_ID, default_metadata: { api_key: MARKER } },
			/Refusing to send \[REDACTED\] at default_metadata\.api_key/,
		);
		assert.equal(calls.length, 0);
	});
});
