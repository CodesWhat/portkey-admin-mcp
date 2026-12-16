/**
 * SR6 S6-9. The SDK validates a tool's input and output outside the wrapped
 * callback, so its error text skipped both the request scrubber and the size
 * cap. These tests drive a real server in full and discover mode and check
 * what the client gets back.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createMcpServer } from "../src/lib/mcp-server.js";

const ORIGINAL_ENV = { ...process.env };
const OPERATOR_KEY = "pk-sr6b-operator-key-value-0123456789";
const ROW_COUNT = 5000;
const MAX_ERROR_CHARS = 4000;

let originalFetch: typeof globalThis.fetch;
let upstreamBody: unknown;

beforeEach(() => {
	process.env = { ...ORIGINAL_ENV };
	process.env.PORTKEY_API_KEY = OPERATOR_KEY;
	delete process.env.PORTKEY_TOOL_DOMAINS;
	originalFetch = globalThis.fetch;
	globalThis.fetch = (async () =>
		new Response(JSON.stringify(upstreamBody), {
			status: 200,
			headers: { "content-type": "application/json" },
		})) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
	process.env = { ...ORIGINAL_ENV };
});

type Mode = "full" | "discover";

async function callTool(
	mode: Mode,
	name: string,
	args: Record<string, unknown>,
): Promise<{ isError?: boolean; text: string }> {
	process.env.PORTKEY_TOOL_MODE = mode;
	const { server } = createMcpServer({ toolDomains: ["secret-references"] });
	const client = new Client({ name: "sr6b-test", version: "1.0.0" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		const request =
			mode === "full"
				? { name, arguments: args }
				: { name: "call_tool", arguments: { name, arguments: args } };
		// A definition with no outputSchema keeps the client from re-checking
		// structuredContent, so only the server's own validation is in play.
		const result = (await client.callTool(request, {
			toolDefinition: { name: request.name, inputSchema: { type: "object" } },
		})) as {
			isError?: boolean;
			content: Array<{ type: string; text?: string }>;
		};
		return {
			isError: result.isError,
			text: result.content.map((item) => item.text ?? "").join("\n"),
		};
	} finally {
		await Promise.allSettled([client.close(), server.close()]);
	}
}

for (const mode of ["full", "discover"] as const) {
	describe(`validation errors in ${mode} mode`, () => {
		it("bounds the error for a large invalid output", async () => {
			upstreamBody = {
				total: ROW_COUNT,
				object: "list",
				data: Array.from({ length: ROW_COUNT }, () => ({})),
			};
			const result = await callTool(mode, "list_secret_references", {});
			assert.equal(result.isError, true);
			assert.ok(
				result.text.length <= MAX_ERROR_CHARS,
				`${result.text.length} characters`,
			);
			assert.match(result.text, /\+\d+ more/);
			assert.match(result.text, /Output validation error/);
		});

		it("scrubs the key from an input validation error", async () => {
			const result = await callTool(mode, "list_secret_references", {
				tags: { [OPERATOR_KEY]: 1 },
			});
			assert.equal(result.isError, true);
			assert.match(result.text, /Input validation error/);
			assert.ok(!result.text.includes(OPERATOR_KEY), result.text);
			assert.ok(result.text.includes("[REDACTED]"), result.text);
		});

		it("keeps a short input validation error whole", async () => {
			const result = await callTool(mode, "list_secret_references", {
				page_size: "many",
			});
			assert.equal(result.isError, true);
			assert.match(result.text, /Input validation error/);
			assert.doesNotMatch(result.text, /\+\d+ more/);
		});
	});
}
