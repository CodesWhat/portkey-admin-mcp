import { Logger } from "./logger.js";

/**
 * Server configuration for MCP transports
 */

/**
 * Server configuration interface
 */
export interface ServerConfig {
	/** Transport type: 'stdio' for CLI or 'http' for HTTP server */
	transport: "stdio" | "http";
	/** Protocol for HTTP transport */
	protocol: "http" | "https";
	/** Port number for HTTP transport (default: 3000) */
	port: number;
	/** Host address for HTTP transport (default: 127.0.0.1) */
	host: string;
	/** Maximum number of concurrent HTTP MCP requests */
	maxSessions: number;
	/** Graceful shutdown timeout in milliseconds (default: 10000) */
	shutdownTimeout: number;
	/**
	 * Accept a per-caller Portkey key in the x-portkey-api-key header (HTTP
	 * only). `"required"` also refuses a request that sends none, even when
	 * PORTKEY_API_KEY is set.
	 */
	callerKeys: CallerKeysSetting;
	/** Optional native TLS config for HTTPS mode */
	tls: {
		enabled: boolean;
		keyPath?: string;
		certPath?: string;
		caPath?: string;
	};
}

/**
 * A setting the operator has to fix. The stdio entry prints its message alone;
 * any other error keeps its stack.
 */
export class ConfigError extends Error {}

/**
 * Strict boolean parser shared by the on/off environment flags. Unset or blank
 * is off; only true, false, 1 and 0 are accepted (any case, trimmed), so a
 * typo stops startup instead of silently leaving a flag off (or on). `name`
 * goes in the error so each flag reports its own variable.
 */
export function parseStrictBooleanFlag(
	name: string,
	raw: string | undefined,
): boolean {
	const trimmed = raw?.trim();
	if (!trimmed) {
		return false;
	}
	const normalized = trimmed.toLowerCase();
	if (normalized === "true" || normalized === "1") {
		return true;
	}
	if (normalized === "false" || normalized === "0") {
		return false;
	}
	throw new ConfigError(
		`Invalid ${name} value: ${trimmed}. Must be 'true', 'false', '1' or '0'`,
	);
}

/**
 * What PORTKEY_CALLER_KEYS asks for: `false` (off), `true` (a caller may send
 * its own key and falls back to PORTKEY_API_KEY without one) or `"required"`
 * (every request must send its own key, so the operator key is never used).
 */
type CallerKeysSetting = boolean | "required";

/**
 * Strict parser for PORTKEY_CALLER_KEYS. The boolean values are the same as
 * every other on/off flag; `required` is added, in any case. Anything else
 * stops startup.
 */
export function parseCallerKeysFlag(
	raw: string | undefined = process.env.PORTKEY_CALLER_KEYS,
): CallerKeysSetting {
	const trimmed = raw?.trim();
	if (trimmed?.toLowerCase() === "required") {
		return "required";
	}
	try {
		return parseStrictBooleanFlag("PORTKEY_CALLER_KEYS", raw);
	} catch {
		throw new ConfigError(
			`Invalid PORTKEY_CALLER_KEYS value: ${trimmed}. Must be 'true', 'false', '1', '0' or 'required'`,
		);
	}
}

/**
 * Whether per-caller Portkey keys are in effect for a transport. They only
 * apply to HTTP; stdio has no per-request header, so the flag is ignored there.
 */
export function resolveCallerKeys(
	transport: "stdio" | "http",
): CallerKeysSetting {
	const enabled = parseCallerKeysFlag();
	if (enabled && transport !== "http") {
		Logger.warn(
			"PORTKEY_CALLER_KEYS only applies to the HTTP server and is ignored with the stdio transport; PORTKEY_API_KEY is used",
		);
		return false;
	}
	return enabled;
}

function parseStrictInteger(value: string): number {
	if (!/^\d+$/.test(value)) {
		return Number.NaN;
	}

	const parsed = Number(value);
	return Number.isSafeInteger(parsed) ? parsed : Number.NaN;
}

/**
 * Get server configuration from environment variables with defaults
 * @param transportOverride Entry points that are the HTTP server by
 * construction (the HTTP app) pass `"http"`, so a missing MCP_TRANSPORT can't
 * make them resolve settings such as PORTKEY_CALLER_KEYS as stdio. A set
 * MCP_TRANSPORT is still validated.
 * @returns ServerConfig with values from env vars or defaults
 */
export function getServerConfig(
	transportOverride?: "stdio" | "http",
): ServerConfig {
	const configuredTransport = (process.env.MCP_TRANSPORT?.trim() || "stdio") as
		| "stdio"
		| "http";

	// Validate transport value
	if (configuredTransport !== "stdio" && configuredTransport !== "http") {
		throw new Error(
			`Invalid MCP_TRANSPORT value: ${configuredTransport}. Must be 'stdio' or 'http'`,
		);
	}
	const transport = transportOverride ?? configuredTransport;
	const retiredSettings = [
		"MCP_SESSION_MODE",
		"MCP_SESSION_TIMEOUT",
		"MCP_EVENT_STORE",
		"MCP_EVENT_TTL_SECONDS",
		"MCP_EVENT_STORE_MAX_EVENTS",
		"MCP_EVENT_STORE_MAX_BYTES",
		"MCP_EVENT_STORE_COMMAND_TIMEOUT_MS",
		"MCP_EVENT_ENCRYPTION_KEY",
		"MCP_REDIS_KEY_PREFIX",
	].filter((name) => process.env[name] !== undefined);
	if (retiredSettings.length > 0) {
		Logger.warn(
			`Retired HTTP session/replay settings are ignored: ${retiredSettings.join(", ")}. See COMPATIBILITY.md for recovery and migration guidance.`,
		);
	}

	// PORT for HTTP transport, MCP_PORT for manual config
	const portVariable = process.env.PORT?.trim() ? "PORT" : "MCP_PORT";
	const portValue =
		process.env.PORT?.trim() || process.env.MCP_PORT?.trim() || "3000";
	const port = parseStrictInteger(portValue);
	if (Number.isNaN(port) || port < 1 || port > 65535) {
		throw new Error(
			`Invalid ${portVariable} value: ${portValue}. Must be a valid port number (1-65535)`,
		);
	}

	let host: string;
	if (process.env.MCP_HOST !== undefined) {
		const trimmed = process.env.MCP_HOST.trim();
		if (!trimmed) {
			throw new Error("Invalid MCP_HOST value: must be a non-empty string");
		}
		host = trimmed;
	} else {
		host = "127.0.0.1";
	}

	const shutdownTimeoutStr = (
		process.env.MCP_SHUTDOWN_TIMEOUT_MS || "10000"
	).trim();
	const shutdownTimeout = parseStrictInteger(shutdownTimeoutStr);
	if (Number.isNaN(shutdownTimeout) || shutdownTimeout <= 0) {
		throw new Error(
			`Invalid MCP_SHUTDOWN_TIMEOUT_MS value: ${shutdownTimeoutStr}. Must be a positive integer`,
		);
	}

	const maxSessionsStr = (process.env.MCP_MAX_SESSIONS || "100").trim();
	const maxSessions = parseStrictInteger(maxSessionsStr);
	if (!Number.isInteger(maxSessions) || maxSessions <= 0) {
		throw new Error(
			`Invalid MCP_MAX_SESSIONS value: ${maxSessionsStr}. Must be a positive integer`,
		);
	}

	const keyPath = process.env.MCP_TLS_KEY_PATH?.trim() || undefined;
	const certPath = process.env.MCP_TLS_CERT_PATH?.trim() || undefined;
	const caPath = process.env.MCP_TLS_CA_PATH?.trim() || undefined;

	const hasKey = Boolean(keyPath);
	const hasCert = Boolean(certPath);
	if (hasKey !== hasCert) {
		throw new Error(
			"MCP_TLS_KEY_PATH and MCP_TLS_CERT_PATH must both be set to enable HTTPS",
		);
	}

	const tlsEnabled = hasKey && hasCert;
	const protocol: "http" | "https" = tlsEnabled ? "https" : "http";

	return {
		transport,
		protocol,
		port,
		host,
		maxSessions,
		shutdownTimeout,
		callerKeys: resolveCallerKeys(transport),
		tls: {
			enabled: tlsEnabled,
			keyPath,
			certPath,
			caPath,
		},
	};
}
