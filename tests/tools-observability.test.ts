/**
 * Unit tests for observability / governance tool modules that had zero coverage:
 * - src/tools/guardrails.tools.ts
 * - src/tools/limits.tools.ts
 * - src/tools/logging.tools.ts
 * - src/tools/tracing.tools.ts
 * - src/tools/audit.tools.ts
 *
 * Also covers direct unit tests for src/lib/limits.ts exports:
 * buildUsageLimits, buildRateLimitsRpm, buildRateLimits
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
	assertResetCadenceExclusive,
	buildRateLimits,
	buildRateLimitsRpm,
	buildUsageLimits,
	buildUsageLimitsUpdate,
	type ExistingUsageLimits,
	mergeUsageLimitsUpdate,
	type UsageLimitsParams,
} from "../src/lib/limits.js";
import { BaseService } from "../src/services/base.service.js";
import { registerAuditTools } from "../src/tools/audit.tools.js";
import { registerGuardrailsTools } from "../src/tools/guardrails.tools.js";
import { registerLimitsTools } from "../src/tools/limits.tools.js";
import {
	LOGGING_TOOL_SCHEMAS,
	registerLoggingTools,
} from "../src/tools/logging.tools.js";
import { registerTracingTools } from "../src/tools/tracing.tools.js";
import {
	parseToolResult,
	registerToolCallbacks,
} from "./helpers/tool-registry.js";

// ---------------------------------------------------------------------------
// Helpers (mirrored from unit.test.ts)
// ---------------------------------------------------------------------------

type CapturedRequest = {
	method: "GET" | "POST" | "PUT" | "DELETE";
	path: string;
	params?: object;
	body?: unknown;
};

async function captureServiceRequest(
	invoke: () => Promise<unknown>,
): Promise<CapturedRequest> {
	const basePrototype = BaseService.prototype as unknown as {
		get: (path: string, params?: object) => Promise<unknown>;
		post: (path: string, body?: unknown) => Promise<unknown>;
		put: (path: string, body?: unknown) => Promise<unknown>;
		delete: (path: string) => Promise<unknown>;
	};
	const originalMethods = {
		get: basePrototype.get,
		post: basePrototype.post,
		put: basePrototype.put,
		delete: basePrototype.delete,
	};
	let captured: CapturedRequest | undefined;

	basePrototype.get = async (path: string, params?: object) => {
		captured = { method: "GET", path, params };
		return {};
	};
	basePrototype.post = async (path: string, body?: unknown) => {
		captured = { method: "POST", path, body };
		return {};
	};
	basePrototype.put = async (path: string, body?: unknown) => {
		captured = { method: "PUT", path, body };
		return {};
	};
	basePrototype.delete = async (path: string) => {
		captured = { method: "DELETE", path };
		return {};
	};

	// Alias the /v2 helpers onto the same capture functions so a service that
	// moves to the /v2 base cannot fall through to a real network request.
	const v2Prototype = basePrototype as unknown as Record<string, unknown>;
	const originalV2Methods = {
		getV2: v2Prototype.getV2,
		postV2: v2Prototype.postV2,
		putV2: v2Prototype.putV2,
		deleteV2: v2Prototype.deleteV2,
	};
	v2Prototype.getV2 = basePrototype.get;
	v2Prototype.postV2 = basePrototype.post;
	v2Prototype.putV2 = basePrototype.put;
	v2Prototype.deleteV2 = basePrototype.delete;

	try {
		await invoke();
		assert.ok(captured, "expected a service request to be captured");
		return captured;
	} finally {
		basePrototype.get = originalMethods.get;
		basePrototype.post = originalMethods.post;
		basePrototype.put = originalMethods.put;
		basePrototype.delete = originalMethods.delete;
		Object.assign(v2Prototype, originalV2Methods);
	}
}

// ---------------------------------------------------------------------------
// src/lib/limits.ts — buildUsageLimits
// ---------------------------------------------------------------------------

describe("buildUsageLimits", () => {
	it("returns undefined when no limit field is provided", () => {
		assert.equal(buildUsageLimits({}), undefined);
	});

	it("builds a payload from type or periodic_reset alone", () => {
		assert.deepEqual(buildUsageLimits({ periodic_reset: "weekly" }), {
			type: "cost",
			periodic_reset: "weekly",
		});
		assert.deepEqual(buildUsageLimits({ type: "tokens" }), {
			type: "tokens",
			periodic_reset: "monthly",
		});
	});

	it("preserves credit_limit=0 — does not treat zero as absent", () => {
		const result = buildUsageLimits({ credit_limit: 0 });
		assert.ok(
			result !== undefined,
			"expected a limits object when credit_limit=0",
		);
		assert.equal(result.credit_limit, 0);
	});

	it("preserves alert_threshold=0 — does not treat zero as absent", () => {
		const result = buildUsageLimits({ alert_threshold: 0 });
		assert.ok(
			result !== undefined,
			"expected a limits object when alert_threshold=0",
		);
		assert.equal(result.alert_threshold, 0);
	});

	it("includes both credit_limit and alert_threshold when both are 0", () => {
		const result = buildUsageLimits({ credit_limit: 0, alert_threshold: 0 });
		assert.ok(result !== undefined);
		assert.equal(result.credit_limit, 0);
		assert.equal(result.alert_threshold, 0);
	});

	it("sets defaults for type and periodic_reset when only credit_limit is provided", () => {
		const result = buildUsageLimits({ credit_limit: 100 });
		assert.ok(result !== undefined);
		assert.equal(result.type, "cost");
		assert.equal(result.periodic_reset, "monthly");
	});

	it("uses caller-supplied type and periodic_reset when provided", () => {
		const result = buildUsageLimits({
			credit_limit: 500,
			type: "tokens",
			periodic_reset: "weekly",
		});
		assert.ok(result !== undefined);
		assert.equal(result.type, "tokens");
		assert.equal(result.periodic_reset, "weekly");
	});

	it("omits credit_limit from returned object when only alert_threshold is provided", () => {
		const result = buildUsageLimits({ alert_threshold: 80 });
		assert.ok(result !== undefined);
		assert.equal("credit_limit" in result, false);
		assert.equal(result.alert_threshold, 80);
	});
});

describe("buildUsageLimitsUpdate", () => {
	it("returns undefined when no limit field is provided", () => {
		assert.equal(buildUsageLimitsUpdate({}), undefined);
	});

	it("applies no defaults for omitted fields", () => {
		assert.deepEqual(buildUsageLimitsUpdate({ alert_threshold: 80 }), {
			alert_threshold: 80,
		});
		assert.deepEqual(buildUsageLimitsUpdate({ periodic_reset: "weekly" }), {
			periodic_reset: "weekly",
		});
		assert.deepEqual(
			buildUsageLimitsUpdate({ credit_limit: 0, type: "tokens" }),
			{
				credit_limit: 0,
				type: "tokens",
			},
		);
	});
});

describe("mergeUsageLimitsUpdate", () => {
	it("does not read the existing limits when nothing was supplied", async () => {
		let reads = 0;
		const result = await mergeUsageLimitsUpdate(undefined, async () => {
			reads += 1;
			return null;
		});
		assert.equal(result, undefined);
		assert.equal(reads, 0);
	});

	it("keeps a null or custom cadence from the existing limits", async () => {
		assert.deepEqual(
			await mergeUsageLimitsUpdate({ alert_threshold: 10 }, async () => ({
				type: "tokens",
				credit_limit: 1,
				alert_threshold: 5,
				periodic_reset: null,
			})),
			{
				type: "tokens",
				credit_limit: 1,
				alert_threshold: 10,
				periodic_reset: null,
			},
		);
		assert.deepEqual(
			await mergeUsageLimitsUpdate({ credit_limit: 2 }, async () => ({
				type: "cost",
				periodic_reset: "daily",
			})),
			{ type: "cost", credit_limit: 2, periodic_reset: "daily" },
		);
	});

	it("keeps periodic_reset_days and sends no periodic_reset", async () => {
		assert.deepEqual(
			await mergeUsageLimitsUpdate({ alert_threshold: 10 }, async () => ({
				type: "cost",
				credit_limit: 100,
				periodic_reset: null,
				periodic_reset_days: 30,
				next_usage_reset_at: "2026-12-01T00:00:00Z",
			})),
			{
				type: "cost",
				credit_limit: 100,
				alert_threshold: 10,
				periodic_reset_days: 30,
			},
		);
	});

	it("drops inherited periodic_reset_days when periodic_reset is supplied", async () => {
		assert.deepEqual(
			await mergeUsageLimitsUpdate({ periodic_reset: "weekly" }, async () => ({
				type: "cost",
				periodic_reset: null,
				periodic_reset_days: 30,
			})),
			{ type: "cost", periodic_reset: "weekly" },
		);
	});

	it("falls back to the create defaults when there are no existing limits", async () => {
		assert.deepEqual(
			await mergeUsageLimitsUpdate({ alert_threshold: 80 }, async () => null),
			{ type: "cost", periodic_reset: "monthly", alert_threshold: 80 },
		);
	});
});

describe("usage-limit merge corpus (seeded)", () => {
	const FIELDS = [
		"type",
		"credit_limit",
		"alert_threshold",
		"periodic_reset",
		"periodic_reset_days",
	] as const;
	type Field = (typeof FIELDS)[number];
	type Loose = Record<string, unknown>;

	// mulberry32, so the corpus is identical on every run.
	function makeRng(seed: number): () => number {
		let a = seed >>> 0;
		return () => {
			a = (a + 0x6d2b79f5) >>> 0;
			let t = a;
			t = Math.imul(t ^ (t >>> 15), t | 1);
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}

	const VALUES: Record<Field, unknown[]> = {
		type: ["cost", "tokens"],
		credit_limit: [0, 1, 250],
		alert_threshold: [0, 5, 80],
		periodic_reset: ["monthly", "weekly"],
		periodic_reset_days: [0, 7, 30],
	};

	// Fields a caller or the API may leave absent, undefined, null or zero.
	function pick(rng: () => number, field: Field, existing: boolean): unknown {
		const r = rng();
		if (r < 0.3) return undefined;
		if (r < 0.45 && field !== "type") return null;
		const pool = VALUES[field].slice();
		// Older responses carry non-enum cadence strings.
		if (existing && field === "periodic_reset") pool.push("daily");
		return pool[Math.floor(rng() * pool.length)];
	}

	const SERVER_ONLY: Loose = {
		id: "lim-1",
		next_usage_reset_at: "2026-12-01T00:00:00Z",
		last_reset_at: "2026-11-01T00:00:00Z",
		current_usage: 12.5,
		status: "active",
		workspace_id: "ws-1",
		created_at: "2026-01-01T00:00:00Z",
	};

	function genSupplied(rng: () => number): Loose {
		const params: Loose = {};
		for (const f of FIELDS) {
			const v = pick(rng, f, false);
			if (v !== undefined) params[f] = v;
		}
		// The tool layer rejects both cadences, so the corpus never supplies both.
		if (
			params.periodic_reset !== undefined &&
			params.periodic_reset_days !== undefined
		) {
			if (rng() < 0.5) delete params.periodic_reset;
			else delete params.periodic_reset_days;
		}
		return params;
	}

	function genExisting(rng: () => number): Loose | null | undefined {
		const r = rng();
		if (r < 0.08) return null;
		if (r < 0.14) return undefined;
		const rec: Loose = rng() < 0.7 ? { ...SERVER_ONLY } : {};
		const shape = rng();
		for (const f of FIELDS) {
			const v = pick(rng, f, true);
			if (v !== undefined || rng() < 0.2) rec[f] = v;
		}
		// Bias toward the two real cadence shapes, plus the odd both-set record.
		if (shape < 0.3) {
			rec.periodic_reset = "monthly";
			rec.periodic_reset_days = shape < 0.1 ? null : undefined;
		} else if (shape < 0.6) {
			rec.periodic_reset = shape < 0.4 ? null : undefined;
			rec.periodic_reset_days = 30;
		} else if (shape < 0.65) {
			rec.periodic_reset = "weekly";
			rec.periodic_reset_days = 14;
		}
		return rec;
	}

	function isSet(v: unknown): boolean {
		return v !== undefined && v !== null;
	}

	// Independent statement of the rule, written from the documented contract.
	function reference(
		supplied: Loose | undefined,
		existing: Loose | null | undefined,
	): Loose | undefined {
		if (supplied === undefined) return undefined;
		const out: Loose = {};
		if (existing) {
			for (const f of FIELDS) {
				if (existing[f] !== undefined) out[f] = existing[f];
			}
			if (supplied.periodic_reset !== undefined) {
				delete out.periodic_reset_days;
			} else if (supplied.periodic_reset_days !== undefined) {
				delete out.periodic_reset;
			} else if (isSet(existing.periodic_reset_days)) {
				delete out.periodic_reset;
			}
		} else {
			out.type = "cost";
			if (supplied.periodic_reset_days === undefined) {
				out.periodic_reset = "monthly";
			}
		}
		for (const f of FIELDS) {
			if (supplied[f] !== undefined) out[f] = supplied[f];
		}
		return out;
	}

	const CASES = 4000;

	it("matches the reference and holds the invariants on every case", async () => {
		const rng = makeRng(0xf26);
		const started = Date.now();
		let reads = 0;
		let withExisting = 0;
		let cadenceSwitches = 0;
		let zeroes = 0;

		for (let i = 0; i < CASES; i++) {
			const params = genSupplied(rng);
			const existing = genExisting(rng);
			const label = `case ${i}: params=${JSON.stringify(params)} existing=${JSON.stringify(existing)}`;

			assertResetCadenceExclusive(params as UsageLimitsParams);
			const supplied = buildUsageLimitsUpdate(params as UsageLimitsParams);
			const hasInput = Object.keys(params).length > 0;
			assert.equal(supplied === undefined, !hasInput, label);
			if (supplied) {
				// Builder copies exactly what was supplied, zeros and nulls included.
				assert.deepEqual(supplied, params, label);
			}

			let calls = 0;
			const merged = await mergeUsageLimitsUpdate(supplied, async () => {
				calls += 1;
				return existing as ExistingUsageLimits | null | undefined;
			});
			reads += calls;
			assert.equal(calls, hasInput ? 1 : 0, label);

			// Output equals the reference.
			assert.deepEqual(
				merged,
				reference(hasInput ? params : undefined, existing),
				label,
			);
			if (merged === undefined) continue;

			const out = merged as Loose;
			// Never a server-only field or anything outside the five.
			for (const key of Object.keys(out)) {
				assert.ok(
					(FIELDS as readonly string[]).includes(key),
					`${label} key=${key}`,
				);
			}
			for (const [key, value] of Object.entries(out)) {
				assert.notEqual(value, undefined, `${label} ${key} sent as undefined`);
			}
			// Never both cadences at once.
			assert.ok(
				!(isSet(out.periodic_reset) && isSet(out.periodic_reset_days)),
				`${label} sent both cadences`,
			);
			// Supplied fields always win, zero included.
			for (const f of FIELDS) {
				if (params[f] !== undefined) {
					assert.strictEqual(out[f], params[f], `${label} supplied ${f}`);
					if (params[f] === 0) zeroes += 1;
				}
			}
			// Unsupplied non-cadence fields come from the existing record or the defaults.
			for (const f of ["type", "credit_limit", "alert_threshold"] as const) {
				if (params[f] !== undefined) continue;
				if (existing) {
					assert.strictEqual(out[f], existing[f], `${label} kept ${f}`);
				} else if (f === "type") {
					assert.strictEqual(out.type, "cost", label);
				} else {
					assert.equal(f in out, false, `${label} invented ${f}`);
				}
			}
			// An unsupplied cadence field changes only through the cadence switch.
			if (existing) {
				withExisting += 1;
				for (const f of ["periodic_reset", "periodic_reset_days"] as const) {
					if (params[f] !== undefined) continue;
					const other =
						f === "periodic_reset" ? "periodic_reset_days" : "periodic_reset";
					if (out[f] === existing[f]) continue;
					const cleared = !(f in out) && existing[f] !== undefined;
					const inheritedOtherWins =
						f === "periodic_reset" && isSet(existing[other]);
					assert.ok(
						cleared && (params[other] !== undefined || inheritedOtherWins),
						`${label} ${f} changed without a cadence switch`,
					);
					cadenceSwitches += 1;
				}
			} else {
				// No record yet: create defaults, but no monthly beside custom days.
				const expectedReset =
					params.periodic_reset !== undefined
						? params.periodic_reset
						: params.periodic_reset_days !== undefined
							? undefined
							: "monthly";
				assert.strictEqual(out.periodic_reset, expectedReset, label);
			}
		}

		// Sanity: the corpus really exercised the interesting shapes.
		assert.ok(reads > CASES * 0.8, `reads=${reads}`);
		assert.ok(withExisting > CASES * 0.6, `withExisting=${withExisting}`);
		assert.ok(cadenceSwitches > 200, `cadenceSwitches=${cadenceSwitches}`);
		assert.ok(zeroes > 200, `zeroes=${zeroes}`);
		const elapsed = Date.now() - started;
		assert.ok(elapsed < 20000, `corpus took ${elapsed}ms`);
	});

	it("buildUsageLimits keeps zeroes and defaults the cadence only when none is given", () => {
		const rng = makeRng(0x6c1);
		for (let i = 0; i < CASES; i++) {
			const params = genSupplied(rng);
			const label = `case ${i}: params=${JSON.stringify(params)}`;
			const built = buildUsageLimits(params as UsageLimitsParams);
			if (Object.keys(params).length === 0) {
				assert.equal(built, undefined, label);
				continue;
			}
			const expected: Loose = { type: "cost" };
			if (params.periodic_reset_days === undefined) {
				expected.periodic_reset = "monthly";
			}
			for (const f of FIELDS) {
				if (params[f] !== undefined) expected[f] = params[f];
			}
			assert.deepEqual(built, expected, label);
		}
	});
});

// ---------------------------------------------------------------------------
// src/lib/limits.ts — buildRateLimitsRpm
// ---------------------------------------------------------------------------

describe("buildRateLimitsRpm", () => {
	it("returns undefined when value is undefined (none provided)", () => {
		assert.equal(buildRateLimitsRpm(undefined), undefined);
	});

	it("returns a single-element RPM array for a positive value", () => {
		const result = buildRateLimitsRpm(60);
		assert.deepEqual(result, [{ type: "requests", unit: "rpm", value: 60 }]);
	});

	it("preserves a value of 0", () => {
		const result = buildRateLimitsRpm(0);
		assert.ok(Array.isArray(result) && result.length === 1);
		assert.equal(result[0]?.value, 0);
		assert.equal(result[0]?.unit, "rpm");
	});
});

// ---------------------------------------------------------------------------
// src/lib/limits.ts — buildRateLimits
// ---------------------------------------------------------------------------

describe("buildRateLimits", () => {
	it("builds an RPD entry", () => {
		const result = buildRateLimits({ value: 1000, unit: "rpd" });
		assert.deepEqual(result, [{ type: "requests", unit: "rpd", value: 1000 }]);
	});

	it("builds an RPH entry", () => {
		const result = buildRateLimits({ value: 200, unit: "rph" });
		assert.deepEqual(result, [{ type: "requests", unit: "rph", value: 200 }]);
	});

	it("builds an RPM entry", () => {
		const result = buildRateLimits({ value: 30, unit: "rpm" });
		assert.deepEqual(result, [{ type: "requests", unit: "rpm", value: 30 }]);
	});
});

// ---------------------------------------------------------------------------
// guardrails.tools.ts — payload assembly
// ---------------------------------------------------------------------------

describe("create_guardrail payload assembly", () => {
	it("passes name, checks, and actions to the service", async () => {
		let receivedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerGuardrailsTools(
				server as never,
				{
					guardrails: {
						createGuardrail: async (payload: unknown) => {
							receivedPayload = payload;
							return { id: "guard_123", slug: "my-guard", version_id: "ver_1" };
						},
					},
				} as never,
			);
		});

		const callback = callbacks.get("create_guardrail");
		assert.ok(callback, "expected create_guardrail to be registered");

		await callback({
			name: "PII Guard",
			checks: [
				{ id: "default.pii", is_enabled: true, parameters: { block: true } },
			],
			actions: { deny: true, on_fail_action: "block" },
			workspace_id: "ws_abc",
		});

		assert.deepEqual(receivedPayload, {
			name: "PII Guard",
			checks: [
				{ id: "default.pii", is_enabled: true, parameters: { block: true } },
			],
			actions: { deny: true, on_fail_action: "block" },
			workspace_id: "ws_abc",
			organisation_id: undefined,
		});
	});

	it("returns id, slug, and version_id in the success response", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerGuardrailsTools(
				server as never,
				{
					guardrails: {
						createGuardrail: async () => ({
							id: "guard_456",
							slug: "jwt-guard",
							version_id: "ver_2",
						}),
					},
				} as never,
			);
		});

		const callback = callbacks.get("create_guardrail");
		assert.ok(callback);

		const result = (await callback({
			name: "JWT Guard",
			checks: [{ id: "default.jwt" }],
			actions: {},
		})) as { content: Array<{ text: string }> };

		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			id?: string;
			slug?: string;
			version_id?: string;
		};
		assert.equal(payload.id, "guard_456");
		assert.equal(payload.slug, "jwt-guard");
		assert.equal(payload.version_id, "ver_2");
	});

	it("allows MCP-target guardrails without LLM checks and actions", async () => {
		let receivedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerGuardrailsTools(
				server as never,
				{
					guardrails: {
						createGuardrail: async (payload: unknown) => {
							receivedPayload = payload;
							return {
								id: "guard_456",
								slug: "mcp-guard",
								version_id: "ver_2",
							};
						},
					},
				} as never,
			);
		});
		const create = callbacks.get("create_guardrail");
		assert.ok(create);

		await create({ name: "MCP guard", target: "mcp_tools" });
		assert.deepEqual(receivedPayload, {
			name: "MCP guard",
			target: "mcp_tools",
			checks: undefined,
			actions: undefined,
			workspace_id: undefined,
			organisation_id: undefined,
		});
		await assert.rejects(
			create({ name: "Incomplete LLM guard" }),
			/checks.*actions|actions.*checks/i,
		);
	});
});

describe("update_guardrail payload assembly", () => {
	it("only includes defined fields (name, checks, actions) in the update body", async () => {
		let receivedId: string | undefined;
		let receivedUpdate: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerGuardrailsTools(
				server as never,
				{
					guardrails: {
						updateGuardrail: async (id: string, payload: unknown) => {
							receivedId = id;
							receivedUpdate = payload;
							return { id: "guard_123", slug: "my-guard", version_id: "ver_3" };
						},
					},
				} as never,
			);
		});

		const callback = callbacks.get("update_guardrail");
		assert.ok(callback);

		await callback({ guardrail_id: "guard/one two", name: "Updated Guard" });

		assert.equal(receivedId, "guard/one two");
		assert.deepEqual(receivedUpdate, { name: "Updated Guard" });
	});
});

describe("get_guardrail curated response shape", () => {
	it("includes checks and actions in the full detail response", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerGuardrailsTools(
				server as never,
				{
					guardrails: {
						getGuardrail: async () => ({
							id: "guard_789",
							name: "Prompt Injection Guard",
							slug: "prompt-injection-guard",
							status: "active",
							workspace_id: "ws_abc",
							organisation_id: "org_abc",
							target: "mcp_tools",
							checks: [{ id: "default.prompt_injection", is_enabled: true }],
							actions: { deny: true, message: "Blocked" },
							mcp_server_mappings: [
								{
									id: "41b0bd53-a071-4224-a4c6-a65925a4988a",
									guardrail_id: "e9f2c706-bf2a-4cc7-8ceb-3bbd1f6770c5",
									mcp_server_id: "4fc595a8-15f9-4f1b-83cf-3f881873ad1d",
									run_on: ["input"],
								},
							],
							created_at: "2026-01-01T00:00:00.000Z",
							last_updated_at: "2026-01-02T00:00:00.000Z",
							owner_id: "user_1",
							updated_by: null,
						}),
					},
				} as never,
			);
		});

		const callback = callbacks.get("get_guardrail");
		assert.ok(callback);

		const result = (await callback({ guardrail_id: "guard_789" })) as {
			content: Array<{ text: string }>;
		};
		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			id?: string;
			target?: string;
			checks?: Array<{ id: string }>;
			actions?: { deny?: boolean };
			mcp_server_mappings?: Array<{ mcp_server_id: string }>;
		};

		assert.equal(payload.id, "guard_789");
		assert.ok(Array.isArray(payload.checks) && payload.checks.length === 1);
		assert.equal(payload.checks[0]?.id, "default.prompt_injection");
		assert.equal(payload.actions?.deny, true);
		assert.equal(payload.target, "mcp_tools");
		assert.equal(
			payload.mcp_server_mappings?.[0]?.mcp_server_id,
			"4fc595a8-15f9-4f1b-83cf-3f881873ad1d",
		);
	});
});

describe("list_guardrails curated response shape", () => {
	it("returns total and guardrails array without raw API wrapper fields", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerGuardrailsTools(
				server as never,
				{
					guardrails: {
						listGuardrails: async () => ({
							total: 2,
							data: [
								{
									id: "g1",
									name: "Guard A",
									slug: "guard-a",
									status: "active",
									workspace_id: "ws_1",
									target: "llm",
									organisation_id: "org_1",
									created_at: "2026-01-01T00:00:00.000Z",
									last_updated_at: "2026-01-01T00:00:00.000Z",
									owner_id: "u1",
									updated_by: null,
								},
								{
									id: "g2",
									name: "Guard B",
									slug: "guard-b",
									status: "archived",
									workspace_id: "ws_1",
									target: "mcp_tools",
									organisation_id: "org_1",
									created_at: "2026-01-02T00:00:00.000Z",
									last_updated_at: "2026-01-02T00:00:00.000Z",
									owner_id: "u2",
									updated_by: "u1",
								},
							],
						}),
					},
				} as never,
			);
		});

		const callback = callbacks.get("list_guardrails");
		assert.ok(callback);

		const result = (await callback({})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			total?: number;
			guardrails?: Array<{ id: string; slug: string; target: string }>;
		};

		assert.equal(payload.total, 2);
		assert.ok(
			Array.isArray(payload.guardrails) && payload.guardrails.length === 2,
		);
		assert.equal(payload.guardrails[0]?.id, "g1");
		assert.equal(payload.guardrails[1]?.slug, "guard-b");
		assert.equal(payload.guardrails[1]?.target, "mcp_tools");
	});
});

describe("guardrails service path encoding", () => {
	it("encodes guardrail IDs containing slashes and spaces", async () => {
		const { GuardrailsService } = await import(
			"../src/services/guardrails.service.js"
		);

		const getReq = await captureServiceRequest(() =>
			new GuardrailsService("test-key").getGuardrail("guard/one two"),
		);
		assert.equal(getReq.method, "GET");
		assert.equal(getReq.path, "/guardrails/guard%2Fone%20two");

		const deleteReq = await captureServiceRequest(() =>
			new GuardrailsService("test-key").deleteGuardrail("guard/abc def"),
		);
		assert.equal(deleteReq.method, "DELETE");
		assert.equal(deleteReq.path, "/guardrails/guard%2Fabc%20def");
	});
});

// ---------------------------------------------------------------------------
// limits.tools.ts — rate limit payload assembly
// ---------------------------------------------------------------------------

describe("create_rate_limit payload assembly", () => {
	it("passes conditions, group_by, type, unit, and value to the service", async () => {
		let receivedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerLimitsTools(
				server as never,
				{
					limits: {
						createRateLimit: async (payload: unknown) => {
							receivedPayload = payload;
							return {
								id: "rl_123",
								name: "My RPM Limit",
								type: "requests",
								unit: "rpm",
								value: 100,
								status: "active",
								conditions: [{ key: "virtual_key", value: "vk_abc" }],
								group_by: [{ key: "virtual_key" }],
								created_at: "2026-01-01T00:00:00.000Z",
								last_updated_at: "2026-01-01T00:00:00.000Z",
								object: "rate_limit",
							};
						},
					},
				} as never,
			);
		});

		const callback = callbacks.get("create_rate_limit");
		assert.ok(callback, "expected create_rate_limit to be registered");

		await callback({
			conditions: [{ key: "virtual_key", value: "vk_abc" }],
			group_by: [{ key: "virtual_key" }],
			type: "requests",
			unit: "rpm",
			value: 100,
			name: "My RPM Limit",
			workspace_id: "ws_1",
		});

		assert.deepEqual(receivedPayload, {
			conditions: [{ key: "virtual_key", value: "vk_abc" }],
			group_by: [{ key: "virtual_key" }],
			type: "requests",
			unit: "rpm",
			value: 100,
			name: "My RPM Limit",
			workspace_id: "ws_1",
		});
	});
});

describe("get_rate_limit curated response shape", () => {
	it("returns a formatted rate limit object without raw API wrapper fields", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerLimitsTools(
				server as never,
				{
					limits: {
						getRateLimit: async () => ({
							id: "rl_abc",
							name: "Token Limit",
							type: "tokens" as const,
							unit: "rpd" as const,
							value: 500000,
							status: "active",
							conditions: [
								{ field: "api_key", operator: "is", value: "key_1" },
							],
							group_by: ["api_key"],
							workspace_id: "ws_1",
							organisation_id: "org_1",
							created_at: "2026-01-01T00:00:00.000Z",
							last_updated_at: "2026-01-01T00:00:00.000Z",
							object: "rate_limit",
						}),
					},
				} as never,
			);
		});

		const callback = callbacks.get("get_rate_limit");
		assert.ok(callback);

		const result = (await callback({ id: "rl_abc" })) as {
			content: Array<{ text: string }>;
		};
		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			id?: string;
			type?: string;
			unit?: string;
			value?: number;
			object?: string;
		};

		assert.equal(payload.id, "rl_abc");
		assert.equal(payload.type, "tokens");
		assert.equal(payload.unit, "rpd");
		assert.equal(payload.value, 500000);
		assert.equal(
			payload.object,
			undefined,
			"raw 'object' field should not appear in curated response",
		);
	});
});

// ---------------------------------------------------------------------------
// limits.tools.ts — usage limit payload assembly
// ---------------------------------------------------------------------------

describe("create_usage_limit payload assembly", () => {
	it("passes conditions, group_by, type, credit_limit, and alert_threshold to the service", async () => {
		let receivedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerLimitsTools(
				server as never,
				{
					limits: {
						createUsageLimit: async (payload: unknown) => {
							receivedPayload = payload;
							return {
								id: "ul_123",
								type: "cost" as const,
								credit_limit: 50,
								alert_threshold: 80,
								periodic_reset: "monthly" as const,
								status: "active",
								conditions: [{ key: "virtual_key", value: "vk_1" }],
								group_by: [{ key: "virtual_key" }],
								created_at: "2026-01-01T00:00:00.000Z",
								last_updated_at: "2026-01-01T00:00:00.000Z",
								object: "usage_limit",
							};
						},
					},
				} as never,
			);
		});

		const callback = callbacks.get("create_usage_limit");
		assert.ok(callback, "expected create_usage_limit to be registered");

		await callback({
			conditions: [{ key: "virtual_key", value: "vk_1" }],
			group_by: [{ key: "virtual_key" }],
			type: "cost",
			credit_limit: 50,
			alert_threshold: 80,
			periodic_reset: "monthly",
		});

		assert.deepEqual(receivedPayload, {
			conditions: [{ key: "virtual_key", value: "vk_1" }],
			group_by: [{ key: "virtual_key" }],
			type: "cost",
			credit_limit: 50,
			alert_threshold: 80,
			periodic_reset: "monthly",
		});
	});
});

describe("list_usage_limits curated response shape", () => {
	it("returns total and usage_limits array", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerLimitsTools(
				server as never,
				{
					limits: {
						listUsageLimits: async () => ({
							total: 1,
							object: "list" as const,
							data: [
								{
									id: "ul_1",
									type: "tokens" as const,
									credit_limit: 1000000,
									alert_threshold: 90,
									periodic_reset: "weekly" as const,
									status: "active",
									conditions: [],
									group_by: ["user_id"],
									workspace_id: "ws_1",
									organisation_id: "org_1",
									created_at: "2026-01-01T00:00:00.000Z",
									last_updated_at: "2026-01-01T00:00:00.000Z",
									object: "usage_limit",
								},
							],
						}),
					},
				} as never,
			);
		});

		const callback = callbacks.get("list_usage_limits");
		assert.ok(callback);

		const result = (await callback({})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			total?: number;
			usage_limits?: Array<{ id: string; type: string; object?: string }>;
		};

		assert.equal(payload.total, 1);
		assert.ok(Array.isArray(payload.usage_limits));
		assert.equal(payload.usage_limits[0]?.id, "ul_1");
		assert.equal(payload.usage_limits[0]?.type, "tokens");
		assert.equal(
			payload.usage_limits[0]?.object,
			undefined,
			"raw 'object' should not be in curated list",
		);
	});
});

describe("limits service path encoding", () => {
	it("encodes rate limit IDs containing slashes and spaces", async () => {
		const { LimitsService } = await import("../src/services/limits.service.js");

		const getReq = await captureServiceRequest(() =>
			new LimitsService("test-key").getRateLimit("rl/one two"),
		);
		assert.equal(getReq.method, "GET");
		assert.equal(getReq.path, "/policies/rate-limits/rl%2Fone%20two");

		const updateReq = await captureServiceRequest(() =>
			new LimitsService("test-key").updateUsageLimit("ul/x y", { name: "new" }),
		);
		assert.equal(updateReq.method, "PUT");
		assert.equal(updateReq.path, "/policies/usage-limits/ul%2Fx%20y");
	});
});

// ---------------------------------------------------------------------------
// logging.tools.ts — insert_log payload assembly
// ---------------------------------------------------------------------------

describe("insert_log payload assembly", () => {
	it("assembles request, response, and metadata sub-objects from flat tool params", async () => {
		let receivedEntry: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerLoggingTools(
				server as never,
				{
					logging: {
						insertLog: async (entry: unknown) => {
							receivedEntry = entry;
							return { success: true };
						},
					},
				} as never,
			);
		});

		const callback = callbacks.get("insert_log");
		assert.ok(callback, "expected insert_log to be registered");

		await callback({
			request_url: "https://api.openai.com/v1/chat/completions",
			request_provider: "openai",
			request_method: "post",
			request_body: { model: "gpt-4" },
			response_status: 200,
			response_body: { choices: [] },
			response_time: 350,
			streaming_mode: false,
			metadata_trace_id: "trace-abc",
			metadata_span_id: "span-1",
			metadata_custom: { env: "prod" },
		});

		assert.deepEqual(receivedEntry, {
			request: {
				url: "https://api.openai.com/v1/chat/completions",
				provider: "openai",
				method: "post",
				headers: undefined,
				body: { model: "gpt-4" },
			},
			response: {
				status: 200,
				headers: undefined,
				body: { choices: [] },
				response_time: 350,
				streamingMode: false,
			},
			metadata: {
				organization: undefined,
				user: undefined,
				traceId: "trace-abc",
				spanId: "span-1",
				spanName: undefined,
				parentSpanId: undefined,
				env: "prod",
			},
		});
	});
});

describe("create_log_export payload assembly", () => {
	it("maps flat tool params to nested filters and requested_data", async () => {
		let receivedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerLoggingTools(
				server as never,
				{
					logging: {
						createLogExport: async (payload: unknown) => {
							receivedPayload = payload;
							return { id: "exp_123", total: 0, object: "log_export" };
						},
					},
				} as never,
			);
		});

		const callback = callbacks.get("create_log_export");
		assert.ok(callback, "expected create_log_export to be registered");

		await callback({
			workspace_id: "ws_1",
			time_min: "2026-01-01",
			time_max: "2026-01-31",
			requested_fields: ["id", "trace_id", "created_at"],
		});

		assert.deepEqual(receivedPayload, {
			workspace_id: "ws_1",
			description: undefined,
			filters: {
				time_of_generation_min: "2026-01-01",
				time_of_generation_max: "2026-01-31",
			},
			requested_data: ["id", "trace_id", "created_at"],
		});
	});

	it("forwards every spec filter and omits unset ones", async () => {
		let receivedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerLoggingTools(
				server as never,
				{
					logging: {
						createLogExport: async (payload: unknown) => {
							receivedPayload = payload;
							return { id: "exp_1", total: 0, object: "export" };
						},
					},
				} as never,
			);
		});
		const callback = callbacks.get("create_log_export");
		assert.ok(callback);

		const filters = {
			total_units_min: 1,
			total_units_max: 2,
			cost_min: 0.1,
			cost_max: 0.2,
			ai_model: "gpt-4o",
			prompt_token_min: 3,
			prompt_token_max: 4,
			completion_token_min: 5,
			completion_token_max: 6,
			status_code: "200",
			metadata: { env: "prod" },
			ai_org_model: "openai__gpt-4o",
			weighted_feedback_min: -1,
			weighted_feedback_max: 1,
			virtual_keys: "vk-1",
			trace_id: "trace-1",
			configs: "cfg-1",
			workspace_slug: "ws-slug",
			prompt_slug: "p-slug",
			page_size: 100,
			current_page: 2,
		};
		await callback({
			time_min: "2026-01-01",
			time_max: "2026-01-31",
			requested_fields: ["id"],
			...filters,
		});

		assert.deepEqual(receivedPayload, {
			workspace_id: undefined,
			description: undefined,
			filters: {
				time_of_generation_min: "2026-01-01",
				time_of_generation_max: "2026-01-31",
				...filters,
			},
			requested_data: ["id"],
		});
	});

	it("accepts every spec filter in the create and update schemas", () => {
		const keys = [
			"total_units_min",
			"total_units_max",
			"cost_min",
			"cost_max",
			"ai_model",
			"prompt_token_min",
			"prompt_token_max",
			"completion_token_min",
			"completion_token_max",
			"status_code",
			"metadata",
			"ai_org_model",
			"weighted_feedback_min",
			"weighted_feedback_max",
			"virtual_keys",
			"trace_id",
			"configs",
			"workspace_slug",
			"prompt_slug",
			"page_size",
			"current_page",
		];
		for (const key of keys) {
			assert.ok(key in LOGGING_TOOL_SCHEMAS.createLogExport, `create ${key}`);
			assert.ok(key in LOGGING_TOOL_SCHEMAS.updateLogExport, `update ${key}`);
		}
		assert.ok("time_of_generation_min" in LOGGING_TOOL_SCHEMAS.updateLogExport);
	});

	it("returns id, total, and object in the success response", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerLoggingTools(
				server as never,
				{
					logging: {
						createLogExport: async () => ({
							id: "exp_abc",
							total: 1500,
							object: "log_export",
						}),
					},
				} as never,
			);
		});

		const callback = callbacks.get("create_log_export");
		assert.ok(callback);

		const result = (await callback({
			time_min: "2026-01-01",
			time_max: "2026-01-31",
			requested_fields: ["id"],
		})) as { content: Array<{ text: string }> };

		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			id?: string;
			total?: number;
			object?: string;
		};
		assert.equal(payload.id, "exp_abc");
		assert.equal(payload.total, 1500);
		assert.equal(payload.object, "log_export");
	});
});

describe("list_log_exports curated response shape", () => {
	it("returns total and exports array with curated fields", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerLoggingTools(
				server as never,
				{
					logging: {
						listLogExports: async () => ({
							total: 1,
							object: "list" as const,
							data: [
								{
									id: "exp_1",
									status: "completed",
									description: "Jan export",
									filters: { time_of_generation_min: "2026-01-01" },
									requested_data: ["id", "trace_id"] as ["id", "trace_id"],
									workspace_id: "ws_1",
									organisation_id: "org_1",
									created_at: "2026-01-01T00:00:00.000Z",
									last_updated_at: "2026-01-02T00:00:00.000Z",
									created_by: "user_1",
								},
							],
						}),
					},
				} as never,
			);
		});

		const callback = callbacks.get("list_log_exports");
		assert.ok(callback);

		const result = (await callback({ workspace_id: "ws_1" })) as {
			content: Array<{ text: string }>;
		};
		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			total?: number;
			exports?: Array<{ id: string; status: string }>;
		};

		assert.equal(payload.total, 1);
		assert.ok(Array.isArray(payload.exports) && payload.exports.length === 1);
		assert.equal(payload.exports[0]?.id, "exp_1");
		assert.equal(payload.exports[0]?.status, "completed");
	});
});

describe("download_log_export returns signed URL", () => {
	it("returns export_id and signed_url in response", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerLoggingTools(
				server as never,
				{
					logging: {
						downloadLogExport: async () => ({
							signed_url:
								"https://storage.example.com/exports/exp_1.csv?sig=abc",
						}),
					},
				} as never,
			);
		});

		const callback = callbacks.get("download_log_export");
		assert.ok(callback);

		const result = (await callback({ export_id: "exp_1" })) as {
			content: Array<{ text: string }>;
		};
		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			export_id?: string;
			signed_url?: string;
		};

		assert.equal(payload.export_id, "exp_1");
		assert.ok(
			typeof payload.signed_url === "string" &&
				payload.signed_url.startsWith("https://"),
		);
	});
});

// ---------------------------------------------------------------------------
// logging.tools.ts — guard coverage found by hand-mutation (MT13)
// ---------------------------------------------------------------------------

function loggingTool(logging: Record<string, unknown>, name: string) {
	const callback = registerToolCallbacks((server) => {
		registerLoggingTools(server as never, { logging } as never);
	}).get(name);
	assert.ok(callback, `expected ${name} to be registered`);
	return callback;
}

function loggingRegistrations() {
	const configs = new Map<
		string,
		{ annotations?: unknown; inputSchema?: z.ZodRawShape }
	>();
	registerLoggingTools(
		{
			registerTool(
				name: string,
				config: { annotations?: unknown; inputSchema?: z.ZodRawShape },
			) {
				configs.set(name, config);
				return {};
			},
		} as never,
		{} as never,
	);
	return configs;
}

const LOG_EXPORT_BASE = {
	time_min: "2026-01-01",
	time_max: "2026-01-31",
	requested_fields: ["id"],
};

const LOG_EXPORT_INT_KEYS = [
	"total_units_min",
	"total_units_max",
	"prompt_token_min",
	"prompt_token_max",
	"completion_token_min",
	"completion_token_max",
	"page_size",
	"current_page",
] as const;

const LOG_EXPORT_FLOAT_KEYS = [
	"cost_min",
	"cost_max",
	"weighted_feedback_min",
	"weighted_feedback_max",
] as const;

describe("get_log guards", () => {
	it("rejects v2 without created_at on the created_at path and never reaches the service", async () => {
		let calls = 0;
		const callback = loggingTool(
			{
				getLog: async () => {
					calls += 1;
					return {};
				},
			},
			"get_log",
		);

		await assert.rejects(
			() => callback({ log_id: "log-1", path_format: "v2" }),
			(error) => {
				assert.ok(error instanceof z.ZodError);
				assert.deepEqual(
					error.issues.map((issue) => issue.path),
					[["created_at"]],
				);
				return true;
			},
		);
		assert.equal(calls, 0);
	});

	it("accepts v1 and v2 path formats, offset timestamps, and nothing else", () => {
		const schema = z.object(
			loggingRegistrations().get("get_log")?.inputSchema ?? {},
		);
		const ok = (input: Record<string, unknown>) =>
			schema.safeParse({ log_id: "log-1", ...input }).success;

		assert.ok(ok({ path_format: "v1" }));
		assert.ok(ok({ path_format: "v2" }));
		assert.equal(ok({ path_format: "v3" }), false);
		assert.ok(ok({ created_at: "2026-08-09T12:00:00+02:00" }));
		assert.ok(ok({ type: "hooks" }));
		assert.equal(ok({ type: "other" }), false);
		assert.equal(schema.safeParse({}).success, false);
	});

	it("returns the service result unchanged", async () => {
		const callback = loggingTool(
			{ getLog: async () => ({ id: "log-1", request: { model: "gpt-4o" } }) },
			"get_log",
		);
		assert.deepEqual(parseToolResult(await callback({ log_id: "log-1" })), {
			id: "log-1",
			request: { model: "gpt-4o" },
		});
	});

	it("masks a request_headers or response_headers string that isn't valid JSON whole", async () => {
		const callback = loggingTool(
			{
				getLog: async () => ({
					id: "log-1",
					request_headers: '{"Authorization":"Bearer SECRET-TRUNC","x":"',
					response_headers: "Set-Cookie: sid=SECRET-TRUNC2 {",
				}),
			},
			"get_log",
		);

		const result = await callback({ log_id: "log-1" });

		assert.deepEqual(parseToolResult(result), {
			id: "log-1",
			request_headers: "[REDACTED]",
			response_headers: "[REDACTED]",
		});
		assert.ok(!JSON.stringify(result).includes("SECRET-TRUNC"));
	});

	it("parses, masks and re-serialises a header string that is valid JSON", async () => {
		const callback = loggingTool(
			{
				getLog: async () => ({
					request_headers: '{ "Authorization": "SECRET-OK", "Accept": "*/*" }',
					response_headers: "",
				}),
			},
			"get_log",
		);

		assert.deepEqual(parseToolResult(await callback({ log_id: "log-1" })), {
			request_headers: '{"Authorization":"[REDACTED]","Accept":"*/*"}',
			response_headers: "",
		});
	});

	it("keeps the read-only annotations and titles", () => {
		const configs = loggingRegistrations();
		assert.deepEqual(configs.get("get_log")?.annotations, {
			title: "Get Gateway Log",
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: true,
		});
		assert.deepEqual(
			configs.get("get_log_export_field_restrictions")?.annotations,
			{
				title: "Get Log Export Field Restrictions",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		);
	});
});

describe("get_log_export_field_restrictions guards", () => {
	it("forwards the workspace and returns the service result unchanged", async () => {
		const calls: unknown[] = [];
		const callback = loggingTool(
			{
				getLogExportFieldRestrictions: async (params: unknown) => {
					calls.push(params);
					return { restricted_fields: ["request", "response"] };
				},
			},
			"get_log_export_field_restrictions",
		);
		const result = parseToolResult(await callback({ workspace_id: "ws-9" }));
		assert.deepEqual(calls, [{ workspace_id: "ws-9" }]);
		assert.deepEqual(result, { restricted_fields: ["request", "response"] });
	});
});

describe("insert_log guards", () => {
	it("maps every flat param to its own request, response, and metadata slot", async () => {
		const entries: unknown[] = [];
		const callback = loggingTool(
			{
				insertLog: async (entry: unknown) => {
					entries.push(entry);
					return { success: false };
				},
			},
			"insert_log",
		);

		const result = parseToolResult(
			await callback({
				request_url: "https://llm.example.com/v1/chat",
				request_provider: "anthropic",
				request_method: "put",
				request_headers: { "x-req": "1" },
				request_body: { prompt: "hi" },
				response_status: 502,
				response_headers: { "x-res": "2" },
				response_body: { error: "bad gateway" },
				response_time: 1234,
				streaming_mode: true,
				metadata_organization: "org-1",
				metadata_user: "user-1",
				metadata_trace_id: "trace-1",
				metadata_span_id: "span-1",
				metadata_span_name: "span-name",
				metadata_parent_span_id: "span-0",
				metadata_custom: { env: "prod" },
			}),
		);

		assert.deepEqual(entries, [
			{
				request: {
					url: "https://llm.example.com/v1/chat",
					provider: "anthropic",
					method: "put",
					headers: { "x-req": "1" },
					body: { prompt: "hi" },
				},
				response: {
					status: 502,
					headers: { "x-res": "2" },
					body: { error: "bad gateway" },
					response_time: 1234,
					streamingMode: true,
				},
				metadata: {
					organization: "org-1",
					user: "user-1",
					traceId: "trace-1",
					spanId: "span-1",
					spanName: "span-name",
					parentSpanId: "span-0",
					env: "prod",
				},
			},
		]);
		assert.deepEqual(result, {
			message: "Portkey reported that inserting the log entry failed",
			success: false,
		});
	});

	it("lets metadata_custom keys override the named metadata slots", async () => {
		const entries: Array<{ metadata: Record<string, unknown> }> = [];
		const callback = loggingTool(
			{
				insertLog: async (entry: { metadata: Record<string, unknown> }) => {
					entries.push(entry);
					return { success: true };
				},
			},
			"insert_log",
		);
		await callback({
			metadata_trace_id: "from-param",
			metadata_custom: { traceId: "from-custom" },
		});
		assert.equal(entries[0]?.metadata.traceId, "from-custom");
	});

	it("defaults the method, status, and streaming flag and coerces numeric strings", () => {
		const schema = z.object(LOGGING_TOOL_SCHEMAS.insertLog);
		assert.deepEqual(schema.parse({}), {
			request_method: "post",
			response_status: 200,
			streaming_mode: false,
		});
		const coerced = schema.parse({
			response_status: "404",
			response_time: "12",
		});
		assert.equal(coerced.response_status, 404);
		assert.equal(coerced.response_time, 12);
	});
});

describe("log export schema guards", () => {
	const createSchema = z.object(LOGGING_TOOL_SCHEMAS.createLogExport);
	const updateSchema = z.object(LOGGING_TOOL_SCHEMAS.updateLogExport);

	it("requires the time range and requested fields on create", () => {
		assert.ok(createSchema.safeParse(LOG_EXPORT_BASE).success);
		for (const key of Object.keys(LOG_EXPORT_BASE)) {
			const { [key as keyof typeof LOG_EXPORT_BASE]: _omitted, ...rest } =
				LOG_EXPORT_BASE;
			assert.equal(
				createSchema.safeParse(rest).success,
				false,
				`create ${key}`,
			);
		}
	});

	it("accepts exactly the documented export fields", () => {
		const fields = [
			"id",
			"trace_id",
			"created_at",
			"request",
			"response",
			"is_success",
			"ai_org",
			"ai_model",
			"req_units",
			"res_units",
			"total_units",
			"request_url",
			"cost",
			"cost_currency",
			"response_time",
			"response_status_code",
			"mode",
			"config",
			"prompt_slug",
			"metadata",
			"api_key_id",
		];
		assert.ok(
			createSchema.safeParse({ ...LOG_EXPORT_BASE, requested_fields: fields })
				.success,
		);
		assert.ok(
			updateSchema.safeParse({ export_id: "e", requested_fields: fields })
				.success,
		);
		for (const field of ["user_id", "password", ""]) {
			assert.equal(
				createSchema.safeParse({
					...LOG_EXPORT_BASE,
					requested_fields: [field],
				}).success,
				false,
				`create ${field}`,
			);
			assert.equal(
				updateSchema.safeParse({ export_id: "e", requested_fields: [field] })
					.success,
				false,
				`update ${field}`,
			);
		}
	});

	it("keeps requested_fields optional on update and export_id required", () => {
		assert.ok(updateSchema.safeParse({ export_id: "e" }).success);
		assert.equal(updateSchema.safeParse({}).success, false);
	});

	it("coerces numeric strings and rejects fractional integers in the filters", () => {
		for (const [name, schema, base] of [
			["create", createSchema, LOG_EXPORT_BASE],
			["update", updateSchema, { export_id: "e" }],
		] as const) {
			for (const key of LOG_EXPORT_INT_KEYS) {
				const parsed = schema.parse({ ...base, [key]: "5" }) as Record<
					string,
					unknown
				>;
				assert.equal(parsed[key], 5, `${name} ${key} coerces`);
				assert.equal(
					schema.safeParse({ ...base, [key]: 1.5 }).success,
					false,
					`${name} ${key} is an integer`,
				);
			}
			for (const key of LOG_EXPORT_FLOAT_KEYS) {
				const parsed = schema.parse({ ...base, [key]: "0.5" }) as Record<
					string,
					unknown
				>;
				assert.equal(parsed[key], 0.5, `${name} ${key} coerces`);
			}
			assert.ok(schema.safeParse({ ...base, ai_model: ["a", "b"] }).success);
			assert.ok(schema.safeParse({ ...base, ai_model: "a" }).success);
			assert.equal(schema.safeParse({ ...base, ai_model: 3 }).success, false);
		}
	});

	it("requires export_id and workspace_id wherever the tool needs them", () => {
		const required: Array<[string, z.ZodRawShape, string]> = [
			["getLogExport", LOGGING_TOOL_SCHEMAS.getLogExport, "export_id"],
			["startLogExport", LOGGING_TOOL_SCHEMAS.startLogExport, "export_id"],
			["cancelLogExport", LOGGING_TOOL_SCHEMAS.cancelLogExport, "export_id"],
			["deleteLogExport", LOGGING_TOOL_SCHEMAS.deleteLogExport, "export_id"],
			[
				"downloadLogExport",
				LOGGING_TOOL_SCHEMAS.downloadLogExport,
				"export_id",
			],
			["updateLogExport", LOGGING_TOOL_SCHEMAS.updateLogExport, "export_id"],
			["listLogExports", LOGGING_TOOL_SCHEMAS.listLogExports, "workspace_id"],
			[
				"getLogExportFieldRestrictions",
				LOGGING_TOOL_SCHEMAS.getLogExportFieldRestrictions,
				"workspace_id",
			],
		];
		for (const [name, shape, key] of required) {
			const schema = z.object(shape);
			assert.equal(schema.safeParse({}).success, false, `${name} needs ${key}`);
			assert.ok(
				schema.safeParse({ [key]: "x" }).success,
				`${name} accepts ${key}`,
			);
		}
	});
});

describe("create_log_export guards", () => {
	it("forwards description and keeps falsy filter values such as page zero", async () => {
		const payloads: unknown[] = [];
		const callback = loggingTool(
			{
				createLogExport: async (payload: unknown) => {
					payloads.push(payload);
					return { id: "exp_1", total: 3, object: "export" };
				},
			},
			"create_log_export",
		);

		const result = parseToolResult(
			await callback({
				...LOG_EXPORT_BASE,
				workspace_id: "ws-1",
				description: "January export",
				current_page: 0,
				cost_min: 0,
				weighted_feedback_min: 0,
				status_code: "",
				ai_model: ["a", "b"],
				trace_id: undefined,
			}),
		);

		assert.deepEqual(payloads, [
			{
				workspace_id: "ws-1",
				description: "January export",
				filters: {
					time_of_generation_min: "2026-01-01",
					time_of_generation_max: "2026-01-31",
					current_page: 0,
					cost_min: 0,
					weighted_feedback_min: 0,
					status_code: "",
					ai_model: ["a", "b"],
				},
				requested_data: ["id"],
			},
		]);
		assert.deepEqual(result, {
			message: "Successfully created log export",
			id: "exp_1",
			total: 3,
			object: "export",
		});
	});

	it("keeps an empty time bound instead of dropping it", async () => {
		const payloads: Array<{ filters: Record<string, unknown> }> = [];
		const callback = loggingTool(
			{
				createLogExport: async (payload: {
					filters: Record<string, unknown>;
				}) => {
					payloads.push(payload);
					return { id: "e", total: 0, object: "export" };
				},
			},
			"create_log_export",
		);
		await callback({ ...LOG_EXPORT_BASE, time_min: "" });
		assert.equal(payloads[0]?.filters.time_of_generation_min, "");
	});
});

describe("log export read and lifecycle guards", () => {
	it("lists a workspace's exports with the curated fields and no organisation id", async () => {
		const calls: unknown[] = [];
		const callback = loggingTool(
			{
				listLogExports: async (params: unknown) => {
					calls.push(params);
					return {
						total: 5,
						object: "list",
						data: [
							{
								id: "exp_1",
								status: "completed",
								description: "Jan export",
								filters: { time_of_generation_min: "2026-01-01" },
								requested_data: ["id", "cost"],
								workspace_id: "ws_1",
								organisation_id: "org_1",
								created_at: "2026-01-01T00:00:00.000Z",
								last_updated_at: "2026-01-02T00:00:00.000Z",
								created_by: "user_1",
								signed_url: "https://storage.example.com/private",
							},
						],
					};
				},
			},
			"list_log_exports",
		);

		const result = parseToolResult(await callback({ workspace_id: "ws_1" }));
		assert.deepEqual(calls, [{ workspace_id: "ws_1" }]);
		assert.deepEqual(result, {
			total: 5,
			exports: [
				{
					id: "exp_1",
					status: "completed",
					description: "Jan export",
					filters: { time_of_generation_min: "2026-01-01" },
					requested_data: ["id", "cost"],
					workspace_id: "ws_1",
					created_at: "2026-01-01T00:00:00.000Z",
					last_updated_at: "2026-01-02T00:00:00.000Z",
					created_by: "user_1",
				},
			],
		});
	});

	it("returns one export with every curated field and nothing extra", async () => {
		const callback = loggingTool(
			{
				getLogExport: async (id: string) => ({
					id,
					status: "completed",
					description: "Jan export",
					filters: { time_of_generation_min: "2026-01-01" },
					requested_data: ["id", "cost"],
					organisation_id: "org_1",
					workspace_id: "ws_1",
					created_at: "2026-01-01T00:00:00.000Z",
					last_updated_at: "2026-01-02T00:00:00.000Z",
					created_by: "user_1",
					signed_url: "https://storage.example.com/private",
				}),
			},
			"get_log_export",
		);
		assert.deepEqual(parseToolResult(await callback({ export_id: "exp_1" })), {
			id: "exp_1",
			status: "completed",
			description: "Jan export",
			filters: { time_of_generation_min: "2026-01-01" },
			requested_data: ["id", "cost"],
			organisation_id: "org_1",
			workspace_id: "ws_1",
			created_at: "2026-01-01T00:00:00.000Z",
			last_updated_at: "2026-01-02T00:00:00.000Z",
			created_by: "user_1",
		});
	});

	it("echoes the service message and export id when starting and cancelling", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerLoggingTools(
				server as never,
				{
					logging: {
						startLogExport: async () => ({ message: "queued upstream" }),
						cancelLogExport: async () => ({ message: "stopped upstream" }),
					},
				} as never,
			);
		});
		const start = callbacks.get("start_log_export");
		const cancel = callbacks.get("cancel_log_export");
		assert.ok(start && cancel);

		assert.deepEqual(parseToolResult(await start({ export_id: "exp_7" })), {
			message: "queued upstream",
			export_id: "exp_7",
			status: "started",
		});
		assert.deepEqual(parseToolResult(await cancel({ export_id: "exp_8" })), {
			message: "stopped upstream",
			export_id: "exp_8",
			status: "cancelled",
		});
	});

	it("hands back the full signed link untouched and nothing else from the service", async () => {
		const calls: string[] = [];
		const signedUrl =
			"https://storage.example.com/exports/exp_1.csv?X-Signature=abc123&Expires=1767225600";
		const callback = loggingTool(
			{
				downloadLogExport: async (id: string) => {
					calls.push(id);
					return {
						signed_url: signedUrl,
						bucket: "internal-bucket",
						object_key: "org/exp_1.csv",
					};
				},
			},
			"download_log_export",
		);

		const result = parseToolResult(await callback({ export_id: "exp_1" }));
		assert.deepEqual(calls, ["exp_1"]);
		assert.deepEqual(result, {
			message: "Download URL generated successfully",
			export_id: "exp_1",
			signed_url: signedUrl,
		});
	});
});

describe("update_log_export guards", () => {
	it("reports the update with message, id, total, and object", async () => {
		const callback = loggingTool(
			{
				updateLogExport: async () => ({
					id: "exp_1",
					total: 9,
					object: "export",
				}),
			},
			"update_log_export",
		);
		assert.deepEqual(
			parseToolResult(
				await callback({ export_id: "exp_1", workspace_id: "w1" }),
			),
			{
				message: "Successfully updated log export",
				id: "exp_1",
				total: 9,
				object: "export",
			},
		);
	});

	it("omits an empty workspace id but forwards an empty field list", async () => {
		const calls: unknown[] = [];
		const callback = loggingTool(
			{
				updateLogExport: async (id: string, params: unknown) => {
					calls.push([id, params]);
					return { id, total: 0, object: "export" };
				},
			},
			"update_log_export",
		);
		await callback({
			export_id: "exp_1",
			workspace_id: "",
			requested_fields: [],
		});
		assert.deepEqual(calls, [["exp_1", { requested_data: [] }]]);
	});

	it("keeps falsy filters and empty time bounds and drops explicitly undefined ones", async () => {
		const calls: unknown[] = [];
		const callback = loggingTool(
			{
				updateLogExport: async (id: string, params: unknown) => {
					calls.push([id, params]);
					return { id, total: 0, object: "export" };
				},
			},
			"update_log_export",
		);
		await callback({
			export_id: "exp_1",
			current_page: 0,
			cost_max: 0,
			status_code: "",
			time_of_generation_min: "",
			trace_id: undefined,
			time_of_generation_max: undefined,
		});
		await assert.rejects(
			async () =>
				callback({
					export_id: "exp_2",
					cost_min: undefined,
					time_of_generation_min: undefined,
				}),
			/at least one field to update/,
		);
		assert.deepEqual(calls, [
			[
				"exp_1",
				{
					filters: {
						time_of_generation_min: "",
						current_page: 0,
						cost_max: 0,
						status_code: "",
					},
				},
			],
		]);
	});
});

// ---------------------------------------------------------------------------
// tracing.tools.ts — create_feedback payload assembly
// ---------------------------------------------------------------------------

describe("create_feedback payload assembly", () => {
	it("passes trace_id, value, weight, and metadata to the service", async () => {
		let receivedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerTracingTools(
				server as never,
				{
					tracing: {
						createFeedback: async (payload: unknown) => {
							receivedPayload = payload;
							return {
								status: "success",
								message: "ok",
								feedback_ids: ["fb_1"],
							};
						},
					},
				} as never,
			);
		});

		const callback = callbacks.get("create_feedback");
		assert.ok(callback, "expected create_feedback to be registered");

		await callback({
			trace_id: "trace-abc",
			value: 1,
			weight: 0.8,
			metadata: { source: "ui" },
		});

		assert.deepEqual(receivedPayload, {
			trace_id: "trace-abc",
			value: 1,
			weight: 0.8,
			metadata: { source: "ui" },
		});
	});

	it("returns status and feedback_ids in the success response", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerTracingTools(
				server as never,
				{
					tracing: {
						createFeedback: async () => ({
							status: "success" as const,
							message: "Feedback recorded",
							feedback_ids: ["fb_abc", "fb_def"],
						}),
					},
				} as never,
			);
		});

		const callback = callbacks.get("create_feedback");
		assert.ok(callback);

		const result = (await callback({
			trace_id: "trace-xyz",
			value: 0,
		})) as { content: Array<{ text: string }> };

		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			status?: string;
			feedback_ids?: string[];
		};
		assert.equal(payload.status, "success");
		assert.deepEqual(payload.feedback_ids, ["fb_abc", "fb_def"]);
	});
});

describe("update_feedback payload assembly", () => {
	it("passes id and update fields to the service", async () => {
		let receivedId: string | undefined;
		let receivedUpdate: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerTracingTools(
				server as never,
				{
					tracing: {
						updateFeedback: async (id: string, update: unknown) => {
							receivedId = id;
							receivedUpdate = update;
							return {
								status: "success",
								message: "ok",
								feedback_ids: ["fb_1"],
							};
						},
					},
				} as never,
			);
		});

		const callback = callbacks.get("update_feedback");
		assert.ok(callback, "expected update_feedback to be registered");

		await callback({ id: "fb/one two", value: 0, weight: 0.5 });

		assert.equal(receivedId, "fb/one two");
		assert.deepEqual(receivedUpdate, {
			value: 0,
			weight: 0.5,
			metadata: undefined,
		});
	});
});

describe("tracing service path encoding", () => {
	it("encodes feedback IDs containing slashes and spaces", async () => {
		const { TracingService } = await import(
			"../src/services/tracing.service.js"
		);

		const req = await captureServiceRequest(() =>
			new TracingService("test-key").updateFeedback("fb/one two", { value: 1 }),
		);
		assert.equal(req.method, "PUT");
		assert.equal(req.path, "/feedback/fb%2Fone%20two");
	});
});

// ---------------------------------------------------------------------------
// audit.tools.ts — list_audit_logs payload assembly + curated response shape
// ---------------------------------------------------------------------------

const AUDIT_FIXTURE = JSON.parse(
	readFileSync(
		join(
			dirname(fileURLToPath(import.meta.url)),
			"fixtures",
			"responses",
			"audit-logs-list.json",
		),
		"utf-8",
	),
) as { object: string; total: number; records: Array<Record<string, unknown>> };

describe("list_audit_logs payload assembly", () => {
	it("passes all filter parameters to the service", async () => {
		let receivedParams: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerAuditTools(
				server as never,
				{
					audit: {
						listAuditLogs: async (params: unknown) => {
							receivedParams = params;
							return { object: "analytics-graph", total: 0, records: [] };
						},
					},
				} as never,
			);
		});

		const callback = callbacks.get("list_audit_logs");
		assert.ok(callback, "expected list_audit_logs to be registered");

		const params = {
			start_time: "2026-01-01T00:00:00Z",
			end_time: "2026-01-31T23:59:59Z",
			organisation_id: "a1b2c3d4-e5f6-4a5b-8c7d-9e0f1a2b3c4d",
			workspace_id: "ws_1",
			user_id: "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
			user_type: "api_key",
			request_id: "req_1",
			method: "DELETE",
			uri: "/v1/virtual-keys/vk_123",
			client_ip: "203.0.113.10",
			country: "US",
			response_status_code: 403,
			action: "delete",
			resource_type: "virtual_key",
			current_page: 2,
			page_size: 50,
		};
		await callback(params);

		assert.deepEqual(receivedParams, params);
	});
});

describe("list_audit_logs curated response shape", () => {
	it("maps the published AuditLogObjectList records", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerAuditTools(
				server as never,
				{
					audit: { listAuditLogs: async () => AUDIT_FIXTURE },
				} as never,
			);
		});

		const callback = callbacks.get("list_audit_logs");
		assert.ok(callback);

		const result = (await callback({})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			total?: number;
			audit_logs?: Array<Record<string, unknown>>;
			object?: string;
			records?: unknown[];
			data?: unknown[];
		};

		assert.equal(payload.total, 2);
		assert.equal(payload.object, undefined, "raw 'object' should not appear");
		assert.equal(payload.records, undefined, "raw 'records' should not appear");
		assert.equal(payload.data, undefined);
		// The second fixture record carries an x-portkey-api-key header, which
		// the tool masks even though Portkey already shortened it.
		assert.deepEqual(payload.audit_logs, [
			AUDIT_FIXTURE.records[0],
			{
				...AUDIT_FIXTURE.records[1],
				request_headers: '{"x-portkey-api-key":"[REDACTED]"}',
			},
		]);
	});

	it("returns an empty list when the response omits records", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerAuditTools(
				server as never,
				{
					audit: { listAuditLogs: async () => ({ total: 0 }) },
				} as never,
			);
		});

		const callback = callbacks.get("list_audit_logs");
		assert.ok(callback);

		const result = (await callback({})) as { content: Array<{ text: string }> };
		const payload = JSON.parse(result.content[0]?.text || "{}") as {
			total?: number;
			audit_logs?: unknown[];
		};

		assert.equal(payload.total, 0);
		assert.deepEqual(payload.audit_logs, []);
	});
});

describe("list_audit_logs masks credential headers", () => {
	type AuditResult = {
		content: Array<{ text: string }>;
		structuredContent?: { audit_logs?: Array<Record<string, unknown>> };
	};

	async function listWith(
		records: Array<Record<string, unknown>>,
	): Promise<AuditResult> {
		const callbacks = registerToolCallbacks((server) => {
			registerAuditTools(
				server as never,
				{
					audit: {
						listAuditLogs: async () => ({ total: records.length, records }),
					},
				} as never,
			);
		});
		const callback = callbacks.get("list_audit_logs");
		assert.ok(callback);
		return (await callback({})) as AuditResult;
	}

	it("masks credential-named values in the request_headers string", async () => {
		const result = await listWith([
			{
				request_id: "req-1",
				request_body: '{"api_key":"BODY-KEPT"}',
				request_headers: JSON.stringify({
					Authorization: "Bearer SECRET-AUTH",
					"Content-Type": "application/json",
					"X-Portkey-Api-Key": "SECRET-PK-KEY",
					"x-portkey-virtual-key": "SECRET-VK",
					Cookie: "sid=SECRET-COOKIE",
					"x-portkey-trace-id": "trace-1",
				}),
			},
		]);

		const structured = JSON.stringify(result.structuredContent);
		for (const secret of [
			"SECRET-AUTH",
			"SECRET-PK-KEY",
			"SECRET-VK",
			"SECRET-COOKIE",
		]) {
			assert.ok(!result.content[0]?.text.includes(secret), `${secret} in text`);
			assert.ok(!structured.includes(secret), `${secret} in structuredContent`);
		}
		const record = result.structuredContent?.audit_logs?.[0];
		assert.equal(
			record?.request_headers,
			JSON.stringify({
				Authorization: "[REDACTED]",
				"Content-Type": "application/json",
				"X-Portkey-Api-Key": "[REDACTED]",
				"x-portkey-virtual-key": "[REDACTED]",
				Cookie: "[REDACTED]",
				"x-portkey-trace-id": "trace-1",
			}),
		);
		// The body is masked by credential-named field too (SR6, S6-12).
		assert.equal(record?.request_body, '{"api_key":"[REDACTED]"}');
		assert.deepEqual(
			JSON.parse(result.content[0]?.text ?? "{}"),
			JSON.parse(JSON.stringify(result.structuredContent)),
		);
	});

	it("leaves a request_headers string with no credential headers byte-identical", async () => {
		const original =
			'{ "Content-Type" : "application/json",\n "x-request-id":"r1" }';
		const result = await listWith([{ request_headers: original }]);

		assert.equal(
			result.structuredContent?.audit_logs?.[0]?.request_headers,
			original,
		);
	});

	it("masks an unparseable request_headers string whole and leaves valid JSON alone", async () => {
		const result = await listWith([
			{ request_headers: "Authorization: SECRET-RAW {not json" },
			{ request_headers: '["a","b"]' },
			{ request_headers: "null" },
			{ request_headers: "" },
			{ request_id: "no-headers" },
		]);

		const logs = result.structuredContent?.audit_logs ?? [];
		assert.equal(logs[0]?.request_headers, "[REDACTED]");
		assert.equal(logs[1]?.request_headers, '["a","b"]');
		assert.equal(logs[2]?.request_headers, "null");
		assert.equal(logs[3]?.request_headers, "");
		assert.equal(logs[4]?.request_headers, undefined);
	});
});

describe("delete_log_export", () => {
	it("deletes by ID and reports success without reading a response body", async () => {
		const calls: string[] = [];
		const callback = loggingTool(
			{
				deleteLogExport: async (id: string) => {
					calls.push(id);
				},
			},
			"delete_log_export",
		);

		assert.deepEqual(parseToolResult(await callback({ export_id: "exp_9" })), {
			message: "Successfully deleted log export",
			export_id: "exp_9",
			success: true,
		});
		assert.deepEqual(calls, ["exp_9"]);
	});

	it("surfaces the upstream error", async () => {
		const callback = loggingTool(
			{
				deleteLogExport: async () => {
					throw new Error("export is in progress");
				},
			},
			"delete_log_export",
		);
		await assert.rejects(
			() => callback({ export_id: "exp_9" }),
			/export is in progress/,
		);
	});
});

describe("log export requested_fields description", () => {
	it("names api_key_id on create and update", () => {
		for (const shape of [
			LOGGING_TOOL_SCHEMAS.createLogExport,
			LOGGING_TOOL_SCHEMAS.updateLogExport,
		]) {
			assert.match(
				String(shape.requested_fields.description),
				/metadata, api_key_id$/,
			);
		}
	});
});

describe("insert_log entries", () => {
	const schema = z.object(LOGGING_TOOL_SCHEMAS.insertLog);

	function setup() {
		const sent: unknown[] = [];
		const callback = loggingTool(
			{
				insertLog: async (body: unknown) => {
					sent.push(body);
					return { success: true };
				},
			},
			"insert_log",
		);
		return { sent, callback };
	}

	const built = (url: string, status: number) => ({
		request: {
			url,
			provider: undefined,
			method: "post",
			headers: undefined,
			body: undefined,
		},
		response: {
			status,
			headers: undefined,
			body: undefined,
			response_time: undefined,
			streamingMode: false,
		},
		metadata: {
			organization: undefined,
			user: undefined,
			traceId: undefined,
			spanId: undefined,
			spanName: undefined,
			parentSpanId: undefined,
		},
	});

	it("sends an array with per-entry defaults and reports the count", async () => {
		const { sent, callback } = setup();
		const params = schema.parse({
			entries: [
				{ request_url: "https://a.example.com" },
				{ request_url: "https://b.example.com", response_status: "404" },
			],
		});

		assert.deepEqual(parseToolResult(await callback(params)), {
			message: "Successfully inserted log entries",
			success: true,
			submitted: 2,
		});
		assert.deepEqual(sent, [
			[
				built("https://a.example.com", 200),
				built("https://b.example.com", 404),
			],
		]);
	});

	it("doesn't call a batch Portkey refused a success", async () => {
		const callback = loggingTool(
			{
				insertLog: async () => ({ success: false, message: "1 of 2 failed" }),
			},
			"insert_log",
		);
		assert.deepEqual(
			parseToolResult(await callback(schema.parse({ entries: [{}, {}] }))),
			{
				message:
					"Portkey reported that inserting the log entries failed: 1 of 2 failed",
				success: false,
				submitted: 2,
			},
		);
	});

	it("removes a later entry's secret from an echoed error", async () => {
		const key = "made-up-credential-0123456789";
		const callback = loggingTool(
			{
				insertLog: async () => {
					throw new Error(`bad entry: ${key}`);
				},
			},
			"insert_log",
		);
		await assert.rejects(
			() =>
				callback(
					schema.parse({
						entries: [{}, { request_headers: { "x-api-key": key } }],
					}),
				),
			(error: Error) =>
				/bad entry/.test(error.message) && !error.message.includes(key),
		);
	});

	it("still sends an array for one entry", async () => {
		const { sent, callback } = setup();
		await callback(
			schema.parse({ entries: [{ request_url: "https://a.example.com" }] }),
		);
		assert.deepEqual(sent, [[built("https://a.example.com", 200)]]);
	});

	it("keeps sending a single object without entries", async () => {
		const { sent, callback } = setup();
		await callback(schema.parse({ request_url: "https://a.example.com" }));
		assert.deepEqual(sent, [built("https://a.example.com", 200)]);
	});

	it("refuses entries together with a top-level log field", async () => {
		const { sent, callback } = setup();
		await assert.rejects(
			() =>
				callback(
					schema.parse({
						entries: [{}],
						request_url: "https://a.example.com",
						response_status: 500,
					}),
				),
			{
				message:
					"Pass entries or the single-log fields, not both. Move request_url, response_status into entries. Nothing was inserted.",
			},
		);
		assert.deepEqual(sent, []);
	});

	it("rejects an empty list, an unknown key and a bad value in an entry", () => {
		for (const entries of [
			[],
			[{ request_uri: "https://a.example.com" }],
			[{ response_status: "ok" }],
			["x"],
		]) {
			assert.equal(
				schema.safeParse({ entries }).success,
				false,
				JSON.stringify(entries),
			);
		}
	});
});

describe("usage limits next_usage_reset_at", () => {
	const AT = "2031-01-01T00:00:00Z";

	it("is carried on create and update", () => {
		assert.deepEqual(buildUsageLimits({ next_usage_reset_at: AT }), {
			type: "cost",
			periodic_reset: "monthly",
			next_usage_reset_at: AT,
		});
		assert.deepEqual(buildUsageLimitsUpdate({ next_usage_reset_at: AT }), {
			next_usage_reset_at: AT,
		});
	});

	it("wins over the stored one, also when the cadence changes", async () => {
		const stored = async () => ({
			type: "cost" as const,
			periodic_reset: "monthly",
			next_usage_reset_at: "2030-01-01T00:00:00Z",
		});
		assert.deepEqual(
			await mergeUsageLimitsUpdate(
				{ periodic_reset: "weekly", next_usage_reset_at: AT },
				stored,
			),
			{ type: "cost", periodic_reset: "weekly", next_usage_reset_at: AT },
		);
	});
});
