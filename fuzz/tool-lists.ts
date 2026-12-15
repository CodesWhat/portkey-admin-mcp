import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import type { McpServer } from "@modelcontextprotocol/server";
import {
	parseToolAllowlist,
	parseToolExcludelist,
	resolveToolNameFilter,
} from "../src/lib/mcp-server.js";
import type { PortkeyService } from "../src/services/index.js";
import {
	getToolCatalog,
	type RegisterAllToolsOptions,
	registerAllTools,
} from "../src/tools/index.js";

// Coverage-guided fuzz target for the tool name lists: parseToolAllowlist and
// parseToolExcludelist in src/lib/mcp-server.ts (PORTKEY_TOOLS and
// PORTKEY_TOOLS_EXCLUDE), the startup check in resolveToolNameFilter that
// reads both from the environment and rejects a name that is not in the
// catalog, and the registration filter in registerAllTools they feed. The
// input is a list built from real tool names (read from getToolCatalog), case
// variants, near misses (a dash for an underscore, a letter cut or added, a
// zero-width space, a space inside the name), names joined by a space or a
// newline instead of a comma, wildcards, empty entries, duplicates and
// whitespace of every kind around the entries, joined with commas and other
// separators; or it is raw text.
//
// Invariants:
//   - Both parsers give the same answer as an independent reference: split on
//     commas, trim (ECMAScript whitespace), drop empty entries, keep the first
//     of each repeat in order. A list with no names left is undefined, never
//     an empty array. No entry holds a comma or edge whitespace, none repeats,
//     and each one is a piece of the input.
//   - The result is stable: parsing it again after joining gives it back, and
//     shuffling the entries changes the set of names by nothing.
//   - resolveToolNameFilter fails closed. A list with any entry that is not
//     exactly a catalog name (a case variant, a near miss, two names with a
//     space or a newline between them, a wildcard) throws the "Unknown tool
//     names" Error naming exactly those entries under the variable they came
//     from, in each list's order. A list of known names passes, and what it
//     returns holds only catalog names, as the parsed lists.
//   - A list of every catalog name, in any order and with any padding, passes
//     and comes back as the whole catalog.
//   - Registration follows the lists: exactly the catalog names in the
//     allowlist (all of them when there is none) and not in the excludelist,
//     whatever order the allowlist is in.
//
// Not asserted: the order of the returned array beyond "first occurrence",
// which the parsers document only as "repeats collapsed", and that a space or
// newline splits a list. They don't. The documented separator is the comma, so
// "a b" is one unknown name and fails closed, which is what the target checks.
//
// Non-ASCII whitespace is built from character codes, so the source stays plain
// ASCII.

const CATALOG = getToolCatalog();
const NAMES: readonly string[] = [...CATALOG.keys()].sort();

function stub(options: RegisterAllToolsOptions): Set<string> {
	const names = new Set<string>();
	registerAllTools(
		{
			registerTool: (name: string) => {
				names.add(name);
				return undefined;
			},
		} as unknown as McpServer,
		{} as PortkeyService,
		options,
	);
	return names;
}

assert.ok(NAMES.length > 100, "the catalog is too small");
assert.deepEqual(
	[...stub({})].sort(),
	NAMES,
	"the catalog and a full registration disagree",
);

function u(...codes: number[]): string {
	return String.fromCharCode(...codes);
}

// ECMAScript WhiteSpace and LineTerminator, which is what String.trim strips.
const WHITESPACE: ReadonlySet<string> = new Set(
	[
		0x09,
		0x0a,
		0x0b,
		0x0c,
		0x0d,
		0x20,
		0xa0,
		0x1680,
		0x2028,
		0x2029,
		0x202f,
		0x205f,
		0x3000,
		0xfeff,
		...Array.from({ length: 11 }, (_, i) => 0x2000 + i),
	].map((code) => String.fromCharCode(code)),
);

function trimEdges(text: string): string {
	let start = 0;
	let end = text.length;
	while (start < end && WHITESPACE.has(text.charAt(start))) start++;
	while (end > start && WHITESPACE.has(text.charAt(end - 1))) end--;
	return text.slice(start, end);
}

const PADS = [
	"",
	"",
	" ",
	"  ",
	"\t",
	"\n",
	"\r\n",
	"\v",
	"\f",
	u(0xa0),
	u(0x2003),
	u(0x2028),
	u(0x3000),
	u(0xfeff),
];

const SEPARATORS = [
	",",
	",",
	", ",
	" ,",
	" , ",
	",\n",
	",,",
	"\n",
	" ",
	"\t",
	";",
	"|",
	",\t",
];

const JUNK = [
	"*",
	"all",
	"list_*",
	"get_log;",
	"__proto__",
	"constructor",
	".",
];

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

function nearMiss(name: string, input: FuzzedDataProvider): string {
	switch (input.consumeIntegralInRange(0, 9)) {
		case 0:
			return name.toUpperCase();
		case 1:
			return name.charAt(0).toUpperCase() + name.slice(1);
		case 2:
			return name.replace(/_/g, "-");
		case 3:
			return name.slice(0, -1);
		case 4:
			return `${name}s`;
		case 5:
			return `${name}_`;
		case 6:
			return `_${name}`;
		case 7: {
			const at = input.consumeIntegralInRange(1, name.length - 1);
			return `${name.slice(0, at)} ${name.slice(at)}`;
		}
		case 8:
			return name + u(0x200b);
		default:
			return name.replace("_", "");
	}
}

function entry(input: FuzzedDataProvider, made: readonly string[]): string {
	switch (input.consumeIntegralInRange(0, 9)) {
		case 0:
		case 1:
		case 2:
		case 3:
			return pick(NAMES, input);
		case 4:
			return nearMiss(pick(NAMES, input), input);
		case 5:
			return "";
		case 6:
			return made.length > 0 ? pick(made, input) : pick(NAMES, input);
		case 7:
			// Two real names with no comma, which is one unknown name.
			return `${pick(NAMES, input)}${pick([" ", "\n", "\t", "  "], input)}${pick(NAMES, input)}`;
		case 8:
			return pick(JUNK, input);
		default:
			return input.consumeString(input.consumeIntegralInRange(0, 12));
	}
}

function listText(input: FuzzedDataProvider): string {
	if (input.consumeIntegralInRange(0, 9) === 0) {
		return input.consumeString(input.consumeIntegralInRange(0, 80));
	}
	const count = input.consumeIntegralInRange(0, 10);
	const made: string[] = [];
	let out = pick(PADS, input);
	for (let i = 0; i < count; i++) {
		const item = entry(input, made);
		made.push(item);
		out += `${pick(PADS, input)}${item}${pick(PADS, input)}`;
		if (i < count - 1) out += pick(SEPARATORS, input);
	}
	return out + pick(PADS, input);
}

// Environment values cannot hold a NUL and keep their identity.
function envSafe(value: string): string {
	return value.split(u(0)).join("");
}

// The documented rules written again: split on commas, trim, drop empties,
// keep the first of each repeat.
function reference(raw: string): string[] | undefined {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const piece of raw.split(",")) {
		const name = trimEdges(piece);
		if (name.length > 0 && !seen.has(name)) {
			seen.add(name);
			out.push(name);
		}
	}
	return out.length > 0 ? out : undefined;
}

function shuffled<T>(list: readonly T[], input: FuzzedDataProvider): T[] {
	const out = [...list];
	for (let i = out.length - 1; i > 0; i--) {
		const j = input.consumeIntegralInRange(0, i);
		[out[i], out[j]] = [out[j] as T, out[i] as T];
	}
	return out;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((name) => b.includes(name));
}

function checkParse(raw: string, input: FuzzedDataProvider): void {
	const expected = reference(raw);
	const allow = parseToolAllowlist(raw);
	const exclude = parseToolExcludelist(raw);
	assert.deepStrictEqual(allow, expected, "allowlist differs from the rules");
	assert.deepStrictEqual(exclude, expected, "excludelist differs from allow");
	if (allow === undefined) return;

	assert.equal(new Set(allow).size, allow.length, "a name repeats");
	for (const name of allow) {
		assert.ok(name.length > 0, "an empty name");
		assert.ok(!name.includes(","), "a comma is inside a name");
		assert.equal(trimEdges(name), name, "edge whitespace");
		assert.ok(raw.includes(name), "a name is not in the input");
	}
	assert.deepStrictEqual(parseToolAllowlist(allow.join(",")), allow);
	const reordered = parseToolAllowlist(shuffled(allow, input).join(" , "));
	assert.ok(
		reordered !== undefined && sameSet(reordered, allow),
		"shuffling changed the names",
	);
}

function setEnv(allow: string | undefined, exclude: string | undefined): void {
	for (const [name, value] of [
		["PORTKEY_TOOLS", allow],
		["PORTKEY_TOOLS_EXCLUDE", exclude],
	] as const) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = envSafe(value);
	}
}

interface Resolved {
	allowTools?: string[];
	excludeTools?: string[];
}

function outcome(): { value: Resolved } | { error: unknown } {
	try {
		return { value: resolveToolNameFilter() };
	} catch (error) {
		return { error };
	}
}

// Resolves the two lists as the server does at startup and returns what it
// accepted, or undefined when it rejected them.
function checkResolve(
	allowRaw: string | undefined,
	excludeRaw: string | undefined,
): Resolved | undefined {
	setEnv(allowRaw, excludeRaw);
	// The environment can change a value it stores, so the reference reads back.
	const allow = reference(process.env.PORTKEY_TOOLS ?? "");
	const exclude = reference(process.env.PORTKEY_TOOLS_EXCLUDE ?? "");
	const problems: string[] = [];
	for (const [variable, names] of [
		["PORTKEY_TOOLS", allow],
		["PORTKEY_TOOLS_EXCLUDE", exclude],
	] as const) {
		const unknown = (names ?? []).filter((name) => !CATALOG.has(name));
		if (unknown.length > 0) problems.push(`${variable}: ${unknown.join(", ")}`);
	}

	const result = outcome();
	if (problems.length > 0) {
		assert.ok("error" in result, `accepted unknown names: ${problems}`);
		assert.ok(result.error instanceof Error);
		assert.equal(
			result.error.message,
			`Unknown tool names in ${problems.join("; ")}. Names must match a tool exactly`,
		);
		return undefined;
	}
	assert.ok(
		"value" in result,
		`rejected known names: ${"error" in result ? String(result.error) : ""}`,
	);
	assert.deepStrictEqual(result.value, {
		...(allow ? { allowTools: allow } : {}),
		...(exclude ? { excludeTools: exclude } : {}),
	});
	for (const name of [
		...(result.value.allowTools ?? []),
		...(result.value.excludeTools ?? []),
	]) {
		assert.ok(CATALOG.has(name), `${name} is not in the catalog`);
	}
	return result.value;
}

function checkRegistration(
	resolved: Resolved,
	input: FuzzedDataProvider,
): void {
	const allow = resolved.allowTools;
	const exclude = resolved.excludeTools ?? [];
	const expected = NAMES.filter(
		(name) => (!allow || allow.includes(name)) && !exclude.includes(name),
	);
	const registered = stub({
		allowTools: allow,
		excludeTools: resolved.excludeTools,
	});
	assert.deepStrictEqual([...registered].sort(), expected);
	if (allow) {
		const again = stub({
			allowTools: shuffled(allow, input),
			excludeTools: resolved.excludeTools,
		});
		assert.deepStrictEqual([...again].sort(), expected, "order mattered");
	}
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const allowRaw =
		input.consumeIntegralInRange(0, 7) === 0 ? undefined : listText(input);
	const excludeRaw =
		input.consumeIntegralInRange(0, 7) === 0 ? undefined : listText(input);

	checkParse(allowRaw ?? "", input);
	checkParse(excludeRaw ?? "", input);
	const resolved = checkResolve(allowRaw, excludeRaw);
	if (resolved !== undefined && input.consumeIntegralInRange(0, 7) === 0) {
		checkRegistration(resolved, input);
	}

	// Every catalog name, in a random order with random padding, is accepted
	// and is the whole catalog. A random part of it plus a name that is not in
	// it is refused.
	if (input.consumeIntegralInRange(0, 3) === 0) {
		const names = shuffled(NAMES, input);
		const padded = names
			.map((name) => `${pick(PADS, input)}${name}${pick(PADS, input)}`)
			.join(pick([",", ", ", " ,\n", ",,"], input));
		const all = checkResolve(padded, undefined);
		assert.ok(all?.allowTools !== undefined, "the full catalog was refused");
		assert.ok(sameSet(all.allowTools, NAMES), "the full catalog changed");
		if (input.consumeIntegralInRange(0, 7) === 0) checkRegistration(all, input);

		const part = names.slice(0, input.consumeIntegralInRange(0, names.length));
		const odd = nearMiss(pick(NAMES, input), input);
		if (!CATALOG.has(odd)) {
			assert.equal(
				checkResolve([...part, odd].join(","), undefined),
				undefined,
				"a list with an unknown name was accepted",
			);
		}
	}
}
