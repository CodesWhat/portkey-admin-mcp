import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	isCredentialHeaderName,
	redactAuditRequestHeaders,
	redactCredentialHeaders,
	redactLogHeaders,
} from "../src/lib/credential-redaction.js";

const MASK = "[REDACTED]";

describe("isCredentialHeaderName", () => {
	const credentialNames = [
		"Authorization",
		"Proxy-Authorization",
		"Cookie",
		"Set-Cookie",
		"x-api-key",
		"api-key",
		"x-portkey-api-key",
		"x-portkey-virtual-key",
		"x-goog-api-key",
		"x-amz-security-token",
		"x-portkey-aws-secret-access-key",
		"x-auth-token",
	];
	const plainNames = [
		"Content-Type",
		"Content-Length",
		"Accept",
		"User-Agent",
		"x-portkey-trace-id",
		"x-portkey-span-id",
		"x-portkey-provider",
		"x-request-id",
		"x-ratelimit-remaining-tokens",
		"x-token-count",
	];

	it("matches credential names whatever the case", () => {
		for (const name of credentialNames) {
			for (const variant of [name, name.toUpperCase(), name.toLowerCase()]) {
				assert.equal(isCredentialHeaderName(variant), true, variant);
			}
		}
	});

	it("leaves ordinary headers alone", () => {
		for (const name of plainNames) {
			assert.equal(isCredentialHeaderName(name), false, name);
		}
	});
});

describe("redactCredentialHeaders", () => {
	it("masks credential values, keeps the rest and the original spelling", () => {
		const headers = {
			AUTHORIZATION: "Bearer secret",
			"Content-Type": "application/json",
			"X-Portkey-Api-Key": "pk-secret",
			"set-cookie": ["a=1", "b=2"],
			"x-portkey-trace-id": "trace-1",
		};
		const snapshot = structuredClone(headers);

		const result = redactCredentialHeaders(headers);

		assert.deepEqual(result, {
			AUTHORIZATION: MASK,
			"Content-Type": "application/json",
			"X-Portkey-Api-Key": MASK,
			"set-cookie": MASK,
			"x-portkey-trace-id": "trace-1",
		});
		assert.deepEqual(Object.keys(result as object), Object.keys(headers));
		assert.deepEqual(headers, snapshot, "input must not be mutated");
	});

	it("passes non-objects through", () => {
		assert.equal(redactCredentialHeaders(undefined), undefined);
		assert.equal(redactCredentialHeaders(null), null);
		assert.equal(
			redactCredentialHeaders("Authorization: x"),
			"Authorization: x",
		);
		const list = [{ Authorization: "x" }];
		assert.equal(redactCredentialHeaders(list), list);
	});
});

describe("redactLogHeaders", () => {
	it("masks every headers and portkeyHeaders map but never a body", () => {
		const log = {
			request: {
				headers: { Authorization: "a", Accept: "*/*" },
				portkeyHeaders: { "x-portkey-api-key": "b", "x-portkey-trace-id": "t" },
				body: { headers: { Authorization: "kept" } },
			},
			response: { headers: { "Set-Cookie": "c" } },
			nested: [{ headers: { cookie: "d", "x-keep": "1" } }],
			headers: "not a map",
		};

		assert.deepEqual(redactLogHeaders(log), {
			request: {
				headers: { Authorization: MASK, Accept: "*/*" },
				portkeyHeaders: {
					"x-portkey-api-key": MASK,
					"x-portkey-trace-id": "t",
				},
				body: { headers: { Authorization: "kept" } },
			},
			response: { headers: { "Set-Cookie": MASK } },
			nested: [{ headers: { cookie: MASK, "x-keep": "1" } }],
			headers: "not a map",
		});
	});

	it("passes values that are not logs through", () => {
		assert.equal(redactLogHeaders(undefined), undefined);
		assert.equal(redactLogHeaders("text"), "text");
		assert.deepEqual(redactLogHeaders([]), []);
	});
});

describe("redactAuditRequestHeaders", () => {
	it("masks a parseable string and re-stringifies it", () => {
		assert.equal(
			redactAuditRequestHeaders('{"Authorization":"x","accept":"*/*"}'),
			'{"Authorization":"[REDACTED]","accept":"*/*"}',
		);
	});

	it("returns the original string when it can't parse or holds no credential", () => {
		for (const raw of [
			"{not json",
			"",
			"null",
			"42",
			'["Authorization"]',
			'{ "accept" : "*/*" }',
		]) {
			assert.equal(redactAuditRequestHeaders(raw), raw);
		}
	});

	it("masks a header map that arrives already parsed, and ignores other types", () => {
		assert.deepEqual(redactAuditRequestHeaders({ Cookie: "x", a: "1" }), {
			Cookie: MASK,
			a: "1",
		});
		assert.equal(redactAuditRequestHeaders(undefined), undefined);
		assert.equal(redactAuditRequestHeaders(7), 7);
	});
});
