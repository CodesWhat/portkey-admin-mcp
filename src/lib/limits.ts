/**
 * Shared utility functions for building usage_limits and rate_limits objects.
 * Centralizes the construction logic to reduce code duplication across tool files.
 */

export const PERIODIC_RESET_DEFAULT = "monthly" as const;

export type PeriodicReset = "monthly" | "weekly";
export type UsageLimitType = "cost" | "tokens";

export interface UsageLimitsParams {
	credit_limit?: number;
	alert_threshold?: number;
	type?: UsageLimitType;
	periodic_reset?: PeriodicReset;
	periodic_reset_days?: number;
	next_usage_reset_at?: string;
}

export interface UsageLimits {
	type: UsageLimitType;
	credit_limit?: number;
	alert_threshold?: number;
	periodic_reset?: PeriodicReset;
	periodic_reset_days?: number;
	next_usage_reset_at?: string;
}

/**
 * Usage limits as they come back from the API. A resource can carry a custom
 * cadence as periodic_reset_days (with periodic_reset null), or none at all.
 * Older responses may also carry non-enum periodic_reset strings.
 */
export type ExistingUsageLimits = Omit<
	Partial<UsageLimits>,
	"periodic_reset" | "periodic_reset_days" | "next_usage_reset_at"
> & {
	periodic_reset?: string | null;
	periodic_reset_days?: number | null;
	next_usage_reset_at?: string | null;
};

export interface RateLimitWithUnit<
	U extends "rpm" | "rph" | "rpd" = "rpm" | "rph" | "rpd",
> {
	type: "requests";
	unit: U;
	value: number;
}

export type RateLimitRpm = RateLimitWithUnit<"rpm">;

/**
 * periodic_reset and periodic_reset_days are mutually exclusive in the API.
 */
export function assertResetCadenceExclusive(params: {
	periodic_reset?: unknown;
	periodic_reset_days?: unknown;
}): void {
	if (
		params.periodic_reset !== undefined &&
		params.periodic_reset_days !== undefined
	) {
		throw new Error(
			"periodic_reset and periodic_reset_days are mutually exclusive",
		);
	}
}

function hasUsageLimitInput(params: UsageLimitsParams): boolean {
	return (
		params.credit_limit !== undefined ||
		params.alert_threshold !== undefined ||
		params.type !== undefined ||
		params.periodic_reset !== undefined ||
		params.periodic_reset_days !== undefined ||
		params.next_usage_reset_at !== undefined
	);
}

function copyDefinedUsageLimitFields(
	params: UsageLimitsParams,
	limits: Partial<UsageLimits>,
): Partial<UsageLimits> {
	if (params.type !== undefined) {
		limits.type = params.type;
	}
	if (params.periodic_reset !== undefined) {
		limits.periodic_reset = params.periodic_reset;
	}
	if (params.periodic_reset_days !== undefined) {
		limits.periodic_reset_days = params.periodic_reset_days;
	}
	if (params.credit_limit !== undefined) {
		limits.credit_limit = params.credit_limit;
	}
	if (params.alert_threshold !== undefined) {
		limits.alert_threshold = params.alert_threshold;
	}
	if (params.next_usage_reset_at !== undefined) {
		limits.next_usage_reset_at = params.next_usage_reset_at;
	}
	return limits;
}

/**
 * Builds a usage_limits object for a create call if any limit
 * parameter is provided. Omitted type and periodic_reset fall back to the
 * create defaults (cost, monthly).
 * Uses explicit undefined checks to allow setting values to 0.
 * Only includes defined fields to avoid sending undefined values to the API.
 */
export function buildUsageLimits(
	params: UsageLimitsParams,
): Partial<UsageLimits> | undefined {
	if (!hasUsageLimitInput(params)) {
		return undefined;
	}
	// periodic_reset and periodic_reset_days are mutually exclusive, so the
	// monthly default only applies when the caller picked no cadence at all.
	return copyDefinedUsageLimitFields(
		params,
		params.periodic_reset_days !== undefined
			? { type: "cost" }
			: { type: "cost", periodic_reset: PERIODIC_RESET_DEFAULT },
	);
}

/**
 * Builds a usage_limits object for an update call. Unlike the create builder it
 * applies no defaults, so a field the caller didn't supply is never invented.
 */
export function buildUsageLimitsUpdate(
	params: UsageLimitsParams,
): Partial<UsageLimits> | undefined {
	if (!hasUsageLimitInput(params)) {
		return undefined;
	}
	return copyDefinedUsageLimitFields(params, {});
}

/**
 * Merges the usage-limit fields an update supplies onto the limits a resource
 * already has, so changing the alert threshold doesn't reset the type, credit
 * limit or cadence. The existing limits are read only when the update supplies
 * at least one limit field. A resource with no limits yet gets the create
 * defaults for whatever the caller leaves out.
 */
export async function mergeUsageLimitsUpdate(
	supplied: Partial<UsageLimits> | undefined,
	readExisting: () => Promise<ExistingUsageLimits | null | undefined>,
): Promise<ExistingUsageLimits | undefined> {
	if (supplied === undefined) {
		return undefined;
	}
	const existing = await readExisting();
	const base: ExistingUsageLimits = existing
		? {}
		: supplied.periodic_reset_days !== undefined
			? { type: "cost" }
			: { type: "cost", periodic_reset: PERIODIC_RESET_DEFAULT };
	if (existing) {
		for (const key of [
			"type",
			"credit_limit",
			"alert_threshold",
			"periodic_reset",
			"periodic_reset_days",
		] as const) {
			if (existing[key] !== undefined) {
				Object.assign(base, { [key]: existing[key] });
			}
		}
		// A stored next_usage_reset_at is kept while the cadence is unchanged, so
		// Portkey doesn't work out a new date. Only a future one is sent, since
		// its docs don't say what a past one does.
		const sameCadence = (
			["periodic_reset", "periodic_reset_days"] as const
		).every(
			(key) => supplied[key] === undefined || supplied[key] === existing[key],
		);
		const nextReset = existing.next_usage_reset_at;
		if (sameCadence && nextReset && Date.parse(nextReset) > Date.now()) {
			base.next_usage_reset_at = nextReset;
		}
		// periodic_reset and periodic_reset_days are mutually exclusive: a
		// supplied periodic_reset replaces inherited days, and inherited days
		// mean periodic_reset is omitted, not null.
		if (supplied.periodic_reset !== undefined) {
			delete base.periodic_reset_days;
		} else if (supplied.periodic_reset_days !== undefined) {
			delete base.periodic_reset;
		} else if (
			base.periodic_reset_days !== undefined &&
			base.periodic_reset_days !== null
		) {
			delete base.periodic_reset;
		}
	}
	return { ...base, ...supplied };
}

/**
 * Builds a rate_limits array for RPM-only rate limits.
 * Convenience function for the common case where only rpm is used.
 */
export function buildRateLimitsRpm(
	rpmValue: number | undefined,
): RateLimitRpm[] | undefined {
	if (rpmValue !== undefined) {
		return buildRateLimits({ value: rpmValue, unit: "rpm" });
	}
	return undefined;
}

/**
 * Builds a rate_limits array with a configurable unit.
 * Used by providers which support rpm, rph, and rpd.
 */
export function buildRateLimits<U extends "rpm" | "rph" | "rpd">(params: {
	value: number;
	unit: U;
}): RateLimitWithUnit<U>[] {
	return [
		{
			type: "requests",
			unit: params.unit,
			value: params.value,
		},
	];
}

/** An update takes the whole array or the flat requests field, not both. */
export function assertOneRateLimitForm(
	rateLimits: unknown,
	flatName: string,
	flatValue: unknown,
): void {
	if (rateLimits !== undefined && flatValue !== undefined) {
		throw new Error(`Pass rate_limits or ${flatName}, not both`);
	}
}

/**
 * The stored rate limits with the one entry a flat request limit names (type
 * requests, same unit) set to the new value, or added. Its other fields, token
 * limits and other windows stay as stored.
 */
export function mergeRequestRateLimit<
	T extends { type?: string; unit?: string; value?: number },
>(
	existing: readonly T[] | null | undefined,
	supplied: RateLimitWithUnit,
): Array<T | RateLimitWithUnit> {
	const stored = existing ?? [];
	const matches = (limit: T) =>
		limit.type === supplied.type && limit.unit === supplied.unit;
	return stored.some(matches)
		? stored.map((limit) =>
				matches(limit) ? { ...limit, ...supplied } : limit,
			)
		: [...stored, supplied];
}
