import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Logger } from "../src/lib/logger.js";
import {
	CurrentPageSchema,
	PathIdSchema,
	pageSizeSchema,
} from "../src/lib/schemas.js";
import { AuditService } from "../src/services/audit.service.js";
import {
	BaseService,
	isNoContent,
	isPrivateOrLocalHost,
	MISSING_API_KEY_PLACEHOLDER,
	NO_CONTENT,
	type NoContent,
	validateUrl,
} from "../src/services/base.service.js";
import {
	AnalyticsService,
	CollectionsService,
	ConfigsService,
	GuardrailsService,
	getSharedPortkeyService,
	HealthService,
	IntegrationsService,
	KeysService,
	LabelsService,
	LimitsService,
	LoggingService,
	McpIntegrationsService,
	McpServersService,
	PartialsService,
	PortkeyService,
	PromptsService,
	ProvidersService,
	SecretReferencesService,
	TracingService,
	UsersService,
	WorkspacesService,
} from "../src/services/index.js";
import { registerAllTools } from "../src/tools/index.js";

const BASE_URL = "https://api.example.com/v1";

interface QueuedFetch {
	body?: unknown;
	error?: unknown;
	status: number;
}

interface CapturedFetch {
	input: RequestInfo | URL;
	init?: RequestInit;
}

class TestBaseService extends BaseService {
	get exposedApiKey(): string {
		return this.apiKey;
	}

	get exposedBaseUrl(): string {
		return this.baseUrl;
	}

	get exposedTimeout(): number {
		return this.timeout;
	}

	get exposedV2BaseUrl(): string {
		return this.v2BaseUrl;
	}

	removeV2(path: string, params?: object): Promise<unknown | NoContent> {
		return this.deleteV2(path, params);
	}

	encode(value: string): string {
		return this.encodePathSegment(value);
	}

	read(path: string, params?: object): Promise<unknown> {
		return this.get(path, params);
	}

	readPublic(path: string, params?: object): Promise<unknown> {
		return this.getPublic(path, params);
	}

	create(path: string, body?: unknown): Promise<unknown> {
		return this.post(path, body);
	}

	replace(path: string, body?: unknown): Promise<unknown> {
		return this.put(path, body);
	}

	remove(path: string, params?: object): Promise<unknown | NoContent> {
		return this.delete(path, params);
	}
}

let originalFetch: typeof globalThis.fetch;
let originalApiKey: string | undefined;
let originalBaseUrl: string | undefined;
let originalAllowPrivate: string | undefined;
let originalAllowInsecure: string | undefined;
let capturedFetches: CapturedFetch[] = [];
let queuedFetches: QueuedFetch[] = [];

function enqueue(body: unknown = {}, status = 200): void {
	queuedFetches.push({ body, status });
}

function enqueueError(error: unknown): void {
	queuedFetches.push({ error, status: 0 });
}

function capturedUrl(index: number): URL {
	return new URL(String(capturedFetches[index]?.input));
}

function capturedHeaders(index: number): Record<string, string> {
	return capturedFetches[index]?.init?.headers as Record<string, string>;
}

function capturedBody(index: number): unknown {
	const body = capturedFetches[index]?.init?.body;
	return body === undefined ? undefined : JSON.parse(String(body));
}

function restoreEnv(name: string, value: string | undefined): void {
	if (value === undefined) {
		delete process.env[name];
	} else {
		process.env[name] = value;
	}
}

beforeEach(() => {
	originalFetch = globalThis.fetch;
	originalApiKey = process.env.PORTKEY_API_KEY;
	originalBaseUrl = process.env.PORTKEY_BASE_URL;
	originalAllowPrivate = process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL;
	originalAllowInsecure = process.env.PORTKEY_ALLOW_INSECURE_HTTP;
	capturedFetches = [];
	queuedFetches = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		capturedFetches.push({ input, init });
		const queued = queuedFetches.shift() ?? { body: {}, status: 200 };
		if (queued.error !== undefined) {
			throw queued.error;
		}
		if (queued.status === 204) {
			return new Response(null, { status: 204 });
		}
		return Response.json(queued.body, { status: queued.status });
	}) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
	restoreEnv("PORTKEY_API_KEY", originalApiKey);
	restoreEnv("PORTKEY_BASE_URL", originalBaseUrl);
	restoreEnv("PORTKEY_ALLOW_PRIVATE_BASE_URL", originalAllowPrivate);
	restoreEnv("PORTKEY_ALLOW_INSECURE_HTTP", originalAllowInsecure);
});

describe("BaseService construction", () => {
	it("requires an API key when neither an override nor environment value exists", () => {
		delete process.env.PORTKEY_API_KEY;
		delete process.env.PORTKEY_BASE_URL;
		assert.throws(
			() => new TestBaseService(),
			/PORTKEY_API_KEY environment variable is not set/,
		);
	});

	it("uses environment configuration and strips trailing URL slashes", () => {
		process.env.PORTKEY_API_KEY = "environment-key";
		process.env.PORTKEY_BASE_URL = "https://gateway.example.com/v2///";
		const service = new TestBaseService();

		assert.equal(service.exposedApiKey, "environment-key");
		assert.equal(service.exposedBaseUrl, "https://gateway.example.com/v2");
		assert.equal(service.exposedTimeout, 30000);
		assert.equal(
			service.encode("team/name with spaces"),
			"team%2Fname%20with%20spaces",
		);
	});

	it("treats an empty or whitespace-only PORTKEY_BASE_URL as unset", () => {
		process.env.PORTKEY_API_KEY = "environment-key";
		for (const blank of ["", " ", "\t \n"]) {
			process.env.PORTKEY_BASE_URL = blank;
			const service = new TestBaseService();
			assert.equal(service.exposedBaseUrl, "https://api.portkey.ai/v1");
		}
	});

	it("keeps a set PORTKEY_BASE_URL as-is and lets an explicit override win", () => {
		process.env.PORTKEY_API_KEY = "environment-key";
		process.env.PORTKEY_BASE_URL = "https://gateway.example.com/v1";
		assert.equal(
			new TestBaseService().exposedBaseUrl,
			"https://gateway.example.com/v1",
		);
		assert.equal(
			new TestBaseService(undefined, "https://override.example.com/v1")
				.exposedBaseUrl,
			"https://override.example.com/v1",
		);
	});

	it("accepts explicit private HTTP gateways only with both opt-ins", () => {
		delete process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL;
		delete process.env.PORTKEY_ALLOW_INSECURE_HTTP;
		assert.throws(
			() => validateUrl("http://[::1]:8787/v1"),
			/loopback or private-network/,
		);

		process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL = " 1 ";
		assert.throws(
			() => validateUrl("http://[::1]:8787/v1"),
			/Refusing insecure HTTP/,
		);

		process.env.PORTKEY_ALLOW_INSECURE_HTTP = " TRUE ";
		assert.doesNotThrow(() => validateUrl("http://[::1]:8787/v1"));
	});

	it("classifies the remaining private-network ranges", () => {
		assert.equal(isPrivateOrLocalHost("fe80::1"), true);
		assert.equal(isPrivateOrLocalHost("api.example.com"), false);
		assert.equal(isPrivateOrLocalHost("169.254.169.254"), true);
		assert.equal(isPrivateOrLocalHost("172.20.0.1"), true);
	});

	it("preserves unexpected URL parser errors", () => {
		const originalUrl = globalThis.URL;
		const parserFailure = new RangeError("URL parser failed");
		globalThis.URL = function BrokenUrl(): never {
			throw parserFailure;
		} as unknown as typeof URL;
		try {
			assert.throws(
				() => validateUrl(BASE_URL),
				(error) => error === parserFailure,
			);
		} finally {
			globalThis.URL = originalUrl;
		}
	});
});

describe("BaseService HTTP lifecycle", () => {
	it("builds authenticated requests and preserves falsy query values", async () => {
		const service = new TestBaseService("test-key", `${BASE_URL}///`);
		await service.read("/resources", {
			page: 0,
			enabled: false,
			search: "",
			omitted: undefined,
		});

		assert.equal(capturedUrl(0).pathname, "/v1/resources");
		assert.equal(capturedUrl(0).searchParams.get("page"), "0");
		assert.equal(capturedUrl(0).searchParams.get("enabled"), "false");
		assert.equal(capturedUrl(0).searchParams.get("search"), "");
		assert.equal(capturedUrl(0).searchParams.has("omitted"), false);
		assert.deepEqual(capturedHeaders(0), {
			Accept: "application/json",
			"x-portkey-api-key": "test-key",
		});
		assert.equal(capturedFetches[0]?.init?.redirect, "manual");
	});

	it("sets JSON headers for writes and serializes only present bodies", async () => {
		const service = new TestBaseService("test-key", BASE_URL);
		await service.create("/resources", { name: "Primary" });
		await service.replace("/resources/one", { enabled: false });
		await service.create("/resources/empty", undefined);

		assert.deepEqual(capturedHeaders(0), {
			Accept: "application/json",
			"x-portkey-api-key": "test-key",
			"Content-Type": "application/json",
		});
		assert.deepEqual(capturedBody(0), { name: "Primary" });
		assert.deepEqual(capturedBody(1), { enabled: false });
		assert.equal(capturedBody(2), undefined);
	});

	it("uses the public catalog origin without exposing the API key", async () => {
		const service = new TestBaseService("private-key", BASE_URL);
		await service.readPublic("/model-configs/pricing/openai/gpt-5", {
			currency: "USD",
		});

		assert.equal(capturedUrl(0).origin, "https://api.portkey.ai");
		assert.equal(
			capturedUrl(0).pathname,
			"/model-configs/pricing/openai/gpt-5",
		);
		assert.equal(capturedUrl(0).searchParams.get("currency"), "USD");
		assert.equal(capturedFetches[0]?.init?.method, "GET");
		assert.deepEqual(capturedHeaders(0), { Accept: "application/json" });
	});

	it("returns the no-content sentinel only for successful deletes", async () => {
		const service = new TestBaseService("test-key", BASE_URL);
		enqueue(undefined, 204);
		assert.equal(isNoContent(await service.remove("/resources/one")), true);

		enqueue({ deleted: true });
		assert.deepEqual(await service.remove("/resources/two", { force: true }), {
			deleted: true,
		});
		assert.equal(capturedUrl(1).searchParams.get("force"), "true");
	});

	it("preserves non-Error network failures for callers", async () => {
		const service = new TestBaseService("test-key", BASE_URL);
		enqueueError("socket closed");
		let rejection: unknown;
		try {
			await service.read("/resources");
		} catch (error) {
			rejection = error;
		}
		assert.equal(rejection, "socket closed");
	});

	it("rejects the missing-credential placeholder before making a network call", async () => {
		const service = new TestBaseService(MISSING_API_KEY_PLACEHOLDER, BASE_URL);

		await assert.rejects(
			service.read("/resources"),
			/PORTKEY_API_KEY is not configured\. Set the PORTKEY_API_KEY environment variable to a valid Portkey Admin API key\./,
		);
		assert.equal(capturedFetches.length, 0);
	});

	it("still allows unauthenticated public-catalog reads with the placeholder credential", async () => {
		const service = new TestBaseService(MISSING_API_KEY_PLACEHOLDER, BASE_URL);
		await service.readPublic("/model-configs/pricing/openai/gpt-5");

		assert.equal(capturedFetches.length, 1);
		assert.deepEqual(capturedHeaders(0), { Accept: "application/json" });
	});

	it("surfaces structured HTTP failures with status and upstream details", async () => {
		const service = new TestBaseService("test-key", BASE_URL);
		enqueue(
			{
				error: {
					message: "Rate limit exceeded",
					code: "rate_limit_exceeded",
				},
			},
			429,
		);

		await assert.rejects(service.read("/resources"), (error: unknown) => {
			const fetchError = error as {
				message: string;
				status: number;
				response: { code?: string };
			};
			assert.equal(fetchError.message, "Rate limit exceeded");
			assert.equal(fetchError.status, 429);
			assert.equal(fetchError.response.code, "rate_limit_exceeded");
			return true;
		});
	});
});

describe("AuditService", () => {
	it("forwards the full audit filter and pagination contract", async () => {
		const service = new AuditService("test-key", BASE_URL);
		await service.listAuditLogs({
			start_time: "2026-08-01T00:00:00Z",
			end_time: "2026-08-02T00:00:00Z",
			organisation_id: "org-1",
			workspace_id: "workspace-1",
			user_id: "user-1",
			user_type: "api_key",
			request_id: "req-1",
			method: "DELETE",
			uri: "/v1/workspaces/workspace-1",
			client_ip: "203.0.113.10",
			country: "US",
			response_status_code: 403,
			action: "delete",
			resource_type: "workspace",
			current_page: 2,
			page_size: 50,
		});

		assert.equal(capturedUrl(0).pathname, "/v1/audit-logs");
		assert.deepEqual(Object.fromEntries(capturedUrl(0).searchParams), {
			start_time: "2026-08-01T00:00:00Z",
			end_time: "2026-08-02T00:00:00Z",
			organisation_id: "org-1",
			workspace_id: "workspace-1",
			user_id: "user-1",
			user_type: "api_key",
			request_id: "req-1",
			method: "DELETE",
			uri: "/v1/workspaces/workspace-1",
			client_ip: "203.0.113.10",
			country: "US",
			response_status_code: "403",
			action: "delete",
			resource_type: "workspace",
			current_page: "2",
			page_size: "50",
		});
	});

	it("sends only the required audit log parameters when no filters are set", async () => {
		const service = new AuditService("test-key", BASE_URL);
		await service.listAuditLogs({
			start_time: "2026-08-01T00:00:00Z",
			end_time: "2026-08-02T00:00:00Z",
			organisation_id: "org-1",
		});
		assert.deepEqual(Object.fromEntries(capturedUrl(0).searchParams), {
			start_time: "2026-08-01T00:00:00Z",
			end_time: "2026-08-02T00:00:00Z",
			organisation_id: "org-1",
		});
	});
});

describe("PortkeyService lifecycle", () => {
	it("requires a key for direct construction", () => {
		delete process.env.PORTKEY_API_KEY;
		delete process.env.PORTKEY_BASE_URL;
		assert.throws(() => new PortkeyService(), /Portkey API key is required/);
	});

	it("constructs every domain client from an environment key", () => {
		process.env.PORTKEY_API_KEY = "container-environment-key";
		process.env.PORTKEY_BASE_URL = "https://gateway.example.com/v1";
		const service = new PortkeyService();

		assert.equal(service.users instanceof UsersService, true);
		assert.equal(service.workspaces instanceof WorkspacesService, true);
		assert.equal(service.configs instanceof ConfigsService, true);
		assert.equal(service.keys instanceof KeysService, true);
		assert.equal(service.collections instanceof CollectionsService, true);
		assert.equal(service.prompts instanceof PromptsService, true);
		assert.equal(service.analytics instanceof AnalyticsService, true);
		assert.equal(service.guardrails instanceof GuardrailsService, true);
		assert.equal(service.integrations instanceof IntegrationsService, true);
		assert.equal(service.limits instanceof LimitsService, true);
		assert.equal(service.audit instanceof AuditService, true);
		assert.equal(service.labels instanceof LabelsService, true);
		assert.equal(service.partials instanceof PartialsService, true);
		assert.equal(service.tracing instanceof TracingService, true);
		assert.equal(service.logging instanceof LoggingService, true);
		assert.equal(service.providers instanceof ProvidersService, true);
		assert.equal(
			service.secretReferences instanceof SecretReferencesService,
			true,
		);
		assert.equal(
			service.mcpIntegrations instanceof McpIntegrationsService,
			true,
		);
		assert.equal(service.mcpServers instanceof McpServersService, true);
		assert.equal(service.health instanceof HealthService, true);
	});

	it("constructs with an empty or whitespace-only PORTKEY_BASE_URL and shares the default-URL cache entry", () => {
		process.env.PORTKEY_API_KEY = "container-key";
		delete process.env.PORTKEY_BASE_URL;
		const unset = getSharedPortkeyService("blank-url-key");

		for (const blank of ["", "   "]) {
			process.env.PORTKEY_BASE_URL = blank;
			assert.doesNotThrow(() => new PortkeyService());
			assert.equal(getSharedPortkeyService("blank-url-key"), unset);
		}
	});

	it("rejects an unsafe environment base URL before constructing clients", () => {
		process.env.PORTKEY_API_KEY = "container-key";
		process.env.PORTKEY_BASE_URL = "http://169.254.169.254/latest/meta-data";
		assert.throws(() => new PortkeyService(), /loopback or private-network/);
	});

	it("reuses shared clients by key and base URL without storing raw keys in cache IDs", () => {
		process.env.PORTKEY_BASE_URL = "https://one.example.com/v1";
		const first = getSharedPortkeyService("shared-key-one");
		const repeated = getSharedPortkeyService("shared-key-one");
		const otherKey = getSharedPortkeyService("shared-key-two");

		assert.equal(repeated, first);
		assert.notEqual(otherKey, first);

		process.env.PORTKEY_BASE_URL = "https://two.example.com/v1";
		const otherBaseUrl = getSharedPortkeyService("shared-key-one");
		assert.notEqual(otherBaseUrl, first);
	});

	it("rejects a malformed base URL even after a default client is cached", () => {
		delete process.env.PORTKEY_BASE_URL;
		const cached = getSharedPortkeyService("shared-key-empty-url");
		assert.equal(getSharedPortkeyService("shared-key-empty-url"), cached);

		process.env.PORTKEY_BASE_URL = "not a URL";
		assert.throws(
			() => getSharedPortkeyService("shared-key-empty-url"),
			/Invalid base URL/,
		);
		assert.throws(
			() => new PortkeyService("shared-key-empty-url"),
			/Invalid base URL/,
		);
	});

	it("allows shared startup without credentials while preserving cache reuse", () => {
		delete process.env.PORTKEY_API_KEY;
		delete process.env.PORTKEY_BASE_URL;
		const first = getSharedPortkeyService();
		const repeated = getSharedPortkeyService();

		assert.equal(repeated, first);
		assert.equal(first.health instanceof HealthService, true);
	});

	it("gives the first tool call an actionable error instead of sending the placeholder upstream", async () => {
		delete process.env.PORTKEY_API_KEY;
		delete process.env.PORTKEY_BASE_URL;
		const service = getSharedPortkeyService();

		await assert.rejects(
			service.workspaces.listWorkspaces(),
			/PORTKEY_API_KEY is not configured\. Set the PORTKEY_API_KEY environment variable to a valid Portkey Admin API key\./,
		);
		assert.equal(capturedFetches.length, 0);
	});
});

describe("BaseService guard mutants", () => {
	interface LoggedCall {
		extra: Record<string, unknown>;
		message: string;
	}

	function captureLogs(): {
		calls: Record<"debug" | "info" | "error", LoggedCall[]>;
		restore: () => void;
	} {
		const originals = {
			debug: Logger.debug,
			info: Logger.info,
			error: Logger.error,
		};
		const calls: Record<"debug" | "info" | "error", LoggedCall[]> = {
			debug: [],
			info: [],
			error: [],
		};
		for (const level of ["debug", "info", "error"] as const) {
			Logger[level] = ((message: string, extra?: Record<string, unknown>) => {
				calls[level].push({ message, extra: extra ?? {} });
			}) as typeof Logger.debug;
		}
		return {
			calls,
			restore: () => {
				Logger.debug = originals.debug;
				Logger.info = originals.info;
				Logger.error = originals.error;
			},
		};
	}

	it("keeps the key and an unbounded upstream-chosen ID out of the logged path", async () => {
		const key = "caller+key/ABCD=EFGH~1234";
		const svc = new TestBaseService(key, BASE_URL);
		// migrate_prompt builds its next path from an ID an upstream list returned.
		const hostileId = `${encodeURIComponent(key)}-${"z".repeat(5000)}`;
		const path = `/prompts/${hostileId}`;
		const { calls, restore } = captureLogs();
		try {
			enqueue({ ok: true });
			await svc.read(path);
			enqueue({ error: { message: "nope" } }, 404);
			await assert.rejects(svc.read(path));
		} finally {
			restore();
		}
		const logged = [...calls.debug, ...calls.info, ...calls.error];
		assert.equal(logged.length, 4);
		for (const { extra } of logged) {
			const loggedPath = String(extra.path);
			assert.ok(!loggedPath.includes(key), loggedPath);
			assert.ok(!loggedPath.includes(encodeURIComponent(key)), loggedPath);
			assert.match(loggedPath, /^\/prompts\/\[REDACTED\]-z+\.\.\.$/);
			assert.ok(loggedPath.length <= 512 + 3, "logged path not capped");
		}
		// An ordinary path is logged as it was.
		const ordinary = captureLogs();
		try {
			enqueue({ ok: true });
			await svc.read("/prompts/pp-abc123");
		} finally {
			ordinary.restore();
		}
		assert.equal(ordinary.calls.info[0]?.extra.path, "/prompts/pp-abc123");
	});

	it("MT41 logs a path of 512 characters whole and cuts one of 513", async () => {
		const svc = new TestBaseService("test-key", BASE_URL);
		const whole = `/prompts/${"a".repeat(512 - "/prompts/".length)}`;
		const longer = `${whole}a`;
		const { calls, restore } = captureLogs();
		try {
			enqueue({ ok: true });
			await svc.read(whole);
			enqueue({ ok: true });
			await svc.read(longer);
		} finally {
			restore();
		}
		const infos = calls.info.map(({ extra }) => String(extra.path));
		assert.equal(whole.length, 512);
		assert.deepEqual(infos, [whole, `${whole}...`]);
	});

	it("accepts a hash fragment in the built path without refusing the request", async () => {
		const svc = new TestBaseService("test-key", BASE_URL);
		await svc.read("/things#frag");
		assert.equal(capturedFetches.length, 1);
		assert.equal(capturedUrl(0).pathname, "/v1/things");
	});

	it("sends no body for falsy body values", async () => {
		const svc = new TestBaseService("test-key", BASE_URL);
		for (const body of [null, 0, false, ""]) {
			await svc.create("/resources", body);
		}
		assert.equal(capturedFetches.length, 4);
		for (const captured of capturedFetches) {
			assert.equal(captured.init?.body, undefined);
		}
	});

	it("passes the instance timeout to the abort signal", async () => {
		const svc = new TestBaseService("test-key", BASE_URL);
		const originalTimeout = AbortSignal.timeout;
		const seen: number[] = [];
		AbortSignal.timeout = ((ms: number) => {
			seen.push(ms);
			return originalTimeout.call(AbortSignal, ms);
		}) as typeof AbortSignal.timeout;
		try {
			await svc.read("/resources");
		} finally {
			AbortSignal.timeout = originalTimeout;
		}
		assert.deepEqual(seen, [30000]);
	});

	it("treats only HTTP 204 as no content for deletes", async () => {
		const svc = new TestBaseService("test-key", BASE_URL);
		enqueue({ partial: true }, 206);
		assert.deepEqual(await svc.remove("/resources/one"), { partial: true });
	});

	it("names the configured byte limit in the oversize error", async () => {
		const svc = new TestBaseService("test-key", BASE_URL);
		const originalLimit = process.env.PORTKEY_MAX_UPSTREAM_BODY_BYTES;
		process.env.PORTKEY_MAX_UPSTREAM_BODY_BYTES = "100";
		enqueue({ padding: "x".repeat(200) });
		try {
			await assert.rejects(
				svc.read("/big"),
				(error: unknown) =>
					error instanceof Error &&
					error.message ===
						"Portkey GET /big returned a response larger than 100 bytes (PORTKEY_MAX_UPSTREAM_BODY_BYTES). Narrow the request with filters or a smaller page_size, or raise the limit.",
			);
		} finally {
			restoreEnv("PORTKEY_MAX_UPSTREAM_BODY_BYTES", originalLimit);
		}
	});

	it("rejects a no-content result from a request that did not allow it", async () => {
		const svc = new TestBaseService("test-key", BASE_URL) as unknown as {
			executeRequest: () => Promise<unknown>;
			read: (path: string) => Promise<unknown>;
			create: (path: string) => Promise<unknown>;
		};
		svc.executeRequest = async () => NO_CONTENT;
		await assert.rejects(svc.read("/resources"), /Unexpected HTTP 204/);
		await assert.rejects(svc.create("/resources"), /Unexpected HTTP 204/);
	});

	it("derives the v2 base only from a trailing /v1 segment", () => {
		const cases: Array<[string, string]> = [
			["https://gw.example.com/v1", "https://gw.example.com/v2"],
			["https://gw.example.com/v1/", "https://gw.example.com/v2"],
			["https://gw.example.com/api/v1///", "https://gw.example.com/api/v2"],
			["https://gw.example.com/v1/proxy", "https://gw.example.com/v1/proxy"],
		];
		for (const [input, expected] of cases) {
			assert.equal(
				new TestBaseService("test-key", input).exposedV2BaseUrl,
				expected,
				input,
			);
		}
	});

	it("deleteV2 targets the v2 base, forwards params and allows no content", async () => {
		const svc = new TestBaseService("test-key", BASE_URL);
		enqueue(undefined, 204);
		assert.equal(
			isNoContent(await svc.removeV2("/deployments/d1", { force: true })),
			true,
		);
		assert.equal(capturedUrl(0).pathname, "/v2/deployments/d1");
		assert.equal(capturedUrl(0).searchParams.get("force"), "true");
		assert.equal(capturedFetches[0]?.init?.method, "DELETE");
	});

	it("prefers explicit constructor arguments over the environment", () => {
		process.env.PORTKEY_API_KEY = "environment-key";
		process.env.PORTKEY_BASE_URL = "https://environment.example.com/v1";
		const svc = new TestBaseService(
			"override-key",
			"https://override.example.com/v1",
		);
		assert.equal(svc.exposedApiKey, "override-key");
		assert.equal(svc.exposedBaseUrl, "https://override.example.com/v1");
	});

	it("does not fall back to the environment key for an empty override", () => {
		delete process.env.PORTKEY_API_KEY;
		assert.throws(
			() => new TestBaseService("", BASE_URL),
			/PORTKEY_API_KEY environment variable is not set/,
		);
		process.env.PORTKEY_API_KEY = "environment-key";
		assert.throws(
			() => new TestBaseService("", BASE_URL),
			/PORTKEY_API_KEY environment variable is not set/,
		);
		process.env.PORTKEY_API_KEY = "";
		assert.throws(
			() => new TestBaseService(undefined, BASE_URL),
			/PORTKEY_API_KEY environment variable is not set/,
		);
	});

	it("logs a distinct request id, keys only, status and duration per request", async () => {
		const svc = new TestBaseService("test-key", BASE_URL);
		enqueue({}, 200);
		enqueue({}, 201);
		const logs = captureLogs();
		const originalNow = Date.now;
		let clock = 1000;
		Date.now = () => {
			clock += 5;
			return clock;
		};
		try {
			await svc.read("/resources", { secret_filter: "private-value", page: 2 });
			await svc.read("/other");
		} finally {
			Date.now = originalNow;
			logs.restore();
		}

		assert.equal(logs.calls.debug.length, 2);
		assert.equal(logs.calls.info.length, 2);
		const [firstDebug, secondDebug] = logs.calls.debug;
		const [firstInfo, secondInfo] = logs.calls.info;
		const uuid =
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
		assert.match(String(firstDebug?.extra.requestId), uuid);
		assert.notEqual(firstDebug?.extra.requestId, secondDebug?.extra.requestId);
		assert.equal(firstInfo?.extra.requestId, firstDebug?.extra.requestId);
		assert.equal(secondInfo?.extra.requestId, secondDebug?.extra.requestId);

		assert.equal(firstDebug?.message, "HTTP request started");
		assert.equal(firstDebug?.extra.method, "GET");
		assert.equal(firstDebug?.extra.path, "/resources");
		assert.deepEqual(firstDebug?.extra.metadata, {
			paramKeys: ["secret_filter", "page"],
		});
		assert.deepEqual(secondDebug?.extra.metadata, { paramKeys: [] });

		assert.equal(firstInfo?.message, "HTTP request completed");
		assert.equal(firstInfo?.extra.method, "GET");
		assert.equal(firstInfo?.extra.path, "/resources");
		assert.equal(firstInfo?.extra.statusCode, 200);
		assert.equal(firstInfo?.extra.duration_ms, 5);
		assert.equal(secondInfo?.extra.statusCode, 201);
	});

	it("logs the upstream status, message and duration for HTTP failures", async () => {
		const svc = new TestBaseService("test-key", BASE_URL);
		enqueue({ error: { message: "Slow down" } }, 429);
		const logs = captureLogs();
		const originalNow = Date.now;
		let clock = 2000;
		Date.now = () => {
			clock += 7;
			return clock;
		};
		try {
			await assert.rejects(svc.remove("/resources/one"), /Slow down/);
		} finally {
			Date.now = originalNow;
			logs.restore();
		}
		assert.equal(logs.calls.error.length, 1);
		const [failure] = logs.calls.error;
		assert.equal(failure?.message, "HTTP request failed");
		assert.equal(failure?.extra.method, "DELETE");
		assert.equal(failure?.extra.path, "/resources/one");
		assert.equal(failure?.extra.statusCode, 429);
		assert.equal(failure?.extra.error, "Slow down");
		assert.equal(failure?.extra.duration_ms, 7);
		assert.equal(
			failure?.extra.requestId,
			logs.calls.debug[0]?.extra.requestId,
		);
	});

	it("logs network failures with their message, or the stringified value", async () => {
		const svc = new TestBaseService("test-key", BASE_URL);
		enqueueError(new TypeError("fetch failed"));
		enqueueError("socket closed");
		const logs = captureLogs();
		const originalNow = Date.now;
		let clock = 3000;
		Date.now = () => {
			clock += 9;
			return clock;
		};
		try {
			await assert.rejects(svc.read("/one"), /fetch failed/);
			await assert.rejects(svc.read("/two"));
		} finally {
			Date.now = originalNow;
			logs.restore();
		}
		assert.equal(logs.calls.error.length, 2);
		const [first, second] = logs.calls.error;
		assert.equal(first?.message, "HTTP request error");
		assert.equal(first?.extra.error, "fetch failed");
		assert.equal(first?.extra.path, "/one");
		assert.equal(first?.extra.method, "GET");
		assert.equal(first?.extra.duration_ms, 9);
		assert.equal(second?.extra.error, "socket closed");
		assert.equal(second?.extra.path, "/two");
	});
});

describe("path segment hardening", () => {
	const REFUSED = /Invalid path segment/;

	function service(): TestBaseService {
		return new TestBaseService("test-key", BASE_URL);
	}

	it("encodePathSegment refuses empty, dot and percent-encoded dot segments", () => {
		const svc = service();
		for (const value of [
			"",
			".",
			"..",
			"%2e",
			"%2E",
			"%2e%2e",
			"%2E%2E",
			".%2e",
			"%2e.",
		]) {
			assert.throws(() => svc.encode(value), REFUSED, JSON.stringify(value));
		}
	});

	it("encodePathSegment still encodes ordinary ids, slugs and reserved characters", () => {
		const svc = service();
		assert.equal(svc.encode("ws-123"), "ws-123");
		assert.equal(svc.encode("my.slug"), "my.slug");
		assert.equal(svc.encode("..a"), "..a");
		assert.equal(svc.encode("a b"), "a%20b");
		assert.equal(svc.encode("a/b"), "a%2Fb");
		assert.equal(svc.encode("%2e%2ex"), "%252e%252ex");
	});

	it("refuses a path that the URL parser would normalise, before fetch", async () => {
		const svc = service();
		await assert.rejects(
			svc.replace("/admin/workspaces/../users/u1", {}),
			/normalis/i,
		);
		await assert.rejects(
			svc.read("/admin/workspaces/%2e%2e/users/u1"),
			/normalis/i,
		);
		await assert.rejects(svc.remove("/a/./b"), /normalis/i);
		assert.equal(capturedFetches.length, 0);
	});

	it("allows paths with query strings and trailing slashes through the guard", async () => {
		const svc = service();
		enqueue({});
		await svc.read("/things/", { page: 1 });
		enqueue({});
		await svc.read("/providers/openai?workspace_id=ws%2F..");
		assert.equal(capturedFetches.length, 2);
		assert.equal(capturedUrl(1).pathname, "/v1/providers/openai");
	});

	it("workspace member operations refuse workspace_id '..' and send no request", async () => {
		const svc = new WorkspacesService("test-key", BASE_URL);
		const userId = "00000000-0000-0000-0000-000000000001";
		await assert.rejects(
			svc.updateWorkspaceMember("..", userId, { role: "admin" }),
			REFUSED,
		);
		await assert.rejects(svc.removeWorkspaceMember("..", userId), REFUSED);
		await assert.rejects(svc.getWorkspaceMember("..", userId), REFUSED);
		await assert.rejects(svc.listWorkspaceMembers(".."), REFUSED);
		await assert.rejects(
			svc.addWorkspaceMember("%2e%2e", { user_id: userId, role: "admin" }),
			REFUSED,
		);
		assert.equal(capturedFetches.length, 0);
	});

	it("guardrail MCP server mapping calls refuse guardrail_id '..' and send no request", async () => {
		const svc = new GuardrailsService("test-key", BASE_URL);
		await assert.rejects(svc.listGuardrailMcpServerMappings(".."), REFUSED);
		assert.equal(capturedFetches.length, 0);
	});

	it("analytics metadata group key goes through encodePathSegment", async () => {
		const svc = new AnalyticsService("test-key", BASE_URL);
		await assert.rejects(
			svc.getAnalyticsGroupMetadata("..", {
				time_of_generation_min: "2026-01-01T00:00:00Z",
				time_of_generation_max: "2026-01-02T00:00:00Z",
			} as never),
			REFUSED,
		);
		assert.equal(capturedFetches.length, 0);
	});

	it("tool layer: update_workspace_member with workspace_id '..' returns an error result and sends no request", async () => {
		const callbacks = new Map<
			string,
			(...args: unknown[]) => Promise<unknown>
		>();
		registerAllTools(
			{
				registerTool(
					name: string,
					_config: Record<string, unknown>,
					callback: (...args: unknown[]) => Promise<unknown>,
				): never {
					callbacks.set(name, callback);
					return {} as never;
				},
			} as never,
			{ workspaces: new WorkspacesService("test-key", BASE_URL) } as never,
		);
		const cb = callbacks.get("update_workspace_member");
		assert.ok(cb);
		const result = (await cb({
			workspace_id: "..",
			user_id: "00000000-0000-0000-0000-000000000001",
			role: "admin",
		})) as { isError?: boolean; content: Array<{ text: string }> };

		assert.equal(result.isError, true);
		assert.match(result.content[0]?.text ?? "", /Invalid path segment/);
		assert.doesNotMatch(result.content[0]?.text ?? "", /test-key/);
		assert.equal(capturedFetches.length, 0);
	});

	it("tool layer: registered inputSchema refuses dot segments for workspace_id and guardrail_id", () => {
		const configs = new Map<string, Record<string, unknown>>();
		registerAllTools(
			{
				registerTool(
					name: string,
					config: Record<string, unknown>,
					_callback: (...args: unknown[]) => Promise<unknown>,
				): never {
					configs.set(name, config);
					return {} as never;
				},
			} as never,
			{
				workspaces: new WorkspacesService("test-key", BASE_URL),
				guardrails: new GuardrailsService("test-key", BASE_URL),
			} as never,
		);
		const cases: Array<[string, string, Record<string, unknown>]> = [
			[
				"update_workspace_member",
				"workspace_id",
				{ user_id: "6f1c1f0e-3b8a-4c2d-9a47-0d5e8b2c7a11", role: "admin" },
			],
			["get_guardrail", "guardrail_id", {}],
		];
		for (const [tool, field, rest] of cases) {
			const schema = configs.get(tool)?.inputSchema as
				| { safeParse: (v: unknown) => { success: boolean } }
				| undefined;
			assert.ok(schema, `${tool} registers an inputSchema`);
			for (const bad of ["..", ".", "%2e%2e", ""]) {
				assert.equal(
					schema.safeParse({ ...rest, [field]: bad }).success,
					false,
					`${tool}.${field} must reject ${JSON.stringify(bad)}`,
				);
			}
			assert.equal(
				schema.safeParse({ ...rest, [field]: "ws-1" }).success,
				true,
				`${tool}.${field} accepts a normal id`,
			);
		}
	});

	it("tool input schemas reject dot segments for path ids", () => {
		for (const bad of ["..", ".", "%2e%2e", ""]) {
			assert.equal(PathIdSchema.safeParse(bad).success, false, bad);
		}
		for (const good of ["ws-1", "my.slug", "guard_abc", "a b"]) {
			assert.equal(PathIdSchema.safeParse(good).success, true, good);
		}
	});
});

describe("validateUrl override flags and hints", () => {
	it("names the override variable in each refusal", () => {
		delete process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL;
		delete process.env.PORTKEY_ALLOW_INSECURE_HTTP;
		assert.throws(
			() => validateUrl("https://127.0.0.1/v1"),
			(error: unknown) =>
				error instanceof Error &&
				error.message ===
					"Refusing to use a loopback or private-network PORTKEY_BASE_URL host: 127.0.0.1. Set PORTKEY_ALLOW_PRIVATE_BASE_URL=true to allow self-hosted gateways on loopback or private networks.",
		);
		assert.throws(
			() => validateUrl("http://gateway.example.com/v1"),
			(error: unknown) =>
				error instanceof Error &&
				error.message ===
					"Refusing insecure HTTP PORTKEY_BASE_URL: http://gateway.example.com. Set PORTKEY_ALLOW_INSECURE_HTTP=true only for a trusted self-hosted gateway when TLS is unavailable.",
		);
	});

	it("honours an override only when the whole value is 1, true or yes", () => {
		for (const value of ["1", "true", "yes", "YES", " True "]) {
			process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL = value;
			assert.doesNotThrow(() => validateUrl("https://127.0.0.1/v1"), value);
			process.env.PORTKEY_ALLOW_INSECURE_HTTP = value;
			assert.doesNotThrow(
				() => validateUrl("http://gateway.example.com/v1"),
				value,
			);
		}
		for (const value of ["not-true", "no1", "truthy", "yesterday", "10", ""]) {
			process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL = value;
			assert.throws(
				() => validateUrl("https://127.0.0.1/v1"),
				/Refusing to use a loopback or private-network/,
				value,
			);
			process.env.PORTKEY_ALLOW_INSECURE_HTTP = value;
			assert.throws(
				() => validateUrl("http://gateway.example.com/v1"),
				/Refusing insecure HTTP/,
				value,
			);
		}
	});
});

// MT31 (Stryker run 49460719673 on dev/0.16) left 20 survivors in
// src/services/base.service.ts. The tests in "BaseService API key redaction"
// kill the ones at 317, 327, 329, 330, 332, 333 and 335. The rest cannot change
// behaviour. Line numbers are those of that run.
//
// - 98 `halves[0] ?? ""` to a sentinel string (never covered): `split("::")`
//   always returns at least one element, so `halves[0]` is never undefined and
//   the fallback never runs. The `halves[1] ?? ""` on the next line is a
//   different case and is covered.
// - 140 (four mutants) and 143 (seven mutants), the `::` and `::1` early
//   returns and every mutation of their conditions: a host that skips them
//   falls through to the IPv4-compatible check at the end. `::` and `::1`, and
//   every other address whose first seven groups are zero, have a zero sixth
//   group, so the embedded address is 0.x.y.z and isPrivateIpv4 is true for
//   any first octet of 0. The early returns and the fall-through give the same
//   answer for every input, so `ipv6[7] === 1` flipped to true or to `!== 1`
//   cannot differ either. A scratch differential over every 8-group vector
//   from `0 1 ffff 100 fc00 fe80` confirmed it for all eleven mutants.
//
// MT37 (first sharded run 49544165726 on dev/0.16 at ea88621) left the same 12
// survivors in this file, still equivalent (now one line further down, after
// the import #377 added). That run predates #377's change to redactApiKey, which
// now calls redactStringValues. Its mutants were applied by hand: an empty value
// list, a sentinel value, returning the text as it is, and the placeholder
// guard forced either way. The tests in "BaseService API key redaction" kill
// all five.
describe("BaseService API key redaction", () => {
	const KEY = "sk-live-mt31-secret";

	it("trims a padded PORTKEY_API_KEY, sends the bare key and redacts it from an upstream error", async () => {
		// fetch strips whitespace from a header value, so upstream echoes the bare
		// key. The service must hold the bare key for both sending and scrubbing.
		process.env.PORTKEY_API_KEY = `  ${KEY}\n`;
		const service = new TestBaseService(undefined, BASE_URL);
		assert.equal(service.exposedApiKey, KEY);
		enqueue({ error: { message: `Invalid key ${KEY}` } }, 401);

		await assert.rejects(service.read("/resources"), (error: unknown) => {
			assert.equal((error as Error).message, "Invalid key [REDACTED]");
			return true;
		});
		assert.equal(capturedHeaders(0)["x-portkey-api-key"], KEY);
	});

	it("treats a whitespace-only PORTKEY_API_KEY as unset", () => {
		process.env.PORTKEY_API_KEY = " \t\n";
		assert.throws(
			() => new TestBaseService(),
			/PORTKEY_API_KEY environment variable is not set/,
		);
	});

	it("redacts the API key from the message, slug, code and type of an upstream error", async () => {
		const service = new TestBaseService(KEY, BASE_URL);
		enqueue(
			{
				error: {
					message: `Invalid key ${KEY}`,
					slug: `slug-${KEY}`,
					code: `code-${KEY}`,
					type: `type-${KEY}`,
				},
			},
			401,
		);

		await assert.rejects(service.read("/resources"), (error: unknown) => {
			const fetchError = error as {
				message: string;
				response: {
					message: string;
					slug?: string;
					code?: string;
					type?: string;
				};
			};
			assert.equal(fetchError.message, "Invalid key [REDACTED]");
			assert.equal(fetchError.response.message, "Invalid key [REDACTED]");
			assert.equal(fetchError.response.slug, "slug-[REDACTED]");
			assert.equal(fetchError.response.code, "code-[REDACTED]");
			assert.equal(fetchError.response.type, "type-[REDACTED]");
			return true;
		});
	});

	it("redacts every spelling of a key with +, / and = from the error and the HTTP failure log", async () => {
		const key = "caller+key/ABCD=EFGH~1234";
		const encoded = encodeURIComponent(key);
		const lowerHex = encoded.replace(/%[0-9A-F]{2}/g, (hex) =>
			hex.toLowerCase(),
		);
		const jsonEscaped = JSON.stringify(key).slice(1, -1);
		// A key with a quote and a backslash, so its JSON-escaped spelling differs.
		const quoted = 'caller"key\\ABCD-EFGH-1234';
		for (const [apiKey, echoes] of [
			[key, [key, encoded, lowerHex]],
			[quoted, [quoted, JSON.stringify(quoted).slice(1, -1)]],
		] as const) {
			const service = new TestBaseService(apiKey, BASE_URL);
			enqueue(
				{
					error: {
						message: `bad key ${echoes.join(" | ")} ; x=${encodeURIComponent(apiKey)}`,
					},
				},
				401,
			);
			const original = Logger.error;
			const logged: Array<Record<string, unknown>> = [];
			Logger.error = ((_message: string, extra?: Record<string, unknown>) => {
				logged.push(extra ?? {});
			}) as typeof Logger.error;
			let thrown = "";
			try {
				await assert.rejects(service.read("/resources"), (error: unknown) => {
					thrown = (error as Error).message;
					return true;
				});
			} finally {
				Logger.error = original;
			}
			assert.equal(logged.length, 1);
			const line = String(logged[0]?.error);
			assert.match(line, /\[REDACTED\]/);
			for (const spelling of [
				apiKey,
				encodeURIComponent(apiKey),
				...echoes,
				...(apiKey === key ? [jsonEscaped, lowerHex] : []),
			]) {
				assert.ok(!line.includes(spelling), `log line kept ${spelling}`);
				assert.ok(!thrown.includes(spelling), `error kept ${spelling}`);
			}
		}
	});

	it("leaves the missing-credential placeholder as it is in an unauthenticated error", async () => {
		const service = new TestBaseService(MISSING_API_KEY_PLACEHOLDER, BASE_URL);
		enqueue(
			{ error: { message: `not found: ${MISSING_API_KEY_PLACEHOLDER}` } },
			404,
		);

		await assert.rejects(
			service.readPublic("/model-configs/pricing/openai/gpt-5"),
			(error: unknown) => {
				assert.equal(
					(error as Error).message,
					`not found: ${MISSING_API_KEY_PLACEHOLDER}`,
				);
				return true;
			},
		);
	});
});

describe("isPrivateOrLocalHost host parsing", () => {
	it("anchors the dotted-quad match to the whole host", () => {
		assert.equal(isPrivateOrLocalHost("10.0.0.1.nip.io"), false);
		assert.equal(isPrivateOrLocalHost("evil.10.0.0.1"), false);
		assert.equal(isPrivateOrLocalHost("10.0.0.1"), true);
	});

	it("trims, lowercases and strips only the outer brackets", () => {
		assert.equal(isPrivateOrLocalHost("  10.0.0.1 "), true);
		assert.equal(isPrivateOrLocalHost(" LocalHost "), true);
		assert.equal(isPrivateOrLocalHost("[::1]"), true);
		assert.equal(isPrivateOrLocalHost("[fe80::1]"), true);
		assert.equal(isPrivateOrLocalHost("10.[0.0.1"), false);
		assert.equal(isPrivateOrLocalHost("10.0.0].1"), false);
		assert.equal(isPrivateOrLocalHost("[10.0.0.1"), true);
		assert.equal(isPrivateOrLocalHost("10.0.0.1]"), true);
	});

	// new URL() canonicalises hostnames, so validateUrl never hands the parser a
	// malformed literal. The parser still has to reject one rather than guess at a
	// private address, so these call the export directly.
	it("treats an IPv4 octet above 255 as not an address", () => {
		for (const host of [
			"10.256.0.1",
			"127.0.0.256",
			"192.168.300.1",
			"172.16.0.999",
			"0.0.0.256",
			"::ffff:10.0.0.300",
		]) {
			assert.equal(isPrivateOrLocalHost(host), false, host);
		}
		assert.equal(isPrivateOrLocalHost("10.255.0.1"), true);
		assert.equal(isPrivateOrLocalHost("::ffff:10.0.0.255"), true);
	});

	it("rejects an IPv6 literal with more than one '::'", () => {
		for (const host of ["::1::", "fe80::1::2", "::ffff::a00:1"]) {
			assert.equal(isPrivateOrLocalHost(host), false, host);
		}
		assert.equal(isPrivateOrLocalHost("fe80::1"), true);
	});

	it("rejects IPv6 groups that are not 1 to 4 hex digits", () => {
		for (const host of [
			"fe80::zz",
			"fe80::1:zz",
			"fe80::zz1",
			"fe80::1zz",
			"fe80::12345",
			"fe80:::1",
			"zz::1",
		]) {
			assert.equal(isPrivateOrLocalHost(host), false, host);
		}
		assert.equal(isPrivateOrLocalHost("fe80::1234"), true);
		assert.equal(isPrivateOrLocalHost("fe80::a"), true);
	});

	it("requires exactly eight groups when there is no '::'", () => {
		for (const host of ["fe80:1", "fe80:0:0:0:0:0:1", "fe80:0:0:0:0:0:0:0:1"]) {
			assert.equal(isPrivateOrLocalHost(host), false, host);
		}
		assert.equal(isPrivateOrLocalHost("fe80:0:0:0:0:0:0:1"), true);
	});

	it("lets '::' stand for exactly one group but not for none", () => {
		// Eight written groups plus "::" leaves nothing for "::" to expand to.
		assert.equal(isPrivateOrLocalHost("fe80:2:3:4::5:6:7:8"), false);
		assert.equal(isPrivateOrLocalHost("fe80:2:3::4:5:6:7"), true);
		assert.equal(isPrivateOrLocalHost("fe80::2:3:4:5:6:7"), true);
		// Nine written groups would leave a negative expansion.
		assert.equal(isPrivateOrLocalHost("fe80:2:3:4::5:6:7:8:9"), false);
	});

	it("only treats ::1 as loopback when the first seven groups are zero", () => {
		assert.equal(isPrivateOrLocalHost("::1"), true);
		assert.equal(isPrivateOrLocalHost("0:0:0:0:0:0:0:1"), true);
		assert.equal(isPrivateOrLocalHost("2001:db8:1:2:3:4:5:1"), false);
		assert.equal(isPrivateOrLocalHost("1:2:3:4:5:6:7:1"), false);
		assert.equal(isPrivateOrLocalHost("2001:db8::1"), false);
	});

	it("only unwraps IPv4-mapped and IPv4-compatible hosts with a zero fifth group", () => {
		assert.equal(isPrivateOrLocalHost("::ffff:a00:1"), true);
		assert.equal(isPrivateOrLocalHost("::a00:1"), true);
		// A non-zero fifth group is neither form, so the embedded 10.0.0.1 is inert.
		assert.equal(isPrivateOrLocalHost("::1:ffff:a00:1"), false);
		assert.equal(isPrivateOrLocalHost("::1:0:a00:1"), false);
		// A sixth group that is neither 0 nor ffff is not a mapped form either.
		assert.equal(isPrivateOrLocalHost("::5:a00:1"), false);
		assert.equal(isPrivateOrLocalHost("::1:5:a00:1"), false);
	});

	it("only unwraps NAT64 hosts whose middle four groups are all zero", () => {
		assert.equal(isPrivateOrLocalHost("64:ff9b::a00:1"), true);
		assert.equal(isPrivateOrLocalHost("64:ff9b:0:0:0:0:a00:1"), true);
		assert.equal(isPrivateOrLocalHost("64:ff9b:1::a00:1"), false);
		assert.equal(isPrivateOrLocalHost("64:ff9b::1:0:a00:1"), false);
		assert.equal(isPrivateOrLocalHost("64:ff9b:1:2:3:4:a00:1"), false);
	});
});

describe("pagination argument schemas", () => {
	const page = (value: unknown) => CurrentPageSchema.safeParse(value);
	const size = (value: unknown) => pageSizeSchema(50).safeParse(value);

	it("accept numbers and plain digit strings, trimmed", () => {
		assert.equal(page(0).data, 0);
		assert.equal(page(7).data, 7);
		assert.equal(page("7").data, 7);
		assert.equal(page(" 3 ").data, 3);
		assert.equal(page("007").data, 7);
		assert.equal(size(50).data, 50);
		assert.equal(size("25").data, 25);
		assert.equal(size("\t10\n").data, 10);
	});

	it("treat undefined and null as not set", () => {
		for (const value of [undefined, null]) {
			assert.equal(page(value).success, true);
			assert.equal(page(value).data, undefined);
			assert.equal(size(value).success, true);
			assert.equal(size(value).data, undefined);
		}
	});

	it("reject values z.coerce used to turn into numbers", () => {
		const coerced = ["", "   ", true, false, [], [5], "0x10", "1e2", "1.0"];
		for (const value of coerced) {
			assert.equal(page(value).success, false, `page ${JSON.stringify(value)}`);
			assert.equal(size(value).success, false, `size ${JSON.stringify(value)}`);
		}
	});

	it("keep the integer, sign and max bounds", () => {
		for (const value of [-1, "-1", "+1", 1.5, "1.5", {}, "abc", "١٢"]) {
			assert.equal(page(value).success, false, `page ${JSON.stringify(value)}`);
			assert.equal(size(value).success, false, `size ${JSON.stringify(value)}`);
		}
		assert.equal(page(0).success, true);
		assert.equal(size(0).success, false);
		assert.equal(size("0").success, false);
		assert.equal(size(51).success, false);
		assert.equal(size("51").success, false);
	});
});
