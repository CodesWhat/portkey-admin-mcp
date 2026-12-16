/**
 * PF3. Key classification now normalizes a key once per property and splits it
 * into words only when its normalized spelling holds "token", and a body that
 * is already the redacted text skips the equality and duplicate-member checks.
 * Neither may change an output. These tests hold the classifier to a copy of
 * the earlier one over a generated corpus, and pin the audit body outputs.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	isRedactedKey,
	redactAuditRequestBody,
	redactCredentials,
} from "../src/lib/credential-redaction.js";

const SENSITIVE_KEY =
	/(?:secret|password|passwd|passphrase|credential|privatekey|apikey|accesskey|authorization|bearer|cookie|serviceaccountjson)/;
const TOKEN_NON_SECRET_NEXT = new Set([
	"limit",
	"count",
	"budget",
	"endpoint",
	"url",
	"uri",
	"type",
	"id",
]);

function referenceKeyWords(key: string): string[] {
	return key
		.replace(/([a-z\d])([A-Z])/g, "$1 $2")
		.replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ")
		.split(/[_\-.\s]+/)
		.filter(Boolean)
		.map((word) => word.toLowerCase());
}

function referenceIsToken(words: readonly string[]): boolean {
	let afterLimitWord = false;
	for (let index = 0; index < words.length; index += 1) {
		const word = words[index] as string;
		if (word === "max" || word === "min") {
			afterLimitWord = true;
		} else if (
			!afterLimitWord &&
			(word === "token" || (word.length > 5 && word.endsWith("token")))
		) {
			const next = words[index + 1];
			if (next === undefined || !TOKEN_NON_SECRET_NEXT.has(next)) return true;
		}
	}
	return false;
}

function referenceNormalize(key: string): string {
	return key.toLowerCase().replace(/[_\-\s.]/g, "");
}

function referenceIsRedactedKey(key: string): boolean {
	const normalized = referenceNormalize(key);
	if (normalized === "customheaders" || normalized === "headers") return true;
	if (normalized === "secretreferenceid") return false;
	return (
		SENSITIVE_KEY.test(normalized) || referenceIsToken(referenceKeyWords(key))
	);
}

const WORDS = [
	"token",
	"tokens",
	"access",
	"refresh",
	"max",
	"min",
	"limit",
	"id",
	"url",
	"api",
	"key",
	"secret",
	"reference",
	"auth",
	"count",
	"custom",
	"headers",
	"host",
	"x",
	"Token",
	"TOKEN",
	"accessToken",
	"AccessTOKEN",
	"XMLToken",
	"bearer",
	"password",
	"budget",
	"toKen",
	"TOKEN",
	"İd",
];
const SEPARATORS = ["", "_", "-", ".", " ", "__", "-_"];

describe("PF3 key classification matches the earlier classifier", () => {
	it("agrees on every one-, two- and three-word key", () => {
		let checked = 0;
		for (const first of WORDS) {
			for (const sep of SEPARATORS) {
				for (const second of ["", ...WORDS]) {
					const thirds = second === "" ? [""] : ["", "token", "id", "Key"];
					for (const third of thirds) {
						const key = [first, second, third]
							.filter((part) => part !== "")
							.join(sep);
						assert.equal(
							isRedactedKey(key),
							referenceIsRedactedKey(key),
							`key ${JSON.stringify(key)}`,
						);
						checked += 1;
					}
				}
			}
		}
		assert.ok(checked > 10000);
	});

	it("agrees on keys with no token word at all", () => {
		for (const key of [
			"",
			"a",
			"name",
			"max_tokens",
			"tokens",
			"token_limit",
			"secret_reference_id",
			"secretReferenceId",
			"custom_headers",
			"Headers",
			"x-portkey-config",
			"workspace_id",
			"retry_attempts",
		]) {
			assert.equal(isRedactedKey(key), referenceIsRedactedKey(key), key);
		}
	});
});

describe("PF3 redactCredentials output", () => {
	it("masks the same properties as before", () => {
		const input = {
			name: "n",
			accessToken: "a",
			max_tokens: 5,
			token_limit: 9,
			api_key: "k",
			secret_reference_id: "ref",
			custom_headers: { x: "y" },
			headers: null,
			custom_host: "https://u:p@h.example/x",
			host: "u:p@h.example",
			callback_url: "https://a:b@c.example/y",
			nested: { refreshToken: "r", Authorization: "z", count: 1 },
			list: [{ idToken: "t" }, { token_count: 2 }],
		};
		assert.deepEqual(redactCredentials(input), {
			name: "n",
			accessToken: "[REDACTED]",
			max_tokens: 5,
			token_limit: 9,
			api_key: "[REDACTED]",
			secret_reference_id: "ref",
			custom_headers: { x: "[REDACTED]" },
			headers: null,
			custom_host: "https://[REDACTED]@h.example/x",
			host: "[REDACTED]@h.example",
			callback_url: "https://[REDACTED]@c.example/y",
			nested: {
				refreshToken: "[REDACTED]",
				Authorization: "[REDACTED]",
				count: 1,
			},
			list: [{ idToken: "[REDACTED]" }, { token_count: 2 }],
		});
	});
});

describe("PF3 redactAuditRequestBody output", () => {
	const plain = (uri: string, type: string) => [uri, type] as const;

	it("returns a compact body that holds nothing to mask as it was", () => {
		const raw = JSON.stringify({ a: 1, b: [1, 2, { c: "d" }] });
		assert.equal(
			redactAuditRequestBody(raw, ...plain("/v1/configs", "config")),
			raw,
		);
	});

	it("returns a pretty-printed body that holds nothing to mask as it was", () => {
		const raw = JSON.stringify({ a: 1, b: [1, 2] }, null, 2);
		assert.equal(
			redactAuditRequestBody(raw, ...plain("/v1/configs", "config")),
			raw,
		);
	});

	it("re-serialises a body that repeats a member", () => {
		const raw = '{"api_key":"first","name":"x","api_key":"second"}';
		assert.equal(
			redactAuditRequestBody(raw, ...plain("/v1/configs", "config")),
			'{"api_key":"[REDACTED]","name":"x"}',
		);
		const dup = '{"a":1,"a":2}';
		assert.equal(
			redactAuditRequestBody(dup, ...plain("/v1/configs", "config")),
			'{"a":2}',
		);
	});

	it("masks a credential in a compact body", () => {
		const raw = JSON.stringify({ name: "x", api_key: "secret-value" });
		assert.equal(
			redactAuditRequestBody(raw, ...plain("/v1/configs", "config")),
			'{"name":"x","api_key":"[REDACTED]"}',
		);
	});

	it("masks a bare key member on a provider write", () => {
		const raw = JSON.stringify({ name: "x", key: "provider-secret" });
		assert.equal(
			redactAuditRequestBody(raw, ...plain("/v1/integrations", "integration")),
			'{"name":"x","key":"[REDACTED]"}',
		);
		assert.equal(
			redactAuditRequestBody(raw, ...plain("/v1/configs", "config")),
			raw,
		);
	});

	it("keeps its behaviour for text that isn't a JSON object or array", () => {
		assert.equal(redactAuditRequestBody("", "/v1/configs", "config"), "");
		assert.equal(redactAuditRequestBody("12", "/v1/configs", "config"), "12");
		assert.equal(
			redactAuditRequestBody("{oops", "/v1/integrations", "integration"),
			"[REDACTED]",
		);
		assert.equal(
			redactAuditRequestBody("{oops", "/v1/configs", "config"),
			"{oops",
		);
	});
});
