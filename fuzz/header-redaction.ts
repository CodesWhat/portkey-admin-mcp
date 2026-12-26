import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	isCredentialHeaderName,
	REDACTED,
	redactAuditRequestHeaders,
	redactCredentialHeaders,
	redactLogHeaders,
} from "../src/lib/credential-redaction.js";

// Coverage-guided fuzz target for the header masking in
// src/lib/credential-redaction.ts: redactCredentialHeaders,
// redactAuditRequestHeaders, redactLogHeaders and isCredentialHeaderName. The
// fuzz input builds header collections in every shape the module accepts (a
// map, `[name, ...values]` pairs, `{ name, value }` and `{ key, value }`
// entries, each as a JSON string too), plants a unique secret under credential
// header names in random case and -/_ spelling, and mixes in non-credential
// headers, config ids and inline `x-portkey-config` JSON that carries api_key
// and a `custom_host` with or without `user:pass@` userinfo. The collections
// also sit inside a gateway log, next to bodies that look like credentials and
// must stay as they were, and next to truncated header strings that aren't
// valid JSON, which a log masks whole. The config header also takes malformed
// inline values (cut off mid-config, a valid config behind a zero-width or
// other prefix JSON.parse rejects, trailing junk, each after any run of
// whitespace and zero-width characters) and values that only look like one (a
// brace after a prefix character the check doesn't skip, slugs, valid JSON with
// nothing to mask).
//
// Plain values are fuzz text, trimmed where it could read as a credential.
//
// Invariants:
//   - No planted secret survives JSON.stringify of any output.
//   - The output is the expected one: every non-credential name and value is
//     unchanged, in order and spelling, and every credential value is masked.
//     A JSON string with nothing to mask comes back as the same string.
//   - A malformed inline config holding a planted secret comes back as the
//     marker, in a header map, a repeated header, a pair list, a name/value
//     list and a log, while a config id, slug or non-inline string passes
//     unchanged, and the output is the same on a second run.
//   - Redaction is idempotent and leaves its input alone (inputs are frozen).
//   - isCredentialHeaderName agrees with a reference predicate written out
//     from scratch (the one tests/property-header-redaction.test.ts uses), and
//     with the planted names of each kind.

type Base = "map" | "pairs" | "nameValue" | "keyValue";
type Kind =
	| "credential"
	| "plain"
	| "configInline"
	| "configId"
	| "configMalformed"
	| "configOpaque";

const CREDENTIAL_NAMES: ReadonlyArray<readonly string[]> = [
	["authorization"],
	["proxy", "authorization"],
	["cookie"],
	["set", "cookie"],
	["apikey"],
	["api", "key"],
	["x", "api", "key"],
	["x", "portkey", "api", "key"],
	["x", "portkey", "virtual", "key"],
	["x", "portkey", "aws", "secret", "access", "key"],
	["ocp", "apim", "subscription", "key"],
	["x", "auth", "key"],
	["x", "functions", "key"],
	["x", "goog", "api", "key"],
	["x", "ms", "blob", "key"],
	["x", "access", "key"],
	["x", "auth", "token"],
	["x", "amz", "security", "token"],
	["x", "hub", "signature", "256"],
	["x", "amz", "signature"],
	["x", "session", "id"],
	["mcp", "session", "id"],
	["x", "client", "secret"],
	["x", "password"],
	["x", "bearer"],
];

const PLAIN_NAMES: ReadonlyArray<readonly string[]> = [
	["content", "type"],
	["content", "length"],
	["accept"],
	["accept", "encoding"],
	["user", "agent"],
	["etag"],
	["retry", "after"],
	["x", "request", "id"],
	["x", "forwarded", "for"],
	["x", "portkey", "trace", "id"],
	["x", "portkey", "span", "id"],
	["x", "portkey", "provider"],
	["x", "portkey", "metadata"],
	["x", "idempotency", "key"],
	["idempotency", "key"],
	["x", "cache", "key"],
	["x", "partition", "key"],
	["x", "sort", "key"],
	["x", "routing", "key"],
	["x", "shard", "key"],
	["x", "key", "id"],
	["x", "token", "count"],
	["x", "max", "tokens"],
	["x", "ratelimit", "remaining", "tokens"],
];

const CONFIG_NAME = ["x", "portkey", "config"] as const;
const SEPARATORS = ["-", "_", "-", "_", "--", "__", "-_"] as const;
const BASES: readonly Base[] = ["map", "pairs", "nameValue", "keyValue"];
const KINDS: readonly Kind[] = [
	"credential",
	"credential",
	"credential",
	"plain",
	"plain",
	"plain",
	"configInline",
	"configId",
	"configMalformed",
	"configOpaque",
];
const PROVIDERS = ["openai", "anthropic", "azure-openai"] as const;
const CARRIERS = [
	"request",
	"response",
	"finalUntransformedRequest",
	"originalResponse",
	"transformedRequest",
	"extra_field",
] as const;
const HEADERS_KEYS = ["headers", "Headers", "HEADERS"] as const;
const PORTKEY_HEADERS_KEYS = [
	"portkeyHeaders",
	"portkey_headers",
	"Portkey-Headers",
	"PORTKEYHEADERS",
	"request_headers",
	"requestHeaders",
	"response_headers",
	"RESPONSEHEADERS",
] as const;

// What may sit in front of the opening brace of an inline x-portkey-config:
// JavaScript whitespace and the zero-width characters (zero-width space,
// non-joiner, joiner, word joiner and the BOM), written as escapes.
const INLINE_PREFIX_CHARS = [
	" ",
	"\t",
	"\n",
	"\r",
	"\v",
	"\f",
	"\u{00a0}",
	"\u{1680}",
	"\u{2000}",
	"\u{200a}",
	"\u{2028}",
	"\u{2029}",
	"\u{202f}",
	"\u{205f}",
	"\u{3000}",
	"\u{200b}",
	"\u{200c}",
	"\u{200d}",
	"\u{2060}",
	"\u{feff}",
] as const;
// The only characters JSON.parse skips, so any other prefix makes a config
// that opens with a brace invalid JSON.
const JSON_SPACE = [" ", "\t", "\n", "\r"] as const;
// Characters just outside that set, which never count as a prefix: a value
// that opens with one of them is not an inline config and is left as it is.
const NOT_PREFIX_CHARS = [
	"x",
	"0",
	'"',
	"'",
	"\u0000",
	"\u0001",
	"\u0085",
	"\u{00ad}",
	"\u{180e}",
	"\u{200e}",
	"\u{200f}",
	"\u{2061}",
	"\u{2063}",
	"\u{fffe}",
] as const;

// ---------------------------------------------------------------------------
// Reference predicate: the rule written out from scratch, no shared code with
// the classifier.
// ---------------------------------------------------------------------------

const REFERENCE_PHRASES = [
	"secret",
	"password",
	"passwd",
	"passphrase",
	"credential",
	"privatekey",
	"apikey",
	"accesskey",
	"authorization",
	"bearer",
	"cookie",
	"serviceaccountjson",
	"virtualkey",
	"subscriptionkey",
	"signature",
	"session",
	"auth",
	"pwd",
	"pass",
	"csrf",
	"xsrf",
	"sas",
	"dpop",
];
const REFERENCE_IDENTIFIER_KEYS = [
	"idempotencykey",
	"cachekey",
	"partitionkey",
	"sortkey",
	"shardkey",
	"routingkey",
];
const REFERENCE_TOKEN_NEXT = [
	"limit",
	"count",
	"budget",
	"endpoint",
	"url",
	"uri",
	"type",
	"id",
];

function referenceIsCredential(name: string): boolean {
	const words = name
		.toLowerCase()
		.split(/[-_]+/)
		.filter((word) => word !== "");
	const joined = words.join("");
	if (REFERENCE_PHRASES.some((phrase) => joined.includes(phrase))) return true;
	const tokenCredential = words.some(
		(word, index) =>
			word === "token" &&
			!words.slice(0, index).some((before) => before === "max") &&
			!REFERENCE_TOKEN_NEXT.includes(words[index + 1] ?? ""),
	);
	if (tokenCredential) return true;
	return (
		joined.endsWith("key") &&
		!REFERENCE_IDENTIFIER_KEYS.some((suffix) => joined.endsWith(suffix))
	);
}

const NAME_WORDS = [
	"x",
	"content",
	"type",
	"length",
	"accept",
	"auth",
	"api",
	"key",
	"token",
	"tokens",
	"max",
	"count",
	"limit",
	"id",
	"trace",
	"request",
	"session",
	"signature",
	"cache",
	"idempotency",
	"partition",
	"sort",
	"user",
	"agent",
	"secret",
	"cookie",
	"authorization",
	"portkey",
	"virtual",
	"subscription",
	"access",
	"private",
	"password",
	"bearer",
	"config",
	"provider",
	"retry",
	"after",
	"ms",
	"amz",
	"hub",
	"256",
	"pwd",
	"pass",
	"csrf",
	"xsrf",
	"sas",
	"dpop",
];

// ---------------------------------------------------------------------------
// Header collections
// ---------------------------------------------------------------------------

interface Header {
	kind: Kind;
	name: string;
	/** One value for every shape except pairs, which take one to three. */
	values: unknown[];
	expected: unknown[];
}

interface Built {
	base: Base;
	json: boolean;
	entries: Header[];
	input: unknown;
	/** A string for a JSON collection, otherwise the masked structure. */
	expected: unknown;
	secrets: string[];
}

interface Slot {
	carrier: string;
	key: string;
	built: Built;
}

interface BuiltLog {
	input: Record<string, unknown>;
	slots: Slot[];
	secrets: string[];
}

function structureOf(
	base: Base,
	entries: readonly Header[],
	pick: (header: Header) => unknown[],
): unknown {
	switch (base) {
		case "map":
			return Object.fromEntries(
				entries.map((header) => [header.name, pick(header)[0]]),
			);
		case "pairs":
			return entries.map((header) => [header.name, ...pick(header)]);
		case "nameValue":
			return entries.map((header) => ({
				name: header.name,
				value: pick(header)[0],
			}));
		case "keyValue":
			return entries.map((header) => ({
				key: header.name,
				value: pick(header)[0],
			}));
	}
}

class Builder {
	private counter = 0;
	secrets: string[] = [];

	constructor(private readonly input: FuzzedDataProvider) {}

	private secret(): string {
		this.counter += 1;
		const value = `S3C-H${this.counter}-E`;
		this.secrets.push(value);
		return value;
	}

	private int(min: number, max: number): number {
		return this.input.consumeIntegralInRange(min, max);
	}

	private pick<T>(items: readonly T[]): T {
		return items[this.int(0, items.length - 1)] as T;
	}

	/** Fuzz text that can never read as a planted secret. */
	private text(max: number): string {
		return this.input.consumeString(max).replaceAll("S3C", "s3c");
	}

	/**
	 * Fuzz text for a header or config value that must come back unchanged. The
	 * masking needs an `=`, `@` or `%` to find a credential, and only beside a
	 * `?`, `#`, `%` or the `:` of a scheme, so ordinary text such as `a=b;q=1` or
	 * `x@y` is left as generated.
	 */
	private harmless(max: number, risky = /[?#%:]/): string {
		const value = this.text(max);
		return risky.test(value) ? value.replace(/[=@%]/g, "-") : value;
	}

	private spell(words: readonly string[]): string {
		const mask = this.input.consumeBooleans(12);
		let letter = 0;
		return words
			.map((word, index) => {
				const cased = [...word]
					.map((char) => {
						const upper = mask[letter % mask.length];
						letter += 1;
						return upper ? char.toUpperCase() : char;
					})
					.join("");
				return index === 0 ? cased : this.pick(SEPARATORS) + cased;
			})
			.join("");
	}

	/** The config header's name in random case and separators. */
	configName(): string {
		return this.spell(CONFIG_NAME);
	}

	/** A generated name and the words behind it, for the classifier oracle. */
	generatedName(): string {
		const count = this.int(1, 5);
		const words = Array.from({ length: count }, () => this.pick(NAME_WORDS));
		return this.spell(words);
	}

	private plainValue(): unknown {
		switch (this.int(0, 5)) {
			case 0:
				return this.harmless(12);
			case 1:
				return this.int(-1000, 1000);
			case 2:
				return this.input.consumeBoolean();
			case 3:
				return null;
			case 4:
				return [this.harmless(6), this.harmless(6)];
			default:
				return { [this.text(4)]: this.harmless(6), n: 1 };
		}
	}

	private credentialValue(): unknown {
		switch (this.int(0, 3)) {
			case 0:
				return this.secret();
			case 1:
				return `Bearer ${this.secret()}`;
			case 2:
				return [this.secret(), `session=${this.secret()}`];
			default:
				return { value: this.secret() };
		}
	}

	private target(depth: number): { input: unknown; expected: unknown } {
		const base = {
			provider: this.pick(PROVIDERS),
			override_params: { model: this.harmless(6), temperature: 0.2 },
		};
		const input: Record<string, unknown> = { ...base, api_key: this.secret() };
		const expected: Record<string, unknown> = { ...base, api_key: REDACTED };
		if (this.input.consumeBoolean()) {
			input.custom_headers = { "x-upstream": this.secret() };
			expected.custom_headers = { "x-upstream": REDACTED };
		}
		if (this.input.consumeBoolean()) {
			// Userinfo in a custom_host is masked; a URL without any is kept.
			const hostKey = this.pick(["custom_host", "customHost"]);
			if (this.input.consumeBoolean()) {
				input[hostKey] = `https://user:${this.secret()}@example.com/v1`;
				expected[hostKey] = `https://${REDACTED}@example.com/v1`;
			} else {
				input[hostKey] = "https://example.com/v1";
				expected[hostKey] = "https://example.com/v1";
			}
		}
		if (this.input.consumeBoolean()) {
			// Userinfo in a URL field is masked even when the URL is embedded.
			input.base_url = `see https://user:${this.secret()}@example.com/v1 now`;
			expected.base_url = `see https://${REDACTED}@example.com/v1 now`;
		}
		if (depth < 1 && this.input.consumeBoolean()) {
			const nested = this.target(depth + 1);
			input.targets = [nested.input];
			expected.targets = [nested.expected];
		}
		return { input, expected };
	}

	/** An inline x-portkey-config value in one of its supported shapes. */
	private configValue(): { input: unknown; expected: unknown } {
		const indent = this.input.consumeBoolean() ? 2 : 0;
		const strategy = { mode: this.pick(["single", "fallback", "loadbalance"]) };
		const one = (): { input: unknown; expected: unknown } => {
			const target = this.target(0);
			return {
				input: { strategy, targets: [target.input] },
				expected: { strategy, targets: [target.expected] },
			};
		};
		switch (this.int(0, 3)) {
			case 0:
				return one();
			case 1: {
				const config = one();
				return {
					input: JSON.stringify(config.input, null, indent),
					expected: JSON.stringify(config.expected),
				};
			}
			case 2: {
				const configs = [one(), one()];
				return {
					input: JSON.stringify(
						configs.map((config) => config.input),
						null,
						indent,
					),
					expected: JSON.stringify(configs.map((config) => config.expected)),
				};
			}
			default: {
				// A repeated header arrives as an array of values.
				const first = one();
				const second = one();
				return {
					input: [first.input, JSON.stringify(second.input, null, indent)],
					expected: [first.expected, JSON.stringify(second.expected)],
				};
			}
		}
	}

	/** Up to four characters drawn from a set. */
	private prefix(chars: readonly string[]): string {
		let out = "";
		const length = this.int(0, 4);
		for (let i = 0; i < length; i++) out += this.pick(chars);
		return out;
	}

	/**
	 * A value that opens like an inline config, after any whitespace or
	 * zero-width prefix, but isn't valid JSON: cut off mid-config, a valid config
	 * behind a prefix character JSON.parse doesn't skip (a zero-width space, say),
	 * or one with trailing junk. It holds a planted secret, can't be searched, and
	 * so is masked whole.
	 */
	malformedConfig(): string {
		const secret = this.secret();
		const config = `{"strategy":{"mode":"single"},"targets":[{"provider":"openai","api_key":"${secret}"}]}`;
		switch (this.int(0, 3)) {
			case 0:
				return `${this.prefix(INLINE_PREFIX_CHARS)}${this.pick(["{", "["])}"api_key":"${secret}`;
			case 1:
				return `${this.prefix(INLINE_PREFIX_CHARS)}${this.pick(["{", "["])}"api_key":"${secret}"${this.pick(["", " ", ","])}`;
			case 2: {
				const odd = this.pick(
					INLINE_PREFIX_CHARS.filter(
						(char) => !(JSON_SPACE as readonly string[]).includes(char),
					),
				);
				return `${this.prefix(JSON_SPACE)}${odd}${this.prefix(INLINE_PREFIX_CHARS)}${config}`;
			}
			default:
				return `${this.prefix(INLINE_PREFIX_CHARS)}${config}${this.pick(["}", "]]", ",", "x"])}`;
		}
	}

	/**
	 * A value that is not an inline config, however much it looks like one: a
	 * config id or slug, text whose first character past the prefix isn't a brace
	 * or a bracket (a prefix character the check doesn't skip, then a brace), and
	 * valid JSON with nothing to mask. It comes back exactly as it was.
	 */
	opaqueConfig(): string {
		return this.unjoined(this.opaqueConfigCandidate());
	}

	/**
	 * A `{` or `[` after a comma reads as a config id joined to an inline config
	 * (`pc-demo, {"api_key":...}`), which is masked whole, so a value left
	 * readable can't hold one.
	 */
	private unjoined(value: string): string {
		const comma = value.indexOf(",");
		return comma !== -1 && /[{[]/.test(value.slice(comma))
			? "pc-joined"
			: value;
	}

	private opaqueConfigCandidate(): string {
		switch (this.int(0, 6)) {
			case 0:
				return `pc-${this.text(8)}`;
			case 1:
				return this.pick([
					"pc-abc123",
					"my-config",
					"prod_fallback",
					"",
					"null",
					"true",
					"123",
					'"{"',
					"x{",
					"x[",
					"config[1]",
					"{}",
					"[]",
				]);
			case 2:
				return `${this.prefix(INLINE_PREFIX_CHARS)}${this.pick(NOT_PREFIX_CHARS)}${this.prefix(INLINE_PREFIX_CHARS)}{"tag":"${this.text(6)}"`;
			case 3:
				return `${this.pick(NOT_PREFIX_CHARS)}[${this.text(6)}`;
			case 4:
				return `${this.prefix(JSON_SPACE)}{"strategy":{"mode":"single"},"targets":[{"provider":"openai"}]}`;
			case 5:
				return `${this.prefix(JSON_SPACE)}[]${this.prefix(JSON_SPACE)}`;
			default:
				return this.prefix(INLINE_PREFIX_CHARS);
		}
	}

	private header(base: Base, kind: Kind): Header {
		const count = base === "pairs" ? this.int(1, 3) : 1;
		const values: unknown[] = [];
		const expected: unknown[] = [];
		switch (kind) {
			case "credential": {
				const name = this.spell(this.pick(CREDENTIAL_NAMES));
				for (let i = 0; i < count; i++) {
					values.push(this.credentialValue());
					expected.push(REDACTED);
				}
				return { kind, name, values, expected };
			}
			case "plain": {
				const name = this.spell(this.pick(PLAIN_NAMES));
				for (let i = 0; i < count; i++) {
					const value = this.plainValue();
					values.push(value);
					expected.push(value);
				}
				return { kind, name, values, expected };
			}
			case "configId": {
				const name = this.spell(CONFIG_NAME);
				for (let i = 0; i < count; i++) {
					const id = this.unjoined(`pc-${this.text(8)}`);
					values.push(id);
					expected.push(id);
				}
				return { kind, name, values, expected };
			}
			case "configInline": {
				const name = this.spell(CONFIG_NAME);
				for (let i = 0; i < count; i++) {
					const config = this.configValue();
					values.push(config.input);
					expected.push(config.expected);
				}
				return { kind, name, values, expected };
			}
			case "configMalformed": {
				const name = this.spell(CONFIG_NAME);
				for (let i = 0; i < count; i++) {
					values.push(this.malformedConfig());
					expected.push(REDACTED);
				}
				return { kind, name, values, expected };
			}
			case "configOpaque": {
				const name = this.spell(CONFIG_NAME);
				for (let i = 0; i < count; i++) {
					const value = this.opaqueConfig();
					values.push(value);
					expected.push(value);
				}
				return { kind, name, values, expected };
			}
		}
	}

	collection(): Built {
		const mark = this.secrets.length;
		const base = this.pick(BASES);
		const json = this.input.consumeBoolean();
		const indent = this.input.consumeBoolean() ? 2 : 0;
		const seen = new Set<string>();
		const entries: Header[] = [];
		const count = this.int(0, 6);
		for (let i = 0; i < count; i++) {
			const header = this.header(base, this.pick(KINDS));
			if (seen.has(header.name)) continue;
			seen.add(header.name);
			entries.push(header);
		}
		const changed = entries.some(
			(header) =>
				header.kind === "credential" ||
				header.kind === "configInline" ||
				header.kind === "configMalformed",
		);
		const raw = structureOf(base, entries, (header) => header.values);
		const masked = structureOf(base, entries, (header) => header.expected);
		const secrets = this.secrets.slice(mark);
		if (!json) {
			return { base, json, entries, input: raw, expected: masked, secrets };
		}
		const input = JSON.stringify(raw, null, indent);
		return {
			base,
			json,
			entries,
			input,
			// A JSON string comes back byte for byte when there was nothing to
			// mask, and compact when something was.
			expected: changed ? JSON.stringify(masked) : input,
			secrets,
		};
	}

	/**
	 * A header map cut off mid-string, as Portkey can return it. It never closes
	 * its object, so it is never valid JSON, and a log masks it whole.
	 */
	truncated(): Built {
		const mark = this.secrets.length;
		const raw = `{"Authorization":"Bearer ${this.secret()}","${this.text(6)}":"`;
		return {
			base: "map",
			json: true,
			entries: [],
			input: raw,
			expected: REDACTED,
			secrets: this.secrets.slice(mark),
		};
	}

	log(): BuiltLog {
		const mark = this.secrets.length;
		const input: Record<string, unknown> = {
			_id: "log-1",
			metrics: { ai_model: "gpt-4o", trace_id: this.text(6) },
		};
		const slots: Slot[] = [];
		const count = this.int(1, 4);
		const used = new Set<string>();
		for (let i = 0; i < count; i++) {
			const carrier = this.pick(CARRIERS);
			if (used.has(carrier)) continue;
			used.add(carrier);
			const holder: Record<string, unknown> = {
				// A URL field also reads `&name=`, `;name=` and `//user@`.
				url: this.harmless(12, /[?#%:&;]|^\/\//),
				status: this.int(100, 599),
			};
			const first = this.collection();
			const firstKey = this.pick(HEADERS_KEYS);
			holder[firstKey] = first.input;
			slots.push({ carrier, key: firstKey, built: first });
			if (this.input.consumeBoolean()) {
				const second = this.collection();
				const secondKey = this.pick(PORTKEY_HEADERS_KEYS);
				holder[secondKey] = second.input;
				slots.push({ carrier, key: secondKey, built: second });
			}
			if (this.input.consumeBoolean()) {
				const truncatedKey = this.pick(PORTKEY_HEADERS_KEYS);
				if (!Object.hasOwn(holder, truncatedKey)) {
					const truncated = this.truncated();
					holder[truncatedKey] = truncated.input;
					slots.push({ carrier, key: truncatedKey, built: truncated });
				}
			}
			// Look-alikes: a body is never masked, whatever it holds.
			holder.body = {
				headers: { Authorization: "BODYDECOY-AUTH", "x-api-key": "BODYDECOY" },
				api_key: "BODYDECOY-APIKEY",
				custom_headers: { "x-upstream": this.text(6) },
			};
			input[carrier] = holder;
		}
		return { input, slots, secrets: this.secrets.slice(mark) };
	}
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

function deepFreeze<T>(value: T): T {
	if (value && typeof value === "object") {
		for (const inner of Object.values(value)) deepFreeze(inner);
		Object.freeze(value);
	}
	return value;
}

function assertNoSecrets(text: string, secrets: readonly string[], at: string) {
	for (const secret of secrets) {
		assert.ok(!text.includes(secret), `${secret} survived in ${at}: ${text}`);
	}
}

function assertCollection(built: Built, out: unknown, at: string): void {
	if (typeof built.expected === "string") {
		assert.equal(out, built.expected, `${at}: not the expected JSON string`);
		return;
	}
	assert.deepStrictEqual(out, built.expected, at);
	assert.equal(JSON.stringify(out), JSON.stringify(built.expected), at);
}

function assertPlantedNames(built: Built): void {
	for (const header of built.entries) {
		if (header.kind === "credential") {
			assert.equal(isCredentialHeaderName(header.name), true, header.name);
		} else if (header.kind === "plain") {
			assert.equal(isCredentialHeaderName(header.name), false, header.name);
		}
	}
}

/** The log with every header slot nulled: what must come back untouched. */
function withoutSlots(
	log: Record<string, unknown>,
	slots: readonly Slot[],
): Record<string, unknown> {
	const copy: Record<string, unknown> = { ...log };
	for (const { carrier, key } of slots) {
		const holder = copy[carrier] as Record<string, unknown>;
		copy[carrier] = { ...holder, [key]: null };
	}
	return copy;
}

/**
 * x-portkey-config values on their own, in every header shape and in a log. A
 * malformed inline config (one that opens with a brace after any whitespace or
 * zero-width prefix and isn't valid JSON) holding a planted secret comes back as
 * the marker. A config id, a slug and any string that doesn't open like a config
 * come back unchanged, and the same input gives the same output twice.
 */
function checkConfigValues(builder: Builder): void {
	const mark = builder.secrets.length;
	const name = builder.configName();
	const malformed = builder.malformedConfig();
	const opaque = builder.opaqueConfig();
	const secrets = builder.secrets.slice(mark);
	const shapes: ReadonlyArray<readonly [string, unknown, unknown]> = [
		["map", { [name]: malformed }, { [name]: REDACTED }],
		["map, opaque", { [name]: opaque }, { [name]: opaque }],
		[
			"repeated header",
			{ [name]: [malformed, opaque] },
			{ [name]: [REDACTED, opaque] },
		],
		[
			"pairs",
			[
				[name, malformed],
				[name, opaque],
			],
			[
				[name, REDACTED],
				[name, opaque],
			],
		],
		[
			"name and value",
			[
				{ name, value: opaque },
				{ key: name, value: malformed },
			],
			[
				{ name, value: opaque },
				{ key: name, value: REDACTED },
			],
		],
	];
	for (const [label, headers, expected] of shapes) {
		deepFreeze(headers);
		const out = redactCredentialHeaders(headers);
		assert.deepStrictEqual(out, expected, `${label}: ${JSON.stringify(out)}`);
		assertNoSecrets(JSON.stringify(out), secrets, label);
		assert.deepStrictEqual(redactCredentialHeaders(headers), out, label);
		const log = redactLogHeaders({ request: { headers } });
		assert.deepStrictEqual(
			log,
			{ request: { headers: expected } },
			`log, ${label}: ${JSON.stringify(log)}`,
		);
		assertNoSecrets(JSON.stringify(log), secrets, `log, ${label}`);
		assert.deepStrictEqual(redactLogHeaders({ request: { headers } }), log);
	}
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const builder = new Builder(input);

	checkConfigValues(builder);

	const name = builder.generatedName();
	assert.equal(
		isCredentialHeaderName(name),
		referenceIsCredential(name),
		`isCredentialHeaderName disagrees with the reference on ${JSON.stringify(name)}`,
	);
	assert.equal(
		isCredentialHeaderName(name.toUpperCase()),
		isCredentialHeaderName(name),
	);

	const collection = builder.collection();
	const log = builder.log();
	const cut = builder.truncated();
	assert.equal(
		redactAuditRequestHeaders(cut.input),
		REDACTED,
		"a truncated header string was not masked whole",
	);
	assert.equal(
		redactCredentialHeaders(cut.input),
		cut.input,
		"redactCredentialHeaders changed a string that isn't JSON",
	);
	assertPlantedNames(collection);
	for (const slot of log.slots) assertPlantedNames(slot.built);
	deepFreeze(collection.input);
	deepFreeze(log.input);

	for (const [label, redact] of [
		["redactCredentialHeaders", redactCredentialHeaders],
		["redactAuditRequestHeaders", redactAuditRequestHeaders],
	] as const) {
		const before = JSON.stringify(collection.input);
		const out = redact(collection.input);
		assert.equal(JSON.stringify(collection.input), before, `${label} mutated`);
		assertNoSecrets(JSON.stringify(out), collection.secrets, label);
		assertCollection(collection, out, label);
		assert.deepStrictEqual(redact(out), out, `${label} is not idempotent`);
	}

	const logBefore = JSON.stringify(log.input);
	const out = redactLogHeaders(log.input) as Record<string, unknown>;
	assert.equal(
		JSON.stringify(log.input),
		logBefore,
		"redactLogHeaders mutated",
	);
	assertNoSecrets(JSON.stringify(out), log.secrets, "redactLogHeaders");
	for (const slot of log.slots) {
		const holder = out[slot.carrier] as Record<string, unknown>;
		assertCollection(
			slot.built,
			holder[slot.key],
			`redactLogHeaders ${slot.carrier}.${slot.key}`,
		);
	}
	assert.deepStrictEqual(
		withoutSlots(out, log.slots),
		withoutSlots(log.input, log.slots),
		"redactLogHeaders changed something outside the header collections",
	);
	assert.deepStrictEqual(
		redactLogHeaders(out),
		out,
		"redactLogHeaders is not idempotent",
	);
}
