import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { Logger } from "./logger.js";
import { isMcpRequestPath } from "./request-path.js";

export type HttpAuthMode = "none" | "bearer";

export interface HttpAuthConfig {
	mode: HttpAuthMode;
	bearerToken?: string;
}

export interface AuthPrincipal {
	id: string;
	mode: HttpAuthMode;
	roles: string[];
	permissions: string[];
}

export function getPrincipalOwnerKey(principal: AuthPrincipal): string {
	return crypto.createHash("sha256").update(principal.id, "utf8").digest("hex");
}

const AUTH_SCHEMES = {
	bearer: "Bearer",
} as const;
const ALLOW_UNAUTHENTICATED_HTTP_ENV = "MCP_ALLOW_UNAUTHENTICATED_HTTP";

function isExplicitlyEnabled(value: string | undefined): boolean {
	const normalized = value?.trim().toLowerCase();
	return normalized === "true" || normalized === "1";
}

function getHttpAuthConfigFromEnv(): HttpAuthConfig {
	const mode = process.env.MCP_AUTH_MODE?.trim().toLowerCase() || "none";

	// Refuse the removed mode by name: it must never become another mode.
	if (mode === "clerk") {
		throw new Error(
			"MCP_AUTH_MODE=clerk was removed in 0.18.0. Set MCP_AUTH_MODE=bearer and MCP_AUTH_TOKEN. See the migration notes in COMPATIBILITY.md.",
		);
	}
	if (mode !== "none" && mode !== "bearer") {
		throw new Error(
			`Invalid MCP_AUTH_MODE value: ${mode}. Must be 'none' or 'bearer'`,
		);
	}

	const bearerToken = process.env.MCP_AUTH_TOKEN?.trim();
	if (mode === "bearer" && !bearerToken) {
		throw new Error("MCP_AUTH_MODE=bearer requires MCP_AUTH_TOKEN to be set");
	}

	return { mode, bearerToken };
}

let HTTP_AUTH_CONFIG = getHttpAuthConfigFromEnv();

export function getHttpAuthConfig(): HttpAuthConfig {
	return HTTP_AUTH_CONFIG;
}

export function assertSafeHttpAuthConfig(
	config: HttpAuthConfig = getHttpAuthConfig(),
): void {
	if (config.mode !== "none") {
		return;
	}
	if (isExplicitlyEnabled(process.env[ALLOW_UNAUTHENTICATED_HTTP_ENV])) {
		return;
	}
	throw new Error(
		`MCP_AUTH_MODE=none is not allowed for HTTP transport. Set MCP_AUTH_MODE=bearer, or explicitly override with ${ALLOW_UNAUTHENTICATED_HTTP_ENV}=true for local-only debugging.`,
	);
}

function extractBearerToken(req: Request): string | null {
	const authHeader = req.headers.authorization;
	if (!authHeader) {
		return null;
	}

	const [scheme, token, ...rest] = authHeader.trim().split(/\s+/);
	if (
		rest.length > 0 ||
		scheme?.toLowerCase() !== AUTH_SCHEMES.bearer.toLowerCase() ||
		!token?.trim()
	) {
		return null;
	}

	return token.trim();
}

function timingSafeEqual(a: string, b: string): boolean {
	// Compare fixed-length digests so token length differences do not short-circuit.
	const left = crypto.createHash("sha256").update(a, "utf8").digest();
	const right = crypto.createHash("sha256").update(b, "utf8").digest();
	return crypto.timingSafeEqual(left, right);
}

export function resetHttpAuthStateForTest(): void {
	HTTP_AUTH_CONFIG = getHttpAuthConfigFromEnv();
}

/**
 * HTTP auth middleware for MCP endpoints.
 *
 * Modes:
 * - none: no authentication
 * - bearer: static shared token via MCP_AUTH_TOKEN
 */
export async function mcpAuthMiddleware(
	req: Request,
	res: Response,
	next: NextFunction,
): Promise<void> {
	// Only protect MCP protocol endpoints; health probes remain unauthenticated.
	// Uses the shared canonical matcher so the auth gate, the rate limiters, and
	// the router agree on exactly which paths are the MCP endpoint (case- and
	// trailing-slash-insensitive, matching Express 5's default routing).
	if (!isMcpRequestPath(req.path)) {
		next();
		return;
	}

	const config = getHttpAuthConfig();
	if (config.mode === "none") {
		res.locals.authPrincipal = {
			id: "anonymous",
			mode: "none",
			roles: [],
			permissions: [],
		} satisfies AuthPrincipal;
		next();
		return;
	}

	const token = extractBearerToken(req);
	if (!token) {
		res.status(401).json({
			error: "Unauthorized: Missing or invalid Authorization Bearer token",
		});
		return;
	}

	try {
		if (!config.bearerToken || !timingSafeEqual(token, config.bearerToken)) {
			throw new Error("Bearer token mismatch");
		}
		res.locals.authPrincipal = {
			id: `bearer:${crypto.createHash("sha256").update(token, "utf8").digest("hex")}`,
			mode: "bearer",
			roles: [],
			permissions: [],
		} satisfies AuthPrincipal;
		next();
	} catch (error) {
		Logger.warn("MCP auth failed", {
			method: req.method,
			path: req.path,
			metadata: {
				mode: config.mode,
				reason: error instanceof Error ? error.message : "Unknown error",
			},
		});
		res.status(401).json({ error: "Unauthorized: Token validation failed" });
	}
}
