import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import fc from "fast-check";
import { z } from "zod";
import {
	type CreateMcpServerOptions,
	createMcpServer,
} from "../src/lib/mcp-server.js";
import {
	RUNBOOKS,
	type RunbookDefinition,
	TIME_RANGE_MAX_LENGTH,
} from "../src/lib/runbook-prompts.js";
import { TOOL_DOMAIN_NAMES, type ToolDomain } from "../src/tools/index.js";

// Property-based tests for the runbook prompts. The example tests in
// prompts-runbooks.test.ts pin a handful of inputs. These generate them:
//
// - the argument validators accept exactly what a plain reference predicate
//   accepts, over unicode, every line and paragraph separator, controls, bidi
//   and invisible format characters, lone surrogates and lengths on both sides
//   of each cap;
// - an accepted argument never adds a line to the rendered prompt and appears
//   verbatim exactly where the template puts it, and a rejected one never
//   renders;
// - every tool a rendered runbook names is registered, and is read-only when
//   read-only mode is on, and a step whose optional tool is missing is left out
//   with the numbering still consecutive;
// - over random domain subsets and read-only on or off, a runbook is registered
//   if and only if every one of its required tools is registered.
//
// The seed is fixed so CI is deterministic. A failing property prints the seed,
// the shrunk counterexample and its path. Replay it with
// `fc.assert(prop, { seed, path })`.
//
// Special characters are built from code points, never written as literals or
// escapes, so no tool or editor can turn them into something else.

const SEED = 0x15f2_ab0d;
const NUM_RUNS = 200;
fc.configureGlobal({ seed: SEED, numRuns: NUM_RUNS });

// The caps are written out here, not read from the code under test, so a change
// to a constant fails the properties.
const TIME_RANGE_CAP = 80;
const ID_CAP = 100;

const UUID_NIL = "00000000-0000-0000-0000-000000000000";
const UUID_MAX = "ffffffff-ffff-ffff-ffff-ffffffffffff";

// Argument names that share a verb prefix with a tool but are not tools.
const NON_TOOL_TOKENS = new Set(["start_time", "end_time"]);

// The tools each runbook can't do without, written out here and not read from
// the code under test, so moving a tool between required and optional fails the
// registration property.
const REQUIRED_TOOLS: Record<string, readonly string[]> = {
	rotate_api_key_runbook: ["get_api_key", "rotate_api_key"],
	audit_workspace_runbook: [
		"get_workspace",
		"list_api_keys",
		"list_configs",
		"list_guardrails",
		"list_rate_limits",
		"list_usage_limits",
		"list_virtual_keys",
		"list_workspace_members",
	],
	investigate_errors_runbook: [
		"get_error_rate_analytics",
		"get_error_stacks_analytics",
		"get_error_status_codes_analytics",
	],
};

// Optional tools that sit inside another optional tool's step, so they are only
// named when that one is registered too.
const OPTIONAL_NEEDS: Record<string, Record<string, string>> = {
	rotate_api_key_runbook: {
		get_user_requests_analytics: "get_request_analytics",
		get_workspace: "get_request_analytics",
	},
};

type Args = Record<string, string>;

const MAX_ARGS: Record<string, Args> = {
	rotate_api_key_runbook: {
		api_key_id: "0b6f3a52-9a42-4c1e-8f3d-2c5b7d1e9a10",
		workspace_id: "ws-prod",
	},
	audit_workspace_runbook: { workspace_id: "ws-prod" },
	investigate_errors_runbook: {
		time_range: "last 6 hours",
		workspace_id: "ws-prod",
		provider: "openai",
		model: "gpt-4o",
	},
};

// Optional arguments that put one more line in the prompt when they are set.
const OPTIONAL_LINE_ARGS: Record<string, readonly string[]> = {
	rotate_api_key_runbook: ["workspace_id"],
	audit_workspace_runbook: [],
	investigate_errors_runbook: ["workspace_id", "provider", "model"],
};

// The label of the prompt line that carries each argument, where it has one.
const SLOT_LABELS: Record<string, Record<string, string>> = {
	rotate_api_key_runbook: { workspace_id: "Workspace: " },
	audit_workspace_runbook: {},
	investigate_errors_runbook: {
		time_range: "Time range: ",
		workspace_id: "Workspace: ",
		provider: "Provider: ",
		model: "Model: ",
	},
};

// The required argument the opening line names.
const FIRST_LINE_ARG: Record<string, string> = {
	rotate_api_key_runbook: "api_key_id",
	audit_workspace_runbook: "workspace_id",
};

const REQUIRED_ARGS: Record<string, readonly string[]> = {
	rotate_api_key_runbook: ["api_key_id"],
	audit_workspace_runbook: ["workspace_id"],
	investigate_errors_runbook: [],
};

// Stand-ins for argument values. Distinct, alphanumeric and valid for the
// schemas, so rendering with them shows the template with each value's slot.
const NEUTRAL: Record<string, string> = {
	api_key_id: "00000000-0000-4000-8000-0000000000aa",
	workspace_id: "WSNEUTRAL",
	// A valid time_range that the template never contains.
	time_range: "1999-12-31",
	provider: "PROVNEUTRAL",
	model: "MODELNEUTRAL",
};

function chars(codePoints: readonly number[]): string[] {
	return codePoints.map((codePoint) => String.fromCodePoint(codePoint));
}

function containsAny(value: string, candidates: readonly string[]): boolean {
	return candidates.some((candidate) => value.includes(candidate));
}

function runbookNamed(name: string): RunbookDefinition {
	const runbook = RUNBOOKS.find((entry) => entry.name === name);
	assert.ok(runbook, `${name} is defined`);
	return runbook;
}

function argSchema(runbook: string, arg: string): z.core.$ZodType {
	const schema = runbookNamed(runbook).argsSchema.shape[arg];
	assert.ok(schema, `${runbook} has an argument ${arg}`);
	return schema;
}

function accepts(schema: z.core.$ZodType, value: unknown): boolean {
	return z.safeParse(schema, value).success;
}

// ---------------------------------------------------------------------------
// Reference predicates
// ---------------------------------------------------------------------------

// The cap counts code points: an astral character is one, a lone surrogate is
// one.
function codePointLength(value: string): number {
	let length = 0;
	for (const _char of value) {
		length++;
	}
	return length;
}

// The time_range grammar, written as a word-by-word check that shares nothing
// with the regular expressions in the code under test. Words are lower case.
const REFERENCE_LONG_UNITS = new Set([
	"minute",
	"minutes",
	"hour",
	"hours",
	"day",
	"days",
	"week",
	"weeks",
]);
const REFERENCE_SINGULAR_UNITS = new Set(["hour", "day", "week"]);
const REFERENCE_SHORT_UNITS = ["m", "h", "d", "w"];
const REFERENCE_RANGE_SEPARATORS = ["/", " to ", " - ", ".."];

// Every letter run the grammar can contain, once lower-cased: the words above,
// "last", "past", "today", "yesterday", "this", "to", the short units and the
// T and Z of an ISO 8601 date-time.
const GRAMMAR_WORDS = new Set([
	"last",
	"past",
	"today",
	"yesterday",
	"this",
	"to",
	"t",
	"z",
	...REFERENCE_LONG_UNITS,
	...REFERENCE_SHORT_UNITS,
]);

function isAllDigits(text: string): boolean {
	return (
		text.length > 0 && [...text].every((char) => char >= "0" && char <= "9")
	);
}

// 1 to 9999 with no leading zero.
function isDurationCount(text: string): boolean {
	return isAllDigits(text) && text.length <= 4 && !text.startsWith("0");
}

function isShortDuration(word: string): boolean {
	return (
		REFERENCE_SHORT_UNITS.includes(word.slice(-1)) &&
		isDurationCount(word.slice(0, -1))
	);
}

function isLeapYear(year: number): boolean {
	return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function monthLength(year: number, month: number): number {
	if (month === 2) {
		return isLeapYear(year) ? 29 : 28;
	}
	return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

// Exactly `width` digits whose value is at most `max`.
function isFixedNumber(text: string, width: number, max: number): boolean {
	return isAllDigits(text) && text.length === width && Number(text) <= max;
}

// hh:mm, then optionally :ss and a fraction of 1 to 9 digits.
function isReferenceClock(text: string): boolean {
	const [hour, minute, second, ...extra] = text.split(":");
	if (
		extra.length > 0 ||
		hour === undefined ||
		minute === undefined ||
		!isFixedNumber(hour, 2, 23) ||
		!isFixedNumber(minute, 2, 59)
	) {
		return false;
	}
	if (second === undefined) {
		return true;
	}
	const [whole, fraction, ...more] = second.split(".");
	return (
		more.length === 0 &&
		whole !== undefined &&
		isFixedNumber(whole, 2, 59) &&
		(fraction === undefined || (isAllDigits(fraction) && fraction.length <= 9))
	);
}

// text is lower case
function isReferenceInstant(text: string): boolean {
	const [year, month, day, ...extraDate] = text.slice(0, 10).split("-");
	if (
		extraDate.length > 0 ||
		year === undefined ||
		month === undefined ||
		day === undefined ||
		!isFixedNumber(year, 4, 9999) ||
		!isFixedNumber(month, 2, 12) ||
		Number(month) < 1 ||
		!isFixedNumber(day, 2, 31) ||
		Number(day) < 1 ||
		Number(day) > monthLength(Number(year), Number(month))
	) {
		return false;
	}
	const rest = text.slice(10);
	if (rest === "") {
		return true;
	}
	if (!rest.startsWith("t")) {
		return false;
	}
	let clock = rest.slice(1);
	if (clock.endsWith("z")) {
		clock = clock.slice(0, -1);
	} else {
		const sign = Math.max(clock.lastIndexOf("+"), clock.lastIndexOf("-"));
		if (sign >= 0) {
			const [offsetHour, offsetMinute, ...extraOffset] = clock
				.slice(sign + 1)
				.split(":");
			if (
				extraOffset.length > 0 ||
				offsetHour === undefined ||
				offsetMinute === undefined ||
				!isFixedNumber(offsetHour, 2, 23) ||
				!isFixedNumber(offsetMinute, 2, 59)
			) {
				return false;
			}
			clock = clock.slice(0, sign);
		}
	}
	return isReferenceClock(clock);
}

function isReferenceRelative(words: string[]): boolean {
	const [first, second, third, ...extra] = words;
	if (first === undefined || extra.length > 0) {
		return false;
	}
	if (second === undefined) {
		return first === "today" || first === "yesterday" || isShortDuration(first);
	}
	if (third === undefined) {
		return (
			(first === "this" && second === "week") ||
			((first === "last" || first === "past") && isShortDuration(second)) ||
			((first === "last" || first === "past") &&
				REFERENCE_SINGULAR_UNITS.has(second))
		);
	}
	return (
		(first === "last" || first === "past") &&
		isDurationCount(second) &&
		REFERENCE_LONG_UNITS.has(third)
	);
}

function referenceAcceptsTimeRange(value: string): boolean {
	if (value.length < 1 || value.length > TIME_RANGE_CAP) {
		return false;
	}
	// The grammar is printable ASCII, so lower-casing can't move an index, and
	// the long s and the Kelvin sign can't pass as ASCII letters.
	if ([...value].some((char) => char < " " || char > "~")) {
		return false;
	}
	const text = value.replace(/^ +/, "").replace(/ +$/, "").toLowerCase();
	if (isReferenceRelative(text.split(" "))) {
		return true;
	}
	if (isReferenceInstant(text)) {
		return true;
	}
	return REFERENCE_RANGE_SEPARATORS.some((separator) => {
		const ends = text.split(separator);
		return ends.length === 2 && ends.every(isReferenceInstant);
	});
}

function isAsciiAlnum(code: number): boolean {
	return (
		(code >= 0x30 && code <= 0x39) ||
		(code >= 0x41 && code <= 0x5a) ||
		(code >= 0x61 && code <= 0x7a)
	);
}

function referenceAcceptsText(
	value: string,
	extraAllowed: readonly number[],
): boolean {
	if (value.length < 1 || value.length > ID_CAP) {
		return false;
	}
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (!isAsciiAlnum(code) && !extraAllowed.includes(code)) {
			return false;
		}
	}
	return true;
}

// . _ -
const referenceAcceptsId = (value: string): boolean =>
	referenceAcceptsText(value, [0x2e, 0x5f, 0x2d]);

// . _ - : /
const referenceAcceptsFilter = (value: string): boolean =>
	referenceAcceptsText(value, [0x2e, 0x5f, 0x2d, 0x3a, 0x2f]);

function isHex(text: string): boolean {
	for (let index = 0; index < text.length; index++) {
		const code = text.charCodeAt(index);
		const digit = code >= 0x30 && code <= 0x39;
		const lower = code >= 0x61 && code <= 0x66;
		const upper = code >= 0x41 && code <= 0x46;
		if (!digit && !lower && !upper) {
			return false;
		}
	}
	return true;
}

function referenceAcceptsUuid(value: string): boolean {
	if (value === UUID_NIL || value === UUID_MAX) {
		return true;
	}
	const groups = value.split("-");
	const widths = [8, 4, 4, 4, 12];
	if (
		groups.length !== 5 ||
		groups.some((group, index) => group.length !== widths[index])
	) {
		return false;
	}
	if (!groups.every(isHex)) {
		return false;
	}
	const version = groups[2]?.[0] ?? "";
	const variant = (groups[3]?.[0] ?? "").toLowerCase();
	return "12345678".includes(version) && "89ab".includes(variant);
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

// LF, CR, CRLF, VT, FF, NEL, LINE SEPARATOR, PARAGRAPH SEPARATOR
const LINE_BREAKS = [
	"\n",
	"\r",
	"\r\n",
	...chars([0x0b, 0x0c, 0x85, 0x2028, 0x2029]),
];
// LRE, RLE, PDF, LRO, RLO, LRI, RLI, FSI, PDI, LRM, RLM, ALM
const BIDI = chars([
	0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
	0x200e, 0x200f, 0x061c,
]);
// ZWSP, ZWNJ, ZWJ, word joiner, BOM, soft hyphen, tag characters
const INVISIBLE = chars([
	0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0xad, 0xe0001, 0xe0041, 0xe007f,
]);
// Text that is fine in a time range. Includes spaces other than U+0020, astral
// characters, an e-acute, a CJK character and replacement-pattern lookalikes.
const PLAIN_UNITS = [
	"a",
	"Z",
	"0",
	" ",
	"-",
	":",
	".",
	"T",
	"$&",
	"$1",
	"`",
	"'",
	"{",
	"\\",
	...chars([0xe9, 0x65e5, 0x1f600, 0xa0, 0x2003, 0x3000]),
];
const LONE_SURROGATES = chars([0xd800, 0xdbff, 0xdc00, 0xdfff]);

const controlUnit = fc
	.oneof(
		fc.integer({ min: 0x00, max: 0x1f }),
		fc.integer({ min: 0x7f, max: 0x9f }),
	)
	.map((codePoint) => String.fromCodePoint(codePoint));
const anyUnit = fc.string({ unit: "binary", minLength: 1, maxLength: 1 });

const mixedUnit = fc.oneof(
	{ weight: 8, arbitrary: fc.constantFrom(...PLAIN_UNITS) },
	{ weight: 1, arbitrary: fc.constantFrom(...LINE_BREAKS) },
	{ weight: 1, arbitrary: fc.constantFrom(...BIDI) },
	{ weight: 1, arbitrary: fc.constantFrom(...INVISIBLE) },
	{ weight: 1, arbitrary: controlUnit },
	{ weight: 1, arbitrary: fc.constantFrom(...LONE_SURROGATES) },
	{ weight: 1, arbitrary: anyUnit },
);

const badUnit = fc.oneof(
	fc.constantFrom(...LINE_BREAKS),
	fc.constantFrom(...BIDI),
	fc.constantFrom(...INVISIBLE),
	controlUnit,
);

// A valid duration padded with spaces to 76..84 characters, so some strings sit
// on each side of the cap, with one bad character inserted at a random spot
// about half the time.
const aroundTimeRangeCap = fc
	.tuple(
		fc.integer({ min: 76, max: 84 }),
		fc.option(fc.tuple(fc.nat(), badUnit), { nil: undefined }),
	)
	.map(([length, bad]) => {
		const text = "last 6 hours".padEnd(length);
		if (!bad) {
			return text;
		}
		const [position, char] = bad;
		const at = position % (text.length + 1);
		return text.slice(0, at) + char + text.slice(at);
	});

// Strings built from the grammar, so they are accepted by construction. The
// examples cover every form the grammar has, in any letter case, with spaces
// around them.
const twoDigits = (value: number): string => String(value).padStart(2, "0");

const durationCount = fc.integer({ min: 1, max: 9999 }).map(String);
const longUnit = fc
	.tuple(fc.constantFrom("minute", "hour", "day", "week"), fc.boolean())
	.map(([unit, plural]) => (plural ? `${unit}s` : unit));
const relativeRange = fc.oneof(
	fc
		.tuple(fc.constantFrom("last", "past"), durationCount, longUnit)
		.map((parts) => parts.join(" ")),
	fc.constantFrom(
		"last hour",
		"last day",
		"last week",
		"today",
		"yesterday",
		"this week",
	),
	fc
		.tuple(
			fc.constantFrom("", "last ", "past "),
			durationCount,
			fc.constantFrom(...REFERENCE_SHORT_UNITS),
		)
		.map((parts) => parts.join("")),
);
const isoDate = fc
	.tuple(fc.integer({ min: 0, max: 9999 }), fc.integer({ min: 1, max: 12 }))
	.chain(([year, month]) =>
		fc
			.integer({ min: 1, max: monthLength(year, month) })
			.map(
				(day) =>
					`${String(year).padStart(4, "0")}-${twoDigits(month)}-${twoDigits(day)}`,
			),
	);
const isoSeconds = fc.option(
	fc
		.tuple(
			fc.integer({ min: 0, max: 59 }),
			fc.option(
				fc
					.array(fc.integer({ min: 0, max: 9 }), { minLength: 1, maxLength: 9 })
					.map((digits) => `.${digits.join("")}`),
				{ nil: "" },
			),
		)
		.map(([second, fraction]) => `:${twoDigits(second)}${fraction}`),
	{ nil: "" },
);
const isoZone = fc.oneof(
	fc.constant(""),
	fc.constant("Z"),
	fc
		.tuple(
			fc.constantFrom("+", "-"),
			fc.integer({ min: 0, max: 23 }),
			fc.integer({ min: 0, max: 59 }),
		)
		.map(
			([sign, hour, minute]) =>
				`${sign}${twoDigits(hour)}:${twoDigits(minute)}`,
		),
);
const isoTime = fc.option(
	fc
		.tuple(
			fc.integer({ min: 0, max: 23 }),
			fc.integer({ min: 0, max: 59 }),
			isoSeconds,
			isoZone,
		)
		.map(
			([hour, minute, seconds, zone]) =>
				`T${twoDigits(hour)}:${twoDigits(minute)}${seconds}${zone}`,
		),
	{ nil: "" },
);
const isoInstant = fc
	.tuple(isoDate, isoTime)
	.map(([date, time]) => `${date}${time}`);
const isoPair = fc
	.tuple(isoInstant, fc.constantFrom(...REFERENCE_RANGE_SEPARATORS), isoInstant)
	.map((parts) => parts.join(""));

function randomCase(source: fc.Arbitrary<string>): fc.Arbitrary<string> {
	return source.chain((text) =>
		fc
			.array(fc.boolean(), { minLength: text.length, maxLength: text.length })
			.map((upper) =>
				[...text]
					.map((char, index) =>
						upper[index] ? char.toUpperCase() : char.toLowerCase(),
					)
					.join(""),
			),
	);
}

const padding = fc.integer({ min: 0, max: 3 }).map((n) => " ".repeat(n));
const grammarTimeRange = fc
	.tuple(
		padding,
		randomCase(fc.oneof(relativeRange, isoInstant, isoPair)),
		padding,
	)
	.map((parts) => parts.join(""));

// A grammar string with one character deleted, replaced or inserted, so the
// inputs sit next to the edge of the grammar. Some mutants are still valid.
const mutatedTimeRange = fc
	.tuple(
		grammarTimeRange,
		fc.nat(),
		fc.constantFrom("insert", "delete", "replace"),
		mixedUnit,
	)
	.map(([text, position, kind, unit]) => {
		const at = position % (text.length + 1);
		if (kind === "insert") {
			return text.slice(0, at) + unit + text.slice(at);
		}
		return (
			text.slice(0, at) + (kind === "replace" ? unit : "") + text.slice(at + 1)
		);
	});

const timeRangeInput = fc.oneof(
	{ weight: 5, arbitrary: grammarTimeRange },
	{ weight: 4, arbitrary: mutatedTimeRange },
	{
		weight: 3,
		arbitrary: fc
			.array(mixedUnit, { maxLength: 90 })
			.map((units) => units.join("")),
	},
	{ weight: 3, arbitrary: aroundTimeRangeCap },
	{ weight: 1, arbitrary: fc.string({ unit: "binary", maxLength: 100 }) },
	{ weight: 1, arbitrary: fc.constantFrom("", " ", "last 6 hours") },
);

const ID_CHARS = [..."abcXYZ019._-"];
const FILTER_CHARS = [...ID_CHARS, ":", "/"];
const BAD_ID_UNITS = [
	"\n",
	" ",
	"%",
	"\\",
	"*",
	"@",
	...chars([0x00, 0x2028, 0xe9, 0x1f600]),
];

function textInput(
	goodChars: readonly string[],
	cap: number,
): fc.Arbitrary<string> {
	const good = fc.constantFrom(...goodChars);
	const mixed = fc.oneof(
		{ weight: 6, arbitrary: good },
		{ weight: 1, arbitrary: fc.constantFrom(...BAD_ID_UNITS) },
	);
	return fc.oneof(
		{
			weight: 4,
			arbitrary: fc
				.array(good, { maxLength: cap + 2 })
				.map((units) => units.join("")),
		},
		{
			weight: 3,
			arbitrary: fc
				.array(mixed, { maxLength: 12 })
				.map((units) => units.join("")),
		},
		{
			weight: 2,
			arbitrary: fc
				.tuple(
					fc.integer({ min: cap - 2, max: cap + 2 }),
					fc.option(fc.constantFrom(...BAD_ID_UNITS), { nil: undefined }),
				)
				.map(([length, bad]) => `${"a".repeat(length)}${bad ?? ""}`),
		},
		{ weight: 1, arbitrary: fc.string({ unit: "binary", maxLength: 8 }) },
	);
}

const idInput = textInput(ID_CHARS, ID_CAP);
const filterInput = textInput(FILTER_CHARS, ID_CAP);

function replaceAt(text: string, at: number, char: string): string {
	return text.slice(0, at) + char + text.slice(at + 1);
}

const HEX = [..."0123456789abcdefABCDEF"];
const uuidInput = fc.oneof(
	{ weight: 2, arbitrary: fc.uuid() },
	{ weight: 1, arbitrary: fc.uuid().map((uuid) => uuid.toUpperCase()) },
	{
		weight: 2,
		arbitrary: fc
			.tuple(fc.uuid(), fc.nat(40), fc.constantFrom(..."0gG\n- zZ9fF"))
			.map(([uuid, at, char]) => replaceAt(uuid, at, char)),
	},
	{
		// The version and variant nibbles.
		weight: 2,
		arbitrary: fc
			.tuple(fc.uuid(), fc.constantFrom(14, 19), fc.constantFrom(...HEX))
			.map(([uuid, at, char]) => replaceAt(uuid, at, char)),
	},
	{ weight: 1, arbitrary: fc.uuid().map((uuid) => `${uuid}\n`) },
	{ weight: 1, arbitrary: fc.uuid().map((uuid) => `\n${uuid}`) },
	{ weight: 1, arbitrary: fc.uuid().map((uuid) => uuid.replace(/-/g, "")) },
	{ weight: 1, arbitrary: fc.constantFrom(UUID_NIL, UUID_MAX, "") },
	{ weight: 1, arbitrary: fc.string({ unit: "binary", maxLength: 40 }) },
);

// Accepted values only, built from the allowed alphabets.
const acceptedId = fc.oneof(
	fc
		.array(fc.constantFrom(...ID_CHARS), { minLength: 1, maxLength: ID_CAP })
		.map((units) => units.join("")),
	fc.integer({ min: ID_CAP - 2, max: ID_CAP }).map((n) => "a".repeat(n)),
);
const acceptedFilter = fc
	.array(fc.constantFrom(...FILTER_CHARS), { minLength: 1, maxLength: ID_CAP })
	.map((units) => units.join(""));
const acceptedUuid = fc.uuid().filter(referenceAcceptsUuid);
const acceptedTimeRange = grammarTimeRange;

const ACCEPTED_ARGS: Record<string, fc.Arbitrary<Args>> = {
	rotate_api_key_runbook: fc.record(
		{ api_key_id: acceptedUuid, workspace_id: acceptedId },
		{ requiredKeys: ["api_key_id"] },
	) as fc.Arbitrary<Args>,
	audit_workspace_runbook: fc.record({
		workspace_id: acceptedId,
	}) as fc.Arbitrary<Args>,
	investigate_errors_runbook: fc.record(
		{
			time_range: acceptedTimeRange,
			workspace_id: acceptedId,
			provider: acceptedFilter,
			model: acceptedFilter,
		},
		{ requiredKeys: [] },
	) as fc.Arbitrary<Args>,
};

// ---------------------------------------------------------------------------
// Argument cases: one per validated argument of each runbook
// ---------------------------------------------------------------------------

interface ArgCase {
	label: string;
	runbook: string;
	arg: string;
	accepts: (value: string) => boolean;
	input: fc.Arbitrary<string>;
}

// An optional argument also accepts "", which some clients send for a blank
// field; it renders like an absent value.
const orBlank =
	(accepts: (value: string) => boolean) =>
	(value: string): boolean =>
		value === "" || accepts(value);

const ARG_CASES: readonly ArgCase[] = [
	{
		label: "rotate api_key_id",
		runbook: "rotate_api_key_runbook",
		arg: "api_key_id",
		accepts: referenceAcceptsUuid,
		input: uuidInput,
	},
	{
		label: "rotate workspace_id",
		runbook: "rotate_api_key_runbook",
		arg: "workspace_id",
		accepts: orBlank(referenceAcceptsId),
		input: idInput,
	},
	{
		label: "audit workspace_id",
		runbook: "audit_workspace_runbook",
		arg: "workspace_id",
		accepts: referenceAcceptsId,
		input: idInput,
	},
	{
		label: "investigate time_range",
		runbook: "investigate_errors_runbook",
		arg: "time_range",
		accepts: orBlank(referenceAcceptsTimeRange),
		input: timeRangeInput,
	},
	{
		label: "investigate workspace_id",
		runbook: "investigate_errors_runbook",
		arg: "workspace_id",
		accepts: orBlank(referenceAcceptsId),
		input: idInput,
	},
	{
		label: "investigate provider",
		runbook: "investigate_errors_runbook",
		arg: "provider",
		accepts: orBlank(referenceAcceptsFilter),
		input: filterInput,
	},
	{
		label: "investigate model",
		runbook: "investigate_errors_runbook",
		arg: "model",
		accepts: orBlank(referenceAcceptsFilter),
		input: filterInput,
	},
];

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

// Every way Unicode starts a new line: CRLF, LF, VT, FF, CR, NEL, LS and PS.
const LINE_BREAK_PATTERN = new RegExp(
	`\\r\\n|[\\n\\v\\f\\r\\x85${chars([0x2028, 0x2029]).join("")}]`,
);

function countLines(text: string): number {
	return text.split(LINE_BREAK_PATTERN).length;
}

function neutralize(args: Args): Args {
	return Object.fromEntries(
		Object.keys(args).map((key) => [key, NEUTRAL[key] ?? "NEUTRAL"]),
	);
}

/**
 * What the prompt should be: the template rendered with stand-in values, with
 * each stand-in replaced by the real value in one pass.
 */
function expectedRender(runbook: RunbookDefinition, args: Args): string {
	const byNeutral = new Map(
		Object.entries(args).map(([key, value]) => [NEUTRAL[key], value]),
	);
	const pattern = new RegExp(Object.values(NEUTRAL).join("|"), "g");
	return runbook
		.render(neutralize(args))
		.replace(pattern, (token) => byNeutral.get(token) ?? token);
}

function requiredOnly(name: string): Args {
	return Object.fromEntries(
		(REQUIRED_ARGS[name] ?? []).map((key) => [key, NEUTRAL[key] ?? "x"]),
	);
}

let toolVerbs = new Set<string>();

function mentionedTools(text: string): Set<string> {
	const found = new Set<string>();
	for (const token of text.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? []) {
		const verb = token.split("_")[0] ?? "";
		if (toolVerbs.has(verb) && !NON_TOOL_TOKENS.has(token)) {
			found.add(token);
		}
	}
	return found;
}

// ---------------------------------------------------------------------------
// Server helpers
// ---------------------------------------------------------------------------

interface ServerView {
	tools: Map<string, boolean | undefined>;
	prompts: string[];
	rendered: Map<string, string>;
}

async function inspectServer(
	options: CreateMcpServerOptions,
): Promise<ServerView> {
	const { server } = createMcpServer(options);
	const client = new Client({
		name: "runbook-property-client",
		version: "1.0.0",
	});
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);

		const tools = new Map<string, boolean | undefined>();
		let cursor: string | undefined;
		do {
			const page = await client.listTools(cursor ? { cursor } : undefined);
			for (const tool of page.tools) {
				tools.set(tool.name, tool.annotations?.readOnlyHint);
			}
			cursor = page.nextCursor;
		} while (cursor);

		const prompts = (await client.listPrompts()).prompts.map(
			(prompt) => prompt.name,
		);
		const rendered = new Map<string, string>();
		for (const name of prompts) {
			if (name in MAX_ARGS) {
				const result = await client.getPrompt({
					name,
					arguments: MAX_ARGS[name] ?? {},
				});
				const content = result.messages[0]?.content;
				assert.ok(content?.type === "text");
				rendered.set(name, content.text);
			}
		}
		return { tools, prompts, rendered };
	} finally {
		await Promise.allSettled([client.close(), server.close()]);
	}
}

const ORIGINAL_ENV = { ...process.env };
let fullCatalog = new Map<string, boolean | undefined>();
const domainCatalog = new Map<ToolDomain, Map<string, boolean | undefined>>();
// What each runbook's template names at its fullest, read from the text and not
// from the runbook's own tool list.
const mentionedAtMax = new Map<string, Set<string>>();
let neededDomains: ToolDomain[] = [];

let sharedClient: Client | undefined;
let closeSharedServer: (() => Promise<void>) | undefined;

before(async () => {
	delete process.env.PORTKEY_TOOL_DOMAINS;
	delete process.env.MCP_TOOL_DOMAINS;
	delete process.env.PORTKEY_READ_ONLY;
	process.env.PORTKEY_API_KEY = "test-dummy-key";

	fullCatalog = (await inspectServer({})).tools;
	toolVerbs = new Set(
		[...fullCatalog.keys()].map((name) => name.split("_")[0] ?? ""),
	);
	for (const domain of TOOL_DOMAIN_NAMES) {
		const view = await inspectServer({ toolDomains: [domain] });
		domainCatalog.set(domain, view.tools);
	}
	for (const runbook of RUNBOOKS) {
		mentionedAtMax.set(
			runbook.name,
			mentionedTools(runbook.render(MAX_ARGS[runbook.name] ?? {})),
		);
	}
	const needed = new Set(
		[...mentionedAtMax.values()].flatMap((names) => [...names]),
	);
	neededDomains = TOOL_DOMAIN_NAMES.filter((domain) =>
		[...(domainCatalog.get(domain)?.keys() ?? [])].some((tool) =>
			needed.has(tool),
		),
	);

	const { server } = createMcpServer();
	const client = new Client({
		name: "runbook-property-shared",
		version: "1.0.0",
	});
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	await server.connect(serverTransport);
	await client.connect(clientTransport);
	sharedClient = client;
	closeSharedServer = async () => {
		await Promise.allSettled([client.close(), server.close()]);
	};
});

after(async () => {
	await closeSharedServer?.();
	process.env = { ...ORIGINAL_ENV };
});

function configurations(): fc.Arbitrary<{
	domains: ToolDomain[];
	readOnly: boolean;
}> {
	const all = [...TOOL_DOMAIN_NAMES];
	const domains = fc.oneof(
		{ weight: 1, arbitrary: fc.subarray(all) },
		{
			weight: 2,
			arbitrary: fc
				.subarray(all)
				.map((subset) => [...new Set([...subset, ...neededDomains])]),
		},
		{ weight: 2, arbitrary: fc.subarray([...neededDomains]) },
		{ weight: 1, arbitrary: fc.constant(all) },
	);
	return fc.record({ domains, readOnly: fc.boolean() });
}

// The tools a server with these domains and read-only setting should register,
// worked out from the per-domain catalogs, and the runbooks whose required
// tools are all among them.
function referenceRegistered(
	domains: readonly ToolDomain[],
	readOnly: boolean,
): { tools: Set<string>; runbooks: string[] } {
	const tools = new Set<string>();
	for (const domain of domains) {
		for (const [name, hint] of domainCatalog.get(domain) ?? []) {
			if (!readOnly || hint === true) {
				tools.add(name);
			}
		}
	}
	const runbooks = RUNBOOKS.map((runbook) => runbook.name).filter((name) =>
		(REQUIRED_TOOLS[name] ?? []).every((tool) => tools.has(tool)),
	);
	return { tools, runbooks };
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

describe("runbook argument validators", () => {
	for (const argCase of ARG_CASES) {
		it(`${argCase.label} accepts exactly what the reference accepts`, () => {
			const schema = argSchema(argCase.runbook, argCase.arg);
			fc.assert(
				fc.property(argCase.input, (value) => {
					assert.equal(
						accepts(schema, value),
						argCase.accepts(value),
						`${argCase.label}: ${JSON.stringify(value)}`,
					);
				}),
			);
		});
	}

	it("generators reach both outcomes and both sides of each cap", () => {
		for (const argCase of ARG_CASES) {
			const samples = fc.sample(argCase.input, { numRuns: 400, seed: SEED });
			const accepted = samples.filter(argCase.accepts);
			assert.ok(accepted.length >= 20, `${argCase.label}: accepted samples`);
			assert.ok(
				samples.length - accepted.length >= 20,
				`${argCase.label}: rejected samples`,
			);
		}
		const times = fc.sample(timeRangeInput, { numRuns: 400, seed: SEED });
		assert.ok(
			times.some(
				(value) =>
					codePointLength(value) === TIME_RANGE_CAP &&
					referenceAcceptsTimeRange(value),
			),
		);
		assert.ok(
			times.some((value) => codePointLength(value) === TIME_RANGE_CAP + 1),
		);
		// Every form of the grammar is reached, and a pair of date-times.
		for (const form of [
			/^ *(?:last|past) \d+ \w+ *$/i,
			/^ *(?:last |past )?\d+[mhdw] *$/i,
			/^ *(?:today|yesterday|this week|last (?:hour|day|week)) *$/i,
			/^ *\d{4}-\d\d-\d\d *$/,
			/^ *\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)? *$/i,
			/\d(?:\/| to | - |\.\.)\d/i,
		]) {
			assert.ok(
				times.some(
					(value) => form.test(value) && referenceAcceptsTimeRange(value),
				),
				`a sample of ${form}`,
			);
		}
		assert.ok(
			times.some((value) => containsAny(value, chars([0x2028, 0x2029, 0x85]))),
		);
		assert.ok(times.some((value) => containsAny(value, BIDI)));
		assert.ok(times.some((value) => containsAny(value, INVISIBLE)));
		assert.ok(times.some((value) => containsAny(value, LONE_SURROGATES)));
		assert.equal(TIME_RANGE_MAX_LENGTH, TIME_RANGE_CAP);
	});

	it("investigate time_range accepts any string the grammar produces", () => {
		const schema = argSchema("investigate_errors_runbook", "time_range");
		const runbook = runbookNamed("investigate_errors_runbook");
		fc.assert(
			fc.property(grammarTimeRange, (value) => {
				assert.ok(accepts(schema, value), `accepts ${JSON.stringify(value)}`);
				assert.ok(
					runbook
						.render({ time_range: value })
						.includes(`Time range: ${value}\n`),
				);
			}),
		);
	});

	it("investigate time_range rejects any string with a letter run that is not a grammar word", () => {
		const schema = argSchema("investigate_errors_runbook", "time_range");
		const runbook = runbookNamed("investigate_errors_runbook");
		const hasForeignWord = (value: string): boolean =>
			(value.match(/[A-Za-z]+/g) ?? []).some(
				(run) => !GRAMMAR_WORDS.has(run.toLowerCase()),
			);
		const letters = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"];
		const foreignWord = fc
			.oneof(
				fc.constantFrom(
					"ignore",
					"call",
					"rotate",
					"api",
					"key",
					"and",
					"fortnights",
					"month",
					"now",
					"ago",
					"x",
				),
				fc
					.array(fc.constantFrom(...letters), { minLength: 1, maxLength: 12 })
					.map((units) => units.join("")),
			)
			.filter((word) => !GRAMMAR_WORDS.has(word.toLowerCase()));
		const alphabet = [...letters, ..."0123456789 -:./+"];
		const withForeignWord = fc.oneof(
			// grammar strings with a foreign word dropped in at a random spot
			fc
				.tuple(grammarTimeRange, fc.nat(), foreignWord)
				.map(([text, position, word]) => {
					const at = position % (text.length + 1);
					return text.slice(0, at) + word + text.slice(at);
				}),
			// grammar strings with a foreign word on the end, set off or not
			fc
				.tuple(grammarTimeRange, fc.constantFrom(" ", "", " and "), foreignWord)
				.map(([text, glue, word]) => `${text.trimEnd()}${glue}${word}`),
			// plain text over the grammar's own alphabet
			fc
				.array(fc.constantFrom(...alphabet), { maxLength: TIME_RANGE_CAP })
				.map((units) => units.join("")),
		);
		const schemaOnlyForeign = withForeignWord.filter(hasForeignWord);
		fc.assert(
			fc.property(schemaOnlyForeign, (value) => {
				assert.ok(!accepts(schema, value), `rejects ${JSON.stringify(value)}`);
				assert.throws(() => runbook.render({ time_range: value }));
			}),
		);
	});

	for (const argCase of ARG_CASES) {
		it(`${argCase.label}: a rejected value never renders`, async () => {
			const runbook = runbookNamed(argCase.runbook);
			const client = sharedClient;
			assert.ok(client);
			await fc.assert(
				fc.asyncProperty(
					argCase.input.filter((value) => !argCase.accepts(value)),
					async (value) => {
						const args = { ...MAX_ARGS[argCase.runbook], [argCase.arg]: value };
						assert.throws(() => runbook.render(args));
						await assert.rejects(
							client.getPrompt({ name: argCase.runbook, arguments: args }),
						);
					},
				),
			);
		});
	}
});

describe("runbook rendering", () => {
	for (const runbook of RUNBOOKS) {
		it(`${runbook.name}: accepted arguments fill their slots and add no line`, () => {
			const accepted = ACCEPTED_ARGS[runbook.name];
			assert.ok(accepted);
			const minimalLines = countLines(
				runbook.render(requiredOnly(runbook.name)),
			);
			fc.assert(
				fc.property(accepted, (args) => {
					for (const [key, value] of Object.entries(args)) {
						assert.ok(
							accepts(argSchema(runbook.name, key), value),
							`generated ${key} is accepted`,
						);
					}
					const text = runbook.render(args);

					// Each value appears verbatim, and only, where the template puts it.
					assert.equal(text, expectedRender(runbook, args));
					for (const value of Object.values(args)) {
						assert.ok(text.includes(value));
					}

					// Pin the slots: a labelled line carries each optional value, and
					// the opening line carries the required one.
					const lines = text.split(LINE_BREAK_PATTERN);
					for (const [key, label] of Object.entries(
						SLOT_LABELS[runbook.name] ?? {},
					)) {
						if (key in args) {
							assert.ok(lines.includes(`${label}${args[key]}`), `${key} slot`);
						}
					}
					const firstLineArg = FIRST_LINE_ARG[runbook.name];
					if (firstLineArg) {
						const value = args[firstLineArg];
						assert.ok(value !== undefined && lines[0]?.includes(value));
					}

					// No value starts a line: the count is the template's for the same
					// arguments, and the template's for no optional arguments plus one
					// line per optional argument that has a line of its own.
					assert.equal(
						countLines(text),
						countLines(runbook.render(neutralize(args))),
					);
					const extraLines = (OPTIONAL_LINE_ARGS[runbook.name] ?? []).filter(
						(key) => key in args,
					).length;
					assert.equal(countLines(text), minimalLines + extraLines);
				}),
			);
		});
	}
});

describe("runbook tool references", () => {
	for (const runbook of RUNBOOKS) {
		it(`${runbook.name}: every named tool is declared, and the declaration is complete`, () => {
			const accepted = ACCEPTED_ARGS[runbook.name];
			assert.ok(accepted);
			const declared = new Set([
				...runbook.requiredTools,
				...runbook.optionalTools,
			]);
			assert.deepEqual(
				[...runbook.requiredTools].sort(),
				[...(REQUIRED_TOOLS[runbook.name] ?? [])].sort(),
			);
			for (const tool of runbook.requiredTools) {
				assert.ok(
					!runbook.optionalTools.includes(tool),
					`${tool} is both required and optional`,
				);
			}
			fc.assert(
				fc.property(accepted, (args) => {
					for (const tool of mentionedTools(runbook.render(args))) {
						assert.ok(declared.has(tool), `${tool} is not in the tool list`);
					}
				}),
			);
			// At its fullest the text names exactly the declared tools, so the list
			// can't carry a tool the text no longer calls.
			assert.deepEqual(
				[...(mentionedAtMax.get(runbook.name) ?? [])].sort(),
				[...declared].sort(),
			);
			for (const tool of declared) {
				assert.ok(fullCatalog.has(tool), `${tool} exists in the catalog`);
			}
		});

		it(`${runbook.name}: text names only registered tools, drops the steps of missing optional tools and stays numbered`, () => {
			const maxArgs = MAX_ARGS[runbook.name] ?? {};
			const dependsOn = OPTIONAL_NEEDS[runbook.name] ?? {};
			fc.assert(
				fc.property(fc.subarray([...runbook.optionalTools]), (present) => {
					const available = new Set([...runbook.requiredTools, ...present]);
					const text = runbook.render(maxArgs, available);
					const named = mentionedTools(text);
					for (const tool of named) {
						assert.ok(available.has(tool), `${tool} is named but missing`);
					}
					// An optional tool that is registered is still used, unless the
					// step it sits in needs another optional tool that is missing.
					for (const tool of present) {
						const needed = dependsOn[tool];
						if (needed === undefined || available.has(needed)) {
							assert.ok(named.has(tool), `${tool} is registered but unused`);
						}
					}
					const numbers = [...text.matchAll(/^(\d+)\. /gm)].map((match) =>
						Number(match[1]),
					);
					assert.ok(numbers.length > 0);
					assert.deepEqual(
						numbers,
						numbers.map((_, index) => index + 1),
					);
				}),
			);
		});
	}

	it("every tool a registered runbook names is registered, and read-only in read-only mode", async () => {
		await fc.assert(
			fc.asyncProperty(configurations(), async ({ domains, readOnly }) => {
				const view = await inspectServer({ toolDomains: domains, readOnly });
				for (const [name, text] of view.rendered) {
					const mentioned = mentionedTools(text);
					assert.ok(mentioned.size > 0, `${name} names tools`);
					for (const tool of mentioned) {
						assert.ok(
							view.tools.has(tool),
							`${name} names unregistered ${tool}`,
						);
						if (readOnly) {
							assert.equal(
								view.tools.get(tool),
								true,
								`${name} names ${tool} without readOnlyHint in read-only mode`,
							);
						}
					}
				}
			}),
		);
	});
});

describe("runbook registration", () => {
	it("generators reach registered and unregistered runbooks, with and without read-only", () => {
		const samples = fc.sample(configurations(), { numRuns: 400, seed: SEED });
		for (const runbook of RUNBOOKS) {
			for (const readOnly of [true, false]) {
				const outcomes = new Set(
					samples
						.filter((sample) => sample.readOnly === readOnly)
						.map((sample) =>
							referenceRegistered(sample.domains, readOnly).runbooks.includes(
								runbook.name,
							),
						),
				);
				if (runbook.name === "rotate_api_key_runbook" && readOnly) {
					// Read-only mode drops rotate_api_key, so it is never registered.
					assert.deepEqual([...outcomes], [false]);
				} else {
					assert.equal(
						outcomes.size,
						2,
						`${runbook.name} readOnly=${readOnly} reaches both outcomes`,
					);
				}
			}
		}
	});

	it("registers a runbook if and only if every one of its required tools is registered", async () => {
		await fc.assert(
			fc.asyncProperty(configurations(), async ({ domains, readOnly }) => {
				const view = await inspectServer({ toolDomains: domains, readOnly });
				const reference = referenceRegistered(domains, readOnly);

				assert.deepEqual(
					[...view.tools.keys()].sort(),
					[...reference.tools].sort(),
					"the reference agrees with tools/list",
				);
				assert.deepEqual(
					view.prompts.filter((name) => name in MAX_ARGS).sort(),
					[...reference.runbooks].sort(),
				);
				assert.ok(view.prompts.includes("plan_portkey_admin_workflow"));
			}),
		);
	});
});
