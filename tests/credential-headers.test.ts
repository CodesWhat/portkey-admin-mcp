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

describe("isCredentialHeaderName without a listed word", () => {
	const credentialNames = [
		"Ocp-Apim-Subscription-Key",
		"x-auth-key",
		"x-functions-key",
		"x-goog-api-key",
		"x-ms-encryption-key",
		"x-amz-server-side-encryption-customer-key",
		"apikey",
		"APIKEY",
		"x-apikey",
		"x-access-key",
		"x_access_key",
		"x-subscriptionkey",
		"key",
		"Key",
		"x-signature",
		"x-hub-signature-256",
		"X-Amz-Signature",
		"x-session-id",
		"Mcp-Session-Id",
		"x-session",
		"x-cookie",
		"cookie2",
		"x-cloud-cookie",
	];
	const plainNames = [
		"x-idempotency-key",
		"Idempotency-Key",
		"x-cache-key",
		"x_partition_key",
		"x-sort-key",
		"x-routing-key",
		"x-shard-key",
		"x-monkey",
		"keyboard-layout",
		"x-key-id",
		"x-keyed-by",
		"x-request-id",
		"x-portkey-config",
		"x-portkey-trace-id",
	];

	it("masks names whose last word is key, or that join to a key phrase", () => {
		for (const name of credentialNames) {
			assert.equal(isCredentialHeaderName(name), true, name);
			assert.equal(isCredentialHeaderName(name.toUpperCase()), true, name);
		}
	});

	it("leaves non-secret key headers and look-alikes alone", () => {
		for (const name of plainNames) {
			assert.equal(isCredentialHeaderName(name), false, name);
			assert.equal(isCredentialHeaderName(name.toUpperCase()), false, name);
		}
	});

	it("still masks an idempotency or cache name that also names a credential", () => {
		for (const name of [
			"x-idempotency-api-key",
			"x-cache-secret-key",
			"x-cache-access-key",
			"x-partition-token",
		]) {
			assert.equal(isCredentialHeaderName(name), true, name);
		}
	});

	it("masks them in a header map and keeps the other headers", () => {
		const headers = {
			"Ocp-Apim-Subscription-Key": "SECRET-APIM",
			"x-functions-key": "SECRET-FN",
			"x-idempotency-key": "idem-1",
			"x-request-id": "req-1",
		};
		assert.deepEqual(redactCredentialHeaders(headers), {
			"Ocp-Apim-Subscription-Key": MASK,
			"x-functions-key": MASK,
			"x-idempotency-key": "idem-1",
			"x-request-id": "req-1",
		});
	});
});

describe("x-portkey-config header", () => {
	const inlineConfig = {
		strategy: { mode: "fallback" },
		retry: { attempts: 3 },
		targets: [
			{
				provider: "openai",
				api_key: "SECRET-CFG-1",
				override_params: { model: "gpt-4o" },
			},
			{
				virtual_key: "vk-slug",
				custom_headers: { "x-upstream": "SECRET-CFG-2" },
			},
		],
	};
	const maskedConfig = {
		strategy: { mode: "fallback" },
		retry: { attempts: 3 },
		targets: [
			{
				provider: "openai",
				api_key: MASK,
				override_params: { model: "gpt-4o" },
			},
			{ virtual_key: "vk-slug", custom_headers: { "x-upstream": MASK } },
		],
	};

	it("is not a credential name, so a config id passes through", () => {
		assert.equal(isCredentialHeaderName("x-portkey-config"), false);
		for (const id of ["pc-abc123", "my-config-slug", "", "42", "[1,2]"]) {
			const headers = { "x-portkey-config": id, accept: "*/*" };
			assert.deepEqual(redactCredentialHeaders(headers), headers, id);
		}
	});

	it("masks credentials inside an inline JSON config", () => {
		const headers = {
			"x-portkey-config": JSON.stringify(inlineConfig),
			accept: "*/*",
		};
		const snapshot = structuredClone(headers);

		const result = redactCredentialHeaders(headers) as Record<string, string>;

		assert.ok(!JSON.stringify(result).includes("SECRET-CFG"));
		assert.deepEqual(
			JSON.parse(result["x-portkey-config"] as string),
			maskedConfig,
		);
		assert.equal(result.accept, "*/*");
		assert.deepEqual(headers, snapshot, "input must not be mutated");
	});

	it("matches the name whatever the case and separator", () => {
		for (const name of [
			"X-Portkey-Config",
			"X_PORTKEY_CONFIG",
			"x-portkey-config",
		]) {
			const result = redactCredentialHeaders({
				[name]: JSON.stringify(inlineConfig),
			}) as Record<string, string>;
			assert.ok(!JSON.stringify(result).includes("SECRET-CFG"), name);
			assert.deepEqual(JSON.parse(result[name] as string), maskedConfig, name);
		}
	});

	it("masks a config that arrives already parsed", () => {
		assert.deepEqual(
			redactCredentialHeaders({ "x-portkey-config": inlineConfig }),
			{ "x-portkey-config": maskedConfig },
		);
	});

	it("keeps a credential-free inline config byte for byte", () => {
		const pretty = JSON.stringify({ strategy: { mode: "single" } }, null, 2);
		assert.deepEqual(redactCredentialHeaders({ "x-portkey-config": pretty }), {
			"x-portkey-config": pretty,
		});
	});

	it("masks it in a gateway log and in audit request_headers", () => {
		const raw = JSON.stringify(inlineConfig);
		const log = redactLogHeaders({
			request: { headers: { "x-portkey-config": raw } },
		}) as { request: { headers: Record<string, string> } };
		assert.ok(!JSON.stringify(log).includes("SECRET-CFG"));
		assert.deepEqual(
			JSON.parse(log.request.headers["x-portkey-config"] as string),
			maskedConfig,
		);

		const audit = redactAuditRequestHeaders(
			JSON.stringify({ "x-portkey-config": raw }),
		) as string;
		assert.ok(!audit.includes("SECRET-CFG"));
		assert.deepEqual(
			JSON.parse(JSON.parse(audit)["x-portkey-config"] as string),
			maskedConfig,
		);
	});
});
