import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	isDotPathSegment,
	isInvalidPathSegment,
} from "../src/lib/path-segment.js";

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
