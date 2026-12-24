import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FetchError } from "../src/lib/fetch.js";
import {
	expectedSmokeSkipReason,
	hasVerifiedTenantAccess,
	smokeExitCode,
} from "./smoke-outcomes.js";

describe("live smoke outcome classification", () => {
	it("skips endpoints blocked by the configured credential", () => {
		assert.equal(
			expectedSmokeSkipReason(
				"listUsers",
				new FetchError("not permitted", 403),
			),
			"configured credential lacks access (HTTP 403)",
		);
		assert.equal(
			expectedSmokeSkipReason(
				"getLogExportFieldRestrictions",
				new FetchError("unauthorized", 401),
			),
			"configured credential lacks access (HTTP 401)",
		);
	});

	it("skips transient Portkey upstream unavailability", () => {
		for (const status of [502, 503, 504]) {
			assert.equal(
				expectedSmokeSkipReason(
					"listGuardrails",
					new FetchError(`HTTP error! status: ${status}`, status),
				),
				`Portkey upstream unavailable (HTTP ${status})`,
			);
		}
	});

	it("classifies a FetchError wrapped as the cause of another error", () => {
		assert.equal(
			expectedSmokeSkipReason(
				"ping",
				new Error("Health check failed: boom (5ms)", {
					cause: new FetchError("HTTP error! status: 503", 503),
				}),
			),
			"Portkey upstream unavailable (HTTP 503)",
		);
		assert.equal(
			expectedSmokeSkipReason(
				"ping",
				new Error("Health check failed: nope (5ms)", {
					cause: new FetchError("not permitted", 403),
				}),
			),
			"configured credential lacks access (HTTP 403)",
		);
		assert.equal(
			expectedSmokeSkipReason(
				"ping",
				new Error("wrapper", { cause: new Error("plain") }),
			),
			null,
		);
	});

	it("no longer hides the gateway catch-all for management routes", () => {
		// These three used to be allow-listed as "unavailable on the hosted
		// API". They are not unavailable: they moved to /v2, and the 400 was
		// the gateway's generic fallback for an unrouted path, identical to
		// what a nonexistent route returns. Skipping it hid a wrong base URL,
		// so it must surface as a real failure now.
		const routeError = new FetchError(
			"Either x-portkey-config or x-portkey-provider header is required",
			400,
		);

		for (const name of [
			"listDeployments",
			"listScimGroups",
			"getOrganisationDefaults",
		]) {
			assert.equal(expectedSmokeSkipReason(name, routeError), null);
		}
	});

	it("does not hide unrelated client or upstream failures", () => {
		assert.equal(
			expectedSmokeSkipReason(
				"listConfigs",
				new FetchError("provider header required", 400),
			),
			null,
		);
		assert.equal(
			expectedSmokeSkipReason("listDeployments", new Error("socket closed")),
			null,
		);
		assert.equal(
			expectedSmokeSkipReason(
				"listConfigs",
				new FetchError("HTTP error! status: 500", 500),
			),
			null,
		);
		assert.equal(
			expectedSmokeSkipReason(
				"listConfigs",
				new FetchError("bad request", 400),
			),
			null,
		);
	});
});

describe("live smoke exit code", () => {
	it("fails when any endpoint failed", () => {
		assert.equal(smokeExitCode({ passed: 5, failed: 1, total: 10 }), 1);
	});

	it("fails when nothing passed but endpoints ran", () => {
		assert.equal(smokeExitCode({ passed: 0, failed: 0, total: 10 }), 1);
	});

	it("succeeds when something passed and nothing failed", () => {
		assert.equal(smokeExitCode({ passed: 3, failed: 0, total: 10 }), 0);
	});

	it("succeeds when there were no results", () => {
		assert.equal(smokeExitCode({ passed: 0, failed: 0, total: 0 }), 0);
	});
});

describe("live tenant access evidence", () => {
	it("leaves tenant access unverified when only public endpoints pass", () => {
		assert.equal(
			hasVerifiedTenantAccess([
				{ name: "listWorkspaces", status: "SKIP" },
				{ name: "listConfigs", status: "FAIL" },
				{ name: "listApiKeys", status: "SKIP" },
				{ name: "getModelPricing", status: "PASS" },
				{ name: "ping", status: "PASS" },
			]),
			false,
		);
		assert.equal(hasVerifiedTenantAccess([]), false);
	});

	it("verifies tenant access when an authenticated list check passes", () => {
		for (const name of ["listWorkspaces", "listConfigs", "listApiKeys"]) {
			assert.equal(hasVerifiedTenantAccess([{ name, status: "PASS" }]), true);
		}
	});
});
