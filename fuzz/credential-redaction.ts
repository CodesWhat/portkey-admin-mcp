import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	diffRedacted,
	isRedactedKey,
	REDACTED,
	redactCredentials,
} from "../src/lib/credential-redaction.js";
import { diffJson } from "../src/lib/json-diff.js";
import { assertNoSecretWindow, withoutSecrets } from "./lib/secret-windows.js";

// Coverage-guided fuzz target for src/lib/credential-redaction.ts
// (redactCredentials, isRedactedKey and diffRedacted). The fuzz input builds a
// JSON document around planted secret strings that sit only under keys the
// module documents as credentials (spelled in different cases and separators)
// or under a header map (custom_headers, extra_headers, headers). The secret
// shapes are a bare string, an array, name/value pairs, nested objects, a JSON
// string and a string with a prefix. A credential key can also hold null or "",
// and URLs carry secrets as userinfo and as the values of credential query
// parameters, separated by `&` or `;`, sometimes with a bare `;` inside one.
//
// Invariants:
//   - No planted secret survives JSON.stringify of redactCredentials output,
//     and none appears in the diffRedacted output for a before/after pair. No
//     8-character window of a secret survives either, unless the document
//     holds it outside the secrets. Each secret ends in 12 random characters.
//   - The username and password planted in a URL under a URL-named key (any
//     run of slashes or backslashes after a special scheme's colon) don't
//     survive either.
//   - Null and "" directly under a credential key stay as they are. Every leaf
//     under a header map is masked, null and "" included.
//   - A URL with userinfo or credential query parameters comes back with those
//     masked and every other character as it was, whatever key it sits under.
//   - Redaction is idempotent, leaves its input alone and keeps the shape.
//   - diffRedacted reports the same changes (path and op) as diffJson; only
//     the values are masked.
//   - isRedactedKey is true for every planted key.
//
// The module has no redactLogHeaders or redactCredentialHeaders: header maps
// go through redactCredentials, so this target covers them there.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const RUN_ALPHABET =
	"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const RUN_LENGTH = 12;
const BEFORE_MARKER = /S3C-B\d+-[A-Za-z0-9]{12}-E/g;
const AFTER_MARKER = /S3C-A\d+-[A-Za-z0-9]{12}-E/g;

// Words whose normalised key (lower-cased, separators removed) the module
// matches by substring, so any prefix, suffix, case or separator works.
const CREDENTIAL_PARTS: ReadonlyArray<readonly string[]> = [
	["secret"],
	["password"],
	["passwd"],
	["passphrase"],
	["credential"],
	["private", "key"],
	["api", "key"],
	["access", "key"],
	["authorization"],
	["bearer"],
	["cookie"],
	["service", "account", "json"],
];
// `token` is judged word by word, so these keys keep fixed casings and only
// take prefixes and suffixes that cannot read as a max/min or a setting word.
const TOKEN_PARTS: ReadonlyArray<readonly string[]> = [
	["token"],
	["access", "token"],
	["refresh", "token"],
	["auth", "token"],
];
const TOKEN_PREFIXES = ["", "x_", "my-", "client_"];
const TOKEN_SUFFIXES = ["", "_value", "_1", "-x"];
const SEPARATORS = ["", "_", "-", " ", "."];
// Keys whose string value the module reads as a URL.
const URL_KEYS = [
	"url",
	"server_url",
	"webhookUrl",
	"redirect_uri",
	"endpoint",
];
const SPECIAL_SCHEMES = ["http", "https", "ws", "wss", "ftp", "HTTP", "Wss"];
const SLASH_RUNS = ["", "/", "//", "///", "////", "\\", "\\\\", "/\\", "\\/\\"];
const QUERY_BASES = [
	"https://h.example/v1",
	"wss://h.example/",
	"foo://h.example/p",
];
const QUERY_NAMES = [
	"api-key",
	"api_key",
	"apiKey",
	"API-KEY",
	"api%5Fkey",
	"sig",
	"code",
	"Code",
	"key",
	"token",
	"access_token",
	"subscription-key",
	"X-Amz-Signature",
	"password",
	"client_secret",
];
const PLAIN_PARAMS = [
	"api-version=2024",
	"n=1",
	"max_tokens=5",
	"idempotency-key=a",
	"code=",
	"flag",
];
const HEADER_KEYS = [
	"extra_headers",
	"extraHeaders",
	"Extra-Headers",
	"custom_headers",
	"customHeaders",
	"Custom-Headers",
	"CUSTOM_HEADERS",
	"custom.headers",
	"custom headers",
	"headers",
	"Headers",
	"HEADERS",
];

function setOwn(target: object, key: string, value: unknown): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

function record(entries: ReadonlyArray<readonly [string, Json]>): Json {
	const out: { [key: string]: Json } = {};
	for (const [key, value] of entries) setOwn(out, key, value);
	return out;
}

function title(word: string): string {
	return word.charAt(0).toUpperCase() + word.slice(1);
}

/** True for a key whose string value the module reads as one URL or host. */
function readsAsUrlKey(key: string): boolean {
	return /(?:url|uri|endpoint|^host|^customhost)$/.test(
		key.toLowerCase().replace(/[_\-\s.]/g, ""),
	);
}

class Planter {
	private counter = 0;
	readonly keys: string[] = [];
	readonly credentialKeys = new Set<string>();
	readonly headerKeys = new Set<string>();
	// Each planted URL with query credentials, and the text it has to become.
	readonly queryExpected = new Map<string, string>();
	// Usernames and passwords planted inside URLs under URL-named keys.
	readonly userinfo: string[] = [];

	constructor(private readonly input: FuzzedDataProvider) {}

	private secret(): string {
		this.counter += 1;
		return `S3C-B${this.counter}-${this.randomRun()}-E`;
	}

	// 12 random alphanumeric characters, so no 8-character window of a secret
	// is a fixed string the surrounding text could hold.
	private randomRun(): string {
		let out = "";
		for (let i = 0; i < RUN_LENGTH; i++) {
			out += RUN_ALPHABET.charAt(
				this.input.consumeIntegralInRange(0, RUN_ALPHABET.length - 1),
			);
		}
		return out;
	}

	private pick<T>(items: readonly T[]): T {
		return items[this.input.consumeIntegralInRange(0, items.length - 1)] as T;
	}

	private name(): string {
		return this.input.consumeString(6);
	}

	credentialKey(): string {
		if (this.input.consumeBoolean()) {
			const parts = this.pick(CREDENTIAL_PARTS);
			const joiner = this.pick(SEPARATORS);
			const base = parts.join(joiner);
			let text: string;
			switch (this.input.consumeIntegralInRange(0, 3)) {
				case 0:
					text = base;
					break;
				case 1:
					text = base.toUpperCase();
					break;
				case 2: {
					const mask = this.input.consumeBooleans(16);
					text = [...base]
						.map((ch, i) => (mask[i % mask.length] ? ch.toUpperCase() : ch))
						.join("");
					break;
				}
				default:
					text = parts.map(title).join(joiner);
					break;
			}
			return this.input.consumeString(3) + text + this.input.consumeString(3);
		}
		const parts = this.pick(TOKEN_PARTS);
		const joiner = this.pick(SEPARATORS);
		let text: string;
		switch (this.input.consumeIntegralInRange(0, 2)) {
			case 0:
				text = parts.join(joiner);
				break;
			case 1:
				text = parts.join(joiner).toUpperCase();
				break;
			default:
				text = parts.map((part, i) => (i === 0 ? part : title(part))).join("");
				break;
		}
		return this.pick(TOKEN_PREFIXES) + text + this.pick(TOKEN_SUFFIXES);
	}

	private secretValue(depth: number): Json {
		const shape = this.input.consumeIntegralInRange(0, depth >= 3 ? 1 : 6);
		switch (shape) {
			case 0:
				return this.secret();
			case 1:
				return `Bearer ${this.secret()}`;
			case 2: {
				const count = this.input.consumeIntegralInRange(1, 3);
				return Array.from({ length: count }, () => this.secretValue(depth + 1));
			}
			case 3:
				return [[this.name(), this.secretValue(depth + 1)]];
			case 4:
				return record([[this.name(), this.secretValue(depth + 1)]]);
			case 5:
				return JSON.stringify({ [this.name()]: this.secret() });
			default:
				return [this.secret(), record([[this.name(), this.secret()]]), null, 1];
		}
	}

	private headerKey(): string {
		if (this.input.consumeBoolean()) return this.pick(HEADER_KEYS);
		const mask = this.input.consumeBooleans(16);
		const text = [this.pick(["custom", "extra"]), "headers"].join(
			this.pick([".", "_", "-", " ", ""]),
		);
		return [...text]
			.map((ch, i) => (mask[i % mask.length] ? ch.toUpperCase() : ch))
			.join("");
	}

	private headerValue(): Json {
		switch (this.input.consumeIntegralInRange(0, 3)) {
			case 0:
				return record([[this.name(), this.secret()]]);
			case 1:
				return [
					record([
						["name", this.name()],
						["value", this.secret()],
					]),
				];
			case 2:
				return [[this.name(), this.secret()]];
			default:
				return record([
					[this.name(), record([[this.name(), this.secret()]])],
					[this.name(), null],
					[this.name(), ""],
					[this.name(), 7],
				]);
		}
	}

	// A URL whose userinfo the module has to mask wherever the string sits. A
	// special scheme (http, https, ws, wss, ftp) takes any run of `/` and `\`
	// after its colon, and the URL parser reads the userinfo after it. Another
	// scheme needs its `//`.
	private urlWithUserinfo(): string {
		const id = this.userinfo.length;
		const user = `UINFO-U${id}-${this.randomRun()}-E`;
		const pass = `UINFO-P${id}-${this.randomRun()}-E`;
		this.userinfo.push(user, pass);
		const [scheme, slashes] = this.input.consumeBoolean()
			? [this.pick(SPECIAL_SCHEMES), this.pick(SLASH_RUNS)]
			: ["foo", "//"];
		return `${scheme}:${slashes}${user}:${pass}@example.com/x`;
	}

	// An entry holding a URL whose userinfo and credential query values have to
	// be masked: a URL field, a URL field with no scheme, a URL inside free
	// text, or one under a key that doesn't name a URL.
	private queryEntry(): [string, Json] {
		let query = "";
		let shown = "";
		const count = this.input.consumeIntegralInRange(1, 3);
		for (let i = 0; i < count; i++) {
			let param: string;
			let masked: string;
			if (i === 0 || this.input.consumeBoolean()) {
				const name = this.pick(QUERY_NAMES);
				// A `;` with no `name=` after it is part of the value.
				const rest = this.input.consumeBoolean() ? `;${this.secret()}` : "";
				param = `${name}=${this.secret()}${rest}`;
				masked = `${name}=${REDACTED}`;
			} else {
				param = this.pick(PLAIN_PARAMS);
				masked = param;
			}
			// A `;` only separates when `name=` follows it.
			const separator =
				i === 0
					? ""
					: param.includes("=") && this.input.consumeBoolean()
						? ";"
						: "&";
			query += `${separator}${param}`;
			shown += `${separator}${masked}`;
		}
		const fragment = this.input.consumeBoolean() ? "#top" : "";
		let key: string;
		let base = this.pick(QUERY_BASES);
		let lead = "";
		let tail = "";
		let listed = false;
		switch (this.input.consumeIntegralInRange(0, 4)) {
			case 0:
				key = this.pick(URL_KEYS);
				break;
			case 3:
				key = "proxy";
				break;
			case 4:
				key = "file_urls";
				listed = true;
				break;
			case 1:
				key = "custom_host";
				if (this.input.consumeBoolean()) base = "h.example/v1";
				break;
			default:
				key = "note";
				lead = "see ";
				tail = " now";
				break;
		}
		let masked = base;
		if (this.input.consumeBoolean()) {
			const id = this.userinfo.length;
			const user = `UINFO-U${id}-${this.randomRun()}-E`;
			const pass = `UINFO-P${id}-${this.randomRun()}-E`;
			this.userinfo.push(user, pass);
			const at = base.includes("://") ? base.indexOf("://") + 3 : 0;
			masked = `${base.slice(0, at)}${REDACTED}@${base.slice(at)}`;
			base = `${base.slice(0, at)}${user}:${pass}@${base.slice(at)}`;
		}
		const url = `${lead}${base}?${query}${fragment}${tail}`;
		this.queryExpected.set(url, `${lead}${masked}?${shown}${fragment}${tail}`);
		return [key, listed ? [url] : url];
	}

	// name() can spell `uri` or `host`. Under such a key, or in a list that may
	// sit under one, a string without `=` and `@` can't read as a query
	// parameter or userinfo. Under any other key those characters stay.
	private benign(key?: string): Json {
		switch (this.input.consumeIntegralInRange(0, 3)) {
			case 0: {
				const text = this.input.consumeString(6);
				return key === undefined || readsAsUrlKey(key)
					? text.replace(/[=@]/g, "_")
					: text;
			}
			case 1:
				return this.input.consumeIntegralInRange(-1000, 1000);
			case 2:
				return this.input.consumeBoolean();
			default:
				return null;
		}
	}

	root(): Json {
		const entries: Array<[string, Json]> = [];
		const count = this.input.consumeIntegralInRange(1, 5);
		for (let i = 0; i < count; i++) {
			const kind = this.input.consumeIntegralInRange(0, 5);
			if (kind === 5) {
				entries.push(this.queryEntry());
			} else if (kind === 0) {
				const key = this.name();
				entries.push([key, this.benign(key)]);
			} else if (kind === 1) {
				const key = this.headerKey();
				this.keys.push(key);
				this.headerKeys.add(key);
				const unset = this.input.consumeIntegralInRange(0, 7) === 0;
				entries.push([key, unset ? null : this.headerValue()]);
			} else if (kind === 4) {
				entries.push([this.pick(URL_KEYS), this.urlWithUserinfo()]);
			} else {
				const key = this.credentialKey();
				this.keys.push(key);
				this.credentialKeys.add(key);
				const shape = this.input.consumeIntegralInRange(0, 7);
				const value =
					shape === 0 ? null : shape === 1 ? "" : this.secretValue(0);
				entries.push([key, value]);
			}
		}
		let doc = record(entries);
		const wraps = this.input.consumeIntegralInRange(0, 3);
		for (let i = 0; i < wraps; i++) {
			if (this.input.consumeBoolean()) {
				doc = [this.benign(), doc];
			} else {
				const key = this.name();
				doc = record([
					[key, this.benign(key)],
					[this.name(), doc],
				]);
			}
		}
		return doc;
	}
}

// What ends a URL authority: whitespace other than the tab, LF and CR the URL
// parser strips, and the characters that start a path, query or fragment.
const AUTHORITY_END = /[^\S\t\n\r]|[/?#<>"]/;
const AFTER_SCHEME_COLON = /:[/\\\t\n\r]*$/;

// True when `out` is `orig` with each URL's userinfo, and only that, swapped
// for `[REDACTED]@`. Text in front of a mask has to end at a scheme colon and
// any run of slashes, and the swapped span has to run from there to the last
// `@` before the first character that ends an authority, with the rest of the
// text following that `@` as it was. So `a x@b` turning into `a[REDACTED]@b`
// is over-masking and fails.
function isUserinfoMasking(out: string, orig: string): boolean {
	const pieces = out.split(`${REDACTED}@`);
	let at = 0;
	for (let i = 0; i < pieces.length; i++) {
		const piece = pieces[i] as string;
		if (!orig.startsWith(piece, at)) return false;
		at += piece.length;
		if (i === pieces.length - 1) return at === orig.length;
		if (!AFTER_SCHEME_COLON.test(piece)) return false;
		let end = at;
		while (end < orig.length && !AUTHORITY_END.test(orig.charAt(end))) end++;
		const last = orig.lastIndexOf("@", end - 1);
		if (last < at) return false;
		at = last + 1;
	}
	return false;
}

// Same JSON with every key list and array length kept, each value either
// unchanged, the redaction marker, or a string with URL userinfo or query
// credentials masked.
function assertShape(
	out: unknown,
	orig: unknown,
	queries: ReadonlyMap<string, string>,
): void {
	if (out === REDACTED) return;
	const query = typeof orig === "string" ? queries.get(orig) : undefined;
	if (query !== undefined) {
		assert.equal(out, query);
	} else if (Array.isArray(orig)) {
		assert.ok(Array.isArray(out), "array became something else");
		assert.equal(out.length, orig.length);
		orig.forEach((item, i) => {
			assertShape(out[i], item, queries);
		});
	} else if (orig && typeof orig === "object") {
		assert.ok(out && typeof out === "object" && !Array.isArray(out));
		assert.deepEqual(Object.keys(out).sort(), Object.keys(orig).sort());
		for (const [key, item] of Object.entries(orig)) {
			assertShape((out as Record<string, unknown>)[key], item, queries);
		}
	} else if (
		typeof out === "string" &&
		typeof orig === "string" &&
		out.includes(`${REDACTED}@`)
	) {
		assert.ok(
			orig === out || isUserinfoMasking(out, orig),
			`${JSON.stringify(orig)} became ${JSON.stringify(out)}`,
		);
	} else {
		assert.equal(out, orig);
	}
}

function assertAllMasked(value: unknown): void {
	if (value && typeof value === "object") {
		Object.values(value).forEach(assertAllMasked);
		return;
	}
	assert.equal(value, REDACTED, "a header map leaf survived");
}

// Null and "" directly under a credential key stay as they are. A header map is
// masked at every leaf, and only a null in place of the whole map survives.
function assertUnset(out: unknown, orig: unknown, planter: Planter): void {
	if (out === REDACTED || !orig || typeof orig !== "object") return;
	for (const [key, item] of Object.entries(orig)) {
		const shown = (out as Record<string, unknown>)[key];
		if (planter.headerKeys.has(key)) {
			if (item === null) assert.equal(shown, null);
			else assertAllMasked(shown);
		} else if (
			planter.credentialKeys.has(key) &&
			(item === null || item === "")
		) {
			assert.equal(shown, item, `unset ${JSON.stringify(key)} changed`);
		} else {
			assertUnset(shown, item, planter);
		}
	}
}

// `original` is the text the output came from and `planted` every secret in
// it, so a window the document already held outside the secrets is no leak.
function assertNoSecrets(
	text: string,
	secrets: readonly string[],
	at: string,
	original: string,
	planted: readonly string[],
) {
	const context = withoutSecrets(original, planted);
	for (const secret of secrets) {
		assertNoSecretWindow(text, secret, context, at);
	}
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const edit = input.consumeIntegralInRange(0, 2);
	const planter = new Planter(input);
	const before = planter.root();

	for (const key of planter.keys) {
		assert.ok(
			isRedactedKey(key),
			`planted key not redacted: ${JSON.stringify(key)}`,
		);
	}

	const beforeText = JSON.stringify(before);
	const beforeSecrets = beforeText.match(BEFORE_MARKER) ?? [];
	const out = redactCredentials(before);
	assert.equal(JSON.stringify(before), beforeText, "input was mutated");
	const beforePlanted = [...beforeSecrets, ...planter.userinfo];
	assertNoSecrets(
		JSON.stringify(out),
		beforeSecrets,
		"redactCredentials",
		beforeText,
		beforePlanted,
	);
	assertNoSecrets(
		JSON.stringify(out),
		planter.userinfo,
		"URL userinfo",
		beforeText,
		beforePlanted,
	);
	assert.deepStrictEqual(redactCredentials(out), out, "not idempotent");
	assertShape(out, JSON.parse(beforeText), planter.queryExpected);
	assertUnset(out, JSON.parse(beforeText), planter);

	// The same document with every secret swapped, and maybe one key dropped
	// or added, as the before/after pair of a dry-run update.
	const after = JSON.parse(
		beforeText.replace(BEFORE_MARKER, (m) => `S3C-A${m.slice(5)}`),
	);
	if (after && typeof after === "object" && !Array.isArray(after)) {
		const [first] = Object.keys(after);
		if (edit === 1 && first !== undefined) delete after[first];
		if (edit === 2) setOwn(after, "added", 1);
	}
	const afterSecrets = JSON.stringify(after).match(AFTER_MARKER) ?? [];
	const changes = diffRedacted(before, after);
	const diffPlanted = [...beforeSecrets, ...afterSecrets, ...planter.userinfo];
	assertNoSecrets(
		JSON.stringify(changes),
		diffPlanted,
		"diffRedacted",
		`${beforeText}\n${JSON.stringify(after)}`,
		diffPlanted,
	);
	const plain = diffJson(before, after);
	assert.equal(changes.length, plain.length, "diffRedacted changed the diff");
	changes.forEach((change, i) => {
		assert.equal(change.path, plain[i]?.path);
		assert.equal(change.op, plain[i]?.op);
	});
}
