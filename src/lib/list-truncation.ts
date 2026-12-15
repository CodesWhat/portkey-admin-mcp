/**
 * Helpers for returning the largest fitting prefix of an over-cap list result.
 *
 * The tool result wrapper (src/tools/index.ts) uses these to find the list in
 * a success payload, cut it to its first n items without changing any other
 * field, and work out the paging call that continues from item n.
 */

/** Names a non-list tool may use for its one list field. */
const LIST_FIELD_NAMES: ReadonlySet<string> = new Set([
	"data",
	"items",
	"results",
]);

/** Where the items sit inside a success payload, and what they are. */
export interface ListPayload {
	/** Name of the array field, or undefined when the payload is itself the array. */
	field: string | undefined;
	items: readonly unknown[];
	/** Upstream `total` when the payload is an object that carries a number. */
	total: number | undefined;
}

function isListItem(value: unknown): boolean {
	if (value === null) return true;
	const type = typeof value;
	if (type === "object") return !Array.isArray(value);
	return type === "string" || type === "number" || type === "boolean";
}

function allListItems(items: readonly unknown[]): boolean {
	for (const item of items) {
		if (!isListItem(item)) return false;
	}
	return true;
}

/**
 * A payload is list-shaped when it is a top-level array, or an object with
 * exactly one array-valued field. For `list_*` tools that field can have any
 * name (most return `{ total, configurations: [...] }`); for every other tool
 * it must be `data`, `items` or `results`, so a `get_*` result with an incidental
 * array is never cut. Elements must be objects or primitives.
 */
export function findListPayload(
	toolName: string,
	payload: unknown,
): ListPayload | undefined {
	if (Array.isArray(payload)) {
		return allListItems(payload)
			? { field: undefined, items: payload, total: undefined }
			: undefined;
	}
	if (typeof payload !== "object" || payload === null) return undefined;

	const record = payload as Record<string, unknown>;
	const anyName = toolName.startsWith("list_");
	const candidates = Object.entries(record).filter(
		([key, value]) =>
			Array.isArray(value) && (anyName || LIST_FIELD_NAMES.has(key)),
	);
	// A second array field of any kind makes it ambiguous which one is "the" list.
	const arrayFields = Object.values(record).filter((value) =>
		Array.isArray(value),
	);
	const only = candidates[0];
	if (candidates.length !== 1 || arrayFields.length !== 1 || !only) {
		return undefined;
	}

	const [field, items] = only as [string, unknown[]];
	if (!allListItems(items)) return undefined;
	const total = typeof record.total === "number" ? record.total : undefined;
	return { field, items, total };
}

/**
 * Copy of `payload` whose list holds only its first `count` items. Every other
 * field, and the key order, stays as it was. The original is not touched.
 */
export function takeListItems(
	payload: unknown,
	list: ListPayload,
	count: number,
): unknown {
	const kept = list.items.slice(0, count);
	if (list.field === undefined) return kept;
	return { ...(payload as Record<string, unknown>), [list.field]: kept };
}

/** Paging arguments for a follow-up call. */
export interface NextPage {
	page_size: number;
	current_page: number;
}

/**
 * Paging arguments whose call starts at item `nextOffset` and returns at most
 * `maxPageSize` items. `current_page * page_size` has to land on `nextOffset`
 * exactly, so page_size is the largest divisor of `nextOffset` that is at most
 * `maxPageSize`. Pages are zero-based.
 */
export function nextPageFor(
	nextOffset: number,
	maxPageSize: number,
): NextPage | undefined {
	if (
		!Number.isSafeInteger(nextOffset) ||
		!Number.isSafeInteger(maxPageSize) ||
		nextOffset < 1 ||
		maxPageSize < 1
	) {
		return undefined;
	}
	for (let size = Math.min(maxPageSize, nextOffset); size >= 1; size -= 1) {
		if (nextOffset % size === 0) {
			return { page_size: size, current_page: nextOffset / size };
		}
	}
	return undefined;
}
