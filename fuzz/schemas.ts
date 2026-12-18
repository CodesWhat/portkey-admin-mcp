import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import { McpServer, ProtocolError } from "@modelcontextprotocol/server";
import {
	CurrentPageSchema,
	PathIdSchema,
	pageSizeSchema,
	ToolChoiceSchema,
	toPromptToolChoice,
} from "../src/lib/schemas.js";
import {
	guardValidationErrors,
	MAX_VALIDATION_ERROR_CHARS,
	MAX_VALIDATION_ISSUES,
} from "../src/lib/validation-errors.js";
import { BaseService } from "../src/services/base.service.js";
import { assertNoSecretWindow, withoutSecrets } from "./lib/secret-windows.js";

// Coverage-guided fuzz target for the input schemas in src/lib/schemas.ts and
// the validation error guard in src/lib/validation-errors.ts. The tool-input
// target skips schema validation (its recording server never runs it) and
// never reaches the guard, so the pagination preprocessor, the id and tool
// choice schemas and the guard's issue cap and clip were only run by unit
// tests. A run picks one of four checks with a fuzzed input.
//
// Every expectation below is written from the documented contract, not by
// calling the code under test:
//   - CurrentPageSchema and pageSizeSchema(max) accept `undefined` and `null`
//     (both mean "not set" and parse to undefined), a number that is a safe
//     integer in range (0 or more for the page, 1 to max for the size), and a
//     string of ASCII digits with optional JavaScript whitespace around it,
//     whose parsed value is Number(input) and must satisfy the same range.
//     Everything else is refused: booleans, arrays, objects, empty and blank
//     strings, signs, exponents, hex, separators, non-ASCII digits, fractions,
//     NaN, infinities and anything past 2^53 - 1. The parse never throws.
//   - PathIdSchema accepts a string exactly when it is non-empty and is not
//     one of the six spellings of a "." or ".." segment ("." ".." "%2e" and
//     their mixes, any hex case). It does not refuse "/", "?", "#" or control
//     characters: encodePathSegment encodes those. So a value it accepts must
//     stay one path segment once encoded, which the WHATWG URL parser checks.
//   - ToolChoiceSchema accepts an object whose mode is auto, none or function
//     and whose function_name is a string only with function, and non-empty
//     there. toPromptToolChoice never throws on a parsed value: it returns
//     the bare string for auto and none, { type, function: { name } } for
//     function, and undefined for undefined, and that maps back to the input.
//   - guardValidationErrors, on a server whose validators throw a
//     ProtocolError, rewrites a "<Input|Output> validation error: ... tool
//     NAME: " message with more than 20 issues down to the first 20 (each
//     "path.parts: message", or just the message with no path) plus
//     ", +N more", scrubs the caller's key, and clips to 2000 characters plus
//     "..." (dropping a high surrogate left at the cut). Every other message
//     is only scrubbed and clipped. The code and data of the error are kept, a
//     validator that doesn't throw a ProtocolError passes through untouched,
//     and a second guard call changes nothing.
//
// The target is async, so scripts/fuzz.mjs runs it without --sync. Non-ASCII
// text is built from code units, so the source stays plain ASCII.

// BaseService.encodePathSegment is protected, so a subclass reaches it.
class SegmentEncoder extends BaseService {
	encode(value: string): string {
		return this.encodePathSegment(value);
	}
}

const SEGMENT_ENCODER = new SegmentEncoder("fuzz-key");

const SECRETS = [
	"pk-live-Zk3fuzzKeyvalueQ9x8w7v6u",
	"sk_1234567890abcdef",
	"Zk3/fuzz+Key=value_Q9x8",
];

function u(...codes: number[]): string {
	return String.fromCharCode(...codes);
}

function pick<T>(list: readonly T[], input: FuzzedDataProvider): T {
	return list[input.consumeIntegralInRange(0, list.length - 1)] as T;
}

// ---- pagination ----------------------------------------------------------

// What JavaScript's \s and Number() treat as white space, spelled out.
const WHITESPACE = new Set(
	[
		0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002,
		0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028,
		0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
	].map((code) => u(code)),
);

// Some of these are white space and some, like the Mongolian vowel separator
// and the zero width space, are not.
const PAD = [
	"",
	"",
	" ",
	"\t",
	"\n",
	u(0xa0),
	u(0x2003),
	u(0xfeff),
	u(0x3000),
	u(0x180e),
	u(0x200b),
];

const DIGIT_RUNS = [
	"0",
	"1",
	"7",
	"007",
	"99",
	"100",
	"101",
	"1000",
	"9007199254740991",
	"9007199254740992",
	"9007199254740993",
	"99999999999999999999",
];

const TAILS = [
	"",
	"",
	"",
	".5",
	"e3",
	"_0",
	"x",
	u(0x663),
	u(0xff11),
	"-",
	"+",
	"n",
	"\0",
];

const NUMBERS = [
	0,
	-0,
	1,
	2,
	99,
	100,
	101,
	1000,
	-1,
	0.5,
	1.5,
	2 ** 53 - 1,
	2 ** 53,
	-(2 ** 53 - 1),
	1e21,
	Number.NaN,
	Number.POSITIVE_INFINITY,
	Number.NEGATIVE_INFINITY,
];

const ODD_VALUES: unknown[] = [
	true,
	false,
	[],
	[1],
	["1"],
	{},
	{ valueOf: () => 1 },
	Object(3),
	"",
	" ",
	"abc",
	"-1",
	"+1",
	"0x10",
	"1e3",
	"1.0",
	"1,000",
	`${u(0x180e)}7`,
	`${u(0x200b)}7`,
	u(0x663),
];

function digitString(input: FuzzedDataProvider): string {
	const run =
		input.consumeIntegralInRange(0, 3) === 0
			? String(input.consumeIntegralInRange(0, 2 ** 31))
			: pick(DIGIT_RUNS, input);
	return `${pick(PAD, input)}${run}${pick(TAILS, input)}${pick(PAD, input)}`;
}

function pageValue(input: FuzzedDataProvider): unknown {
	switch (input.consumeIntegralInRange(0, 7)) {
		case 0:
			return undefined;
		case 1:
			return null;
		case 2:
			return input.consumeIntegralInRange(-3, 1200);
		case 3:
			return pick(NUMBERS, input);
		case 4:
		case 5:
			return digitString(input);
		case 6:
			return pick(ODD_VALUES, input);
		default:
			return input.consumeString(input.consumeIntegralInRange(0, 8));
	}
}

function isAsciiDigits(text: string): boolean {
	if (text.length === 0) return false;
	for (const char of text) {
		if (char < "0" || char > "9") return false;
	}
	return true;
}

function trimmed(text: string): string {
	let start = 0;
	let end = text.length;
	while (start < end && WHITESPACE.has(text[start] as string)) start += 1;
	while (end > start && WHITESPACE.has(text[end - 1] as string)) end -= 1;
	return text.slice(start, end);
}

type Expected = { ok: false } | { ok: true; value: number | undefined };

function expectedPage(value: unknown, min: number, max: number): Expected {
	if (value === undefined || value === null)
		return { ok: true, value: undefined };
	let n: number;
	if (typeof value === "number") {
		n = value;
	} else if (typeof value === "string" && isAsciiDigits(trimmed(value))) {
		n = Number(value);
	} else {
		return { ok: false };
	}
	return Number.isSafeInteger(n) && n >= min && n <= max
		? { ok: true, value: n }
		: { ok: false };
}

function checkPage(input: FuzzedDataProvider): void {
	const value = pageValue(input);
	const max = input.consumeBoolean()
		? 100
		: input.consumeIntegralInRange(1, 1000);
	const cases = [
		{
			name: "CurrentPageSchema",
			schema: CurrentPageSchema,
			expected: expectedPage(value, 0, Number.POSITIVE_INFINITY),
		},
		{
			name: `pageSizeSchema(${max})`,
			schema: pageSizeSchema(max),
			expected: expectedPage(value, 1, max),
		},
	];
	for (const { name, schema, expected } of cases) {
		const label = `${name} on ${typeof value === "string" ? JSON.stringify(value) : String(value)}`;
		const parsed = schema.safeParse(value);
		assert.equal(parsed.success, expected.ok, `${label}: verdict`);
		if (parsed.success && expected.ok) {
			assert.equal(parsed.data, expected.value, `${label}: value`);
		}
	}
}

// ---- path ids ------------------------------------------------------------

const ID_PIECES = [
	".",
	"..",
	"%2e",
	"%2E",
	"%252e",
	"%2",
	"%",
	"/",
	"\\",
	"?",
	"#",
	" ",
	"\n",
	"\0",
	u(0x7f),
	"a",
	"0",
	"-",
	"_",
	u(0xe9),
	u(0x65e5),
	u(0xd83d, 0xde00),
	u(0xd800),
];

const DOT_SPELLINGS = new Set([".", "..", "%2e", "%2e.", ".%2e", "%2e%2e"]);

function asciiLower(text: string): string {
	let out = "";
	for (const char of text) {
		out +=
			char >= "A" && char <= "Z"
				? String.fromCharCode(char.charCodeAt(0) + 32)
				: char;
	}
	return out;
}

function idValue(input: FuzzedDataProvider): unknown {
	switch (input.consumeIntegralInRange(0, 5)) {
		case 0: {
			const count = input.consumeIntegralInRange(0, 7);
			let out = "";
			for (let i = 0; i < count; i++) out += pick(ID_PIECES, input);
			return out;
		}
		case 1: {
			const edge = pick(
				[".", "..", "%2e", "%2E", ".%2e", "%2e.", "%2E%2e"],
				input,
			);
			return `${input.consumeString(1)}${edge}${input.consumeString(1)}`;
		}
		case 2:
			return pick(
				[undefined, null, 0, 1, true, [], ["a"], {}, "3fa85f64"],
				input,
			);
		default:
			return input.consumeString(input.consumeIntegralInRange(0, 12));
	}
}

function checkPathId(input: FuzzedDataProvider): void {
	const value = idValue(input);
	const label = `PathIdSchema on ${JSON.stringify(value)}`;
	const parsed = PathIdSchema.safeParse(value);
	const expected =
		typeof value === "string" &&
		value !== "" &&
		!DOT_SPELLINGS.has(asciiLower(value));
	assert.equal(parsed.success, expected, `${label}: verdict`);
	if (!parsed.success) return;
	assert.equal(parsed.data, value, `${label}: value changed`);
	let encoded: string;
	try {
		encoded = SEGMENT_ENCODER.encode(parsed.data);
	} catch (error) {
		// Only a lone surrogate makes the encoder throw.
		assert.ok(error instanceof URIError, `${label}: unexpected encode error`);
		return;
	}
	assert.ok(
		!/[/\\?#]/.test(encoded),
		`${label}: encoded id holds a delimiter: ${encoded}`,
	);
	assert.ok(
		!/^(?:\.|%2e){1,2}$/i.test(encoded),
		`${label}: encoded id is a dot segment: ${encoded}`,
	);
	const url = new URL(`https://h/base/${encoded}/x`);
	assert.deepEqual(
		url.pathname.split("/"),
		["", "base", encoded, "x"],
		`${label}: encoded id is not one path segment`,
	);
}

// ---- tool choice ---------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolChoiceValue(input: FuzzedDataProvider): unknown {
	if (input.consumeIntegralInRange(0, 7) === 0) {
		return pick([undefined, null, "auto", 5, [], ["auto"], true], input);
	}
	const out: Record<string, unknown> = {};
	const mode = pick(
		[
			"auto",
			"none",
			"function",
			"function",
			"AUTO",
			"",
			"required",
			1,
			null,
			undefined,
		],
		input,
	);
	if (mode !== undefined || input.consumeBoolean()) out.mode = mode;
	const name = pick(
		[
			undefined,
			undefined,
			"",
			"lookup",
			"x".repeat(300),
			5,
			null,
			["a"],
			"a b",
		],
		input,
	);
	if (name !== undefined || input.consumeBoolean()) out.function_name = name;
	if (input.consumeBoolean()) out.extra = input.consumeString(4);
	return out;
}

function checkToolChoice(input: FuzzedDataProvider): void {
	assert.equal(toPromptToolChoice(undefined), undefined, "undefined input");
	const value = toolChoiceValue(input);
	const label = `ToolChoiceSchema on ${JSON.stringify(value)}`;
	const parsed = ToolChoiceSchema.safeParse(value);

	let expected = false;
	if (isPlainObject(value)) {
		const { mode, function_name: name } = value;
		const nameOk = name === undefined || typeof name === "string";
		if (mode === "function") {
			expected = nameOk && typeof name === "string" && name !== "";
		} else if (mode === "auto" || mode === "none") {
			expected = name === undefined;
		}
	}
	assert.equal(parsed.success, expected, `${label}: verdict`);
	if (!parsed.success || !isPlainObject(value)) return;

	const out = toPromptToolChoice(parsed.data);
	if (value.mode === "function") {
		assert.deepEqual(
			out,
			{ type: "function", function: { name: value.function_name } },
			`${label}: function choice`,
		);
	} else {
		assert.equal(out, value.mode, `${label}: bare mode`);
	}
}

// ---- validation error guard ---------------------------------------------

interface Issue {
	message: string;
	path?: Array<string | number | { key: string }>;
}

function words(input: FuzzedDataProvider, secret: string): string {
	const count = input.consumeIntegralInRange(0, 5);
	let out = "";
	for (let i = 0; i < count; i++) {
		switch (input.consumeIntegralInRange(0, 4)) {
			case 0:
				out += secret;
				break;
			case 1:
				out += input.consumeString(input.consumeIntegralInRange(0, 10));
				break;
			case 2:
				out += pick([", ", ": ", " ", "+3 more", "tool x: ", u(0xd83d)], input);
				break;
			case 3:
				out += "y".repeat(input.consumeIntegralInRange(0, 120));
				break;
			default:
				out += `i${input.consumeIntegralInRange(0, 99)}`;
		}
	}
	return out;
}

function issueOf(input: FuzzedDataProvider, secret: string): Issue {
	const issue: Issue = { message: words(input, secret) };
	const pathKind = input.consumeIntegralInRange(0, 3);
	if (pathKind === 0) return issue;
	issue.path = [];
	if (pathKind === 1) return issue;
	const parts = input.consumeIntegralInRange(1, 4);
	for (let i = 0; i < parts; i++) {
		switch (input.consumeIntegralInRange(0, 2)) {
			case 0:
				issue.path.push(words(input, secret));
				break;
			case 1:
				issue.path.push(input.consumeIntegralInRange(0, 50));
				break;
			default:
				issue.path.push({ key: words(input, secret) });
		}
	}
	return issue;
}

function referenceIssue(issue: Issue): string {
	if (issue.path === undefined || issue.path.length === 0) return issue.message;
	const path = issue.path
		.map((part) => (typeof part === "object" ? part.key : String(part)))
		.join(".");
	return `${path}: ${issue.message}`;
}

function referenceClip(text: string): string {
	if (text.length <= MAX_VALIDATION_ERROR_CHARS) return text;
	let end = MAX_VALIDATION_ERROR_CHARS;
	const last = text.charCodeAt(end - 1);
	if (last >= 0xd800 && last <= 0xdbff) end -= 1;
	return `${text.slice(0, end)}...`;
}

function messageOf(
	input: FuzzedDataProvider,
	secret: string,
	toolName: string,
	output: boolean,
): string {
	const body = (): string => {
		if (input.consumeIntegralInRange(0, 3) === 0) {
			// A key that straddles the clip boundary.
			return `${"y".repeat(input.consumeIntegralInRange(1900, 2010))}${secret}`;
		}
		return words(input, secret);
	};
	const kind = output ? "Output" : "Input";
	switch (input.consumeIntegralInRange(0, 4)) {
		case 0:
		case 1:
			return `${kind} validation error: Invalid arguments for tool ${toolName}: ${body()}`;
		case 2:
			return body();
		case 3:
			return `Other validation error: Invalid arguments for tool ${toolName}: ${body()}`;
		default:
			return `${kind} validation error: ${body()}`;
	}
}

function referenceMessage(
	message: string,
	toolName: string,
	issues: readonly Issue[] | undefined,
	secret: string,
): string {
	let bounded = message;
	const marker = `tool ${toolName}: `;
	const at = message.indexOf(marker);
	const shaped =
		message.startsWith("Input validation error:") ||
		message.startsWith("Output validation error:");
	if (
		shaped &&
		at >= 0 &&
		issues !== undefined &&
		issues.length > MAX_VALIDATION_ISSUES
	) {
		const shown = issues
			.slice(0, MAX_VALIDATION_ISSUES)
			.map(referenceIssue)
			.join(", ");
		bounded = `${message.slice(0, at + marker.length)}${shown}, +${issues.length - MAX_VALIDATION_ISSUES} more`;
	}
	return referenceClip(bounded.split(secret).join("[REDACTED]"));
}

async function checkGuard(input: FuzzedDataProvider): Promise<void> {
	const secret = pick(SECRETS, input);
	const toolName = pick(["get_thing", "a:b", "x", "", `k${secret}`], input);
	const output = input.consumeBoolean();
	const count =
		pick([0, 1, 19, 20, 21, 22], input) +
		(input.consumeBoolean() ? 0 : input.consumeIntegralInRange(0, 40));
	const issues: Issue[] = [];
	for (let i = 0; i < count; i++) issues.push(issueOf(input, secret));
	const message = messageOf(input, secret, toolName, output);

	// How the schema answers when the guard re-runs it for the issue list.
	const schemaMode = input.consumeIntegralInRange(0, 4);
	let schema: unknown;
	let known: readonly Issue[] | undefined = issues;
	if (schemaMode === 0 || schemaMode === 1) {
		schema = { "~standard": { validate: async () => ({ issues }) } };
	} else if (schemaMode === 2) {
		schema = {
			"~standard": {
				validate: () => {
					throw new Error("validate threw");
				},
			},
		};
		known = undefined;
	} else if (schemaMode === 3) {
		schema = { "~standard": { validate: async () => ({}) } };
		known = undefined;
	} else {
		schema = undefined;
		known = undefined;
	}

	const code = input.consumeIntegralInRange(-32700, -32000);
	const data = { n: input.consumeIntegralInRange(0, 9) };
	const thrown = input.consumeIntegralInRange(0, 5);
	const passthrough = { passed: true };
	const plain = new Error(`plain ${secret}`);
	const failing = async () => {
		if (thrown === 4) throw plain;
		if (thrown === 5) return passthrough;
		throw new ProtocolError(code, message, data);
	};

	const root = Object.create(McpServer.prototype) as McpServer;
	const target = root as unknown as Record<string, unknown>;
	target.validateToolInput = failing;
	target.validateToolOutput = failing;
	// The guard is given a view, as registerAllTools does, and must wrap the
	// root the SDK's handler runs against. A second call must change nothing.
	guardValidationErrors(Object.create(root) as McpServer, [secret]);
	guardValidationErrors(root, []);

	const tool = { inputSchema: schema, outputSchema: schema };
	const run = target[output ? "validateToolOutput" : "validateToolInput"] as (
		...args: unknown[]
	) => Promise<unknown>;
	let outcome: unknown;
	let failed = false;
	try {
		outcome = await run.call(
			root,
			tool,
			output ? { structuredContent: {} } : {},
			toolName,
		);
	} catch (error) {
		failed = true;
		outcome = error;
	}

	if (thrown === 5) {
		assert.equal(failed, false, "a validator that resolves threw");
		assert.equal(outcome, passthrough, "a resolved result was replaced");
		return;
	}
	assert.equal(failed, true, "the guard swallowed a validation error");
	if (thrown === 4) {
		assert.equal(outcome, plain, "a plain error was not rethrown as is");
		return;
	}
	assert.ok(outcome instanceof ProtocolError, "not a ProtocolError");
	assert.equal(outcome.code, code, "code changed");
	assert.equal(outcome.data, data, "data changed");
	const expected = referenceMessage(message, toolName, known, secret);
	assert.equal(outcome.message, expected, "message differs from the reference");
	assert.ok(
		outcome.message.length <= MAX_VALIDATION_ERROR_CHARS + "...".length,
		`message is ${outcome.message.length} characters`,
	);
	// The scrub runs before the clip, so no 8-character window of the key may
	// survive, except one the surrounding text had before the key was planted.
	// The context is the message and every issue with the key blanked out.
	const original = [message, ...(known ?? []).map(referenceIssue)].join("\n");
	assertNoSecretWindow(
		outcome.message,
		secret,
		withoutSecrets(original, [secret]),
		"the guarded message",
	);
}

export async function fuzz(data: Buffer): Promise<void> {
	const input = new FuzzedDataProvider(data);
	switch (input.consumeIntegralInRange(0, 4)) {
		case 0:
			checkPage(input);
			break;
		case 1:
			checkPathId(input);
			break;
		case 2:
			checkToolChoice(input);
			break;
		default:
			await checkGuard(input);
	}
}
