/**
 * What an integration read shows must be writable without losing anything:
 * model pricing, workspace limits, tags and pricing adjustments. Drives a real
 * createMcpServer through an in-memory client, so the input schemas run the way
 * they do for a caller.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createMcpServer } from "../src/lib/mcp-server.js";

const ORIGINAL_ENV = { ...process.env };

const MARKER = "[REDACTED]";

type Json = Record<string, unknown>;
type Call = { method: string; path: string; query: Json; body?: Json };

let originalFetch: typeof globalThis.fetch;
let calls: Call[];
let storedModels: Json[];
let storedWorkspaces: Json[];
let storedIntegration: Json;
let workspacePages: ((page: number) => Json) | undefined;
let readFailure: boolean;
/** Workspaces GET /admin/workspaces/{id} knows, under each name it accepts. */
let directory: Record<string, { id: string; slug: string }>;
let lookupStatus: number | undefined;

beforeEach(() => {
	process.env.PORTKEY_API_KEY = "test-key-integration-keeps-settings";
	delete process.env.PORTKEY_TOOL_DOMAINS;
	originalFetch = globalThis.fetch;
	calls = [];
	storedModels = [];
	storedWorkspaces = [];
	storedIntegration = {};
	workspacePages = undefined;
	readFailure = false;
	directory = {};
	lookupStatus = undefined;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		const url = new URL(String(input));
		const body =
			init?.body === undefined
				? undefined
				: (JSON.parse(String(init.body)) as Json);
		const query = Object.fromEntries(url.searchParams);
		calls.push({ method, path: url.pathname, query, body });
		if (method !== "GET") {
			return Response.json({ id: "i-1", slug: "i", success: true });
		}
		if (readFailure) {
			return Response.json(
				{ error: { message: "not allowed to read" } },
				{ status: 403 },
			);
		}
		const lookup = /\/admin\/workspaces\/([^/]+)$/.exec(url.pathname)?.[1];
		if (lookup !== undefined) {
			const known = directory[lookup];
			if (lookupStatus === undefined && known) return Response.json(known);
			return Response.json(
				{ error: { message: "workspace lookup refused" } },
				{ status: lookupStatus ?? 404 },
			);
		}
		if (url.pathname.endsWith("/models")) {
			return Response.json({
				total: storedModels.length,
				models: storedModels,
			});
		}
		if (url.pathname.endsWith("/workspaces")) {
			const page = Number(query.current_page ?? 0);
			if (workspacePages) return Response.json(workspacePages(page));
			const size = Number(query.page_size ?? 100);
			return Response.json({
				total: storedWorkspaces.length,
				workspaces: storedWorkspaces.slice(page * size, (page + 1) * size),
			});
		}
		return Response.json(storedIntegration);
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
	const { server } = createMcpServer({ toolDomains: ["integrations"] });
	const client = new Client({
		name: "integration-keeps-test",
		version: "1.0.0",
	});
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

const PRICES = {
	request_token: { price: 0.001 },
	response_token: { price: 0.002 },
	cache_read_input_token: { price: 0.0001 },
	cache_write_input_token: { price: 0.0002 },
};

const ADJUSTMENTS = {
	multiplier: {
		default: 0.8,
		cache_read_input_token: 0.9,
		image: { default: 1 },
		additional_units: { web_search: 0.7 },
	},
};

function customModel(): Json {
	return {
		id: "model-uuid-1",
		slug: "my-model",
		name: "My Model",
		enabled: true,
		is_custom: true,
		is_finetune: false,
		base_model_slug: "gpt-4o",
		configurations: {
			custom_host: "https://model.example.com/v1",
			a_future_setting: "kept",
		},
		pricing_config: {
			type: "static",
			pay_as_you_go: { ...PRICES, request_audio_token: { price: 0.003 } },
			a_future_pricing_key: { nested: 1 },
		},
		pricing_adjustments: ADJUSTMENTS,
		created_at: "2026-01-01T00:00:00Z",
		last_updated_at: "2026-01-02T00:00:00Z",
	};
}

/** Every nullable setting stored as null. */
function nullModel(): Json {
	return {
		slug: "catalog-model",
		name: "Catalog Model",
		enabled: false,
		is_custom: null,
		is_finetune: null,
		base_model_slug: null,
		configurations: null,
		pricing_config: null,
		pricing_adjustments: null,
	};
}

/** A pricing type other than static, with nulls inside it. */
function otherPricingModel(): Json {
	return {
		slug: "other-model",
		name: "Other",
		enabled: true,
		configurations: { custom_host: null, custom_headers: null },
		pricing_config: {
			type: "calculated",
			pay_as_you_go: {
				request_token: null,
				response_token: { price: null },
			},
		},
	};
}

function written(model: Json): Json {
	const {
		id: _id,
		name,
		created_at: _created,
		last_updated_at: _updated,
		...rest
	} = model;
	return { ...rest, model_name: name };
}

describe("integration models keep their pricing", () => {
	it("shows pricing_adjustments and prices unmasked", async () => {
		storedModels = [customModel()];
		const [shown] = (await ok("list_integration_models", { slug: "i" }))
			.models as Json[];

		assert.deepEqual(shown?.pricing_adjustments, ADJUSTMENTS);
		assert.deepEqual(shown?.pricing_config, customModel().pricing_config);
	});

	it("writes back everything a read shows", async () => {
		storedModels = [customModel(), nullModel(), otherPricingModel()];
		const shown = (await ok("list_integration_models", { slug: "i" }))
			.models as Json[];
		calls = [];

		await ok("update_integration_models", { slug: "i", models: shown });

		assert.deepEqual(sentBody(), {
			models: [
				written(customModel()),
				written(nullModel()),
				written(otherPricingModel()),
			],
		});
		assert.equal(reads().length, 0);
	});

	it("takes back a null pricing type", async () => {
		const pricing = { type: null, pay_as_you_go: PRICES };
		storedModels = [{ slug: "m", enabled: true, pricing_config: pricing }];
		const shown = (await ok("list_integration_models", { slug: "i" }))
			.models as Json[];
		calls = [];

		await ok("update_integration_models", { slug: "i", models: shown });

		assert.deepEqual((sentBody().models as Json[])[0]?.pricing_config, pricing);
	});

	const FLAGS: Array<[unknown, boolean]> = [
		[1, true],
		[0, false],
		["true", true],
		["false", false],
		["1", true],
		["0", false],
		["", false],
	];

	for (const field of ["is_custom", "is_finetune"]) {
		it(`reads ${field} as a boolean, so it can be written back`, async () => {
			storedModels = FLAGS.map(([stored], index) => ({
				slug: `m-${index}`,
				enabled: true,
				[field]: stored,
			}));
			const shown = (await ok("list_integration_models", { slug: "i" }))
				.models as Json[];
			assert.deepEqual(
				shown.map((model) => model[field]),
				FLAGS.map(([, expected]) => expected),
			);
			calls = [];

			await ok("update_integration_models", { slug: "i", models: shown });
			assert.equal(writes().length, 1);
		});
	}

	it("keeps model_name over name and sends unknown keys as given", async () => {
		await ok("update_integration_models", {
			slug: "i",
			models: [
				{
					slug: "m",
					enabled: true,
					name: "Read name",
					model_name: "New name",
					a_future_field: { x: 1 },
				},
			],
		});

		assert.deepEqual(sentBody(), {
			models: [
				{
					slug: "m",
					enabled: true,
					model_name: "New name",
					a_future_field: { x: 1 },
				},
			],
		});
	});

	it("masks model headers on read and refuses to write the mask back", async () => {
		storedModels = [
			{
				slug: "m",
				name: "M",
				enabled: true,
				configurations: { custom_headers: { "x-model-key": "real-secret" } },
				pricing_config: { type: "static", pay_as_you_go: PRICES },
			},
		];
		const listed = await callTool("list_integration_models", { slug: "i" });
		assert.equal(listed.text.includes("real-secret"), false);
		calls = [];

		await refused(
			"update_integration_models",
			{ slug: "i", models: listed.data.models },
			/Refusing to send \[REDACTED\] at models\[0\]\.configurations.*Send the real value\. Leaving it out may remove the stored one\./,
		);
		assert.equal(calls.length, 0);
	});

	it("refuses the mask inside a key it doesn't list", async () => {
		await refused(
			"update_integration_models",
			{
				slug: "i",
				models: [{ slug: "m", enabled: true, a_future_field: MARKER }],
			},
			/Refusing to send/,
		);
		assert.equal(calls.length, 0);
	});

	const MODEL_UNKNOWN: Array<[string, Json]> = [
		["beside multiplier", { multiplier: {}, bogus_key: 1 }],
		["in image", { multiplier: { image: { default: 1, bogus_key: 2 } } }],
		["as a negative number", { multiplier: { request_token: -1 } }],
	];

	for (const [where, pricing_adjustments] of MODEL_UNKNOWN) {
		it(`refuses a model pricing adjustment ${where}`, async () => {
			await refused(
				"update_integration_models",
				{
					slug: "i",
					models: [{ slug: "m", enabled: true, pricing_adjustments }],
				},
				/bogus_key|request_token/,
			);
			assert.equal(calls.length, 0);
		});
	}

	it("coerces a model multiplier sent as a string", async () => {
		await ok("update_integration_models", {
			slug: "i",
			models: [
				{
					slug: "m",
					enabled: true,
					pricing_adjustments: {
						multiplier: { default: "0.8", request_token: "0.7" },
					},
				},
			],
		});

		assert.deepEqual(sentBody(), {
			models: [
				{
					slug: "m",
					enabled: true,
					pricing_adjustments: {
						multiplier: { default: 0.8, request_token: 0.7 },
					},
				},
			],
		});
	});

	it("lists only default under a model's multiplier", async () => {
		const { server } = createMcpServer({ toolDomains: ["integrations"] });
		const client = new Client({ name: "schema-test", version: "1.0.0" });
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		const { tools } = await client.listTools();
		await Promise.allSettled([client.close(), server.close()]);

		/** The properties of the first `multiplier` object in a tool's schema. */
		function multiplier(node: unknown): Record<string, Json> | undefined {
			if (!node || typeof node !== "object") return undefined;
			for (const [key, child] of Object.entries(node)) {
				if (key === "multiplier") return (child as Json).properties as never;
				const found = multiplier(child);
				if (found) return found;
			}
			return undefined;
		}
		const listed = (name: string) =>
			multiplier(tools.find((tool) => tool.name === name)?.inputSchema) ?? {};

		assert.deepEqual(Object.keys(listed("update_integration_models")), [
			"default",
		]);
		assert.ok(listed("update_integration_models").default?.description);
		for (const name of ["create_integration", "update_integration"]) {
			const all = Object.values(listed(name));
			assert.equal(all.length, 21, name);
			assert.ok(
				all.every((schema) => schema.description),
				name,
			);
		}
	});

	it("refuses an unknown pricing adjustment on a model", async () => {
		await refused(
			"update_integration_models",
			{
				slug: "i",
				models: [
					{
						slug: "m",
						enabled: true,
						pricing_adjustments: { multiplier: { bogus: 1 } },
					},
				],
			},
			/bogus/,
		);
		assert.equal(calls.length, 0);
	});
});

const WEEKLY_TOKENS = {
	type: "tokens",
	credit_limit: 500,
	alert_threshold: 80,
	periodic_reset: "weekly",
	next_usage_reset_at: "2099-05-01T00:00:00Z",
};

const PAST_RESET = {
	...WEEKLY_TOKENS,
	next_usage_reset_at: "2020-05-01T00:00:00Z",
};
const { next_usage_reset_at: _past, ...NO_RESET } = PAST_RESET;

/** Read back with a key this server doesn't list. */
const EXTENDED_WEEKLY = { ...WEEKLY_TOKENS, a_future_limit_key: "kept" };
const EXTENDED_HOURLY = {
	type: "tokens",
	unit: "rph",
	value: 9,
	a_future_limit_key: "kept",
};

const HOURLY_TOKENS = { type: "tokens", unit: "rph", value: 9 };
const PER_MINUTE = { type: "requests", unit: "rpm", value: 9 };

function workspace(id: string, over: Json = {}): Json {
	return {
		id,
		workspace_id: id,
		workspace_name: `Name of ${id}`,
		enabled: true,
		usage_limits: [WEEKLY_TOKENS],
		rate_limits: [PER_MINUTE],
		created_at: "2026-01-01T00:00:00Z",
		last_updated_at: "2026-01-02T00:00:00Z",
		...over,
	};
}

function update(workspaces: Json[], over: Json = {}): Json {
	return { slug: "i", workspaces, ...over };
}

describe("integration workspaces keep their limits", () => {
	it("writes back everything a read shows", async () => {
		storedWorkspaces = [
			workspace("ws-1", { rate_limits: [PER_MINUTE, HOURLY_TOKENS] }),
			workspace("ws-2", { usage_limits: null, rate_limits: null }),
			workspace("ws-3", {
				usage_limits: [
					{
						type: "cost",
						credit_limit: null,
						alert_threshold: null,
						periodic_reset: null,
						periodic_reset_days: 30,
					},
				],
				rate_limits: [],
			}),
		];
		const shown = (await ok("list_integration_workspaces", { slug: "i" }))
			.workspaces as Json[];
		calls = [];

		await ok("update_integration_workspaces", update(shown));

		assert.deepEqual(sentBody(), {
			workspaces: storedWorkspaces.map((ws) => ({
				id: ws.id,
				enabled: true,
				usage_limits: ws.usage_limits,
				rate_limits: ws.rate_limits,
			})),
		});
		assert.equal(reads().length, 0, "arrays need no read");
	});

	it("sends the documented fields and takes workspace_id for id", async () => {
		await ok(
			"update_integration_workspaces",
			update([
				{
					workspace_id: "ws-1",
					enabled: true,
					usage_limits: [WEEKLY_TOKENS],
					rate_limits: [HOURLY_TOKENS],
					reset_usage: true,
					create_default_provider: false,
					default_provider_slug: "p",
				},
			]),
		);

		assert.deepEqual(sentBody(), {
			workspaces: [
				{
					id: "ws-1",
					enabled: true,
					usage_limits: [WEEKLY_TOKENS],
					rate_limits: [HOURLY_TOKENS],
					reset_usage: true,
					create_default_provider: false,
					default_provider_slug: "p",
				},
			],
		});
		assert.equal(reads().length, 0);
	});

	const REFUSED: Array<[string, Json, RegExp]> = [
		["no id", { enabled: true }, /id or workspace_id is required/],
		[
			"two different ids",
			{ id: "ws-1", workspace_id: "ws-2", enabled: true },
			/id and workspace_id differ/,
		],
		[
			"an unknown key",
			{ id: "ws-1", enabled: true, credit_limits: 5 },
			/Unrecognized workspace field: credit_limits/,
		],
		[
			"usage_limits with credit_limit",
			{ id: "ws-1", enabled: true, usage_limits: [], credit_limit: 5 },
			/either usage_limits or credit_limit/,
		],
		[
			"usage_limits with alert_threshold",
			{ id: "ws-1", enabled: true, usage_limits: null, alert_threshold: 5 },
			/either usage_limits or credit_limit/,
		],
		[
			"rate_limits with rate_limit_rpm",
			{ id: "ws-1", enabled: true, rate_limits: [], rate_limit_rpm: 5 },
			/either rate_limits or rate_limit_rpm/,
		],
	];

	for (const [label, entry, message] of REFUSED) {
		it(`refuses ${label}`, async () => {
			await refused("update_integration_workspaces", update([entry]), message);
			assert.equal(calls.length, 0);
		});
	}

	it("changes only the flat values passed", async () => {
		storedWorkspaces = [
			workspace("ws-1", { rate_limits: [PER_MINUTE, HOURLY_TOKENS] }),
			workspace("ws-2"),
			workspace("ws-3", {
				usage_limits: [
					{
						type: "tokens",
						credit_limit: 500,
						periodic_reset: null,
						periodic_reset_days: 30,
					},
				],
			}),
		];

		await ok(
			"update_integration_workspaces",
			update([
				{ id: "ws-1", enabled: true, credit_limit: 600, rate_limit_rpm: 5 },
				{ workspace_id: "ws-2", enabled: true, alert_threshold: 90 },
				{ id: "ws-3", enabled: true, credit_limit: 700 },
			]),
		);

		assert.deepEqual(sentBody(), {
			workspaces: [
				{
					id: "ws-1",
					enabled: true,
					usage_limits: [{ ...WEEKLY_TOKENS, credit_limit: 600 }],
					rate_limits: [{ ...PER_MINUTE, value: 5 }, HOURLY_TOKENS],
				},
				{
					id: "ws-2",
					enabled: true,
					usage_limits: [{ ...WEEKLY_TOKENS, alert_threshold: 90 }],
					rate_limits: [PER_MINUTE],
				},
				{
					id: "ws-3",
					enabled: true,
					usage_limits: [
						{ type: "tokens", credit_limit: 700, periodic_reset_days: 30 },
					],
					rate_limits: [PER_MINUTE],
				},
			],
		});
		assert.equal(reads().length, 1, "one read for the whole call");
	});

	it("drops a past reset date only from the limit being changed", async () => {
		storedWorkspaces = [
			workspace("ws-1", { usage_limits: [PAST_RESET] }),
			workspace("ws-2", { usage_limits: [PAST_RESET] }),
		];

		await ok(
			"update_integration_workspaces",
			update([
				{ id: "ws-1", enabled: true, credit_limit: 600 },
				{ id: "ws-2", enabled: true, rate_limit_rpm: 5 },
			]),
		);

		assert.deepEqual(sentBody(), {
			workspaces: [
				{
					id: "ws-1",
					enabled: true,
					usage_limits: [{ ...NO_RESET, credit_limit: 600 }],
					rate_limits: [PER_MINUTE],
				},
				{
					id: "ws-2",
					enabled: true,
					usage_limits: [PAST_RESET],
					rate_limits: [{ ...PER_MINUTE, value: 5 }],
				},
			],
		});
	});

	it("sends the stored usage limits back with rate_limit_rpm", async () => {
		const usage = [EXTENDED_WEEKLY, { type: "cost", credit_limit: 9 }];
		storedWorkspaces = [workspace("ws-1", { usage_limits: usage })];

		await ok(
			"update_integration_workspaces",
			update([{ id: "ws-1", enabled: true, rate_limit_rpm: 5 }]),
		);

		assert.deepEqual(sentBody(), {
			workspaces: [
				{
					id: "ws-1",
					enabled: true,
					usage_limits: usage,
					rate_limits: [{ ...PER_MINUTE, value: 5 }],
				},
			],
		});
	});

	for (const flat of [{ credit_limit: 600 }, { alert_threshold: 90 }]) {
		it(`sends the stored rate limits back with ${Object.keys(flat)}`, async () => {
			const rates = [PER_MINUTE, EXTENDED_HOURLY];
			storedWorkspaces = [workspace("ws-1", { rate_limits: rates })];

			await ok(
				"update_integration_workspaces",
				update([{ id: "ws-1", enabled: true, ...flat }]),
			);

			assert.deepEqual(sentBody(), {
				workspaces: [
					{
						id: "ws-1",
						enabled: true,
						usage_limits: [{ ...WEEKLY_TOKENS, ...flat }],
						rate_limits: rates,
					},
				],
			});
		});
	}

	it("prefers the array the caller sent over the stored one", async () => {
		storedWorkspaces = [workspace("ws-1"), workspace("ws-2")];

		await ok(
			"update_integration_workspaces",
			update([
				{ id: "ws-1", enabled: true, rate_limit_rpm: 5, usage_limits: [] },
				{ id: "ws-2", enabled: true, credit_limit: 600, rate_limits: null },
			]),
		);

		assert.deepEqual(sentBody(), {
			workspaces: [
				{
					id: "ws-1",
					enabled: true,
					usage_limits: [],
					rate_limits: [{ ...PER_MINUTE, value: 5 }],
				},
				{
					id: "ws-2",
					enabled: true,
					usage_limits: [{ ...WEEKLY_TOKENS, credit_limit: 600 }],
					rate_limits: null,
				},
			],
		});
	});

	it("leaves out a kind with nothing stored", async () => {
		storedWorkspaces = [
			workspace("ws-1", { usage_limits: null }),
			workspace("ws-2", { rate_limits: [] }),
		];

		await ok(
			"update_integration_workspaces",
			update([
				{ id: "ws-1", enabled: true, rate_limit_rpm: 5 },
				{ id: "ws-2", enabled: true, credit_limit: 600 },
			]),
		);

		assert.deepEqual(sentBody(), {
			workspaces: [
				{
					id: "ws-1",
					enabled: true,
					rate_limits: [{ ...PER_MINUTE, value: 5 }],
				},
				{
					id: "ws-2",
					enabled: true,
					usage_limits: [{ ...WEEKLY_TOKENS, credit_limit: 600 }],
				},
			],
		});
	});

	it("keeps the create defaults when nothing is stored", async () => {
		storedWorkspaces = [
			workspace("ws-1", { usage_limits: null, rate_limits: [] }),
		];
		directory = { "ws-new": { id: "ws-new", slug: "ws-new" } };

		await ok(
			"update_integration_workspaces",
			update([
				{ id: "ws-1", enabled: true, credit_limit: 5, rate_limit_rpm: 2 },
				{ id: "ws-new", enabled: true, credit_limit: 6, rate_limit_rpm: 3 },
			]),
		);

		assert.deepEqual(sentBody(), {
			workspaces: [
				["ws-1", 5, 2],
				["ws-new", 6, 3],
			].map(([id, credit, rpm]) => ({
				id,
				enabled: true,
				usage_limits: [
					{ type: "cost", periodic_reset: "monthly", credit_limit: credit },
				],
				rate_limits: [{ type: "requests", unit: "rpm", value: rpm }],
			})),
		});
	});

	const AMBIGUOUS: Array<[string, Json, Json, RegExp]> = [
		[
			"credit_limit over two usage limits",
			{
				usage_limits: [WEEKLY_TOKENS, { type: "cost", credit_limit: 9 }],
			},
			{ credit_limit: 5 },
			/2 stored usage limits.*usage_limits/,
		],
		[
			"rate_limit_rpm over an hourly token limit",
			{ rate_limits: [HOURLY_TOKENS] },
			{ rate_limit_rpm: 5 },
			/requests per minute.*rate_limits/,
		],
		[
			"rate_limit_rpm over two per-minute limits",
			{ rate_limits: [PER_MINUTE, PER_MINUTE] },
			{ rate_limit_rpm: 5 },
			/requests per minute.*rate_limits/,
		],
	];

	for (const [label, stored, flat, message] of AMBIGUOUS) {
		it(`refuses ${label}`, async () => {
			storedWorkspaces = [workspace("ws-1", stored)];
			await refused(
				"update_integration_workspaces",
				update([{ id: "ws-1", enabled: true, ...flat }]),
				message,
			);
			assert.equal(writes().length, 0);
		});
	}

	for (const flat of [{ credit_limit: 5 }, { rate_limit_rpm: 5 }]) {
		it(`writes nothing when the read for ${Object.keys(flat)} fails`, async () => {
			readFailure = true;
			await refused(
				"update_integration_workspaces",
				update([{ id: "ws-1", enabled: true, ...flat }]),
				/not allowed to read/,
			);
			assert.equal(writes().length, 0);
		});
	}

	it("pages until it finds the workspace", async () => {
		storedWorkspaces = Array.from({ length: 250 }, (_, index) =>
			workspace(`ws-${index}`),
		);

		await ok(
			"update_integration_workspaces",
			update([{ id: "ws-149", enabled: true, credit_limit: 600 }]),
		);

		assert.deepEqual(
			reads().map((call) => [call.query.current_page, call.query.page_size]),
			[
				["0", "100"],
				["1", "100"],
			],
		);
		assert.deepEqual(sentBody(), {
			workspaces: [
				{
					id: "ws-149",
					enabled: true,
					usage_limits: [{ ...WEEKLY_TOKENS, credit_limit: 600 }],
					rate_limits: [PER_MINUTE],
				},
			],
		});
	});

	const UNREADABLE: Array<[string, (page: number) => Json, number]> = [
		[
			"the list never ends",
			(page) => ({
				total: 1_000_000,
				workspaces: [workspace(`other-${page}`)],
			}),
			100,
		],
		[
			"a page repeats",
			() => ({ total: 500, workspaces: [workspace("other")] }),
			2,
		],
		[
			"a page is empty before the total",
			(page) => ({
				total: 500,
				workspaces: page === 0 ? [workspace("other")] : [],
			}),
			2,
		],
	];

	for (const [label, pages, expectedReads] of UNREADABLE) {
		it(`writes nothing when ${label}`, async () => {
			workspacePages = pages;
			await refused(
				"update_integration_workspaces",
				update([{ id: "ws-1", enabled: true, credit_limit: 5 }]),
				/Could not read every workspace/,
			);
			assert.equal(reads().length, expectedReads);
			assert.equal(writes().length, 0);
		});
	}
});

const UUID = "550e8400-e29b-41d4-a716-446655440000";
const OTHER_UUID = "4fc595a8-15f9-4f1b-83cf-3f881873ad1d";

/** A workspace both lookup forms know. */
function known(id: string, slug: string): typeof directory {
	return { [id]: { id, slug }, [slug]: { id, slug } };
}

function lookups(): string[] {
	return reads()
		.map((call) => call.path)
		.filter((path) => path.includes("/admin/workspaces/"));
}

/** What a flat credit_limit of 600 sends over the stored weekly budget. */
function changedEntry(id: string): Json {
	return {
		id,
		enabled: true,
		usage_limits: [{ ...WEEKLY_TOKENS, credit_limit: 600 }],
		rate_limits: [PER_MINUTE],
	};
}

/** What a flat credit_limit of 600 sends for a workspace with nothing stored. */
function grantedEntry(id: string): Json {
	return {
		id,
		enabled: true,
		usage_limits: [
			{ type: "cost", periodic_reset: "monthly", credit_limit: 600 },
		],
	};
}

function raise(id: string): Json {
	return { id, enabled: true, credit_limit: 600 };
}

describe("integration workspaces are matched by id or slug", () => {
	const FORMS: Array<[string, string, string]> = [
		["a UUID when the list shows the slug", UUID, "team-a"],
		["a slug when the list shows the UUID", "team-a", UUID],
	];

	for (const [label, sent, listed] of FORMS) {
		it(`finds the stored limit from ${label}`, async () => {
			storedWorkspaces = [workspace(listed)];
			directory = known(UUID, "team-a");

			await ok("update_integration_workspaces", update([raise(sent)]));

			assert.deepEqual(sentBody(), { workspaces: [changedEntry(sent)] });
			assert.deepEqual(lookups(), [`/v1/admin/workspaces/${sent}`]);
		});
	}

	it("looks up only the ids the list didn't match", async () => {
		storedWorkspaces = [workspace("team-a"), workspace("team-b")];
		directory = known(UUID, "team-b");

		await ok(
			"update_integration_workspaces",
			update([raise("team-a"), raise(UUID)]),
		);

		assert.deepEqual(lookups(), [`/v1/admin/workspaces/${UUID}`]);
		assert.deepEqual(sentBody(), {
			workspaces: [changedEntry("team-a"), changedEntry(UUID)],
		});
	});

	for (const status of [403, 404]) {
		it(`writes nothing when the lookup answers ${status}`, async () => {
			storedWorkspaces = [workspace("team-a")];
			lookupStatus = status;

			await refused(
				"update_integration_workspaces",
				update([raise(UUID)]),
				/nothing was written.*usage_limits and rate_limits.*id list_integration_workspaces shows/,
			);
			assert.equal(writes().length, 0);
		});
	}

	it("grants a workspace that has no stored entry", async () => {
		storedWorkspaces = [workspace("team-a")];
		directory = known(UUID, "new-team");

		await ok("update_integration_workspaces", update([raise(UUID)]));

		assert.deepEqual(sentBody(), { workspaces: [grantedEntry(UUID)] });
	});

	const DUPLICATES: Array<[string, Json[], string]> = [
		[
			"a slug and its UUID",
			[raise("team-a"), { id: UUID, enabled: true, rate_limit_rpm: 5 }],
			"team-a",
		],
		[
			"a UUID and its slug sending arrays",
			[raise(UUID), { id: "team-a", enabled: true, usage_limits: [] }],
			"team-a",
		],
		[
			"one id twice",
			[raise("team-a"), { id: "team-a", enabled: false }],
			"team-a",
		],
		[
			"a new workspace under both names",
			[raise(UUID), raise("new-team")],
			"other",
		],
	];

	for (const [label, entries, listed] of DUPLICATES) {
		it(`refuses ${label}`, async () => {
			storedWorkspaces = [workspace(listed)];
			directory = known(UUID, listed === "other" ? "new-team" : "team-a");

			await refused(
				"update_integration_workspaces",
				update(entries),
				/name the same workspace/,
			);
			assert.equal(writes().length, 0);
		});
	}

	it("sends two different workspaces that were both looked up", async () => {
		storedWorkspaces = [workspace("team-a"), workspace("team-b")];
		directory = { ...known(UUID, "team-a"), ...known(OTHER_UUID, "team-b") };

		await ok(
			"update_integration_workspaces",
			update([raise(UUID), raise(OTHER_UUID)]),
		);

		assert.deepEqual(sentBody(), {
			workspaces: [changedEntry(UUID), changedEntry(OTHER_UUID)],
		});
	});
});

describe("integration workspace list without a total", () => {
	/** Short pages, as a server with a small page cap sends them. */
	function capped(...pages: string[][]): (page: number) => Json {
		return (page) => ({
			workspaces: (pages[page] ?? []).map((id) => workspace(id)),
		});
	}

	it("reads past a short page", async () => {
		workspacePages = capped(["a", "b"], ["c", "team-a"]);

		await ok("update_integration_workspaces", update([raise("team-a")]));

		assert.equal(reads().length, 2);
		assert.deepEqual(sentBody(), { workspaces: [changedEntry("team-a")] });
	});

	const ENDS: Array<[string, (page: number) => Json, number]> = [
		["an empty page", capped(["a", "b"], ["c"]), 3],
		["a page with nothing new", () => ({ workspaces: [workspace("a")] }), 2],
	];

	for (const [label, pages, expectedReads] of ENDS) {
		it(`ends the list at ${label}`, async () => {
			workspacePages = pages;
			directory = known(UUID, "new-team");

			await ok("update_integration_workspaces", update([raise(UUID)]));

			assert.equal(reads().length - lookups().length, expectedReads);
			assert.deepEqual(sentBody(), { workspaces: [grantedEntry(UUID)] });
		});
	}

	it("writes nothing when the list never ends", async () => {
		workspacePages = (page) => ({ workspaces: [workspace(`other-${page}`)] });

		await refused(
			"update_integration_workspaces",
			update([raise("team-a")]),
			/Could not read every workspace/,
		);
		assert.equal(writes().length, 0);
	});
});

describe("global workspace access keeps its limits", () => {
	const GLOBAL = { global_workspace_access_enabled: true };

	function integrationWith(settings: Json | null): Json {
		return { slug: "i", global_workspace_access_settings: settings };
	}

	it("writes back the arrays get_integration shows", async () => {
		storedIntegration = integrationWith({
			enabled: true,
			usage_limits: [WEEKLY_TOKENS],
			rate_limits: [HOURLY_TOKENS],
		});
		const settings = (await ok("get_integration", { slug: "i" }))
			.global_workspace_access_settings as Json;
		calls = [];

		await ok(
			"update_integration_workspaces",
			update([], {
				...GLOBAL,
				global_usage_limits: settings.usage_limits,
				global_rate_limits: settings.rate_limits,
			}),
		);

		assert.deepEqual(sentBody(), {
			workspaces: [],
			global_workspace_access: {
				enabled: true,
				usage_limits: [WEEKLY_TOKENS],
				rate_limits: [HOURLY_TOKENS],
			},
		});
		assert.equal(reads().length, 0);
	});

	it("changes only the flat global values passed", async () => {
		storedIntegration = integrationWith({
			enabled: true,
			usage_limits: [WEEKLY_TOKENS],
			rate_limits: [PER_MINUTE],
		});

		await ok(
			"update_integration_workspaces",
			update([], {
				...GLOBAL,
				global_credit_limit: 600,
				global_rate_limit_rpm: 5,
			}),
		);

		assert.deepEqual(sentBody().global_workspace_access, {
			enabled: true,
			usage_limits: [{ ...WEEKLY_TOKENS, credit_limit: 600 }],
			rate_limits: [{ ...PER_MINUTE, value: 5 }],
		});
		assert.equal(reads().length, 1);
	});

	it("drops a past reset date from a changed global limit", async () => {
		storedIntegration = integrationWith({
			enabled: true,
			usage_limits: [PAST_RESET],
			rate_limits: null,
		});

		await ok(
			"update_integration_workspaces",
			update([], { ...GLOBAL, global_alert_threshold: 90 }),
		);

		assert.deepEqual(sentBody().global_workspace_access, {
			enabled: true,
			usage_limits: [{ ...NO_RESET, alert_threshold: 90 }],
		});
	});

	const ONE_KIND: Array<[string, Json, Json]> = [
		[
			"global_rate_limit_rpm",
			{ global_rate_limit_rpm: 5 },
			{
				usage_limits: [EXTENDED_WEEKLY],
				rate_limits: [{ ...PER_MINUTE, value: 5 }],
			},
		],
		[
			"global_credit_limit",
			{ global_credit_limit: 600 },
			{
				usage_limits: [{ ...WEEKLY_TOKENS, credit_limit: 600 }],
				rate_limits: [PER_MINUTE],
			},
		],
		[
			"global_rate_limit_rpm and its own global_usage_limits",
			{ global_rate_limit_rpm: 5, global_usage_limits: [] },
			{ usage_limits: [], rate_limits: [{ ...PER_MINUTE, value: 5 }] },
		],
		[
			"global_credit_limit and its own global_rate_limits",
			{ global_credit_limit: 600, global_rate_limits: null },
			{
				usage_limits: [{ ...WEEKLY_TOKENS, credit_limit: 600 }],
				rate_limits: null,
			},
		],
	];

	for (const [label, args, expected] of ONE_KIND) {
		it(`keeps the other global limits with ${label}`, async () => {
			storedIntegration = integrationWith({
				enabled: true,
				usage_limits: [
					label === "global_rate_limit_rpm" ? EXTENDED_WEEKLY : WEEKLY_TOKENS,
				],
				rate_limits: [PER_MINUTE],
			});

			await ok(
				"update_integration_workspaces",
				update([], { ...GLOBAL, ...args }),
			);

			assert.deepEqual(sentBody().global_workspace_access, {
				enabled: true,
				...expected,
			});
		});
	}

	it("leaves out a global kind with nothing stored", async () => {
		storedIntegration = integrationWith({
			usage_limits: null,
			rate_limits: [PER_MINUTE],
		});

		await ok(
			"update_integration_workspaces",
			update([], { ...GLOBAL, global_rate_limit_rpm: 5 }),
		);

		assert.deepEqual(sentBody().global_workspace_access, {
			enabled: true,
			rate_limits: [{ ...PER_MINUTE, value: 5 }],
		});
	});

	it("sends what it did before when nothing is stored", async () => {
		storedIntegration = integrationWith(null);

		await ok(
			"update_integration_workspaces",
			update([], {
				...GLOBAL,
				global_alert_threshold: 50,
				global_rate_limit_rpm: 5,
			}),
		);

		assert.deepEqual(sentBody().global_workspace_access, {
			enabled: true,
			usage_limits: [{ type: "cost", alert_threshold: 50 }],
			rate_limits: [{ type: "requests", unit: "rpm", value: 5 }],
		});
	});

	it("refuses a flat global value over several stored limits", async () => {
		storedIntegration = integrationWith({
			usage_limits: [WEEKLY_TOKENS, { type: "cost", credit_limit: 9 }],
		});
		await refused(
			"update_integration_workspaces",
			update([], { ...GLOBAL, global_credit_limit: 5 }),
			/2 stored usage limits.*global_usage_limits/,
		);
		assert.equal(writes().length, 0);
	});

	it("writes nothing when the integration can't be read", async () => {
		readFailure = true;
		await refused(
			"update_integration_workspaces",
			update([], { ...GLOBAL, global_credit_limit: 5 }),
			/not allowed to read/,
		);
		assert.equal(writes().length, 0);
	});

	const REFUSED: Array<[string, Json, RegExp]> = [
		[
			"global_usage_limits with global_credit_limit",
			{ ...GLOBAL, global_usage_limits: [], global_credit_limit: 5 },
			/either global_usage_limits or global_credit_limit/,
		],
		[
			"global_rate_limits with global_rate_limit_rpm",
			{ ...GLOBAL, global_rate_limits: [], global_rate_limit_rpm: 5 },
			/either global_rate_limits or global_rate_limit_rpm/,
		],
		[
			"a global array without global_workspace_access_enabled",
			{ global_usage_limits: [] },
			/global_workspace_access_enabled is required/,
		],
	];

	for (const [label, args, message] of REFUSED) {
		it(`refuses ${label}`, async () => {
			await refused("update_integration_workspaces", update([], args), message);
			assert.equal(calls.length, 0);
		});
	}
});

describe("integration tags", () => {
	it("are shown by get_integration and write back whole", async () => {
		const tags = { env: "prod", team: "core" };
		storedIntegration = { slug: "i", tags };
		const shown = (await ok("get_integration", { slug: "i" })).tags;
		assert.deepEqual(shown, tags);
		calls = [];

		await ok("update_integration", { slug: "i", tags: shown });

		assert.deepEqual(sentBody(), { tags });
	});
});

describe("integration pricing adjustments", () => {
	const UNKNOWN: Array<[string, Json]> = [
		["beside multiplier", { multiplier: {}, bogus_key: 1 }],
		["in multiplier", { multiplier: { default: 1, bogus_key: 1 } }],
		["in image", { multiplier: { image: { default: 1, bogus_key: 2 } } }],
	];
	const TOOLS: Array<[string, Json]> = [
		["create_integration", { name: "n", ai_provider_id: "openai" }],
		["update_integration", { slug: "i" }],
	];

	for (const [tool, args] of TOOLS) {
		for (const [where, pricing_adjustments] of UNKNOWN) {
			it(`${tool} refuses an unknown key ${where}`, async () => {
				await refused(tool, { ...args, pricing_adjustments }, /bogus_key/);
				assert.equal(calls.length, 0);
			});
		}

		it(`${tool} sends every listed multiplier`, async () => {
			await ok(tool, { ...args, pricing_adjustments: ADJUSTMENTS });
			assert.deepEqual(sentBody().pricing_adjustments, ADJUSTMENTS);
		});
	}
});
