import crypto from "node:crypto";
import { resolveBaseUrlEnv } from "../lib/base-url.js";
import { ConfigError } from "../lib/config.js";
import {
	buildQueryString,
	FetchError,
	fetchWithTimeout,
	getMaxUpstreamBodyBytes,
	MAX_UPSTREAM_BODY_BYTES_ENV,
	type PortkeyApiError,
	parseErrorResponse,
	ResponseBodyTooLargeError,
	readBoundedText,
} from "../lib/fetch.js";
import { Logger } from "../lib/logger.js";
import { isInvalidPathSegment } from "../lib/path-segment.js";
import { redactStringValues } from "../lib/redact-values.js";
import { scrubSentCredentials } from "../lib/sent-credentials.js";

export const DEFAULT_BASE_URL = "https://api.portkey.ai/v1";
const DEFAULT_PUBLIC_BASE_URL = "https://api.portkey.ai";

/**
 * Derive the `/v2` sibling of a configured `/v1` base URL.
 *
 * Portkey serves deployments, organisation defaults, and SCIM groups only
 * under `/v2`; the `/v1` paths fall through to the gateway's generic
 * "x-portkey-config or x-portkey-provider header is required" catch-all,
 * which is indistinguishable from a nonexistent route. Swapping the version
 * segment (rather than hardcoding `https://api.portkey.ai/v2`) keeps a
 * self-hosted PORTKEY_BASE_URL working. A base URL that does not end in
 * `/v1` is returned unchanged, since we cannot know how it versions.
 */
function toV2BaseUrl(baseUrl: string): string {
	return baseUrl.replace(/\/v1$/, "/v2");
}

/**
 * Sentinel credential substituted by {@link getSharedPortkeyService} (see
 * src/services/index.ts) when PORTKEY_API_KEY is unset, so the shared
 * service can still complete `initialize`/`tools/list` without credentials.
 * Defined here (rather than in services/index.ts, which imports from this
 * module) so both files can share one constant without an import cycle.
 */
export const MISSING_API_KEY_PLACEHOLDER = "__PORTKEY_API_KEY_NOT_CONFIGURED__";

/**
 * The operator's PORTKEY_API_KEY with leading and trailing whitespace removed,
 * or undefined when it is unset or blank. fetch strips that whitespace from a
 * header value, so upstream sees and echoes the bare key; every read for
 * sending or scrubbing goes through here so both hold the same string.
 */
export function readOperatorApiKey(): string | undefined {
	const key = process.env.PORTKEY_API_KEY?.trim();
	return key ? key : undefined;
}

// The key is scrubbed from every result by exact match, so a 1 to 3 character
// value would mangle every response. 16 sits well under any real Portkey key
// and above the 10 characters of "[REDACTED]", so a scrubbed result never grows.
export const MIN_CALLER_KEY_LENGTH = 16;

/**
 * The keys a server's tool results and diagnostics must never carry: the
 * caller's key when one was given, and the operator's PORTKEY_API_KEY, read the
 * same way getSharedPortkeyService reads it. A caller's key is always scrubbed.
 * The operator key is scrubbed too, because an upstream record can hold it even
 * when the request ran on a caller's key. An operator key under the caller-key
 * minimum is left out, since scrubbing a short value would mangle every result.
 */
export function resolveRedactValues(
	portkeyApiKey: string | undefined,
): string[] {
	const values = portkeyApiKey === undefined ? [] : [portkeyApiKey];
	const key = readOperatorApiKey();
	if (
		key !== undefined &&
		key.length >= MIN_CALLER_KEY_LENGTH &&
		key !== MISSING_API_KEY_PLACEHOLDER &&
		key !== portkeyApiKey
	) {
		values.push(key);
	}
	return values;
}

/** How much of a request path a log line or error keeps. */
const MAX_LOGGED_PATH_LENGTH = 512;

const PRIVATE_BASE_URL_OVERRIDE_HINT =
	"Set PORTKEY_ALLOW_PRIVATE_BASE_URL=true to allow self-hosted gateways on loopback or private networks.";
const INSECURE_HTTP_OVERRIDE_HINT =
	"Set PORTKEY_ALLOW_INSECURE_HTTP=true only for a trusted self-hosted gateway when TLS is unavailable.";

function parseIpv4(host: string): [number, number, number, number] | null {
	const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (!match) {
		return null;
	}
	const parts = match.slice(1).map(Number);
	if (parts.some((part) => part > 255)) {
		return null;
	}
	return parts as [number, number, number, number];
}

function isPrivateIpv4([a, b]: readonly number[]): boolean {
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 100 && b >= 64 && b <= 127)
	);
}

function parseIpv6(host: string): number[] | null {
	let normalized = host;
	if (normalized.includes(".")) {
		const separator = normalized.lastIndexOf(":");
		const ipv4 = parseIpv4(normalized.slice(separator + 1));
		if (separator < 0 || !ipv4) {
			return null;
		}
		normalized = `${normalized.slice(0, separator)}:${((ipv4[0] << 8) | ipv4[1]).toString(16)}:${((ipv4[2] << 8) | ipv4[3]).toString(16)}`;
	}

	const halves = normalized.split("::");
	if (halves.length > 2) {
		return null;
	}
	const parseHalf = (half: string): number[] | null => {
		if (!half) {
			return [];
		}
		const values = half.split(":");
		if (values.some((value) => !/^[0-9a-f]{1,4}$/.test(value))) {
			return null;
		}
		return values.map((value) => Number.parseInt(value, 16));
	};
	const left = parseHalf(halves[0] ?? "");
	const right = parseHalf(halves[1] ?? "");
	if (!left || !right) {
		return null;
	}
	if (halves.length === 1) {
		return left.length === 8 ? left : null;
	}
	const omitted = 8 - left.length - right.length;
	if (omitted < 1) {
		return null;
	}
	return [...left, ...Array.from({ length: omitted }, () => 0), ...right];
}

/**
 * Detect literal loopback / private / link-local hosts so a malicious or
 * misconfigured PORTKEY_BASE_URL cannot turn the outbound client into an SSRF
 * vector against internal services (e.g. cloud metadata at 169.254.169.254).
 * Only literal IP ranges and localhost are blocked — internal DNS names such as
 * `gateway.internal` remain allowed, and PORTKEY_ALLOW_PRIVATE_BASE_URL is an
 * explicit opt-out for self-hosted gateways on literal private addresses.
 */
export function isPrivateOrLocalHost(hostname: string): boolean {
	const unwrapped = hostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, "");
	const host = unwrapped.replace(/\.+$/, "");
	if (isPrivateHostName(host)) {
		return true;
	}
	if (host === unwrapped) {
		return false;
	}
	// Two or more trailing dots keep the URL parser from folding IPv4 shorthand
	// ("127.1.." stays a domain), so also judge the stripped name by the form the
	// parser gives it with one dot. Hosts like this don't resolve; this only
	// keeps the guard from reading them more loosely than the parser would.
	let canonical: string;
	try {
		canonical = new URL(`https://${host}/`).hostname.replace(/^\[|\]$/g, "");
	} catch {
		return false;
	}
	return canonical !== host && isPrivateHostName(canonical);
}

function isPrivateHostName(host: string): boolean {
	if (host === "localhost" || host.endsWith(".localhost")) {
		return true;
	}

	const ipv4 = parseIpv4(host);
	if (ipv4) {
		return isPrivateIpv4(ipv4);
	}

	const ipv6 = parseIpv6(host);
	if (!ipv6) {
		return false;
	}
	if (ipv6.every((part) => part === 0)) {
		return true;
	}
	if (ipv6.slice(0, 7).every((part) => part === 0) && ipv6[7] === 1) {
		return true;
	}
	if (
		(ipv6[0] & 0xfe00) === 0xfc00 ||
		(ipv6[0] & 0xffc0) === 0xfe80 ||
		(ipv6[0] & 0xffc0) === 0xfec0
	) {
		return true;
	}
	const embeddedIpv4 = [
		ipv6[6] >> 8,
		ipv6[6] & 0xff,
		ipv6[7] >> 8,
		ipv6[7] & 0xff,
	];
	const zeroPrefix = ipv6.slice(0, 4).every((part) => part === 0);
	// ::ffff:0:0/96 (mapped), ::/96 (IPv4-compatible) and 64:ff9b::/96 (NAT64)
	// all carry a v4 address in the last 32 bits.
	if (
		(zeroPrefix && ipv6[4] === 0 && (ipv6[5] === 0xffff || ipv6[5] === 0)) ||
		(ipv6[0] === 0x64 &&
			ipv6[1] === 0xff9b &&
			ipv6.slice(2, 6).every((part) => part === 0))
	) {
		return isPrivateIpv4(embeddedIpv4);
	}
	return false;
}

export function validateUrl(url: string): void {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch (error) {
		if (error instanceof TypeError) {
			throw new ConfigError(`Invalid base URL: ${url}`);
		}
		throw error;
	}

	if (!["http:", "https:"].includes(parsed.protocol)) {
		throw new ConfigError(`Invalid URL protocol: ${parsed.protocol}`);
	}

	const allowPrivate = /^(1|true|yes)$/i.test(
		process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL?.trim() ?? "",
	);
	if (!allowPrivate && isPrivateOrLocalHost(parsed.hostname)) {
		throw new ConfigError(
			`Refusing to use a loopback or private-network PORTKEY_BASE_URL host: ${parsed.hostname}. ${PRIVATE_BASE_URL_OVERRIDE_HINT}`,
		);
	}

	const allowInsecureHttp = /^(1|true|yes)$/i.test(
		process.env.PORTKEY_ALLOW_INSECURE_HTTP?.trim() ?? "",
	);
	if (parsed.protocol === "http:" && !allowInsecureHttp) {
		throw new ConfigError(
			`Refusing insecure HTTP PORTKEY_BASE_URL: ${parsed.origin}. ${INSECURE_HTTP_OVERRIDE_HINT}`,
		);
	}
}

type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

interface ExecuteRequestOptions {
	params?: object;
	body?: unknown;
	allowNoContent?: boolean;
	/** A successful response with no body also counts as no content. */
	allowEmptyBody?: boolean;
	baseUrl?: string;
	authenticate?: boolean;
	/** Credentials in the body, removed from an error before it is logged. */
	sentSecrets?: unknown;
}

/**
 * Sentinel returned when `allowNoContent` is set and the upstream responds
 * with HTTP 204. A 204 carries no body, so there is no real `T` to hand
 * back — returning this sentinel instead of fabricating `{} as T` means the
 * type system forces every caller to decide what "no content" means for
 * them, rather than silently exposing an object that lies about carrying
 * `T`'s fields.
 */
export const NO_CONTENT = Symbol("NoContent");
export type NoContent = typeof NO_CONTENT;

/** Narrows a `delete<T>()` result away from the {@link NoContent} sentinel. */
export function isNoContent<T>(value: T | NoContent): value is NoContent {
	return value === NO_CONTENT;
}

export class BaseService {
	protected readonly apiKey: string;
	protected readonly baseUrl: string;
	protected readonly v2BaseUrl: string;
	protected readonly timeout: number = 30000;

	constructor(apiKeyOverride?: string, baseUrlOverride?: string) {
		// Use provided API key or fall back to environment variable
		const apiKey = apiKeyOverride ?? readOperatorApiKey();
		if (!apiKey) {
			throw new Error("PORTKEY_API_KEY environment variable is not set");
		}
		this.apiKey = apiKey;

		const baseUrl = baseUrlOverride ?? resolveBaseUrlEnv() ?? DEFAULT_BASE_URL;
		validateUrl(baseUrl);
		this.baseUrl = baseUrl.replace(/\/+$/, "");
		this.v2BaseUrl = toV2BaseUrl(this.baseUrl);
	}

	/**
	 * Encode a caller-supplied value for use as one URL path segment. "", "."
	 * and ".." (including percent-encoded forms) are refused: fetch's URL
	 * parser would collapse them and send the request to a different endpoint.
	 */
	protected encodePathSegment(value: string): string {
		if (isInvalidPathSegment(value)) {
			throw new Error('Invalid path segment: must not be empty, "." or ".."');
		}
		return encodeURIComponent(value);
	}

	/**
	 * Defence in depth: refuse to send a request whose path the URL parser
	 * rewrote (dot segments), since that would reach a different endpoint than
	 * the one the service built.
	 */
	private assertPathNotNormalised(
		baseUrl: string,
		path: string,
		url: string,
	): void {
		const queryIndex = path.search(/[?#]/);
		const builtPath = queryIndex === -1 ? path : path.slice(0, queryIndex);
		const expected = `${new URL(baseUrl).pathname.replace(/\/+$/, "")}${builtPath}`;
		if (new URL(url).pathname !== expected) {
			throw new Error(
				"Refusing request: the request path would be normalised by the URL parser",
			);
		}
	}

	private buildUrl(
		path: string,
		params?: object,
		baseUrl = this.baseUrl,
	): string {
		return `${baseUrl}${path}${buildQueryString(params)}`;
	}

	private buildHeaders(
		method: HttpMethod,
		authenticate = true,
	): Record<string, string> {
		const headers: Record<string, string> = { Accept: "application/json" };
		if (authenticate) headers["x-portkey-api-key"] = this.apiKey;

		if (method === "POST" || method === "PUT") {
			headers["Content-Type"] = "application/json";
		}

		return headers;
	}

	private serializeBody(body: unknown): string | undefined {
		return body ? JSON.stringify(body) : undefined;
	}

	/**
	 * Remove this service's API key, and the operator's on a caller-key request,
	 * from text headed for a log or an error.
	 * An upstream 401 body can echo the key it rejected, and that text becomes
	 * a FetchError message, a log line and a tool result. It goes through the
	 * same scrubber as tool results, so the JSON-escaped and percent-encoded
	 * spellings of a key are removed here too.
	 */
	private redactApiKey(text: string): string {
		// The placeholder isn't a key, so it stays readable.
		const own =
			this.apiKey === MISSING_API_KEY_PLACEHOLDER ? undefined : this.apiKey;
		return redactStringValues(text, resolveRedactValues(own));
	}

	private redactApiError(apiError: PortkeyApiError): PortkeyApiError {
		return {
			...apiError,
			message: this.redactApiKey(apiError.message),
			...(apiError.slug === undefined
				? {}
				: { slug: this.redactApiKey(apiError.slug) }),
			...(apiError.code === undefined
				? {}
				: { code: this.redactApiKey(apiError.code) }),
			...(apiError.type === undefined
				? {}
				: { type: this.redactApiKey(apiError.type) }),
		};
	}

	/**
	 * The request path as it goes into a log line or an error. Some paths carry
	 * an ID an upstream list response chose (migrate_prompt's next request, for
	 * one), so a hostile upstream could put the key or a huge string in it. The
	 * key is scrubbed first and the length capped after, so a cut can't leave
	 * part of the key behind.
	 */
	private loggablePath(path: string): string {
		const scrubbed = this.redactApiKey(path);
		return scrubbed.length > MAX_LOGGED_PATH_LENGTH
			? `${scrubbed.slice(0, MAX_LOGGED_PATH_LENGTH)}...`
			: scrubbed;
	}

	private async executeRequest<T>(
		method: HttpMethod,
		path: string,
		options: ExecuteRequestOptions = {},
	): Promise<T | NoContent> {
		// The shared service substitutes this placeholder for a missing
		// PORTKEY_API_KEY so startup (initialize/tools/list) can still
		// succeed without credentials. Catch it here, on the first
		// authenticated call, instead of sending it upstream as a real
		// credential — that would just cost a doomed round-trip and surface
		// an opaque 401 instead of telling the caller what to fix.
		if (
			(options.authenticate ?? true) &&
			this.apiKey === MISSING_API_KEY_PLACEHOLDER
		) {
			throw new Error(
				"PORTKEY_API_KEY is not configured. Set the PORTKEY_API_KEY environment variable to a valid Portkey Admin API key.",
			);
		}

		const requestId = crypto.randomUUID();
		const url = this.buildUrl(path, options.params, options.baseUrl);
		this.assertPathNotNormalised(options.baseUrl ?? this.baseUrl, path, url);
		const startTime = Date.now();
		const loggedPath = this.loggablePath(path);

		// Log only the param keys, never the composed URL — query values can carry
		// sensitive identifiers and should not land in debug logs.
		Logger.debug("HTTP request started", {
			requestId,
			method,
			path: loggedPath,
			metadata: {
				paramKeys: options.params ? Object.keys(options.params) : [],
			},
		});

		const maxBodyBytes = getMaxUpstreamBodyBytes();

		try {
			const response = await fetchWithTimeout(url, {
				method,
				redirect: "manual",
				headers: this.buildHeaders(method, options.authenticate),
				body: this.serializeBody(options.body),
				timeout: this.timeout,
			});

			const duration_ms = Date.now() - startTime;

			if (!response.ok) {
				const apiError = this.redactApiError(
					await parseErrorResponse(
						response,
						maxBodyBytes,
						(text, piecesOnly) => {
							const own = this.redactApiKey(text);
							return options.sentSecrets === undefined
								? own
								: scrubSentCredentials(
										own,
										options.sentSecrets,
										response.status,
										piecesOnly,
									);
						},
					),
				);
				Logger.error("HTTP request failed", {
					requestId,
					method,
					path: loggedPath,
					statusCode: response.status,
					duration_ms,
					error: apiError.message,
				});
				throw new FetchError(apiError.message, response.status, apiError);
			}

			Logger.info("HTTP request completed", {
				requestId,
				method,
				path: loggedPath,
				statusCode: response.status,
				duration_ms,
			});

			if (options.allowNoContent && response.status === 204) {
				return NO_CONTENT;
			}

			try {
				const text = await readBoundedText(response, maxBodyBytes);
				if (options.allowEmptyBody && text === "") return NO_CONTENT;
				return JSON.parse(text) as T;
			} catch (error) {
				if (error instanceof ResponseBodyTooLargeError) {
					// Never truncate: a partial JSON body is useless, so say what
					// happened and how to get a smaller response or a bigger limit.
					throw new Error(
						`Portkey ${method} ${loggedPath} returned a response larger than ${maxBodyBytes} bytes (${MAX_UPSTREAM_BODY_BYTES_ENV}). Narrow the request with filters or a smaller page_size, or raise the limit.`,
					);
				}
				// A parse error quotes the start of the body, and a body that
				// echoes a key would leave part of it, which no scrub matches.
				if (error instanceof SyntaxError) {
					// The status goes on the error too, for a write whose text is
					// withheld.
					throw Object.assign(
						new Error(
							`Portkey ${method} ${loggedPath} returned a response that is not valid JSON (HTTP ${response.status})`,
						),
						{ status: response.status },
					);
				}
				throw error;
			}
		} catch (error) {
			const duration_ms = Date.now() - startTime;
			// Only log network/system errors (TypeError, AbortError, etc.)
			// FetchError from HTTP failures is already logged above
			if (!(error instanceof FetchError)) {
				let message = this.redactApiKey(
					error instanceof Error ? error.message : String(error),
				);
				if (options.sentSecrets !== undefined) {
					message = scrubSentCredentials(message, options.sentSecrets);
				}
				Logger.error("HTTP request error", {
					requestId,
					method,
					path: loggedPath,
					duration_ms,
					error: message,
				});
			}
			throw error;
		}
	}

	/**
	 * Asserts that a request known not to set `allowNoContent` never actually
	 * resolves to the {@link NoContent} sentinel. `get`/`post`/`put`/`getPublic`
	 * never pass `allowNoContent`, so `executeRequest` cannot take the 204
	 * branch for them — this only guards against that invariant breaking.
	 */
	private rejectNoContent<T>(result: T | NoContent): T {
		if (isNoContent(result)) {
			throw new Error(
				"Unexpected HTTP 204 No Content response for a request that did not allow it",
			);
		}
		return result;
	}

	protected async get<T>(path: string, params?: object): Promise<T> {
		return this.rejectNoContent(
			await this.executeRequest<T>("GET", path, { params }),
		);
	}

	/** Read an unauthenticated Portkey public-catalog endpoint outside /v1. */
	protected async getPublic<T>(path: string, params?: object): Promise<T> {
		return this.rejectNoContent(
			await this.executeRequest<T>("GET", path, {
				params,
				baseUrl: DEFAULT_PUBLIC_BASE_URL,
				authenticate: false,
			}),
		);
	}

	/** Read a `/v2`-only admin endpoint. See {@link toV2BaseUrl}. */
	protected async getV2<T>(path: string, params?: object): Promise<T> {
		return this.rejectNoContent(
			await this.executeRequest<T>("GET", path, {
				params,
				baseUrl: this.v2BaseUrl,
			}),
		);
	}

	protected async post<T>(
		path: string,
		body?: unknown,
		sentSecrets?: unknown,
	): Promise<T> {
		return this.rejectNoContent(
			await this.executeRequest<T>("POST", path, { body, sentSecrets }),
		);
	}

	/** Write to a `/v2`-only admin endpoint. See {@link toV2BaseUrl}. */
	protected async postV2<T>(
		path: string,
		body?: unknown,
		sentSecrets?: unknown,
	): Promise<T> {
		return this.rejectNoContent(
			await this.executeRequest<T>("POST", path, {
				body,
				baseUrl: this.v2BaseUrl,
				sentSecrets,
			}),
		);
	}

	/** Update a `/v2`-only admin endpoint. See {@link toV2BaseUrl}. */
	protected async putV2<T>(
		path: string,
		body?: unknown,
		sentSecrets?: unknown,
	): Promise<T> {
		return this.rejectNoContent(
			await this.executeRequest<T>("PUT", path, {
				body,
				baseUrl: this.v2BaseUrl,
				sentSecrets,
			}),
		);
	}

	protected async put<T>(
		path: string,
		body?: unknown,
		params?: object,
		sentSecrets?: unknown,
	): Promise<T> {
		return this.rejectNoContent(
			await this.executeRequest<T>("PUT", path, { body, params, sentSecrets }),
		);
	}

	/**
	 * DELETE responses may legitimately come back as HTTP 204. Callers get
	 * `T | NoContent` back and must narrow with {@link isNoContent} instead of
	 * being handed a fabricated `{}` that silently claims to be a real `T`.
	 */
	protected async delete<T>(
		path: string,
		params?: object,
		{ allowEmptyBody = false } = {},
	): Promise<T | NoContent> {
		return this.executeRequest<T>("DELETE", path, {
			params,
			allowNoContent: true,
			allowEmptyBody,
		});
	}

	/** Delete on a `/v2`-only admin endpoint. See {@link toV2BaseUrl}. */
	protected async deleteV2<T>(
		path: string,
		params?: object,
	): Promise<T | NoContent> {
		return this.executeRequest<T>("DELETE", path, {
			params,
			allowNoContent: true,
			baseUrl: this.v2BaseUrl,
		});
	}
}
