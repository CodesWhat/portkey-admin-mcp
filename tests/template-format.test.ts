import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	detectTemplateFormat,
	MULTI_MESSAGE_TEMPLATE_FORMAT,
	PLAIN_TEMPLATE_FORMAT,
} from "../src/lib/template-format.js";

describe("detectTemplateFormat", () => {
	it("names a messages array whose first element has a role", () => {
		for (const template of [
			'[{"role":"user","content":"hi"}]',
			'[{"role":"user"}]',
			'  \n[{"role":"system"},{"content":"x"}]\t',
			'[{"role":"user"}] ',
		]) {
			assert.equal(
				detectTemplateFormat(template),
				MULTI_MESSAGE_TEMPLATE_FORMAT,
				template,
			);
		}
	});

	it("treats a first element that is null or a primitive as a plain string, not a crash", () => {
		for (const template of ["[null]", "[1]", '["user"]', "[true]", "[0]"]) {
			assert.doesNotThrow(() => detectTemplateFormat(template), template);
			assert.equal(detectTemplateFormat(template), PLAIN_TEMPLATE_FORMAT);
		}
	});

	it("treats an empty array, a missing or falsy role and a nested array as plain", () => {
		for (const template of [
			"[]",
			"[{}]",
			'[{"role":""}]',
			'[{"role":null}]',
			'[{"content":"x"}]',
			'[[{"role":"user"}]]',
			'[{"role":"user"}',
		]) {
			assert.equal(detectTemplateFormat(template), PLAIN_TEMPLATE_FORMAT);
		}
	});

	it("treats invalid JSON and text that does not start with [ as plain", () => {
		for (const template of [
			"",
			"   ",
			"Hello {{name}}",
			"[not json",
			'{"role":"user"}',
			'x[{"role":"user"}]',
		]) {
			assert.equal(detectTemplateFormat(template), PLAIN_TEMPLATE_FORMAT);
		}
	});

	it("treats a value that is not a string as plain", () => {
		for (const template of [
			undefined,
			null,
			0,
			1,
			true,
			[],
			[{ role: "user" }],
			{ role: "user" },
		]) {
			assert.equal(detectTemplateFormat(template), PLAIN_TEMPLATE_FORMAT);
		}
	});
});
