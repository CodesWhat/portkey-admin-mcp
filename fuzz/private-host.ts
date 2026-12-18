import assert from "node:assert/strict";
import { BlockList, isIP } from "node:net";
import { FuzzedDataProvider } from "@jazzer.js/core";
import { isPrivateOrLocalHost } from "../src/services/base.service.js";

// Coverage-guided fuzz target for the PORTKEY_BASE_URL private-host guard,
// isPrivateOrLocalHost in src/services/base.service.ts. The oracle is the
// net.BlockList built in tests/private-host-differential.test.ts from the
// ranges the guard documents. Every host is parsed with the WHATWG URL parser
// first, as validateUrl does, and the canonical hostname is judged by both.
//
// Invariant: the guard and the BlockList agree on every hostname the URL
// parser accepts, in both directions. A false accept is an SSRF gap, a false
// block refuses a legitimate gateway.

const V4_RANGES: ReadonlyArray<readonly [string, number]> = [
	["127.0.0.0", 8],
	["10.0.0.0", 8],
	["172.16.0.0", 12],
	["192.168.0.0", 16],
	["169.254.0.0", 16],
	["0.0.0.0", 8],
	["100.64.0.0", 10],
];

function v4Tail(address: string): string {
	const [a = 0, b = 0, c = 0, d = 0] = address.split(".").map(Number);
	return `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}

function buildOracle(): BlockList {
	const list = new BlockList();
	for (const [base, prefix] of V4_RANGES) {
		list.addSubnet(base, prefix, "ipv4");
		list.addSubnet(`::ffff:${v4Tail(base)}`, 96 + prefix, "ipv6");
		list.addSubnet(`::${v4Tail(base)}`, 96 + prefix, "ipv6");
		list.addSubnet(`64:ff9b::${v4Tail(base)}`, 96 + prefix, "ipv6");
	}
	list.addAddress("::1", "ipv6");
	list.addAddress("::", "ipv6");
	list.addSubnet("fc00::", 7, "ipv6");
	list.addSubnet("fe80::", 10, "ipv6");
	list.addSubnet("fec0::", 10, "ipv6");
	return list;
}

const ORACLE = buildOracle();

function oracleIsPrivate(hostname: string): boolean {
	const host = hostname.replace(/^\[|\]$/g, "");
	const family = isIP(host);
	if (family === 4) return ORACLE.check(host, "ipv4");
	if (family === 6) return ORACLE.check(host, "ipv6");
	const name = host.replace(/\.+$/, "");
	if (name === "localhost" || name.endsWith(".localhost")) return true;
	if (name === host) return false;
	// "10.0.0.1.." is not an address to the URL parser, which keeps it as a
	// domain name no resolver accepts. The guard reads the name behind the dots
	// three ways, each on the safe side of the parser, and blocks on any:
	// (a) as a strict address, (b) as four decimal quads where leading zeros
	// count as decimal, (c) as the parser would canonicalize it with one dot
	// ("127.1." gives 127.0.0.1, "0x7f.1." too).
	const stripped = isIP(name);
	if (stripped !== 0) {
		return ORACLE.check(name, stripped === 4 ? "ipv4" : "ipv6");
	}
	const quads = name.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (quads) {
		const parts = quads.slice(1).map(Number);
		if (parts.every((part) => part <= 255)) {
			if (ORACLE.check(parts.join("."), "ipv4")) return true;
		}
	}
	let canonical: string;
	try {
		canonical = new URL(`https://${name}/`).hostname.replace(/^\[|\]$/g, "");
	} catch {
		return false;
	}
	if (canonical === "localhost" || canonical.endsWith(".localhost")) {
		return true;
	}
	const canonicalFamily = isIP(canonical);
	if (canonicalFamily === 4) return ORACLE.check(canonical, "ipv4");
	if (canonicalFamily === 6) return ORACLE.check(canonical, "ipv6");
	return false;
}

function check(host: string): void {
	let hostname: string;
	try {
		hostname = new URL(`https://${host}/`).hostname;
	} catch {
		return;
	}
	assert.equal(
		isPrivateOrLocalHost(hostname),
		oracleIsPrivate(hostname),
		`${JSON.stringify(host)} -> ${hostname}`,
	);
}

// Spellings of one IPv4 address that the URL parser folds to dotted decimal.
function v4Host(input: FuzzedDataProvider): string {
	const [a, b, c, d] = [0, 0, 0, 0].map(() =>
		input.consumeIntegralInRange(0, 255),
	) as [number, number, number, number];
	const value = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
	switch (input.consumeIntegralInRange(0, 5)) {
		case 0:
			return `${a}.${b}.${c}.${d}`;
		case 1:
			return `${a}.${(b << 16) | (c << 8) | d}`;
		case 2:
			return `${a}.${b}.${(c << 8) | d}`;
		case 3:
			return `0${a.toString(8)}.0${b.toString(8)}.0${c.toString(8)}.0${d.toString(8)}`;
		case 4:
			return `0x${a.toString(16)}.0x${b.toString(16)}.0x${c.toString(16)}.0x${d.toString(16)}`;
		default:
			return input.consumeBoolean() ? String(value) : `0x${value.toString(16)}`;
	}
}

// First groups that sit on or beside the private IPv6 prefixes and the
// embedded-IPv4 forms.
const V6_HEADS: ReadonlyArray<readonly number[]> = [
	[0, 0, 0, 0, 0, 0xffff],
	[0, 0, 0, 0, 0, 0],
	[0x64, 0xff9b, 0, 0, 0, 0],
	[0x64, 0xff9b, 1, 0, 0, 0],
	[0x2002, 0, 0, 0, 0, 0],
	[0xfec0, 0, 0, 0, 0, 0],
	[0xfe80, 0, 0, 0, 0, 0],
	[0xfc00, 0, 0, 0, 0, 0],
	[0xfd00, 0, 0, 0, 0, 0],
	[0xfbff, 0, 0, 0, 0, 0],
	[0xfe00, 0, 0, 0, 0, 0],
	[0x2606, 0x4700, 0, 0, 0, 0],
];

function formatV6(
	groups: number[],
	compress: boolean,
	dotted: boolean,
	upper: boolean,
): string {
	const headLength = dotted ? 6 : 8;
	const hex = groups.slice(0, headLength).map((g) => g.toString(16));
	let text = hex.join(":");
	if (compress) {
		let bestStart = -1;
		let bestLength = 0;
		for (let i = 0; i < hex.length; ) {
			if (hex[i] !== "0") {
				i++;
				continue;
			}
			let j = i;
			while (j < hex.length && hex[j] === "0") j++;
			if (j - i > bestLength) {
				bestStart = i;
				bestLength = j - i;
			}
			i = j;
		}
		if (bestLength >= 1) {
			const left = hex.slice(0, bestStart).join(":");
			const right = hex.slice(bestStart + bestLength).join(":");
			text = `${left}::${right}`;
		}
	}
	if (dotted) {
		const hi = groups[6] ?? 0;
		const lo = groups[7] ?? 0;
		const sep = text.endsWith(":") ? "" : ":";
		text = `${text}${sep}${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
	}
	return `[${upper ? text.toUpperCase() : text}]`;
}

function v6Host(input: FuzzedDataProvider): string {
	const head = V6_HEADS[input.consumeIntegralInRange(0, V6_HEADS.length - 1)];
	const groups = Array.from({ length: 8 }, () =>
		input.consumeIntegralInRange(0, 0xffff),
	);
	if (input.consumeBoolean() && head) {
		head.forEach((value, i) => {
			groups[i] = value;
		});
	} else if (head) {
		// Keep only the leading group so the rest of the address is free.
		groups[0] = head[0] ?? 0;
	}
	return formatV6(
		groups,
		input.consumeBoolean(),
		input.consumeBoolean(),
		input.consumeBoolean(),
	);
}

const NAMES = [
	"localhost",
	"LocalHost",
	"a.localhost",
	"x.y.LOCALHOST",
	"notlocalhost",
	"localhost.example.com",
	"localhostt",
	"gateway.internal",
	"api.portkey.ai",
	"example.com",
	"local",
];

function nameHost(input: FuzzedDataProvider): string {
	const index = input.consumeIntegralInRange(0, NAMES.length);
	const base =
		index < NAMES.length
			? (NAMES[index] ?? "")
			: `${input.consumeString(8)}.localhost`;
	return base + ".".repeat(input.consumeIntegralInRange(0, 2));
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	switch (input.consumeIntegralInRange(0, 3)) {
		case 0:
			check(input.consumeRemainingAsString());
			break;
		case 1:
			check(v4Host(input));
			break;
		case 2:
			check(v6Host(input));
			break;
		default:
			check(nameHost(input));
			break;
	}
}
