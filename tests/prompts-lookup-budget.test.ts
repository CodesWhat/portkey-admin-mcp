import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PromptsService } from "../src/services/prompts.service.js";

const BASE_URL = "https://api.example.com/v1";

interface Call {
	method: string;
	url: URL;
}

let calls: Call[] = [];
let originalFetch: typeof globalThis.fetch;

function respondWith(handler: (url: URL, method: string) => unknown): void {
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = init?.method ?? "GET";
		calls.push({ method, url });
		return Response.json(handler(url, method));
	}) as typeof globalThis.fetch;
}

const migration = {
	name: "Support",
	collection_id: "collection-1",
	string: "Hello",
	parameters: {},
	virtual_key: "vk-1",
	app: "support",
	env: "dev",
};

function writes(): Call[] {
	return calls.filter((call) => call.method !== "GET");
}

beforeEach(() => {
	originalFetch = globalThis.fetch;
	calls = [];
});

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("prompt lookup page budget", () => {
	it("fails when the upstream repeats the same page with no total", async () => {
		respondWith(() => ({
			object: "list",
			data: [{ id: "p1", name: "Other", slug: "other" }],
		}));
		const service = new PromptsService("test-key", BASE_URL);
		await assert.rejects(
			service.migratePrompt(migration as never),
			/same page twice without a match/,
		);
		assert.equal(calls.length, 2);
		assert.deepEqual(writes(), []);
	});

	it("fails after the page cap when every page is new and none match", async () => {
		respondWith((url) => ({
			object: "list",
			data: [
				{
					id: `p-${url.searchParams.get("current_page")}`,
					name: "Other",
					slug: "other",
				},
			],
		}));
		const service = new PromptsService("test-key", BASE_URL);
		await assert.rejects(
			service.migratePrompt(migration as never),
			/stopped after 50 pages without a match/,
		);
		assert.equal(calls.length, 50);
		assert.deepEqual(writes(), []);
	});

	it("applies to promotion lookups too, with no write", async () => {
		respondWith((url) => {
			if (url.pathname.endsWith("/prompts/src-1")) {
				return {
					id: "src-1",
					name: "support-dev",
					slug: "support-dev",
					collection_id: "collection-1",
					prompt_version_id: "version-1",
					string: "Hello",
					parameters: {},
					virtual_key: "vk-1",
					model: "gpt-4.1",
				};
			}
			return {
				object: "list",
				data: [
					{
						id: `p-${url.searchParams.get("current_page")}`,
						name: "Other",
						slug: "other",
					},
				],
			};
		});
		const service = new PromptsService("test-key", BASE_URL);
		await assert.rejects(
			service.promotePrompt({
				source_prompt_id: "src-1",
				target_collection_id: "collection-2",
				target_env: "prod",
			}),
			/stopped after 50 pages without a match/,
		);
		assert.deepEqual(writes(), []);
	});
});
