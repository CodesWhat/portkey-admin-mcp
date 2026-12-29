/**
 * SR6 redaction gaps, one block per finding. Each test fails on the code as it
 * was before the fix. S6-1 (the operator key reaching a caller) is covered in
 * caller-key.test.ts, next to the harness that drives the HTTP transport.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import {
	assertNoRedactedMarkers,
	definitionSecrets,
	redactAuditQueryParams,
	redactAuditRequestBody,
	redactAuditRequestHeaders,
	redactAuditUri,
	redactCredentialHeaders,
	redactCredentials,
	redactLogHeaders,
	redactUrlUserinfo,
} from "../src/lib/credential-redaction.js";
import { redactErrorText } from "../src/lib/error-text-redaction.js";
import { createMcpServer } from "../src/lib/mcp-server.js";
import { redactStringValues } from "../src/lib/redact-values.js";
import { splitOutputSchemas } from "../src/lib/secret-shapes.js";
import { scrubSentCredentials } from "../src/lib/sent-credentials.js";
import { AuditService } from "../src/services/audit.service.js";
import {
	BaseService,
	resolveRedactValues,
} from "../src/services/base.service.js";
import { LoggingService } from "../src/services/logging.service.js";
import { McpIntegrationsService } from "../src/services/mcp-integrations.service.js";
import { McpServersService } from "../src/services/mcp-servers.service.js";
import { registerAuditTools } from "../src/tools/audit.tools.js";
import { registerLoggingTools } from "../src/tools/logging.tools.js";
import { registerMcpIntegrationsTools } from "../src/tools/mcp-integrations.tools.js";
import { registerMcpServersTools } from "../src/tools/mcp-servers.tools.js";
import { registerToolCallbacks } from "./helpers/tool-registry.js";

const MASK = "[REDACTED]";
const BASE_URL = "https://api.example.com/v1";
const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_ENV = { ...process.env };

let upstream: unknown = {};

beforeEach(() => {
	globalThis.fetch = (async () =>
		Response.json(upstream)) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = ORIGINAL_FETCH;
	process.env = { ...ORIGINAL_ENV };
	mock.restoreAll();
});

type ToolCallback = (params: unknown) => Promise<{
	structuredContent?: Record<string, unknown>;
	content?: Array<{ text?: string }>;
}>;

function tool(
	name: string,
	register: (server: never) => void,
): (params: unknown) => Promise<string> {
	const callback = registerToolCallbacks((server) =>
		register(server as never),
	).get(name) as ToolCallback | undefined;
	assert.ok(callback, `expected ${name} to be registered`);
	return async (params) => {
		const result = await callback(params);
		return result.content?.[0]?.text ?? "";
	};
}

describe("S6-3a: URL userinfo with an apostrophe in the password", () => {
	it("masks a password holding an apostrophe, which the URL parser allows", () => {
		const url = "https://user:pa'ss-CANARY@example.invalid/v1";
		assert.equal(new URL(url).password, "pa'ss-CANARY");
		assert.deepEqual(redactCredentials({ url }), {
			url: `https://${MASK}@example.invalid/v1`,
		});
	});

	it("masks it in a header value that isn't a credential header", () => {
		const out = redactCredentialHeaders({
			Referer: "see http://u:p'q-CANARY@h.invalid/x for details",
		}) as { Referer: string };
		assert.equal(out.Referer, `see http://${MASK}@h.invalid/x for details`);
	});

	it("still splits a comma-separated pair of URLs", () => {
		assert.deepEqual(redactCredentials({ url: "http://a:b@c,http://d:e@f" }), {
			url: `http://${MASK}@c,http://${MASK}@f`,
		});
	});

	it("still ends the authority at a double quote and at a path", () => {
		assert.deepEqual(redactCredentials({ url: 'x "http://h.invalid" a@b' }), {
			url: 'x "http://h.invalid" a@b',
		});
		assert.deepEqual(redactCredentials({ url: "https://h.invalid/p?x=a@b" }), {
			url: "https://h.invalid/p?x=a@b",
		});
	});
});

describe("S6-3b: custom_host with an empty authority run", () => {
	for (const value of [
		"https:///user:CANARY@example.invalid",
		"https:////user:CANARY@example.invalid",
		"http:\\\\user:CANARY@example.invalid",
	]) {
		it(`masks userinfo in ${value}`, () => {
			const out = redactCredentials({ custom_host: value }) as {
				custom_host: string;
			};
			assert.ok(!out.custom_host.includes("CANARY"), out.custom_host);
			assert.ok(out.custom_host.includes(MASK), out.custom_host);
		});
	}

	it("still masks a scheme-less host and leaves a plain host alone", () => {
		assert.deepEqual(redactCredentials({ custom_host: "user:CANARY@host" }), {
			custom_host: `${MASK}@host`,
		});
		assert.deepEqual(redactCredentials({ custom_host: "//u:p@host.invalid" }), {
			custom_host: `//${MASK}@host.invalid`,
		});
		assert.deepEqual(
			redactCredentials({ custom_host: "https://host.invalid/v1" }),
			{ custom_host: "https://host.invalid/v1" },
		);
	});
});

describe("S6-4: URL fields in logs and MCP records", () => {
	const url = "https://user:CANARY@example.invalid/v1";

	it("masks request.url and other URL-named log fields, not bodies", () => {
		const log = {
			request: { url, method: "POST", body: { url } },
			request_url: url,
			response: { status: 200 },
			snapshot: { upstream_endpoint: url },
		};
		const out = redactLogHeaders(log) as typeof log;
		assert.equal(out.request.url, `https://${MASK}@example.invalid/v1`);
		assert.equal(out.request_url, `https://${MASK}@example.invalid/v1`);
		assert.equal(
			out.snapshot.upstream_endpoint,
			`https://${MASK}@example.invalid/v1`,
		);
		assert.equal(out.request.body.url, url, "bodies are left alone");
	});

	it("masks request.url in get_log", async () => {
		upstream = { id: "l1", request: { url, method: "POST", headers: {} } };
		const getLog = tool("get_log", (server) =>
			registerLoggingTools(server, {
				logging: new LoggingService("test-key", BASE_URL),
			} as never),
		);
		const text = await getLog({ log_id: "l1" });
		assert.ok(!text.includes("CANARY"), text);
		assert.ok(text.includes(`https://${MASK}@example.invalid/v1`), text);
	});

	it("masks url in get_mcp_integration", async () => {
		upstream = {
			id: "i1",
			name: "n",
			slug: "s",
			url,
			auth_type: "none",
			transport: "http",
			created_at: "2026-01-01T00:00:00Z",
			last_updated_at: null,
		};
		const get = tool("get_mcp_integration", (server) =>
			registerMcpIntegrationsTools(server, {
				mcpIntegrations: new McpIntegrationsService("test-key", BASE_URL),
			} as never),
		);
		const text = await get({ id: "i1" });
		assert.ok(!text.includes("CANARY"), text);
		assert.ok(text.includes(`https://${MASK}@example.invalid/v1`), text);
	});

	it("masks the integration urls in get_mcp_server and test_mcp_server", async () => {
		const register = (server: never) =>
			registerMcpServersTools(server, {
				mcpServers: new McpServersService("test-key", BASE_URL),
			} as never);
		upstream = {
			id: "m1",
			name: "n",
			slug: "s",
			mcp_integration_id: "i1",
			mcp_integration_url: url,
			mcp_integration_details: {
				id: "i1",
				slug: "s",
				status: "active",
				url,
				transport: "http",
				auth_type: "none",
			},
			status: "active",
			created_at: "2026-01-01T00:00:00Z",
		};
		const getServer = tool("get_mcp_server", register);
		const server = await getServer({ id: "m1" });
		assert.ok(!server.includes("CANARY"), server);

		upstream = { success: true, url, status_code: 200 };
		const testServer = tool("test_mcp_server", register);
		const tested = await testServer({ id: "m1" });
		assert.ok(!tested.includes("CANARY"), tested);
		assert.ok(tested.includes(`https://${MASK}@example.invalid/v1`), tested);
	});
});

describe("S6-5: x-portkey-config as a comma-joined header", () => {
	it("masks a config id joined to an inline config", () => {
		for (const value of [
			'pc-demo, {"api_key":"PROVIDER_CANARY"}',
			'pc-demo,[{"api_key":"PROVIDER_CANARY"}]',
			'pc-a, pc-b,\n{"override_params":{"api_key":"PROVIDER_CANARY"}}',
		]) {
			const out = redactCredentialHeaders({ "x-portkey-config": value }) as {
				"x-portkey-config": string;
			};
			assert.equal(out["x-portkey-config"], MASK, value);
		}
	});

	it("masks it inside a log header map", () => {
		const out = redactLogHeaders({
			request: {
				headers: {
					"X-Portkey-Config": 'pc-demo, {"api_key":"PROVIDER_CANARY"}',
				},
			},
		}) as { request: { headers: Record<string, string> } };
		assert.equal(out.request.headers["X-Portkey-Config"], MASK);
	});

	it("leaves plain config ids, lists of ids and a lone inline config readable", () => {
		for (const value of ["pc-demo", "pc-a, pc-b", "pc-a,pc-b,pc-c"]) {
			assert.deepEqual(redactCredentialHeaders({ "x-portkey-config": value }), {
				"x-portkey-config": value,
			});
		}
		assert.deepEqual(
			redactCredentialHeaders({
				"x-portkey-config": '{"retry":{"attempts":3}}',
			}),
			{ "x-portkey-config": '{"retry":{"attempts":3}}' },
		);
	});
});

describe("S6-6: duplicate JSON members", () => {
	it("does not return a header string whose dropped member held a credential", () => {
		const raw =
			'{"Authorization":"Bearer CANARY","Authorization":"[REDACTED]"}';
		const out = redactCredentialHeaders(raw) as string;
		assert.ok(!out.includes("CANARY"), out);
		assert.deepEqual(JSON.parse(out), { Authorization: MASK });
	});

	it("covers the audit and log header paths", () => {
		const raw = '{"x-api-key":"CANARY","x-api-key":"[REDACTED]"}';
		assert.ok(
			!String(redactCredentialHeaders(raw)).includes("CANARY"),
			"redactCredentialHeaders",
		);
		const audit = redactCredentialHeaders(`[${raw}]`);
		assert.ok(!String(audit).includes("CANARY"), String(audit));
		const log = redactLogHeaders({ headers: raw }) as { headers: string };
		assert.ok(!log.headers.includes("CANARY"), log.headers);
	});

	it("covers an inline x-portkey-config with a repeated member", () => {
		const raw = '{"api_key":"PROVIDER_CANARY","api_key":"[REDACTED]"}';
		const out = redactCredentialHeaders({ "x-portkey-config": raw }) as {
			"x-portkey-config": string;
		};
		assert.ok(
			!out["x-portkey-config"].includes("PROVIDER_CANARY"),
			out["x-portkey-config"],
		);
	});

	it("catches a repeated member in a nested object and under an escaped name", () => {
		const nested =
			'{"outer":{"authorization":"CANARY","authorization":"[REDACTED]"}}';
		assert.ok(
			!String(redactCredentialHeaders(nested)).includes("CANARY"),
			"nested",
		);
		const escaped = '{"Authoriza\\u0074ion":"CANARY","Authorization":"x"}';
		assert.ok(
			!String(redactCredentialHeaders(escaped)).includes("CANARY"),
			"escaped",
		);
	});

	it("keeps the original text, spacing included, when nothing repeats", () => {
		const spaced =
			'{ "Content-Type": "application/json",\n  "x": [1, {"a": 1}] }';
		assert.equal(redactCredentialHeaders(spaced), spaced);
		const sameNameElsewhere = '{"a":{"k":1},"b":{"k":2},"c":[{"k":3},{"k":4}]}';
		assert.equal(redactCredentialHeaders(sameNameElsewhere), sameNameElsewhere);
		const withBraces = '{"a":"{\\"k\\":1,\\"k\\":2}"}';
		assert.equal(redactCredentialHeaders(withBraces), withBraces);
	});
});

describe("S6-7: URLSearchParams spelling of a key", () => {
	const keys = [
		"sk~live-CANARY-0123456789",
		"sk live CANARY 0123456789",
		"sk!live'(CANARY)*0123456789",
		"a b",
	];

	for (const key of keys) {
		it(`scrubs the form-encoded echo of ${JSON.stringify(key)}`, () => {
			const echoed = new URLSearchParams({ k: key }).toString();
			assert.equal(
				redactStringValues(`?${echoed}&x=1`, [key]),
				`?k=${MASK}&x=1`,
			);
			const lowered = echoed.replace(/%[0-9A-F]{2}/g, (hex) =>
				hex.toLowerCase(),
			);
			assert.equal(redactStringValues(`?${lowered}`, [key]), `?k=${MASK}`);
		});
	}

	it("scrubs a tilde key echoed through a URL query", () => {
		const key = "portkey~key~0123456789";
		const url = `https://h.invalid/?${new URLSearchParams({ k: key }).toString()}`;
		assert.ok(url.includes("%7E"), url);
		assert.ok(!redactStringValues(url, [key]).includes("%7E"));
	});
});

describe("S6-8: previews cut after the scrub", () => {
	const OPERATOR_KEY = "operator-key-sr6-0123456789abcdef";

	async function callTool(
		name: string,
		args: Record<string, unknown>,
		domain: "prompts" | "partials",
	): Promise<string> {
		process.env.PORTKEY_API_KEY = OPERATOR_KEY;
		delete process.env.PORTKEY_BASE_URL;
		const { server } = createMcpServer({ toolDomains: [domain] });
		const client = new Client({ name: "sr6-test", version: "1.0.0" });
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		try {
			await server.connect(serverTransport);
			await client.connect(clientTransport);
			const result = (await client.callTool({ name, arguments: args })) as {
				content: Array<{ text: string }>;
			};
			return result.content.map((block) => block.text).join("\n");
		} finally {
			await Promise.allSettled([client.close(), server.close()]);
		}
	}

	// 195 characters of filler, then the key, so a 200 character cut keeps the
	// first five characters of it.
	const straddling = `${"x".repeat(195)}${OPERATOR_KEY}${"y".repeat(50)}`;

	it("scrubs the template before list_prompt_versions cuts the preview", async () => {
		upstream = {
			object: "list",
			total: 1,
			data: [
				{
					id: "v1",
					prompt_id: "p1",
					prompt_version: 1,
					prompt_description: "d",
					prompt_template: straddling,
					status: "active",
					label_id: null,
					created_at: "2026-01-01T00:00:00Z",
				},
			],
		};
		const text = await callTool(
			"list_prompt_versions",
			{ prompt_id: "p1" },
			"prompts",
		);
		// The marker straddles the cut now, which is the point: no key fragment.
		assert.ok(!text.includes("operator"), text);
		assert.ok(text.includes("[REDA"), text);
	});

	it("scrubs the string before list_partial_versions cuts the preview", async () => {
		upstream = {
			object: "list",
			total: 1,
			data: [
				{
					prompt_partial_id: "pp1",
					prompt_partial_version_id: "ppv1",
					slug: "s",
					version: 1,
					description: "d",
					prompt_version_status: "active",
					created_at: "2026-01-01T00:00:00Z",
					string: straddling,
				},
			],
		};
		const text = await callTool(
			"list_partial_versions",
			{ prompt_partial_id: "pp1" },
			"partials",
		);
		assert.ok(!text.includes("operator"), text);
		assert.ok(text.includes("[REDA"), text);
	});
});

describe("S6-12: audit request_body", () => {
	const record = (overrides: Record<string, unknown>) => ({
		total: 1,
		records: [
			{
				timestamp: "2026-01-01T00:00:00Z",
				method: "POST",
				uri: "/v1/integrations",
				resource_type: "integration",
				...overrides,
			},
		],
	});
	const listAudit = tool("list_audit_logs", (server) =>
		registerAuditTools(server, {
			audit: new AuditService("test-key", BASE_URL),
		} as never),
	);
	const params = {
		start_time: "2026-01-01T00:00:00Z",
		end_time: "2026-01-02T00:00:00Z",
		organisation_id: "org",
	};

	it("masks the write-only provider key in a create_integration body", async () => {
		upstream = record({
			request_body:
				'{"name":"n","slug":"s","ai_provider_id":"openai","key":"PROVIDER_CANARY"}',
		});
		const text = await listAudit(params);
		assert.ok(!text.includes("PROVIDER_CANARY"), text);
		const body = JSON.parse(
			JSON.parse(text).audit_logs[0].request_body as string,
		);
		assert.deepEqual(body, {
			name: "n",
			slug: "s",
			ai_provider_id: "openai",
			key: MASK,
		});
	});

	it("masks credential-named fields on any path, and key on provider and virtual key writes", async () => {
		upstream = record({
			uri: "/v1/providers",
			resource_type: "provider",
			request_body:
				'{"name":"n","key":"PROVIDER_CANARY","configurations":{"api_key":"CANARY2"},"note":"keep"}',
		});
		const text = await listAudit(params);
		assert.ok(!text.includes("PROVIDER_CANARY"), text);
		assert.ok(!text.includes("CANARY2"), text);
		assert.ok(text.includes("keep"), text);

		upstream = record({
			uri: "/v1/virtual-keys",
			resource_type: "virtual_key",
			request_body: '{"key":"PROVIDER_CANARY"}',
		});
		assert.ok(!(await listAudit(params)).includes("PROVIDER_CANARY"));

		upstream = record({
			uri: "/v1/workspaces",
			resource_type: "workspace",
			request_body:
				'{"name":"n","password":"CANARY3","key":"not-a-credential"}',
		});
		const other = await listAudit(params);
		assert.ok(!other.includes("CANARY3"), other);
		assert.ok(other.includes("not-a-credential"), other);
	});

	it("masks a body that is not valid JSON on a credential-writing path", async () => {
		upstream = record({ request_body: '{"key":"PROVIDER_CANARY"' });
		const text = await listAudit(params);
		assert.ok(!text.includes("PROVIDER_CANARY"), text);
		assert.equal(JSON.parse(text).audit_logs[0].request_body, MASK);
	});

	it("leaves a harmless body exactly as it was", async () => {
		const body = '{ "name": "n",\n "tags": ["a"] }';
		upstream = record({
			uri: "/v1/workspaces",
			resource_type: "workspace",
			request_body: body,
		});
		const text = await listAudit(params);
		assert.equal(JSON.parse(text).audit_logs[0].request_body, body);
		assert.equal(
			redactAuditRequestBody("plain text", "/v1/workspaces", "workspace"),
			"plain text",
		);
	});

	it("does not return the first of a repeated member", () => {
		const out = redactAuditRequestBody(
			'{"key":"PROVIDER_CANARY","key":"[REDACTED]"}',
			"/v1/integrations",
			"integration",
		);
		assert.ok(!String(out).includes("PROVIDER_CANARY"), String(out));
	});

	it("handles an empty, missing and already-parsed body", () => {
		assert.equal(
			redactAuditRequestBody(undefined, "/v1/integrations", ""),
			undefined,
		);
		assert.equal(redactAuditRequestBody("", "/v1/integrations", ""), "");
		assert.deepEqual(
			redactAuditRequestBody(
				{ key: "PROVIDER_CANARY", name: "n" },
				"/v1/providers",
				undefined,
			),
			{ key: MASK, name: "n" },
		);
	});
});

// MT43 equivalent mutants (stryker, error-text-redaction.ts), none killable.
// Each was patched into a /tmp copy and probed against the original over a
// generated corpus of strings with every output compared.
//   37:6 ConditionalExpression -> true, and 37:6 Regex -> /[^:=]/. Both only
//     change when NAME_VALUE runs, and NAME_VALUE needs a `:` or `=` plus a name
//     character, so a text it can't match in is untouched either way.
//   51:6 and 51:31 MethodExpression -> endsWith. A matched value is a quoted
//     string, which starts and ends with its quote, or a bare run that holds no
//     quote at all, so startsWith and endsWith agree on every value.
//   58:6 ConditionalExpression -> true and 61:6 ConditionalExpression -> true.
//     The BEARER_VALUE and URL_USERINFO replaces need "bearer" or "@" in the
//     text to match, so skipping the guard only costs a scan.
//   61:22 StringLiteral -> "". `includes("")` is always true, the same as 61:6.
describe("MT43 redactErrorText", () => {
	it("masks a single-quoted value whole", () => {
		assert.equal(
			redactErrorText("api_key='top secret value' next"),
			"api_key='[REDACTED]' next",
		);
	});

	it("masks a credential scheme followed by more than one space", () => {
		assert.equal(
			redactErrorText("authorization: Bearer  tok123456789 end"),
			"authorization: [REDACTED] end",
		);
		assert.equal(
			redactErrorText("got Bearer  abcdefghij1234 back"),
			"got Bearer [REDACTED] back",
		);
	});

	it("masks the userinfo of a URL", () => {
		assert.equal(
			redactErrorText("failed https://user:pw@host/x"),
			"failed https://[REDACTED]@host/x",
		);
		assert.equal(redactErrorText("ftp://a@b"), "ftp://[REDACTED]@b");
	});

	it("reads a name that ends in a separator", () => {
		assert.equal(redactErrorText("monkey-=abcdef12"), "monkey-=[REDACTED]");
	});

	it("leaves a headers name alone and judges a key name by its end", () => {
		assert.equal(redactErrorText("headers=abc"), "headers=abc");
		assert.equal(redactErrorText("custom_headers=abc"), "custom_headers=abc");
		assert.equal(redactErrorText("customHeaders: abc"), "customHeaders: abc");
		assert.equal(redactErrorText("monkey=abc"), "monkey=[REDACTED]");
		assert.equal(redactErrorText("keyboard=abc"), "keyboard=abc");
	});
});

// MT43 equivalent mutants (stryker, credential-redaction.ts at 3552ce5), none
// killable. Each was patched into a /tmp copy and probed against the original.
//   94:24 StringLiteral -> "". `includes("")` is always true, so isTokenCredential
//     runs for every key. It was only skipped as an optimisation, and a key with
//     no "token" in it never matches.
//   568:48 ArrayDeclaration, 570:15 BooleanLiteral -> true, 571:22 EqualityOperator
//     -> `<=`, 575:11 ConditionalExpression -> true and EqualityOperator -> `<=`,
//     581:35 StringLiteral -> "", 594:13 and 597:13 BooleanLiteral -> true, and
//     599:13 ConditionalExpression -> true, all in hasDuplicateJsonMembers. The
//     text already parsed, so a string's closing quote is always found, and
//     `charAt(length)` is the empty string, which no branch reads. `atName` is
//     only read when the innermost container is an object, and every route into
//     one (`{`, `,` in an object, a name) sets it first. Parsing a name with no
//     backslash gives the same string as slicing the quotes off.
//   639:6 and 894:6 ConditionalExpression -> false. A JSON string, number or
//     literal goes through redactCredentials unchanged, and an unmasked copy that
//     serialises the same vouches for the text, so the text comes back either way.
//   645:6, 646:6, 896:6 and 899:6 ConditionalExpression -> false. The redacted
//     copy is capped in depth, so it always serialises, and when it equals the
//     text the next comparison returns the same string.
//   808:9 ConditionalExpression -> true. A header-map key whose value is neither a
//     string, array nor object falls through to redactLogNode, which returns it.
//   851:7 and 855:7 EqualityOperator -> `>`. maskBareKeyMembers is followed by
//     redactCredentials, which replaces any container at MAX_REDACTION_DEPTH, so
//     a one-level shift of the cap here changes nothing the caller sees. The
//     `false` mutants of 851:7 and 855:7 are not equivalent: they remove the cap
//     that stops recursion, and the test "bounds a provider-write body nested
//     20000 deep" kills them (checked by hand: RangeError). The `depth - 1`
//     mutants at 852:55 and 861:34 never reach the cap either, so that test
//     kills them too.
//   860:29 ArithmeticOperator (maskAllLeaves(inner, depth - 1) -> depth + 1).
//     maskAllLeaves carries and caps its own depth, so this only moves that cap
//     by two levels and nothing overflows; the redactCredentials pass after it
//     masks the output either way.
describe("MT43 duplicate member detection", () => {
	const audit = (raw: string) =>
		redactAuditRequestBody(raw, "/v1/workspaces", "workspace");

	it("returns the text as it was when no name repeats in one object", () => {
		for (const raw of [
			'{ "a": [ { "x": 1 }, { "x": 2 } ], "b": 1 }',
			'{ "a": "a", "b": "a" }',
			'{ "a": "b", "b": 1 }',
			'{ "a": { "x": 1 }, "x": 2 }',
			'{ "x": 1, "a": [ "b", "x" ] }',
			'[ { "k": 1 }, { "k": 2 } ]',
			'{ "a": [ 1, 2 ], "b": [ 3 ] }',
		]) {
			assert.equal(audit(raw), raw);
		}
	});

	it("returns the redacted copy when a name repeats", () => {
		const cases: Array<[string, string]> = [
			['{ "o": { "k": 1, "k": 2 } }', '{"o":{"k":2}}'],
			['{ "a": { "b": 1 }, "a": 2 }', '{"a":2}'],
			['[ { "k": 1, "k": 2 } ]', '[{"k":2}]'],
			['{ "k": 1, "arr": [ 1 ], "k": 2 }', '{"k":2,"arr":[1]}'],
			['{ "\\u0061": 1, "a": 2 }', '{"a":2}'],
		];
		for (const [raw, expected] of cases) {
			assert.equal(audit(raw), expected);
		}
	});
});

describe("MT43 config headers and audit bodies", () => {
	it("masks a config id only when an inline config follows a comma", () => {
		const header = (value: unknown) =>
			(
				redactCredentialHeaders({ "x-portkey-config": value }) as Record<
					string,
					unknown
				>
			)["x-portkey-config"];
		assert.equal(header("pc-a{b,c"), "pc-a{b,c");
		assert.equal(header('pc-demo, {"api_key":"S"}'), MASK);
		assert.equal(header(undefined), undefined);
		assert.equal(header(5), 5);
	});

	it("masks a top-level array body, on a provider write too", () => {
		assert.equal(
			redactAuditRequestBody(
				'[{"api_key":"SECRETVALUE1"}]',
				"/v1/workspaces",
				"workspace",
			),
			`[{"api_key":"${MASK}"}]`,
		);
		assert.equal(
			redactAuditRequestBody(
				'[{"key":"K1","name":"n"},[{"key":"K2"}]]',
				"/v1/integrations",
				"integration",
			),
			`[{"key":"${MASK}","name":"n"},[{"key":"${MASK}"}]]`,
		);
	});

	it("keeps a non-container body and treats a missing route as no write", () => {
		const url = JSON.stringify("https://user:pw@host/x");
		assert.equal(redactAuditRequestBody(url, "/v1/workspaces", "w"), url);
		assert.equal(
			redactAuditRequestBody("{ bad", undefined, undefined),
			"{ bad",
		);
		assert.equal(
			redactAuditRequestBody('{ "key": "v" }', undefined, undefined),
			'{ "key": "v" }',
		);
	});

	it("masks user:pass@ only under a URL-named log key", () => {
		assert.deepEqual(
			redactLogHeaders({
				note: "see https://user:pw@h/x",
				url: "https://user:pw@h/x",
				nested: { url: { a: 1 } },
			}),
			{
				note: "see https://user:pw@h/x",
				url: `https://${MASK}@h/x`,
				nested: { url: { a: 1 } },
			},
		);
	});
});

// MT43 equivalent mutants (stryker, redact-values.ts), none killable. Each was
// patched into a /tmp copy and probed against the original.
//   47:7 ConditionalExpression -> true. With no escape to add, the extra needle
//     is the value's own spelling, and the plain needle after it finds nothing
//     left to remove.
//   54:7 LogicalOperator -> `||` and ConditionalExpression -> true, and 54:25
//     ConditionalExpression -> true. Each only adds a needle that repeats the
//     encoded or plain one, so the second pass over the text finds nothing. A
//     form spelling equal to the value is also equal to the encoded one.
//   140:33 ConditionalExpression -> false. An empty active set makes
//     redactStringValues build no needles and return the text as it was.
describe("MT43 provider-write depth", () => {
	it("bounds a provider-write body nested 20000 deep", () => {
		const depth = 20_000;
		const bodies = [
			`${'{"a":'.repeat(depth)}{"key":"PLANTED_KEY"}${"}".repeat(depth)}`,
			`${"[".repeat(depth)}{"key":"PLANTED_KEY"}${"]".repeat(depth)}`,
			`${'{"key":'.repeat(depth)}"PLANTED_KEY"${"}".repeat(depth)}`,
			`{"key":${"[".repeat(depth)}"PLANTED_KEY"${"]".repeat(depth)}}`,
		];
		for (const body of bodies) {
			const out = redactAuditRequestBody(
				body,
				"/v1/integrations",
				"integration",
			);
			assert.ok(!String(out).includes("PLANTED_KEY"), body.slice(0, 40));
		}
	});
});

describe("MT43 resolveRedactValues", () => {
	it("keeps an operator key at the caller-key minimum and lists a matching key once", () => {
		const previous = process.env.PORTKEY_API_KEY;
		try {
			const exact = "k".repeat(16);
			process.env.PORTKEY_API_KEY = exact;
			assert.deepEqual(resolveRedactValues(undefined), [exact]);
			assert.deepEqual(resolveRedactValues(exact), [exact]);
			assert.deepEqual(resolveRedactValues("c".repeat(20)), [
				"c".repeat(20),
				exact,
			]);
			process.env.PORTKEY_API_KEY = "k".repeat(15);
			assert.deepEqual(resolveRedactValues(undefined), []);
		} finally {
			if (previous === undefined) delete process.env.PORTKEY_API_KEY;
			else process.env.PORTKEY_API_KEY = previous;
		}
	});
});

describe("a credential in a URL nested in another URL's query", () => {
	const cases: Array<[label: string, sent: string, shown: string]> = [
		[
			"an unencoded nested URL",
			"https://a.com/cb?next=https://user:pw@b.com/x?api_key=k",
			`https://a.com/cb?next=https://${MASK}@b.com/x?api_key=${MASK}`,
		],
		[
			"two levels down",
			"https://a.com/?a=https://b.com/?b=https://c.com/?sig=s3cr3t&n=1",
			`https://a.com/?a=https://b.com/?b=https://c.com/?sig=${MASK}&n=1`,
		],
		[
			"after a fragment",
			"https://a.com/#next=https://b.com/x?code=s3cr3t#top",
			`https://a.com/#next=https://b.com/x?code=${MASK}#top`,
		],
		[
			"a credential that holds a question mark",
			"https://a.com/?api_key=s3?cr=3t&next=https://b.com/?n=1",
			`https://a.com/?api_key=${MASK}&next=https://b.com/?n=1`,
		],
	];
	for (const [label, sent, shown] of cases) {
		it(`masks ${label}`, () => {
			assert.deepEqual(redactCredentials({ note: sent, url: sent }), {
				note: shown,
				url: shown,
			});
			assert.equal(redactUrlUserinfo(sent), shown);
		});
	}

	it("leaves a nested URL with nothing secret as it was", () => {
		const url = "https://a.com/cb?next=https://b.com/x?page=2&q=what?";
		assert.deepEqual(redactCredentials({ url }), { url });
	});

	it("walks a long run of nested parameters in linear time", () => {
		for (const url of [
			`https://a.com/?${"a=?".repeat(40_000)}`,
			`https://a.com/${"?".repeat(120_000)}`,
			`https://a.com/?key=${";a".repeat(60_000)}`,
		]) {
			const started = performance.now();
			redactCredentials({ url, note: url });
			assert.ok(performance.now() - started < 1000);
		}
	});
});

describe("userinfo that holds no secret", () => {
	const readable = [
		"https://a.com,ops@a.com",
		"https://docs.a.com,ops@a.com",
		"[https://a.com](mailto:ops@a.com)",
		"[site](https://a.com)[mail](mailto:ops.team2@a.com)",
		"ssh://git@host",
		"clone ssh://git@github.com/org/repo.git now",
	];
	for (const value of readable) {
		it(`reads back ${value} unchanged`, () => {
			const record = { note: value, url: value };
			assert.deepEqual(redactCredentials(record), record);
			assert.equal(redactUrlUserinfo(value), value);
		});
	}

	const secret = [
		"ssh://git:s3cr3t@host",
		"ssh://s3cr3t@host",
		"https://git@host",
		"https://s3cr3t@host",
		"https://a.com:s3cr3t,ops@a.com",
		"https://a.com,s3cr3t@a.com",
		"https://a.com,ops@b.org",
		"https://s3cr3t,ops@a.com",
		"https://u:s3cr3t](mailto:ops@a.com",
		"https://s3cr3t](mailto:ops@a.com",
		"https://a.com,ops@a.com@host",
	];
	for (const value of secret) {
		it(`still masks ${value}`, () => {
			const out = redactCredentials({ note: value, url: value });
			assert.ok(out && JSON.stringify(out).includes(`${MASK}@`));
			assert.ok(!JSON.stringify(out).includes("s3cr3t"), JSON.stringify(out));
		});
	}

	it("still masks a real URL written after one that holds no secret", () => {
		assert.deepEqual(
			redactCredentials({ note: "ssh://git@h,https://u:s3cr3t@h2" }),
			{ note: `ssh://git@h,https://${MASK}@h2` },
		);
	});

	it("still masks ssh://git:pw@host in error text and a header log", () => {
		const url = "ssh://git:s3cr3t@host";
		assert.ok(!redactErrorText(`failed ${url}`).includes("s3cr3t"));
		assert.ok(
			!JSON.stringify(redactLogHeaders({ request: { url } })).includes(
				"s3cr3t",
			),
		);
	});

	it("checks long userinfo in linear time", () => {
		for (const value of [
			`https://${"a.".repeat(60_000)},ops@a.com`,
			`https://a.com,${"a.".repeat(60_000)}1@a.com`,
			`https://a.com](mailto:${"a".repeat(120_000)}!@a.com`,
			`ssh://git@${"http:".repeat(30_000)}`,
			`${"https:".repeat(30_000)}a.com,ops@a.com`,
		]) {
			const started = performance.now();
			redactCredentials({ note: value });
			assert.ok(performance.now() - started < 1000);
		}
	});
});

describe("credentials inside a value the error text scrubber skips", () => {
	const masked: Array<[sent: string, shown: string]> = [
		["see https://a.com/x?api_key=kkkk", `see https://a.com/x?api_key=${MASK}`],
		["detail: token=abc123", `detail: token=${MASK}`],
		['message="bad api_key=kkkk"', `message="bad api_key=${MASK}"`],
		["note: 'password: hunter2' end", `note: 'password: ${MASK}' end`],
		[
			"url=https://a.com/?token=t111&page=2&api_key=k222",
			`url=https://a.com/?token=${MASK}&page=2&api_key=${MASK}`,
		],
		[
			"see https://a.com/?page=2#access_token=a333",
			`see https://a.com/?page=2#access_token=${MASK}`,
		],
		[
			"detail: api_key=https://u:p4ss@h.example/x",
			`detail: api_key=${MASK}@h.example/x`,
		],
		[
			"see https://a.com/p;api_key=kkkk;page=2",
			`see https://a.com/p;api_key=${MASK};page=2`,
		],
		[
			"see https://a.com/?api_key=ab;cd&n=1",
			`see https://a.com/?api_key=${MASK}&n=1`,
		],
		["got api_key=ab&x=1?sig=ab;cd", `got api_key=${MASK}&x=1?sig=${MASK}`],
		[
			'{"url":"https://a.com/?page=1&api_key=kkkk"}',
			`{"url":"https://a.com/?page=1&api_key=${MASK}"}`,
		],
		[
			"at 'https://a.com/?code=c0de' now",
			`at 'https://a.com/?code=${MASK}' now`,
		],
		[
			"at <https://a.com/?X-Amz-Signature=5555>",
			`at <https://a.com/?X-Amz-Signature=${MASK}>`,
		],
		[
			'see https://a.com/?api%5Fkey=kkkk and detail: client_secret="s3 cr3t"',
			`see https://a.com/?api%5Fkey=${MASK} and detail: client_secret="${MASK}"`,
		],
		["note: x-api-key=Basic dXNlcjpw next", `note: x-api-key=${MASK} next`],
		[
			"note: authorization=Bearer abcdefgh1234",
			`note: authorization=Bearer ${MASK}`,
		],
		[
			"next=https%3A%2F%2Fb.com%3Fapi_key%3Dk",
			`next=https%3A%2F%2Fb.com%3Fapi_key%3D${MASK}`,
		],
		[
			"see https://a.com/?next=https%3a%2f%2fb.com%3fpage%3d2%26sig%3ds111%26n%3d1&m=2",
			`see https://a.com/?next=https%3a%2f%2fb.com%3fpage%3d2%26sig%3d${MASK}%26n%3d1&m=2`,
		],
		[
			"go https%3A%2F%2Fuser%3Ap4ss%40b.com%2Fx",
			`go https%3A%2F%2F${MASK}%40b.com%2Fx`,
		],
	];
	for (const [sent, shown] of masked) {
		it(`masks ${sent}`, () => {
			assert.equal(redactErrorText(sent), shown);
		});
	}

	const harmless = [
		"see https://a.com/x?page=2&model=x",
		"detail: https://a.com/?max_tokens=100&token_count=3#top",
		"connect to https://secrets.internal:8200/v1/x failed",
		"connect to https://u.turnkey:443?page=2 failed",
		"url=https://a.com/?next=https%3A%2F%2Fb.com%3Fpage%3D2%26model%3Dx",
		"message: \"custom headers=abc rejected, password=''\"",
		"status: 429, retry_after: 3; idempotency_key_check: ok",
	];
	for (const value of harmless) {
		it(`leaves ${value} unchanged`, () => {
			assert.equal(redactErrorText(value), value);
		});
	}

	it("keeps the punctuation after a value it had already masked", () => {
		assert.equal(
			redactErrorText("got ?api_key=abc123), then api_key=abc123."),
			`got ?api_key=${MASK}), then api_key=${MASK}`,
		);
		assert.equal(
			redactErrorText("got (api_key=abc123) and ?sig=abc123, retry"),
			`got (api_key=${MASK}) and ?sig=${MASK} retry`,
		);
	});

	it("masks it in a failed read's error and log line", async () => {
		process.env.PORTKEY_API_KEY = "test-key-sr6";
		globalThis.fetch = (async () =>
			Response.json(
				{ error: { message: "see https://a.com/x?api_key=kkkk-made-up" } },
				{ status: 422 },
			)) as typeof globalThis.fetch;
		let logged = "";
		mock.method(process.stderr, "write", (chunk: string | Uint8Array) => {
			logged += String(chunk);
			return true;
		});
		const { server } = createMcpServer({ toolDomains: ["logging"] });
		const client = new Client({ name: "sr6", version: "1.0.0" });
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		await server.connect(serverSide);
		await client.connect(clientSide);
		const result = JSON.stringify(
			await client.callTool({
				name: "get_log",
				arguments: { log_id: "log-1" },
			}),
		);
		await Promise.allSettled([client.close(), server.close()]);
		mock.restoreAll();

		for (const text of [result, logged]) {
			assert.ok(text.includes(`api_key=${MASK}`), text);
			assert.ok(!text.includes("kkkk-made-up"), text);
		}
	});

	it("scans hostile error text in linear time", () => {
		const hostile = [
			"a=".repeat(100_000),
			"a:".repeat(100_000),
			'a="'.repeat(70_000),
			'password="'.repeat(20_000),
			`password="${"\\\\".repeat(100_000)}`,
			`password="${'\\"'.repeat(100_000)}`,
			`password:Bearer${" ".repeat(200_000)}`,
			`a${" ".repeat(200_000)}`,
			`a:${" ".repeat(200_000)}`,
			"secrets:".repeat(25_000),
			"//key:1".repeat(30_000),
			"?key=".repeat(40_000),
			"?a=".repeat(70_000),
			`?key=${";a".repeat(100_000)}`,
			`?${"a".repeat(200_000)}=1`,
			"?%=".repeat(70_000),
			"%3F%=%3D".repeat(25_000),
			"%3F".repeat(70_000),
			"%3Fkey%3D".repeat(22_000),
			`%3Fkey%3D${";a".repeat(100_000)}`,
			`%3Fkey%3D${"%".repeat(200_000)}`,
			"%3A%2F%2F".repeat(22_000),
			`%3A%2F%2F${"a".repeat(200_000)}`,
			`api_key=${"[REDACTED]".repeat(20_000)}`,
			"api_key=[REDACTED] ".repeat(10_000),
		];
		for (const value of hostile) {
			const started = performance.now();
			redactErrorText(value);
			redactCredentials({ url: value, note: `https://h/${value}` });
			const elapsed = performance.now() - started;
			assert.ok(elapsed < 2000, `${value.slice(0, 40)}: ${elapsed} ms`);
		}
	});
});

describe("query credentials in a log read", () => {
	it("masks them in URL fields and URL headers, and leaves bodies alone", async () => {
		upstream = {
			request: {
				url: "https://u:p4ss@h.example/v1?api_key=kkkk&page=2&model=x",
				headers: { referer: "https://h.example/a?sig=ssss&page=2" },
				portkeyHeaders: JSON.stringify({
					"x-forwarded-to": ["https://h.example/?token=tttt"],
				}),
				body: { note: "https://h.example/?api_key=in-body" },
			},
			request_url: "/v1/x?key=kkkk&page=2",
			endpoint:
				"https://h.example/?next=https%3A%2F%2Fb.example%3Fapi_key%3Deeee",
			redirect_uri: "https://h.example/cb?page=2&q=a;b",
		};
		const getLog = tool("get_log", (server) =>
			registerLoggingTools(server, {
				logging: new LoggingService("test-key-sr6", BASE_URL),
			} as never),
		);
		const out = JSON.parse(
			await getLog({ log_id: "log-1", include_bodies: true }),
		);

		assert.deepEqual(out, {
			request: {
				url: `https://${MASK}@h.example/v1?api_key=${MASK}&page=2&model=x`,
				headers: { referer: `https://h.example/a?sig=${MASK}&page=2` },
				portkeyHeaders: JSON.stringify({
					"x-forwarded-to": [`https://h.example/?token=${MASK}`],
				}),
				body: { note: "https://h.example/?api_key=in-body" },
			},
			request_url: `/v1/x?key=${MASK}&page=2`,
			endpoint: `https://h.example/?next=https%3A%2F%2Fb.example%3Fapi_key%3D${MASK}`,
			redirect_uri: "https://h.example/cb?page=2&q=a;b",
		});
	});

	it("masks them in an audit record's header values", () => {
		assert.equal(
			redactAuditRequestHeaders(
				JSON.stringify({ referer: "https://h.example/?sig=ssss&page=2" }),
			),
			JSON.stringify({ referer: `https://h.example/?sig=${MASK}&page=2` }),
		);
	});
});

describe("percent-encoded nested URLs on reads", () => {
	const nested = "next=https%3A%2F%2Fb.com%3Fapi_key%3Dkkkk%26page%3D2";
	const shown = `next=https%3A%2F%2Fb.com%3Fapi_key%3D${MASK}%26page%3D2`;

	it("masks the credential in URL fields and in text with a URL", () => {
		const out = redactCredentials({
			url: `/cb?${nested}`,
			note: `go to https://a.com/cb?${nested} now`,
			bare: "https%3A%2F%2Fu%3Ap4ss%40b.com",
			custom_host: "h.example/?to=https%3A%2F%2Fb.com%3Fsig%3Dssss",
		});

		assert.deepEqual(out, {
			url: `/cb?${shown}`,
			note: `go to https://a.com/cb?${shown} now`,
			bare: `https%3A%2F%2F${MASK}%40b.com`,
			custom_host: `h.example/?to=https%3A%2F%2Fb.com%3Fsig%3D${MASK}`,
		});
		assert.equal(redactUrlUserinfo(`/cb?${nested}`), `/cb?${shown}`);
	});

	it("refuses a write that carries the masked form back", () => {
		for (const value of [
			{ url: `/cb?${shown}` },
			{ note: `https%3A%2F%2F${MASK}%40b.com` },
		]) {
			assert.throws(() => assertNoRedactedMarkers(value), /Refusing/);
		}
	});

	it("leaves a harmless encoded URL unchanged", () => {
		const value = {
			url: "/cb?next=https%3A%2F%2Fb.com%3Fpage%3D2%26model%3Dx",
			note: "https://a.com/?u=https%3A%2F%2Fb.com%2Fa%40b",
		};
		assert.deepEqual(redactCredentials(value), value);
	});
});

// The follow-ups from the review of PR 447.
describe("query credentials in a header value with no scheme", () => {
	const masked: Array<[name: string, sent: string, shown: string]> = [
		["x-forwarded-uri", "/v1?api_key=kkkk", `/v1?api_key=${MASK}`],
		["referer", "a.com/x?api_key=kkkk", `a.com/x?api_key=${MASK}`],
		[
			"x-original-url",
			"/cb?page=2&sig=ssss&model=x",
			`/cb?page=2&sig=${MASK}&model=x`,
		],
		["referer", "a.com/cb#access_token=aaaa", `a.com/cb#access_token=${MASK}`],
		[
			"x-forwarded-uri",
			"%2Fv1%3Fapi_key%3Dkkkk%26page%3D2",
			`%2Fv1%3Fapi_key%3D${MASK}%26page%3D2`,
		],
	];
	for (const [name, sent, shown] of masked) {
		it(`masks ${name}: ${sent}`, () => {
			assert.deepEqual(redactLogHeaders({ headers: { [name]: sent } }), {
				headers: { [name]: shown },
			});
			assert.deepEqual(redactLogHeaders({ headers: { [name]: [sent] } }), {
				headers: { [name]: [shown] },
			});
			assert.equal(
				redactAuditRequestHeaders(JSON.stringify({ [name]: sent })),
				JSON.stringify({ [name]: shown }),
			);
		});
	}

	it("leaves ordinary header values as they were", () => {
		const headers = {
			accept: "text/html,application/xml;q=0.9,*/*;q=0.8",
			"accept-language": "en-US,en;q=0.5",
			"cache-control": "no-cache, max-age=0",
			"content-type": "multipart/form-data; boundary=----x1; charset=utf-8",
			traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
			tracestate: "vendor=t61rcWkgMzE,other=00f067aa0ba902b7",
			"user-agent": "Mozilla/5.0 (X11; Linux x86_64) Bot/1.0; code=7",
			"x-forwarded-uri": "/v1/x?page=2&model=x&q=a;b",
			referer: "a.com/search?q=what?&max_tokens=100#top",
			"x-note": "why? retry; code=429",
			"x-portkey-metadata": '{"_user":"a?b","env":"c#"}',
		};
		assert.deepEqual(redactLogHeaders({ headers }), { headers });
		const raw = JSON.stringify(headers);
		assert.equal(redactAuditRequestHeaders(raw), raw);
	});
});

describe("path, href and URL lists in a log read", () => {
	const url = "https://u:p4ss@h.example/v1?api_key=kkkk&page=2";
	const shown = `https://${MASK}@h.example/v1?api_key=${MASK}&page=2`;

	it("masks them and leaves bodies alone", async () => {
		upstream = {
			request: {
				path: "/v1/x?api_key=kkkk&page=2&model=x",
				href: url,
				urls: [url, [url], { url }],
				redirect_uris: [url],
				body: { path: url, urls: [url] },
			},
			request_path: "/v1;key=kkkk",
			hrefs: [url],
			endpoints: url,
		};
		const getLog = tool("get_log", (server) =>
			registerLoggingTools(server, {
				logging: new LoggingService("test-key-sr6", BASE_URL),
			} as never),
		);
		const out = JSON.parse(
			await getLog({ log_id: "log-1", include_bodies: true }),
		);

		assert.deepEqual(out, {
			request: {
				path: `/v1/x?api_key=${MASK}&page=2&model=x`,
				href: shown,
				urls: [shown, [shown], { url: shown }],
				redirect_uris: [shown],
				body: { path: url, urls: [url] },
			},
			request_path: `/v1;key=${MASK}`,
			hrefs: [shown],
			endpoints: shown,
		});
	});

	it("leaves ordinary paths and lists as they were", () => {
		const log = {
			path: "/v1/chat/completions",
			request_path: "/v1/x?page=2&model=x",
			path_format: "v2",
			href: "https://a.com/a@b?page=2#top",
			urls: ["https://a.com/x?page=2", "not a url", 3, null],
			paths: ["C:\\users\\a@b", "/a;v=1/b"],
		};
		assert.deepEqual(redactLogHeaders(log), log);
	});

	it("bounds a deeply nested URL list", () => {
		let urls: unknown = url;
		for (let i = 0; i < 20_000; i++) urls = [urls];
		assert.ok(!JSON.stringify(redactLogHeaders({ urls })).includes("p4ss"));
	});
});

describe("harmless percent-encoded URLs", () => {
	const harmless = [
		"https://ci.example/build?repo=ssh%3A%2F%2Fgit%40github.com%2Facme%2Fapp.git",
		"mailto:?body=See%20https%3A%2F%2Fa.com%20or%20email%20ops%40a.com",
		"/x?u=https%3A%2F%2Fa.com%2Cops%40a.com",
		"/x?u=https%3A%2F%2Fa.com%2C%20ops%40a.com",
		"/x?u=%5Bhttps%3A%2F%2Fa.com%5D%28mailto%3Aops%40a.com%29",
		"/x?u=https%3A%2F%2Fapi.a.com%20or%20email%20ops%40a.com",
	];
	for (const value of harmless) {
		it(`reads back ${value} unchanged`, () => {
			const record = { note: value, url: value };
			assert.deepEqual(redactCredentials(record), record);
			assert.equal(redactUrlUserinfo(value), value);
			assert.equal(redactErrorText(`failed ${value}`), `failed ${value}`);
			assert.doesNotThrow(() => assertNoRedactedMarkers(record));
		});
	}

	it("doesn't cut git out of a failed write's error", () => {
		assert.equal(
			scrubSentCredentials("git fetch failed", { url: harmless[0] }),
			"git fetch failed",
		);
	});

	const secret = [
		"https%3A%2F%2Fuser%3Apa%20ss%40host",
		"https%3A%2F%2Fuser%3Apa%2Css%40host",
		"https%3A%2F%2Fuser%20name%3Apass%40host",
		"https%3A%2F%2Fa.com%20x%3Apass%40a.com",
		"https%3A%2F%2Fpa%20ss%40host",
		"https%3A%2F%2Fpa%2Css%40host",
		"https%3A%2F%2Fa.com%20or%20email%20ops%40b.org",
		"https%3A%2F%2Fa.com%20pa55%40a.com",
		"https%3A%2F%2Fa.com%20or%20email%20ops%40a.com%3A8080",
		"ssh%3A%2F%2Fgit%3As3cr3t%40host",
		"ssh%3A%2F%2Fs3cr3t%40host",
		"https%3A%2F%2Fgit%40host",
		"xssh%3A%2F%2Fgit%40host",
	];
	for (const value of secret) {
		it(`still masks all of ${value}`, () => {
			const userinfo = value.slice(
				value.indexOf("%3A%2F%2F") + 9,
				value.lastIndexOf("%40"),
			);
			assert.deepEqual(redactCredentials({ url: `/x?u=${value}` }), {
				url: `/x?u=${value.replace(userinfo, MASK)}`,
			});
		});
	}

	it("reads ssh after an encoded = as ssh", () => {
		const url = "/x?u=%3Frepo%3Dssh%3A%2F%2Fgit%40host";
		assert.deepEqual(redactCredentials({ url }), { url });
	});

	it("checks them in linear time", () => {
		for (const value of [
			`%3A%2F%2F${"a.".repeat(100_000)}%40a.com`,
			`%3A%2F%2Fa.com${"%20a".repeat(50_000)}%40a.com`,
			`%3A%2F%2F${"a".repeat(200_000)}%40`,
			"%3A%2F%2Fgit%40".repeat(14_000),
			`${"a".repeat(200_000)}%3A%2F%2Fgit%40h`,
			`%3A%2F%2Fa.com%2Cops%40${"a.".repeat(100_000)}`,
		]) {
			const started = performance.now();
			redactCredentials({ url: value });
			assert.ok(performance.now() - started < 1000, value.slice(0, 40));
		}
	});
});

describe("running the error text scrubber twice", () => {
	for (const value of [
		"api_key=kkkk",
		"Authorization: Bearer abcdefgh1234",
		"note: password=[REDACTED], retry",
		"got api_key=[REDACTED]. Retry",
		"<token=[REDACTED]<br>",
		"(api_key=[REDACTED])",
		"see https://a.com/?sig=ssss&page=2",
		"go https%3A%2F%2Fuser%3Ap4ss%40b.com%2Fx",
	]) {
		it(`changes nothing the second time for ${value}`, () => {
			const once = redactErrorText(value);
			assert.equal(redactErrorText(once), once);
		});
	}

	it("doesn't bring back a scheme before a marker already there", () => {
		for (const sent of [
			"api_key=Bearer [REDACTED]",
			"api_key=Basic  [REDACTED]",
		]) {
			assert.equal(redactErrorText(sent), `api_key=${MASK}`);
		}
	});

	it("adds no bracket to a marker with text right after it", () => {
		assert.equal(
			redactErrorText("got api_key=[REDACTED]. Retry"),
			`got api_key=${MASK}. Retry`,
		);
	});

	it("still masks what is written around a marker", () => {
		assert.equal(
			redactErrorText("api_key=ssss[REDACTED] end"),
			`api_key=${MASK}] end`,
		);
	});
});

describe("sent secrets in an error's code, slug and type", () => {
	class Writer extends BaseService {
		send(body: unknown): Promise<unknown> {
			return this.post("/probe", body, body);
		}
	}

	async function failWith(
		error: Record<string, string>,
		body: unknown,
	): Promise<Record<string, unknown>> {
		globalThis.fetch = (async () =>
			Response.json({ error }, { status: 422 })) as typeof globalThis.fetch;
		mock.method(process.stderr, "write", () => true);
		try {
			await new Writer("test-key-sr6", BASE_URL).send(body);
		} catch (caught) {
			return (caught as { response: Record<string, unknown> }).response;
		}
		assert.fail("the request did not fail");
	}

	const body = {
		api_key: "made-up-provider-secret",
		custom_headers: { "x-mode": "api" },
	};

	for (const field of ["code", "slug", "type"]) {
		it(`removes one from ${field}`, async () => {
			const response = await failWith(
				{ message: "no", [field]: `bad_made-up-provider-secret` },
				body,
			);
			assert.equal(response[field], `bad_${MASK}`);
		});

		for (const ordinary of ["invalid_api_key", "AB01", "4001"]) {
			it(`leaves ${field} ${ordinary} as it was`, async () => {
				const response = await failWith(
					{ message: "no", [field]: ordinary },
					body,
				);
				assert.equal(response[field], ordinary);
			});
		}
	}
});

describe("a sent secret the first pattern pass cuts", () => {
	const exact = (sent: unknown) => (text: string, piecesOnly?: boolean) =>
		scrubSentCredentials(text, sent, undefined, piecesOnly);
	const cut: Array<[secret: string, text: string, shown: string]> = [
		["made-up-cut&q7;zx9", "bad client_secret=$ here", `client_secret=${MASK}`],
		["made-up-cut,q7", "bad password: $ here", `password: ${MASK}`],
		["made-up pass w9", "bad password=$ here", `password=${MASK}`],
		["made-up-cut&&&&&&&&&&q7", "bad api_key=$ here", `api_key=${MASK}`],
		["made-up&key=zz&w1", "bad client_secret=$ here", `client_secret=${MASK}`],
		["made-up-cut'q7", "bad api_key=$ here", `api_key=${MASK}`],
		['made-up"q7', 'bad password="$ here', `password=`],
		["made-up-cut!q7", "bad Bearer $ here", `Bearer ${MASK}`],
	];
	for (const [secret, text, shown] of cut) {
		it(`leaves none of ${secret} in ${text}`, () => {
			const sent = { client_secret: secret };
			const filled = text.split("$").join(secret);
			const out = redactErrorText(`${filled}, then ${filled}`, exact(sent));
			assert.ok(out.includes(shown), out);
			for (const part of ["q7", "zx9", "w9", "zz", "w1"]) {
				assert.ok(!out.includes(part), out);
			}
		});
	}

	it("still masks whole a longer secret that starts with a sent one", () => {
		for (const secret of ["made-up-longer", "made-up&longer"]) {
			const out = redactErrorText(
				`bad api_key=made-up-longerSUFFIX77 and ${secret}`,
				exact({ api_key: secret }),
			);
			assert.ok(!out.includes("SUFFIX77"), out);
		}
	});

	it("still masks the value after a name that was also sent as a secret", () => {
		const out = redactErrorText(
			"bad password=provider-own-9999",
			exact({ api_key: "password" }),
		);
		assert.ok(!out.includes("provider-own-9999"), out);
	});

	it("keeps masking a value whose name sat in the rest", () => {
		const out = redactErrorText(
			"bad api_key=Bearer made-up-a zz=key=provider-tail-77",
			exact({ api_key: "made-up-a zz=key=" }),
		);
		assert.ok(!out.includes("provider-tail-77"), out);
	});

	it("leaves the words around it", () => {
		assert.equal(
			redactErrorText(
				"client_secret=made-up-cut&q7;zx9 was rejected (code 7).",
				exact({ client_secret: "made-up-cut&q7;zx9" }),
			),
			`client_secret=${MASK} was rejected (code 7).`,
		);
	});

	it("removes it from a failed write's error and log line", async () => {
		const secret = "made-up-cut&q7;zx9";
		globalThis.fetch = (async () =>
			Response.json(
				{ error: { message: `bad client_secret=${secret} here` } },
				{ status: 422 },
			)) as typeof globalThis.fetch;
		let logged = "";
		mock.method(process.stderr, "write", (chunk: string | Uint8Array) => {
			logged += String(chunk);
			return true;
		});
		class Writer extends BaseService {
			send(body: unknown): Promise<unknown> {
				return this.put("/probe", body, undefined, body);
			}
		}
		const failed = new Writer("test-key-sr6", BASE_URL).send({
			client_secret: secret,
		});

		await assert.rejects(failed, {
			message: `bad client_secret=${MASK} here`,
		});
		assert.ok(logged.includes(`client_secret=${MASK} here`), logged);
		assert.ok(!logged.includes("zx9"), logged);
	});

	it("drops the scheme left in front of a secret that holds ://", () => {
		for (const secret of ["ab://cd", "ab://cd&q7", "ab://ef://cd"]) {
			const out = redactErrorText(
				`cannot reach ws://u:${secret}@host`,
				exact({ client_secret: secret }),
			);
			assert.equal(out, `cannot reach ws://u:${MASK}@host`);
		}
	});

	it("drops it in front of a rest too long to be a leftover", () => {
		const secret = `ab://${"c".repeat(80)}`;
		const out = redactErrorText(
			`cannot reach ws://u:${secret}@host`,
			exact({ client_secret: secret }),
		);
		assert.equal(out, `cannot reach ws://u:${MASK}@host`);
	});

	it("keeps a scheme whose marker has no @ after it", () => {
		const out = redactErrorText(
			"cannot reach ws://u:ab://cd@host or ab://made-up-other-q7",
			exact({ client_secret: "ab://cd", api_key: "made-up-other-q7" }),
		);
		assert.equal(out, `cannot reach ws://u:${MASK}@host or ab://${MASK}`);
	});

	it("keeps the scheme of a URL when the secret isn't userinfo", () => {
		const secret = "https://h.example/x?api_key=made-up-q7";
		assert.equal(
			redactErrorText(
				`bad secret=${secret}; try https://u:p4ss@other.example`,
				exact({ client_secret: secret }),
			),
			`bad secret=${MASK}; try https://${MASK}@other.example`,
		);
	});

	it("handles many secrets that hold :// quickly", () => {
		const secrets = Array.from({ length: 400 }, (_, i) => `ab://${i}&q`);
		const sent = { credentials: secrets };
		for (const text of [
			secrets.map((s) => `ws://u:${s}@h`).join(" "),
			`ab://${MASK}`.repeat(4000) + secrets[0],
			"ab://".repeat(12_000),
		]) {
			const started = performance.now();
			redactErrorText(text.slice(0, 60_000), exact(sent));
			assert.ok(performance.now() - started < 3000);
		}
	});

	it("handles many echoes of many secrets quickly", () => {
		const secrets = Array.from(
			{ length: 400 },
			(_, i) => `made-up-${i}&q${i % 10}`,
		);
		const sent = { credentials: secrets };
		for (const text of [
			secrets.map((s) => `api_key=${s}`).join(" "),
			`api_key=made-up-1&q1 `.repeat(3000),
			`${MASK}&`.repeat(5000) + secrets[0],
		]) {
			const started = performance.now();
			redactErrorText(text.slice(0, 60_000), exact(sent));
			assert.ok(performance.now() - started < 3000);
		}
	});
});

// A read takes a `;` as part of the value unless a name with no space follows.
// An upstream can split there all the same and echo one piece.
describe("a sent URL with a space in a name after ;", () => {
	const a = "made-up-first-q7";
	const b = "made-up-second-q8";
	const c = "made-up-third-q9";
	const urls: Array<[url: string, pieces: string[]]> = [
		[`https://h/x?sig=${a}; path=/v1`, [a, `${a}; path=/v1`]],
		[`https://h/x?sig=${a}; api_key=${b}`, [a, b, `${a}; api_key=${b}`]],
		[`https://h/x?sig=${a};api key=${b}`, [a, b, `${a};api key=${b}`]],
		[`https://h/x?sig=${a};p q=1`, [a, `${a};p q=1`]],
		[`https://h/x?next=%3Fsig%3D${a}; path=/v1`, [a, `${a}; path=/v1`]],
		[
			`https://h/x?next=%3Fsig%3D${a};api key=${b}`,
			[a, b, `${a};api key=${b}`],
		],
		[`https://h/x?next=%3Fsig%3D${a};p q=1`, [a, `${a};p q=1`]],
		// The end of the whole value is also the end of one nested in it.
		[
			`https://h/x?password=${a}; q=%3Fsig%3D${b};${c}`,
			[a, `${b};${c}`, `${a}; q=%3Fsig%3D${b};${c}`],
		],
		// Nothing but the whole value names these.
		[`https://h/x?sig=; p q=${a}`, [`; p q=${a}`]],
	];
	for (const [url, pieces] of urls) {
		for (const key of ["custom_host", "url"]) {
			it(`leaves nothing of an echo of ${url} sent as ${key}`, () => {
				for (const piece of pieces) {
					assert.equal(
						redactErrorText(`bad signature ${piece}`, (text, piecesOnly) =>
							scrubSentCredentials(text, { [key]: url }, undefined, piecesOnly),
						),
						`bad signature ${MASK}`,
						piece,
					);
				}
			});
		}
	}
});

// `q9z` is too short to be known as a tail, so only `removeLeftovers` finds it.
describe("a sent URL removed whole", () => {
	it("still drops the rest the first pattern pass cut off a piece", () => {
		const url =
			"https://h/x?api_key=made-up-first-q7;q9z; q=%3Fkey%3Dmade-up-second-q8";
		const out = redactErrorText(
			`bad signature ${url.slice(url.indexOf("api_key"))}`,
			(text, piecesOnly) =>
				scrubSentCredentials(text, { url }, undefined, piecesOnly),
		);
		assert.ok(!out.includes("q9z"), out);
		assert.ok(!out.includes("made-up-"), out);
	});
});

describe("URLs and queries in an audit record", () => {
	const listAudit = tool("list_audit_logs", (server) =>
		registerAuditTools(server, {
			audit: new AuditService("test-key-sr6", BASE_URL),
		} as never),
	);
	async function read(record: Record<string, unknown>) {
		upstream = { total: 1, records: [record] };
		const out = JSON.parse(
			await listAudit({
				start_time: "2026-01-01T00:00:00Z",
				end_time: "2026-01-02T00:00:00Z",
				organisation_id: "org-1",
			}),
		);
		return out.audit_logs[0] as Record<string, unknown>;
	}

	const masked: Array<[field: string, sent: unknown, shown: unknown]> = [
		[
			"uri",
			"/v1/integrations?api_key=kkkk&page=2",
			`/v1/integrations?api_key=${MASK}&page=2`,
		],
		[
			"uri",
			"https://u:p4ss@api.example.com/v1/x?sig=ssss",
			`https://${MASK}@api.example.com/v1/x?sig=${MASK}`,
		],
		["query_params", "api_key=kkkk&page=2", `api_key=${MASK}&page=2`],
		["query_params", "?api_key=kkkk&page=2", `?api_key=${MASK}&page=2`],
		["query_params", "page=2&api%5Fkey=kkkk", `page=2&api%5Fkey=${MASK}`],
		[
			"query_params",
			"callback=https://u:p4ss@h.example/x",
			`callback=https://${MASK}@h.example/x`,
		],
		[
			"query_params",
			'{"api_key":"kkkk","page":"2","callback":"https://u:p4ss@h.example/?sig=ssss","to":["/v1?code=cccc"]}',
			`{"api_key":"${MASK}","page":"2","callback":"https://${MASK}@h.example/?sig=${MASK}","to":["/v1?code=${MASK}"]}`,
		],
		[
			"query_params",
			'[{"x-api-key":["kkkk"],"host":"u:p4ss@h"}]',
			`[{"x-api-key":"${MASK}","host":"${MASK}@h"}]`,
		],
		["query_params", '{"api_key":"kkkk","api_key":""}', '{"api_key":""}'],
		["query_params", '{"api_key":"kkkk', MASK],
		[
			"query_params",
			{ api_key: "kkkk", page: 2, filter: { url: "/cb?token=tttt" } },
			{ api_key: MASK, page: 2, filter: { url: `/cb?token=${MASK}` } },
		],
	];
	for (const [field, sent, shown] of masked) {
		it(`masks ${field} ${JSON.stringify(sent)}`, async () => {
			assert.deepEqual((await read({ [field]: sent }))[field], shown);
		});
	}

	const harmless: Array<[field: string, value: unknown]> = [
		["uri", "/v1/integrations/int-1?workspace_id=ws-1&current_page=2"],
		["uri", "/v1/x/0b6f3a52-9a42-4c1e-8f3d-2c5b7d1e9a10?page_size=50"],
		["uri", "/v1/x?api_key_id=0b6f3a52&api_key_ids=a,b&filter=a%20b+c;d"],
		["uri", ""],
		["query_params", ""],
		["query_params", "page=2&workspace_id=ws-1&q=a=b;c"],
		["query_params", "?api_key_id=0b6f3a52&secret_reference_id=sr-1"],
		["query_params", '{ "page": 2,  "workspace_id":"ws-1", "api_key": null }'],
		["query_params", '{"api_key_id":"0b6f3a52","idempotency_key":"i-1"}'],
		["query_params", { page: 2, workspace_id: "ws-1", to: ["a@b.com"] }],
	];
	for (const [field, value] of harmless) {
		it(`reads back ${field} ${JSON.stringify(value)} unchanged`, async () => {
			assert.deepEqual((await read({ [field]: value }))[field], value);
		});
	}

	it("leaves out the fields a record doesn't have", async () => {
		const out = await read({ method: "DELETE" });
		assert.ok(!("uri" in out) && !("query_params" in out));
	});

	it("still picks the body's rules from the uri as it came", async () => {
		const out = await read({
			uri: "/v1/x?code=virtualkey",
			resource_type: "x",
			request_body: '{"key":"kkkk"}',
		});
		assert.equal(out.request_body, `{"key":"${MASK}"}`);
	});

	it("masks a path with no scheme in the request body", async () => {
		const out = await read({
			request_body:
				'{"path":"/v1?api_key=kkkk&page=2","a":{"hrefs":["a.com/x?sig=ssss"]},"urls":["/v1?token=tttt"]}',
		});
		assert.equal(
			out.request_body,
			`{"path":"/v1?api_key=${MASK}&page=2","a":{"hrefs":["a.com/x?sig=${MASK}"]},"urls":["/v1?token=${MASK}"]}`,
		);
	});

	it("leaves an ordinary path in the request body byte for byte", async () => {
		const request_body =
			'{ "path": "/v1/x?page=2",  "href":"https://a.com/a@b", "paths": ["/a;v=1"] }';
		assert.equal((await read({ request_body })).request_body, request_body);
	});

	it("doesn't change what other reads do with a path", () => {
		const record = { path: "/v1?api_key=kkkk", href: "a.com/x?sig=ssss" };
		assert.deepEqual(redactCredentials(record), record);
	});

	it("reads hostile queries quickly", async () => {
		for (const query of [
			"api_key=;a".repeat(20_000),
			"a=".repeat(100_000),
			`{"a":${"[".repeat(5000)}"x"${"]".repeat(5000)}}`,
			`[${'"/x?a=1",'.repeat(20_000)}""]`,
		]) {
			const started = performance.now();
			await read({ uri: query, query_params: query });
			assert.ok(performance.now() - started < 2000, query.slice(0, 40));
		}
	});
});

describe("custom_host and host in a gateway log", () => {
	it("masks userinfo and query credentials in them", () => {
		assert.deepEqual(
			redactLogHeaders({
				custom_host: "https://u:p4ss@h.example/v1?api_key=kkkk&page=2",
				request: { host: "u:p4ss@h.example:8080", customHost: "//u:p4ss@h" },
				hosts: { "custom-host": "u:p4ss@h" },
			}),
			{
				custom_host: `https://${MASK}@h.example/v1?api_key=${MASK}&page=2`,
				request: { host: `${MASK}@h.example:8080`, customHost: `//${MASK}@h` },
				hosts: { "custom-host": `${MASK}@h` },
			},
		);
	});

	it("leaves a plain host as it was", () => {
		const log = {
			host: "h.example",
			custom_host: "h.example:8080",
			customHost: "https://h.example/v1?page=2",
			request: { host: "[::1]:443", body: { host: "u:p@h" } },
		};
		assert.deepEqual(redactLogHeaders(log), log);
	});
});

describe("a custom host header with no scheme", () => {
	const name = "X-Portkey-Custom-Host";
	const sent = "u:p4ss@h.example:8080";
	const shown = `${MASK}@h.example:8080`;
	const forms: Array<[label: string, make: (value: string) => unknown]> = [
		["a header map", (value) => ({ [name]: value })],
		["a list of pairs", (value) => [[name, value]]],
		["a list of name and value objects", (value) => [{ name, value }]],
		["a list of key and value objects", (value) => [{ key: name, value }]],
		["a repeated header", (value) => ({ [name]: [value, value] })],
		["a repeated pair", (value) => [[name, value, value]]],
	];
	for (const [label, make] of forms) {
		it(`is masked in ${label}`, () => {
			assert.deepEqual(redactLogHeaders({ headers: make(sent) }), {
				headers: make(shown),
			});
			assert.equal(
				redactAuditRequestHeaders(JSON.stringify(make(sent))),
				JSON.stringify(make(shown)),
			);
			assert.deepEqual(
				redactLogHeaders({ portkeyHeaders: JSON.stringify(make(sent)) }),
				{ portkeyHeaders: JSON.stringify(make(shown)) },
			);
		});
	}

	it("is masked in each part of a comma-joined value", () => {
		for (const [value, masked] of [
			[`h1.example, ${sent}`, `h1.example, ${shown}`],
			[`h1.example,${sent}`, shown],
			[`${sent}, a:p4ss@b`, `${shown}, ${MASK}@b`],
			["https://h1.example/v1, u:p4ss@h2", `https://h1.example/v1, ${MASK}@h2`],
			["u:p4,ss@h", `${MASK}@h`],
		]) {
			assert.deepEqual(redactLogHeaders({ headers: { [name]: value } }), {
				headers: { [name]: masked },
			});
		}
	});

	it("is masked by list_audit_logs", async () => {
		upstream = {
			total: 1,
			records: [{ request_headers: JSON.stringify({ [name]: sent }) }],
		};
		const listAudit = tool("list_audit_logs", (server) =>
			registerAuditTools(server, {
				audit: new AuditService("test-key-sr6", BASE_URL),
			} as never),
		);
		const out = JSON.parse(
			await listAudit({
				start_time: "2026-01-01T00:00:00Z",
				end_time: "2026-01-02T00:00:00Z",
				organisation_id: "org-1",
			}),
		);
		assert.equal(
			out.audit_logs[0].request_headers,
			JSON.stringify({ [name]: shown }),
		);
	});

	it("leaves a plain host as it was", () => {
		const headers = {
			host: "h.example",
			Host: "h.example:8080",
			"x-forwarded-host": "[::1]:443",
			"x-portkey-custom-host": "h.example:8080",
			"X-Portkey-Custom-Host": "https://h.example/v1?page=2, h2.example",
			"X-PORTKEY-CUSTOM-HOST": ["h.example", "h2.example:1"],
		};
		assert.deepEqual(redactLogHeaders({ headers }), { headers });
		const raw = JSON.stringify(headers);
		assert.equal(redactAuditRequestHeaders(raw), raw);
	});

	it("reads a long joined value quickly", () => {
		for (const value of [
			"a,".repeat(100_000),
			",".repeat(200_000),
			"a:b@c, ".repeat(30_000),
			`${"a".repeat(200_000)},`,
		]) {
			const started = performance.now();
			redactLogHeaders({ headers: { [name]: value } });
			assert.ok(performance.now() - started < 1000, value.slice(0, 20));
		}
	});
});

describe("a path that opens with a host", () => {
	it("loses its user and password", () => {
		assert.equal(redactAuditUri("//u:p4ss@h/x"), `//${MASK}@h/x`);
		assert.equal(
			redactAuditUri("//u:p4ss@h/x?api_key=kkkk"),
			`//${MASK}@h/x?api_key=${MASK}`,
		);
	});

	it("is otherwise unchanged", () => {
		for (const uri of [
			"//h.example/x",
			"//h.example:8080/a@b",
			"/v1//a@b",
			"/v1/users/a@b.com",
			"//v1/x?to=a@b.com",
		]) {
			assert.equal(redactAuditUri(uri), uri);
		}
	});
});

describe("a user and password in a URL in error text", () => {
	it("is masked whatever the scheme", () => {
		for (const scheme of ["https", "HTTPS", "git+ssh", "s3", "x".repeat(40)]) {
			assert.equal(
				redactErrorText(`cannot reach ${scheme}://u:p4ss@h.example/x`),
				`cannot reach ${scheme}://${MASK}@h.example/x`,
			);
		}
	});

	it("doesn't cut a secret that another step removes whole", () => {
		assert.equal(
			redactErrorText("detail: client_secret://Xk9p@Zt7Lq2Rw"),
			`detail: client_secret:${MASK}`,
		);
		const secret = "Hk7Lq2_5://Zt9pXa";
		assert.equal(
			redactErrorText(`rejected ${secret}@h`, (text) =>
				text.replaceAll(secret, MASK),
			),
			`rejected ${MASK}@h`,
		);
	});

	it("is found in linear time", () => {
		for (const text of [
			`//${"a.".repeat(50_000)}@h`,
			`${"a+".repeat(50_000)}@h`,
			`x://${"u:".repeat(50_000)}@h`,
			`${"x://u".repeat(20_000)}@h`,
		]) {
			const started = performance.now();
			redactErrorText(text);
			assert.ok(performance.now() - started < 1000, text.slice(0, 20));
		}
	});
});

describe("a user and password after an odd scheme in error text", () => {
	it("is masked", () => {
		for (const scheme of ["my_db", "_https", "9", "9a", ""]) {
			assert.equal(
				redactErrorText(`cannot reach ${scheme}://u:p4ss@h.example/x`),
				`cannot reach ${scheme}://${MASK}@h.example/x`,
			);
		}
	});

	it("is masked up to the last @ of the authority", () => {
		for (const scheme of ["my_db", "https"]) {
			assert.equal(
				redactErrorText(`${scheme}://u:p4@ss@h.example/x`),
				`${scheme}://${MASK}@h.example/x`,
			);
		}
	});

	it("gets no second marker", () => {
		for (const text of [
			`my_db://${MASK}@h`,
			`https://${MASK}@h`,
			`my_db://u:p4ss@h and https://u:p4ss@h`,
		]) {
			const out = redactErrorText(text);
			assert.ok(!out.includes("p4ss"), out);
			assert.ok(!out.includes(`${MASK}${MASK}`), out);
			assert.equal(redactErrorText(out), out);
		}
	});

	it("leaves an address with no :// before it", () => {
		for (const text of [
			"mail ops@example.com",
			"see my_db://h.example/x or mail ops@example.com",
			"see my_db://h.example then ops@example.com",
		]) {
			assert.equal(redactErrorText(text), text);
		}
	});

	it("doesn't cut a sent secret that another step removes whole", () => {
		for (const secret of ["Hk7Lq2_5://Zt9pXa@Qm4", "Hk7Lq2@Zt9pXaQm4"]) {
			assert.equal(
				redactErrorText(`rejected my_db://${secret} now`, (text) =>
					text.replaceAll(secret, MASK),
				),
				`rejected my_db://${MASK} now`,
			);
		}
	});

	it("is found in linear time", () => {
		for (const text of [
			`_://${"a".repeat(200_000)}`,
			"_://u".repeat(40_000),
			"://".repeat(70_000),
			`_://${"@".repeat(200_000)}`,
			`detail: password:${"//a@".repeat(50_000)}`,
			`detail: ${"password://a@b ".repeat(10_000)}`,
			`detail: password://a@${"b://c@".repeat(30_000)}d`,
		]) {
			const started = performance.now();
			redactErrorText(text);
			assert.ok(performance.now() - started < 1000, text.slice(0, 20));
		}
	});
});

describe("a credential name read as a URL scheme after a harmless name", () => {
	it("has its whole value masked", () => {
		for (const [text, masked] of [
			["detail: password://a@b", `detail: password:${MASK}`],
			["detail=secret://a@Zt9pXaQm4/x now", `detail=secret:${MASK} now`],
			["note: password://a@b://c@Zt9pXaQm4", `note: password:${MASK}`],
			["detail: api-key://a@Zt9pXaQm4, then", `detail: api-key:${MASK}, then`],
		] as const) {
			assert.equal(redactErrorText(text), masked);
			assert.equal(redactErrorText(masked), masked);
		}
	});
});

describe("a URL next to an address in quoted error text", () => {
	it("keeps its host and what follows", () => {
		for (const [text, shown] of [
			[
				'provider said {"base_url":"https://u:pw@a.example","reason":"quota","contact":"ops@b.com"}',
				`provider said {"base_url":"https://${MASK}@a.example","reason":"quota","contact":"ops@b.com"}`,
			],
			[
				'["https://u:pw@a.example","ops@b.com"]',
				`["https://${MASK}@a.example","ops@b.com"]`,
			],
			[
				"['https://u:pw@a.example','ops@b.com']",
				`['https://${MASK}@a.example','ops@b.com']`,
			],
			[
				"<https://u:pw@a.example><ops@b.com>",
				`<https://${MASK}@a.example><ops@b.com>`,
			],
			[
				"https://u:pw@a.example,ops@b.com",
				`https://${MASK}@a.example,ops@b.com`,
			],
			[
				"(https://u:pw@a.example:8080),cc:ops@b.com now",
				`(https://${MASK}@a.example:8080),cc:ops@b.com now`,
			],
			[
				"https://u:pw@localhost:8080,ops@b.com",
				`https://${MASK}@localhost:8080,ops@b.com`,
			],
			["https://u:pw@10.0.0.1,ops@b.com", `https://${MASK}@10.0.0.1,ops@b.com`],
			// A password that holds an `@` is still masked whole.
			["https://u:p@ss,w@a.example/x", `https://${MASK}@a.example/x`],
		] as const) {
			assert.equal(redactErrorText(text), shown);
		}
	});
});

/** What each read of a log's `query` and an audit's `query_params` shows. */
function queryReads(value: unknown): unknown[] {
	const log = (record: Record<string, unknown>) =>
		Object.values(redactLogHeaders(record) as Record<string, unknown>)[0];
	return [
		log({ query: value }),
		log({ query_params: value }),
		redactAuditQueryParams(value),
	];
}

describe("cut-off JSON with a value before its name", () => {
	it("is withheld from a log's search text", () => {
		for (const text of [
			'[1, {"value":"made-up-k9","name":"api_key"}',
			'[1, {"value":"made-up-k9","na',
			'{"a":1,"VALUE" : "made-up-k9"',
		]) {
			assert.deepEqual(
				redactLogHeaders({ query: text }),
				{ query: MASK },
				text,
			);
		}
	});

	it("leaves search text as it was", () => {
		for (const text of [
			'[warn] the "value": field is missing',
			'["value" errors] in prod',
			'{name} has no "value"',
			'[1, {"values":[1]',
		]) {
			assert.deepEqual(
				redactLogHeaders({ query: text }),
				{ query: text },
				text,
			);
		}
	});
});

describe("a flat list of query parameters", () => {
	const lists: Array<[sent: unknown[], shown: unknown[]]> = [
		[
			["api_key", "made-up-k9"],
			["api_key", MASK],
		],
		[
			["model", "gpt", "api_key", "made-up-k9", "sig", 12345, "password", null],
			["model", "gpt", "api_key", MASK, "sig", MASK, "password", null],
		],
		[
			["custom_host", "u:made-up-k9@h.example", "page", true],
			["custom_host", `${MASK}@h.example`, "page", true],
		],
		[
			["host", "api_key=made-up-k9"],
			["host", `api_key=${MASK}`],
		],
	];

	it("masks the value after a credential name, as a list or a string", () => {
		for (const [sent, shown] of lists) {
			for (const out of queryReads(sent)) assert.deepEqual(out, shown);
			for (const out of queryReads(JSON.stringify(sent))) {
				assert.equal(out, JSON.stringify(shown));
			}
		}
	});

	it("leaves search terms and other lists as they were", () => {
		for (const list of [
			["code", "review"],
			["Code", "review", "model", "gpt"],
			["api_key", "rotation", "how"],
			["api key", "rotation"],
			["api_key?", "rotation"],
			["api_key_id", "made-up-id"],
			["model", "api_key"],
		]) {
			const text = JSON.stringify(list, null, 1);
			for (const out of queryReads(list)) assert.deepEqual(out, list);
			for (const out of queryReads(text)) assert.equal(out, text);
		}
		for (const out of queryReads(["api_key=made-up-k9", "model=x"])) {
			assert.deepEqual(out, [`api_key=${MASK}`, "model=x"]);
		}
	});
});

describe("a user and password in a query value with no scheme", () => {
	const cases: Array<[sent: string, shown: string]> = [
		["?next=//user:pw9@h/x", `?next=//${MASK}@h/x`],
		["/v1?next=//user:pw9@h", `/v1?next=//${MASK}@h`],
		["?a=1&next=//u@x:p&w9@h/x", `?a=1&next=//${MASK}@h/x`],
		["?next=%2F%2Fuser%3Apw9%40h%2Fx", `?next=%2F%2F${MASK}%40h%2Fx`],
		["?next=%2f%2fuser%3apw9@h%2fx", `?next=%2f%2f${MASK}@h%2fx`],
		["/v1?next%3D%2F%2Fu%40b%3Apw9%40h", `/v1?next%3D%2F%2F${MASK}%40h`],
		["next=//user:pw9@h", `next=//${MASK}@h`],
	];

	it("is masked in log and audit reads", () => {
		for (const [sent, shown] of cases) {
			assert.equal(redactAuditUri(sent), shown);
			for (const out of queryReads(sent)) assert.equal(out, shown, sent);
			assert.deepEqual(
				redactLogHeaders({
					url: sent,
					host: `h.example/${sent}`,
					headers: { referer: sent },
				}),
				{ url: shown, host: `h.example/${shown}`, headers: { referer: shown } },
			);
			assert.equal(redactAuditUri(shown), shown);
		}
	});

	it("is masked when it holds what reads as a credential parameter", () => {
		for (const [sent, shown] of [
			["?next=//user:pw9;code=x@h", `?next=//${MASK}`],
			["?next=//a;api_key=p@ss", `?next=//${MASK}`],
			["?api_key=//user:pw9@h", `?api_key=${MASK}`],
		] as const) {
			assert.equal(redactAuditUri(sent), shown);
		}
	});

	it("leaves text with no userinfo there as it was", () => {
		for (const text of [
			"?next=//h&email=a@b.com",
			"?next=//h/x@y",
			"?next=//h?to=a@b.com",
			"?next=%2F%2Fh%2Fa%40b",
			"?next=%2F%2Fh%26email%3Da%40b.com",
			"?next=%2F%2Fh&email=a%40b.com",
			"?next=//a.example,ops@a.example",
			"see //ops@b.com and a == b",
		]) {
			assert.equal(redactAuditUri(text), text);
			for (const out of queryReads(text)) assert.equal(out, text);
		}
	});

	it("stays as it was in config reads", () => {
		const sent = "?next=//user:pw9@h/x";
		assert.equal(redactUrlUserinfo(sent), sent);
		assert.deepEqual(redactCredentials({ url: sent }), { url: sent });
	});

	it("handles long hostile input quickly", () => {
		for (const unit of [
			"=//",
			"=//a@",
			"=%2F%2F",
			"%3D%2F%2Fa%40",
			"&a",
			"=//&",
		]) {
			for (const text of [
				`?x${unit.repeat(200_000 / unit.length)}`,
				`?x=//${unit.repeat(200_000 / unit.length)}`,
			]) {
				const started = performance.now();
				redactAuditUri(text);
				assert.ok(performance.now() - started < 1000, unit);
			}
		}
	});
});

describe("a password in a schema URL with no slashes", () => {
	const url = "http:user1:passw0rdLong@host.example";
	const schema = (description: string) => ({
		type: "object",
		description,
		properties: { a: { type: "string", description } },
	});
	const paths = [
		["response_format"],
		["guided_json"],
		["generationConfig", "responseSchema"],
		["generationConfig", "responseJsonSchema"],
		["output_format", "schema"],
		["output_config", "format", "schema"],
		["text", "format", "schema"],
		["response", "text", "format", "schema"],
		["structured_outputs", "json"],
		["generationConfig", "responseFormat", "text", "schema"],
	];
	const sentAt = (path: string[], value: unknown) =>
		path.reduceRight((inner, step) => ({ [step]: inner }), value) as unknown;
	const shownBy = (sent: unknown, error: string) =>
		redactErrorText(error, (text, piecesOnly) =>
			scrubSentCredentials(text, sent, 400, piecesOnly),
		);
	const senders: Array<[string, (description: string) => unknown]> = [
		...paths.map((path): [string, (description: string) => unknown] => [
			path.join("."),
			(description) =>
				splitOutputSchemas(sentAt(path, schema(description))).schemas,
		]),
		[
			"a tool definition",
			(description) =>
				definitionSecrets({
					tools: [{ function: { parameters: schema(description) } }],
				}),
		],
	];

	for (const [name, send] of senders) {
		it(`leaves it out of an error for ${name}`, () => {
			const out = shownBy(
				send(`see ${url} now`),
				`bad ${url} and passw0rdLong`,
			);
			assert.ok(!out.includes("passw0rdLong"), out);
		});

		it(`cuts no ordinary words for ${name}`, () => {
			for (const description of [
				"http: see ops@b.com",
				"Set http:proxy first",
			]) {
				const error = `${description}. See the proxy and ops first`;
				assert.equal(shownBy(send(description), error), error);
			}
		});
	}
});

describe("a sent URL query value cut at a ;", () => {
	const shownBy = (url: string, error: string) =>
		redactErrorText(error, (text, piecesOnly) =>
			scrubSentCredentials(text, { url }, undefined, piecesOnly),
		);

	it("masks each long piece on its own", () => {
		for (const url of [
			"https://a.example/x?sig=abcdEFGH1;defgHIJK2",
			"https://a.example/x?next=%3Fsig%3DabcdEFGH1;defgHIJK2",
			"https://a.example/x?u=https%3A%2F%2Fb.example%2F%3Fsig%3DabcdEFGH1%3BdefgHIJK2",
		]) {
			for (const piece of ["abcdEFGH1", "defgHIJK2"]) {
				assert.equal(
					shownBy(url, `bad ${piece} here`),
					`bad ${MASK} here`,
					url,
				);
			}
		}
	});

	it("keeps a piece that only names a credential", () => {
		for (const name of ["api_key=", "password:", "client_secret"]) {
			const url = `https://a.example/x?sig=${name};defgHIJK2`;
			assert.equal(
				scrubSentCredentials(`bad ${name} here`, { url }),
				`bad ${name} here`,
			);
		}
	});

	it("keeps short pieces and pieces of other credentials", () => {
		const error = "bad retry, abcdEFGH1 here";
		assert.equal(
			shownBy("https://a.example/x?sig=retry;defgHIJK2", "bad retry"),
			"bad retry",
		);
		assert.equal(
			redactErrorText(error, (text) =>
				scrubSentCredentials(text, { api_key: "abcdEFGH1;defgHIJK2" }),
			),
			error,
		);
	});
});

// Each echo is one that only the named spelling of the whole value covers. Its
// pieces are too short to be known on their own.
describe("the spellings of a whole URL value", () => {
	const spellings: Array<[name: string, value: string, echo: string]> = [
		["as written", ";p q=%41", ";p q=%41"],
		["decoded", ";p q=%41", ";p q=A"],
		// The long piece is removed first, and only this spelling has the rest.
		["encoded again", ";p q=made-up-a", encodeURIComponent(";p q=made-up-a")],
	];
	for (const [name, value, echo] of spellings) {
		it(`removes it ${name}`, () => {
			const url = `https://h.example/x?sig=${value}`;
			assert.equal(
				scrubSentCredentials(`bad ${echo} here`, { url }),
				`bad ${MASK} here`,
			);
		});
	}
});

describe("a piece of a URL value that ends in a credential name", () => {
	const sentAs = (piece: string) => ({
		url: `https://a.example/x?sig=${piece};defgHIJK2`,
	});
	const shownBy = (piece: string, error: string) =>
		redactErrorText(error, (text, piecesOnly) =>
			scrubSentCredentials(text, sentAs(piece), undefined, piecesOnly),
		);

	it("leaves the name to mask the value after it", () => {
		for (const [piece, error] of [
			["oauth2_token=", "detail:oauth2_token=made-up-h2"],
			["db.password=", "detail: db.password=made-up-h2"],
			["api_key%3D", "bad x?api_key%3Dmade-up-h2"],
			["api_key%3D", "bad ?api_key%3D;made-up-h2"],
			["x?api_key=", "bad x?api_key=made-up-h2"],
			["%3Fsig%3D", "bad t=%3Fsig%3Dmade-up-h2"],
			['"api_key": ', 'detail:"api_key": made-up-h2'],
			['password="', 'detail: password="made-up-h2"'],
		] as const) {
			assert.ok(!shownBy(piece, error).includes("made-up-h2"), error);
		}
	});

	it("keeps each name piece in the error", () => {
		for (const piece of [
			"x?api_key=",
			"db.password :",
			"my_code%3A",
			"x-signature=",
			"my client_secret",
		]) {
			// `my_code` is no credential name, so it is removed.
			const shown = piece === "my_code%3A" ? MASK : piece.trim();
			assert.equal(
				scrubSentCredentials(`bad ${piece.trim()} here`, sentAs(piece)),
				`bad ${shown} here`,
				piece,
			);
		}
	});

	it("still removes base64 that ends in ==", () => {
		assert.equal(
			scrubSentCredentials(
				"bad dGVzdHBhc3N3b3Jk== here",
				sentAs("dGVzdHBhc3N3b3Jk=="),
			),
			`bad ${MASK} here`,
		);
	});

	it("is checked in linear time", () => {
		const url = `https://a.example/x?sig=${"a".repeat(100_000)}!;${" ".repeat(100_000)}=;b`;
		const started = performance.now();
		scrubSentCredentials("x", { url });
		assert.ok(performance.now() - started < 1000);
	});
});

describe("pieces of a sent URL value", () => {
	it("are trimmed of white space", () => {
		const url = "https://a.example/x?sig=aaaaAAAA1; bbbbBBBB2 ; ccccCCCC3";
		for (const piece of ["bbbbBBBB2", "ccccCCCC3"]) {
			assert.equal(
				scrubSentCredentials(`bad '${piece}' here`, { url }),
				`bad '${MASK}' here`,
			);
		}
	});

	it("come from a value only a read takes whole", () => {
		assert.equal(
			scrubSentCredentials("bad my name=b1c2 x", {
				url: "https://a.example/x?sig=aaaa;my name=b1c2",
			}),
			`bad ${MASK} x`,
		);
	});
});

describe("a flat list whose names only end in key", () => {
	it("stays readable", () => {
		for (const list of [
			["monkey", "banana"],
			["hockey", "turkey"],
		]) {
			for (const out of queryReads(list)) assert.deepEqual(out, list);
		}
	});

	it("still masks after a name whose last word is key", () => {
		for (const name of [
			"apikey",
			"x-api-key",
			"subscription_key",
			"subscriptionKey",
			"key",
			"sig",
			"x-amz-signature",
			"password",
		]) {
			for (const out of queryReads([name, "made-up-k9"])) {
				assert.deepEqual(out, [name, MASK], name);
			}
		}
	});
});

describe("a value member outside an object", () => {
	it("leaves search text readable", () => {
		const text = '["timeout"] "value": 3';
		assert.deepEqual(redactLogHeaders({ query: text }), { query: text });
	});
});

describe("an address after a scheme in a description", () => {
	it("cuts no words from errors", () => {
		for (const [description, error] of [
			["use http:proxy@corp", "the proxy at corp is down"],
			["Reach us over https:\nsupport@acme.com", "support is down"],
		] as const) {
			const sent = splitOutputSchemas({
				guided_json: { type: "object", description },
			}).schemas;
			assert.equal(
				redactErrorText(error, (text, piecesOnly) =>
					scrubSentCredentials(text, sent, 400, piecesOnly),
				),
				error,
			);
		}
	});
});

describe("userinfo in a query value around a credential name", () => {
	const sent = "?next=//user:pw9;code=x@h";
	// The `code` value runs on over the host, so one mask covers both.
	const shown = `?next=//${MASK}`;

	it("is masked whole in a header, a host and search text", () => {
		assert.deepEqual(
			redactLogHeaders({
				headers: { referer: `/v1${sent}`, origin: `https://a.example/${sent}` },
				host: `h.example/${sent}`,
				query: `see https://a.example/${sent}`,
			}),
			{
				headers: {
					referer: `/v1${shown}`,
					origin: `https://a.example/${shown}`,
				},
				host: `h.example/${shown}`,
				query: `see https://a.example/${shown}`,
			},
		);
	});
});
