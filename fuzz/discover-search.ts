import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	type DiscoverableTool,
	searchTools,
	summarizeDescription,
	type ToolRegistry,
} from "../src/tools/discover.js";
import type { ToolDomain } from "../src/tools/index.js";

// Coverage-guided fuzz target for discover mode's search_tools in
// src/tools/discover.ts: the query tokenizer and scorer in searchTools and the
// summary cutter summarizeDescription. The query is built from words that hit
// the fixture tools, separators, case tricks and non-ASCII letters, or is raw
// text; the cutter gets descriptions made of sentence ends, abbreviations,
// identifiers, whitespace runs and very long words. Both run over long inputs,
// so a regex that backtracks without end shows up as a Jazzer.js timeout.
//
// Invariants:
//   - Nothing throws, whatever the query, limit or description.
//   - A result lists only registered, enabled tools, once each, with the
//     title, domain and read-only flag the registry holds, at most `limit` of
//     them and never more than `total`.
//   - A tool matches when every query token (a run of Unicode letters and
//     numbers, lower-cased) is a substring of its name, title, domain or
//     description. `total` is the number of such tools, and the returned list
//     is the first `limit` of them, best score first, ties by name. A query
//     with no token matches nothing.
//   - The same input gives the same output, and shuffling the registry's
//     insertion order changes nothing.
//   - A summary is at most 160 code points, has no line break, no padding and
//     no doubled whitespace, and is a prefix of the whitespace-collapsed
//     description, plus a single ellipsis when it was cut. A summary with no
//     ellipsis is a whole sentence: nothing follows it, or a space does.
//
// Non-ASCII text is built from code points, so the source stays plain ASCII.

const MAX_SUMMARY_LENGTH = 160;
const ELLIPSIS = String.fromCodePoint(0x2026);

function u(...codes: number[]): string {
	return String.fromCodePoint(...codes);
}

const UNICODE_NAME = `${u(0xdc)}n${u(0xef)}code_t${u(0xf8, 0xf8)}l`;
const JAPANESE = u(0x65e5, 0x672c, 0x8a9e);
const JAPANESE_TITLE = `${JAPANESE} ${u(0x306e, 0x30c4, 0x30fc, 0x30eb)}`;
const GRINNING = u(0x1f600);
const DZ_TITLECASE = u(0x1c5);

interface Fixture {
	name: string;
	domain: string;
	title: string;
	description: string;
	readOnly: boolean;
	enabled: boolean;
}

const FIXTURES: readonly Fixture[] = [
	{
		name: "list_rate_limits",
		domain: "limits",
		title: "List rate limits",
		description:
			"List rate limits in a workspace. Use page_size to page. Needs the limits scope.",
		readOnly: true,
		enabled: true,
	},
	{
		name: "create_rate_limit",
		domain: "limits",
		title: "Create rate limit",
		description: "Create a rate limit, e.g. 100 requests per minute. Writes.",
		readOnly: false,
		enabled: true,
	},
	{
		name: "get_config",
		domain: "configs",
		title: "Get config",
		description: "Fetch one gateway config by slug.",
		readOnly: true,
		enabled: true,
	},
	{
		name: "delete_config",
		domain: "configs",
		title: "Delete config",
		description: "Delete a gateway config. This cannot be undone.",
		readOnly: false,
		enabled: true,
	},
	{
		name: "list_prompts",
		domain: "prompts",
		title: "Prompts",
		description: "",
		readOnly: true,
		enabled: true,
	},
	{
		name: "render_prompt",
		domain: "prompts",
		title: "Render a prompt",
		description:
			"Render a prompt template with variables. Pass reset_usage only when told to. i.e. never by default",
		readOnly: true,
		enabled: true,
	},
	{
		name: "get_cost_analytics",
		domain: "analytics",
		title: "Cost analytics",
		description: `Cost over time, grouped by model. ${"Very long text ".repeat(30)}`,
		readOnly: true,
		enabled: true,
	},
	{
		name: UNICODE_NAME,
		domain: "audit",
		title: JAPANESE_TITLE,
		description: `Unicode ${GRINNING} text with digits 12345 and ${DZ_TITLECASE} letters.`,
		readOnly: true,
		enabled: true,
	},
	{
		name: "hidden_disabled_tool",
		domain: "keys",
		title: "Disabled rate tool",
		description: "A disabled tool that mentions rate limits and configs.",
		readOnly: true,
		enabled: false,
	},
];

const WORDS = [
	"rate",
	"limit",
	"limits",
	"RATE",
	"config",
	"configs",
	"prompt",
	"cost",
	"analytics",
	"list",
	"get",
	"delete",
	"create",
	"hidden",
	"disabled",
	"unicode",
	`${u(0xfc)}n${u(0xef)}`,
	`${u(0xdc)}N${u(0xcf)}`,
	JAPANESE,
	"12345",
	"workspace",
	"_",
	"reset_usage",
	u(0x130),
	DZ_TITLECASE,
	u(0xdf),
	"SS",
	"a",
	u(0xe9),
	GRINNING,
];
const SEPARATORS = [
	" ",
	"  ",
	"-",
	"_",
	",",
	"/",
	"\t",
	"\n",
	".",
	"%",
	"'",
	'"',
	String.fromCharCode(0xa0),
	String.fromCharCode(0x2028),
	"",
];

const SENTENCE_PIECES = [
	"Lists things.",
	"Lists things. ",
	"Use e.g. this",
	" i.e. that",
	" etc. and so on",
	" vs. the rest",
	"Done! ",
	"Really? ",
	"Set reset_usage when needed",
	"Call blockInlineConfig. ",
	" The next one.",
	" the lower case one.",
	"...",
	"\n",
	"\t  ",
	"   ",
	"x".repeat(170),
	"word ".repeat(40),
	JAPANESE,
	GRINNING,
	String.fromCharCode(0xd800),
	u(0xe9),
	". ",
	"? ",
	"(",
	")",
	"e.g.",
	"E.G.",
	"A",
];

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

function buildRegistry(order: readonly Fixture[]): ToolRegistry {
	const tools = new Map<string, DiscoverableTool>();
	for (const fixture of order) {
		tools.set(fixture.name, {
			name: fixture.name,
			domain: fixture.domain as ToolDomain,
			title: fixture.title,
			description: fixture.description,
			annotations: {},
			readOnly: fixture.readOnly,
			tool: { enabled: fixture.enabled } as unknown as DiscoverableTool["tool"],
		});
	}
	return { tools } as unknown as ToolRegistry;
}

const REGISTRY = buildRegistry(FIXTURES);
const REVERSED = buildRegistry([...FIXTURES].reverse());

function query(input: FuzzedDataProvider): string {
	const mode = input.consumeIntegralInRange(0, 3);
	if (mode === 0) return input.consumeRemainingAsString();
	const count = input.consumeIntegralInRange(0, 8);
	let out = pick(SEPARATORS, input);
	for (let i = 0; i < count; i++) {
		out += pick(WORDS, input) + pick(SEPARATORS, input);
	}
	if (mode === 3) {
		out = out.repeat(input.consumeIntegralInRange(1, 40));
	}
	return out;
}

function description(input: FuzzedDataProvider): string {
	if (input.consumeIntegralInRange(0, 3) === 0) {
		return input.consumeRemainingAsString();
	}
	const count = input.consumeIntegralInRange(0, 10);
	let out = "";
	for (let i = 0; i < count; i++) {
		out += pick(SENTENCE_PIECES, input);
	}
	return out;
}

function tokens(text: string): string[] {
	return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

// The 8/4/2/1 weights are the same ones searchTools uses, on purpose. This
// oracle catches a regression in the scoring code, not a bad design choice.
function oracleScore(fixture: Fixture, queryTokens: string[]): number {
	let total = 0;
	for (const token of queryTokens) {
		const score =
			(fixture.name.toLowerCase().includes(token) ? 8 : 0) +
			(fixture.title.toLowerCase().includes(token) ? 4 : 0) +
			(fixture.domain.toLowerCase().includes(token) ? 2 : 0) +
			(fixture.description.toLowerCase().includes(token) ? 1 : 0);
		if (score === 0) return 0;
		total += score;
	}
	return total;
}

function checkSearch(text: string, limit: number): void {
	const result = searchTools(REGISTRY, text, limit);

	const queryTokens = tokens(text);
	const expected =
		queryTokens.length === 0
			? []
			: FIXTURES.filter((fixture) => fixture.enabled)
					.map((fixture) => ({
						fixture,
						score: oracleScore(fixture, queryTokens),
					}))
					.filter(({ score }) => score > 0)
					.sort(
						(a, b) =>
							b.score - a.score ||
							(a.fixture.name < b.fixture.name
								? -1
								: a.fixture.name > b.fixture.name
									? 1
									: 0),
					);

	assert.equal(result.total, expected.length, "total is not the match count");
	assert.deepEqual(
		result.tools.map((tool) => tool.name),
		expected.slice(0, limit).map(({ fixture }) => fixture.name),
		`wrong results for ${JSON.stringify(text)}`,
	);
	assert.ok(
		result.tools.length <= limit && result.tools.length <= result.total,
	);

	const seen = new Set<string>();
	for (const tool of result.tools) {
		assert.ok(!seen.has(tool.name), "repeated tool");
		seen.add(tool.name);
		const fixture = FIXTURES.find((candidate) => candidate.name === tool.name);
		assert.ok(fixture?.enabled, `unregistered or disabled tool ${tool.name}`);
		assert.equal(tool.title, fixture.title);
		assert.equal(tool.domain, fixture.domain);
		assert.equal(tool.readOnly, fixture.readOnly);
		assertSummary(fixture.description, tool.summary);
	}

	assert.deepEqual(
		searchTools(REGISTRY, text, limit),
		result,
		"not deterministic",
	);
	assert.deepEqual(
		searchTools(REVERSED, text, limit),
		result,
		"registry order changed the result",
	);
}

function assertSummary(source: string, summary: string): void {
	assert.ok(
		Array.from(summary).length <= MAX_SUMMARY_LENGTH,
		`summary is ${Array.from(summary).length} code points`,
	);
	assert.ok(!/[\r\n]/.test(summary), "summary has a line break");
	for (const code of [0x2028, 0x2029]) {
		assert.ok(
			!summary.includes(String.fromCharCode(code)),
			"summary has a separator",
		);
	}
	assert.equal(summary, summary.trim(), "summary is padded");
	assert.ok(!/\s{2}/.test(summary), "summary has doubled whitespace");

	const collapsed = source.replace(/\s+/g, " ").trim();
	if (summary.endsWith(ELLIPSIS)) {
		const head = summary.slice(0, -1).trimEnd();
		assert.ok(
			collapsed.startsWith(head),
			`cut summary is not a prefix of the description: ${JSON.stringify(summary)}`,
		);
	} else {
		assert.ok(
			collapsed.startsWith(summary),
			`summary is not a prefix of the description: ${JSON.stringify(summary)}`,
		);
		const rest = collapsed.slice(summary.length);
		assert.ok(
			rest === "" || rest.startsWith(" "),
			`summary stops mid-word: ${JSON.stringify(summary)}`,
		);
	}
}

function checkSummary(text: string): void {
	const summary = summarizeDescription(text);
	assertSummary(text, summary);
	assert.equal(summarizeDescription(text), summary, "not deterministic");
	if (text.trim() === "") {
		assert.equal(summary, "");
	}
}

// Known-good searches, so a harness that found nothing cannot pass.
const KNOWN_GOOD: readonly [string, string][] = [
	["rate limit", "list_rate_limits"],
	["Config-GET", "get_config"],
	["cost/analytics", "get_cost_analytics"],
	[JAPANESE, UNICODE_NAME],
];

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const [goodQuery, goodName] = pick(KNOWN_GOOD, input);
	const good = searchTools(REGISTRY, goodQuery, 50);
	assert.ok(
		good.tools.some((tool) => tool.name === goodName),
		`${goodQuery} did not find ${goodName}`,
	);
	assert.ok(
		!good.tools.some((tool) => tool.name === "hidden_disabled_tool"),
		"found a disabled tool",
	);
	assert.equal(
		summarizeDescription("Fetch one gateway config by slug. More text."),
		"Fetch one gateway config by slug.",
	);

	const mode = input.consumeIntegralInRange(0, 2);
	if (mode === 0) {
		checkSearch(query(input), input.consumeIntegralInRange(0, 60));
	} else if (mode === 1) {
		checkSummary(description(input));
	} else {
		// A long single-character or single-piece run, where a quadratic or
		// exponential match shows up as a stall.
		const unit = pick(SENTENCE_PIECES, input);
		checkSummary(unit.repeat(input.consumeIntegralInRange(0, 400)));
		checkSearch(
			pick(WORDS, input).repeat(input.consumeIntegralInRange(0, 300)),
			input.consumeIntegralInRange(1, 50),
		);
	}
}
