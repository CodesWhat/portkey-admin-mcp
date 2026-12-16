import assert from "node:assert/strict";
import { BlockList, isIP } from "node:net";
import { after, before, describe, it } from "node:test";
import {
	isPrivateOrLocalHost,
	validateUrl,
} from "../src/services/base.service.js";

// Differential test for the PORTKEY_BASE_URL private-host guard in
// src/services/base.service.ts. A seeded generator emits host strings in every
// spelling the WHATWG URL parser accepts (dotted, short, octal, hex and
// integer IPv4; compressed, mapped, IPv4-compatible, NAT64, site-local,
// link-local, ULA IPv6; mixed case; trailing dots). Each is parsed with `URL`
// and the canonical `hostname` is judged by a `net.BlockList` oracle built from
// the ranges the guard documents. The guard must agree with the oracle on every
// host, in both directions: no false accepts and no false blocks.
//
// Intent as implemented: block 0/8, 10/8, 100.64/10 (CGNAT), 127/8, 169.254/16,
// 172.16/12 and 192.168/16; ::, ::1, fc00::/7, fe80::/10 and the deprecated
// fec0::/10; and the v4 list again when it is embedded in ::ffff:0:0/96,
// ::/96 or 64:ff9b::/96. `localhost` and `*.localhost` are private with or
// without one trailing dot. Not blocked on purpose: 64:ff9b:1::/48 (local-use
// NAT64), 2002::/16 (6to4) and Teredo, which embed v4 in other positions, and
// internal DNS names such as `gateway.internal`.

const SEED = 0x0f23_5eed;
const CORPUS_SIZE = 4000;

function mulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type Rng = () => number;
const int = (rng: Rng, max: number): number => Math.floor(rng() * max);
const pick = <T>(rng: Rng, items: readonly T[]): T =>
	items[int(rng, items.length)] as T;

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
	if (family === 4) {
		return ORACLE.check(host, "ipv4");
	}
	if (family === 6) {
		return ORACLE.check(host, "ipv6");
	}
	const name = host.replace(/\.+$/, "");
	return name === "localhost" || name.endsWith(".localhost");
}

const V4_FIRST_OCTETS = [0, 10, 100, 127, 169, 172, 192, 8, 1, 11, 223, 255];
const V4_SECOND_OCTETS = [
	0, 1, 15, 16, 31, 32, 63, 64, 127, 128, 168, 169, 254,
];

function randomV4(rng: Rng): [number, number, number, number] {
	const first = rng() < 0.7 ? pick(rng, V4_FIRST_OCTETS) : int(rng, 256);
	const second = rng() < 0.5 ? pick(rng, V4_SECOND_OCTETS) : int(rng, 256);
	return [first, second, int(rng, 256), int(rng, 256)];
}

function v4Host(rng: Rng): string {
	const [a, b, c, d] = randomV4(rng);
	const value = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
	switch (int(rng, 6)) {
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
			return rng() < 0.5 ? String(value) : `0x${value.toString(16)}`;
	}
}

function formatV6(groups: number[], rng: Rng, dottedTail: boolean): string {
	const hex = groups.map((g) => g.toString(16));
	let text: string;
	let tailGroups = 8;
	if (dottedTail) {
		tailGroups = 6;
	}
	const head = hex.slice(0, tailGroups);
	if (rng() < 0.3) {
		text = head.join(":");
		if (!dottedTail) {
			return text;
		}
		text = `${text}:`;
	} else {
		// Compress the longest zero run in the head.
		let bestStart = -1;
		let bestLen = 0;
		for (let i = 0; i < head.length; ) {
			if (head[i] !== "0") {
				i++;
				continue;
			}
			let j = i;
			while (j < head.length && head[j] === "0") {
				j++;
			}
			if (j - i > bestLen) {
				bestStart = i;
				bestLen = j - i;
			}
			i = j;
		}
		if (bestLen >= 1) {
			const left = head.slice(0, bestStart).join(":");
			const right = head.slice(bestStart + bestLen).join(":");
			text = `${left}::${right}`;
			if (dottedTail && right) {
				text = `${text}:`;
			}
		} else {
			text = head.join(":");
			if (dottedTail) {
				text = `${text}:`;
			}
		}
	}
	if (dottedTail) {
		const hi = groups[6] ?? 0;
		const lo = groups[7] ?? 0;
		text = `${text}${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
	}
	return text;
}

function v6Host(rng: Rng): string {
	const [a, b, c, d] = randomV4(rng);
	const hi = (a << 8) | b;
	const lo = (c << 8) | d;
	const word = (): number => int(rng, 0x10000);
	let groups: number[];
	let embeds = false;
	switch (int(rng, 11)) {
		case 0:
			groups = [0, 0, 0, 0, 0, 0, 0, 1];
			break;
		case 1:
			groups = [0, 0, 0, 0, 0, 0, 0, 0];
			break;
		case 2:
			groups = [0, 0, 0, 0, 0, 0xffff, hi, lo];
			embeds = true;
			break;
		case 3:
			groups = [0, 0, 0, 0, 0, 0, hi, lo];
			embeds = true;
			break;
		case 4:
			groups = [0x64, 0xff9b, 0, 0, 0, 0, hi, lo];
			embeds = true;
			break;
		case 5:
			groups = [0xfec0 + int(rng, 0x40), word(), 0, 0, 0, 0, word(), word()];
			break;
		case 6:
			groups = [0xfe80 + int(rng, 0x40), 0, 0, 0, word(), word(), word(), 1];
			break;
		case 7:
			groups = [0xfc00 + int(rng, 0x200), word(), 0, 0, 0, 0, 0, word()];
			break;
		case 8:
			groups = [0x2000 + int(rng, 0x2000), word(), word(), 0, 0, 0, 0, word()];
			break;
		case 9:
			// Near misses: first group just outside each private v6 prefix.
			groups = [
				pick(rng, [0xfbff, 0xfe00, 0xfec0 - 0x41, 0xff00, 0x63, 0x64, 0x65]),
				pick(rng, [0, 0xff9b, 0xff9c]),
				0,
				0,
				0,
				0,
				hi,
				lo,
			];
			break;
		default:
			groups = Array.from({ length: 8 }, word);
			break;
	}
	let text = formatV6(groups, rng, embeds && rng() < 0.4);
	if (rng() < 0.5) {
		text = text.toUpperCase();
	}
	return `[${text}]`;
}

function nameHost(rng: Rng): string {
	const labels = [
		"localhost",
		"LocalHost",
		"LOCALHOST",
		"a.localhost",
		"api.local.localhost",
		"x.y.LOCALHOST",
		"notlocalhost",
		"localhost.example.com",
		"mylocalhost",
		"localhostt",
		"localhost-x.test",
		"gateway.internal",
		"api.portkey.ai",
		"example.com",
		"internal",
		"local",
	];
	const base = pick(rng, labels);
	return rng() < 0.4 ? `${base}.` : base;
}

function generateHosts(): string[] {
	const rng = mulberry32(SEED);
	const hosts: string[] = [];
	for (let i = 0; i < CORPUS_SIZE; i++) {
		const roll = rng();
		if (roll < 0.35) {
			hosts.push(v4Host(rng));
		} else if (roll < 0.8) {
			hosts.push(v6Host(rng));
		} else {
			hosts.push(nameHost(rng));
		}
	}
	return hosts;
}

const FIXED_PUBLIC = [
	"8.8.8.8",
	"1.1.1.1",
	"100.63.255.255",
	"100.128.0.1",
	"172.15.0.1",
	"172.32.0.1",
	"192.169.0.1",
	"169.253.0.1",
	"11.0.0.1",
	"[2606:4700::1]",
	"[::ffff:8.8.8.8]",
	"[::8.8.8.8]",
	"[64:ff9b::808:808]",
	"[2001:db8::1]",
	"gateway.internal",
	"api.portkey.ai",
];

const FIXED_PRIVATE = [
	"localhost",
	"localhost.",
	"localhost..",
	"a.localhost...",
	"a.localhost",
	"a.localhost.",
	"LOCALHOST.",
	"127.0.0.1",
	"127.1",
	"0177.0.0.1",
	"0x7f.1",
	"2130706433",
	"169.254.169.254",
	"[::1]",
	"[::]",
	"[::127.0.0.1]",
	"[::7f00:1]",
	"[::10.0.0.1]",
	"[::ffff:127.0.0.1]",
	"[64:ff9b::7f00:1]",
	"[64:ff9b::127.0.0.1]",
	"[fec0::1]",
	"[feff::1]",
	"[fe80::1]",
	"[fd00::1]",
];

function canonicalHostname(host: string): string | null {
	try {
		return new URL(`https://${host}/`).hostname;
	} catch {
		return null;
	}
}

describe("private-host guard differential corpus", () => {
	const ORIGINAL_ALLOW_PRIVATE = process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL;
	before(() => {
		delete process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL;
	});
	after(() => {
		if (ORIGINAL_ALLOW_PRIVATE === undefined) {
			delete process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL;
		} else {
			process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL = ORIGINAL_ALLOW_PRIVATE;
		}
	});

	it("agrees with the BlockList oracle on every generated host", () => {
		const hosts = [...generateHosts(), ...FIXED_PUBLIC, ...FIXED_PRIVATE];
		let checked = 0;
		let privateCount = 0;
		const failures: string[] = [];
		for (const host of hosts) {
			const hostname = canonicalHostname(host);
			if (hostname === null) {
				continue;
			}
			checked++;
			const expected = oracleIsPrivate(hostname);
			if (expected) {
				privateCount++;
			}
			if (isPrivateOrLocalHost(hostname) !== expected) {
				failures.push(
					`${host} -> ${hostname}: expected ${expected ? "private" : "public"}`,
				);
			}
		}
		assert.deepEqual(
			failures.slice(0, 20),
			[],
			`${failures.length} mismatches`,
		);
		assert.ok(checked > CORPUS_SIZE * 0.9, `only ${checked} hosts parsed`);
		assert.ok(privateCount > checked * 0.2, "corpus lacks private hosts");
		assert.ok(privateCount < checked * 0.9, "corpus lacks public hosts");
	});

	it("blocks the pinned private hosts and passes the pinned public ones", () => {
		for (const host of FIXED_PRIVATE) {
			const hostname = canonicalHostname(host);
			assert.ok(hostname, host);
			assert.equal(isPrivateOrLocalHost(hostname), true, host);
		}
		for (const host of FIXED_PUBLIC) {
			const hostname = canonicalHostname(host);
			assert.ok(hostname, host);
			assert.equal(isPrivateOrLocalHost(hostname), false, host);
		}
	});

	it("blocks double-dot hosts whose stripped form is private", () => {
		for (const host of [
			"10.027.0.010..",
			"127.1..",
			"0x7f.1..",
			"0177.0.0.1..",
			"2130706433..",
			"localhost..",
			// The decimal reading of the quads is private even though the parser
			// would fold the single-dot form as octal.
			"010.8.8.8..",
		]) {
			const hostname = canonicalHostname(host);
			assert.ok(hostname, host);
			assert.equal(isPrivateOrLocalHost(hostname), true, host);
		}
		for (const host of ["8.8.8.8..", "example.com..", "0x8.8.8.8.."]) {
			const hostname = canonicalHostname(host);
			assert.ok(hostname, host);
			assert.equal(isPrivateOrLocalHost(hostname), false, host);
		}
	});

	// Mutation coverage for the double-dot fallback in isPrivateOrLocalHost
	// (stryker on base.service.ts lines 136-206, FZ16).
	it("only re-reads a name through the URL parser when it had trailing dots", () => {
		// The guard is fed canonical hostnames, so a bare "127.1" is a name the
		// parser would already have folded. Without trailing dots it is not
		// re-parsed, matching the oracle's "name === host" rule.
		for (const host of ["127.1", "0x7f.1", "0177.1"]) {
			assert.equal(isPrivateOrLocalHost(host), false, host);
		}
		for (const host of ["127.1..", "0x7f.1..", "0177.0.0.1.."]) {
			assert.equal(isPrivateOrLocalHost(host), true, host);
		}
	});

	it("keeps unparseable double-dot names public and unwraps a bracketed canonical form", () => {
		// "a b" is rejected by the URL parser, so the catch branch answers false.
		assert.equal(isPrivateOrLocalHost("a b.."), false);
		// One leading bracket is stripped up front, the inner pair survives and
		// the parser returns "[::1]", which has to lose its brackets to parse.
		assert.equal(isPrivateOrLocalHost("[[::1].."), true);
	});

	// Equivalent mutants (stryker, base.service.ts, FZ16), none killable:
	// - 154:60 two Regex mutants (/^\[|\]$/g to /\[|\]$/g and /^\[|\]/g): the
	//   canonical hostname is either a bracketed literal, which has both
	//   brackets, or has none, so the anchors never change the result.
	// - 158:9 "canonical !== host && ..." to "true && ...": when canonical equals
	//   host, isPrivateHostName(host) already returned false above, so the
	//   second call repeats it.
	// - 175 and 178 (eleven mutants on the "::" and "::1" branches): both
	//   addresses are also caught by the embedded-IPv4 branch, which reads them
	//   as 0.0.0.0 and 0.0.0.1, so removing or weakening either early return
	//   changes nothing observable.

	it("rejects the confirmed gaps through validateUrl", () => {
		for (const host of [
			"localhost.",
			"a.localhost.",
			"[::127.0.0.1]",
			"[64:ff9b::7f00:1]",
			"[fec0::1]",
		]) {
			assert.throws(
				() => validateUrl(`https://${host}/v1`),
				/loopback or private-network/,
				host,
			);
		}
	});

	it("still accepts public and internal-DNS base URLs", () => {
		for (const url of [
			"https://api.portkey.ai/v1",
			"https://gateway.internal/v1",
			"https://8.8.8.8/v1",
			"https://[2606:4700::1]/v1",
		]) {
			assert.doesNotThrow(() => validateUrl(url), url);
		}
	});

	it("lets PORTKEY_ALLOW_PRIVATE_BASE_URL opt out for the new forms", () => {
		process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL = "true";
		try {
			assert.doesNotThrow(() => validateUrl("https://localhost./v1"));
			assert.doesNotThrow(() => validateUrl("https://[fec0::1]/v1"));
		} finally {
			delete process.env.PORTKEY_ALLOW_PRIVATE_BASE_URL;
		}
	});
});
