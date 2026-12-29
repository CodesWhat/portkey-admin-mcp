/**
 * HTTP fetch utilities with timeout support
 */

import { ConfigError } from "./config.js";
import { redactErrorText, type ScrubExact } from "./error-text-redaction.js";

export class FetchError extends Error {
	constructor(
		message: string,
		public status?: number,
		public response?: unknown,
	) {
		super(message);
		this.name = "FetchError";
	}
}

export const DEFAULT_MAX_UPSTREAM_BODY_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_TOOL_RESULT_BYTES = 4 * 1024 * 1024;
const MAX_CONFIGURABLE_BYTES = 1024 * 1024 * 1024;

export const MAX_UPSTREAM_BODY_BYTES_ENV = "PORTKEY_MAX_UPSTREAM_BODY_BYTES";
export const MAX_TOOL_RESULT_BYTES_ENV = "PORTKEY_MAX_TOOL_RESULT_BYTES";

/**
 * Read a byte limit from the environment. Unset or blank uses the default;
 * anything that is not a positive integer up to 1 GiB throws instead of
 * silently falling back, so a typo can't quietly disable the cap.
 */
export function resolveByteLimit(envName: string, fallback: number): number {
	const raw = process.env[envName]?.trim();
	if (!raw) return fallback;
	const parsed = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
	if (
		!Number.isSafeInteger(parsed) ||
		parsed < 1 ||
		parsed > MAX_CONFIGURABLE_BYTES
	) {
		throw new ConfigError(
			`Invalid ${envName} value: ${raw}. Must be a positive integer number of bytes (1-${MAX_CONFIGURABLE_BYTES})`,
		);
	}
	return parsed;
}

export function getMaxUpstreamBodyBytes(): number {
	return resolveByteLimit(
		MAX_UPSTREAM_BODY_BYTES_ENV,
		DEFAULT_MAX_UPSTREAM_BODY_BYTES,
	);
}

export function getMaxToolResultBytes(): number {
	return resolveByteLimit(
		MAX_TOOL_RESULT_BYTES_ENV,
		DEFAULT_MAX_TOOL_RESULT_BYTES,
	);
}

/** Fail at startup, not on the first request, when a byte limit is malformed. */
export function assertByteLimitsConfigured(): void {
	getMaxUpstreamBodyBytes();
	getMaxToolResultBytes();
}

/** Thrown when a response body is larger than the configured limit. */
export class ResponseBodyTooLargeError extends Error {
	constructor(public readonly limit: number) {
		super(`Response body is larger than the ${limit}-byte limit`);
		this.name = "ResponseBodyTooLargeError";
	}
}

/**
 * Read a response body as UTF-8 text, counting the bytes actually received
 * rather than trusting Content-Length. The stream is cancelled as soon as the
 * count passes `maxBytes`, so an oversized or endless body is never buffered.
 */
export async function readBoundedText(
	response: Response,
	maxBytes: number,
): Promise<string> {
	if (!response.body) return "";
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let received = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			received += value.byteLength;
			if (received > maxBytes) {
				await reader.cancel().catch(() => undefined);
				throw new ResponseBodyTooLargeError(maxBytes);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Bounded equivalent of `response.json()`. */
export async function readBoundedJson<T = unknown>(
	response: Response,
	maxBytes: number,
): Promise<T> {
	return JSON.parse(await readBoundedText(response, maxBytes)) as T;
}

export interface FetchOptions extends RequestInit {
	timeout?: number;
}

/**
 * Fetch with a configurable deadline that remains active while the response
 * body is consumed.
 */
export async function fetchWithTimeout(
	url: string,
	options: FetchOptions = {},
): Promise<Response> {
	const { timeout = 30000, ...fetchOptions } = options;
	return fetch(url, {
		...fetchOptions,
		signal: AbortSignal.timeout(timeout),
	});
}

/**
 * Build query string from params object, filtering undefined and null values,
 * including inside arrays
 */
export function buildQueryString(params?: object): string {
	if (!params) return "";
	const entries = Object.entries(params).flatMap(([key, value]) => {
		if (value === undefined || value === null) return [];
		if (Array.isArray(value)) {
			return value
				.filter((item) => item !== undefined && item !== null)
				.map((item) => [key, String(item)] as [string, string]);
		}
		return [[key, String(value)] as [string, string]];
	});
	if (entries.length === 0) return "";
	return `?${new URLSearchParams(entries).toString()}`;
}

/**
 * Portkey API error shape returned in non-2xx responses
 */
export interface PortkeyApiError {
	status_code: number;
	message: string;
	slug?: string;
	code?: string;
	type?: string;
}

interface ErrorFields {
	message?: string;
	detail?: string;
	slug?: string;
	code?: string;
	errorCode?: string;
	type?: string;
}

interface ErrorBody extends ErrorFields {
	status_code?: number;
	error?: ErrorFields | string;
	data?: ErrorFields;
}

function asRecord(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

/**
 * Parse error response from Portkey API, preserving the full error structure.
 * Portkey returns errors as: { status_code, error: { message, slug, code, type }, success: false }
 * or sometimes: { message, ... } at the top level.
 *
 * Some endpoints send the error as a plain string, { error: "Invalid workspace" },
 * and FastAPI-style ones send { detail: "..." }. The message is the first
 * non-empty string of, in order: `message`, a string `error`, `detail`. A
 * non-empty string `error` is not an object to search, so the other fields are
 * read from the top level, which makes a top-level `message` win over it. An
 * empty string `error` still ends the search and gives the generic message.
 */
export async function parseErrorResponse(
	response: Response,
	maxBytes = DEFAULT_MAX_UPSTREAM_BODY_BYTES,
	scrubExact: ScrubExact = (same) => same,
): Promise<PortkeyApiError> {
	try {
		const parsed = await readBoundedJson<unknown>(response, maxBytes);
		const body = asRecord(parsed) as ErrorBody;
		// Portkey wraps errors in `error`, `data`, or top-level depending on endpoint.
		// Upstream bodies are untrusted, so anything not of the documented type is dropped.
		const errorText = asString(body.error) || undefined;
		const err = asRecord(
			errorText === undefined ? (body.error ?? body.data ?? body) : body,
		) as ErrorFields;
		const errorCode = asString(err.errorCode);
		const code = errorCode ?? asString(err.code);
		const statusCode = body.status_code;
		const scrubField = (text: string | undefined) =>
			text === undefined ? undefined : scrubExact(text);
		return {
			status_code:
				typeof statusCode === "number" && Number.isFinite(statusCode)
					? statusCode
					: response.status,
			// The text comes from the upstream, which can echo a credential of
			// its own (a provider key in a 422 detail), so it is scrubbed here
			// and every caller, the log line included, gets the scrubbed text.
			message: redactErrorText(
				asString(err.message) ||
					errorText ||
					asString(err.detail) ||
					`HTTP error! status: ${response.status}${code ? ` (${code})` : ""}`,
				scrubExact,
			),
			slug: scrubField(asString(err.slug)),
			code: scrubField(code),
			type: scrubField(asString(err.type)),
		};
	} catch (error) {
		return {
			status_code: response.status,
			message: scrubExact(
				error instanceof ResponseBodyTooLargeError
					? `HTTP error! status: ${response.status} (error body over the ${maxBytes}-byte limit)`
					: `HTTP error! status: ${response.status}`,
			),
		};
	}
}
