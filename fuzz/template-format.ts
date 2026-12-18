import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	detectTemplateFormat,
	MULTI_MESSAGE_TEMPLATE_FORMAT,
	PLAIN_TEMPLATE_FORMAT,
} from "../src/lib/template-format.js";

// Coverage-guided fuzz target for detectTemplateFormat in
// src/lib/template-format.ts, the check get_prompt uses to tell a messages
// array template from a plain string. The template comes from Portkey, so it
// is any string, or something that is not a string at all. The input is raw
// text, a template built from JSON pieces (brackets, role members, null,
// numbers, white space), or a non-string value.
//
// Invariants (the predicate below is written out on its own, not as a copy of
// the function):
//   - Nothing throws, whatever the input. A first element of null or a
//     number is caught by the function's own try, not a crash.
//   - The result is exactly one of the two format strings.
//   - It is the multi-message string if and only if the trimmed text starts
//     with "[", JSON.parse gives a non-empty array, element 0 is a non-null
//     object and its role is truthy.
//   - White space around the template changes nothing.

const PIECES = [
	"[",
	"]",
	"{",
	"}",
	",",
	":",
	" ",
	"\n",
	"\t",
	" ",
	"﻿",
	'"role"',
	'"user"',
	'"role":"user"',
	'"role":""',
	'"role":0',
	'"role":null',
	'"content"',
	'"__proto__"',
	"null",
	"true",
	"false",
	"0",
	"1",
	'""',
	"[]",
	"{}",
	"[null]",
	'[{"role":"user"}]',
];

function expectMulti(template: unknown): boolean {
	if (typeof template !== "string") return false;
	const text = template.trim();
	if (text.charAt(0) !== "[") return false;
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return false;
	}
	if (!Array.isArray(value) || value.length === 0) return false;
	const first: unknown = value[0];
	if (typeof first !== "object" || first === null) return false;
	return Boolean((first as { role?: unknown }).role);
}

function nonString(input: FuzzedDataProvider): unknown {
	const values: unknown[] = [
		undefined,
		null,
		0,
		1,
		Number.NaN,
		true,
		false,
		[],
		["[", "x"],
		{ role: "user" },
		[{ role: "user" }],
		() => "[]",
		Symbol("template"),
		10n,
	];
	return values[input.consumeIntegralInRange(0, values.length - 1)];
}

function check(template: unknown): void {
	const out = detectTemplateFormat(template);
	assert.ok(
		out === PLAIN_TEMPLATE_FORMAT || out === MULTI_MESSAGE_TEMPLATE_FORMAT,
		`unexpected result ${String(out)}`,
	);
	assert.equal(
		out === MULTI_MESSAGE_TEMPLATE_FORMAT,
		expectMulti(template),
		`wrong verdict for ${typeof template === "string" ? JSON.stringify(template) : typeof template}`,
	);
	if (typeof template === "string") {
		assert.equal(detectTemplateFormat(` \n\t${template}\r\n `), out);
	}
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const mode = input.consumeIntegralInRange(0, 2);
	if (mode === 0) {
		check(input.consumeRemainingAsString());
		return;
	}
	if (mode === 1) {
		const count = input.consumeIntegralInRange(0, 24);
		let text = "";
		for (let i = 0; i < count; i++) {
			text += PIECES[input.consumeIntegralInRange(0, PIECES.length - 1)];
		}
		check(text);
		return;
	}
	check(nonString(input));
}
