import assert from "node:assert/strict";
import { BlockList } from "node:net";
import { after, before, describe, it, mock } from "node:test";
import type { McpServer } from "@modelcontextprotocol/server";
import fc from "fast-check";
import { redactCredentials } from "../src/lib/credential-redaction.js";
import { parseErrorResponse } from "../src/lib/fetch.js";
import { Logger } from "../src/lib/logger.js";
import {
	logToolFilter,
	parseReadOnlyMode,
	parseToolAllowlist,
	parseToolExcludelist,
	resolveToolNameFilter,
} from "../src/lib/mcp-server.js";
import {
	isHealthOrReadyPath,
	isMcpRequestPath,
} from "../src/lib/request-path.js";
import type { PortkeyService } from "../src/services/index.js";
import {
	type RegisterAllToolsOptions,
	registerAllTools,
	TOOL_DOMAIN_NAMES,
	type ToolDomain,
} from "../src/tools/index.js";

// Property-based tests for the request and response parsers. The seeded corpus
// tests (host-origin-differential, error-path-differential,
// request-path-differential, private-host-differential) walk a fixed list of
// hand-picked mutations. These let fast-check generate and shrink inputs
// against the same oracles: WHATWG URL, net.BlockList, and metamorphic
// relations (case, port, trailing-slash, re-application).
//
// The seed is fixed so CI is deterministic. A failing property prints the seed,
// the shrunk counterexample and its path. Replay it with
// `fc.assert(prop, { seed, path })`.

const SEED = 0x5eed_0f23;
const NUM_RUNS = 200;
fc.configureGlobal({ seed: SEED, numRuns: NUM_RUNS });

const ALLOW_LIST = [
	"http://localhost",
	"https://localhost",
	"http://127.0.0.1",
	"http://[::1]",
	"http://example.test",
	"https://example.test:8443",
	"http://10.0.0.5",
	"http://192.168.1.1",
	"http://[2001:db8::1]",
];
const ORIGINAL_ALLOWED = process.env.ALLOWED_ORIGINS;
const ORIGINAL_CORS = process.env.CORS_ORIGIN;

interface Entry {
	protocol: string;
	hostname: string;
	port: string;
}
const ENTRIES: Entry[] = ALLOW_LIST.map((value) => {
	const url = new URL(value);
	return { protocol: url.protocol, hostname: url.hostname, port: url.port };
});
const ALLOWED_HOSTNAMES = [...new Set(ENTRIES.map((entry) => entry.hostname))];
const ALLOWED_HOSTNAME_SET = new Set(ALLOWED_HOSTNAMES);

// Oracle for the allow-list as a net.BlockList of bare addresses.
const ALLOWED_IPS = new BlockList();
for (const address of ["127.0.0.1", "10.0.0.5", "192.168.1.1"]) {
	ALLOWED_IPS.addAddress(address, "ipv4");
}
for (const address of ["::1", "2001:db8::1"]) {
	ALLOWED_IPS.addAddress(address, "ipv6");
}

function applyCase(text: string, mask: readonly boolean[]): string {
	return [...text]
		.map((ch, i) => (mask[i % (mask.length || 1)] ? ch.toUpperCase() : ch))
		.join("");
}

const caseMask = fc.array(fc.boolean(), { minLength: 1, maxLength: 24 });
const portSuffix = fc.option(
	fc.integer({ min: 1, max: 65535 }).map((port) => `:${port}`),
	{ nil: "" },
);
const allowedHostname = fc.constantFrom(...ALLOWED_HOSTNAMES);
const headerPadding = fc.constantFrom("", " ", "\t");

// Oracle: should a conforming parser accept this Host header? The port is not
// compared and header whitespace is trimmed.
function oracleHost(host: string): boolean {
	try {
		return ALLOWED_HOSTNAME_SET.has(new URL(`http://${host.trim()}`).hostname);
	} catch {
		return false;
	}
}

function oracleOrigin(origin: string): boolean {
	// An empty Origin means the header is absent, which validateOrigin allows.
	if (origin === "") return true;
	try {
		const url = new URL(origin);
		return ENTRIES.some(
			(entry) =>
				entry.protocol === url.protocol &&
				entry.hostname === url.hostname &&
				(entry.port === "" || entry.port === url.port),
		);
	} catch {
		return false;
	}
}

// ---------------------------------------------------------------------------
// Request paths
// ---------------------------------------------------------------------------

const PATH_PROBES = [
	{ name: "mcp", route: "/mcp", classify: isMcpRequestPath },
	{
		name: "health",
		route: "/health",
		classify: isHealthOrReadyPath,
	},
	{
		name: "ready",
		route: "/ready",
		classify: isHealthOrReadyPath,
	},
] as const;

// Reference classifier written as a pattern, independent of the
// lower-case-then-strip implementation.
const MCP_REFERENCE = /^\/mcp\/?$/i;
const PROBE_REFERENCE = /^\/(?:health|ready)\/?$/i;

const asciiString = fc.string({ unit: "binary-ascii", maxLength: 16 });
const pathCandidate = fc.oneof(
	fc.string({ unit: "binary", maxLength: 16 }),
	fc
		.tuple(asciiString, fc.constantFrom("/mcp", "/health", "/ready", "/"))
		.map(([prefix, base]) => prefix + base),
	fc
		.tuple(
			fc.constantFrom("/mcp", "/health", "/ready"),
			caseMask,
			fc.constantFrom("", "/", "//", "/x", ".", ";", "%00"),
		)
		.map(([base, mask, suffix]) => applyCase(base, mask) + suffix),
);

describe("request path classifiers (properties)", () => {
	it("isMcpRequestPath agrees with the reference pattern", () => {
		fc.assert(
			fc.property(pathCandidate, (path) => {
				assert.equal(isMcpRequestPath(path), MCP_REFERENCE.test(path));
			}),
		);
	});

	it("isHealthOrReadyPath agrees with the reference pattern", () => {
		fc.assert(
			fc.property(pathCandidate, (path) => {
				assert.equal(isHealthOrReadyPath(path), PROBE_REFERENCE.test(path));
			}),
		);
	});

	it("an accepted path resolves to the route under WHATWG URL", () => {
		fc.assert(
			fc.property(pathCandidate, (path) => {
				if (!isMcpRequestPath(path)) return;
				const resolved = new URL(path, "http://host.test").pathname
					.toLowerCase()
					.replace(/\/$/, "");
				assert.equal(resolved, "/mcp");
			}),
		);
	});

	it("is case-insensitive", () => {
		fc.assert(
			fc.property(asciiString, (path) => {
				for (const probe of PATH_PROBES) {
					assert.equal(
						probe.classify(path.toUpperCase()),
						probe.classify(path.toLowerCase()),
					);
				}
				assert.equal(
					isMcpRequestPath(path.toUpperCase()),
					isMcpRequestPath(path),
				);
			}),
		);
	});

	it("tolerates exactly one trailing slash", () => {
		fc.assert(
			fc.property(fc.constantFrom(...PATH_PROBES), caseMask, (probe, mask) => {
				const base = applyCase(probe.route, mask);
				assert.equal(probe.classify(base), true);
				assert.equal(probe.classify(`${base}/`), true);
				assert.equal(probe.classify(`${base}//`), false);
			}),
		);
		fc.assert(
			fc.property(pathCandidate, (path) => {
				if (path.endsWith("/")) return;
				assert.equal(isMcpRequestPath(`${path}/`), isMcpRequestPath(path));
				assert.equal(
					isHealthOrReadyPath(`${path}/`),
					isHealthOrReadyPath(path),
				);
			}),
		);
	});

	it("never classifies an encoded or dot-segment variant as a probe or MCP path", () => {
		// The classifiers must stay in step with an Express router that does not
		// decode or resolve the raw path, so every such variant is a different,
		// unmatched path.
		const encoded = fc
			.tuple(
				fc.constantFrom("/mcp", "/health", "/ready"),
				fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
				fc.boolean(),
			)
			.filter(([, mask]) => mask.some(Boolean))
			.map(([base, mask, upperHex]) =>
				[...base]
					.map((ch, i) => {
						if (ch === "/" || !mask[i % mask.length]) return ch;
						const hex = ch.charCodeAt(0).toString(16).padStart(2, "0");
						return `%${upperHex ? hex.toUpperCase() : hex}`;
					})
					.join(""),
			)
			.filter((path) => path.includes("%"));
		const dotted = fc
			.tuple(
				fc.constantFrom("/mcp", "/health", "/ready"),
				fc.constantFrom(
					"/.{base}",
					"/x/..{base}",
					"{base}/.",
					"{base}/..{base}",
					"/%2e{base}",
					"/.%2e{base}",
					"/{base}/..",
					"//{base}",
				),
			)
			.map(([base, shape]) => shape.replaceAll("{base}", base));
		fc.assert(
			fc.property(fc.oneof(encoded, dotted), (path) => {
				assert.equal(isMcpRequestPath(path), false, path);
				assert.equal(isHealthOrReadyPath(path), false, path);
			}),
		);
	});
});

// ---------------------------------------------------------------------------
// Host and Origin validation
// ---------------------------------------------------------------------------

describe("Host and Origin validation (properties)", () => {
	let security: typeof import("../src/lib/security.js");

	before(async () => {
		process.env.ALLOWED_ORIGINS = ALLOW_LIST.join(",");
		delete process.env.CORS_ORIGIN;
		security = await import("../src/lib/security.js");
		await security.resetSecurityStateForTest();
	});

	after(async () => {
		if (ORIGINAL_ALLOWED === undefined) delete process.env.ALLOWED_ORIGINS;
		else process.env.ALLOWED_ORIGINS = ORIGINAL_ALLOWED;
		if (ORIGINAL_CORS === undefined) delete process.env.CORS_ORIGIN;
		else process.env.CORS_ORIGIN = ORIGINAL_CORS;
		await security.resetSecurityStateForTest();
	});

	it("isAllowedHost accepts an allow-listed host in any case, with any valid port", () => {
		fc.assert(
			fc.property(
				allowedHostname,
				caseMask,
				portSuffix,
				headerPadding,
				headerPadding,
				(host, mask, port, left, right) => {
					const header = `${left}${applyCase(host, mask)}${port}${right}`;
					assert.equal(security.isAllowedHost(header), true, header);
				},
			),
		);
	});

	it("isAllowedHost rejects a trailing dot, userinfo and an out-of-range port", () => {
		const bad = fc.tuple(allowedHostname, caseMask).chain(([host, mask]) => {
			const text = applyCase(host, mask);
			return fc.oneof(
				fc.constant(`${text}.`),
				fc.constant(`${text}.:80`),
				fc.constantFrom("a@", "user:pw@", "localhost@").map((u) => u + text),
				fc
					.constantFrom(":0", ":65536", ":99999", ":x", ":", ":-1")
					.map((port) => text + port),
				fc.constantFrom("/", "?q", "#f", "\\", "%2e").map((s) => text + s),
			);
		});
		fc.assert(
			fc.property(bad, (header) => {
				assert.equal(security.isAllowedHost(header), false, header);
			}),
		);
	});

	it("isAllowedHost never accepts a host the URL oracle rejects", () => {
		const mutated = fc
			.tuple(
				fc.oneof(
					asciiString.map((s) => s.slice(0, 4)),
					fc.constantFrom("", "a.", "www.", "%6c", "-"),
				),
				allowedHostname,
				fc.oneof(
					asciiString.map((s) => s.slice(0, 4)),
					fc.constantFrom("", ".", "..", ".x", "x", "%2e", "-evil"),
				),
				portSuffix,
			)
			.map(([prefix, host, suffix, port]) => prefix + host + suffix + port);
		const fromUrl = fc.webUrl().map((url) => new URL(url).host);
		fc.assert(
			fc.property(
				fc.oneof(
					fc.string({ unit: "binary", maxLength: 24 }),
					mutated,
					fromUrl,
				),
				(host) => {
					if (security.isAllowedHost(host)) {
						assert.ok(oracleHost(host), JSON.stringify(host));
					}
				},
			),
		);
	});

	it("isAllowedHost matches the BlockList oracle on IPv4 literals", () => {
		const octet = fc.integer({ min: 0, max: 255 });
		const nearAllowed = fc
			.tuple(
				fc.constantFrom([127, 0, 0, 1], [10, 0, 0, 5], [192, 168, 1, 1]),
				fc.integer({ min: 0, max: 3 }),
				octet,
			)
			.map(([base, at, value]) => {
				const next: number[] = [...base];
				next[at] = value;
				return next.join(".");
			});
		fc.assert(
			fc.property(
				fc.oneof(fc.ipV4(), nearAllowed, fc.constantFrom("127.0.0.1")),
				portSuffix,
				(ip, port) => {
					assert.equal(
						security.isAllowedHost(ip + port),
						ALLOWED_IPS.check(ip, "ipv4"),
						ip + port,
					);
				},
			),
		);
	});

	it("isAllowedHost never accepts an IPv6 literal the BlockList oracle rejects", () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.ipV6(),
					fc.constantFrom("::1", "2001:db8::1", "2001:db8::2", "::2"),
				),
				portSuffix,
				fc.boolean(),
				(ip, port, bracketed) => {
					const header = bracketed ? `[${ip}]${port}` : ip + port;
					if (!security.isAllowedHost(header)) return;
					assert.ok(bracketed, `unbracketed IPv6 accepted: ${header}`);
					assert.ok(ALLOWED_IPS.check(ip, "ipv6"), header);
				},
			),
		);
		// Canonical spellings of the allow-listed addresses are accepted.
		fc.assert(
			fc.property(
				fc.constantFrom("[::1]", "[2001:db8::1]"),
				portSuffix,
				(host, port) => {
					assert.equal(security.isAllowedHost(host + port), true);
				},
			),
		);
	});

	it("validateOrigin rejects every origin whose host is not allow-listed", () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.webUrl({ validSchemes: ["http", "https"] }),
					fc.ipV4().map((ip) => `http://${ip}`),
					fc.ipV6().map((ip) => `https://[${ip}]:3000`),
				),
				(raw) => {
					const url = new URL(raw);
					fc.pre(!ALLOWED_HOSTNAME_SET.has(url.hostname));
					assert.equal(security.validateOrigin(url.origin), false, url.origin);
					assert.equal(security.validateOrigin(raw), false, raw);
				},
			),
		);
	});

	it("validateOrigin never accepts what the URL oracle rejects, and accepts case and port variants", () => {
		const origin = fc
			.tuple(
				fc.constantFrom("http://", "https://", "HTTP://", "ftp://", "//", ""),
				fc.oneof(
					allowedHostname,
					asciiString.map((s) => s.slice(0, 8)),
				),
				caseMask,
				fc.oneof(
					portSuffix,
					fc.constantFrom(":8443", ":08443", ":9443", ":", ":abc"),
				),
				fc.constantFrom("", "/", "/path", "?q", "#f"),
			)
			.map(
				([scheme, host, mask, port, tail]) =>
					scheme + applyCase(host, mask) + port + tail,
			);
		fc.assert(
			fc.property(origin, (value) => {
				if (security.validateOrigin(value)) {
					assert.ok(oracleOrigin(value), JSON.stringify(value));
				}
			}),
		);
		// Metamorphic: scheme and host case never change the verdict, and a
		// port-less allow-list entry accepts any port.
		fc.assert(
			fc.property(
				fc.constantFrom(
					"http://localhost",
					"https://localhost",
					"http://127.0.0.1",
					"http://example.test",
				),
				caseMask,
				fc.integer({ min: 1, max: 65535 }),
				(base, mask, port) => {
					assert.equal(
						security.validateOrigin(`${applyCase(base, mask)}:${port}`),
						true,
					);
				},
			),
		);
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 65535 }).filter((port) => port !== 8443),
				(port) => {
					assert.equal(
						security.validateOrigin(`https://example.test:${port}`),
						false,
					);
				},
			),
		);
		assert.equal(security.validateOrigin(undefined), true);
	});
});

// ---------------------------------------------------------------------------
// parseErrorResponse
// ---------------------------------------------------------------------------

const errorStatus = fc.integer({ min: 400, max: 599 });
const jsonField = fc.option(fc.jsonValue({ maxDepth: 2 }), {
	nil: undefined,
});
const errorFields = fc.record(
	{
		message: jsonField,
		slug: jsonField,
		code: jsonField,
		errorCode: jsonField,
		type: jsonField,
	},
	{ requiredKeys: [] },
);
const errorBody = fc.record(
	{
		status_code: jsonField,
		error: fc.option(fc.oneof(errorFields, fc.jsonValue({ maxDepth: 1 })), {
			nil: undefined,
		}),
		data: fc.option(fc.oneof(errorFields, fc.jsonValue({ maxDepth: 1 })), {
			nil: undefined,
		}),
		message: jsonField,
		slug: jsonField,
		code: jsonField,
		errorCode: jsonField,
		type: jsonField,
	},
	{ requiredKeys: [] },
);

function respond(status: number, body: string | Uint8Array): Response {
	return new Response(body as BodyInit, { status });
}

function assertContract(
	result: Awaited<ReturnType<typeof parseErrorResponse>>,
	context: string,
) {
	assert.equal(typeof result.message, "string", context);
	assert.ok(result.message.length > 0, `empty message: ${context}`);
	assert.ok(Number.isFinite(result.status_code), context);
	for (const key of ["slug", "code", "type"] as const) {
		const value = result[key];
		assert.ok(
			value === undefined || typeof value === "string",
			`${key} is ${typeof value}: ${context}`,
		);
	}
}

// The status the parser should report for a body as received on the wire: a
// finite top-level status_code in a JSON object wins, otherwise the HTTP status.
function expectedStatus(text: string, status: number): number {
	try {
		const parsed: unknown = JSON.parse(text);
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			!Array.isArray(parsed)
		) {
			const code = (parsed as Record<string, unknown>).status_code;
			if (typeof code === "number" && Number.isFinite(code)) return code;
		}
	} catch {
		// Not JSON: the HTTP status stands.
	}
	return status;
}

describe("parseErrorResponse (properties)", () => {
	it("never throws and always returns a typed, non-empty message for any text", async () => {
		await fc.assert(
			fc.asyncProperty(
				errorStatus,
				fc.string({ unit: "binary", maxLength: 64 }),
				async (status, text) => {
					const result = await parseErrorResponse(respond(status, text));
					assertContract(result, JSON.stringify(text));
					assert.equal(result.status_code, expectedStatus(text, status));
				},
			),
		);
	});

	it("never throws for arbitrary bytes or any JSON value", async () => {
		await fc.assert(
			fc.asyncProperty(
				errorStatus,
				fc.oneof(
					fc.uint8Array({ maxLength: 64 }),
					fc
						.jsonValue({ maxDepth: 3 })
						.map((value) => JSON.stringify(value) ?? "null"),
				),
				async (status, body) => {
					const result = await parseErrorResponse(respond(status, body));
					assertContract(result, String(body));
					const text =
						typeof body === "string" ? body : new TextDecoder().decode(body);
					assert.equal(result.status_code, expectedStatus(text, status));
				},
			),
		);
	});

	it("reads error-shaped bodies with arbitrary field types", async () => {
		await fc.assert(
			fc.asyncProperty(errorStatus, errorBody, async (status, body) => {
				const raw = JSON.stringify(body);
				const result = await parseErrorResponse(respond(status, raw));
				assertContract(result, raw);
				// Documented precedence: error, then data, then the top level.
				const record = (value: unknown): Record<string, unknown> =>
					typeof value === "object" && value !== null && !Array.isArray(value)
						? (value as Record<string, unknown>)
						: {};
				const scope = record(body.error ?? body.data ?? body);
				if (typeof scope.message === "string" && scope.message !== "") {
					assert.equal(result.message, scope.message, raw);
				}
				for (const key of ["slug", "type"] as const) {
					assert.equal(
						result[key],
						typeof scope[key] === "string" ? scope[key] : undefined,
						`${key}: ${raw}`,
					);
				}
				const code =
					typeof scope.errorCode === "string" ? scope.errorCode : scope.code;
				assert.equal(
					result.code,
					typeof code === "string" ? code : undefined,
					raw,
				);
				// Compare against what the parser receives: serialization turns
				// -0 into 0.
				assert.equal(result.status_code, expectedStatus(raw, status), raw);
			}),
		);
	});

	it("reports an over-limit body without throwing", async () => {
		await fc.assert(
			fc.asyncProperty(
				errorStatus,
				fc.integer({ min: 1, max: 64 }),
				fc.integer({ min: 1, max: 200 }),
				async (status, limit, extra) => {
					const body = JSON.stringify({ message: "x".repeat(limit + extra) });
					const result = await parseErrorResponse(respond(status, body), limit);
					assertContract(result, `limit ${limit}`);
					assert.match(result.message, /byte limit/);
					assert.equal(result.status_code, status);
				},
			),
		);
	});
});

// ---------------------------------------------------------------------------
// redactCredentials
// ---------------------------------------------------------------------------

const CREDENTIAL_WORDS = [
	"secret",
	"password",
	"passwd",
	"passphrase",
	"credential",
	"private_key",
	"api_key",
	"apiKey",
	"access_key",
	"authorization",
	"bearer",
	"cookie",
	"service_account_json",
	"token",
	"access_token",
	"refreshToken",
	"auth-token",
];
const BENIGN_KEYS = [
	"name",
	"id",
	"description",
	"url",
	"model",
	"enabled",
	"count",
	"max_tokens",
	"token_limit",
	"tokens",
	"secret_reference_id",
	"secretReferenceId",
];
const CUSTOM_HEADERS_KEYS = [
	"custom_headers",
	"customHeaders",
	"Custom-Headers",
	"CUSTOM_HEADERS",
];

const secretValue = fc.uuid().map((id) => `SECRET-${id}`);
const secretPayload: fc.Arbitrary<unknown> = fc.oneof(
	secretValue,
	fc.array(secretValue, { minLength: 1, maxLength: 3 }),
	secretValue.map((value) => ({ nested: [value, { deeper: value }] })),
);
const credentialKey = fc
	.tuple(
		fc.constantFrom(...CREDENTIAL_WORDS),
		fc.constantFrom("lower", "upper", "asis"),
		fc.constantFrom("", "x_", "my-", "client_"),
		fc.constantFrom("", "_value", "_1"),
	)
	.map(([word, casing, prefix, suffix]) => {
		const text = prefix + word + suffix;
		return casing === "lower"
			? text.toLowerCase()
			: casing === "upper"
				? text.toUpperCase()
				: text;
	});
const benignValue = fc.oneof(
	fc.integer(),
	fc.boolean(),
	fc.string({ unit: "grapheme-ascii", maxLength: 8 }).map((s) => `plain-${s}`),
);
const benignRecord = fc.dictionary(
	fc.constantFrom(...BENIGN_KEYS),
	benignValue,
	{ noNullPrototype: true },
);
const customHeaders = fc
	.tuple(
		fc.constantFrom(...CUSTOM_HEADERS_KEYS),
		fc.dictionary(
			fc.constantFrom("x-trace", "content-type", "x-foo"),
			secretPayload,
			{ minKeys: 1, noNullPrototype: true },
		),
	)
	.map(([key, headers]) => ({ [key]: headers }));
const credentialRecord = fc
	.tuple(
		benignRecord,
		fc.array(fc.tuple(credentialKey, secretPayload), {
			minLength: 1,
			maxLength: 4,
		}),
		fc.option(customHeaders, { nil: {} }),
	)
	.map(([plain, creds, headers]) => ({
		...plain,
		...Object.fromEntries(creds),
		...headers,
	}));
const wrapped = fc
	.tuple(credentialRecord, fc.integer({ min: 0, max: 3 }), benignRecord)
	.map(([leaf, shape, plain]): unknown => {
		switch (shape) {
			case 1:
				return { ...plain, outer: leaf };
			case 2:
				return [plain, leaf, 1];
			case 3:
				return { a: { b: [leaf, plain] } };
			default:
				return leaf;
		}
	});

function secretsIn(value: unknown): string[] {
	return JSON.stringify(value).match(/SECRET-[0-9a-f-]{36}/g) ?? [];
}

describe("redactCredentials (properties)", () => {
	it("leaves no generated secret in the output", () => {
		fc.assert(
			fc.property(wrapped, (input) => {
				const secrets = secretsIn(input);
				const out = JSON.stringify(redactCredentials(input));
				for (const secret of secrets) {
					assert.ok(!out.includes(secret), `${secret} survived in ${out}`);
				}
			}),
		);
	});

	it("covers each credential key shape on its own", () => {
		fc.assert(
			fc.property(credentialKey, secretPayload, (key, payload) => {
				const out = redactCredentials({ [key]: payload, keep: 1 });
				assert.deepEqual(out, { [key]: "[REDACTED]", keep: 1 }, key);
			}),
		);
	});

	it("is idempotent and does not mutate its input", () => {
		fc.assert(
			fc.property(wrapped, (input) => {
				const before = structuredClone(input);
				const once = redactCredentials(input);
				assert.deepEqual(input, before);
				assert.deepEqual(redactCredentials(once), once);
			}),
		);
	});

	it("preserves values under keys that do not name a credential", () => {
		fc.assert(
			fc.property(
				fc.array(benignRecord, { maxLength: 3 }),
				benignRecord,
				(list, record) => {
					const input = { ...record, list, nested: { ...record, list } };
					assert.deepEqual(redactCredentials(input), input);
				},
			),
		);
	});

	it("keeps the shape of the input", () => {
		fc.assert(
			fc.property(wrapped, (input) => {
				// Redaction only replaces values: keys and array lengths survive at
				// every depth, and each output value is the input value or the marker.
				const compare = (out: unknown, orig: unknown): void => {
					if (out === "[REDACTED]") return;
					if (Array.isArray(orig)) {
						assert.ok(Array.isArray(out));
						assert.equal(out.length, orig.length);
						orig.forEach((item, i) => {
							compare(out[i], item);
						});
					} else if (orig && typeof orig === "object") {
						assert.ok(out && typeof out === "object" && !Array.isArray(out));
						assert.deepEqual(Object.keys(out).sort(), Object.keys(orig).sort());
						for (const [k, item] of Object.entries(orig)) {
							compare((out as Record<string, unknown>)[k], item);
						}
					} else {
						assert.equal(out, orig);
					}
				};
				compare(redactCredentials(input), input);
			}),
		);
	});
});

describe("redactCredentials (key guards)", () => {
	it("keeps a token key that is followed by a setting or locator word", () => {
		for (const word of [
			"limit",
			"count",
			"budget",
			"endpoint",
			"url",
			"uri",
			"type",
			"id",
		]) {
			for (const key of [`token_${word}`, `token-${word}`, `TOKEN_${word}`]) {
				assert.deepEqual(redactCredentials({ [key]: 7 }), { [key]: 7 }, key);
			}
		}
		assert.deepEqual(redactCredentials({ tokenUrl: "u", tokenId: "i" }), {
			tokenUrl: "u",
			tokenId: "i",
		});
	});

	it("keeps a singular token key that follows a max or min word", () => {
		for (const key of [
			"max_token",
			"min_token",
			"maxToken",
			"minToken",
			"min-token",
			"MAXToken",
			"MINToken",
			"max.token",
		]) {
			assert.deepEqual(redactCredentials({ [key]: 5 }), { [key]: 5 }, key);
		}
	});

	it("masks a token key when max or min only comes after it", () => {
		assert.deepEqual(redactCredentials({ token_max: "S", token_min: "S" }), {
			token_max: "[REDACTED]",
			token_min: "[REDACTED]",
		});
	});

	it("splits repeated separators so a qualifier still follows the token", () => {
		assert.deepEqual(
			redactCredentials({ token__limit: 1, "token--count": 2 }),
			{ token__limit: 1, "token--count": 2 },
		);
	});

	it("masks short joined and prefixed token spellings", () => {
		assert.deepEqual(
			redactCredentials({
				xtoken: "S",
				mytoken: "S",
				accesstoken: "S",
				tokenizer: "plain",
			}),
			{
				xtoken: "[REDACTED]",
				mytoken: "[REDACTED]",
				accesstoken: "[REDACTED]",
				tokenizer: "plain",
			},
		);
	});

	it("masks credential keys spelled with spaces or dots", () => {
		assert.deepEqual(
			redactCredentials({
				"api key": "S",
				"access.key": "S",
				"private key": "S",
				"auth.token": "S",
			}),
			{
				"api key": "[REDACTED]",
				"access.key": "[REDACTED]",
				"private key": "[REDACTED]",
				"auth.token": "[REDACTED]",
			},
		);
	});

	it("masks every leaf under custom_headers, including nulls, and keeps shape", () => {
		assert.deepEqual(
			redactCredentials({
				custom_headers: {
					a: null,
					b: [null, 0, "S", { c: undefined, d: false }],
					e: { f: 1 },
				},
			}),
			{
				custom_headers: {
					a: "[REDACTED]",
					b: [
						"[REDACTED]",
						"[REDACTED]",
						"[REDACTED]",
						{ c: "[REDACTED]", d: "[REDACTED]" },
					],
					e: { f: "[REDACTED]" },
				},
			},
		);
	});

	it("masks custom headers spelled with a dot separator", () => {
		assert.deepEqual(
			redactCredentials({
				"custom.headers": { "x-api-key": "secret", "x-trace": "S" },
			}),
			{
				"custom.headers": {
					"x-api-key": "[REDACTED]",
					"x-trace": "[REDACTED]",
				},
			},
		);
	});

	it("masks custom headers spelled with a space and leaves absent ones alone", () => {
		assert.deepEqual(
			redactCredentials({ "custom headers": { "x-trace": "S" } }),
			{ "custom headers": { "x-trace": "[REDACTED]" } },
		);
		const out = redactCredentials({
			custom_headers: null,
			customHeaders: undefined,
		}) as Record<string, unknown>;
		assert.equal(out.custom_headers, null);
		assert.ok("customHeaders" in out);
		assert.equal(out.customHeaders, undefined);
	});
});

// Tool name filters: PORTKEY_TOOLS, PORTKEY_TOOLS_EXCLUDE and PORTKEY_READ_ONLY.
// The references below are written from the documented behavior, not from the
// implementation. The registered-tool oracle is a full catalog listing taken
// once, with each tool's resolved readOnlyHint and its domain. Registration is
// still fast here, so every property uses the file's global numRuns.
const FILTER_ENV_VARS = [
	"PORTKEY_TOOLS",
	"PORTKEY_TOOLS_EXCLUDE",
	"PORTKEY_READ_ONLY",
	"PORTKEY_TOOL_DOMAINS",
	"MCP_TOOL_DOMAINS",
] as const;

type FilterEnv = Partial<Record<(typeof FILTER_ENV_VARS)[number], string>>;

function setFilterEnv(values: FilterEnv): void {
	for (const name of FILTER_ENV_VARS) {
		const value = values[name];
		if (value === undefined) {
			delete process.env[name];
		} else {
			process.env[name] = value;
		}
	}
}

// Independent reference: split on ",", trim, drop empties, dedupe in order.
function referenceNameList(raw: string): string[] | undefined {
	const names = raw
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry.length > 0);
	const unique = names.filter((name, i) => names.indexOf(name) === i);
	return unique.length > 0 ? unique : undefined;
}

function registerOnStub(options: RegisterAllToolsOptions = {}): {
	hints: Map<string, unknown>;
	count: number;
} {
	const hints = new Map<string, unknown>();
	const stub = {
		registerTool: (
			name: string,
			config: { annotations?: { readOnlyHint?: unknown } },
		) => {
			hints.set(name, config.annotations?.readOnlyHint);
			return undefined;
		},
	} as unknown as McpServer;
	const count = registerAllTools(stub, {} as PortkeyService, options);
	return { hints, count };
}

const whitespacePad = fc
	.array(fc.constantFrom(" ", "\t", "\n", "\r", "  "), { maxLength: 3 })
	.map((parts) => parts.join(""));
const noListSeparators = (value: string): boolean => !/[,;]/.test(value);

// Raw list text from entries, each wrapped in whitespace and joined with commas.
function rawListOf(entry: fc.Arbitrary<string>): fc.Arbitrary<string> {
	return fc
		.array(fc.tuple(whitespacePad, entry, whitespacePad), { maxLength: 10 })
		.map((parts) => parts.map(([lead, name, tail]) => lead + name + tail))
		.map((parts) => parts.join(","));
}

describe("tool name filters (properties)", () => {
	const savedEnv: FilterEnv = {};
	// name -> resolved readOnlyHint and domain, from one unfiltered listing.
	const catalog = new Map<string, { readOnly: boolean; domain: ToolDomain }>();
	let pool: string[] = [];

	before(() => {
		for (const name of FILTER_ENV_VARS) {
			savedEnv[name] = process.env[name];
		}
		setFilterEnv({});

		const full = registerOnStub();
		assert.equal(full.count, full.hints.size);
		for (const domain of TOOL_DOMAIN_NAMES) {
			for (const name of registerOnStub({ domains: [domain] }).hints.keys()) {
				assert.ok(!catalog.has(name), `${name} registered by two domains`);
				catalog.set(name, {
					readOnly: full.hints.get(name) === true,
					domain,
				});
			}
		}
		assert.equal(catalog.size, full.hints.size);
		assert.ok(catalog.size > 100);
		// A fixed spread over the sorted catalog: reads and writes, many domains.
		pool = [...catalog.keys()].sort().filter((_, i) => i % 4 === 0);
		assert.ok(pool.some((name) => catalog.get(name)?.readOnly));
		assert.ok(pool.some((name) => !catalog.get(name)?.readOnly));
	});

	after(() => {
		setFilterEnv(savedEnv);
	});

	it("resolves an explicit environment without reading or changing the process environment", () => {
		setFilterEnv({
			PORTKEY_TOOLS: "list_configs",
			PORTKEY_TOOLS_EXCLUDE: "get_log",
		});

		assert.deepEqual(resolveToolNameFilter({ PORTKEY_TOOLS: "get_prompt" }), {
			allowTools: ["get_prompt"],
		});
		assert.deepEqual(resolveToolNameFilter(), {
			allowTools: ["list_configs"],
			excludeTools: ["get_log"],
		});
	});

	it("parses tool name lists like split, trim, drop empties, dedupe", () => {
		const entry = fc.oneof(
			fc.constantFrom("get_log", "list_configs", "x", "A", "a"),
			fc.string({ maxLength: 10 }).filter(noListSeparators),
			fc.constant(""),
		);
		fc.assert(
			fc.property(rawListOf(entry), (raw) => {
				const expected = referenceNameList(raw);
				assert.deepEqual(parseToolAllowlist(raw), expected);
				assert.deepEqual(parseToolExcludelist(raw), expected);
			}),
		);
	});

	it("treats unset, blank and separator-only input as off", () => {
		setFilterEnv({});
		assert.equal(parseToolAllowlist(undefined), undefined);
		assert.equal(parseToolExcludelist(undefined), undefined);
		const blank = fc
			.array(fc.constantFrom(" ", "\t", "\n", "\r", ","), { maxLength: 12 })
			.map((parts) => parts.join(""));
		fc.assert(
			fc.property(blank, (raw) => {
				assert.equal(parseToolAllowlist(raw), undefined);
				assert.equal(parseToolExcludelist(raw), undefined);
			}),
		);
	});

	it("keeps names case-sensitive", () => {
		fc.assert(
			fc.property(
				fc.constantFrom("get_log", "List_Configs", "x"),
				whitespacePad,
				(name, pad) => {
					const raw = `${pad}${name},${name.toUpperCase()}${pad}`;
					const expected = [...new Set([name, name.toUpperCase()])];
					assert.deepEqual(parseToolAllowlist(raw), expected);
				},
			),
		);
	});

	it("throws on unknown names, and only for exactly those names", () => {
		const real = fc.constantFrom(...pool);
		const caseChanged = fc
			.oneof(
				real.map((name) => name.toUpperCase()),
				real.map((name) => name[0]?.toUpperCase() + name.slice(1)),
			)
			.filter((name) => !catalog.has(name));
		const entry = fc.oneof(
			{ weight: 4, arbitrary: real },
			{
				weight: 2,
				arbitrary: fc
					.string({ minLength: 1, maxLength: 12 })
					.filter(noListSeparators),
			},
			{ weight: 1, arbitrary: caseChanged },
			{ weight: 1, arbitrary: fc.constant("") },
		);
		const lists = fc.record({
			allow: fc.option(rawListOf(entry), { nil: undefined }),
			exclude: fc.option(rawListOf(entry), { nil: undefined }),
		});
		let threw = 0;
		let passed = 0;
		fc.assert(
			fc.property(lists, ({ allow, exclude }) => {
				setFilterEnv({
					PORTKEY_TOOLS: allow,
					PORTKEY_TOOLS_EXCLUDE: exclude,
				});
				const allowNames = referenceNameList(allow ?? "");
				const excludeNames = referenceNameList(exclude ?? "");
				const unknown = {
					PORTKEY_TOOLS: (allowNames ?? []).filter((n) => !catalog.has(n)),
					PORTKEY_TOOLS_EXCLUDE: (excludeNames ?? []).filter(
						(n) => !catalog.has(n),
					),
				};
				if (
					unknown.PORTKEY_TOOLS.length === 0 &&
					unknown.PORTKEY_TOOLS_EXCLUDE.length === 0
				) {
					passed += 1;
					assert.deepEqual(resolveToolNameFilter(), {
						...(allowNames ? { allowTools: allowNames } : {}),
						...(excludeNames ? { excludeTools: excludeNames } : {}),
					});
					return;
				}
				threw += 1;
				let message = "";
				try {
					resolveToolNameFilter();
				} catch (error) {
					message = error instanceof Error ? error.message : String(error);
				}
				const match =
					/^Unknown tool names in (.*)\. Names must match a tool exactly$/s.exec(
						message,
					);
				assert.ok(match, `expected an unknown-names error, got: ${message}`);
				const listed: Record<string, string[]> = {};
				for (const segment of (match[1] ?? "").split("; ")) {
					const parts = /^(PORTKEY_TOOLS|PORTKEY_TOOLS_EXCLUDE): (.*)$/s.exec(
						segment,
					);
					assert.ok(parts, `unparsable segment: ${segment}`);
					listed[parts[1] ?? ""] = (parts[2] ?? "").split(", ");
				}
				const expected: Record<string, string[]> = {};
				for (const [envName, names] of Object.entries(unknown)) {
					if (names.length > 0) {
						expected[envName] = names;
					}
				}
				assert.deepEqual(listed, expected);
			}),
		);
		assert.ok(threw > 0 && passed > 0, `threw ${threw}, passed ${passed}`);
	});

	it("registers domain, allow, exclude and read-only as an intersection", () => {
		const names = (max: number) =>
			fc.option(
				fc.uniqueArray(fc.constantFrom(...pool), {
					minLength: 1,
					maxLength: max,
				}),
				{ nil: undefined },
			);
		const scenario = fc.record({
			domains: fc.subarray([...TOOL_DOMAIN_NAMES], { minLength: 1 }),
			allow: names(24),
			exclude: names(12),
			readOnly: fc.boolean(),
		});
		let empty = 0;
		let nonEmpty = 0;
		let readOnlyDropped = 0;
		fc.assert(
			fc.property(scenario, ({ domains, allow, exclude, readOnly }) => {
				const expected = new Set<string>();
				for (const [name, info] of catalog) {
					if (
						domains.includes(info.domain) &&
						(!allow || allow.includes(name)) &&
						!exclude?.includes(name) &&
						(!readOnly || info.readOnly)
					) {
						expected.add(name);
					}
				}
				if (readOnly) {
					const withoutReadOnly = [...catalog].filter(
						([name, info]) =>
							domains.includes(info.domain) &&
							(!allow || allow.includes(name)) &&
							!exclude?.includes(name) &&
							!info.readOnly,
					);
					readOnlyDropped += withoutReadOnly.length > 0 ? 1 : 0;
				}
				if (expected.size === 0) {
					empty += 1;
				} else {
					nonEmpty += 1;
				}

				const { hints, count } = registerOnStub({
					domains,
					allowTools: allow,
					excludeTools: exclude,
					readOnly,
				});
				assert.deepEqual([...hints.keys()].sort(), [...expected].sort());
				assert.equal(count, expected.size);
				for (const name of hints.keys()) {
					assert.ok(!exclude?.includes(name), `${name} is excluded`);
					assert.ok(!allow || allow.includes(name), `${name} not allowed`);
					assert.ok(
						!readOnly || catalog.get(name)?.readOnly,
						`${name} is a write tool in read-only mode`,
					);
				}

				// Server-wide config path: the same scenario through the env vars.
				setFilterEnv({
					PORTKEY_TOOL_DOMAINS: domains.join(","),
					PORTKEY_READ_ONLY: readOnly ? "true" : "false",
					PORTKEY_TOOLS: allow?.join(", "),
					PORTKEY_TOOLS_EXCLUDE: exclude?.join(" , "),
				});
				const info = mock.method(Logger, "info", () => {});
				try {
					if (expected.size === 0 && (allow || exclude)) {
						assert.throws(() => logToolFilter(), /leave no tools registered/);
					} else {
						assert.doesNotThrow(() => logToolFilter());
					}
				} finally {
					info.mock.restore();
				}
			}),
		);
		assert.ok(
			empty > 0 && nonEmpty > 0,
			`empty ${empty}, nonEmpty ${nonEmpty}`,
		);
		assert.ok(readOnlyDropped > 0, "read-only never dropped a listed tool");
	});

	it("parses PORTKEY_READ_ONLY as true/1, false/0/empty, else throws", () => {
		setFilterEnv({});
		assert.equal(parseReadOnlyMode(undefined), false);
		const nearMiss = fc.constantFrom(
			"tru",
			"truee",
			"yes",
			"y",
			"no",
			"on",
			"off",
			"01",
			"00",
			"1.0",
			"0.0",
			"-1",
			"2",
			"t",
			"f",
			"fals",
			"true false",
			"1 0",
			"null",
			"undefined",
		);
		const token = fc.constantFrom("true", "false", "1", "0", "");
		const input = fc.oneof(
			fc.string({ maxLength: 12 }),
			fc.string({ unit: "binary", maxLength: 12 }),
			nearMiss,
			fc
				.tuple(whitespacePad, nearMiss, whitespacePad, caseMask)
				.map(([lead, text, tail, mask]) => lead + applyCase(text, mask) + tail),
			fc
				.tuple(whitespacePad, token, whitespacePad, caseMask)
				.map(([lead, text, tail, mask]) => lead + applyCase(text, mask) + tail),
		);
		fc.assert(
			fc.property(input, (raw) => {
				const normalized = raw.trim().toLowerCase();
				if (normalized === "true" || normalized === "1") {
					assert.equal(parseReadOnlyMode(raw), true);
				} else if (["false", "0", ""].includes(normalized)) {
					assert.equal(parseReadOnlyMode(raw), false);
				} else {
					assert.throws(
						() => parseReadOnlyMode(raw),
						/Invalid PORTKEY_READ_ONLY value/,
					);
				}
			}),
		);
	});
});
