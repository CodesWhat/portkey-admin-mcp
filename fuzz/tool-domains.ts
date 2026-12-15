import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	parseConfiguredToolDomains,
	resolveToolDomains,
} from "../src/lib/mcp-server.js";
import {
	isToolDomain,
	TOOL_DOMAIN_NAMES,
	type ToolDomain,
} from "../src/tools/index.js";

// Coverage-guided fuzz target for tool-domain selection in
// src/lib/mcp-server.ts: parseConfiguredToolDomains (the PORTKEY_TOOL_DOMAINS
// and MCP_TOOL_DOMAINS allowlist) and resolveToolDomains (what an HTTP
// ?tools= request may narrow it to; http-app.ts splits and lower-cases the
// query the same way, then calls resolveToolDomains). The input is built from
// real domain names, case changes, commas, padding and junk entries, or is raw
// text. The server allowlist is the security boundary: a request must never
// get a domain the operator did not allow.
//
// Invariants:
//   - parseConfiguredToolDomains returns undefined for an unset or empty
//     value, and otherwise either a list or an Error. Never another throw.
//   - A list holds only known domains, with no repeats, in registry order, and
//     is exactly the set of entries named (trimmed, any case, empty entries
//     dropped). A value with no entries, or any unknown entry, throws an Error
//     that says so.
//   - resolveToolDomains with no allowlist returns the request, normalised, or
//     undefined for no request; with an allowlist and no request it returns
//     the allowlist.
//   - With an allowlist, the result is never wider than the allowlist, and a
//     request that names a domain outside it throws the "not allowed" Error.
//   - PORTKEY_TOOL_DOMAINS wins over MCP_TOOL_DOMAINS unless it is blank.

const NAMES: readonly string[] = TOOL_DOMAIN_NAMES;

const JUNK = [
	"",
	" ",
	"all",
	"*",
	"prompts;",
	"__proto__",
	"constructor",
	"toString",
	"hasOwnProperty",
	"prompts analytics",
	"prompt",
	"analytics\n",
	"ANALYTICS",
	// Fullwidth P, which does not fold to ASCII.
	`${String.fromCharCode(0xff30)}rompts`,
	// Kelvin sign, lower-cases to k.
	String.fromCharCode(0x212a),
	`keys${String.fromCharCode(0)}`,
];

// Characters that are safe to put in an environment variable value.
const SEPARATORS = [",", ", ", " ,", ",,", "\t,", ",\n", ";", "|"];

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

function randomCase(word: string, input: FuzzedDataProvider): string {
	let out = "";
	for (const char of word) {
		out += input.consumeBoolean() ? char.toUpperCase() : char;
	}
	return out;
}

function listValue(input: FuzzedDataProvider): string {
	const count = input.consumeIntegralInRange(0, 8);
	let out = input.consumeBoolean() ? " " : "";
	for (let i = 0; i < count; i++) {
		const entry = input.consumeIntegralInRange(0, 4);
		if (entry === 0) {
			out += pick(JUNK, input);
		} else {
			out += randomCase(pick(NAMES, input), input);
		}
		out += pick(SEPARATORS, input);
	}
	return out;
}

// Environment values cannot hold a NUL and keep their identity.
function envSafe(value: string): string {
	return value.split(String.fromCharCode(0)).join("");
}

function refEntries(raw: string): string[] {
	return raw
		.split(",")
		.map((entry) => entry.replace(/^\s+|\s+$/g, "").toLowerCase())
		.filter((entry) => entry.length > 0);
}

function outcome<T>(call: () => T): { value: T } | { error: unknown } {
	try {
		return { value: call() };
	} catch (error) {
		return { error };
	}
}

function assertCanonical(list: readonly ToolDomain[]): void {
	assert.equal(new Set(list).size, list.length, "repeated domain");
	for (const domain of list) {
		assert.ok(isToolDomain(domain), `unknown domain in result: ${domain}`);
	}
	const order = list.map((domain) => NAMES.indexOf(domain));
	assert.deepEqual(
		order,
		[...order].sort((a, b) => a - b),
		"result is not in registry order",
	);
}

function checkConfigured(raw: string | undefined): ToolDomain[] | undefined {
	const result = outcome(() => parseConfiguredToolDomains(raw));
	if (raw === undefined || raw === "") {
		assert.ok("value" in result, "threw on an empty value");
		assert.equal(result.value, undefined);
		return undefined;
	}
	const entries = refEntries(raw);
	const unknown = entries.filter((entry) => !NAMES.includes(entry));
	if (entries.length === 0) {
		assert.ok("error" in result, "accepted a value with no entries");
		assert.ok(result.error instanceof Error);
		assert.match(result.error.message, /^Invalid PORTKEY_TOOL_DOMAINS value/);
		return undefined;
	}
	if (unknown.length > 0) {
		assert.ok("error" in result, `accepted unknown ${unknown.join(",")}`);
		assert.ok(result.error instanceof Error);
		assert.match(result.error.message, /^Unknown tool domains/);
		return undefined;
	}
	assert.ok("value" in result, `rejected ${JSON.stringify(raw)}`);
	const list = result.value;
	assert.ok(list !== undefined && list.length > 0);
	assertCanonical(list);
	assert.deepEqual(
		[...list].sort(),
		[...new Set(entries)].sort(),
		"result is not the set of named domains",
	);
	return list;
}

function checkResolve(
	allowRaw: string | undefined,
	mcpRaw: string | undefined,
	requested: ToolDomain[] | undefined,
): void {
	delete process.env.PORTKEY_TOOL_DOMAINS;
	delete process.env.MCP_TOOL_DOMAINS;
	if (allowRaw !== undefined) process.env.PORTKEY_TOOL_DOMAINS = allowRaw;
	if (mcpRaw !== undefined) process.env.MCP_TOOL_DOMAINS = mcpRaw;
	const effective =
		process.env.PORTKEY_TOOL_DOMAINS?.trim() ||
		process.env.MCP_TOOL_DOMAINS?.trim();

	const resolved = outcome(() => resolveToolDomains(requested));
	if (effective) {
		const allow = outcome(() => parseConfiguredToolDomains(effective));
		if ("error" in allow) {
			// A bad allowlist stops every request, whatever it asks for.
			assert.ok("error" in resolved, "a bad allowlist let a request through");
			assert.ok(resolved.error instanceof Error);
			return;
		}
		const allowed = allow.value ?? [];
		if (requested === undefined) {
			assert.ok("value" in resolved);
			assert.deepEqual(resolved.value, allowed);
			return;
		}
		const outside = requested.filter((domain) => !allowed.includes(domain));
		if (outside.length > 0) {
			assert.ok(
				"error" in resolved,
				`let ${outside.join(",")} past the allowlist`,
			);
			assert.ok(resolved.error instanceof Error);
			assert.match(
				resolved.error.message,
				/^Requested tool domains are not allowed by PORTKEY_TOOL_DOMAINS: /,
			);
			return;
		}
		assert.ok("value" in resolved, "rejected a request inside the allowlist");
		const list = resolved.value ?? [];
		assertCanonical(list);
		for (const domain of list) {
			assert.ok(allowed.includes(domain), `${domain} is outside the allowlist`);
		}
		assert.deepEqual([...list].sort(), [...new Set(requested)].sort());
		return;
	}
	assert.ok("value" in resolved, "threw with no allowlist");
	if (requested === undefined) {
		assert.equal(resolved.value, undefined);
		return;
	}
	assertCanonical(resolved.value ?? []);
	assert.deepEqual(
		[...(resolved.value ?? [])].sort(),
		[...new Set(requested)].sort(),
	);
}

function requestedDomains(input: FuzzedDataProvider): ToolDomain[] | undefined {
	if (input.consumeIntegralInRange(0, 5) === 0) return undefined;
	const count = input.consumeIntegralInRange(0, 6);
	const out: ToolDomain[] = [];
	for (let i = 0; i < count; i++) {
		out.push(pick(TOOL_DOMAIN_NAMES, input));
	}
	return out;
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	// Known-good values, so a parser that rejected everything cannot pass.
	delete process.env.PORTKEY_TOOL_DOMAINS;
	delete process.env.MCP_TOOL_DOMAINS;
	assert.deepEqual(parseConfiguredToolDomains(" Prompts , analytics,prompts"), [
		"prompts",
		"analytics",
	]);
	assert.equal(parseConfiguredToolDomains(""), undefined);
	assert.throws(
		() => parseConfiguredToolDomains("nope"),
		/Unknown tool domains/,
	);
	assert.throws(() => parseConfiguredToolDomains(" , "), /Invalid/);

	const mode = input.consumeIntegralInRange(0, 3);
	if (mode === 0) {
		checkConfigured(listValue(input));
	} else if (mode === 1) {
		checkConfigured(input.consumeRemainingAsString());
	} else {
		const allow = input.consumeBoolean()
			? envSafe(listValue(input))
			: undefined;
		const mcp = input.consumeBoolean() ? envSafe(listValue(input)) : undefined;
		const requested = requestedDomains(input);
		if (mode === 2) {
			checkResolve(allow, mcp, requested);
		} else {
			// An allowlist of real names only, so the requests are the interesting part.
			const names = [...new Set(requestedDomains(input) ?? [])];
			checkResolve(names.join(","), undefined, requested);
		}
	}
	delete process.env.PORTKEY_TOOL_DOMAINS;
	delete process.env.MCP_TOOL_DOMAINS;
}
