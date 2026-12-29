#!/usr/bin/env node
/**
 * Portkey MCP Server - stdio transport entry point
 */
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { resolveBaseUrlEnv } from "./lib/base-url.js";
import { ConfigError, resolveCallerKeys } from "./lib/config.js";
import { redactErrorText } from "./lib/error-text-redaction.js";
import { assertByteLimitsConfigured } from "./lib/fetch.js";
import { Logger } from "./lib/logger.js";
import {
	createMcpServer,
	logToolFilter,
	PACKAGE_VERSION,
	parseConfiguredToolDomains,
} from "./lib/mcp-server.js";
import { REDACTED_VALUE } from "./lib/redact-values.js";
import { readOperatorApiKey, validateUrl } from "./services/base.service.js";

const HELP = `Usage: portkey-admin-mcp [-h | --help] [-v | --version]

Runs the Portkey Admin MCP server over stdio, for an MCP client to start.

Environment:
  PORTKEY_API_KEY       Portkey Admin API key, needed for tool calls
  PORTKEY_BASE_URL      Admin API base URL, if not the hosted Portkey one
  PORTKEY_TOOL_DOMAINS  comma-separated tool domains to expose
  PORTKEY_TOOLS         comma-separated tool names to expose
  PORTKEY_READ_ONLY     true to leave out write tools
  PORTKEY_TOOL_MODE     full (default) or discover

Docs: https://github.com/CodesWhat/portkey-admin-mcp#readme
`;

/**
 * The one line printed for a configuration error. The message echoes the bad
 * value, so mask the keys this process holds (in any case, as domain names are
 * lower-cased) and named credentials.
 */
function configErrorLine(message: string): string {
	let line = message.replace(/\s+/g, " ");
	for (const name of ["PORTKEY_API_KEY", "MCP_AUTH_TOKEN"]) {
		const value = process.env[name]?.trim();
		if (value) {
			const literal = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			line = line.replace(new RegExp(literal, "gi"), REDACTED_VALUE);
		}
	}
	return redactErrorText(line);
}

function main() {
	try {
		assertByteLimitsConfigured();
		// Validates PORTKEY_CALLER_KEYS and logs that stdio ignores it.
		resolveCallerKeys("stdio");
		// createMcpServer only reads PORTKEY_TOOL_DOMAINS and PORTKEY_BASE_URL per
		// request, so check them here or a typo leaves a server that fails them all.
		parseConfiguredToolDomains();
		const baseUrl = resolveBaseUrlEnv();
		if (baseUrl) validateUrl(baseUrl);
		logToolFilter();

		if (!readOperatorApiKey()) {
			// The catalog (initialize/tools/list) still works without credentials,
			// but every tool call will fail until this is set. Logger writes to
			// stderr only, so this cannot corrupt the stdout MCP protocol stream.
			Logger.warn(
				"PORTKEY_API_KEY is not set; tool calls will fail until it is configured.",
			);
		}

		const connection = serveStdio(() => createMcpServer().server, {
			onerror: (error) =>
				Logger.error("MCP stdio transport failed", { error: error.message }),
		});

		// Graceful shutdown handlers
		process.on("SIGINT", async () => {
			await connection.close();
			process.exit(0);
		});
		process.on("SIGTERM", async () => {
			await connection.close();
			process.exit(0);
		});
	} catch (error) {
		console.error(
			"Failed to start MCP server:",
			error instanceof ConfigError ? configErrorLine(error.message) : error,
		);
		process.exit(1);
	}
}

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
	process.stdout.write(HELP);
} else if (args.includes("--version") || args.includes("-v")) {
	process.stdout.write(`${PACKAGE_VERSION}\n`);
} else {
	main();
}
