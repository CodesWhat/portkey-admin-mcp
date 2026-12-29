/**
 * Every tool refuses a top-level argument it doesn't declare. Stripping it
 * instead sent update_config {slug, signals} as an empty PUT that reported
 * success.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import {
	type CreateMcpServerOptions,
	createMcpServer,
} from "../src/lib/mcp-server.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const OPERATOR_KEY = "made-up-operator-key-value-0123456789";
const CALLER_KEY = "made-up-caller-key-value-9876543210";
const UNKNOWN = "zz_unknown_argument";

/**
 * Tools whose schema keeps a catchall, so tools/list can't say
 * additionalProperties: false for them.
 */
const OPEN_SCHEMA_TOOLS = new Map([
	["upsert_guardrail_mcp_server", "loose so its handler refuses unknown keys"],
	[
		"validate_completion_metadata",
		"custom metadata keys with string values are its input",
	],
]);

let upstream: string[] = [];

beforeEach(() => {
	process.env = { ...ORIGINAL_ENV };
	process.env.PORTKEY_API_KEY = OPERATOR_KEY;
	delete process.env.PORTKEY_TOOL_DOMAINS;
	delete process.env.PORTKEY_TOOL_MODE;
	upstream = [];
	globalThis.fetch = (async (input: string | URL | Request) => {
		upstream.push(String(input instanceof Request ? input.url : input));
		return new Response(
			JSON.stringify({ success: true, object: "list", total: 0, data: [] }),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
	}) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = ORIGINAL_FETCH;
	process.env = { ...ORIGINAL_ENV };
});

type Call = (
	name: string,
	args?: Record<string, unknown>,
) => Promise<{ isError: boolean; text: string }>;

async function withClient(
	options: CreateMcpServerOptions,
	run: (call: Call, client: Client) => Promise<void>,
): Promise<void> {
	const { server } = createMcpServer(options);
	const client = new Client({ name: "unknown-args", version: "1.0.0" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	const call: Call = async (name, args) => {
		const result = (await client.callTool(
			{ name, ...(args === undefined ? {} : { arguments: args }) },
			// Keeps the client from re-checking structuredContent.
			{ toolDefinition: { name, inputSchema: { type: "object" } } },
		)) as { isError?: boolean; content: Array<{ text?: string }> };
		return {
			isError: result.isError === true,
			text: result.content.map((item) => item.text ?? "").join("\n"),
		};
	};
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		await run(call, client);
	} finally {
		await Promise.allSettled([client.close(), server.close()]);
	}
}

const unrecognized = (name: string) =>
	new RegExp(`Unrecognized key[^\\n]*"${name}"`);

function assertRefused(
	result: { isError: boolean; text: string },
	name: string,
): void {
	assert.equal(result.isError, true, result.text);
	assert.match(result.text, unrecognized(name));
	assert.deepEqual(upstream, []);
}

describe("unknown tool arguments", () => {
	it("are refused by every tool, before any upstream request", async () => {
		await withClient({}, async (call, client) => {
			const { tools } = await client.listTools();
			assert.ok(tools.length > 200);
			const accepted: string[] = [];
			for (const tool of tools) {
				if (OPEN_SCHEMA_TOOLS.has(tool.name)) continue;
				const result = await call(tool.name, { [UNKNOWN]: "x" });
				if (!result.isError || !unrecognized(UNKNOWN).test(result.text)) {
					accepted.push(`${tool.name}: ${result.text.slice(0, 120)}`);
				}
			}
			assert.deepEqual(accepted, []);
			assert.deepEqual(upstream, []);
		});
	});

	it("are advertised as refused at the top level of every input schema", async () => {
		await withClient({}, async (_call, client) => {
			const { tools } = await client.listTools();
			const open = tools
				.filter((tool) => tool.inputSchema.additionalProperties !== false)
				.map((tool) => tool.name);
			assert.deepEqual(open.sort(), [...OPEN_SCHEMA_TOOLS.keys()].sort());
		});
	});

	it("are refused by the tools with an open schema", async () => {
		await withClient({}, async (call) => {
			const upsert = await call("upsert_guardrail_mcp_server", {
				guardrail_id: "00000000-0000-4000-8000-000000000002",
				mcp_server_id: "00000000-0000-4000-8000-000000000003",
				[UNKNOWN]: "x",
			});
			assert.equal(upsert.isError, true);
			assert.match(upsert.text, new RegExp(UNKNOWN));

			const validate = await call("validate_completion_metadata", {
				[UNKNOWN]: 1,
			});
			assert.equal(validate.isError, true);
			assert.match(validate.text, new RegExp(UNKNOWN));
			assert.deepEqual(upstream, []);
		});
	});

	it("include a bare signals on update_config", async () => {
		await withClient({}, async (call) => {
			assertRefused(
				await call("update_config", {
					slug: "made-up-config",
					signals: [{ name: "made-up" }],
				}),
				"signals",
			);
		});
	});

	it("are refused by a tool that takes no parameters", async () => {
		await withClient({}, async (call) => {
			assertRefused(
				await call("get_organisation_defaults", { [UNKNOWN]: "x" }),
				UNKNOWN,
			);
			const bare = await call("get_organisation_defaults");
			assert.equal(upstream.length, 1, bare.text);
		});
	});

	it("are refused alongside a schema refinement, which still applies", async () => {
		await withClient({}, async (call) => {
			const id = "00000000-0000-4000-8000-000000000001";
			const empty = await call("update_egress_allowlist_entry", { id });
			assert.equal(empty.isError, true);
			assert.match(empty.text, /Provide domain or description to update/);
			assertRefused(
				await call("update_egress_allowlist_entry", {
					id,
					domain: "made-up.example.com",
					[UNKNOWN]: "x",
				}),
				UNKNOWN,
			);
		});
	});

	it("leave a refused argument name its hint", async () => {
		await withClient({}, async (call) => {
			const result = await call("update_provider", {
				slug: "made-up-provider",
				usage_limits: { credit_limit: 1 },
			});
			assert.equal(result.isError, true);
			assert.match(result.text, /update_provider doesn't take usage_limits/);
			assert.deepEqual(upstream, []);
		});
	});

	it("don't stop a valid call", async () => {
		await withClient({}, async (call) => {
			const result = await call("list_configs", {});
			assert.equal(result.isError, false, result.text);
			assert.equal(upstream.length, 1);
		});
	});

	it("are refused in discover mode, inside and outside call_tool", async () => {
		await withClient({ toolMode: "discover" }, async (call, client) => {
			const { tools } = await client.listTools();
			for (const tool of tools) {
				assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
			}
			assertRefused(
				await call("call_tool", {
					name: "update_config",
					arguments: { slug: "made-up-config", signals: [] },
				}),
				"signals",
			);
			assertRefused(
				await call("search_tools", { query: "config", [UNKNOWN]: "x" }),
				UNKNOWN,
			);
			assertRefused(
				await call("describe_tool", { name: "get_config", [UNKNOWN]: "x" }),
				UNKNOWN,
			);
			assertRefused(
				await call("call_tool", {
					name: "list_configs",
					arguments: {},
					[UNKNOWN]: "x",
				}),
				UNKNOWN,
			);
			const valid = await call("call_tool", { name: "list_configs" });
			assert.equal(valid.isError, false, valid.text);
		});
	});

	it("don't echo a caller key used as an argument name", async () => {
		for (const toolMode of ["full", "discover"] as const) {
			await withClient(
				{ portkeyApiKey: CALLER_KEY, toolMode },
				async (call) => {
					const args = { [CALLER_KEY]: "x" };
					const results =
						toolMode === "full"
							? [await call("list_configs", args)]
							: [
									await call("call_tool", {
										name: "list_configs",
										arguments: args,
									}),
									await call("search_tools", { query: "config", ...args }),
									await call("describe_tool", { name: "get_config", ...args }),
									await call("call_tool", { name: "list_configs", ...args }),
								];
					for (const result of results) {
						assert.equal(result.isError, true, result.text);
						assert.match(result.text, /Unrecognized key/);
						assert.ok(!result.text.includes(CALLER_KEY), result.text);
					}
				},
			);
		}
		assert.deepEqual(upstream, []);
	});
});
