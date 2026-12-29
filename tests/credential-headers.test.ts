import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fc from "fast-check";
import {
	assertNoRedactedMarkers,
	diffRedacted,
	encodedUrlSecrets,
	findRedactedMarkers,
	isCredentialHeaderName,
	isRedactedKey,
	redactAuditQueryParams,
	redactAuditRequestBody,
	redactAuditRequestHeaders,
	redactCredentialHeaders,
	redactCredentials,
	redactLogHeaders,
	urlSecrets,
	wholeUrlSecrets,
} from "../src/lib/credential-redaction.js";

// MT37 (first sharded run 49544165726 on dev/0.16 at ea88621) left 39
// survivors in src/lib/credential-redaction.ts. 4 (285, 423, 477 and 557, the
// depth cap and `depth + 1` mutants) were already killed by the CV35 tests
// that landed after that run. 25 are killed in the "MT37" blocks at the bottom
// of this file. These 10 cannot change observable behaviour, so they have no
// test. Line numbers are those of that run.
//
// - 31 `/[_\-.\s]+/` to `/[_\-.\s]/` in keyWords: the split then yields empty
//   words between adjacent separators, and the `.filter(Boolean)` on the next
//   line drops them.
// - 44 `word.length > 5` to true: a word of 5 or fewer characters that ends in
//   "token" is "token", which the first operand of the `&&` already handles.
// - 51 `next === undefined` to false: `TOKEN_NON_SECRET_NEXT.has(undefined)` is
//   false, so `!has(next)` is true for a missing next word anyway.
// - 230 `end < value.length` to `<=`: charAt(length) is "", which matches no
//   authority terminator, so `end` steps once past the string. The slice that
//   follows clamps it, and `end` isn't read again.
// - 243 `copied === 0` to false: `out` is only appended to together with
//   `copied` moving off 0, so at 0 `out + value.slice(0)` is `value`.
// - 429 `value && typeof value === "object"` to true: the values left at that
//   point (numbers, booleans, null, undefined) come back unchanged from
//   maskHeaderObject too.
// - 504 the `catch` body in redactCredentialHeadersAt to `{}`: `parsed` stays
//   undefined and the check on the next line returns `headers` as well.
// - 507 `!Array.isArray(parsed) && !isPlainObject(parsed)` to false: a JSON
//   scalar then goes through redactHeaderStructure, which hands it back, and
//   its serialisation equals itself, so `headers` is returned.
// - 553 `typeof value === "string"` to true, in redactLogNode: a non-string
//   header map reaches redactAuditHeadersAt, which skips the JSON check for a
//   non-string and calls the same redactCredentialHeadersAt at the same depth
//   as the branch below it. A scalar comes back as it is from both.
// - 556 `Array.isArray(value) || isPlainObject(value)` to true: a scalar goes
//   to redactCredentialHeadersAt, which returns it as it is, the same value
//   redactLogNode returns for it.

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
			headers: "[1, 2]",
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
			headers: "[1, 2]",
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

	it("returns the original string when it holds no credential", () => {
		for (const raw of [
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

	it("ignores letter case inside a word", () => {
		for (const name of [
			"x-functions-kEy",
			"x-auth-kEY",
			"x-auth-tOken",
			"X-Amz-Security-ToKen",
			"Ocp-Apim-SubscriptioN-Key",
			"x-FUNCTIONS-keY",
			"X_Ms_Blob_kEy",
		]) {
			assert.equal(isCredentialHeaderName(name), true, name);
		}
		for (const name of [
			"x-idempotency-kEy",
			"x-cAche-key",
			"X-CACHE-kEY",
			"x-pArtition-key",
		]) {
			assert.equal(isCredentialHeaderName(name), false, name);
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

describe("header shapes other than a map", () => {
	const configJson = JSON.stringify({ targets: [{ api_key: "SECRET-CFG-9" }] });
	const maskedConfigJson = JSON.stringify({ targets: [{ api_key: MASK }] });
	const mapForm = {
		Authorization: "Bearer SECRET-A",
		"Content-Type": "application/json",
		"Ocp-Apim-Subscription-Key": "SECRET-B",
		"x-portkey-config": configJson,
	};
	const maskedMap = {
		Authorization: MASK,
		"Content-Type": "application/json",
		"Ocp-Apim-Subscription-Key": MASK,
		"x-portkey-config": maskedConfigJson,
	};
	const pairs = Object.entries(mapForm);
	const maskedPairs = Object.entries(maskedMap);
	const nameValue = pairs.map(([name, value]) => ({ name, value }));
	const maskedNameValue = maskedPairs.map(([name, value]) => ({ name, value }));
	const keyValue = pairs.map(([key, value]) => ({ key, value }));
	const maskedKeyValue = maskedPairs.map(([key, value]) => ({ key, value }));

	function headersOf(log: unknown): unknown {
		return (log as { request: { headers: unknown } }).request.headers;
	}

	it("masks a JSON string of a header object, and keeps the rest of the string", () => {
		const raw = JSON.stringify(mapForm);
		const result = headersOf(redactLogHeaders({ request: { headers: raw } }));
		assert.equal(typeof result, "string");
		assert.deepEqual(JSON.parse(result as string), maskedMap);
		assert.ok(!(result as string).includes("SECRET"));
	});

	it("masks a JSON string of an array of pairs or of name/value objects", () => {
		for (const [input, expected] of [
			[pairs, maskedPairs],
			[nameValue, maskedNameValue],
			[keyValue, maskedKeyValue],
		] as const) {
			const result = headersOf(
				redactLogHeaders({ request: { headers: JSON.stringify(input) } }),
			);
			assert.deepEqual(JSON.parse(result as string), expected);
		}
	});

	it("masks an array of [name, value] pairs", () => {
		const input = structuredClone(pairs);
		const result = headersOf(redactLogHeaders({ request: { headers: input } }));
		assert.deepEqual(result, maskedPairs);
		assert.deepEqual(input, pairs, "input must not be mutated");
	});

	it("masks an array of {name, value} and {key, value} objects", () => {
		assert.deepEqual(
			headersOf(redactLogHeaders({ request: { headers: nameValue } })),
			maskedNameValue,
		);
		assert.deepEqual(
			headersOf(redactLogHeaders({ request: { headers: keyValue } })),
			maskedKeyValue,
		);
	});

	it("keeps extra fields on an object entry and masks every value of a long pair", () => {
		assert.deepEqual(
			redactCredentialHeaders([
				{ name: "Cookie", value: "a=1", note: "kept" },
				["Set-Cookie", "a=1", "b=2"],
			]),
			[
				{ name: "Cookie", value: MASK, note: "kept" },
				["Set-Cookie", MASK, MASK],
			],
		);
	});

	it("masks portkeyHeaders in every shape too", () => {
		const result = redactLogHeaders({
			portkeyHeaders: JSON.stringify(mapForm),
			request: { portkeyHeaders: pairs },
		}) as { portkeyHeaders: string; request: { portkeyHeaders: unknown } };
		assert.deepEqual(JSON.parse(result.portkeyHeaders), maskedMap);
		assert.deepEqual(result.request.portkeyHeaders, maskedPairs);
	});

	it("returns unknown shapes unchanged", () => {
		const unknownShapes: unknown[] = [
			"Authorization: SECRET-RAW",
			"not json",
			"",
			"42",
			'"Authorization"',
			"null",
			42,
			null,
			true,
			[],
			["Authorization"],
			[["Authorization"]],
			[[1, 2]],
			[{ name: "Authorization" }],
			[{ name: 1, value: "x" }],
			[null, 4, "x"],
			JSON.stringify([["Authorization"]]),
			JSON.stringify({ accept: "*/*" }, null, 2),
		];
		// A log masks a non-empty string that isn't valid JSON whole; every other
		// shape comes back as it was.
		const notJson = (shape: unknown): boolean => {
			if (typeof shape !== "string" || shape === "") return false;
			try {
				JSON.parse(shape);
				return false;
			} catch {
				return true;
			}
		};
		for (const shape of unknownShapes) {
			assert.deepEqual(redactCredentialHeaders(shape), shape, String(shape));
			assert.deepEqual(
				headersOf(redactLogHeaders({ request: { headers: shape } })),
				notJson(shape) ? MASK : shape,
				String(shape),
			);
		}
		const list = [{ Authorization: "x" }];
		assert.equal(redactCredentialHeaders(list), list);
	});

	it("masks audit request_headers that parse to an array", () => {
		for (const input of [pairs, nameValue, keyValue]) {
			const result = redactAuditRequestHeaders(JSON.stringify(input));
			assert.equal(typeof result, "string");
			assert.ok(!(result as string).includes("SECRET"));
			assert.deepEqual(
				JSON.parse(result as string),
				input === pairs
					? maskedPairs
					: input === nameValue
						? maskedNameValue
						: maskedKeyValue,
			);
		}
		assert.deepEqual(redactAuditRequestHeaders(pairs), maskedPairs);
	});

	it("is idempotent for every shape", () => {
		for (const input of [
			mapForm,
			pairs,
			nameValue,
			keyValue,
			JSON.stringify(mapForm),
			JSON.stringify(pairs),
		]) {
			const once = redactCredentialHeaders(input);
			assert.deepEqual(redactCredentialHeaders(once), once);
		}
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

	it("masks a truncated or malformed inline config and keeps a plain config slug", () => {
		const truncated = '{"provider":"openai","api_key":"sk-TRUNC-SECRET-1';
		const truncatedArray = '[{"provider":"openai","api_key":"sk-TRUNC-SECRET-2';
		const padded = `  \n${truncated}`;
		for (const raw of [truncated, truncatedArray, padded]) {
			const result = redactCredentialHeaders({
				"x-portkey-config": raw,
				accept: "*/*",
			}) as Record<string, string>;
			assert.equal(result["x-portkey-config"], MASK, raw);
			assert.equal(result.accept, "*/*");
		}

		const inArray = redactCredentialHeaders({
			"x-portkey-config": ["pc-abc123", truncated],
		}) as { "x-portkey-config": unknown[] };
		assert.deepEqual(inArray["x-portkey-config"], ["pc-abc123", MASK]);

		const log = redactLogHeaders({
			request: { headers: { "x-portkey-config": truncated } },
			response: { headers: [["x-portkey-config", truncated, "pc-abc123"]] },
		}) as {
			request: { headers: Record<string, string> };
			response: { headers: [string, string, string][] };
		};
		assert.ok(!JSON.stringify(log).includes("SECRET"));
		assert.equal(log.request.headers["x-portkey-config"], MASK);
		assert.deepEqual(log.response.headers, [
			["x-portkey-config", MASK, "pc-abc123"],
		]);

		for (const id of ["pc-abc123", "my-config-slug", "pc-{abc", "default"]) {
			const headers = { "x-portkey-config": id };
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

	it("masks an inline config in every element of an array value", () => {
		const raw = JSON.stringify(inlineConfig);
		const rawMasked = JSON.stringify(maskedConfig);
		const result = redactCredentialHeaders({
			"x-portkey-config": ["pc-abc", raw, inlineConfig],
		}) as { "x-portkey-config": unknown[] };

		assert.ok(!JSON.stringify(result).includes("SECRET-CFG"));
		assert.equal(result["x-portkey-config"][0], "pc-abc");
		assert.deepEqual(
			JSON.parse(result["x-portkey-config"][1] as string),
			JSON.parse(rawMasked),
		);
		assert.deepEqual(result["x-portkey-config"][2], maskedConfig);
	});

	it("masks an inline config in any value of a [name, ...values] pair", () => {
		const raw = JSON.stringify(inlineConfig);
		const result = redactCredentialHeaders([
			["x-portkey-config", "pc-abc", raw],
		]) as [string, string, string][];

		assert.ok(!JSON.stringify(result).includes("SECRET-CFG"));
		assert.equal(result[0]?.[1], "pc-abc");
		assert.deepEqual(JSON.parse(result[0]?.[2] as string), maskedConfig);
	});

	it("masks an inline config in an array value of a {name, value} entry", () => {
		const raw = JSON.stringify(inlineConfig);
		const log = redactLogHeaders({
			request: { headers: [{ name: "x-portkey-config", value: [raw] }] },
		}) as { request: { headers: { name: string; value: string[] }[] } };

		assert.ok(!JSON.stringify(log).includes("SECRET-CFG"));
		assert.deepEqual(
			JSON.parse(log.request.headers[0]?.value[0] as string),
			maskedConfig,
		);
	});

	it("masks a config that is a JSON array, and keeps one with nothing to mask", () => {
		const raw = JSON.stringify([inlineConfig]);
		const result = redactCredentialHeaders({
			"x-portkey-config": raw,
		}) as Record<string, string>;
		assert.ok(!JSON.stringify(result).includes("SECRET-CFG"));
		assert.deepEqual(JSON.parse(result["x-portkey-config"] as string), [
			maskedConfig,
		]);

		const plain = JSON.stringify([1, 2, "pc-abc"], null, 2);
		assert.deepEqual(redactCredentialHeaders({ "x-portkey-config": plain }), {
			"x-portkey-config": plain,
		});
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

	it("keeps an array value with nothing to mask as the same array", () => {
		const ids = ["pc-abc", "pc-def", JSON.stringify({ strategy: "single" })];
		const result = redactCredentialHeaders({
			"x-portkey-config": ids,
		}) as Record<string, unknown>;
		assert.equal(result["x-portkey-config"], ids);
		const empty: string[] = [];
		assert.equal(
			(redactCredentialHeaders({ "x-portkey-config": empty }) as typeof result)[
				"x-portkey-config"
			],
			empty,
		);
	});

	it("leaves a JSON object in any other header alone", () => {
		const raw = JSON.stringify({ api_key: "kept-1", nested: { token: "k" } });
		const parsed = { api_key: "kept-2" };
		assert.deepEqual(
			redactCredentialHeaders({ "x-custom": raw, "x-other": parsed }),
			{ "x-custom": raw, "x-other": parsed },
		);
		assert.deepEqual(
			redactCredentialHeaders([
				["x-custom", raw],
				{ name: "x-other", value: raw },
			]),
			[["x-custom", raw], { name: "x-other", value: raw }],
		);
	});
});

describe("header lists with nothing to mask", () => {
	it("come back as the same array, entry for entry", () => {
		const pairs = [
			["accept", "*/*"],
			["x-request-id", "r-1", "r-2"],
		];
		assert.equal(redactCredentialHeaders(pairs), pairs);
		const objects = [
			{ name: "accept", value: "*/*" },
			{ key: "x-request-id", value: "r-1" },
		];
		assert.equal(redactCredentialHeaders(objects), objects);
		const lone = [["Authorization"], ["Content-Type"]];
		assert.equal(redactCredentialHeaders(lone), lone);
	});

	it("keep a list whose names are not strings, even when a key is present", () => {
		const list = [
			{ key: 5, value: "Bearer x" },
			{ name: 7, key: 8, value: "y" },
			{ key: null, value: "z" },
		];
		assert.equal(redactCredentialHeaders(list), list);
	});
});

describe("isRedactedKey token words", () => {
	it("reads an acronym before a capitalised word as two words", () => {
		for (const key of ["AUTHToken", "APIToken", "XMLToken", "JWTToken"]) {
			assert.equal(isRedactedKey(key), true, key);
		}
		// Only the split makes MAX and MIN their own words, so these read as limits.
		for (const key of ["MAXToken", "MINToken"]) {
			assert.equal(isRedactedKey(key), false, key);
		}
	});

	it("reads repeated separators as one", () => {
		for (const key of [
			"token__id",
			"token--count",
			"token_-limit",
			"token. url",
			"max__token",
			"min--token",
		]) {
			assert.equal(isRedactedKey(key), false, key);
		}
		for (const key of ["access__token", "auth--token", "token__value"]) {
			assert.equal(isRedactedKey(key), true, key);
		}
	});
});

describe("assertNoRedactedMarkers", () => {
	it("names every path, separated by a comma and a space", () => {
		assert.throws(
			() => assertNoRedactedMarkers({ a: MASK, b: [MASK] }),
			(error: Error) => {
				assert.match(
					error.message,
					/^Refusing to send \[REDACTED\] at a, b\[0\]\. /,
				);
				return true;
			},
		);
	});

	it("does nothing when there is no marker", () => {
		assert.doesNotThrow(() => assertNoRedactedMarkers({ a: "real" }));
	});
});

describe("auth, csrf and sas header names", () => {
	const credentialNames = [
		"X-Auth",
		"x-auth-user",
		"x-pwd",
		"x-pass",
		"x-csrf",
		"x-xsrf",
		"x-sas",
		"DPoP",
		"X-CSRF-Token",
		"x_sas_uri",
	];
	const plainNames = [
		"Idempotency-Key",
		"x-cache-key",
		"Content-Type",
		"x-request-id",
		"x-portkey-trace-id",
	];

	it("masks them whatever the case or separator", () => {
		for (const name of credentialNames) {
			for (const variant of [name, name.toUpperCase(), name.toLowerCase()]) {
				assert.equal(isCredentialHeaderName(variant), true, variant);
			}
		}
	});

	it("keeps identifier and ordinary names readable", () => {
		for (const name of plainNames) {
			assert.equal(isCredentialHeaderName(name), false, name);
		}
	});

	it("masks their values in a header map", () => {
		const result = redactCredentialHeaders({
			"X-Auth": "SECRET-1",
			"x-pwd": "SECRET-2",
			DPoP: "SECRET-3",
			"x-sas": "SECRET-4",
			"Idempotency-Key": "idem-1",
		});
		assert.deepEqual(result, {
			"X-Auth": MASK,
			"x-pwd": MASK,
			DPoP: MASK,
			"x-sas": MASK,
			"Idempotency-Key": "idem-1",
		});
	});
});

describe("request_headers and response_headers carriers in a log", () => {
	it("masks them wherever they sit, in every spelling", () => {
		const log = {
			request_headers: { Authorization: "a", Accept: "*/*" },
			requestHeaders: { Cookie: "b", Accept: "*/*" },
			nested: {
				response_headers: JSON.stringify({ "x-api-key": "c", a: "1" }),
				responseHeaders: [["Set-Cookie", "d"]],
				REQUEST_HEADERS: { "x-csrf": "e" },
			},
			body: { request_headers: { Authorization: "kept" } },
		};

		assert.deepEqual(redactLogHeaders(log), {
			request_headers: { Authorization: MASK, Accept: "*/*" },
			requestHeaders: { Cookie: MASK, Accept: "*/*" },
			nested: {
				response_headers: JSON.stringify({ "x-api-key": MASK, a: "1" }),
				responseHeaders: [["Set-Cookie", MASK]],
				REQUEST_HEADERS: { "x-csrf": MASK },
			},
			body: { request_headers: { Authorization: "kept" } },
		});
	});
});

describe("redactAuditRequestHeaders on a string that isn't JSON", () => {
	it("masks a truncated header string whole", () => {
		assert.equal(
			redactAuditRequestHeaders('{"Authorization":"Bearer abc","x":"'),
			MASK,
		);
		assert.equal(redactAuditRequestHeaders("Authorization: SECRET {"), MASK);
	});

	it("leaves an empty string and valid JSON of any shape as before", () => {
		assert.equal(redactAuditRequestHeaders(""), "");
		assert.equal(redactAuditRequestHeaders("null"), "null");
		assert.equal(redactAuditRequestHeaders("42"), "42");
		assert.equal(redactAuditRequestHeaders('["a"]'), '["a"]');
	});

	it("does not change what a log's plain headers string does", () => {
		assert.equal(redactCredentialHeaders("{not json"), "{not json");
	});
});

describe("capitalised Name and Key header entries", () => {
	it("masks { Name, Value } and { Key, Value } entries", () => {
		const list = [
			{ Name: "Authorization", Value: "SECRET-1" },
			{ Key: "x-api-key", Value: "SECRET-2" },
			{ Name: "Accept", Value: "*/*" },
		];
		assert.deepEqual(redactCredentialHeaders(list), [
			{ Name: "Authorization", Value: MASK },
			{ Key: "x-api-key", Value: MASK },
			{ Name: "Accept", Value: "*/*" },
		]);
	});

	it("masks an inline x-portkey-config in a capitalised entry", () => {
		const raw = JSON.stringify({ api_key: "SECRET-CFG" });
		const out = redactCredentialHeaders([
			{ Name: "x-portkey-config", Value: raw },
		]) as Array<{ Value: string }>;
		assert.ok(!JSON.stringify(out).includes("SECRET-CFG"));
	});
});

/** `depth` single-key objects wrapped around a leaf, built without recursion. */
function nest(depth: number, leaf: unknown, key = "n"): unknown {
	let node = leaf;
	for (let i = 0; i < depth; i++) node = { [key]: node };
	return node;
}

/** How many `key` hops it takes to reach a non-object, and what is there. */
function descend(root: unknown, key = "n"): { hops: number; end: unknown } {
	let node = root;
	let hops = 0;
	while (typeof node === "object" && node !== null && key in node) {
		node = (node as Record<string, unknown>)[key];
		hops += 1;
	}
	return { hops, end: node };
}

describe("redactLogHeaders depth cap", () => {
	it("does not throw on a log nested 20,000 levels deep and marks the subtree at the cap", () => {
		const log = { headers: { Authorization: "a" }, deep: nest(20_000, "leaf") };

		const out = redactLogHeaders(log) as {
			headers: Record<string, string>;
			deep: unknown;
		};

		assert.deepEqual(out.headers, { Authorization: MASK });
		const { hops, end } = descend(out.deep);
		assert.equal(end, MASK);
		assert.equal(hops, 63);
	});

	it("masks a subtree past the cap even when it holds a credential", () => {
		const log = {
			deep: nest(200, { headers: { Authorization: "SECRET-DEEP" } }),
		};

		const out = redactLogHeaders(log);

		assert.ok(!JSON.stringify(out).includes("SECRET-DEEP"));
		assert.equal(descend((out as { deep: unknown }).deep).end, MASK);
	});

	it("walks every level up to the cap", () => {
		const log = nest(60, { headers: { Authorization: "a", Accept: "*/*" } });

		const out = redactLogHeaders(log);

		assert.deepEqual(descend(out).end, {
			headers: { Authorization: MASK, Accept: "*/*" },
		});
	});

	it("masks a 20,000-deep inline x-portkey-config without throwing", () => {
		// Built by hand: JSON.stringify can't serialise this depth itself.
		const config = `{"targets":${'{"n":'.repeat(20_000)}{"api_key":"SECRET-CFG-DEEP"}${"}".repeat(20_000)}}`;

		const out = redactLogHeaders({
			request: { headers: { "x-portkey-config": config } },
		});

		assert.ok(!JSON.stringify(out).includes("SECRET-CFG-DEEP"));
	});
});

// MT32 (Stryker run 49460719673 on dev/0.16) left 5 survivors in
// src/lib/credential-redaction.ts. All five are killable, and the tests in
// "depth cap in arrays and under a header map" kill them. Line numbers are
// those of that run (unchanged on dev/0.16 since: #348 was already in it).
//
// - 91 `depth >= MAX_REDACTION_DEPTH` to false or `>` (maskAllLeaves, arrays),
//   and 92 `depth + 1` to `depth - 1`: the array collapses to the marker at the
//   cap, not one level later or never.
// - 95 `depth >= MAX_REDACTION_DEPTH` to false (maskAllLeaves, objects): same
//   for an object.
// - 544 `depth >= MAX_REDACTION_DEPTH` to false (redactLogNode, arrays): a log
//   nested in arrays alone has no object to hit the cap on line 548, so only
//   this line stops the walk.

/** `depth` single-element arrays wrapped around a leaf, built without recursion. */
function nestArray(depth: number, leaf: unknown): unknown {
	let node = leaf;
	for (let i = 0; i < depth; i++) node = [node];
	return node;
}

/** How many `[0]` hops it takes to reach a non-array, and what is there. */
function descendArray(root: unknown): { hops: number; end: unknown } {
	let node = root;
	let hops = 0;
	while (Array.isArray(node)) {
		node = node[0];
		hops += 1;
	}
	return { hops, end: node };
}

describe("depth cap in arrays and under a header map", () => {
	it("collapses an array in a redactLogHeaders log at the cap, with no object to stop it", () => {
		const { hops, end } = descendArray(
			redactLogHeaders(nestArray(200, "leaf")),
		);

		assert.equal(end, MASK);
		assert.equal(hops, 64);
	});

	it("keeps the shape of an array log up to the cap", () => {
		const { hops, end } = descendArray(redactLogHeaders(nestArray(60, "leaf")));

		assert.equal(end, "leaf");
		assert.equal(hops, 60);
	});

	it("collapses arrays under a headers key at the cap and masks the leaves above it", () => {
		const out = redactCredentials({
			headers: nestArray(200, "SECRET-HDR"),
		}) as {
			headers: unknown;
		};

		assert.ok(!JSON.stringify(out).includes("SECRET-HDR"));
		const { hops, end } = descendArray(out.headers);
		assert.equal(end, MASK);
		assert.equal(hops, 63);
	});

	it("collapses objects under a headers key at the cap and masks the leaves above it", () => {
		const out = redactCredentials({
			headers: nest(200, "SECRET-HDR"),
		}) as { headers: unknown };

		assert.ok(!JSON.stringify(out).includes("SECRET-HDR"));
		const { hops, end } = descend(out.headers);
		assert.equal(end, MASK);
		assert.equal(hops, 63);
	});

	it("keeps the shape of a header map nested below the cap", () => {
		const arrays = redactCredentials({
			custom_headers: nestArray(60, "SECRET-HDR"),
		}) as { custom_headers: unknown };
		const objects = redactCredentials({
			custom_headers: nest(60, "SECRET-HDR"),
		}) as { custom_headers: unknown };

		assert.deepEqual(descendArray(arrays.custom_headers), {
			hops: 60,
			end: MASK,
		});
		assert.deepEqual(descend(objects.custom_headers), { hops: 60, end: MASK });
	});
});

describe("redactLogHeaders on a header string that isn't JSON", () => {
	it("masks a truncated request_headers or response_headers string whole", () => {
		const log = {
			request_headers: '{"Authorization":"Bearer SECRET-TRUNC","x":"',
			response_headers: "Set-Cookie: sid=SECRET-TRUNC2 {",
			nested: { headers: '{"cookie":"SECRET-TRUNC3' },
		};

		assert.deepEqual(redactLogHeaders(log), {
			request_headers: MASK,
			response_headers: MASK,
			nested: { headers: MASK },
		});
	});

	it("parses, masks and re-serialises a string that is valid JSON, as the audit path does", () => {
		const raw = '{ "Authorization": "SECRET-OK", "Accept": "*/*" }';

		const out = redactLogHeaders({ request_headers: raw }) as {
			request_headers: string;
		};

		assert.equal(out.request_headers, redactAuditRequestHeaders(raw));
		assert.equal(
			out.request_headers,
			'{"Authorization":"[REDACTED]","Accept":"*/*"}',
		);
	});

	it("leaves an empty string and credential-free JSON as they were", () => {
		const log = {
			request_headers: "",
			response_headers: '{ "Accept" : "*/*" }',
			headers: "null",
		};

		assert.deepEqual(redactLogHeaders(log), log);
	});
});

describe("custom_host userinfo", () => {
	const SECRET_HOST = "https://user:secret@example.com/v1";
	const MASKED_HOST = `https://${MASK}@example.com/v1`;

	it("masks userinfo in custom_host and customHost, nested targets included", () => {
		const config = {
			custom_host: SECRET_HOST,
			targets: [
				{ customHost: SECRET_HOST, provider: "openai" },
				{ targets: [{ custom_host: "http://u:p@internal:8080" }] },
			],
		};

		assert.deepEqual(redactCredentials(config), {
			custom_host: MASKED_HOST,
			targets: [
				{ customHost: MASKED_HOST, provider: "openai" },
				{ targets: [{ custom_host: `http://${MASK}@internal:8080` }] },
			],
		});
	});

	it("masks it inside an inline x-portkey-config, as a string or an object", () => {
		const config = { targets: [{ custom_host: SECRET_HOST }] };
		const masked = { targets: [{ custom_host: MASKED_HOST }] };

		const asString = redactCredentialHeaders({
			"x-portkey-config": JSON.stringify(config),
		}) as Record<string, string>;
		const asObject = redactCredentialHeaders({
			"X-Portkey-Config": config,
		});

		assert.deepEqual(
			JSON.parse(asString["x-portkey-config"] as string),
			masked,
		);
		assert.deepEqual(asObject, { "X-Portkey-Config": masked });
		assert.ok(!JSON.stringify([asString, asObject]).includes("secret"));
	});

	it("masks it in a gateway log and in audit request_headers", () => {
		const raw = JSON.stringify({
			"x-portkey-config": JSON.stringify({ custom_host: SECRET_HOST }),
		});

		const log = redactLogHeaders({ request: { headers: JSON.parse(raw) } });
		const audit = redactAuditRequestHeaders(raw) as string;

		assert.ok(!JSON.stringify(log).includes("secret"));
		assert.ok(!audit.includes("secret"));
		assert.ok(audit.includes(MASK));
	});

	it("masks userinfo in any other URL-shaped header value", () => {
		assert.deepEqual(
			redactCredentialHeaders({
				"x-portkey-custom-host": SECRET_HOST,
				Referer: "https://a:b@example.com/page?x=1#f",
				"x-forwarded-url": ["http://u@h/", "http://h/"],
			}),
			{
				"x-portkey-custom-host": MASKED_HOST,
				Referer: `https://${MASK}@example.com/page?x=1#f`,
				"x-forwarded-url": [`http://${MASK}@h/`, "http://h/"],
			},
		);
	});

	it("leaves a URL without userinfo, and an @ outside the authority, unchanged", () => {
		const config = {
			custom_host: "https://example.com/v1",
			targets: [{ custom_host: "https://example.com/@user", customHost: "" }],
		};
		const headers = {
			Referer: "https://example.com/a@b?c=d@e",
			"x-note": "mail me@example.com",
		};

		assert.deepEqual(redactCredentials(config), config);
		assert.deepEqual(redactCredentialHeaders(headers), headers);
		const raw = JSON.stringify(config);
		assert.deepEqual(redactCredentialHeaders({ "x-portkey-config": raw }), {
			"x-portkey-config": raw,
		});
	});

	it("is idempotent", () => {
		const once = redactCredentials({ custom_host: SECRET_HOST });
		assert.deepEqual(redactCredentials(once), once);
	});
});

describe("userinfo in embedded URLs and URL fields", () => {
	it("masks userinfo in a URL anywhere in a header value", () => {
		assert.deepEqual(
			redactCredentialHeaders({
				Link: '<https://u:p@h/x>; rel="next"',
				"x-note": "see https://u:p@h/x and http://a:b@c/d now",
				"x-multi": ["see ftp://z@h/", "plain"],
			}),
			{
				Link: `<https://${MASK}@h/x>; rel="next"`,
				"x-note": `see https://${MASK}@h/x and http://${MASK}@c/d now`,
				"x-multi": [`see ftp://${MASK}@h/`, "plain"],
			},
		);
	});

	it("masks a password that holds an @ up to the last one in the authority", () => {
		assert.deepEqual(
			redactCredentialHeaders({ "x-note": "go https://u:p@ss@h/x" }),
			{ "x-note": `go https://${MASK}@h/x` },
		);
	});

	it("leaves an @ in a path or query, a bare email, and a URL without userinfo alone", () => {
		const headers = {
			Link: "<https://h/x?email=a@b>; rel=next",
			"x-note": "mail me@example.com about https://example.com/v1",
			Referer: "see https://h/a@b#c@d",
		};
		assert.deepEqual(redactCredentialHeaders(headers), headers);
	});

	it("masks userinfo under base_url, webhook_url, url and endpoint keys", () => {
		const input = {
			base_url: "https://u:p@h/v1",
			baseUrl: "https://u:p@h/v1",
			webhook_url: "see https://u:p@h/hook",
			webhookUrl: "https://u:p@h/hook",
			url: "https://u:p@h/",
			endpoint: "https://u:p@h/e",
			nested: { targets: [{ endpoint: "https://u:p@h/e" }] },
		};
		const out = redactCredentials(input) as Record<string, unknown>;
		assert.ok(!JSON.stringify(out).includes("u:p"));
		assert.equal(out.base_url, `https://${MASK}@h/v1`);
		assert.equal(out.webhook_url, `see https://${MASK}@h/hook`);
		assert.deepEqual(out.nested, {
			targets: [{ endpoint: `https://${MASK}@h/e` }],
		});
	});

	it("masks userinfo under other string keys and leaves the rest alone", () => {
		const input = {
			url: "https://h/x?email=a@b",
			endpoint: "https://example.com/v1",
			base_url: "",
			note: "https://u:p@h/x",
			email: "me@example.com",
		};
		assert.deepEqual(redactCredentials(input), {
			...input,
			note: `https://${MASK}@h/x`,
		});
	});

	it("masks a scheme-less custom_host", () => {
		assert.deepEqual(
			redactCredentials({ custom_host: "user:pass@host:8080/v1" }),
			{ custom_host: `${MASK}@host:8080/v1` },
		);
	});

	it("masks an IPv6 custom_host", () => {
		assert.deepEqual(
			redactCredentials({ custom_host: "https://u:p@[::1]:8080/v1" }),
			{ custom_host: `https://${MASK}@[::1]:8080/v1` },
		);
	});

	it("leaves an embedded URL with no userinfo unchanged", () => {
		const headers = {
			Link: '<https://h/x>; rel="next"',
			"x-n": "see http://h",
		};
		assert.deepEqual(redactCredentialHeaders(headers), headers);
	});

	it("masks userinfo under any URL-named key", () => {
		const input = {
			server_url: "https://u:p@h/v1",
			callbackUrl: "https://u:p@h/cb",
			redirect_uri: "https://u:p@h/r",
			redirectUri: "https://u:p@h/r",
			uri: "https://u:p@h/r",
			upstream_endpoint: "https://u:p@h/e",
			apiEndpoint: "https://u:p@h/e",
			SERVER_URL: "https://u:p@h/v1",
			host: "https://u:p@h:8080",
			nested: { list: [{ proxy_url: "see https://u:p@h/x" }] },
		};
		const out = redactCredentials(input) as Record<string, unknown>;
		assert.ok(!JSON.stringify(out).includes("u:p"));
		assert.equal(out.server_url, `https://${MASK}@h/v1`);
		assert.equal(out.callbackUrl, `https://${MASK}@h/cb`);
		assert.equal(out.redirect_uri, `https://${MASK}@h/r`);
		assert.equal(out.host, `https://${MASK}@h:8080`);
	});

	it("leaves a plain host alone and masks userinfo under non-URL keys", () => {
		const input = {
			host: "api.example.com:8080",
			hostname: "https://u:p@h/x",
			note: "https://u:p@h/x",
			server_url: "https://h/v1",
			redirect_uri: "https://h/r?e=a@b",
		};
		assert.deepEqual(redactCredentials(input), {
			...input,
			hostname: `https://${MASK}@h/x`,
			note: `https://${MASK}@h/x`,
		});
	});

	it("masks a second URL that starts inside the first one's authority run", () => {
		assert.deepEqual(
			redactCredentialHeaders({
				"x-n": "http://a:b@c,http://d:e@f",
				"x-m": "x://u@h;x://v@h",
			}),
			{
				"x-n": `http://${MASK}@c,http://${MASK}@f`,
				"x-m": `x://${MASK}@h;x://${MASK}@h`,
			},
		);
	});

	it("masks userinfo in a scheme glued to a digit", () => {
		assert.deepEqual(redactCredentialHeaders({ "x-n": "2https://u:p@h/x" }), {
			"x-n": `2https://${MASK}@h/x`,
		});
		assert.deepEqual(
			redactCredentialHeaders({ "x-n": "go 9ftp://z@h/ and a2b://q:r@h/" }),
			{ "x-n": `go 9ftp://${MASK}@h/ and a2b://${MASK}@h/` },
		);
	});

	it("handles long runs of digits, colons and bare schemes in linear time", () => {
		for (const unit of ["a2", "a://", "2://", ":"]) {
			const run = unit.repeat(200_000 / unit.length);
			const started = Date.now();
			redactCredentialHeaders({ "x-n": run });
			const elapsed = Date.now() - started;
			assert.ok(elapsed < 200, `${unit} took ${elapsed}ms`);
		}
	});

	it("handles a long run of scheme-like text in linear time", () => {
		const nasty = `${"a".repeat(200_000)} ${"http://".repeat(20_000)}`;
		const started = Date.now();
		redactCredentialHeaders({ "x-note": nasty });
		assert.ok(Date.now() - started < 2000);
	});
});

describe("object values under a non-credential header", () => {
	it("does not throw on a 20,000-deep object and still serialises", () => {
		const out = redactCredentialHeaders({
			"x-custom": nest(20_000, "leaf"),
		}) as Record<string, unknown>;

		assert.doesNotThrow(() => JSON.stringify(out));
		assert.equal(descend(out["x-custom"]).end, MASK);
	});

	it("masks userinfo in a string inside an object value", () => {
		assert.deepEqual(
			redactCredentialHeaders({ "x-custom": { u: "see https://a:b@h/x" } }),
			{ "x-custom": { u: `see https://${MASK}@h/x` } },
		);
	});

	it("counts the depth of the enclosing log toward the cap on a header object", () => {
		const log = nest(40, {
			headers: {
				"x-custom": nest(40, "https://u:p@h/"),
				"x-multi": [nest(40, "https://u:p@h/")],
			},
		});
		const out = redactLogHeaders(log);
		const json = JSON.stringify(out);
		assert.ok(!json.includes("u:p"));
		const holder = descend(out).end as {
			headers: Record<string, unknown>;
		};
		const custom = descend(holder.headers["x-custom"]);
		assert.equal(custom.end, MASK);
		assert.ok(40 + custom.hops < 66, `walked ${40 + custom.hops} levels`);
		const multi = descend((holder.headers["x-multi"] as unknown[])[0]);
		assert.equal(multi.end, MASK);
	});

	it("masks userinfo in objects and nested arrays inside a repeated header", () => {
		assert.deepEqual(
			redactCredentialHeaders({
				"x-multi": [{ u: "https://a:b@h" }, ["https://c:d@h/x"], 3, null],
			}),
			{
				"x-multi": [
					{ u: `https://${MASK}@h` },
					[`https://${MASK}@h/x`],
					3,
					null,
				],
			},
		);
	});
});

// CV35 coverage gaps in src/lib/credential-redaction.ts.
//
// Two branches have no test because no input reaches them:
// - redactPortkeyConfigValue's `redacted === undefined` return. The copy comes
//   from redactCredentials, which stops at MAX_REDACTION_DEPTH, and the input is
//   the output of JSON.parse, so it has no cycle or BigInt. JSON.stringify of a
//   64-level copy never throws.
// - The `redacted === undefined` half of the "too deep to serialise" check in
//   redactCredentialHeadersAt. redactHeaderStructure is depth-capped the same
//   way, so only `original` (the uncapped parse) can fail to serialise.
describe("depth cap and non-string values in header redaction", () => {
	it("collapses an array that sits at the cap under an object header value", () => {
		// Header value objects start at depth 1, so 63 wrapping objects put the
		// array at depth 64 with no object above it to hit the cap first.
		const out = redactCredentialHeaders({
			"x-trace": nest(63, ["https://u:SECRET-CAP@h/x"]),
		}) as Record<string, unknown>;

		assert.ok(!JSON.stringify(out).includes("SECRET-CAP"));
		const { hops, end } = descend(out["x-trace"]);
		assert.equal(hops, 63);
		assert.equal(end, MASK);
	});

	it("keeps an array one level above the cap and masks its userinfo", () => {
		const out = redactCredentialHeaders({
			"x-trace": nest(62, ["https://u:SECRET-CAP@h/x"]),
		}) as Record<string, unknown>;

		assert.ok(!JSON.stringify(out).includes("SECRET-CAP"));
		const { hops, end } = descend(out["x-trace"]);
		assert.equal(hops, 62);
		assert.deepEqual(end, [`https://${MASK}@h/x`]);
	});

	it("collapses a repeated header value at the cap inside a deep log", () => {
		// The header map sits at depth 63 in the walk, so its repeated value
		// starts at depth 64.
		const deepest = (log: unknown): unknown => {
			const { end } = descend(log);
			return (end as { headers: Record<string, unknown> }).headers["x-multi"];
		};
		const atCap = redactLogHeaders(
			nest(62, { headers: { "x-multi": ["https://u:SECRET-ML@h/x"] } }),
		);
		const belowCap = redactLogHeaders(
			nest(61, { headers: { "x-multi": ["https://u:SECRET-ML@h/x"] } }),
		);

		assert.equal(deepest(atCap), MASK);
		assert.deepEqual(deepest(belowCap), [`https://${MASK}@h/x`]);
		assert.ok(!JSON.stringify(atCap).includes("SECRET-ML"));
		assert.ok(!JSON.stringify(belowCap).includes("SECRET-ML"));
	});

	it("leaves a non-string x-portkey-config value as it was", () => {
		for (const value of [42, true, null]) {
			assert.deepEqual(redactCredentialHeaders({ "x-portkey-config": value }), {
				"x-portkey-config": value,
			});
		}
	});

	it("never returns the secret from a header string nested 20,000 deep", () => {
		// Built by hand, since JSON.stringify can't always produce this depth.
		// Whether it can serialise the parsed form depends on the engine's stack:
		// node 24 throws RangeError, so the whole value is masked, while node 26
		// manages it, so the depth-capped copy comes back instead. Either way the
		// secret below the cap never appears.
		const raw = `{"x-trace":${'{"n":'.repeat(20_000)}"SECRET-RAW"${"}".repeat(20_000)}}`;

		for (const out of [
			redactCredentialHeaders(raw),
			redactAuditRequestHeaders(raw),
		]) {
			assert.equal(typeof out, "string");
			assert.ok(!(out as string).includes("SECRET-RAW"));
			assert.notEqual(out, raw);
			if (out !== MASK) assert.ok((out as string).includes(MASK));
		}
	});
});

/**
 * Runs `fn` with JSON.stringify throwing `error` on its `nth` call (1-based) and
 * behaving normally otherwise. The real stack-overflow inputs depend on the
 * engine's stack size, so this reaches the "too deep to serialise" branches on
 * any node.
 */
function withStringifyFailing(
	nth: number,
	error: Error,
	fn: () => unknown,
): unknown {
	const real = JSON.stringify;
	let calls = 0;
	JSON.stringify = ((...args: unknown[]) => {
		calls += 1;
		if (calls === nth) throw error;
		return Reflect.apply(real, JSON, args);
	}) as typeof JSON.stringify;
	try {
		return fn();
	} finally {
		JSON.stringify = real;
	}
}

describe("MT37 serialisation failures in header redaction", () => {
	const raw = '{"x-trace":"https://u:p@h/x"}';

	it("masks a header string whole when the redacted copy can't be serialised", () => {
		const overflow = new RangeError("Maximum call stack size exceeded");

		assert.equal(
			withStringifyFailing(1, overflow, () => redactCredentialHeaders(raw)),
			MASK,
		);
		assert.equal(
			withStringifyFailing(1, overflow, () => redactAuditRequestHeaders(raw)),
			MASK,
		);
	});

	it("masks a header string whole when only the original can't be serialised", () => {
		const overflow = new RangeError("Maximum call stack size exceeded");

		assert.equal(
			withStringifyFailing(2, overflow, () => redactCredentialHeaders(raw)),
			MASK,
		);
		assert.equal(
			withStringifyFailing(2, overflow, () => redactAuditRequestHeaders(raw)),
			MASK,
		);
	});

	it("lets an error that isn't a RangeError through", () => {
		for (const nth of [1, 2]) {
			assert.throws(
				() =>
					withStringifyFailing(nth, new TypeError("not serialisable"), () =>
						redactCredentialHeaders(raw),
					),
				TypeError,
			);
		}
	});

	it("still masks the userinfo when nothing fails", () => {
		assert.equal(
			withStringifyFailing(0, new RangeError("never"), () =>
				redactCredentialHeaders(raw),
			),
			`{"x-trace":"https://${MASK}@h/x"}`,
		);
	});
});

describe("MT37 scheme walk in URL userinfo masking", () => {
	const urlOf = (value: string): string =>
		(redactCredentials({ server_url: value }) as { server_url: string })
			.server_url;

	it("reads a scheme of 32 characters and no more", () => {
		const longest = `a${"1".repeat(31)}://u:p@h`;
		const tooLong = `a${"1".repeat(32)}://u:p@h`;

		assert.equal(urlOf(longest), `a${"1".repeat(31)}://${MASK}@h`);
		assert.equal(urlOf(tooLong), tooLong);
	});

	it("leaves a :// alone when no letter starts a scheme in front of it", () => {
		for (const value of [
			"://user:pass@host/x",
			" ://user:pass@host/x",
			"1://user:pass@host/x",
			"12345://user:pass@host/x",
			"-.+://user:pass@host/x",
		]) {
			assert.equal(urlOf(value), value, value);
		}
	});

	it("still masks a scheme that starts with a letter and holds digits, plus, dot and dash", () => {
		assert.equal(
			urlOf("a1+b.c-d://user:pass@host/x"),
			`a1+b.c-d://${MASK}@host/x`,
		);
		assert.equal(urlOf("2https://user:pass@host/x"), `2https://${MASK}@host/x`);
	});
});

describe("MT37 repeated header values keep their own array", () => {
	it("returns the array it was given when no item holds userinfo", () => {
		const repeated = ["text/html", "application/json", 3];

		const out = redactCredentialHeaders({ "x-multi": repeated }) as Record<
			string,
			unknown
		>;

		assert.strictEqual(out["x-multi"], repeated);
	});

	it("returns a new array when an item holds userinfo", () => {
		const repeated = ["https://u:p@h/x", "plain"];

		const out = redactCredentialHeaders({ "x-multi": repeated }) as Record<
			string,
			unknown
		>;

		assert.notStrictEqual(out["x-multi"], repeated);
		assert.deepEqual(out["x-multi"], [`https://${MASK}@h/x`, "plain"]);
		assert.deepEqual(repeated, ["https://u:p@h/x", "plain"]);
	});
});

describe("MT37 depth of header values in lists and strings of a deep log", () => {
	// A log object holding `headers` at depth L hands the header collection to
	// the redactor at L + 1. A list entry adds one more and its value one more
	// again, so a repeated value in a list collapses at L = 61 (depth 64). A
	// header string is parsed at L + 1 and its value sits one level down, so it
	// collapses at L = 62.
	const url = "https://u:p@h";
	const kept = [`https://${MASK}@h`];

	function endOf(log: unknown): unknown {
		return descend(log).end;
	}

	it("collapses a repeated value in a pair list at the cap and not before", () => {
		const at = redactLogHeaders(nest(61, { headers: [["x-multi", [url]]] }));
		const below = redactLogHeaders(nest(60, { headers: [["x-multi", [url]]] }));

		assert.deepEqual(endOf(at), { headers: [["x-multi", MASK]] });
		assert.deepEqual(endOf(below), { headers: [["x-multi", kept]] });
	});

	it("collapses a repeated value in a name/value list at the cap and not before", () => {
		const at = redactLogHeaders(
			nest(61, { headers: [{ name: "x-multi", value: [url] }] }),
		);
		const below = redactLogHeaders(
			nest(60, { headers: [{ name: "x-multi", value: [url] }] }),
		);

		assert.deepEqual(endOf(at), {
			headers: [{ name: "x-multi", value: MASK }],
		});
		assert.deepEqual(endOf(below), {
			headers: [{ name: "x-multi", value: kept }],
		});
	});

	it("collapses a repeated value in a header string at the cap and not before", () => {
		const headers = JSON.stringify({ "x-multi": [url] });
		const at = redactLogHeaders(nest(62, { headers }));
		const below = redactLogHeaders(nest(61, { headers }));

		assert.deepEqual(endOf(at), {
			headers: JSON.stringify({ "x-multi": MASK }),
		});
		assert.deepEqual(endOf(below), {
			headers: JSON.stringify({ "x-multi": kept }),
		});
	});
});

describe("MT37 depth cap in redactCredentials", () => {
	it("collapses arrays and objects at the cap", () => {
		assert.deepEqual(descendArray(redactCredentials(nestArray(200, "leaf"))), {
			hops: 64,
			end: MASK,
		});
		assert.deepEqual(descend(redactCredentials(nest(200, "leaf"))), {
			hops: 64,
			end: MASK,
		});
	});

	it("keeps the shape of arrays and objects below the cap", () => {
		assert.deepEqual(descendArray(redactCredentials(nestArray(63, "leaf"))), {
			hops: 63,
			end: "leaf",
		});
		assert.deepEqual(descend(redactCredentials(nest(63, "leaf"))), {
			hops: 63,
			end: "leaf",
		});
	});
});

// SR4: the key-word split, the marker diagnostic and the config-header array
// walk each did work out of proportion to a hostile input.

/** The key split as it was before it was made linear. */
function referenceKeyWords(key: string): string[] {
	return key
		.replace(/([a-z\d])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
		.split(/[_\-.\s]+/)
		.filter(Boolean)
		.map((word) => word.toLowerCase());
}

const REFERENCE_NON_SECRET_NEXT = new Set([
	"limit",
	"count",
	"budget",
	"endpoint",
	"url",
	"uri",
	"type",
	"id",
]);

function referenceIsTokenKey(key: string): boolean {
	const words = referenceKeyWords(key);
	return words.some((word, index) => {
		if (word !== "token" && !(word.length > 5 && word.endsWith("token"))) {
			return false;
		}
		if (words.slice(0, index).some((w) => w === "max" || w === "min")) {
			return false;
		}
		const next = words[index + 1];
		return next === undefined || !REFERENCE_NON_SECRET_NEXT.has(next);
	});
}

describe("SR4 key word split", () => {
	it("reads upper-case runs the way the quadratic split did", () => {
		const pieces = [
			"token",
			"TOKEN",
			"Token",
			"max",
			"MAX",
			"Min",
			"MIN",
			"url",
			"Url",
			"ID",
			"Id",
			"count",
			"AB",
			"Ab",
			"ABC",
			"X",
			"a",
			"b",
			"1",
			"_",
			"-",
			".",
			" ",
			"__",
		];
		fc.assert(
			fc.property(
				fc.array(fc.constantFrom(...pieces), { maxLength: 8 }),
				(parts) => {
					const key = parts.join("");
					assert.equal(isRedactedKey(key), referenceIsTokenKey(key), key);
				},
			),
			{ seed: 0x5a4c7, numRuns: 5000 },
		);
	});

	it("reads fixed upper-case runs as before", () => {
		const cases: Array<[string, boolean]> = [
			["AUTHToken", true],
			["APITokenId", false],
			["MAXTokenValue", false],
			["XMLHTTPToken", true],
			["ABcTOKENCount", false],
			["ABcdEFToken", true],
			["TOKENlimit", false],
			["aBCDeToken", true],
		];
		for (const [key, expected] of cases) {
			assert.equal(referenceIsTokenKey(key), expected, `reference ${key}`);
			assert.equal(isRedactedKey(key), expected, key);
		}
	});

	it("splits a 100 KB upper-case name in linear time", () => {
		const start = performance.now();
		const plain = isRedactedKey("A".repeat(100_000));
		const credential = isRedactedKey(`${"A".repeat(100_000)}Token`);
		const elapsed = performance.now() - start;

		assert.equal(plain, false);
		assert.equal(credential, true);
		// The quadratic split took about 7 s on the first.
		assert.ok(elapsed < 500, `took ${elapsed.toFixed(0)} ms`);
	});
});

describe("SR4 marker diagnostic", () => {
	function manyMarkers(count: number, nameLength: number): unknown {
		const inner: Record<string, string> = {};
		for (let i = 0; i < count; i += 1) inner[String(i)] = MASK;
		return { ["k".repeat(nameLength)]: inner };
	}

	it("keeps every path when there are few", () => {
		assert.throws(
			() => assertNoRedactedMarkers({ a: MASK, b: [MASK], c: { d: MASK } }),
			/ at a, b\[0\], c\.d\. \[REDACTED\] is the mask/,
		);
	});

	it("names the first 20 paths and counts the rest", () => {
		const value = { a: Array.from({ length: 21 }, () => MASK) };

		let message = "";
		try {
			assertNoRedactedMarkers(value);
		} catch (error) {
			message = (error as Error).message;
		}

		assert.match(message, / at a\[0\], a\[1\], /);
		assert.match(message, /a\[19\], \+1 more\. \[REDACTED\] is the mask/);
		assert.ok(!message.includes("a[20]"), message);
	});

	it("bounds the message when many markers sit under one long name", () => {
		const value = manyMarkers(20_000, 1_000);

		let message = "";
		const start = performance.now();
		try {
			assertNoRedactedMarkers(value);
		} catch (error) {
			message = (error as Error).message;
		}
		const elapsed = performance.now() - start;

		// Before, this message was about 20 MB.
		assert.ok(message.length < 6_000, `${message.length} characters`);
		assert.match(message, /, \+19980 more\. /);
		assert.ok(elapsed < 1000, `took ${elapsed.toFixed(0)} ms`);
	});

	it("cuts a path that is long by itself", () => {
		let message = "";
		try {
			assertNoRedactedMarkers({ [`${"k".repeat(5_000)}`]: MASK });
		} catch (error) {
			message = (error as Error).message;
		}

		assert.ok(message.includes(`${"k".repeat(200)}...`), message.slice(0, 300));
		assert.ok(!message.includes("k".repeat(201)), "path was not cut");
		assert.ok(message.length < 600, `${message.length} characters`);
	});

	it("still reports every path from findRedactedMarkers", () => {
		const paths = findRedactedMarkers(manyMarkers(1_000, 1_000));

		assert.equal(paths.length, 1_000);
		assert.equal(paths[0]?.length, 1_000 + `["0"]`.length);
	});
});

describe("SR4 config header arrays", () => {
	it("does not overflow the stack on an array nested 10,000 deep", () => {
		const result = redactCredentialHeaders({
			"x-portkey-config": nestArray(10_000, "x"),
		}) as Record<string, unknown>;

		const { hops, end } = descendArray(result["x-portkey-config"]);
		assert.equal(end, MASK);
		assert.ok(hops <= 64, `${hops} levels kept`);
	});

	it("keeps the credentials masked in an array that stops at the cap", () => {
		const config = JSON.stringify({ api_key: "sk-secret" });
		const result = redactCredentialHeaders({
			"x-portkey-config": nestArray(10_000, config),
		}) as Record<string, unknown>;

		assert.ok(
			!JSON.stringify(result).includes("sk-secret"),
			"a credential came back",
		);
	});

	it("masks a config inside a shallow array as before", () => {
		const config = JSON.stringify({ api_key: "sk-secret", retry: 2 });

		const result = redactCredentialHeaders({
			"x-portkey-config": [config, [config]],
		}) as { "x-portkey-config": [string, [string]] };

		const masked = JSON.stringify({ api_key: MASK, retry: 2 });
		assert.deepEqual(result["x-portkey-config"], [masked, [masked]]);
	});
});

describe("SR4 leftovers", () => {
	it("masks a malformed inline config behind zero-width characters", () => {
		const truncated = '{"provider":"openai","api_key":"sk-ZW-SECRET-1';
		const zeroWidth = [
			String.fromCharCode(0x200b),
			String.fromCharCode(0x200c),
			String.fromCharCode(0x200d),
			String.fromCharCode(0x2060),
			String.fromCharCode(0xfeff),
		];
		for (const char of zeroWidth) {
			for (const raw of [
				`${char}${truncated}`,
				` ${char}${char}\n${truncated}`,
				`${char}[${truncated.slice(1)}`,
			]) {
				const result = redactCredentialHeaders({
					"x-portkey-config": raw,
				}) as Record<string, string>;
				assert.equal(result["x-portkey-config"], MASK, JSON.stringify(raw));
			}
		}
		// A prefix that isn't whitespace or zero-width is no inline config, and
		// ordinary slugs stay readable.
		for (const id of [
			"pc-{abc",
			"x{",
			`x${String.fromCharCode(0x200b)}{`,
			"pc-abc123",
			"my-config-slug",
			`pc-abc${String.fromCharCode(0x200b)}`,
		]) {
			const headers = { "x-portkey-config": id };
			assert.deepEqual(redactCredentialHeaders(headers), headers, id);
		}
	});

	it("reads a key of repeated token and id words in linear time", () => {
		for (const key of [
			"token_id_".repeat(25000),
			`max_${"token_id_".repeat(25000)}`,
		]) {
			const start = performance.now();
			assert.equal(isRedactedKey(key), false);
			assert.ok(performance.now() - start < 250, "key words scan too slow");
		}
		assert.equal(isRedactedKey(`${"token_id_".repeat(25000)}token`), true);
	});

	it("reads token words the way the earlier-word rescan did", () => {
		const pieces = [
			"token",
			"accesstoken",
			"Token",
			"max",
			"min",
			"MAX",
			"url",
			"id",
			"count",
			"limit",
			"a",
			"x1",
			"_",
			"-",
			".",
			"__",
		];
		fc.assert(
			fc.property(
				fc.array(fc.constantFrom(...pieces), { maxLength: 14 }),
				(parts) => {
					const key = parts.join("");
					assert.equal(isRedactedKey(key), referenceIsTokenKey(key), key);
				},
			),
			{ seed: 0x4d6f5, numRuns: 5000 },
		);
	});

	it("refuses a write payload nested past the depth cap instead of overflowing", () => {
		let deep: unknown = { value: MASK };
		for (let level = 0; level < 10000; level += 1) {
			deep = { next: deep };
		}
		for (const check of [assertNoRedactedMarkers, findRedactedMarkers]) {
			assert.throws(
				() => check(deep),
				(error: Error) => {
					assert.ok(!(error instanceof RangeError), error.message);
					assert.match(error.message, /nested more than 64 levels/);
					return true;
				},
			);
		}
		let deepArray: unknown = [MASK];
		for (let level = 0; level < 10000; level += 1) {
			deepArray = [deepArray];
		}
		assert.throws(
			() => assertNoRedactedMarkers(deepArray),
			/nested more than 64 levels/,
		);

		// Anything under the cap is walked as before, marker included.
		let shallow: unknown = { value: MASK };
		for (let level = 0; level < 30; level += 1) {
			shallow = { next: shallow };
		}
		assert.equal(findRedactedMarkers(shallow).length, 1);
		assert.doesNotThrow(() => assertNoRedactedMarkers({ a: { b: [1, "x"] } }));
	});
});

// MT41 (scoped local run on 0fb7ce9) over the lines SR4 changed in
// src/lib/credential-redaction.ts left 13 survivors. 4 are killed in the
// "MT41" blocks below. These 9 cannot change observable behaviour, so they
// have no test. Line numbers are those of that run.
//
// - 31 `.filter(Boolean)` dropped from keyWords: the only empty words a split
//   on `/[_\-.\s]+/` can yield sit at the very start or end of the key. A
//   leading one is never read, and a trailing one makes `next` "" instead of
//   undefined after a `token`, which `!TOKEN_NON_SECRET_NEXT.has(next)` treats
//   the same.
// - 34 `/[_\-.\s]+/` to `/[_\-.\s]/` (the same one MT37 recorded at 31): the
//   empty words between adjacent separators are dropped by `.filter(Boolean)`.
// - 55 `word.length > 5` to true and to `>= 5`: a word of 5 or fewer characters
//   that ends in "token" is "token", which the first operand of the `||`
//   already handles.
// - 58 `next === undefined` to false: `TOKEN_NON_SECRET_NEXT.has(undefined)` is
//   false, so `!has(next)` is true for a missing next word anyway.
// - 163 `index < value.length` to `<=` in collectRedactedMarkers: element
//   `length` is undefined, which is neither the marker nor an object, so the
//   extra call returns at once and only builds a path string.
// - 457 `typeof value !== "string"` to false in redactPortkeyConfigValue: the
//   non-strings left after the object and array branches are JSON scalars, and
//   JSON.parse of one parses back to a scalar, which the check below hands
//   back as it is.
// - 467 `!isPlainObject(parsed) && !Array.isArray(parsed)` to false: a parsed
//   scalar goes through redactCredentials, which returns it as it is, and its
//   serialisation equals itself, so `value` is returned.
// - 471 `redacted === undefined` to false: the redacted copy is capped in
//   depth and built from parsed JSON, so it always serialises and the check
//   never fires.

describe("MT41 diffRedacted redacts a root value as the root", () => {
	it("keeps a value nested 64 deep whole when a root replace carries it", () => {
		// Redacting it as `{ undefined: value }` would add a level and collapse it.
		const [change] = diffRedacted(nest(64, "leaf"), "plain");

		assert.equal(change?.op, "replace");
		assert.equal(change?.path, "");
		assert.deepEqual(descend(change?.before), { hops: 64, end: "leaf" });
		assert.equal(change?.after, "plain");
	});
});

describe("MT41 marker walk depth boundary", () => {
	it("walks a marker under 64 nested objects and refuses 65", () => {
		assert.deepEqual(findRedactedMarkers(nest(64, MASK)), [
			Array.from({ length: 64 }, () => "n").join("."),
		]);
		assert.throws(
			() => findRedactedMarkers(nest(65, MASK)),
			/nested more than 64 levels/,
		);
		assert.throws(
			() => assertNoRedactedMarkers(nest(65, MASK)),
			/nested more than 64 levels/,
		);
	});

	it("names a path of 200 characters whole and cuts one of 201", () => {
		const whole = "k".repeat(200);
		assert.throws(
			() => assertNoRedactedMarkers({ [whole]: MASK }),
			(error: Error) => {
				assert.ok(
					error.message.includes(`at ${whole}. ${MASK} is the mask`),
					error.message,
				);
				return true;
			},
		);
		assert.throws(
			() => assertNoRedactedMarkers({ [`${whole}k`]: MASK }),
			(error: Error) => {
				assert.ok(
					error.message.includes(`at ${whole}.... ${MASK} is the mask`),
					error.message,
				);
				return true;
			},
		);
	});
});

describe("MT41 x-portkey-config array at the depth cap", () => {
	it("collapses a repeated config header at the cap and not before", () => {
		const headers = { "x-portkey-config": ["pc-abc"] };
		const at = redactLogHeaders(nest(62, { headers }));
		const below = redactLogHeaders(nest(61, { headers }));

		assert.deepEqual(descend(at).end, {
			headers: { "x-portkey-config": MASK },
		});
		assert.deepEqual(descend(below).end, {
			headers: { "x-portkey-config": ["pc-abc"] },
		});
	});
});

// SR5: WHATWG URL parsing of a special scheme (http, https, ws, wss, ftp)
// skips any run of `/` and `\` after the scheme colon, so
// `https:///user:pass@host` has the username "user" and the password "pass".
// The masker used to read an empty authority after `://` and keep both.
describe("SR5 userinfo after extra slashes or backslashes", () => {
	const urlOf = (value: string): string =>
		(redactCredentials({ server_url: value }) as { server_url: string })
			.server_url;

	it("masks userinfo after three or four slashes", () => {
		assert.equal(
			urlOf("https:///user:pass@example.com/x"),
			`https:///${MASK}@example.com/x`,
		);
		assert.equal(
			urlOf("https:////user:pass@example.com/x"),
			`https:////${MASK}@example.com/x`,
		);
	});

	it("masks userinfo after backslashes in place of the slashes", () => {
		assert.equal(
			urlOf("http:\\\\user:pass@example.com"),
			`http:\\\\${MASK}@example.com`,
		);
		assert.equal(
			urlOf("http:\\\\\\\\user:pass@example.com"),
			`http:\\\\\\\\${MASK}@example.com`,
		);
		assert.equal(
			urlOf("ws:\\user:pass@example.com"),
			`ws:\\${MASK}@example.com`,
		);
		assert.equal(
			urlOf("https:/\\/user:pass@example.com"),
			`https:/\\/${MASK}@example.com`,
		);
		assert.equal(
			urlOf("https://\\user:pass@example.com"),
			`https://\\${MASK}@example.com`,
		);
	});

	it("masks userinfo when a special scheme has no slash at all", () => {
		assert.equal(
			urlOf("http:user:pass@example.com/x"),
			`http:${MASK}@example.com/x`,
		);
		assert.equal(
			urlOf("FTP:/user:pass@example.com/x"),
			`FTP:/${MASK}@example.com/x`,
		);
	});

	// The URL parser strips ASCII tab, LF and CR from anywhere in its input
	// before it reads anything.
	it("masks userinfo when a tab, LF or CR sits in the scheme or the slash run", () => {
		assert.equal(urlOf("https:/\t/u:p@h"), `https:/\t/${MASK}@h`);
		assert.equal(urlOf("https:\n//u:p@h"), `https:\n//${MASK}@h`);
		assert.equal(urlOf("https:\t//u:p@h"), `https:\t//${MASK}@h`);
		assert.equal(urlOf("ht\ttps:u:p@h"), `ht\ttps:${MASK}@h`);
		assert.equal(
			urlOf("h\r\nttp:\r\n\\\r/u:p@h"),
			`h\r\nttp:\r\n\\\r/${MASK}@h`,
		);
		// The scheme's 32-character limit counts letters, not stripped characters.
		assert.equal(
			urlOf(`ht${"\t".repeat(100)}tps:u:p@h`),
			`ht${"\t".repeat(100)}tps:${MASK}@h`,
		);
	});

	it("masks userinfo with a tab, LF or CR inside it", () => {
		assert.equal(urlOf("https://u:p\t@h/x"), `https://${MASK}@h/x`);
		assert.equal(urlOf("https://u\n:p@h/x"), `https://${MASK}@h/x`);
		assert.equal(urlOf("https:///u:\rp@h/x"), `https:///${MASK}@h/x`);
	});

	it("keeps tab, LF and CR from turning a plain string into userinfo", () => {
		for (const value of [
			"https://example.com/x\t",
			"https://example.com/a\nb@c",
			"https:\n//example.com/a@b",
			"1\t2://u:p@h",
			"\t://u:p@h",
		]) {
			assert.equal(urlOf(value), value, JSON.stringify(value));
		}
	});

	it("masks each URL in a comma-separated run, whatever its slashes", () => {
		assert.equal(
			urlOf("http://a:b@c,https:///d:e@f/,wss:\\\\g:h@i"),
			`http://${MASK}@c,https:///${MASK}@f/,wss:\\\\${MASK}@i`,
		);
	});

	it("masks it in a header value and in free text, not just under a URL key", () => {
		assert.deepEqual(
			redactCredentialHeaders({
				"x-forward": "see https:///user:pass@example.com/x now",
			}),
			{ "x-forward": `see https:///${MASK}@example.com/x now` },
		);
	});

	it("leaves a normal URL as it was", () => {
		assert.equal(
			urlOf("https://user:pass@example.com/x"),
			`https://${MASK}@example.com/x`,
		);
		for (const value of [
			"https://example.com/x",
			"https://example.com:8443/v1?next=a@b",
			"http://example.com",
			"wss://example.com/socket",
		]) {
			assert.equal(urlOf(value), value, value);
		}
	});

	it("leaves an @ in the path or query alone, however many slashes lead", () => {
		for (const value of [
			"https://example.com/a@b",
			"https:///example.com/a@b",
			"https:////example.com/a@b/c@d",
			"http:\\\\example.com/a@b",
			"https:///example.com?x=a@b",
			"https:///example.com#a@b",
			"https:///",
			"https:\\\\",
			"https:",
		]) {
			assert.equal(urlOf(value), value, value);
		}
	});

	it("keeps the extra-slash rule to special schemes", () => {
		for (const value of [
			"file:///home/user@x/y",
			"foo:///user:pass@host/x",
			"foo:\\\\user:pass@host/x",
			"foo:user:pass@host/x",
			"mailto:user@example.com",
		]) {
			assert.equal(urlOf(value), value, value);
		}
		assert.equal(urlOf("foo://user:pass@host/x"), `foo://${MASK}@host/x`);
	});

	it("stays linear on input made of colons, slashes and backslashes", () => {
		const started = Date.now();
		for (const value of [
			"http:".repeat(200_000),
			`http:${"\\".repeat(400_000)}`,
			`http:${"/".repeat(400_000)}x`,
			"http:\\".repeat(200_000),
			"a://".repeat(100_000),
			`http:${"\t\n\r".repeat(200_000)}x`,
			"h\t:".repeat(200_000),
			`${"a\t".repeat(200_000)}:`,
		]) {
			assert.equal(urlOf(value), value);
		}
		assert.ok(Date.now() - started < 5000);
	});

	// The oracle is the platform's own URL parser: whatever it reads as a
	// username or password must not survive in the masked text.
	it("hides every username and password new URL() finds, for any spelling of the separator", () => {
		const scheme = fc.constantFrom(
			"http",
			"https",
			"ws",
			"wss",
			"ftp",
			"HTTP",
			"Https",
		);
		const slashRun = fc
			.array(fc.constantFrom("/", "\\"), { maxLength: 6 })
			.map((chars) => chars.join(""));
		const word = fc.stringMatching(/^[a-z0-9]{1,8}$/);
		const host = fc.constantFrom("example.com", "example.com:8443", "[::1]");
		const tail = fc.constantFrom("", "/", "/p@q", "?k=v@w", "#f@g", "/a/b?c#d");
		// Tab, LF and CR the URL parser strips, put at random places in the text.
		const stripped = fc.array(
			fc.tuple(
				fc.double({ min: 0, max: 1, noNaN: true }),
				fc.constantFrom(
					String.fromCharCode(9),
					String.fromCharCode(10),
					String.fromCharCode(13),
				),
			),
			{ maxLength: 5 },
		);
		fc.assert(
			fc.property(
				scheme,
				slashRun,
				word,
				fc.option(word, { nil: undefined }),
				host,
				tail,
				stripped,
				(schemeName, slashes, user, pass, hostName, tailText, inserts) => {
					const username = `usr${user}`;
					const password = pass === undefined ? undefined : `pw${pass}`;
					const userinfo =
						password === undefined ? username : `${username}:${password}`;
					let text = `${schemeName}:${slashes}${userinfo}@${hostName}${tailText}`;
					for (const [place, char] of inserts) {
						const at = Math.floor(place * (text.length + 1));
						text = text.slice(0, at) + char + text.slice(at);
					}
					let parsed: URL;
					try {
						parsed = new URL(text);
					} catch {
						return;
					}
					if (parsed.username === "" && parsed.password === "") return;
					const masked = urlOf(text);
					if (parsed.username !== "") {
						assert.ok(
							!masked.includes(parsed.username),
							`${text} -> ${masked}`,
						);
					}
					if (parsed.password !== "") {
						assert.ok(
							!masked.includes(parsed.password),
							`${text} -> ${masked}`,
						);
					}
					assert.ok(masked.includes(`${MASK}@`), `${text} -> ${masked}`);
				},
			),
			{ numRuns: 500 },
		);
	});
});

// MT42: the Stryker pass over maskUrlUserinfo and its helper block (178
// mutants, 13 survived). Two survivors were real gaps, in the scheme part of
// CUSTOM_HOST_USERINFO, and the tests below kill them. The other seven are
// equivalent. Each was also run against a copy of the function with the mutant
// switched in, over 600000 random URL-like strings (63000 of them masked), and
// none gave different output.
//
// Equivalent mutants, as line:column of src/lib/credential-redaction.ts at
// 12ac94d:
// - 290:20 UnaryOperator, `noAtThrough = -1` to `+1`. The initial value only
//   matters to the `authority <= noAtThrough` check before the first no-`@`
//   authority. An authority starts after a colon that follows at least one
//   scheme letter, and a special scheme needs two (`ws:`), so authority is
//   always 3 or more. -1 and +1 both sit below that.
// - 305:10 EqualityOperator, `start > copied` to `>=`. At start === copied the
//   extra step reads the character before `copied`, which is the masked `@`
//   (or nothing at index 0). Neither is a scheme character, so the walk stops.
// - 319:5 ConditionalExpression, `authority < value.length` to `true`. Past the
//   end charAt returns "", which SLASH_RUN_CHAR rejects, so the loop ends there
//   anyway.
// - 319:5 EqualityOperator, `<` to `<=`. Same reason as above.
// - 329:7 EqualityOperator, `authority <= noAtThrough` to `<`. noAtThrough is
//   the index of a character that ended an earlier authority, so an authority
//   that starts exactly there starts on a terminator (or at the end). It reads
//   as empty, finds no `@`, and sets noAtThrough to the same index again.
// - 331:10 EqualityOperator, `end < value.length` to `<=`. At the end charAt
//   returns "" and URL_AUTHORITY_END rejects it, so end steps to length + 1.
//   Only noAtThrough sees the difference, and no authority can start past
//   length, so the skip check answers the same.
// - 347:9 ConditionalExpression, `copied === 0 ? value : ...` to `false`. With
//   nothing masked out is "" and copied is 0, so `out + value.slice(0)` is the
//   input again.
describe("MT42 scheme part of the custom_host userinfo rule", () => {
	const hostOf = (value: string): string =>
		(redactCredentials({ custom_host: value }) as { custom_host: string })
			.custom_host;

	it("masks userinfo after a bare // with no scheme", () => {
		assert.equal(hostOf("//user:pass@host:8080/v1"), `//${MASK}@host:8080/v1`);
	});

	it("masks userinfo after a scheme that holds a digit", () => {
		assert.equal(
			hostOf("s3://user:pass@host:8080/v1"),
			`s3://${MASK}@host:8080/v1`,
		);
	});
});

describe("a path or URL in a log that opens with a host", () => {
	it("loses its user and password", () => {
		assert.deepEqual(
			redactLogHeaders({
				path: "//u:p4ss@h/x",
				url: ["//u:p4ss@h/x?api_key=kkkk"],
			}),
			{
				path: "//[REDACTED]@h/x",
				url: ["//[REDACTED]@h/x?api_key=[REDACTED]"],
			},
		);
	});

	it("is otherwise unchanged", () => {
		const log = { path: "//h.example/x", url: "//h.example:8080/a@b" };
		assert.deepEqual(redactLogHeaders(log), log);
	});
});

describe("a list of hosts in a log or audit record", () => {
	const sent = "u:p4ss@h.example:8080";
	const shown = "[REDACTED]@h.example:8080";

	for (const key of ["hosts", "custom_hosts", "customHosts", "host"]) {
		it(`is masked under ${key} by every read`, () => {
			for (const [value, masked] of [
				[sent, shown],
				[
					[sent, "h2.example"],
					[shown, "h2.example"],
				],
			]) {
				const record = { [key]: value };
				const out = { [key]: masked };
				assert.deepEqual(redactLogHeaders(record), out);
				assert.deepEqual(redactAuditQueryParams(record), out);
				assert.equal(
					redactAuditQueryParams(JSON.stringify(record)),
					JSON.stringify(out),
				);
				assert.equal(
					redactAuditRequestBody(JSON.stringify(record), "/v1/configs", ""),
					JSON.stringify(out),
				);
			}
		});
	}

	it("isn't widened to config reads or the write guard", () => {
		const config = { hosts: [sent] };
		assert.deepEqual(redactCredentials(config), config);
	});

	it("is otherwise unchanged", () => {
		const record = { hosts: ["h.example", "h2.example:1"], custom_hosts: [] };
		assert.deepEqual(redactLogHeaders(record), record);
		const raw = JSON.stringify(record);
		assert.equal(redactAuditRequestBody(raw, "/v1/configs", ""), raw);
	});
});

describe("search text under a log's query", () => {
	it("stays readable when it only opens like JSON", () => {
		for (const query of [
			"[urgent] why did it fail",
			"{name} is empty",
			"[[Runbook]] how do I rotate keys",
			'["timeout"] errors from the gateway',
			'{"name"} is empty',
			"[[1,2],[3,4]] determinant",
		]) {
			assert.deepEqual(redactLogHeaders({ query }), { query });
		}
	});

	it("still loses a URL's credentials", () => {
		assert.deepEqual(
			redactLogHeaders({ query: "[a] https://h/x?api_key=kkkk" }),
			{ query: "[a] https://h/x?api_key=[REDACTED]" },
		);
	});

	it("is withheld when it is cut-off JSON or real parameters", () => {
		const cut = '{"api_key": "kkkk';
		assert.deepEqual(redactLogHeaders({ query: cut }), {
			query: "[REDACTED]",
		});
		assert.deepEqual(redactLogHeaders({ query_params: "[a] b" }), {
			query_params: "[REDACTED]",
		});
	});
});

describe("query parameters given as a list", () => {
	const listed = [
		{ name: "api_key", value: "kkkk-1" },
		{ key: "password", value: "kkkk-2" },
		["sig", "kkkk-3"],
		{ name: "url", value: "https://u:p4ss@h/x", note: "n" },
		["custom_host", "u:p4ss@h"],
		{ name: "page", value: "2" },
		{ name: "api_key_id", value: "5" },
		["api_key", ""],
		["ids", ["a", "b"]],
	];
	const masked = [
		{ name: "api_key", value: "[REDACTED]" },
		{ key: "password", value: "[REDACTED]" },
		["sig", "[REDACTED]"],
		{ name: "url", value: "https://[REDACTED]@h/x", note: "n" },
		["custom_host", "[REDACTED]@h"],
		{ name: "page", value: "2" },
		{ name: "api_key_id", value: "5" },
		["api_key", ""],
		["ids", ["a", "b"]],
	];

	it("is masked by the audit read", () => {
		assert.deepEqual(redactAuditQueryParams(listed), masked);
		assert.equal(
			redactAuditQueryParams(JSON.stringify(listed)),
			JSON.stringify(masked),
		);
	});

	for (const key of ["query_params", "queryParams", "query"]) {
		it(`is masked in a gateway log under ${key}`, () => {
			assert.deepEqual(redactLogHeaders({ request: { [key]: listed } }), {
				request: { [key]: masked },
			});
			assert.deepEqual(redactLogHeaders({ [key]: JSON.stringify(listed) }), {
				[key]: JSON.stringify(masked),
			});
			assert.deepEqual(
				redactLogHeaders({ [key]: { api_key: "kkkk", page: "2" } }),
				{ [key]: { api_key: "[REDACTED]", page: "2" } },
			);
			assert.deepEqual(redactLogHeaders({ [key]: "api_key=kkkk&page=2" }), {
				[key]: "api_key=[REDACTED]&page=2",
			});
		});
	}

	it("leaves ordinary lists as they were", () => {
		for (const value of [
			{ ids: ["a", "b"] },
			{ filters: [["a", "b"]], ids: ["api_key", "b"] },
			["a", "b"],
			// A flat `["api_key", "b"]` is a name and its value, so it is masked.
			["api_key", "b", "c"],
		]) {
			assert.deepEqual(redactAuditQueryParams(value), value);
			const raw = JSON.stringify(value);
			assert.equal(redactAuditQueryParams(raw), raw);
			assert.deepEqual(redactLogHeaders({ query_params: value }), {
				query_params: value,
			});
		}
	});

	it("is cut off at the depth cap", () => {
		let value: unknown = [{ name: "api_key", value: "kkkk" }];
		for (let i = 0; i < 100; i++) value = { a: value };
		for (const out of [
			redactAuditQueryParams(value),
			redactLogHeaders({ query: value }),
		]) {
			assert.ok(!JSON.stringify(out).includes("kkkk"));
		}
	});
});

describe("an API key ID in a log path or URL", () => {
	it("stays readable, as the audit read shows it", () => {
		const log = {
			path: "/v1/x?api_key_id=5",
			url: "https://h.example/x?api_key_ids=5,6",
			custom_host: "https://h.example/x?api_key_id=5",
		};
		assert.deepEqual(redactLogHeaders(log), log);
	});

	it("doesn't unmask the key itself", () => {
		assert.deepEqual(
			redactLogHeaders({ path: "/v1/x?api_key_id=5&api_key=kkkk" }),
			{ path: "/v1/x?api_key_id=5&api_key=[REDACTED]" },
		);
	});
});

describe("a header map under a log's query", () => {
	const config = JSON.stringify({ api_key: "kkkk" });
	const maskedConfig = JSON.stringify({ api_key: "[REDACTED]" });
	const rows: Array<[label: string, sent: unknown, shown: unknown]> = [
		[
			"a list of pairs",
			{ response_headers: [["Authorization", "Bearer kkk"]] },
			{ response_headers: [["Authorization", "[REDACTED]"]] },
		],
		[
			"session and auth headers",
			{ request_headers: { "Mcp-Session-Id": "SESS", "X-Auth": "AAA" } },
			{
				request_headers: {
					"Mcp-Session-Id": "[REDACTED]",
					"X-Auth": "[REDACTED]",
				},
			},
		],
		[
			"config and custom host headers",
			{
				request_headers: {
					"x-portkey-config": config,
					"x-portkey-custom-host": "u:p@a, u:p@b",
				},
			},
			{
				request_headers: {
					"x-portkey-config": maskedConfig,
					"x-portkey-custom-host": "[REDACTED]@a, [REDACTED]@b",
				},
			},
		],
		[
			"a header map given as a JSON string",
			{ request_headers: JSON.stringify({ "X-Auth": "AAA" }) },
			{ request_headers: JSON.stringify({ "X-Auth": "[REDACTED]" }) },
		],
		[
			"a header map inside a query list",
			[{ request_headers: { "X-Auth": "AAA" } }],
			[{ request_headers: { "X-Auth": "[REDACTED]" } }],
		],
	];

	for (const key of ["query", "query_params", "queryParams"]) {
		it(`is masked under ${key}`, () => {
			for (const [label, sent, shown] of rows) {
				assert.deepEqual(
					redactLogHeaders({ [key]: sent }),
					{ [key]: shown },
					label,
				);
				assert.deepEqual(
					redactLogHeaders({ [key]: JSON.stringify(sent) }),
					{ [key]: JSON.stringify(shown) },
					label,
				);
			}
		});
	}

	it("leaves a JSON string with nothing to mask as it was", () => {
		const query = '{ "request_headers": { "Content-Type": "a/b" } }';
		assert.deepEqual(redactLogHeaders({ query }), { query });
	});
});

describe("free text under a log's query", () => {
	it("comes back unchanged", () => {
		for (const query of [
			"how do I set key=value; code=5 in nginx?",
			"SELECT * FROM t WHERE key='a' AND code=5",
			'{ user(filter: {"a": 1}) { name } }',
			'[INFO] "status": failed',
			"code: 5",
			"[warn]code=5",
		]) {
			assert.deepEqual(redactLogHeaders({ query }), { query });
		}
	});

	it("is read as parameters when it is one run of name=value", () => {
		for (const [query, shown] of [
			["?api_key=kkkk", "?api_key=[REDACTED]"],
			["page=2&api_key=kkkk", "page=2&api_key=[REDACTED]"],
			["/v1/x?api_key=kkkk", "/v1/x?api_key=[REDACTED]"],
		]) {
			assert.deepEqual(redactLogHeaders({ query }), { query: shown });
		}
	});

	it("is withheld when it opens like cut-off JSON data", () => {
		for (const query of [
			'[["api_key","kkkkSECRET',
			'[{"api_key": "kkkk',
			'["kkkk',
			'{ "api_key": "kk==',
			'[ {"password": "kkkk',
		]) {
			assert.deepEqual(redactLogHeaders({ query }), { query: "[REDACTED]" });
		}
	});

	it("is withheld when cut-off JSON names a credential further in", () => {
		for (const query of [
			'[1, {"api_key": "kkkk',
			'[[["api_key","kkkk',
			'{"a\\"b": 1, "api_key": "kkkk',
			' \n{"n": 1, "api\\u005fkey" : "kkkk',
			// Only the decoded spelling of these two names a credential.
			'[1,{"\\u0070assword":"kk',
			'[1, {"api_ke\\u0079": "kk',
			'[1,{"\\u0061pi_key":"kk',
			'[1, ["x-portkey-api-key", "kkkk',
			'[null, {"api_key": "k',
			'[-1.5e3 , {"api_key": "k',
			'[true,{"api_key": "k',
			'\u200B [ false , {"api_key": "k',
			'["timeout"] "code": 500',
		]) {
			assert.deepEqual(
				redactLogHeaders({ query }),
				{ query: "[REDACTED]" },
				query,
			);
		}
	});

	it("stays readable when it can't be the start of cut-off JSON", () => {
		for (const query of [
			'[warn] "code": 500',
			'[x] "key", retry',
			'[1] "code": 500',
			'{name} "key": x',
			'[nullable, "password": x',
			'[1] how do I set "api_key" in nginx?',
			'[1] why is {"api_key_id": 5} rejected',
			'{"name"} is empty, "password" too',
			'["a"] "bad \\x escape": 1',
			'query { user(filter: {"a": 1}) { name } }',
		]) {
			assert.deepEqual(redactLogHeaders({ query }), { query }, query);
		}
	});

	it("is scanned in linear time", () => {
		const long = (unit: string) => unit.repeat(200_000 / unit.length);
		const queries = ['"', '\\"', '"a', '\\"a', '" ', '"x",', "\\"].map(
			(unit) => `["x"] ${long(unit)}`,
		);
		for (const unit of ["1", " "]) {
			for (const open of ["", "[", "[1", "[-1.", "[1e"]) {
				queries.push(`${open}${long(unit)}x`);
			}
		}
		for (const query of queries) {
			const started = performance.now();
			redactLogHeaders({ query });
			assert.ok(performance.now() - started < 2000, query.slice(0, 12));
		}
	});

	it("keeps the strict reading under query_params and queryParams", () => {
		for (const key of ["query_params", "queryParams"]) {
			assert.deepEqual(redactLogHeaders({ [key]: "[INFO] failed" }), {
				[key]: "[REDACTED]",
			});
		}
	});
});

describe("an API key ID in a log's header value", () => {
	it("stays readable, as it does elsewhere in the log", () => {
		const headers = {
			referer: "https://h.example/x?api_key_id=5",
			"x-path": "/v1?api_key_ids=5,6",
			"x-next": "/v1?next=https%3A%2F%2Fa.example%3Fapi_key_id%3D5",
			"x-portkey-custom-host": "https://h.example/x?api_key_id=5",
		};
		for (const log of [{ headers }, { request: { headers: [headers] } }]) {
			assert.deepEqual(redactLogHeaders(log), log);
		}
		assert.deepEqual(redactCredentialHeaders(headers), headers);
	});

	it("doesn't unmask the key itself", () => {
		assert.deepEqual(
			redactLogHeaders({
				headers: {
					referer: "https://h.example/x?api_key_id=5&api_key=kkkk",
					"x-portkey-custom-host": "u:p@h.example/x?api_key_id=5&sig=kkkk",
				},
			}),
			{
				headers: {
					referer: "https://h.example/x?api_key_id=5&api_key=[REDACTED]",
					"x-portkey-custom-host":
						"[REDACTED]@h.example/x?api_key_id=5&sig=[REDACTED]",
				},
			},
		);
	});

	it("is still masked in a config read", () => {
		const config = { note: "https://h.example/x?api_key_id=5" };
		assert.deepEqual(redactCredentials(config), {
			note: "https://h.example/x?api_key_id=[REDACTED]",
		});
	});
});

describe("a string in a list of query parameters", () => {
	const sent = [
		"api_key=kkkk",
		"page=2&sig=kkkk",
		"?password=kkkk",
		"//u:p4ss@h.example/x?page=1",
		"page=1",
		"hello api_key=b",
		"how do I rotate",
	];
	const shown = [
		"api_key=[REDACTED]",
		"page=2&sig=[REDACTED]",
		"?password=[REDACTED]",
		"//[REDACTED]@h.example/x?page=1",
		"page=1",
		"hello api_key=b",
		"how do I rotate",
	];

	it("is read as parameters when it is one run of name=value", () => {
		for (const key of ["query", "query_params", "queryParams"]) {
			assert.deepEqual(redactLogHeaders({ [key]: sent }), { [key]: shown });
		}
		assert.deepEqual(redactAuditQueryParams(sent), shown);
		assert.equal(
			redactAuditQueryParams(JSON.stringify(sent)),
			JSON.stringify(shown),
		);
		assert.deepEqual(redactAuditQueryParams(shown), shown);
	});
});

describe("a bare @ name under a host key in a read", () => {
	it("comes back as it was", () => {
		const record = {
			host: "@type",
			custom_host: "@id",
			hosts: ["@type", "@context"],
		};
		assert.deepEqual(redactLogHeaders(record), record);
		assert.deepEqual(redactAuditQueryParams(record), record);
		const raw = JSON.stringify({ hosts: record.hosts });
		assert.equal(redactAuditRequestBody(raw, "/v1/configs", ""), raw);
	});

	it("doesn't unmask userinfo", () => {
		assert.deepEqual(
			redactLogHeaders({ hosts: ["@type", "u:p@h"], host: "@type@h" }),
			{ hosts: ["@type", "[REDACTED]@h"], host: "[REDACTED]@h" },
		);
	});
});

describe("a name after ; in a URL field", () => {
	it("holds no white space, so a secret keeps what follows", () => {
		for (const [sent, shown] of [
			["https://h/x?sig=abc;def ghi=tail", "https://h/x?sig=[REDACTED]"],
			["https://h/x?sig=abc;de\tf=tail", "https://h/x?sig=[REDACTED]"],
			[
				"https://h/x?q=%3Fsig%3Dabc;def ghi=tail",
				"https://h/x?q=%3Fsig%3D[REDACTED]",
			],
			[
				"https://h/x?sig=abc;def=1&n=a b",
				"https://h/x?sig=[REDACTED];def=1&n=a b",
			],
		] as const) {
			assert.deepEqual(redactCredentials({ url: sent }), { url: shown });
			assert.deepEqual(redactLogHeaders({ url: sent }), { url: shown });
		}
	});

	it("is read both ways from a sent URL", () => {
		const url = "https://h/x?sig=abc;def ghi=tail";
		assert.deepEqual(urlSecrets(url, "url"), ["abc"]);
		assert.deepEqual(wholeUrlSecrets(url, "url"), ["abc;def ghi=tail"]);
		const nested = "https://h/x?q=%3Fsig%3Dabc;def ghi=tail";
		assert.deepEqual(encodedUrlSecrets(nested, "url"), ["abc"]);
		assert.deepEqual(wholeUrlSecrets(nested, "url"), ["abc;def ghi=tail"]);
	});

	it("adds no second value when both ways agree", () => {
		for (const url of [
			"https://h/x?sig=abc",
			"https://h/x?sig=abc;de=1",
			"https://h/x?sig=abc;de",
			"https://h/x?q=%3Fsig%3Dabc;de",
		]) {
			assert.deepEqual(wholeUrlSecrets(url, "url"), [], url);
		}
		// Free text ends a URL at a space, so there is one way to read it.
		assert.deepEqual(wholeUrlSecrets("https://h/x?sig=abc;de f=1", "note"), []);
	});
});

describe("an API key ID in a config's custom_host", () => {
	it("is still masked, as a config read did before", () => {
		assert.deepEqual(
			redactCredentials({ custom_host: "https://h?api_key_id=5" }),
			{ custom_host: "https://h?api_key_id=[REDACTED]" },
		);
	});
});

describe("hosts joined by a comma in a log or audit record", () => {
	const sent = "u:pw@a, u2:pw2@b";
	const shown = "[REDACTED]@a, [REDACTED]@b";

	for (const key of ["hosts", "custom_hosts", "host", "custom_host"]) {
		it(`all lose their user and password under ${key}`, () => {
			const record = { [key]: sent };
			const out = { [key]: shown };
			assert.deepEqual(redactLogHeaders(record), out);
			assert.deepEqual(redactAuditQueryParams(record), out);
			assert.equal(
				redactAuditRequestBody(JSON.stringify(record), "/v1/configs", ""),
				JSON.stringify(out),
			);
		});
	}
});

describe("other spellings of a query list entry", () => {
	it("is masked by both reads", () => {
		const listed = [
			{ Name: "api_key", Value: "kkkk-1" },
			{ KEY: "password", VALUE: "kkkk-2" },
			["api_key", "kkkk-3", "kkkk-4"],
			{ name: "page", key: "api_key", value: "kkkk-5" },
			{ name: "api_key", key: "page", value: "kkkk-6" },
			["page", "2", "3"],
			{ Name: "page", Value: "2" },
		];
		const masked = [
			{ Name: "api_key", Value: "[REDACTED]" },
			{ KEY: "password", VALUE: "[REDACTED]" },
			["api_key", "[REDACTED]", "[REDACTED]"],
			{ name: "page", key: "[REDACTED]", value: "[REDACTED]" },
			{ name: "api_key", key: "[REDACTED]", value: "[REDACTED]" },
			["page", "2", "3"],
			{ Name: "page", Value: "2" },
		];
		assert.deepEqual(redactAuditQueryParams(listed), masked);
		assert.deepEqual(redactLogHeaders({ query_params: listed }), {
			query_params: masked,
		});
	});
});
