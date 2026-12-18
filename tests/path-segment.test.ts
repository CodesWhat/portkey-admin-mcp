import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	isDotPathSegment,
	isInvalidPathSegment,
} from "../src/lib/path-segment.js";

// MT32 (Stryker run 49460719673 on dev/0.16) left 2 survivors in
// src/lib/path-segment.ts, both on line 13, and neither can change behaviour.
// Line numbers are those of that run.
//
// - 13 `value === "."` to false and `value === ".."` to false: decodeURIComponent
//   never throws on "." or ".." and returns them unchanged, so whenever the raw
//   value is a dot segment `decoded` already is one and the earlier operands
//   return true. The raw comparisons only matter if decoding could fail on a
//   dot segment, and it can't.
describe("isDotPathSegment", () => {
	it("is true for dots, however they are spelled", () => {
		for (const value of [".", "..", "%2e", "%2E", "%2e%2e", ".%2E", "%2e."]) {
			assert.equal(isDotPathSegment(value), true, value);
		}
	});

	it("is false for the empty string and for ordinary segments", () => {
		for (const value of ["", "...", "..a", "a.", "a", "%2f", "%2e%2e%2e"]) {
			assert.equal(isDotPathSegment(value), false, JSON.stringify(value));
		}
	});

	it("compares a malformed escape as written", () => {
		for (const value of ["%", "%zz", "%2", ".%"]) {
			assert.equal(isDotPathSegment(value), false, value);
		}
	});
});

describe("isInvalidPathSegment", () => {
	it("refuses the empty string and dot segments", () => {
		for (const value of ["", ".", "..", "%2e%2E"]) {
			assert.equal(isInvalidPathSegment(value), true, JSON.stringify(value));
		}
	});

	it("accepts ordinary segments", () => {
		for (const value of ["ws-123", "my.slug", "..a", "a b", "%252e"]) {
			assert.equal(isInvalidPathSegment(value), false, value);
		}
	});
});
