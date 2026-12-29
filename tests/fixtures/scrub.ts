/**
 * Replaces account data in a recorded response with made-up values, keeping the
 * shape. A string survives only when it is a timestamp, or an enum-like value
 * under a known key. Scrubbing already scrubbed data changes nothing.
 */
import { createHash, randomBytes } from "node:crypto";

const ENUM_KEYS = new Set([
	"access_level",
	"ai_provider_name",
	"creation_mode",
	"creation_source",
	"format",
	"mode",
	"model",
	"object",
	"org_role",
	"prompt_version_status",
	"provider",
	"role",
	"scopes",
	"status",
	"type",
	"unit",
]);
// Caller-defined content, where a key like "type" says nothing about the value.
const OPAQUE_KEYS = new Set(["metadata", "tags"]);
const PUBLIC_URLS = new Set([
	"https://api.portkey.ai",
	"https://api.portkey.ai/v1",
]);
const MADE_UP = [
	/^00000000-0000-4000-8000-[0-9a-f]{12}$/,
	/^([a-z]{2}-)?sample-[0-9a-f]{8}$/,
	/^sk\*{5}[0-9a-f]{3}$/,
	/^user-[0-9a-f]{8}@example\.com$/,
	/^https:\/\/example\.com\/[0-9a-f]{8}$/,
	/^Made-up text [0-9a-f]{8}\.$/,
	/^\[REDACTED[A-Z_]*\]$/,
];
// Random per run, so a made-up value can't be used to confirm a guessed one.
const salt = randomBytes(16);

function fake(value: string): string {
	if (MADE_UP.some((pattern) => pattern.test(value))) return value;
	const hex = createHash("sha256").update(salt).update(value).digest("hex");
	const short = hex.slice(0, 8);
	if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
		return `00000000-0000-4000-8000-${hex.slice(0, 12)}`;
	}
	if (value.includes("*****")) return `sk*****${hex.slice(0, 3)}`;
	if (/^https?:\/\//.test(value)) return `https://example.com/${short}`;
	if (/^\S+@\S+\.\S+$/.test(value)) return `user-${short}@example.com`;
	if (/\s/.test(value)) return `Made-up text ${short}.`;
	const prefix = /^([a-z]{2}-).*-[0-9a-f]{6}$/.exec(value)?.[1] ?? "";
	return `${prefix}sample-${short}`;
}

function parseJson(value: string): object | undefined {
	if (!/^\s*[[{]/.test(value)) return undefined;
	try {
		return JSON.parse(value) as object;
	} catch {
		return undefined;
	}
}

function scrubString(value: string, key: string, opaque: boolean): string {
	if (value === "" || PUBLIC_URLS.has(value)) return value;
	if (/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(value)) {
		return value;
	}
	if (!opaque && ENUM_KEYS.has(key) && /^[\w.:/-]{1,60}$/.test(value)) {
		return value;
	}
	const nested = parseJson(value);
	if (nested) return JSON.stringify(scrub(nested, key, opaque));
	return fake(value);
}

export function scrub(value: unknown, key = "", opaque = false): unknown {
	if (typeof value === "string") return scrubString(value, key, opaque);
	if (Array.isArray(value)) {
		return value.map((item) => scrub(item, key, opaque));
	}
	if (value === null || typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value).map(([name, item]) => [
			name,
			scrub(item, name, opaque || OPAQUE_KEYS.has(name)),
		]),
	);
}
