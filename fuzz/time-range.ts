import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	isValidTimeRange,
	TIME_RANGE_MAX_LENGTH,
} from "../src/lib/runbook-prompts.js";

// Coverage-guided fuzz target for isValidTimeRange in
// src/lib/runbook-prompts.ts, the grammar that decides which time_range text
// reaches the rendered investigate_errors_runbook prompt. The input is built
// from the grammar's own pieces (relative durations, ISO dates and date-times,
// range separators, padding) with stray characters mixed in, or is raw text.
// A regex that backtracks without end on some input never returns, and
// Jazzer.js's default timeout reports that as a crash, so the call itself is
// the test for it.
//
// Invariants:
//   - Nothing throws, whatever the input.
//   - An accepted value is single-line printable ASCII (0x20 to 0x7e) of at
//     most TIME_RANGE_MAX_LENGTH characters, made only of letters, digits,
//     spaces and + - . / :, with something other than spaces in it.
//   - Anything longer than the limit is rejected, even when padded with spaces
//     around a good range.
//   - Spaces around a value change nothing, while a tab, newline or any other
//     whitespace around it makes it invalid.
//   - Case never changes the verdict.

const PIECES = [
	"last",
	"past",
	"this",
	"today",
	"yesterday",
	"hour",
	"hours",
	"day",
	"days",
	"week",
	"weeks",
	"minute",
	"minutes",
	"24h",
	"7d",
	"30m",
	"2w",
	"9999",
	"10000",
	"0",
	"1",
	"2026-01-31",
	"2026-02-30",
	"2024-02-29",
	"0000-01-01",
	"T",
	"T00:00:00Z",
	"T24:00",
	"T23:59:59.999999999+05:30",
	"T12:00:00-23:59",
	"Z",
	" ",
	"  ",
	" to ",
	" - ",
	"/",
	"..",
	"-",
	":",
	".",
	"+",
	"\t",
	"\n",
	"\r",
	" ",
	"K",
	"ſ",
	"٠",
	"e",
];

function built(input: FuzzedDataProvider): string {
	const count = input.consumeIntegralInRange(0, 12);
	let out = "";
	for (let i = 0; i < count; i++) {
		out += PIECES[input.consumeIntegralInRange(0, PIECES.length - 1)] ?? "";
	}
	return out;
}

function check(value: string): void {
	const accepted = isValidTimeRange(value);
	if (accepted) {
		assert.ok(value.length <= TIME_RANGE_MAX_LENGTH, "accepted a long value");
		assert.ok(/^[\x20-\x7e]+$/.test(value), "accepted non-printable input");
		assert.ok(
			/^[A-Za-z0-9 +\-./:]+$/.test(value),
			`accepted a character outside the grammar: ${JSON.stringify(value)}`,
		);
		assert.ok(value.trim() !== "", "accepted a blank value");
	}
	if (value.length > TIME_RANGE_MAX_LENGTH) {
		assert.equal(accepted, false, "accepted a value over the limit");
	}
	const ascii = /^[\x20-\x7e]*$/.test(value);
	if (ascii && value.length + 2 <= TIME_RANGE_MAX_LENGTH) {
		assert.equal(
			isValidTimeRange(` ${value} `),
			accepted,
			"padding changed it",
		);
	}
	for (const wrapped of [`\t${value}`, `${value}\n`, `\r${value}`]) {
		if (wrapped.length <= TIME_RANGE_MAX_LENGTH) {
			assert.equal(
				isValidTimeRange(wrapped),
				false,
				`accepted ${JSON.stringify(wrapped)}`,
			);
		}
	}
	// Case folding is only compared on ASCII: U+212A and U+017F lower- or
	// upper-case onto ASCII letters, which says nothing about the grammar.
	if (ascii) {
		assert.equal(
			isValidTimeRange(value.toLowerCase()),
			accepted,
			"lower case changed it",
		);
		assert.equal(
			isValidTimeRange(value.toUpperCase()),
			accepted,
			"upper case changed it",
		);
	}
}

// Known-good forms, one of each family. The checks above only reject, so
// without these a validator that accepted nothing would pass every run.
const KNOWN_GOOD = [
	"last 6 hours",
	"past 2 weeks",
	"last day",
	"24h",
	"today",
	"2026-01-31",
	"2026-01-01/2026-01-31",
];

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const good =
		KNOWN_GOOD[input.consumeIntegralInRange(0, KNOWN_GOOD.length - 1)] ?? "";
	assert.equal(isValidTimeRange(good), true, `rejected ${good}`);
	const mode = input.consumeIntegralInRange(0, 3);
	if (mode === 0) {
		check(built(input));
	} else if (mode === 1) {
		// Good ranges with a good one in front, so the second end is reached.
		const pad = " ".repeat(input.consumeIntegralInRange(0, 80));
		check(`${pad}${built(input)}${pad}`);
	} else if (mode === 2) {
		// Long runs of one character or piece, where a quadratic or exponential
		// match shows up as a stall.
		const unit =
			PIECES[input.consumeIntegralInRange(0, PIECES.length - 1)] ?? "1";
		check(unit.repeat(input.consumeIntegralInRange(0, 600)));
	} else {
		check(input.consumeRemainingAsString());
	}
}
