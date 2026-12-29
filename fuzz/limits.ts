import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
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

// Coverage-guided fuzz target for the usage and rate limit builders in
// src/lib/limits.ts. The caller's tool arguments and the limits the API
// returned for the resource meet in mergeUsageLimitsUpdate, so the existing
// limits carry null cadences, non-enum periodic_reset strings, a server
// computed next_usage_reset_at and explicitly undefined members.
//
// Invariants (the oracle spells the contract out per field, not as a copy of
// the merge):
//   - Nothing throws except assertResetCadenceExclusive, which throws exactly
//     when both cadence fields are defined.
//   - Neither input is mutated.
//   - buildUsageLimits and buildUsageLimitsUpdate return undefined exactly
//     when no limit field is defined, copy every defined field (0 included)
//     and invent nothing but the create defaults (cost, and monthly unless a
//     day count is given).
//   - mergeUsageLimitsUpdate reads the existing limits once, and only when
//     the update supplies something. Supplied fields win, the rest carry
//     over, a supplied cadence replaces the other cadence field, and inherited
//     days drop an inherited periodic_reset. A failing read rejects with that
//     same error.
//   - next_usage_reset_at is carried, as the same string, only when every
//     supplied cadence field is undefined or === the stored one and the stored
//     date parses to a time in the future. Otherwise it is absent. The builders
//     never produce it.
//   - buildRateLimits and buildRateLimitsRpm wrap the value and unit as is.

const KEYS = [
	"type",
	"credit_limit",
	"alert_threshold",
	"periodic_reset",
	"periodic_reset_days",
] as const;

const NUMBERS = [
	0,
	-0,
	1,
	-1,
	0.5,
	30,
	Number.MAX_SAFE_INTEGER,
	Number.MIN_SAFE_INTEGER,
	Number.POSITIVE_INFINITY,
	Number.NaN,
];
const RESETS = ["monthly", "weekly", "daily", "", "__proto__", "constructor"];
const TYPES = ["cost", "tokens", "other", "__proto__"];
// Stored reset dates: far ahead, long past, unparseable and null.
const RESET_DATES = [
	"2999-01-01T00:00:00.000Z",
	"9999-12-31",
	"2000-01-01T00:00:00.000Z",
	"1970-01-01",
	"",
	"soon",
	"2999-13-45",
	null,
];
const DAY_MS = 86_400_000;
const POLLUTED_EXISTING =
	'{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}}}';

function assertNoPollution(): void {
	assert.equal(({} as Record<string, unknown>).polluted, undefined);
	assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
}

function pickNumber(input: FuzzedDataProvider): number {
	return input.consumeBoolean()
		? (NUMBERS[input.consumeIntegralInRange(0, NUMBERS.length - 1)] ?? 0)
		: input.consumeIntegralInRange(-100000, 100000);
}

function pickFrom(input: FuzzedDataProvider, pool: string[]): string {
	return input.consumeBoolean()
		? (pool[input.consumeIntegralInRange(0, pool.length - 1)] ?? "")
		: input.consumeString(6);
}

// A random string can parse as a date. One close to now is replaced, so the
// time a run takes can't change which side of now it falls on.
function randomDate(input: FuzzedDataProvider): string {
	const random = input.consumeString(12);
	return Math.abs(Date.parse(random) - Date.now()) < DAY_MS ? "soon" : random;
}

// Swaps the stored random string for a fixed date in most runs. It draws after
// everything else, so the committed seeds keep their meaning.
function fixResetDate(
	input: FuzzedDataProvider,
	existing: ExistingUsageLimits | null | undefined,
): void {
	const pick = input.consumeIntegralInRange(0, RESET_DATES.length);
	if (pick > 0 && existing && "next_usage_reset_at" in existing) {
		existing.next_usage_reset_at = RESET_DATES[pick - 1];
	}
}

function params(input: FuzzedDataProvider): UsageLimitsParams {
	const out: Record<string, unknown> = {};
	// A member is sometimes present with the value undefined.
	const slot = (): number => input.consumeIntegralInRange(0, 2);
	let state = slot();
	if (state > 0) out.credit_limit = state === 1 ? pickNumber(input) : undefined;
	state = slot();
	if (state > 0)
		out.alert_threshold = state === 1 ? pickNumber(input) : undefined;
	state = slot();
	if (state > 0) out.type = state === 1 ? pickFrom(input, TYPES) : undefined;
	state = slot();
	if (state > 0)
		out.periodic_reset = state === 1 ? pickFrom(input, RESETS) : undefined;
	state = slot();
	if (state > 0)
		out.periodic_reset_days = state === 1 ? pickNumber(input) : undefined;
	return out as UsageLimitsParams;
}

function existingLimits(
	input: FuzzedDataProvider,
	polluted: boolean,
): ExistingUsageLimits | null | undefined {
	const kind = input.consumeIntegralInRange(0, 5);
	if (kind === 0) return null;
	if (kind === 1) return undefined;
	// JSON.parse makes __proto__ an own key, which an object literal never does.
	const out: Record<string, unknown> = polluted
		? (JSON.parse(POLLUTED_EXISTING) as Record<string, unknown>)
		: {};
	if (input.consumeBoolean()) out.type = pickFrom(input, TYPES);
	if (input.consumeBoolean()) out.credit_limit = pickNumber(input);
	if (input.consumeBoolean()) out.alert_threshold = pickNumber(input);
	const reset = input.consumeIntegralInRange(0, 3);
	if (reset === 1) out.periodic_reset = pickFrom(input, RESETS);
	if (reset === 2) out.periodic_reset = null;
	if (reset === 3) out.periodic_reset = undefined;
	const days = input.consumeIntegralInRange(0, 3);
	if (days === 1) out.periodic_reset_days = pickNumber(input);
	if (days === 2) out.periodic_reset_days = null;
	if (days === 3) out.periodic_reset_days = undefined;
	if (input.consumeBoolean()) {
		out.next_usage_reset_at = randomDate(input);
	}
	return out as ExistingUsageLimits;
}

function definedKeys(value: object): string[] {
	return Object.entries(value)
		.filter(([, member]) => member !== undefined)
		.map(([key]) => key);
}

function snapshot(value: unknown): string {
	// Object.is keeps NaN and -0 apart, so spell the members out.
	return JSON.stringify(value, (_key, member) =>
		typeof member === "number" && !Number.isFinite(member)
			? `n:${String(member)}`
			: Object.is(member, -0)
				? "n:-0"
				: member === undefined
					? "u:"
					: member,
	);
}

function checkBuild(
	input: FuzzedDataProvider,
	build: (p: UsageLimitsParams) => Record<string, unknown> | undefined,
	createDefaults: boolean,
): void {
	const given = params(input);
	const before = snapshot(given);
	const built = build(given);
	assert.equal(snapshot(given), before, "params mutated");
	const defined = definedKeys(given);
	if (defined.length === 0) {
		assert.equal(built, undefined, "built limits from nothing");
		return;
	}
	assert.ok(built !== undefined, "dropped the supplied limits");
	for (const key of KEYS) {
		const supplied = (given as Record<string, unknown>)[key];
		if (supplied !== undefined) {
			assert.ok(Object.hasOwn(built, key), `lost ${key}`);
			assert.ok(Object.is(built[key], supplied), `changed ${key}`);
		}
	}
	const extras = definedKeys(built).filter((key) => !defined.includes(key));
	const expectedExtras: string[] = [];
	if (createDefaults) {
		if (given.type === undefined) expectedExtras.push("type");
		if (
			given.periodic_reset === undefined &&
			given.periodic_reset_days === undefined
		) {
			expectedExtras.push("periodic_reset");
		}
	}
	assert.deepEqual(extras.sort(), expectedExtras.sort(), "invented fields");
	if (given.type === undefined && createDefaults) {
		assert.equal(built.type, "cost");
	}
	if (expectedExtras.includes("periodic_reset")) {
		assert.equal(built.periodic_reset, "monthly");
	}
	for (const key of Object.keys(built)) {
		assert.ok(
			(KEYS as readonly string[]).includes(key),
			`unknown member ${key}`,
		);
	}
}

async function checkMerge(input: FuzzedDataProvider): Promise<void> {
	const polluted = input.consumeIntegralInRange(0, 3) === 3;
	const rawSupplied = input.consumeBoolean()
		? buildUsageLimitsUpdate(params(input))
		: buildUsageLimits(params(input));
	const existing = existingLimits(input, polluted);
	const failRead = input.consumeIntegralInRange(0, 9) === 0;
	fixResetDate(input, existing);
	const suppliedBefore = snapshot(rawSupplied);
	const existingBefore = snapshot(existing);
	let reads = 0;
	const failure = new Error("read failed");
	const read = async () => {
		reads += 1;
		if (failRead) throw failure;
		return existing;
	};

	if (rawSupplied === undefined) {
		assert.equal(await mergeUsageLimitsUpdate(undefined, read), undefined);
		assert.equal(reads, 0, "read the existing limits for nothing");
		return;
	}
	if (failRead) {
		await assert.rejects(
			mergeUsageLimitsUpdate(rawSupplied, read),
			(error) => error === failure,
		);
		assert.equal(reads, 1);
		return;
	}

	const merged = await mergeUsageLimitsUpdate(rawSupplied, read);
	assert.equal(reads, 1, "existing limits not read exactly once");
	assert.equal(snapshot(rawSupplied), suppliedBefore, "supplied mutated");
	assert.equal(snapshot(existing), existingBefore, "existing mutated");
	assert.ok(merged !== undefined);
	const result = merged as Record<string, unknown>;
	for (const key of ["__proto__", "constructor"]) {
		assert.equal(Object.hasOwn(result, key), false, `copied own ${key}`);
	}
	for (const key of Object.keys(result)) {
		assert.ok(
			key === "next_usage_reset_at" ||
				(KEYS as readonly string[]).includes(key),
			`carried ${key} over`,
		);
	}

	const supplied = rawSupplied as Record<string, unknown>;
	const old = (existing ?? undefined) as Record<string, unknown> | undefined;
	const expected: Record<string, unknown> = {};

	// Fields with no cadence rule: supplied wins, then existing, then the
	// create default for a resource with no limits.
	expected.type =
		supplied.type !== undefined ? supplied.type : old ? old.type : "cost";
	for (const key of ["credit_limit", "alert_threshold"]) {
		expected[key] = supplied[key] !== undefined ? supplied[key] : old?.[key];
	}

	// Cadence: a supplied field replaces the other one; with neither supplied,
	// inherited days beat an inherited periodic_reset.
	if (supplied.periodic_reset_days !== undefined) {
		expected.periodic_reset_days = supplied.periodic_reset_days;
	} else if (supplied.periodic_reset !== undefined) {
		expected.periodic_reset_days = undefined;
	} else {
		expected.periodic_reset_days = old?.periodic_reset_days;
	}
	if (supplied.periodic_reset !== undefined) {
		expected.periodic_reset = supplied.periodic_reset;
	} else if (supplied.periodic_reset_days !== undefined) {
		expected.periodic_reset = undefined;
	} else if (!old) {
		expected.periodic_reset = "monthly";
	} else if (
		old.periodic_reset_days !== undefined &&
		old.periodic_reset_days !== null
	) {
		expected.periodic_reset = undefined;
	} else {
		expected.periodic_reset = old.periodic_reset;
	}

	const sameCadence = ["periodic_reset", "periodic_reset_days"].every(
		(key) => supplied[key] === undefined || supplied[key] === old?.[key],
	);
	const nextReset = old?.next_usage_reset_at;
	if (
		sameCadence &&
		typeof nextReset === "string" &&
		Date.parse(nextReset) > Date.now()
	) {
		assert.equal(result.next_usage_reset_at, nextReset, "lost the reset date");
	} else {
		assert.equal(
			Object.hasOwn(result, "next_usage_reset_at"),
			false,
			"carried next_usage_reset_at over",
		);
	}

	for (const key of KEYS) {
		const want = expected[key];
		if (want === undefined) {
			assert.ok(
				!Object.hasOwn(result, key) || result[key] === undefined,
				`${key} should be absent, got ${snapshot(result[key])}`,
			);
		} else {
			assert.ok(
				Object.is(result[key], want),
				`${key}: got ${snapshot(result[key])}, want ${snapshot(want)}`,
			);
		}
	}
}

export async function fuzz(data: Buffer): Promise<void> {
	const input = new FuzzedDataProvider(data);
	const mode = input.consumeIntegralInRange(0, 3);
	if (mode === 0) {
		await checkMerge(input);
		assertNoPollution();
		return;
	}
	if (mode === 1) {
		checkBuild(input, (p) => buildUsageLimits(p), true);
		checkBuild(input, (p) => buildUsageLimitsUpdate(p), false);
		return;
	}
	if (mode === 2) {
		const first = params(input);
		const second = params(input);
		const both = {
			...first,
			periodic_reset: second.periodic_reset,
			periodic_reset_days: second.periodic_reset_days,
		};
		const clash =
			both.periodic_reset !== undefined &&
			both.periodic_reset_days !== undefined;
		if (clash) {
			assert.throws(() => assertResetCadenceExclusive(both), {
				message:
					"periodic_reset and periodic_reset_days are mutually exclusive",
			});
		} else {
			assert.doesNotThrow(() => assertResetCadenceExclusive(both));
		}
		return;
	}
	const value = pickNumber(input);
	const unit = (["rpm", "rph", "rpd"] as const)[
		input.consumeIntegralInRange(0, 2)
	] as "rpm" | "rph" | "rpd";
	const limits = buildRateLimits({ value, unit });
	assert.equal(limits.length, 1);
	assert.equal(limits[0]?.type, "requests");
	assert.equal(limits[0]?.unit, unit);
	assert.ok(Object.is(limits[0]?.value, value));
	const rpm = buildRateLimitsRpm(input.consumeBoolean() ? value : undefined);
	if (rpm !== undefined) {
		assert.deepEqual(rpm, [{ type: "requests", unit: "rpm", value }]);
	}
}
