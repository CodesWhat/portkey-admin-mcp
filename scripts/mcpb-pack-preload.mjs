// Preloaded into `mcpb pack` by scripts/build-mcpb.mjs (node --import) so two
// builds of one commit produce the same bytes. The packer has two inputs the
// bundle can't control from outside:
//   - it stamps every zip entry with `new Date()`, the build time;
//   - it adds entries in readdirSync order, which the OS doesn't fix.
// The first is pinned to SOURCE_DATE_EPOCH and the second is sorted, in this
// process only.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const epoch = process.env.SOURCE_DATE_EPOCH;
if (!/^\d+$/.test(epoch ?? "")) {
	throw new Error("SOURCE_DATE_EPOCH must be set to whole seconds");
}
// A zip entry stores 1980-01-01 through 2107-12-31, which also keeps the value
// under year 9999 and Number.MAX_SAFE_INTEGER / 1000.
const seconds = Number(epoch);
if (seconds < 315_532_800 || seconds > 4_354_819_199) {
	throw new Error(
		`SOURCE_DATE_EPOCH must fall between 1980-01-01 and 2107-12-31, got "${epoch}"`,
	);
}
const pinned = seconds * 1000;

const RealDate = Date;
class PinnedDate extends RealDate {
	constructor(...args) {
		// Only the no-argument form reads the clock; every other form is a parse.
		super(...(args.length === 0 ? [pinned] : args));
	}
}
globalThis.Date = PinnedDate;

const realReaddirSync = fs.readdirSync;
fs.readdirSync = (path, options) => {
	const entries = realReaddirSync(path, options);
	if (!Array.isArray(entries)) {
		return entries;
	}
	const nameOf = (entry) => (typeof entry === "string" ? entry : entry.name);
	return entries.sort((a, b) => {
		const left = nameOf(a);
		const right = nameOf(b);
		if (left === right) {
			return 0;
		}
		return left < right ? -1 : 1;
	});
};
// The packer reads readdirSync through an ESM named import, which only sees the
// patched function after the builtin's exports are re-synced.
syncBuiltinESMExports();
