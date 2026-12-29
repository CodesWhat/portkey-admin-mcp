import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import {
	type CallToolResult,
	Client,
	InMemoryTransport,
	type Tool,
} from "@modelcontextprotocol/client";
import fc from "fast-check";
import { Logger } from "../src/lib/logger.js";
import { createMcpServer } from "../src/lib/mcp-server.js";
import { getSharedPortkeyService } from "../src/services/index.js";
import {
	type CreateToolRegistryOptions,
	createToolRegistry,
	searchTools,
	summarizeDescription,
	type ToolRegistry,
} from "../src/tools/discover.js";

// Property-based tests for discover mode (PORTKEY_TOOL_MODE=discover):
// search_tools, describe_tool, call_tool and summarizeDescription. The example
// tests in tool-discover-mode.test.ts pin individual behaviours. These let
// fast-check generate queries, tool names and arguments and compare discover
// mode with a small reference matcher and with full mode's own tools/list and
// tools/call, over several filtered catalogs.
//
// The seed is fixed so CI is deterministic. A failing property prints the seed,
// the shrunk counterexample and its path. Replay it with
// `fc.assert(prop, { seed, path })`.

const SEED = 0xd15c_0f14;
const NUM_RUNS = 200;
fc.configureGlobal({ seed: SEED, numRuns: NUM_RUNS });

/** src/lib/mcp-server.ts MAX_TOOL_INPUT_ELEMENTS. */
const INPUT_BUDGET = 10_000;
const SUMMARY_LIMIT = 160;
const MAX_SEARCH_LIMIT = 50;
const ELLIPSIS = "…";

const ENV_KEYS = [
	"PORTKEY_TOOL_MODE",
	"PORTKEY_TOOL_DOMAINS",
	"MCP_TOOL_DOMAINS",
	"PORTKEY_READ_ONLY",
	"PORTKEY_TOOLS",
	"PORTKEY_TOOLS_EXCLUDE",
] as const;

interface Variant {
	name: string;
	/** Environment the servers read at creation. */
	env: Record<string, string>;
	/** The same filters as options for a standalone registry. */
	registry: CreateToolRegistryOptions;
}

const ALLOWLIST = [
	"get_config",
	"list_configs",
	"update_config",
	"list_prompts",
	"get_prompt",
	"delete_prompt",
	"list_virtual_keys",
];

const VARIANTS: Variant[] = [
	{ name: "unfiltered", env: {}, registry: {} },
	{
		name: "read-only",
		env: { PORTKEY_READ_ONLY: "true" },
		registry: { readOnly: true },
	},
	{
		name: "domains and exclude",
		env: {
			PORTKEY_TOOL_DOMAINS: "configs,prompts,keys",
			PORTKEY_TOOLS_EXCLUDE: "list_configs,get_prompt",
		},
		registry: {
			domains: ["configs", "prompts", "keys"],
			excludeTools: ["list_configs", "get_prompt"],
		},
	},
	{
		name: "allowlist and read-only",
		env: { PORTKEY_TOOLS: ALLOWLIST.join(","), PORTKEY_READ_ONLY: "1" },
		registry: { allowTools: ALLOWLIST, readOnly: true },
	},
];

interface Built {
	variant: Variant;
	registry: ToolRegistry;
	/** tools/list from a full-mode server with the same filters. */
	fullTools: Tool[];
	allowed: Set<string>;
	full: Client;
	discover: Client;
}

interface FetchCall {
	method: string;
	path: string;
	query: Array<[string, string]>;
	body: string | undefined;
}

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const STUB_BODY = { data: [], total: 0, ok: true };

let fetchCalls: FetchCall[] = [];
const built: Built[] = [];
const openClients: Client[] = [];
/** Every tool name in the unfiltered catalog, sorted. */
let allNames: string[] = [];
/** Lowercase words from every tool's name, title, domain and description. */
let wordPool: string[] = [];

async function connect(
	env: Record<string, string>,
	mode: "full" | "discover",
): Promise<Client> {
	for (const key of ENV_KEYS) {
		delete process.env[key];
	}
	Object.assign(process.env, env, { PORTKEY_TOOL_MODE: mode });
	try {
		const { server } = createMcpServer();
		const client = new Client({ name: "property-discover", version: "1" });
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		openClients.push(client);
		return client;
	} finally {
		for (const key of ENV_KEYS) {
			delete process.env[key];
		}
	}
}

before(async () => {
	// Thousands of generated calls would otherwise log every request and error.
	for (const level of ["debug", "info", "warn", "error"] as const) {
		mock.method(Logger, level, () => {});
	}
	process.env.PORTKEY_API_KEY = "test-key-property-discover";
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(
			String(input instanceof Request ? input.url : input),
			"https://stub.invalid",
		);
		fetchCalls.push({
			method: init?.method ?? "GET",
			path: url.pathname,
			query: [...url.searchParams.entries()],
			body: typeof init?.body === "string" ? init.body : undefined,
		});
		return new Response(JSON.stringify(STUB_BODY), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}) as typeof globalThis.fetch;

	const service = getSharedPortkeyService();
	for (const variant of VARIANTS) {
		const full = await connect(variant.env, "full");
		const discover = await connect(variant.env, "discover");
		const fullTools = (await full.listTools()).tools;
		const registry = createToolRegistry(service, variant.registry);
		const allowed = new Set(fullTools.map((tool) => tool.name));
		// The standalone registry and the servers are built from the same filters.
		assert.deepEqual(
			[...registry.tools.keys()].sort(),
			[...allowed].sort(),
			variant.name,
		);
		built.push({ variant, registry, fullTools, allowed, full, discover });
	}

	const unfiltered = built[0];
	assert.ok(unfiltered);
	allNames = [...unfiltered.allowed].sort();
	const words = new Set<string>();
	for (const tool of unfiltered.registry.tools.values()) {
		for (const text of [tool.name, tool.title, tool.description, tool.domain]) {
			for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
				if (word.length > 0) {
					words.add(word);
				}
			}
		}
	}
	wordPool = [...words].sort();
});

after(async () => {
	await Promise.allSettled(openClients.splice(0).map((c) => c.close()));
	mock.restoreAll();
	globalThis.fetch = ORIGINAL_FETCH;
	process.env = { ...ORIGINAL_ENV };
});

// ---------------------------------------------------------------------------
// Helpers

type Outcome = { result: CallToolResult } | { thrown: string };

/**
 * Call a tool on a client. Passing a definition with no outputSchema skips the
 * client's own JSON Schema check of structuredContent, so only the server's
 * validation, which is what is being compared, runs.
 */
async function invoke(
	client: Client,
	name: string,
	args: Record<string, unknown>,
): Promise<Outcome> {
	try {
		const result = (await client.callTool(
			{ name, arguments: args },
			{ toolDefinition: { name, inputSchema: { type: "object" } } },
		)) as CallToolResult;
		return { result };
	} catch (error) {
		return { thrown: error instanceof Error ? error.message : String(error) };
	}
}

function resultOf(outcome: Outcome): CallToolResult {
	assert.ok("result" in outcome, JSON.stringify(outcome));
	return outcome.result;
}

function textOf(result: CallToolResult): string {
	const [first] = result.content;
	assert.equal(first?.type, "text");
	return (first as { text: string }).text;
}

function builtAt(index: number): Built {
	const entry = built[index];
	assert.ok(entry, `variant ${index}`);
	return entry;
}

const variantArb = fc.constantFrom(...VARIANTS.map((_, index) => index));

// ---------------------------------------------------------------------------
// search_tools: a reference matcher written independently of searchTools

/** Split on runs of anything that is not a Unicode letter or number. */
function referenceTokens(query: string): string[] {
	const tokens: string[] = [];
	let current = "";
	for (const char of query.toLowerCase()) {
		if (/^[\p{L}\p{N}]$/u.test(char)) {
			current += char;
		} else {
			if (current !== "") {
				tokens.push(current);
			}
			current = "";
		}
	}
	if (current !== "") {
		tokens.push(current);
	}
	return tokens;
}

/**
 * Documented semantics: every token must occur as a lowercase substring of the
 * name, title, domain or description. A token scores 8 for the name, 4 for the
 * title, 2 for the domain and 1 for the description; a tool's score is the sum
 * over tokens. Results sort by score descending, then name ascending.
 */
function referenceSearch(
	registry: ToolRegistry,
	query: string,
): Array<{ name: string; score: number }> {
	const tokens = referenceTokens(query);
	if (tokens.length === 0) {
		return [];
	}
	const scored: Array<{ name: string; score: number }> = [];
	for (const tool of registry.tools.values()) {
		let score = 0;
		let matchesAll = true;
		for (const token of tokens) {
			const part =
				(tool.name.toLowerCase().includes(token) ? 8 : 0) +
				(tool.title.toLowerCase().includes(token) ? 4 : 0) +
				(tool.domain.toLowerCase().includes(token) ? 2 : 0) +
				(tool.description.toLowerCase().includes(token) ? 1 : 0);
			if (part === 0) {
				matchesAll = false;
				break;
			}
			score += part;
		}
		if (matchesAll) {
			scored.push({ name: tool.name, score });
		}
	}
	return scored.sort((a, b) =>
		a.score !== b.score ? b.score - a.score : a.name < b.name ? -1 : 1,
	);
}

const SEPARATORS = ["-", "_", "/", ",", ".", " ", "  ", "\t", " - ", "(", ")"];
/** Not letters or numbers, so they separate tokens like any punctuation. */
const NOISE_SEPARATORS = ["\u{1F600}", "́", "​", "\u{1F9EA}\u{FE0F}"];
/** Letters and numbers outside ASCII, which count as token characters. */
const UNICODE_WORDS = ["é", "ß", "Σ", "ǅ", "日本", "٣", "ß2", "İ"];

/** Upper-case ASCII letters by mask, leaving every other character alone. */
function asciiCase(text: string, mask: readonly boolean[]): string {
	let index = 0;
	return text.replace(/[a-z]/g, (char) => {
		const upper = mask[index % mask.length] === true;
		index += 1;
		return upper ? char.toUpperCase() : char;
	});
}

const maskArb = fc.array(fc.boolean(), { minLength: 1, maxLength: 8 });
const limitArb = fc.integer({ min: 1, max: MAX_SEARCH_LIMIT });

/** Built inside each test, after `before` has filled the word pool. */
function makeWordArb(): fc.Arbitrary<string> {
	return fc.oneof(
		{ weight: 6, arbitrary: fc.constantFrom(...wordPool) },
		{ weight: 2, arbitrary: fc.constantFrom(...UNICODE_WORDS) },
		{
			// A prefix or suffix of a real word, since matching is by substring.
			weight: 2,
			arbitrary: fc
				.tuple(fc.constantFrom(...wordPool), fc.nat(8), fc.boolean())
				.map(([word, cut, fromStart]) => {
					const chars = Array.from(word);
					return (
						fromStart ? chars.slice(0, cut + 1) : chars.slice(-cut - 1)
					).join("");
				}),
		},
	);
}

interface QueryParts {
	tokens: string[];
	separators: string[];
	mask: boolean[];
}

function makeQueryPartsArb(): fc.Arbitrary<QueryParts> {
	return fc.record({
		tokens: fc.array(makeWordArb(), { minLength: 1, maxLength: 4 }),
		separators: fc.array(
			fc.oneof(
				{ weight: 6, arbitrary: fc.constantFrom(...SEPARATORS) },
				{ weight: 2, arbitrary: fc.constantFrom(...NOISE_SEPARATORS) },
			),
			{ minLength: 5, maxLength: 5 },
		),
		mask: maskArb,
	});
}

/** Tokens written with random separators, ASCII case and edge punctuation. */
function writeQuery(parts: QueryParts): string {
	const lead = parts.separators[0] ?? " ";
	const trail = parts.separators[1] ?? " ";
	let body = "";
	parts.tokens.forEach((token, index) => {
		const separator = parts.separators[2 + (index % 3)] ?? " ";
		body += `${index === 0 ? "" : separator}${asciiCase(token, parts.mask)}`;
	});
	return `${lead}${body}${trail}`;
}

describe("search_tools properties", () => {
	it("returns only filtered-catalog tools, within the limit, deterministically", () => {
		fc.assert(
			fc.property(
				variantArb,
				makeQueryPartsArb(),
				limitArb,
				(index, parts, limit) => {
					const { registry, allowed } = builtAt(index);
					const query = writeQuery(parts);
					const first = searchTools(registry, query, limit);
					const second = searchTools(registry, query, limit);
					assert.deepEqual(second, first, "not deterministic");

					assert.ok(first.tools.length <= limit);
					assert.equal(first.tools.length, Math.min(limit, first.total));
					assert.ok(first.total <= registry.tools.size);
					const seen = new Set<string>();
					for (const hit of first.tools) {
						const tool = registry.tools.get(hit.name);
						assert.ok(tool, `${hit.name} is not in the registry`);
						assert.ok(allowed.has(hit.name), `${hit.name} is filtered out`);
						assert.equal(seen.has(hit.name), false, `${hit.name} twice`);
						seen.add(hit.name);
						assert.deepEqual(hit, {
							name: tool.name,
							title: tool.title,
							summary: summarizeDescription(tool.description),
							domain: tool.domain,
							readOnly: tool.readOnly,
						});
					}
				},
			),
		);
	});

	it("matches the reference matcher on total, membership and order", () => {
		fc.assert(
			fc.property(
				variantArb,
				makeQueryPartsArb(),
				limitArb,
				(index, parts, limit) => {
					const { registry } = builtAt(index);
					const query = writeQuery(parts);
					const expected = referenceSearch(registry, query);
					const actual = searchTools(registry, query, limit);
					assert.equal(actual.total, expected.length, JSON.stringify(query));
					assert.deepEqual(
						actual.tools.map((hit) => hit.name),
						expected.slice(0, limit).map((hit) => hit.name),
						JSON.stringify(query),
					);
				},
			),
		);
	});

	it("gives one result whatever separators, ASCII case and noise write the query", () => {
		fc.assert(
			fc.property(
				variantArb,
				makeQueryPartsArb(),
				limitArb,
				(index, parts, limit) => {
					const { registry } = builtAt(index);
					const plain = searchTools(registry, parts.tokens.join(" "), limit);
					const written = searchTools(registry, writeQuery(parts), limit);
					assert.deepEqual(written, plain, JSON.stringify(writeQuery(parts)));
				},
			),
		);
	});

	it("finds a tool by its exact name, however the words are separated", () => {
		fc.assert(
			fc.property(
				variantArb,
				fc.nat(1000),
				fc.constantFrom("_", "-", " ", "/", ".", ",", " - "),
				maskArb,
				(index, which, separator, mask) => {
					const { registry } = builtAt(index);
					const names = [...registry.tools.keys()];
					const name = names[which % names.length];
					assert.ok(name);
					const query = asciiCase(name, mask).split("_").join(separator);
					const { tools, total } = searchTools(
						registry,
						query,
						MAX_SEARCH_LIMIT,
					);
					// Ranking contract: score descending, then name ascending. The tool
					// sits exactly where the reference puts it, and every one of its
					// own tokens matches its name, so it is always a match.
					const rank = referenceSearch(registry, query)
						.map((hit) => hit.name)
						.indexOf(name);
					assert.ok(rank >= 0, `${query} does not match ${name}`);
					assert.equal(
						tools.findIndex((hit) => hit.name === name),
						rank < MAX_SEARCH_LIMIT ? rank : -1,
						`${query} for ${name}`,
					);
					if (total <= MAX_SEARCH_LIMIT) {
						assert.ok(tools.some((hit) => hit.name === name));
					}
				},
			),
		);
	});

	it("returns the same result through the search_tools tool as the function", async () => {
		await fc.assert(
			fc.asyncProperty(
				variantArb,
				makeQueryPartsArb(),
				limitArb,
				async (index, parts, limit) => {
					const { registry, discover } = builtAt(index);
					const query = writeQuery(parts);
					const outcome = await invoke(discover, "search_tools", {
						query,
						limit,
					});
					const result = resultOf(outcome);
					if (query.trim().length === 0) {
						// The tool rejects a blank query before searching.
						assert.equal(result.isError, true);
						return;
					}
					assert.notEqual(result.isError, true, JSON.stringify(result.content));
					assert.deepEqual(
						result.structuredContent,
						searchTools(registry, query.trim(), limit),
					);
				},
			),
		);
	});
});

// ---------------------------------------------------------------------------
// describe_tool

describe("describe_tool properties", () => {
	it("returns exactly the registered schema and annotations for every catalog name", async () => {
		for (const entry of built) {
			for (const tool of entry.fullTools) {
				const result = resultOf(
					await invoke(entry.discover, "describe_tool", { name: tool.name }),
				);
				assert.notEqual(result.isError, true, tool.name);
				assert.deepEqual(
					result.structuredContent,
					{
						name: tool.name,
						title: tool.title ?? tool.name,
						description: tool.description,
						annotations: tool.annotations ?? {},
						inputSchema: tool.inputSchema,
					},
					`${entry.variant.name}: ${tool.name}`,
				);
			}
		}
	});

	it("errors for unknown names, case variants and filtered-out tools", async () => {
		const nameArb = fc.oneof(
			fc.string({ maxLength: 24 }),
			fc.constantFrom(
				"",
				" ",
				"__proto__",
				"constructor",
				"toString",
				"hasOwnProperty",
				"call_tool",
				"search_tools",
				"describe_tool",
			),
			// A real name, upper-cased, padded, capitalised or truncated.
			fc
				.tuple(
					fc.constantFrom(...allNames),
					fc.constantFrom("upper", "pad", "title", "trunc"),
				)
				.map(([name, kind]) =>
					kind === "upper"
						? name.toUpperCase()
						: kind === "pad"
							? ` ${name}`
							: kind === "title"
								? name.replace(/^./, (c) => c.toUpperCase())
								: name.slice(0, -1),
				),
			// Any name in the unfiltered catalog, which the filters may have removed.
			fc.constantFrom(...allNames),
		);
		await fc.assert(
			fc.asyncProperty(variantArb, nameArb, async (index, name) => {
				const entry = builtAt(index);
				const result = resultOf(
					await invoke(entry.discover, "describe_tool", { name }),
				);
				if (entry.allowed.has(name)) {
					assert.notEqual(result.isError, true, name);
					assert.equal(
						(result.structuredContent as { name: string }).name,
						name,
					);
				} else {
					assert.equal(result.isError, true, JSON.stringify(name));
					assert.equal(textOf(result), `Tool ${name} not found`);
					assert.equal(result.structuredContent, undefined);
				}
			}),
		);
	});
});

// ---------------------------------------------------------------------------
// call_tool equivalence

interface Schema {
	type?: string | string[];
	enum?: unknown[];
	properties?: Record<string, Schema>;
	required?: string[];
	items?: Schema;
	additionalProperties?: boolean | Schema;
	minimum?: number;
	maximum?: number;
	exclusiveMinimum?: number;
	minLength?: number;
	maxLength?: number;
	format?: string;
	pattern?: string;
}

function stringFor(schema: Schema): fc.Arbitrary<unknown> {
	if (schema.format === "uuid") {
		return fc.uuid();
	}
	if (schema.format === "date-time") {
		return fc
			.date({
				min: new Date(0),
				max: new Date("2100-01-01"),
				noInvalidDate: true,
			})
			.map((date) => date.toISOString());
	}
	if (schema.format === "email") {
		return fc.emailAddress();
	}
	if (schema.pattern) {
		try {
			return fc.stringMatching(new RegExp(schema.pattern));
		} catch {
			// A pattern fast-check can't generate from falls through to plain text.
		}
	}
	const minLength = Math.min(schema.minLength ?? 0, 12);
	return fc.string({
		minLength,
		maxLength: Math.max(minLength, Math.min(schema.maxLength ?? 12, 12)),
	});
}

function numberFor(schema: Schema, integer: boolean): fc.Arbitrary<unknown> {
	const min =
		schema.minimum ??
		(schema.exclusiveMinimum === undefined
			? -50
			: schema.exclusiveMinimum + (integer ? 1 : 0.5));
	const max = Math.max(min, Math.min(schema.maximum ?? min + 1000, min + 1000));
	return integer
		? fc.integer({ min: Math.ceil(min), max: Math.floor(max) })
		: fc.double({ min, max, noNaN: true, noDefaultInfinity: true });
}

function valueFor(schema: Schema, depth: number): fc.Arbitrary<unknown> {
	if (schema.enum && schema.enum.length > 0) {
		return fc.constantFrom(...schema.enum);
	}
	if (Array.isArray(schema.type)) {
		return fc.oneof(
			...schema.type.map((type) => valueFor({ ...schema, type }, depth)),
		);
	}
	switch (schema.type) {
		case "string":
			return stringFor(schema);
		case "integer":
			return numberFor(schema, true);
		case "number":
			return numberFor(schema, false);
		case "boolean":
			return fc.boolean();
		case "array":
			return depth >= 3
				? fc.constant([])
				: fc.array(valueFor(schema.items ?? {}, depth + 1), { maxLength: 3 });
		case "object":
			return objectFor(schema, depth);
		default:
			return fc.oneof(fc.string({ maxLength: 6 }), fc.integer(), fc.boolean());
	}
}

function objectFor(schema: Schema, depth: number): fc.Arbitrary<unknown> {
	const properties = Object.entries(schema.properties ?? {});
	if (properties.length === 0) {
		const extra = schema.additionalProperties;
		return depth >= 3 || typeof extra !== "object"
			? fc.constant({})
			: fc.dictionary(
					fc.string({ minLength: 1, maxLength: 6 }),
					valueFor(extra, depth + 1),
					{ maxKeys: 3 },
				);
	}
	return fc.record(
		Object.fromEntries(
			properties.map(([key, child]) => [key, valueFor(child, depth + 1)]),
		),
		{
			requiredKeys: (schema.required ?? []).filter((key) =>
				properties.some(([name]) => name === key),
			),
		},
	);
}

const JUNK: unknown[] = [
	null,
	-1,
	0,
	3.5,
	"",
	"x",
	"2024-01-01T00:00:00Z",
	true,
	false,
	[],
	["a"],
	{},
	{ a: 1 },
	[[[]]],
];

/** Valid arguments for the schema, with an optional mutation that breaks them. */
function argsFor(schema: Schema): fc.Arbitrary<Record<string, unknown>> {
	return fc
		.record({
			base: valueFor({ ...schema, type: "object" }, 0),
			mutation: fc.constantFrom(
				"none",
				"none",
				"drop",
				"wrongType",
				"extraKey",
				"nullField",
			),
			which: fc.nat(1000),
			junk: fc.constantFrom(...JUNK),
		})
		.map(({ base, mutation, which, junk }) => {
			const args = { ...(base as Record<string, unknown>) };
			const keys = Object.keys(args);
			const required = (schema.required ?? []).filter((key) => key in args);
			const target = keys[which % (keys.length || 1)];
			if (mutation === "drop") {
				const victim = required[which % (required.length || 1)] ?? target;
				if (victim !== undefined) {
					delete args[victim];
				}
			} else if (mutation === "wrongType" && target !== undefined) {
				args[target] = junk;
			} else if (mutation === "nullField" && target !== undefined) {
				args[target] = null;
			} else if (mutation === "extraKey" || target === undefined) {
				args[`extra_${which}`] = junk;
			}
			return args;
		});
}

/** The SDK's element count: array elements plus object members, all levels. */
function countElements(value: unknown): number {
	let count = 0;
	const stack: unknown[] = [value];
	while (stack.length > 0) {
		const node = stack.pop();
		if (node === null || typeof node !== "object") {
			continue;
		}
		const children = Array.isArray(node)
			? node
			: Object.values(node as Record<string, unknown>);
		count += children.length;
		stack.push(...children);
	}
	return count;
}

/** Pad the arguments with one extra array so the payload lands near the budget. */
function padTo(
	args: Record<string, unknown>,
	delta: number,
): Record<string, unknown> {
	const room = INPUT_BUDGET + delta - countElements(args) - 1;
	return room < 0 ? args : { ...args, padding: Array(room).fill(0) };
}

describe("call_tool properties", () => {
	it("matches a direct call: result, structured content and upstream request", async () => {
		const entry = builtAt(1);
		assert.equal(entry.variant.name, "read-only");
		assert.ok(entry.fullTools.length > 100);

		const callArb = fc.constantFrom(...entry.fullTools).chain((tool) =>
			fc
				.tuple(
					argsFor(tool.inputSchema as Schema),
					// Padding is an undeclared argument, so a padded call under the
					// cap is refused. Most runs stay unpadded to reach upstream.
					fc.oneof(
						{ weight: 3, arbitrary: fc.constant(undefined) },
						{ weight: 1, arbitrary: fc.integer({ min: -2, max: 2 }) },
					),
				)
				.map(([args, delta]) => ({
					name: tool.name,
					args: delta === undefined ? args : padTo(args, delta),
				})),
		);

		let rejected = 0;
		let reachedUpstream = 0;
		await fc.assert(
			fc.asyncProperty(callArb, async ({ name, args }) => {
				fetchCalls = [];
				const direct = await invoke(entry.full, name, args);
				const directCalls = fetchCalls;
				fetchCalls = [];
				const dispatched = await invoke(entry.discover, "call_tool", {
					name,
					arguments: args,
				});
				const dispatchedCalls = fetchCalls;

				const label = `${name} ${JSON.stringify(args).slice(0, 300)}`;
				assert.deepEqual(dispatched, direct, label);
				assert.deepEqual(dispatchedCalls, directCalls, `${label} requests`);

				const result = resultOf(direct);
				const overBudget = countElements(args) > INPUT_BUDGET;
				assert.equal(
					result.isError === true &&
						/arguments contain more than the maximum/.test(textOf(result)),
					overBudget,
					`${label} budget decision`,
				);
				if (overBudget) {
					rejected += 1;
				}
				if (directCalls.length > 0) {
					reachedUpstream += 1;
				}
			}),
		);
		// The generator has to exercise both the cap and real upstream calls.
		assert.ok(rejected > 0, "no run went over the budget");
		assert.ok(
			reachedUpstream > 20,
			`only ${reachedUpstream} runs sent a request`,
		);
	});

	it("refuses every tool the filters removed, without any upstream request", async () => {
		await fc.assert(
			fc.asyncProperty(
				variantArb,
				fc.constantFrom(...allNames),
				fc.dictionary(fc.string({ maxLength: 6 }), fc.constantFrom(...JUNK), {
					maxKeys: 3,
				}),
				async (index, name, args) => {
					const entry = builtAt(index);
					fetchCalls = [];
					const outcome = await invoke(entry.discover, "call_tool", {
						name,
						arguments: args,
					});
					if (entry.allowed.has(name)) {
						return;
					}
					const result = resultOf(outcome);
					assert.equal(result.isError, true, name);
					assert.equal(textOf(result), `Tool ${name} not found`);
					assert.equal(fetchCalls.length, 0, `${name} reached upstream`);
				},
			),
		);

		// call_tool can't reach the discovery tools themselves either.
		for (const name of ["call_tool", "search_tools", "describe_tool"]) {
			const result = resultOf(
				await invoke(builtAt(0).discover, "call_tool", { name, arguments: {} }),
			);
			assert.equal(result.isError, true, name);
			assert.equal(textOf(result), `Tool ${name} not found`);
		}
	});
});

// ---------------------------------------------------------------------------
// summarizeDescription

const SUMMARY_PIECES = [
	". ",
	"! ",
	"? ",
	".",
	"e.g. ",
	"i.e. ",
	"etc. ",
	"vs. ",
	"v1.2. ",
	"  ",
	"\n",
	"\t",
	"\u{1F600}",
	"\u{1D4B3}",
	"é",
	"́",
	"\u{1F468}‍\u{1F469}‍\u{1F467}",
	"…",
	"snake_case ",
	"camelCase ",
];

const summaryTextArb = fc.oneof(
	{
		weight: 5,
		arbitrary: fc
			.array(
				fc.oneof(
					{
						weight: 3,
						arbitrary: fc.string({ unit: "grapheme-ascii", maxLength: 10 }),
					},
					{
						weight: 2,
						arbitrary: fc.string({ unit: "grapheme", maxLength: 6 }),
					},
					{ weight: 3, arbitrary: fc.constantFrom(...SUMMARY_PIECES) },
				),
				{ maxLength: 90 },
			)
			.map((parts) => parts.join(""))
			.filter((text) => !/\p{Cs}/u.test(text)),
	},
	{
		// Lengths right around the limit, built from multi-unit characters.
		weight: 3,
		arbitrary: fc
			.tuple(
				fc.integer({ min: SUMMARY_LIMIT - 3, max: SUMMARY_LIMIT + 3 }),
				fc.constantFrom("\u{1F600}", "\u{1D4B3}", "a", "é", "é"),
			)
			.map(([count, unit]) => unit.repeat(count)),
	},
);

// Words that are abbreviations in their own right would end the summary early.
const lowerWordArb = fc.stringMatching(/^[a-z]{1,8}$/);
const capitalWordArb = fc
	.stringMatching(/^[A-Z][a-z]{1,8}$/)
	.filter((word) => !/^(?:etc|vs)$/i.test(word));

describe("summarizeDescription properties", () => {
	it("stays within the limit in code points, well-formed, and is a prefix of the text", () => {
		fc.assert(
			fc.property(summaryTextArb, (text) => {
				const normalized = text.replace(/\s+/g, " ").trim();
				const summary = summarizeDescription(text);

				assert.ok(Array.from(summary).length <= SUMMARY_LIMIT);
				// With the u flag, \p{Cs} matches only an unpaired surrogate.
				assert.doesNotMatch(summary, /\p{Cs}/u);
				assert.equal(summary, summary.trim());
				assert.doesNotMatch(summary, /\s{2}|[\n\t]/);

				const exact = normalized.startsWith(summary);
				assert.ok(
					exact ||
						(summary.endsWith(ELLIPSIS) &&
							normalized.startsWith(summary.slice(0, -1))),
					"not a prefix",
				);
				if (!exact) {
					// The ellipsis marks a cut, and only a cut of a long sentence.
					assert.ok(Array.from(normalized).length > SUMMARY_LIMIT);
				}
				if (Array.from(normalized).length <= SUMMARY_LIMIT) {
					assert.ok(exact, "short text was altered");
				}
			}),
		);
	});

	it("never ends a sentence at e.g., i.e., etc. or vs.", () => {
		fc.assert(
			fc.property(
				lowerWordArb,
				fc.constantFrom(
					"e.g.",
					"i.e.",
					"etc.",
					"vs.",
					"E.g.",
					"I.E.",
					"Etc.",
					"VS.",
				),
				capitalWordArb,
				capitalWordArb,
				(lead, abbreviation, first, second) => {
					const summary = summarizeDescription(
						`${lead} ${abbreviation} ${first}. ${second} more text.`,
					);
					assert.equal(summary, `${lead} ${abbreviation} ${first}.`);
				},
			),
		);
	});

	it("ends at a period before a capital or an identifier, not before lowercase prose", () => {
		const identifierArb = fc.constantFrom(
			"reset_usage",
			"blockInlineConfig",
			"allow_all_models",
			"workspaceId",
		);
		fc.assert(
			fc.property(
				capitalWordArb,
				capitalWordArb,
				identifierArb,
				lowerWordArb,
				(lead, next, name, tail) => {
					assert.equal(
						summarizeDescription(`${lead}. ${next} ${tail}.`),
						`${lead}.`,
					);
					assert.equal(
						summarizeDescription(`${lead}. ${name} ${tail}.`),
						`${lead}.`,
					);
					assert.equal(
						summarizeDescription(`${lead}. ${tail} ${tail}.`),
						`${lead}. ${tail} ${tail}.`,
					);
				},
			),
		);
	});

	it("cuts the real catalog on word boundaries and never past the limit", () => {
		for (const tool of builtAt(0).registry.tools.values()) {
			const summary = summarizeDescription(tool.description);
			const normalized = tool.description.replace(/\s+/g, " ").trim();
			assert.ok(Array.from(summary).length <= SUMMARY_LIMIT, tool.name);
			assert.doesNotMatch(summary, /\p{Cs}/u, tool.name);
			if (summary.endsWith(ELLIPSIS)) {
				const kept = summary.slice(0, -1);
				assert.ok(normalized.startsWith(kept), tool.name);
				assert.match(normalized.slice(kept.length), /^(?:\s|$)/, tool.name);
			}
		}
	});
});
