import assert from "node:assert/strict";
import { FuzzedDataProvider } from "@jazzer.js/core";
import {
	isDotPathSegment,
	isInvalidPathSegment,
} from "../src/lib/path-segment.js";
import {
	isHealthOrReadyPath,
	isMcpRequestPath,
} from "../src/lib/request-path.js";

// Coverage-guided fuzz target for the request-path classifiers and the path
// segment guard. The oracles are the ones tests/property-parsers.test.ts and
// tests/request-path-differential.test.ts use: a pattern written independently
// of the lower-case-then-strip implementation, and the WHATWG URL parser.
//
// Invariants:
//   - isMcpRequestPath and isHealthOrReadyPath match the reference patterns
//     exactly, so no encoded, dotted or prefixed path is ever accepted.
//   - An accepted path has no dot segment (raw or percent-decoded) and the
//     URL parser resolves it to the route it was accepted for.
//   - Case never changes a verdict, and exactly one trailing slash is ignored.
//   - A segment the guard lets through, once encoded the way
//     BaseService.encodePathSegment does, stays one segment under the URL
//     parser. The guard flags exactly "", "." and ".." and their %2e forms.

const MCP_REFERENCE = /^\/mcp\/?$/i;
const PROBE_REFERENCE = /^\/(?:health|ready)\/?$/i;
const DOT_SEGMENT_REFERENCE = /^(?:\.|%2e){1,2}$/i;
const ROUTES = ["/mcp", "/health", "/ready"] as const;

function decodeTolerant(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function applyCase(text: string, mask: readonly boolean[]): string {
	return [...text]
		.map((ch, i) => (mask[i % mask.length] ? ch.toUpperCase() : ch))
		.join("");
}

function checkPath(path: string): void {
	const mcp = isMcpRequestPath(path);
	const probe = isHealthOrReadyPath(path);
	assert.equal(mcp, MCP_REFERENCE.test(path), `mcp ${JSON.stringify(path)}`);
	assert.equal(
		probe,
		PROBE_REFERENCE.test(path),
		`probe ${JSON.stringify(path)}`,
	);

	assert.equal(isMcpRequestPath(path.toUpperCase()), isMcpRequestPath(path));
	assert.equal(
		isHealthOrReadyPath(path.toLowerCase()),
		isHealthOrReadyPath(path),
	);
	if (!path.endsWith("/")) {
		assert.equal(isMcpRequestPath(`${path}/`), mcp);
		assert.equal(isHealthOrReadyPath(`${path}/`), probe);
	}

	if (!mcp && !probe) return;
	for (const form of [path, decodeTolerant(path)]) {
		for (const part of form.split("/")) {
			assert.ok(part !== "." && part !== "..", `dot segment in ${path}`);
		}
	}
	assert.ok(!path.includes("%"), `encoded path accepted: ${path}`);
	const resolved = new URL(path, "http://host.test").pathname
		.toLowerCase()
		.replace(/\/$/, "");
	assert.ok(
		(ROUTES as readonly string[]).includes(resolved),
		`${path} resolves to ${resolved}`,
	);
}

function checkSegment(segment: string): void {
	const dotted = isDotPathSegment(segment);
	assert.equal(dotted, DOT_SEGMENT_REFERENCE.test(segment), segment);
	assert.equal(isInvalidPathSegment(segment), segment === "" || dotted);
	if (isInvalidPathSegment(segment)) return;

	const encoded = encodeURIComponent(segment);
	const built = `/a/b/${encoded}/c`;
	assert.equal(
		new URL(`http://host.test${built}`).pathname,
		built,
		`segment ${JSON.stringify(segment)} was normalised`,
	);
}

export function fuzz(data: Buffer): void {
	const input = new FuzzedDataProvider(data);
	const mode = input.consumeIntegralInRange(0, 2);
	if (mode === 0) {
		checkPath(input.consumeRemainingAsString());
	} else if (mode === 1) {
		const mask = input.consumeBooleans(8);
		const route = ROUTES[input.consumeIntegralInRange(0, ROUTES.length - 1)];
		const prefix = input.consumeString(4);
		const suffix = input.consumeRemainingAsString();
		checkPath(`${prefix}${applyCase(route ?? "", mask)}${suffix}`);
	} else {
		checkSegment(input.consumeRemainingAsString());
	}
}
