import { isRecord } from "./type-guards.js";

export type JsonChangeOp = "add" | "remove" | "replace";

export interface JsonChange {
	path: string;
	op: JsonChangeOp;
	before?: unknown;
	after?: unknown;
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

function walk(
	before: unknown,
	after: unknown,
	path: string,
	out: JsonChange[],
): void {
	if (before === undefined && after === undefined) return;
	if (before === undefined) {
		out.push({ path, op: "add", after });
		return;
	}
	if (after === undefined) {
		out.push({ path, op: "remove", before });
		return;
	}

	if (Array.isArray(before) && Array.isArray(after)) {
		const shared = Math.min(before.length, after.length);
		for (let i = 0; i < shared; i++) {
			walk(before[i], after[i], joinIndex(path, i), out);
		}
		for (let i = shared; i < after.length; i++) {
			out.push({ path: joinIndex(path, i), op: "add", after: after[i] });
		}
		for (let i = shared; i < before.length; i++) {
			out.push({ path: joinIndex(path, i), op: "remove", before: before[i] });
		}
		return;
	}

	if (isRecord(before) && isRecord(after)) {
		if (Array.isArray(before) || Array.isArray(after)) {
			out.push({ path, op: "replace", before, after });
			return;
		}
		const keys = new Set([...definedKeys(before), ...definedKeys(after)]);
		for (const key of [...keys].sort(compareKeys)) {
			walk(before[key], after[key], joinKey(path, key), out);
		}
		return;
	}

	// Primitives, null, and any mismatch of kind (object vs array, null vs
	// object, string vs number) replace the value at this path as a whole.
	if (before !== after) out.push({ path, op: "replace", before, after });
}

/**
 * Structural diff of two JSON values. Objects compare by key in sorted order,
 * arrays by index, with length changes recorded as add or remove entries at
 * the tail. A key holding `undefined` counts as absent, while `null` is a
 * value, so null versus absent is an add or remove. A change of kind (object
 * to array, null to object, string to number) is one replace at that path.
 * The root path is the empty string.
 */
export function diffJson(before: unknown, after: unknown): JsonChange[] {
	const changes: JsonChange[] = [];
	walk(before, after, "", changes);
	return changes;
}
