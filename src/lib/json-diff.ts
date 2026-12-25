import { isRecord } from "./type-guards.js";

export type JsonChangeOp = "add" | "remove" | "replace";

export interface JsonChange {
	path: string;
	op: JsonChangeOp;
	before?: unknown;
	after?: unknown;
}

/**
 * Optional output masking. Once the walk enters a key for which
 * `isSensitiveKey` is true, every change at or below it reports `mask(value)`
 * for its before/after; all other reported values go through `redact`, which
 * also gets the object key the value sits under (undefined at the root and for
 * an array element) so a key-aware redactor can treat `url` differently from
 * `name`.
 */
export interface DiffJsonOptions {
	isSensitiveKey?: (key: string) => boolean;
	mask?: (value: unknown, key?: string) => unknown;
	redact?: (value: unknown, key?: string) => unknown;
	/** Stop walking once this many changes are collected. Unbounded when unset. */
	maxChanges?: number;
	/**
	 * Stop walking once the estimated size of the collected changes (path
	 * lengths plus a capped size bound for each before/after value) passes this.
	 * Unbounded when unset.
	 */
	maxBytes?: number;
}

export interface BoundedJsonDiff {
	changes: JsonChange[];
	/** True when the walk stopped at a budget; `changes` holds what fit. */
	truncated: boolean;
}

/** Default budget for a diff that lands in a tool result. */
export const DIFF_MAX_CHANGES = 5000;
export const DIFF_MAX_BYTES = 256 * 1024;

interface WalkState {
	out: JsonChange[];
	options: DiffJsonOptions;
	bytes: number;
	truncated: boolean;
}

const SCALAR_BYTES = 8;

/** Rough size of a value, abandoned once it passes `cap` (or `depth` runs out). */
function estimateBytes(value: unknown, cap: number, depth = 0): number {
	if (typeof value === "string") return value.length + 2;
	if (typeof value !== "object" || value === null) return SCALAR_BYTES;
	if (depth >= 64) return cap + 1;
	let total = 2;
	if (Array.isArray(value)) {
		for (const item of value) {
			total += 1 + estimateBytes(item, cap - total, depth + 1);
			if (total > cap) return total;
		}
		return total;
	}
	for (const key of Object.keys(value)) {
		total +=
			key.length +
			4 +
			estimateBytes(
				(value as Record<string, unknown>)[key],
				cap - total,
				depth + 1,
			);
		if (total > cap) return total;
	}
	return total;
}

const PLAIN_KEY = /^[A-Za-z_$][\w$-]*$/;

function joinKey(parent: string, key: string): string {
	if (PLAIN_KEY.test(key)) return parent === "" ? key : `${parent}.${key}`;
	return `${parent}[${JSON.stringify(key)}]`;
}

function joinIndex(parent: string, index: number): string {
	return `${parent}[${index}]`;
}

function compareKeys(a: string, b: string): number {
	if (a < b) return -1;
	return a > b ? 1 : 0;
}

function definedKeys(value: Record<string, unknown>): string[] {
	return Object.keys(value)
		.filter((key) => value[key] !== undefined)
		.sort(compareKeys);
}

function ownValue(value: Record<string, unknown>, key: string): unknown {
	return Object.hasOwn(value, key) ? value[key] : undefined;
}

function emit(
	state: WalkState,
	sensitive: boolean,
	path: string,
	op: JsonChangeOp,
	before: unknown,
	after: unknown,
	key: string | undefined,
): void {
	if (state.truncated) return;
	const { mask, redact, maxChanges, maxBytes } = state.options;
	if (maxChanges !== undefined && state.out.length >= maxChanges) {
		state.truncated = true;
		return;
	}
	if (maxBytes !== undefined) {
		const room = maxBytes - state.bytes;
		const cost =
			path.length +
			16 +
			(op === "add" ? 0 : estimateBytes(before, room)) +
			(op === "remove" ? 0 : estimateBytes(after, room));
		if (cost > room) {
			state.truncated = true;
			return;
		}
		state.bytes += cost;
	}
	const show = (value: unknown): unknown => {
		if (sensitive && mask) return mask(value, key);
		return redact ? redact(value, key) : value;
	};
	const change: JsonChange = { path, op };
	if (op !== "add") change.before = show(before);
	if (op !== "remove") change.after = show(after);
	state.out.push(change);
}

function walk(
	before: unknown,
	after: unknown,
	path: string,
	sensitive: boolean,
	state: WalkState,
	key: string | undefined,
): void {
	if (state.truncated) return;
	if (before === undefined && after === undefined) return;
	if (before === undefined) {
		emit(state, sensitive, path, "add", before, after, key);
		return;
	}
	if (after === undefined) {
		emit(state, sensitive, path, "remove", before, after, key);
		return;
	}

	if (Array.isArray(before) && Array.isArray(after)) {
		const shared = Math.min(before.length, after.length);
		for (let i = 0; i < shared && !state.truncated; i++) {
			walk(
				before[i],
				after[i],
				joinIndex(path, i),
				sensitive,
				state,
				undefined,
			);
		}
		for (let i = shared; i < after.length && !state.truncated; i++) {
			emit(
				state,
				sensitive,
				joinIndex(path, i),
				"add",
				undefined,
				after[i],
				undefined,
			);
		}
		for (let i = shared; i < before.length && !state.truncated; i++) {
			emit(
				state,
				sensitive,
				joinIndex(path, i),
				"remove",
				before[i],
				undefined,
				undefined,
			);
		}
		return;
	}

	if (isRecord(before) && isRecord(after)) {
		if (Array.isArray(before) || Array.isArray(after)) {
			emit(state, sensitive, path, "replace", before, after, key);
			return;
		}
		const keys = new Set([...definedKeys(before), ...definedKeys(after)]);
		const { isSensitiveKey } = state.options;
		for (const key of [...keys].sort(compareKeys)) {
			if (state.truncated) return;
			// A key only one side owns reads as absent on the other, not as the
			// inherited `toString`, `constructor` or `__proto__` of Object.prototype.
			walk(
				ownValue(before, key),
				ownValue(after, key),
				joinKey(path, key),
				sensitive || (isSensitiveKey?.(key) ?? false),
				state,
				// Below a sensitive key the name is dropped, so `mask` is told a key
				// only for a change at the sensitive key itself.
				sensitive ? undefined : key,
			);
		}
		return;
	}

	// Primitives, null, and any mismatch of kind (object vs array, null vs
	// object, string vs number) replace the value at this path as a whole.
	if (before !== after) {
		emit(state, sensitive, path, "replace", before, after, key);
	}
}

/**
 * Structural diff of two JSON values. Objects compare by key in sorted order,
 * arrays by index, with length changes recorded as add or remove entries at
 * the tail. A key holding `undefined` counts as absent, while `null` is a
 * value, so null versus absent is an add or remove. A change of kind (object
 * to array, null to object, string to number) is one replace at that path.
 * The root path is the empty string.
 */
export function diffJson(
	before: unknown,
	after: unknown,
	options: DiffJsonOptions = {},
): JsonChange[] {
	return diffJsonBounded(before, after, options).changes;
}

/**
 * Same walk as `diffJson`, but reports whether `maxChanges` or `maxBytes`
 * stopped it. The changes returned are the first ones in walk order.
 */
export function diffJsonBounded(
	before: unknown,
	after: unknown,
	options: DiffJsonOptions = {},
): BoundedJsonDiff {
	const state: WalkState = { out: [], options, bytes: 0, truncated: false };
	walk(before, after, "", false, state, undefined);
	return { changes: state.out, truncated: state.truncated };
}
