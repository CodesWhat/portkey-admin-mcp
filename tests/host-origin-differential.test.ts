import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

// Differential test for the DNS-rebinding guard in src/lib/security.ts. A
// seeded generator mutates allow-listed hosts and origins, and WHATWG `URL`
// acts as the oracle: an input may only be accepted when its parsed hostname
// (and, for Origin, protocol and port) lands on the allow-list. The
// implementation may be stricter than URL; only false accepts fail.
//
// Port rules as implemented: isAllowedHost compares hostnames only and ignores
// the port. validateOrigin requires protocol and hostname to match, and the
// port to match exactly when the allow-list entry names one (url.port, so
// default ports are normalised away by URL).

const SEED = 0x0f21_5eed;
const CORPUS_SIZE = 6000;
const ALLOW_LIST = [
	"http://localhost",
	"https://localhost",
	"http://127.0.0.1",
	"http://[::1]",
	"http://example.test",
	"https://example.test:8443",
	"http://example.test:3000",
];
const ORIGINAL_ALLOWED = process.env.ALLOWED_ORIGINS;
const ORIGINAL_CORS = process.env.CORS_ORIGIN;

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
const pick = <T>(rng: Rng, items: readonly T[]): T =>
	items[Math.floor(rng() * items.length)] as T;

const BASE_HOSTS = [
	"localhost",
	"127.0.0.1",
	"[::1]",
	"example.test",
	"evil.test",
	"",
];
const PORTS = [
	"",
	":0",
	":80",
	":443",
	":3000",
	":8443",
	":9000",
	":65535",
	":65536",
	":03000",
	":008443",
	":-1",
	":abc",
	":",
	":3000:3000",
	": 80",
];
const HOST_SUFFIXES = [
	".",
	".evil.test",
	"evil.test",
	"-evil",
	"x",
	"%2e",
	"%00",
	"​",
	"/",
	"/path",
	"?q=1",
	"#f",
	"\\",
	";",
	",evil.test",
];
const HOST_PREFIXES = [
	"evil-",
	"evil.test.",
	"a.",
	"x",
	"%6c",
	"\u0000",
	"//",
	".",
	"-",
];
const USERINFO = [
	"a@",
	"user:pw@",
	"localhost@",
	"example.test@",
	"localhost:80@",
	"localhost:3000@",
	"127.0.0.1:80@",
	"@",
	":@",
];
const IPV6_FORMS = [
	"[::1]",
	"[0:0:0:0:0:0:0:1]",
	"[::0001]",
	"[::1%25eth0]",
	"[::1%eth0]",
	"[::ffff:127.0.0.1]",
	"[::ffff:7f00:1]",
	"::1",
	"[::1",
	"::1]",
	"[[::1]]",
	"[::2]",
	"[fe80::1%25en0]",
	"[::1]x",
];
const WHITESPACE = [" ", "\t", "\n", "\r", "\u0000", "\u007f", " ", " "];
const SCHEMES = [
	"http://",
	"https://",
	"HTTP://",
	"HtTpS://",
	"ftp://",
	"file://",
	"file:///",
	"ws://",
	"null",
	"",
	"//",
	"http:/",
	"http:",
	"https:///",
	"javascript:",
	"data:",
];
const ORIGIN_PATHS = ["", "/", "/path", "?q", "#f", "//", "/.."];
const GARBAGE = [
	"",
	" ",
	"null",
	"*",
	"undefined",
	"not an origin",
	"http://",
	"://",
	":::",
	"[",
	"]",
	"%",
	"\u0000",
	"localhost evil.test",
	"\u{1f600}",
	"http://[::1",
];

function caseMutate(rng: Rng, text: string): string {
	return [...text]
		.map((ch) => (rng() < 0.4 ? ch.toUpperCase() : ch.toLowerCase()))
		.join("");
}

function mutateHostname(rng: Rng, base: string): string {
	let host = base;
	const rounds = 1 + Math.floor(rng() * 3);
	for (let i = 0; i < rounds; i++) {
		switch (Math.floor(rng() * 9)) {
			case 0:
				host = caseMutate(rng, host);
				break;
			case 1:
				host += pick(rng, HOST_SUFFIXES);
				break;
			case 2:
				host = pick(rng, HOST_PREFIXES) + host;
				break;
			case 3:
				host = pick(rng, USERINFO) + host;
				break;
			case 4:
				host = pick(rng, IPV6_FORMS);
				break;
			case 5: {
				const at = Math.floor(rng() * (host.length + 1));
				host = host.slice(0, at) + pick(rng, WHITESPACE) + host.slice(at);
				break;
			}
			case 6: {
				const at = Math.floor(rng() * host.length);
				const hex = (host.charCodeAt(at) || 0x41).toString(16);
				host = `${host.slice(0, at)}%${rng() < 0.5 ? hex : hex.toUpperCase()}${host.slice(at + 1)}`;
				break;
			}
			case 7:
				host = host.slice(0, Math.floor(rng() * (host.length + 1)));
				break;
			default:
				host = `${host}.${pick(rng, BASE_HOSTS)}`;
		}
	}
	return host;
}

function generateHost(rng: Rng): string {
	const base = pick(rng, BASE_HOSTS);
	const hostname = rng() < 0.2 ? base : mutateHostname(rng, base);
	return hostname + (rng() < 0.7 ? pick(rng, PORTS) : "");
}

function generateOrigin(rng: Rng): string {
	if (rng() < 0.08) return pick(rng, GARBAGE);
	const allowed = pick(rng, ALLOW_LIST);
	const url = new URL(allowed);
	let scheme = rng() < 0.6 ? url.protocol + "//" : pick(rng, SCHEMES);
	let hostname = url.hostname;
	if (rng() < 0.55) hostname = mutateHostname(rng, hostname);
	let port = url.port ? `:${url.port}` : "";
	if (rng() < 0.55) port = pick(rng, PORTS);
	if (rng() < 0.1) scheme = caseMutate(rng, scheme);
	return (
		scheme + hostname + port + (rng() < 0.2 ? pick(rng, ORIGIN_PATHS) : "")
	);
}

interface Entry {
	protocol: string;
	hostname: string;
	port: string;
}

const ENTRIES: Entry[] = ALLOW_LIST.map((value) => {
	const url = new URL(value);
	return { protocol: url.protocol, hostname: url.hostname, port: url.port };
});
const ALLOWED_HOSTNAMES = new Set(ENTRIES.map((entry) => entry.hostname));

// Oracle: should a conforming parser accept this Host header? Header values
// are whitespace-trimmed by HTTP, so trim first. The port is not compared.
function oracleHost(host: string): boolean {
	try {
		return ALLOWED_HOSTNAMES.has(new URL(`http://${host.trim()}`).hostname);
	} catch {
		return false;
	}
}

// Oracle: should a conforming parser accept this Origin header?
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

function buildCorpus(): { hosts: string[]; origins: string[] } {
	const rng = mulberry32(SEED);
	const hosts = new Set<string>();
	const origins = new Set<string>();
	// Bounded draws: a set may saturate, so cap attempts rather than loop.
	for (let i = 0; i < CORPUS_SIZE * 4 && hosts.size < CORPUS_SIZE; i++) {
		hosts.add(generateHost(rng));
	}
	for (let i = 0; i < CORPUS_SIZE * 4 && origins.size < CORPUS_SIZE; i++) {
		origins.add(generateOrigin(rng));
	}
	return { hosts: [...hosts], origins: [...origins] };
}

describe("Host and Origin differential corpus", () => {
	let security: typeof import("../src/lib/security.js");

	before(async () => {
		process.env.ALLOWED_ORIGINS = ALLOW_LIST.join(",");
		delete process.env.CORS_ORIGIN;
		security = await import("../src/lib/security.js");
		await security.resetSecurityStateForTest();
	});

	after(async () => {
		if (ORIGINAL_ALLOWED === undefined) delete process.env.ALLOWED_ORIGINS;
		else process.env.ALLOWED_ORIGINS = ORIGINAL_ALLOWED;
		if (ORIGINAL_CORS === undefined) delete process.env.CORS_ORIGIN;
		else process.env.CORS_ORIGIN = ORIGINAL_CORS;
		await security.resetSecurityStateForTest();
	});

	it("corpus is large and reproducible", () => {
		const first = buildCorpus();
		const second = buildCorpus();
		assert.deepEqual(first, second, `seed ${SEED} must be deterministic`);
		assert.ok(
			first.hosts.length >= 3000,
			`seed ${SEED}: host corpus too small`,
		);
		assert.ok(
			first.origins.length >= 3000,
			`seed ${SEED}: origin corpus too small`,
		);
	});

	it("isAllowedHost never accepts a host the URL oracle rejects", () => {
		const { hosts } = buildCorpus();
		let accepted = 0;
		for (const host of hosts) {
			if (security.isAllowedHost(host)) {
				accepted++;
				assert.ok(
					oracleHost(host),
					`seed ${SEED}: isAllowedHost accepted ${JSON.stringify(host)} but its parsed hostname is not allow-listed`,
				);
			}
		}
		assert.ok(accepted > 0, `seed ${SEED}: corpus never exercised an accept`);
	});

	it("validateOrigin never accepts an origin the URL oracle rejects", () => {
		const { origins } = buildCorpus();
		let accepted = 0;
		for (const origin of origins) {
			if (security.validateOrigin(origin)) {
				accepted++;
				assert.ok(
					oracleOrigin(origin),
					`seed ${SEED}: validateOrigin accepted ${JSON.stringify(origin)} but protocol, hostname or port is not allow-listed`,
				);
			}
		}
		assert.ok(accepted > 0, `seed ${SEED}: corpus never exercised an accept`);
	});

	it("accepts every exact allow-list entry", () => {
		for (const entry of ALLOW_LIST) {
			assert.equal(
				security.validateOrigin(entry),
				true,
				`seed ${SEED}: validateOrigin rejected ${entry}`,
			);
			const url = new URL(entry);
			for (const host of [url.host, url.hostname]) {
				assert.equal(
					security.isAllowedHost(host),
					true,
					`seed ${SEED}: isAllowedHost rejected ${host}`,
				);
			}
		}
		assert.equal(security.validateOrigin(undefined), true);
		for (const host of ["localhost:000080", "[::1]:0003000"]) {
			assert.equal(
				security.isAllowedHost(host),
				true,
				`isAllowedHost rejected zero-padded ${host}`,
			);
		}
		assert.equal(security.isAllowedHost("localhost:0065536"), false);
	});

	it("rejects lookalike hosts and origins", () => {
		for (const lookalike of [
			"localhost.evil.test",
			"evil-localhost",
			"localhostx",
			"xlocalhost",
			"example.test.evil.test",
			"evilexample.test",
			"127.0.0.10",
			"localhost.",
		]) {
			assert.equal(
				security.isAllowedHost(lookalike),
				false,
				`seed ${SEED}: isAllowedHost accepted ${lookalike}`,
			);
			assert.equal(
				security.validateOrigin(`http://${lookalike}`),
				false,
				`seed ${SEED}: validateOrigin accepted http://${lookalike}`,
			);
		}
		for (const origin of [
			"https://example.test:9443",
			"https://example.test:8444",
			"https://example.test:08444",
			"null",
			"file://localhost",
		]) {
			assert.equal(
				security.validateOrigin(origin),
				false,
				`seed ${SEED}: validateOrigin accepted ${origin}`,
			);
		}
	});
});
