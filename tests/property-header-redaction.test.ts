import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import fc from "fast-check";
import {
	isCredentialHeaderName,
	redactAuditRequestHeaders,
	redactCredentialHeaders,
	redactLogHeaders,
} from "../src/lib/credential-redaction.js";
import { AuditService } from "../src/services/audit.service.js";
import { LoggingService } from "../src/services/logging.service.js";
import { registerAuditTools } from "../src/tools/audit.tools.js";
import { registerLoggingTools } from "../src/tools/logging.tools.js";
import { registerToolCallbacks } from "./helpers/tool-registry.js";

// Property-based tests for credential-header masking in get_log and
// list_audit_logs. The example tests in credential-headers.test.ts and
// response-limits.test.ts pin hand-picked headers. These generate header
// collections in every supported shape (map, JSON string, [name, value] pairs,
// {name, value} and {key, value} objects), with random case and -/_ spelling of
// credential names, plant a unique secret under each credential header, and
// assert that no secret survives in either channel of the tool result while
// everything else stays as it was.
//
// The seed is fixed so CI is deterministic. A failing property prints the seed,
// the shrunk counterexample and its path. Replay it with
// `fc.assert(prop, { seed, path })`.

const SEED = 0x4c07_e9b2;
const NUM_RUNS = 200;
fc.configureGlobal({ seed: SEED, numRuns: NUM_RUNS });

const MASK = "[REDACTED]";
const BASE_URL = "https://api.example.com/v1";

type ToolResult = {
	content: Array<{ text: string }>;
	structuredContent?: Record<string, unknown>;
};
type ToolCallback = (params: unknown) => Promise<ToolResult>;

// ---------------------------------------------------------------------------
// Header names
// ---------------------------------------------------------------------------

const CREDENTIAL_NAMES: ReadonlyArray<readonly string[]> = [
	["authorization"],
	["proxy", "authorization"],
	["cookie"],
	["set", "cookie"],
	["apikey"],
	["api", "key"],
	["x", "api", "key"],
	["x", "portkey", "api", "key"],
	["x", "portkey", "virtual", "key"],
	["x", "portkey", "aws", "secret", "access", "key"],
	["ocp", "apim", "subscription", "key"],
	["x", "auth", "key"],
	["x", "functions", "key"],
	["x", "goog", "api", "key"],
	["x", "ms", "blob", "key"],
	["x", "access", "key"],
	["x", "auth", "token"],
	["x", "amz", "security", "token"],
	["x", "hub", "signature", "256"],
	["x", "amz", "signature"],
	["x", "session", "id"],
	["mcp", "session", "id"],
	["x", "client", "secret"],
	["x", "password"],
	["x", "bearer"],
];

const PLAIN_NAMES: ReadonlyArray<readonly string[]> = [
	["content", "type"],
	["content", "length"],
	["accept"],
	["accept", "encoding"],
	["user", "agent"],
	["etag"],
	["retry", "after"],
	["x", "request", "id"],
	["x", "forwarded", "for"],
	["x", "portkey", "trace", "id"],
	["x", "portkey", "span", "id"],
	["x", "portkey", "provider"],
	["x", "portkey", "metadata"],
	["x", "idempotency", "key"],
	["idempotency", "key"],
	["x", "cache", "key"],
	["x", "partition", "key"],
	["x", "sort", "key"],
	["x", "routing", "key"],
	["x", "shard", "key"],
	["x", "key", "id"],
	["x", "token", "count"],
	["x", "max", "tokens"],
	["x", "ratelimit", "remaining", "tokens"],
];

interface Spelling {
	/** One entry per gap between words: true spells `_`, false spells `-`. */
	underscores: boolean[];
	/** Upper-cases the nth letter when the entry is true, cycling. */
	upper: boolean[];
}

const spellingArb: fc.Arbitrary<Spelling> = fc.record({
	underscores: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
	upper: fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
});

function spell(words: readonly string[], spelling: Spelling): string {
	let letter = 0;
	return words
		.map((word, index) => {
			const cased = [...word]
				.map((char) => {
					const upper = spelling.upper[letter % spelling.upper.length];
					letter += 1;
					return upper ? char.toUpperCase() : char;
				})
				.join("");
			if (index === 0) return cased;
			const underscore = spelling.underscores[(index - 1) % 8];
			return `${underscore ? "_" : "-"}${cased}`;
		})
		.join("");
}

// ---------------------------------------------------------------------------
// Header plans: what to generate, built into concrete input and expected
// output with fresh secrets so shrinking stays pure.
// ---------------------------------------------------------------------------

type HeaderKind = "credential" | "plain" | "configInline" | "configId";

interface ConfigPlan {
	mode: "single" | "fallback" | "loadbalance";
	targets: Array<{
		provider: string;
		model: string;
		withHeaders: boolean;
		nested: boolean;
	}>;
	indent: 0 | 2;
	asObject: boolean;
}

interface HeaderPlan {
	kind: HeaderKind;
	pick: number;
	spelling: Spelling;
	value: unknown;
	secretForm: "bare" | "bearer" | "list";
	config: ConfigPlan;
	configId: string;
}

const plainValueArb: fc.Arbitrary<unknown> = fc.oneof(
	fc.string({ maxLength: 20 }),
	fc.constantFrom("application/json", "*/*", "gzip, br"),
	fc.integer(),
	fc.boolean(),
	fc.constant(null),
	fc.array(fc.string({ maxLength: 8 }), { maxLength: 3 }),
);

const configPlanArb: fc.Arbitrary<ConfigPlan> = fc.record({
	mode: fc.constantFrom("single", "fallback", "loadbalance"),
	targets: fc.array(
		fc.record({
			provider: fc.constantFrom("openai", "anthropic", "azure-openai"),
			model: fc.string({ maxLength: 8 }),
			withHeaders: fc.boolean(),
			nested: fc.boolean(),
		}),
		{ minLength: 1, maxLength: 3 },
	),
	indent: fc.constantFrom(0, 2),
	asObject: fc.boolean(),
});

const headerPlanArb: fc.Arbitrary<HeaderPlan> = fc.record({
	kind: fc.constantFrom<HeaderKind>(
		"credential",
		"credential",
		"credential",
		"plain",
		"plain",
		"plain",
		"configInline",
		"configId",
	),
	pick: fc.nat(1000),
	spelling: spellingArb,
	value: plainValueArb,
	secretForm: fc.constantFrom("bare", "bearer", "list"),
	config: configPlanArb,
	configId: fc.stringMatching(/^[a-z0-9]{3,10}$/),
});

interface Ctx {
	next: number;
	secrets: string[];
}

function newCtx(): Ctx {
	return { next: 0, secrets: [] };
}

function secret(ctx: Ctx): string {
	const value = `SECRETVAL_${ctx.next}_X`;
	ctx.next += 1;
	ctx.secrets.push(value);
	return value;
}

function buildConfig(
	plan: ConfigPlan,
	ctx: Ctx,
): { input: Record<string, unknown>; expected: Record<string, unknown> } {
	const targets = plan.targets.map((target, index) => {
		const base = {
			provider: target.provider,
			override_params: { model: target.model, temperature: 0.2 },
		};
		const input: Record<string, unknown> = {
			...base,
			api_key: secret(ctx),
		};
		const expected: Record<string, unknown> = { ...base, api_key: MASK };
		if (target.withHeaders) {
			input.custom_headers = { "x-upstream": secret(ctx) };
			expected.custom_headers = { "x-upstream": MASK };
		}
		if (target.nested) {
			input.targets = [{ virtual_key: `vk-${index}`, api_key: secret(ctx) }];
			expected.targets = [{ virtual_key: `vk-${index}`, api_key: MASK }];
		}
		return { input, expected };
	});
	const shared = { strategy: { mode: plan.mode }, retry: { attempts: 2 } };
	return {
		input: { ...shared, targets: targets.map((target) => target.input) },
		expected: { ...shared, targets: targets.map((target) => target.expected) },
	};
}

interface BuiltHeader {
	kind: HeaderKind;
	name: string;
	value: unknown;
	expectedValue: unknown;
}

function buildHeader(plan: HeaderPlan, ctx: Ctx): BuiltHeader {
	switch (plan.kind) {
		case "credential": {
			const words = CREDENTIAL_NAMES[plan.pick % CREDENTIAL_NAMES.length];
			const name = spell(words ?? [], plan.spelling);
			const first = secret(ctx);
			const value =
				plan.secretForm === "bare"
					? first
					: plan.secretForm === "bearer"
						? `Bearer ${first}`
						: [first, `session=${secret(ctx)}`];
			return { kind: plan.kind, name, value, expectedValue: MASK };
		}
		case "plain": {
			const words = PLAIN_NAMES[plan.pick % PLAIN_NAMES.length];
			const name = spell(words ?? [], plan.spelling);
			return {
				kind: plan.kind,
				name,
				value: plan.value,
				expectedValue: plan.value,
			};
		}
		case "configId": {
			const name = spell(["x", "portkey", "config"], plan.spelling);
			const id = `pc-${plan.configId}`;
			return { kind: plan.kind, name, value: id, expectedValue: id };
		}
		case "configInline": {
			const name = spell(["x", "portkey", "config"], plan.spelling);
			const config = buildConfig(plan.config, ctx);
			return {
				kind: plan.kind,
				name,
				value: plan.config.asObject
					? config.input
					: JSON.stringify(config.input, null, plan.config.indent),
				expectedValue: plan.config.asObject
					? config.expected
					: JSON.stringify(config.expected),
			};
		}
	}
}

// ---------------------------------------------------------------------------
// Collections: one header collection in one of the supported shapes
// ---------------------------------------------------------------------------

type Base = "map" | "pairs" | "nameValue" | "keyValue";

interface CollectionPlan {
	base: Base;
	json: boolean;
	indent: 0 | 2;
	headers: HeaderPlan[];
}

const collectionPlanArb: fc.Arbitrary<CollectionPlan> = fc.record({
	base: fc.constantFrom<Base>("map", "pairs", "nameValue", "keyValue"),
	json: fc.boolean(),
	indent: fc.constantFrom(0, 2),
	headers: fc.array(headerPlanArb, { maxLength: 6 }),
});

function structureOf(
	base: Base,
	entries: readonly BuiltHeader[],
	pick: (entry: BuiltHeader) => unknown,
): unknown {
	switch (base) {
		case "map":
			return Object.fromEntries(
				entries.map((entry) => [entry.name, pick(entry)]),
			);
		case "pairs":
			return entries.map((entry) => [entry.name, pick(entry)]);
		case "nameValue":
			return entries.map((entry) => ({ name: entry.name, value: pick(entry) }));
		case "keyValue":
			return entries.map((entry) => ({ key: entry.name, value: pick(entry) }));
	}
}

interface BuiltCollection {
	plan: CollectionPlan;
	entries: BuiltHeader[];
	input: unknown;
	expected: unknown;
	/** True when something in the collection has to change. */
	changed: boolean;
}

function buildCollection(plan: CollectionPlan, ctx: Ctx): BuiltCollection {
	const seen = new Set<string>();
	const entries: BuiltHeader[] = [];
	for (const headerPlan of plan.headers) {
		const built = buildHeader(headerPlan, ctx);
		if (seen.has(built.name)) continue;
		seen.add(built.name);
		entries.push(built);
	}
	const changed = entries.some(
		(entry) => entry.kind === "credential" || entry.kind === "configInline",
	);
	const raw = structureOf(plan.base, entries, (entry) => entry.value);
	const masked = structureOf(
		plan.base,
		entries,
		(entry) => entry.expectedValue,
	);
	if (!plan.json) {
		return { plan, entries, input: raw, expected: masked, changed };
	}
	const input = JSON.stringify(raw, null, plan.indent);
	return {
		plan,
		entries,
		input,
		// A JSON string comes back byte for byte when there was nothing to mask,
		// and compact when something was.
		expected: changed ? JSON.stringify(masked) : input,
		changed,
	};
}

/** Normalises any supported shape to its [name, value] entries. */
function entriesOf(out: unknown, base: Base): Array<[string, unknown]> {
	const value = typeof out === "string" ? JSON.parse(out) : out;
	switch (base) {
		case "map":
			return Object.entries(value as Record<string, unknown>);
		case "pairs":
			return (value as unknown[][]).map((pair) => [pair[0] as string, pair[1]]);
		case "nameValue":
			return (value as Array<{ name: string; value: unknown }>).map((item) => [
				item.name,
				item.value,
			]);
		case "keyValue":
			return (value as Array<{ key: string; value: unknown }>).map((item) => [
				item.key,
				item.value,
			]);
	}
}

// ---------------------------------------------------------------------------
// Logs and audit records
// ---------------------------------------------------------------------------

/** Survives a JSON round trip, so -0 and the like never fail a comparison. */
function wire<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function isJson(text: string): boolean {
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
}

const bodyArb: fc.Arbitrary<unknown> = fc.oneof(
	fc.record({
		model: fc.string({ maxLength: 12 }),
		temperature: fc.double({ noNaN: true, noDefaultInfinity: true }),
		messages: fc.array(
			fc.record({
				role: fc.constantFrom("user", "assistant"),
				content: fc.string({ maxLength: 20 }),
			}),
			{ maxLength: 2 },
		),
		// Look-alikes: a body is never masked, whatever it holds.
		headers: fc.constant({
			Authorization: "BODYDECOY-AUTH",
			"x-api-key": "BODYDECOY-KEY",
		}),
		api_key: fc.constant("BODYDECOY-APIKEY"),
		custom_headers: fc.constant({ "x-upstream": "BODYDECOY-CH" }),
	}),
	fc.string({ maxLength: 20 }),
	fc.constant(null),
);

const CARRIERS = [
	"request",
	"response",
	"finalUntransformedRequest",
	"originalResponse",
	"transformedRequest",
] as const;

interface CarrierPlan {
	url: string;
	status: number;
	headers: CollectionPlan | null;
	portkeyHeaders: CollectionPlan | null;
	body: unknown;
}

const carrierPlanArb: fc.Arbitrary<CarrierPlan | null> = fc.option(
	fc.record({
		url: fc.string({ maxLength: 20 }),
		status: fc.integer({ min: 100, max: 599 }),
		headers: fc.option(collectionPlanArb, { nil: null }),
		portkeyHeaders: fc.option(collectionPlanArb, { nil: null }),
		body: bodyArb,
	}),
	{ nil: null },
);

interface LogPlan {
	carriers: Array<CarrierPlan | null>;
	extra: CollectionPlan;
	note: string;
	includeBodies: boolean;
}

const logPlanArb: fc.Arbitrary<LogPlan> = fc.record({
	carriers: fc.array(carrierPlanArb, { minLength: 5, maxLength: 5 }),
	extra: collectionPlanArb,
	note: fc.string({ maxLength: 12 }),
	includeBodies: fc.boolean(),
});

interface BuiltLog {
	input: Record<string, unknown>;
	expected: Record<string, unknown>;
	collections: BuiltCollection[];
}

function buildLog(plan: LogPlan, ctx: Ctx): BuiltLog {
	const input: Record<string, unknown> = { _id: "log-1" };
	const expected: Record<string, unknown> = { _id: "log-1" };
	const collections: BuiltCollection[] = [];
	CARRIERS.forEach((name, index) => {
		const carrier = plan.carriers[index];
		if (!carrier) return;
		const inputCarrier: Record<string, unknown> = {
			url: carrier.url,
			status: carrier.status,
		};
		const expectedCarrier: Record<string, unknown> = { ...inputCarrier };
		for (const key of ["headers", "portkeyHeaders"] as const) {
			const collectionPlan = carrier[key];
			if (!collectionPlan) continue;
			const built = buildCollection(collectionPlan, ctx);
			collections.push(built);
			inputCarrier[key] = built.input;
			expectedCarrier[key] = built.expected;
		}
		inputCarrier.body = carrier.body;
		expectedCarrier.body = plan.includeBodies
			? carrier.body
			: {
					omitted: true,
					bytes: Buffer.byteLength(JSON.stringify(wire(carrier.body))),
				};
		input[name] = inputCarrier;
		expected[name] = expectedCarrier;
	});
	const extra = buildCollection(plan.extra, ctx);
	collections.push(extra);
	input.extra_field = { note: plan.note, headers: extra.input };
	expected.extra_field = { note: plan.note, headers: extra.expected };
	input.metrics = { ai_model: "gpt-4o", trace_id: "trace-1" };
	expected.metrics = { ai_model: "gpt-4o", trace_id: "trace-1" };
	return { input, expected, collections };
}

interface AuditPlan {
	records: Array<{
		headers: CollectionPlan;
		uri: string;
		body: unknown;
	}>;
}

// An audit request_body is masked for credential-named fields (and a bare `key`
// on an integration, provider or virtual key write), so these properties give
// audit records a body with none to mask. The masking has its own tests in
// sr6-redaction.test.ts.
const auditBodyArb = fc.oneof(
	fc.string({ maxLength: 20 }),
	fc.constant(null),
	fc.record({
		name: fc.string({ maxLength: 12 }),
		messages: fc.array(fc.string({ maxLength: 12 }), { maxLength: 2 }),
	}),
);

const auditPlanArb: fc.Arbitrary<AuditPlan> = fc.record({
	records: fc.array(
		fc.record({
			headers: collectionPlanArb,
			uri: fc.string({ maxLength: 20 }),
			body: auditBodyArb,
		}),
		{ minLength: 1, maxLength: 3 },
	),
});

function buildAudit(
	plan: AuditPlan,
	ctx: Ctx,
): {
	upstream: unknown;
	expected: unknown;
	collections: BuiltCollection[];
} {
	const collections: BuiltCollection[] = [];
	const records = plan.records.map((record, index) => {
		const built = buildCollection(record.headers, ctx);
		collections.push(built);
		const base = {
			timestamp: `2026-01-0${index + 1}T00:00:00Z`,
			method: "POST",
			uri: record.uri,
			request_id: `req-${index}`,
			user_id: `user-${index}`,
			user_type: "user",
			organisation_id: "org-1",
			workspace_id: "ws-1",
			response_status_code: 200,
			resource_type: "workspace",
			action: "create",
			client_ip: "203.0.113.10",
			country: "US",
			request_body: record.body,
			query_params: { page: "1" },
		};
		return {
			input: { ...base, request_headers: built.input },
			expected: { ...base, request_headers: built.expected },
		};
	});
	return {
		upstream: {
			object: "audit-logs",
			total: records.length,
			records: records.map((record) => record.input),
		},
		expected: {
			total: records.length,
			audit_logs: records.map((record) => record.expected),
		},
		collections,
	};
}

// ---------------------------------------------------------------------------
// Tool harness: real services behind a stub fetch
// ---------------------------------------------------------------------------

let originalFetch: typeof globalThis.fetch;
let upstream: unknown = {};

beforeEach(() => {
	originalFetch = globalThis.fetch;
	globalThis.fetch = (async () =>
		Response.json(upstream)) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
});

function getLogTool(): ToolCallback {
	const callback = registerToolCallbacks((server) =>
		registerLoggingTools(
			server as never,
			{
				logging: new LoggingService("test-key", BASE_URL),
			} as never,
		),
	).get("get_log");
	assert.ok(callback, "expected get_log to be registered");
	return callback as ToolCallback;
}

function listAuditTool(): ToolCallback {
	const callback = registerToolCallbacks((server) =>
		registerAuditTools(
			server as never,
			{
				audit: new AuditService("test-key", BASE_URL),
			} as never,
		),
	).get("list_audit_logs");
	assert.ok(callback, "expected list_audit_logs to be registered");
	return callback as ToolCallback;
}

const AUDIT_PARAMS = {
	start_time: "2026-01-01T00:00:00Z",
	end_time: "2026-01-31T23:59:59Z",
	organisation_id: "org-1",
};

/** No secret may appear in the text channel or in structuredContent. */
function assertNoSecrets(result: ToolResult, secrets: readonly string[]): void {
	assert.ok(result.structuredContent, "expected structuredContent");
	const channels = {
		text: result.content[0]?.text ?? "",
		structuredContent: JSON.stringify(result.structuredContent),
	};
	for (const [channel, serialized] of Object.entries(channels)) {
		for (const planted of secrets) {
			assert.ok(
				!serialized.includes(planted),
				`${planted} leaked into ${channel}`,
			);
		}
	}
	assert.deepEqual(
		JSON.parse(channels.text),
		JSON.parse(channels.structuredContent),
		"text and structuredContent should carry the same payload",
	);
}

/** Order-sensitive equality: key order and spelling are part of the contract. */
function assertSameBytes(actual: unknown, expected: unknown): void {
	assert.deepEqual(actual, wire(expected));
	assert.equal(JSON.stringify(actual), JSON.stringify(wire(expected)));
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

describe("get_log and list_audit_logs header redaction properties", () => {
	it("no secret survives get_log in any header shape, in text or structuredContent", async () => {
		const getLog = getLogTool();
		let planted = 0;
		await fc.assert(
			fc.asyncProperty(logPlanArb, async (plan) => {
				const ctx = newCtx();
				const log = buildLog(plan, ctx);
				upstream = wire(log.input);
				const result = await getLog({
					log_id: "log-1",
					include_bodies: plan.includeBodies,
				});
				planted += ctx.secrets.length;
				assertNoSecrets(result, ctx.secrets);
			}),
		);
		assert.ok(planted > NUM_RUNS, `only ${planted} secrets were planted`);
	});

	it("no secret survives list_audit_logs in any request_headers shape", async () => {
		const listAudit = listAuditTool();
		let planted = 0;
		await fc.assert(
			fc.asyncProperty(auditPlanArb, async (plan) => {
				const ctx = newCtx();
				const audit = buildAudit(plan, ctx);
				upstream = wire(audit.upstream);
				const result = await listAudit(AUDIT_PARAMS);
				planted += ctx.secrets.length;
				assertNoSecrets(result, ctx.secrets);
			}),
		);
		assert.ok(planted > NUM_RUNS, `only ${planted} secrets were planted`);
	});

	it("preserves every other header, value, name spelling and key order", async () => {
		const getLog = getLogTool();
		const listAudit = listAuditTool();
		await fc.assert(
			fc.asyncProperty(logPlanArb, auditPlanArb, async (logPlan, auditPlan) => {
				const ctx = newCtx();
				const log = buildLog(logPlan, ctx);
				upstream = wire(log.input);
				const logResult = await getLog({
					log_id: "log-1",
					include_bodies: logPlan.includeBodies,
				});
				assertSameBytes(logResult.structuredContent, log.expected);

				const audit = buildAudit(auditPlan, ctx);
				upstream = wire(audit.upstream);
				const auditResult = await listAudit(AUDIT_PARAMS);
				assertSameBytes(auditResult.structuredContent, audit.expected);
			}),
		);
	});

	it("leaves every body untouched with include_bodies true", async () => {
		const getLog = getLogTool();
		const listAudit = listAuditTool();
		await fc.assert(
			fc.asyncProperty(logPlanArb, auditPlanArb, async (logPlan, auditPlan) => {
				const ctx = newCtx();
				const log = buildLog({ ...logPlan, includeBodies: true }, ctx);
				const wired = wire(log.input);
				upstream = wired;
				const logResult = await getLog({
					log_id: "log-1",
					include_bodies: true,
				});
				const out = logResult.structuredContent as Record<string, unknown>;
				for (const name of CARRIERS) {
					const before = wired[name] as { body?: unknown } | undefined;
					const after = out[name] as { body?: unknown } | undefined;
					assert.deepStrictEqual(after?.body, before?.body, `${name}.body`);
				}

				const audit = buildAudit(auditPlan, ctx);
				const wiredAudit = wire(audit.upstream) as {
					records: Array<Record<string, unknown>>;
				};
				upstream = wiredAudit;
				const auditResult = await listAudit(AUDIT_PARAMS);
				const records = (
					auditResult.structuredContent as {
						audit_logs: Array<Record<string, unknown>>;
					}
				).audit_logs;
				wiredAudit.records.forEach((record, index) => {
					assert.deepStrictEqual(
						records[index]?.request_body,
						record.request_body,
						`audit request_body ${index}`,
					);
					assert.deepStrictEqual(
						records[index]?.query_params,
						record.query_params,
					);
				});
			}),
		);
	});

	it("keeps non-credential entries identical and masks credential ones in place", () => {
		fc.assert(
			fc.property(collectionPlanArb, (plan) => {
				const ctx = newCtx();
				const built = buildCollection(plan, ctx);
				const out = redactCredentialHeaders(built.input);

				const listed = entriesOf(out, plan.base);
				assert.deepStrictEqual(
					listed.map(([name]) => name),
					built.entries.map((entry) => entry.name),
					"names, spelling and order",
				);
				built.entries.forEach((entry, index) => {
					const value = listed[index]?.[1];
					switch (entry.kind) {
						case "plain":
						case "configId":
							assert.deepStrictEqual(value, entry.value, entry.name);
							break;
						case "credential":
							assert.equal(value, MASK, entry.name);
							break;
						case "configInline":
							assert.ok(
								!JSON.stringify(value).includes("SECRETVAL_"),
								entry.name,
							);
							break;
					}
				});
				if (!built.changed) {
					assert.deepStrictEqual(out, built.input, "nothing to mask");
					if (typeof built.input === "string") assert.equal(out, built.input);
				}
			}),
		);
	});

	it("is idempotent for collections, logs and audit headers", () => {
		fc.assert(
			fc.property(collectionPlanArb, logPlanArb, (collectionPlan, logPlan) => {
				const ctx = newCtx();
				const collection = buildCollection(collectionPlan, ctx);
				const once = redactCredentialHeaders(collection.input);
				assert.deepStrictEqual(redactCredentialHeaders(once), once);
				const auditOnce = redactAuditRequestHeaders(collection.input);
				assert.deepStrictEqual(redactAuditRequestHeaders(auditOnce), auditOnce);

				const log = wire(buildLog(logPlan, ctx).input);
				const logOnce = redactLogHeaders(log);
				assert.deepStrictEqual(redactLogHeaders(logOnce), logOnce);
			}),
		);
	});

	it("never mutates its input", () => {
		fc.assert(
			fc.property(collectionPlanArb, logPlanArb, (collectionPlan, logPlan) => {
				const ctx = newCtx();
				const collection = buildCollection(collectionPlan, ctx);
				const collectionBefore = JSON.stringify(collection.input);
				redactCredentialHeaders(collection.input);
				redactAuditRequestHeaders(collection.input);
				assert.equal(JSON.stringify(collection.input), collectionBefore);

				const log = buildLog(logPlan, ctx).input;
				const logBefore = JSON.stringify(log);
				redactLogHeaders(log);
				assert.equal(JSON.stringify(log), logBefore);
			}),
		);
	});

	it("returns shapes it doesn't know unchanged", () => {
		const unknownShape = fc.oneof(
			fc.integer(),
			fc.boolean(),
			fc.constant(null),
			fc.string({ maxLength: 16 }).filter((text) => !/[[{]/.test(text)),
			fc.array(fc.oneof(fc.integer(), fc.boolean(), fc.constant(null))),
			fc.array(fc.array(fc.integer(), { maxLength: 3 }), { maxLength: 3 }),
			fc.array(fc.record({ name: fc.string(), other: fc.integer() })),
		);
		fc.assert(
			fc.property(unknownShape, (value) => {
				assert.deepStrictEqual(redactCredentialHeaders(value), value);
				const expected =
					typeof value === "string" && value !== "" && !isJson(value)
						? "[REDACTED]"
						: value;
				assert.deepStrictEqual(redactAuditRequestHeaders(value), expected);
				// A log's header string follows the audit rule.
				assert.deepStrictEqual(
					redactLogHeaders({ request: { headers: value } }),
					{ request: { headers: expected } },
				);
			}),
		);
	});
});

// ---------------------------------------------------------------------------
// Name classifier
// ---------------------------------------------------------------------------

const REFERENCE_PHRASES = [
	"secret",
	"password",
	"passwd",
	"passphrase",
	"credential",
	"privatekey",
	"apikey",
	"accesskey",
	"authorization",
	"bearer",
	"cookie",
	"serviceaccountjson",
	"virtualkey",
	"subscriptionkey",
	"signature",
	"session",
	"auth",
	"pwd",
	"pass",
	"csrf",
	"xsrf",
	"sas",
	"dpop",
];
const REFERENCE_IDENTIFIER_KEYS = [
	"idempotencykey",
	"cachekey",
	"partitionkey",
	"sortkey",
	"shardkey",
	"routingkey",
];
const REFERENCE_TOKEN_NEXT = [
	"limit",
	"count",
	"budget",
	"endpoint",
	"url",
	"uri",
	"type",
	"id",
];

/** The rule written out from scratch: no shared code with the classifier. */
function referenceIsCredential(name: string): boolean {
	const words = name
		.toLowerCase()
		.split(/[-_]+/)
		.filter((word) => word !== "");
	const joined = words.join("");
	if (REFERENCE_PHRASES.some((phrase) => joined.includes(phrase))) return true;
	const tokenCredential = words.some(
		(word, index) =>
			word === "token" &&
			!words.slice(0, index).some((before) => before === "max") &&
			!REFERENCE_TOKEN_NEXT.includes(words[index + 1] ?? ""),
	);
	if (tokenCredential) return true;
	return (
		joined.endsWith("key") &&
		!REFERENCE_IDENTIFIER_KEYS.some((suffix) => joined.endsWith(suffix))
	);
}

const NAME_WORDS = [
	"x",
	"content",
	"type",
	"length",
	"accept",
	"auth",
	"api",
	"key",
	"token",
	"tokens",
	"max",
	"count",
	"limit",
	"id",
	"trace",
	"request",
	"session",
	"signature",
	"cache",
	"idempotency",
	"partition",
	"sort",
	"user",
	"agent",
	"secret",
	"cookie",
	"authorization",
	"portkey",
	"virtual",
	"subscription",
	"access",
	"private",
	"password",
	"bearer",
	"config",
	"provider",
	"retry",
	"after",
	"ms",
	"amz",
	"hub",
	"256",
	"pwd",
	"pass",
	"csrf",
	"xsrf",
	"sas",
	"dpop",
];

const generatedNameArb: fc.Arbitrary<{ name: string; words: string[] }> = fc
	.record({
		words: fc.array(fc.constantFrom(...NAME_WORDS), {
			minLength: 1,
			maxLength: 5,
		}),
		spelling: spellingArb,
	})
	.map(({ words, spelling }) => ({
		name: spell(words, spelling),
		words,
	}));

describe("isCredentialHeaderName properties", () => {
	it("agrees with a reference predicate over generated names", () => {
		fc.assert(
			fc.property(generatedNameArb, ({ name }) => {
				assert.equal(
					isCredentialHeaderName(name),
					referenceIsCredential(name),
					name,
				);
			}),
		);
	});

	it("gives one answer whatever the case or - and _ spelling", () => {
		fc.assert(
			fc.property(generatedNameArb, spellingArb, ({ words }, spelling) => {
				const expected = isCredentialHeaderName(words.join("-"));
				const spelled = spell(words, spelling);
				assert.equal(isCredentialHeaderName(spelled), expected, spelled);
				assert.equal(isCredentialHeaderName(spelled.toUpperCase()), expected);
				assert.equal(isCredentialHeaderName(spelled.toLowerCase()), expected);
			}),
		);
	});

	it("masks every listed credential name and no listed plain name, in any spelling", () => {
		fc.assert(
			fc.property(fc.nat(1000), spellingArb, (pick, spelling) => {
				const credential = spell(
					CREDENTIAL_NAMES[pick % CREDENTIAL_NAMES.length] ?? [],
					spelling,
				);
				const plain = spell(
					PLAIN_NAMES[pick % PLAIN_NAMES.length] ?? [],
					spelling,
				);
				assert.equal(isCredentialHeaderName(credential), true, credential);
				assert.equal(isCredentialHeaderName(plain), false, plain);
			}),
		);
	});
});
