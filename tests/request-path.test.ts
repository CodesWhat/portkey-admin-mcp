import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	isHealthOrReadyPath,
	isMcpRequestPath,
} from "../src/lib/request-path.js";

// MT37 (first sharded run 49544165726 on dev/0.16 at ea88621) left 2 survivors
// in src/lib/request-path.ts, both on line 22. Neither can change observable
// behaviour, so neither has a test. Line numbers are those of that run.
//
// - 22 `normalized.length > 1` to true and to `>= 1` in canonicalizeRequestPath:
//   the only length either one changes is 1, a path that is "/" (a lone slash
//   ends in a slash). The mutant canonicalizes it to "" instead of "/". The
//   function is private and both callers compare its result with "/mcp",
//   "/health" and "/ready", so "" and "/" are both a miss.

describe("isMcpRequestPath", () => {
	it("matches /mcp with case and trailing-slash variants", () => {
		for (const path of ["/mcp", "/mcp/", "/MCP", "/Mcp/"]) {
			assert.equal(isMcpRequestPath(path), true, path);
		}
	});

	it("rejects other paths", () => {
		for (const path of ["/", "", "/mcp//", "/mcp/extra", "/mcpx", "/health"]) {
			assert.equal(isMcpRequestPath(path), false, path);
		}
	});
});

describe("isHealthOrReadyPath", () => {
	it("matches /health and /ready with case and trailing-slash variants", () => {
		for (const path of [
			"/health",
			"/health/",
			"/HEALTH",
			"/ready",
			"/Ready/",
		]) {
			assert.equal(isHealthOrReadyPath(path), true, path);
		}
	});

	it("rejects other paths", () => {
		for (const path of ["/", "", "/healthz", "/health/x", "/mcp"]) {
			assert.equal(isHealthOrReadyPath(path), false, path);
		}
	});
});
