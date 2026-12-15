import assert from "node:assert/strict";
import { BlockList, isIP } from "node:net";
import { FuzzedDataProvider } from "@jazzer.js/core";

// Coverage-guided fuzz target for the DNS-rebinding guard in
// src/lib/security.ts (isAllowedHost and validateOrigin). The oracles are the
// ones tests/host-origin-differential.test.ts and tests/property-parsers.test.ts
// use: the WHATWG URL parser, and a net.BlockList for IPv4 literals.
//
// Invariants:
//   - Fail closed: an input is only accepted when the URL parser puts its
//     hostname (and, for Origin, scheme and pinned port) on the allow-list.
//     The guard may be stricter than URL, never looser.
//   - A well-formed host or origin built from an allow-listed entry, with any
//     letter case and any valid port, is accepted exactly when the oracle says.
//   - An IPv4 literal is accepted exactly when the BlockList holds it.

const ALLOW_LIST = [
	"http://localhost",
	"https://localhost",
	"http://127.0.0.1",
	"http://[::1]",
	"http://example.test",
	"https://example.test:8443",
	"http://10.0.0.5",
	"http://192.168.1.1",
	"http://[2001:db8::1]",
];

process.env.ALLOWED_ORIGINS = ALLOW_LIST.join(",");
delete process.env.CORS_ORIGIN;
const security = await import("../src/lib/security.js");

interface Entry {
	protocol: string;
	hostname: string;
	port: string;
}
const ENTRIES: Entry[] = ALLOW_LIST.map((value) => {
	const url = new URL(value);
	return { protocol: url.protocol, hostname: url.hostname, port: url.port };
});
const HOSTNAMES = [...new Set(ENTRIES.map((entry) => entry.hostname))];
const HOSTNAME_SET = new Set(HOSTNAMES);

const ALLOWED_IPS = new BlockList();
for (const address of ["127.0.0.1", "10.0.0.5", "192.168.1.1"]) {
	ALLOWED_IPS.addAddress(address, "ipv4");
}
for (const address of ["::1", "2001:db8::1"]) {
	ALLOWED_IPS.addAddress(address, "ipv6");
}

// Should a conforming parser accept this Host header? The port is not
// compared and header whitespace is trimmed.
function oracleHost(host: string): boolean {
	try {
		return HOSTNAME_SET.has(new URL(`http://${host.trim()}`).hostname);
	} catch {
		return false;
	}
}

function oracleOrigin(origin: string): boolean {
	if (origin === "") return true;
	try {
		const url = new URL(origin);
		return ENTRIES.some(
			(entry) =>
				entry.protocol === url.protocol &&
				entry.hostname === url.hostname &&
				(entry.port === "" || entry.port === url.port),
		);
	} catch {
		return false;
	}
}

function applyCase(text: string, mask: readonly boolean[]): string {
	return [...text]
		.map((ch, i) => (mask[i % mask.length] ? ch.toUpperCase() : ch))
		.join("");
}

function checkHost(host: string, wellFormed: boolean): void {
	const accepted = security.isAllowedHost(host);
	const note = JSON.stringify(host);
	if (accepted) assert.ok(oracleHost(host), `false accept ${note}`);
	if (wellFormed) assert.equal(accepted, oracleHost(host), `verdict ${note}`);

	const literal = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d+))?$/.exec(
		host.trim().toLowerCase(),
	);
	const ip = literal?.[1];
	if (ip !== undefined && isIP(ip) === 4) {
		const port = literal?.[2];
		if (port === undefined || (Number(port) >= 1 && Number(port) <= 65535)) {
			assert.equal(accepted, ALLOWED_IPS.check(ip, "ipv4"), `ipv4 ${note}`);
		}
	}
}

function checkOrigin(origin: string, wellFormed: boolean): void {
	const accepted = security.validateOrigin(origin);
	const note = JSON.stringify(origin);
	if (accepted) assert.ok(oracleOrigin(origin), `false accept ${note}`);
	if (wellFormed) {
		assert.equal(accepted, oracleOrigin(origin), `verdict ${note}`);
	}
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const mode = input.consumeIntegralInRange(0, 3);
	if (mode === 0) {
		checkHost(input.consumeRemainingAsString(), false);
		return;
	}
	if (mode === 1) {
		checkOrigin(input.consumeRemainingAsString(), false);
		return;
	}

	const mask = input.consumeBooleans(8);
	const hostname =
		HOSTNAMES[input.consumeIntegralInRange(0, HOSTNAMES.length - 1)] ?? "";
	const port = input.consumeBoolean()
		? `:${input.consumeIntegralInRange(1, 65535)}`
		: "";
	const garbage = input.consumeBoolean();
	const before = garbage ? input.consumeString(4) : "";
	const after = garbage ? input.consumeString(4) : "";
	const text = before + applyCase(hostname, mask) + after;
	if (mode === 2) {
		const padding = input.consumeBoolean() ? " " : "";
		checkHost(`${padding}${text}${port}${padding}`, !garbage);
		return;
	}
	const scheme = ["http://", "https://", "HTTP://", "ftp://", ""][
		input.consumeIntegralInRange(0, 4)
	];
	const tail = garbage ? input.consumeRemainingAsString() : "";
	checkOrigin(`${scheme}${text}${port}${tail}`, !garbage);
}
