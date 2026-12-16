import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	CONFIG_NOT_JSON_MESSAGE,
	CONFIG_NOT_OBJECT_MESSAGE,
	type ConfigDetails,
	parseConfigValue,
} from "../src/services/configs.service.js";
import { assertNoSecretWindow, WINDOW_LENGTH } from "./lib/secret-windows.js";

// Coverage-guided fuzz target for parseConfigValue in
// src/services/configs.service.ts, which turns the `config` field of a Portkey
// get_config or list_config_versions response into an object. Portkey sends it
// as a JSON string, and a config can hold provider credentials. The input is
// raw text, a config with a secret planted in it and then damaged (cut off,
// trailing text, wrong top-level type), or a value that is not a string.
//
// Invariants (the expectation is worked out here from JSON.parse on its own,
// not by copying the function):
//   - A string, with "" standing for "{}", gives a plain object (prototype
//     Object.prototype, "[object Object]") equal to JSON.parse of it.
//   - Text that is not JSON throws exactly CONFIG_NOT_JSON_MESSAGE. Text that
//     is JSON but not an object (null, an array, a number, a string, a
//     boolean) throws exactly CONFIG_NOT_OBJECT_MESSAGE. Both are plain Error
//     objects with no `cause`.
//   - The thrown message carries no 8-character window of the input, except
//     one that the two fixed messages already contain, so a V8 parse error
//     that quotes a slice of the config can never get through.
//   - An object passes through as the same object, and null or undefined give
//     an empty object.
//   - Nothing the input names, __proto__ included, pollutes Object.prototype.

const FIXED_TEXT = `${CONFIG_NOT_JSON_MESSAGE}\n${CONFIG_NOT_OBJECT_MESSAGE}`;

function expectedOutcome(
	text: string,
): { value: Record<string, unknown> } | { message: string } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text === "" ? "{}" : text);
	} catch {
		return { message: CONFIG_NOT_JSON_MESSAGE };
	}
	if (Object.prototype.toString.call(parsed) !== "[object Object]") {
		return { message: CONFIG_NOT_OBJECT_MESSAGE };
	}
	return { value: parsed as Record<string, unknown> };
}

function checkString(text: string): void {
	const expected = expectedOutcome(text);
	if ("message" in expected) {
		let thrown: unknown;
		try {
			parseConfigValue(text);
		} catch (error) {
			thrown = error;
		}
		assert.ok(thrown instanceof Error, "expected an Error to be thrown");
		assert.equal(Object.getPrototypeOf(thrown), Error.prototype);
		assert.equal(thrown.message, expected.message);
		assert.equal(Object.hasOwn(thrown, "cause"), false);
		assert.equal(thrown.cause, undefined);
		// Text under one window long can't leak a window; a short input such as
		// "a" is trivially inside the fixed message.
		if (text.length >= WINDOW_LENGTH) {
			assertNoSecretWindow(
				thrown.message,
				text,
				FIXED_TEXT,
				"the error message",
			);
		}
		return;
	}
	const result = parseConfigValue(text);
	assert.equal(Object.getPrototypeOf(result), Object.prototype);
	assert.deepEqual(result, expected.value);
}

function plantedConfig(input: FuzzedDataProvider): string {
	const secret = input.consumeString(input.consumeIntegralInRange(8, 40));
	const quoted = JSON.stringify(secret);
	const shapes = [
		`{"api_key":${quoted}`,
		`{"api_key":${quoted}}`,
		`{"api_key":${quoted}} tail`,
		`{"api_key":${quoted},}`,
		`{"retry":{"attempts":3},"override_params":{"key":${quoted}}}`,
		`[${quoted}]`,
		quoted,
		secret,
		`{"api_key":${secret}}`,
		`{'api_key':'${secret}'}`,
		`  {"strategy":{"mode":"single"},"targets":[{"api_key":${quoted}}]}\n`,
	];
	const text = shapes[input.consumeIntegralInRange(0, shapes.length - 1)] ?? "";
	return input.consumeBoolean()
		? text
		: text.slice(0, input.consumeIntegralInRange(0, text.length));
}

function nonString(input: FuzzedDataProvider): void {
	const kind = input.consumeIntegralInRange(0, 3);
	if (kind === 0) {
		assert.deepEqual(parseConfigValue(null), {});
		return;
	}
	if (kind === 1) {
		assert.deepEqual(parseConfigValue(undefined), {});
		return;
	}
	const object = {
		[input.consumeString(6)]: input.consumeString(12),
		nested: { list: [1, 2, 3] },
	} as unknown as ConfigDetails;
	assert.equal(parseConfigValue(object), object);
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const mode = input.consumeIntegralInRange(0, 2);
	if (mode === 0) {
		checkString(input.consumeRemainingAsString());
	} else if (mode === 1) {
		checkString(plantedConfig(input));
	} else {
		nonString(input);
	}
	assert.equal(({} as Record<string, unknown>).polluted, undefined);
	assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
}
