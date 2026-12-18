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
 * Copy of `payload` with `items` standing where the list is. Every other
 * field, and the key order, stays as it was. The original is not touched.
 */
export function replaceListItems(
	payload: unknown,
	list: ListPayload,
	items: unknown,
): unknown {
	if (list.field === undefined) return items;
	return { ...(payload as Record<string, unknown>), [list.field]: items };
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
	return replaceListItems(payload, list, list.items.slice(0, count));
}

/** The size of each prefix of a list, and how many items it tabulated. */
export type PrefixTextSizer = ((count: number) => number) & {
	readonly measured: number;
};

/**
 * Bytes a text block of `JSON.stringify(render(prefix))` takes on the wire for
 * each count of leading items, counted the way the result cap counts a text
 * block: the text itself plus the same text escaped as a JSON string. `render`
 * returns the value to serialise with the list replaced by what it is handed.
 *
 * Serialising a candidate per count costs a full pass over the payload each
 * time. This serialises each item once instead. The text of any prefix is the
 * text around the list, then the first `count` item texts joined by commas, so
 * its size is a running sum. The escaped size follows too: escaping a string is
 * decided one character at a time, and every piece here is the output of
 * JSON.stringify, which leaves no lone surrogate or raw control character for
 * the escaping to treat differently across a boundary.
 *
 * `maxBytes` is the cap the caller compares sizes against. The running totals
 * stop at the first count over it, since a longer prefix is never smaller and
 * can't fit, so a huge list of tiny items costs a table the size of the cap and
 * not of the list. A count past that point reads as Infinity. `measured` is
 * how many items got a table entry.
 *
 * Returns undefined when the text around the list can't be found exactly once,
 * and the caller measures candidates one by one.
 */
export function prefixTextSizer(
	items: readonly unknown[],
	render: (list: unknown) => unknown,
	maxBytes: number = Number.POSITIVE_INFINITY,
): PrefixTextSizer | undefined {
	const marker = `__list_prefix_${Math.random().toString(36).slice(2)}__`;
	const whole = JSON.stringify(render(marker));
	if (typeof whole !== "string") return undefined;
	const quoted = JSON.stringify(marker);
	const at = whole.indexOf(quoted);
	if (at === -1 || whole.lastIndexOf(quoted) !== at) return undefined;
	const around = [whole.slice(0, at), whole.slice(at + quoted.length)];
	// The list's own brackets, then what surrounds it, raw and escaped. The
	// escaped form of a string is the escaped bytes of its characters between a
	// pair of quotes.
	let rawBase = 2;
	let escapedBase = 2 + 2;
	for (const piece of around) {
		rawBase += Buffer.byteLength(piece);
		escapedBase += Buffer.byteLength(JSON.stringify(piece)) - 2;
	}
	// Running totals of raw and escaped bytes together, including each item's
	// trailing comma, which is one byte either way. The last item's comma is
	// taken back off below. The table stops at the first count whose size is
	// over `maxBytes`: a longer prefix is never smaller, so nothing past it can
	// fit and the search never asks for it.
	const totals: number[] = [0];
	let running = 0;
	for (let index = 0; index < items.length; index += 1) {
		const text = JSON.stringify(items[index]) ?? "null";
		running +=
			Buffer.byteLength(text) +
			(Buffer.byteLength(JSON.stringify(text)) - 2) +
			2;
		totals.push(running);
		if (rawBase + escapedBase + running - 2 > maxBytes) break;
	}
	// A count past the table is over the cap, so it reads as infinitely large.
	const sizer = (count: number): number => {
		if (count <= 0) return rawBase + escapedBase;
		const total = totals[count];
		return total === undefined
			? Number.POSITIVE_INFINITY
			: rawBase + escapedBase + total - 2;
	};
	return Object.assign(sizer, { measured: totals.length - 1 });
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
