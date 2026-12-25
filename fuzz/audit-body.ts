import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import { redactAuditRequestBody } from "../src/lib/credential-redaction.js";
import { assertNoSecretWindow, withoutSecrets } from "./lib/secret-windows.js";

// Coverage-guided fuzz target for redactAuditRequestBody in
// src/lib/credential-redaction.ts, and through it hasDuplicateJsonMembers,
// which isn't exported. The fuzz input builds the JSON text of a request body
// by hand, so it can hold what JSON.stringify never writes: repeated member
// names (a credential first, a harmless copy last), names spelled with
// unicode escapes (`api_key`), whitespace, nesting past the redaction
// depth cap, and a cut-off tail. It plants secrets under credential names
// (api_key, Authorization, x-api-key, password, client_secret), under the
// extra_headers map, in URL query parameters and under a bare `key`, and calls the function on a write route for an integration,
// provider or virtual key and on routes that aren't one.
//
// Invariants, checked against the planted secrets and a JSON.parse of the
// input rather than the module's own helpers:
//   - A secret under a credential name never survives, on any route, in the
//     output text or in the parsed output. A secret under a bare `key`
//     doesn't survive on a write route.
//   - Text that doesn't parse comes back as `[REDACTED]` on a write route and
//     unchanged elsewhere. An empty body comes back as it was.
//   - Members the plant left alone keep their parsed value, `key` included on
//     a route that isn't a write.
//   - A body of harmless members only, with no repeated name, comes back
//     exactly as it was, spacing included.
//   - It never throws.

// [uri, resource_type]
const WRITE_ROUTES: ReadonlyArray<readonly [string, string]> = [
	["/v1/integrations", "integration"],
	["/v1/providers", "provider"],
	["/v1/virtual-keys", "virtual_key"],
	["/v1/workspaces", "Integration"],
	["/v1/Virtual_Keys/abc", ""],
	["", "providers"],
];
const OTHER_ROUTES: ReadonlyArray<readonly [string, string]> = [
	["/v1/workspaces", "workspace"],
	["/v1/prompts", "prompt"],
	["/v1/configs", "config"],
	["/v1/api-keys", "api_key"],
	["", ""],
];
const CREDENTIAL_NAMES = [
	"api_key",
	"apiKey",
	"api-key",
	"x-api-key",
	"Authorization",
	"authorization",
	"password",
	"client_secret",
	"extra_headers",
];
const BENIGN_NAMES = [
	"name",
	"slug",
	"note",
	"tags",
	"description",
	"ai_provider_id",
	"retries",
	"enabled",
];
const BARE_KEY_NAMES = ["key", "Key", "KEY"];
const QUERY_NAMES = ["api-key", "sig", "code", "token", "key"];
const INNER_NAMES = ["a", "b", "c"];
const WORDS = ["alpha", "beta", "gamma", "delta", "n", "x y"];
const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const SPACES = ["", " ", "\n", "  ", "\t"];

function pick<T>(input: FuzzedDataProvider, items: readonly T[]): T {
	return items[input.consumeIntegralInRange(0, items.length - 1)] as T;
}

// A quoted JSON string over plain ASCII, with some characters written as
// \u00XX escapes.
function quoted(input: FuzzedDataProvider, value: string): string {
	const style = input.consumeIntegralInRange(0, 2);
	let out = '"';
	for (const ch of value) {
		const asEscape = style === 1 || (style === 2 && input.consumeBoolean());
		if (asEscape) {
			out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
		} else {
			out += ch;
		}
	}
	return `${out}"`;
}

function caseOf(input: FuzzedDataProvider, name: string): string {
	switch (input.consumeIntegralInRange(0, 2)) {
		case 0:
			return name;
		case 1:
			return name.toUpperCase();
		default:
			return name.toLowerCase();
	}
}

interface Member {
	readonly name: string;
	readonly value: string;
}

class Builder {
	readonly credentialSecrets: string[] = [];
	readonly keySecrets: string[] = [];
	// Top-level member names the plant left alone, with `key` apart.
	readonly benign = new Set<string>();
	hasBareKey = false;
	// False once the body holds anything the module has to change or a
	// repeated name.
	harmless = true;
	private counter = 0;

	constructor(private readonly input: FuzzedDataProvider) {}

	private ws(): string {
		return pick(this.input, SPACES);
	}

	private secret(): string {
		this.counter += 1;
		const length = this.input.consumeIntegralInRange(10, 20);
		let out = `Zq9n${this.counter}x`;
		for (let i = 0; i < length; i++) {
			out += ALNUM.charAt(
				this.input.consumeIntegralInRange(0, ALNUM.length - 1),
			);
		}
		return out;
	}

	private benignValue(depth: number): string {
		const shape = this.input.consumeIntegralInRange(0, depth >= 2 ? 3 : 5);
		switch (shape) {
			case 0:
				return quoted(this.input, pick(this.input, WORDS));
			case 1:
				return String(this.input.consumeIntegralInRange(-500, 500));
			case 2:
				return this.input.consumeBoolean() ? "true" : "false";
			case 3:
				return "null";
			case 4:
				return `[${this.benignValue(depth + 1)},${this.ws()}${this.benignValue(depth + 1)}]`;
			default:
				return `{${this.ws()}"${pick(this.input, INNER_NAMES)}":${this.ws()}${this.benignValue(depth + 1)}}`;
		}
	}

	// A value that holds one secret: a bare string, a Bearer string, an array
	// or an object around it.
	private secretValue(secret: string, depth: number): string {
		const shape = this.input.consumeIntegralInRange(0, depth >= 2 ? 1 : 3);
		switch (shape) {
			case 0:
				return quoted(this.input, secret);
			case 1:
				return quoted(this.input, `Bearer ${secret}`);
			case 2:
				return `[${this.ws()}${this.secretValue(secret, depth + 1)}${this.ws()}]`;
			default:
				return `{"${pick(this.input, INNER_NAMES)}":${this.secretValue(secret, depth + 1)}}`;
		}
	}

	private credentialName(): string {
		return quoted(
			this.input,
			caseOf(this.input, pick(this.input, CREDENTIAL_NAMES)),
		);
	}

	private nest(inner: string, depth: number): string {
		let out = inner;
		for (let i = 0; i < depth; i++) {
			out = this.input.consumeBoolean()
				? `{"a":${out}}`
				: `[${this.ws()}${out}]`;
		}
		return out;
	}

	private members(): Member[] {
		const out: Member[] = [];
		const count = this.input.consumeIntegralInRange(1, 6);
		for (let i = 0; i < count; i++) {
			switch (this.input.consumeIntegralInRange(0, 6)) {
				case 0: {
					const name = pick(this.input, BENIGN_NAMES);
					this.benign.add(name);
					out.push({
						name: quoted(this.input, name),
						value: this.benignValue(0),
					});
					if (this.input.consumeBoolean()) {
						// A repeated harmless name.
						this.harmless = false;
						out.push({
							name: quoted(this.input, name),
							value: this.benignValue(0),
						});
					}
					break;
				}
				case 1: {
					this.harmless = false;
					const secret = this.secret();
					this.credentialSecrets.push(secret);
					const name = this.credentialName();
					const first: Member = { name, value: this.secretValue(secret, 0) };
					const second: Member = {
						name,
						value: this.input.consumeBoolean()
							? '"[REDACTED]"'
							: quoted(this.input, pick(this.input, WORDS)),
					};
					if (this.input.consumeIntegralInRange(0, 2) === 0) {
						// The credential is the first of two members with one name, so
						// a parse keeps only the harmless last one.
						out.push(first, second);
					} else if (this.input.consumeBoolean()) {
						out.push(second, first);
					} else {
						out.push(first);
					}
					break;
				}
				case 2: {
					const secret = this.secret();
					const name = pick(this.input, BARE_KEY_NAMES);
					this.hasBareKey = true;
					this.keySecrets.push(secret);
					out.push({
						name: quoted(this.input, name),
						value: this.secretValue(secret, 0),
					});
					break;
				}
				case 3: {
					// A repeated container whose first copy holds the credential.
					this.harmless = false;
					const secret = this.secret();
					this.credentialSecrets.push(secret);
					const container = quoted(this.input, "config");
					out.push({
						name: container,
						value: `{${this.credentialName()}:${this.secretValue(secret, 0)}}`,
					});
					out.push({ name: container, value: this.benignValue(0) });
					break;
				}
				case 4: {
					// A credential below the redaction depth cap, or past it.
					this.harmless = false;
					const secret = this.secret();
					this.credentialSecrets.push(secret);
					const depth = this.input.consumeIntegralInRange(1, 70);
					out.push({
						name: quoted(this.input, "nest"),
						value: this.nest(
							`{${this.credentialName()}:${this.secretValue(secret, 1)}}`,
							depth,
						),
					});
					break;
				}
				case 6: {
					// A credential in the query of a URL under a harmless name.
					this.harmless = false;
					const secret = this.secret();
					this.credentialSecrets.push(secret);
					const name = pick(this.input, QUERY_NAMES);
					out.push({
						name: quoted(this.input, "webhook"),
						value: quoted(this.input, `https://h.example/x?${name}=${secret}`),
					});
					break;
				}
				default: {
					// A bare `key` nested inside another member.
					const secret = this.secret();
					this.hasBareKey = true;
					this.keySecrets.push(secret);
					out.push({
						name: quoted(this.input, "options"),
						value: this.nest(
							`{"key":${this.secretValue(secret, 1)}}`,
							this.input.consumeIntegralInRange(0, 3),
						),
					});
					break;
				}
			}
		}
		return out;
	}

	build(): { text: string; topLevelObject: boolean } {
		const members = this.members();
		// Separate picks can land on one name, and an escaped spelling decodes to
		// the same name as a plain one.
		const names = members.map((m) => JSON.parse(m.name) as string);
		if (new Set(names).size !== names.length) this.harmless = false;
		const body = `{${this.ws()}${members
			.map((m) => `${m.name}${this.ws()}:${this.ws()}${m.value}`)
			.join(`,${this.ws()}`)}${this.ws()}}`;
		if (this.input.consumeIntegralInRange(0, 5) === 0) {
			return {
				text: `[${body},${this.benignValue(1)}]`,
				topLevelObject: false,
			};
		}
		return { text: body, topLevelObject: true };
	}
}

function parses(text: string): { ok: true; value: unknown } | { ok: false } {
	try {
		return { ok: true, value: JSON.parse(text) };
	} catch {
		return { ok: false };
	}
}

// The decoded body with every checked secret blanked from its string values
// and member names, serialized again. Blanking the raw text instead can't
// remove a secret spelled with random escapes, so unescaped runs of it would
// stay in the context and hide a short partial leak.
function blankDecoded(value: unknown, secrets: readonly string[]): unknown {
	if (typeof value === "string") return withoutSecrets(value, secrets);
	if (Array.isArray(value)) return value.map((v) => blankDecoded(v, secrets));
	if (value !== null && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [name, inner] of Object.entries(value)) {
			out[withoutSecrets(name, secrets)] = blankDecoded(inner, secrets);
		}
		return out;
	}
	return value;
}

// `original` is the body that went in. A window it holds outside the secrets
// under check doesn't count as a leak. That includes the text of a secret that
// is allowed to survive (a bare `key` off a write route), which can share a
// window with a checked one when the input is degenerate. The context comes
// from the parsed body, or from the literal text when the body doesn't parse.
function assertSecretsGone(
	out: string,
	secrets: readonly string[],
	at: string,
	original: string,
): void {
	const reparsed = parses(out);
	const flat = reparsed.ok ? JSON.stringify(reparsed.value) : "";
	const parsedIn = parses(original);
	const context = parsedIn.ok
		? JSON.stringify(blankDecoded(parsedIn.value, secrets))
		: withoutSecrets(original, secrets);
	for (const secret of secrets) {
		assertNoSecretWindow(out, secret, context, at);
		assertNoSecretWindow(flat, secret, context, `${at} (parsed)`);
	}
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const write = input.consumeBoolean();
	const [uri, resourceType] = pick(input, write ? WRITE_ROUTES : OTHER_ROUTES);
	const mode = input.consumeIntegralInRange(0, 5);

	if (mode === 0) {
		// Text that isn't a planted body, valid JSON or not.
		const raw = input.consumeRemainingAsString();
		const out = redactAuditRequestBody(raw, uri, resourceType);
		const parsed = parses(raw);
		if (raw === "") {
			assert.equal(out, raw);
		} else if (!parsed.ok) {
			assert.equal(out, write ? "[REDACTED]" : raw);
		}
		return;
	}

	const builder = new Builder(input);
	const { text, topLevelObject } = builder.build();

	if (mode === 1) {
		// Cut off somewhere, as a logged body that hit a size limit.
		const raw = text.slice(0, input.consumeIntegralInRange(0, text.length));
		const out = redactAuditRequestBody(raw, uri, resourceType);
		if (raw === "") {
			assert.equal(out, raw);
			return;
		}
		const parsed = parses(raw);
		if (!parsed.ok) {
			assert.equal(out, write ? "[REDACTED]" : raw);
		} else if (typeof out === "string") {
			assertSecretsGone(out, builder.credentialSecrets, "cut body", raw);
			if (write) assertSecretsGone(out, builder.keySecrets, "cut body", raw);
		}
		return;
	}

	const out = redactAuditRequestBody(text, uri, resourceType);
	assert.equal(typeof out, "string", "a JSON body came back as a non-string");
	const outText = out as string;
	assertSecretsGone(outText, builder.credentialSecrets, "audit body", text);
	if (write) {
		assertSecretsGone(outText, builder.keySecrets, "audit body", text);
	}

	const parsedIn = parses(text);
	assert.ok(parsedIn.ok, `builder wrote invalid JSON: ${text}`);
	const parsedOut = parses(outText);
	assert.ok(parsedOut.ok, `output is not JSON: ${outText}`);
	if (topLevelObject) {
		const before = (parsedIn as { value: Record<string, unknown> }).value;
		const after = (parsedOut as { value: Record<string, unknown> }).value;
		for (const name of builder.benign) {
			assert.deepStrictEqual(
				after[name],
				before[name],
				`member ${name} changed`,
			);
		}
		if (!write && builder.hasBareKey) {
			for (const name of BARE_KEY_NAMES) {
				if (name in before) {
					assert.deepStrictEqual(after[name], before[name], `${name} changed`);
				}
			}
		}
	}
	if (builder.harmless && !builder.hasBareKey) {
		assert.equal(outText, text, "a harmless body changed");
	} else if (builder.harmless && !write) {
		assert.equal(outText, text, "a harmless body changed off a write route");
	}
}
