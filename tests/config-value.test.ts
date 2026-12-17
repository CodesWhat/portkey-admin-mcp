import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	CONFIG_NOT_JSON_MESSAGE,
	CONFIG_NOT_OBJECT_MESSAGE,
	type ConfigDetails,
	ConfigsService,
	parseConfigValue,
} from "../src/services/configs.service.js";

const SECRET = "sk-live-abcdef0123456789";
const BASE_URL = "https://api.example.com/v1";

let originalFetch: typeof globalThis.fetch;
let nextBody: unknown = {};

function respondWithVersions(configs: unknown[]): void {
	nextBody = {
		object: "list",
		total: configs.length,
		data: configs.map((config, index) => ({
			version_id: `version-${index}`,
			config,
			created_at: "2026-08-01T00:00:00Z",
			updated_by: "user-1",
		})),
	};
}

function thrownBy(fn: () => unknown): Error {
	try {
		fn();
	} catch (error) {
		assert.ok(error instanceof Error);
		return error;
	}
	assert.fail("expected an error");
}

describe("parseConfigValue", () => {
	it("parses a JSON object string and treats an empty string as {}", () => {
		assert.deepEqual(parseConfigValue('{"retry":{"attempts":3}}'), {
			retry: { attempts: 3 },
		});
		assert.deepEqual(parseConfigValue(""), {});
		assert.deepEqual(parseConfigValue(" {} "), {});
	});

	it("passes an object through as it was and turns null or undefined into {}", () => {
		const config = { retry: { attempts: 3 } } as ConfigDetails;
		assert.equal(parseConfigValue(config), config);
		assert.deepEqual(parseConfigValue(null), {});
		assert.deepEqual(parseConfigValue(undefined), {});
	});

	it("throws a fixed message for invalid JSON, with no input text and no cause", () => {
		for (const text of [
			`{"api_key":"${SECRET}"`,
			`{"api_key":"${SECRET}"} tail`,
			`{"api_key":${SECRET}}`,
			SECRET,
			"   ",
			"{'a':1}",
		]) {
			const error = thrownBy(() => parseConfigValue(text));
			assert.equal(error.message, CONFIG_NOT_JSON_MESSAGE, text);
			assert.equal(error.name, "Error");
			assert.equal(Object.hasOwn(error, "cause"), false);
			assert.equal(error.message.includes(SECRET.slice(0, 8)), false);
		}
	});

	it("throws a fixed message for JSON that is not an object", () => {
		for (const text of [
			"null",
			"[]",
			`["${SECRET}"]`,
			"[{}]",
			"0",
			"12.5",
			"true",
			`"${SECRET}"`,
		]) {
			const error = thrownBy(() => parseConfigValue(text));
			assert.equal(error.message, CONFIG_NOT_OBJECT_MESSAGE, text);
			assert.equal(Object.hasOwn(error, "cause"), false);
			assert.equal(error.message.includes(SECRET.slice(0, 8)), false);
		}
	});

	it("uses these exact messages", () => {
		assert.equal(
			CONFIG_NOT_JSON_MESSAGE,
			"Portkey returned a config that is not valid JSON",
		);
		assert.equal(
			CONFIG_NOT_OBJECT_MESSAGE,
			"Portkey returned a config that is not a JSON object",
		);
	});

	it("keeps own __proto__ keys as data and leaves the prototype alone", () => {
		const result = parseConfigValue('{"__proto__":{"polluted":1}}');
		assert.equal(Object.getPrototypeOf(result), Object.prototype);
		assert.equal(({} as Record<string, unknown>).polluted, undefined);
	});
});

describe("ConfigsService.listConfigVersions", () => {
	beforeEach(() => {
		originalFetch = globalThis.fetch;
		globalThis.fetch = (async () =>
			Response.json(nextBody, { status: 200 })) as typeof globalThis.fetch;
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	it("rejects a malformed config with the fixed message and none of its text", async () => {
		respondWithVersions([`{"api_key":"${SECRET}"`]);
		const service = new ConfigsService("test-key", BASE_URL);
		await assert.rejects(
			() => service.listConfigVersions("cfg"),
			(error: unknown) => {
				assert.ok(error instanceof Error);
				assert.equal(
					error.message,
					"Portkey returned a config that is not valid JSON",
				);
				assert.equal(error.message.includes(SECRET.slice(0, 8)), false);
				assert.equal(Object.hasOwn(error, "cause"), false);
				return true;
			},
		);
	});

	it("turns an empty string config into {}", async () => {
		respondWithVersions([""]);
		const service = new ConfigsService("test-key", BASE_URL);
		const result = await service.listConfigVersions("cfg");
		assert.deepEqual(result.data[0]?.config, {});
	});

	it("parses a valid object config string", async () => {
		respondWithVersions(['{"retry":{"attempts":3}}']);
		const service = new ConfigsService("test-key", BASE_URL);
		const result = await service.listConfigVersions("cfg");
		assert.deepEqual(result.data[0]?.config, { retry: { attempts: 3 } });
	});
});
