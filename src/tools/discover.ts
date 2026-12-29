/**
 * Discover mode (PORTKEY_TOOL_MODE=discover). The MCP server advertises three
 * tools, search_tools, describe_tool and call_tool, so tools/list stays a few
 * KB instead of ~620 KB. The real tools live in an internal registry and are
 * reached through call_tool.
 *
 * The registry is a second McpServer that is never connected to a transport.
 * Tools are registered on it through registerAllTools, so each one carries the
 * exact wrapped handler, normalised schemas and annotations full mode would
 * register, after the same domain, name-list and read-only filters.
 * call_tool then runs the SDK's own tools/call steps against that registry, so
 * validation, redaction, size caps and error formatting match a direct call.
 */
import {
	type CallToolResult,
	type InputRequiredResult,
	isInputRequiredResult,
	McpServer,
	ProtocolError,
	ProtocolErrorCode,
	type RegisteredTool,
	type ServerContext,
	type ToolAnnotations,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { redactStringValues } from "../lib/redact-values.js";
import { guardValidationErrors } from "../lib/validation-errors.js";
import type { PortkeyService } from "../services/index.js";
import {
	type RegisterAllToolsOptions,
	registerAllTools,
	type ToolDomain,
} from "./index.js";
import { jsonResult } from "./utils.js";

export const TOOL_MODES = ["full", "discover"] as const;
export type ToolMode = (typeof TOOL_MODES)[number];

export const DISCOVER_TOOL_NAMES = [
	"search_tools",
	"describe_tool",
	"call_tool",
] as const;

/** What the SDK's tools/list advertises for a tool that has no input schema. */
const EMPTY_OBJECT_SCHEMA = { type: "object", properties: {} };

const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 50;
const MAX_SUMMARY_LENGTH = 160;
/** Longest search query accepted. Real queries are a few words. */
const MAX_QUERY_LENGTH = 500;
/** How much of an unknown tool name an error repeats, in code points. */
const MAX_REFLECTED_NAME_LENGTH = 100;

/**
 * Query separator: any run of characters that are not Unicode letters or
 * numbers, so "rate-limit", "configs," and "rate/limit" tokenise like "rate limit".
 * Tool text is matched as lowercase substrings, and a token holds no separator.
 */
const NON_ALPHANUMERIC = /[^\p{L}\p{N}]+/u;

/** Per-field weights. A name hit outranks any combination of the others. */
const NAME_WEIGHT = 8;
const TITLE_WEIGHT = 4;
const DOMAIN_WEIGHT = 2;
const DESCRIPTION_WEIGHT = 1;

export interface DiscoverableTool {
	name: string;
	domain: ToolDomain;
	title: string;
	description: string;
	annotations: ToolAnnotations;
	readOnly: boolean;
	tool: RegisteredTool;
}

/**
 * The SDK's tools/call steps, which McpServer keeps private. They are pinned
 * to the exact SDK version in package.json, and tests/tool-discover-mode.test.ts
 * compares call_tool with a direct call for every tool, so a rename fails loudly.
 */
interface RegistryInternals {
	validateToolInput(
		tool: RegisteredTool,
		args: unknown,
		toolName: string,
	): Promise<unknown>;
	executeToolHandler(
		tool: RegisteredTool,
		args: unknown,
		ctx: ServerContext,
	): Promise<CallToolResult | InputRequiredResult>;
	validateToolOutput(
		tool: RegisteredTool,
		result: CallToolResult | InputRequiredResult,
		toolName: string,
	): Promise<void>;
}

export interface ToolRegistry {
	/** Every tool that passed the filters, in registration order. */
	readonly tools: ReadonlyMap<string, DiscoverableTool>;
	/** Exact values (a caller's Portkey key) scrubbed from every result and error. */
	readonly redactValues?: readonly string[];
	/** The JSON Schema full mode advertises for the tool's input, if it exists. */
	inputSchemaJson(name: string): Record<string, unknown> | undefined;
	/**
	 * Run a tool the way tools/call does, except for the last step: projecting
	 * the result through the wire codec, which the public server does. Throws
	 * the SDK's "disabled" error for a disabled tool. The tool must be in `tools`.
	 */
	call(
		tool: DiscoverableTool,
		args: unknown,
		ctx: ServerContext,
	): Promise<CallToolResult | InputRequiredResult>;
}

export interface CreateToolRegistryOptions
	extends Omit<RegisterAllToolsOptions, "onToolRegistered"> {
	/** Same cap the public server applies to tools/call arguments. */
	maxToolInputElements?: number;
}

export function createToolRegistry(
	service: PortkeyService,
	options: CreateToolRegistryOptions = {},
): ToolRegistry {
	const { maxToolInputElements, ...registerOptions } = options;
	const server = new McpServer(
		{ name: "portkey-admin-mcp-registry", version: "0.0.0" },
		{ maxToolInputElements },
	);
	const internals = server as unknown as RegistryInternals;
	const tools = new Map<string, DiscoverableTool>();

	registerAllTools(server, service, {
		...registerOptions,
		onToolRegistered: ({ name, domain, tool }) => {
			tools.set(name, {
				name,
				domain,
				title: tool.title ?? name,
				description: tool.description ?? "",
				annotations: tool.annotations ?? {},
				readOnly: tool.annotations?.readOnlyHint === true,
				tool,
			});
		},
	});

	return {
		tools,
		redactValues: registerOptions.redactValues,
		inputSchemaJson: (name) => server.toolInputSchemaJson(name),
		call: async (discoverable, args, ctx) => {
			const { tool, name } = discoverable;
			// Same refusal as McpServer's tools/call handler, which checks this
			// before its try block. call_tool's own handler turns the throw into
			// an error result carrying the same message.
			if (tool.enabled === false) {
				throw new ProtocolError(
					ProtocolErrorCode.InvalidParams,
					`Tool ${name} disabled`,
				);
			}
			// Mirrors McpServer's own tools/call handler: validate input, run the
			// handler, validate output, and turn any throw into an error result.
			try {
				const parsed = await internals.validateToolInput(tool, args, name);
				const result = await internals.executeToolHandler(tool, parsed, ctx);
				await internals.validateToolOutput(tool, result, name);
				return result;
			} catch (error) {
				if (
					error instanceof ProtocolError &&
					error.code === ProtocolErrorCode.UrlElicitationRequired
				) {
					throw error;
				}
				return {
					content: [
						{
							type: "text",
							text: error instanceof Error ? error.message : String(error),
						},
					],
					isError: true,
				};
			}
		},
	};
}

/** The first MAX_REFLECTED_NAME_LENGTH code points of a name, marked when cut. */
function clipName(name: string): string {
	let end = 0;
	let points = 0;
	for (const point of name) {
		if (points === MAX_REFLECTED_NAME_LENGTH) {
			return `${name.slice(0, end)}...`;
		}
		end += point.length;
		points += 1;
	}
	return name;
}

/**
 * The error for a name that isn't a tool. The caller chose the name, so it is
 * scrubbed of the values a tool result is scrubbed of, then clipped, which
 * keeps the error small without a size check.
 */
function unknownToolResult(
	name: string,
	redactValues: readonly string[] = [],
): CallToolResult {
	const shown = clipName(redactStringValues(name, redactValues));
	return {
		content: [{ type: "text", text: `Tool ${shown} not found` }],
		isError: true,
	};
}

/**
 * A sentence ends at ".", "!" or "?" followed by the end of the text, a capital
 * letter, or a lowercase identifier such as `reset_usage` or `blockInlineConfig`
 * (tool descriptions often name an argument that way). A period after e.g.,
 * i.e., etc. or vs. never ends one. Prose that continues in lowercase does not
 * end it either.
 */
const SENTENCE_END =
	/(?<!(?:^|[\s(])(?:[eE]\.[gG]|[iI]\.[eE]|[eE][tT][cC]|[vV][sS]))[.!?](?=\s+(?:\p{Lu}|\p{Ll}[\p{L}\p{N}]*[_\p{Lu}])|$)/u;

/** First sentence of a description, cut to the summary limit in code points. */
export function summarizeDescription(description: string): string {
	const text = description.replace(/\s+/g, " ").trim();
	const end = SENTENCE_END.exec(text);
	const sentence = end ? text.slice(0, end.index + 1) : text;
	const points = Array.from(sentence);
	if (points.length <= MAX_SUMMARY_LENGTH) {
		return sentence;
	}
	let keep = MAX_SUMMARY_LENGTH - 1;
	// Back off to a word boundary unless that would throw away more than half.
	if (points[keep] !== " " && points[keep - 1] !== " ") {
		const space = points.lastIndexOf(" ", keep);
		if (space >= MAX_SUMMARY_LENGTH / 2) {
			keep = space;
		}
	}
	return `${points.slice(0, keep).join("").trimEnd()}…`;
}

/** Code-point order, so ties break the same way under every locale. */
function compareNames(a: string, b: string): number {
	if (a === b) {
		return 0;
	}
	return a < b ? -1 : 1;
}

/**
 * Each distinct word of the query with the number of times it was written. A
 * word said twice scores twice, so ranking is the same as scoring every
 * occurrence, but a tool is only checked once per distinct word.
 */
function countTokens(tokens: readonly string[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const token of tokens) {
		counts.set(token, (counts.get(token) ?? 0) + 1);
	}
	return counts;
}

function scoreTool(
	tool: DiscoverableTool,
	tokens: ReadonlyMap<string, number>,
): number {
	const name = tool.name.toLowerCase();
	const title = tool.title.toLowerCase();
	const domain = tool.domain.toLowerCase();
	const description = tool.description.toLowerCase();
	let total = 0;
	for (const [token, count] of tokens) {
		const score =
			(name.includes(token) ? NAME_WEIGHT : 0) +
			(title.includes(token) ? TITLE_WEIGHT : 0) +
			(domain.includes(token) ? DOMAIN_WEIGHT : 0) +
			(description.includes(token) ? DESCRIPTION_WEIGHT : 0);
		// Every token has to match somewhere.
		if (score === 0) {
			return 0;
		}
		total += score * count;
	}
	return total;
}

export function searchTools(
	registry: ToolRegistry,
	query: string,
	limit: number,
) {
	const tokens = countTokens(
		query
			.toLowerCase()
			.split(NON_ALPHANUMERIC)
			.filter((token) => token.length > 0),
	);
	const matches =
		tokens.size === 0
			? []
			: [...registry.tools.values()]
					// A disabled tool is hidden from tools/list, so search hides it too.
					.filter((tool) => tool.tool.enabled !== false)
					.map((tool) => ({ tool, score: scoreTool(tool, tokens) }))
					.filter(({ score }) => score > 0)
					.sort(
						(a, b) =>
							b.score - a.score || compareNames(a.tool.name, b.tool.name),
					);

	return {
		tools: matches.slice(0, limit).map(({ tool }) => ({
			name: tool.name,
			title: tool.title,
			summary: summarizeDescription(tool.description),
			domain: tool.domain,
			readOnly: tool.readOnly,
		})),
		total: matches.length,
	};
}

export interface RegisterDiscoverToolsOptions {
	/** Read-only mode is on, so call_tool can only reach read tools. */
	readOnly: boolean;
}

export function registerDiscoverTools(
	server: McpServer,
	registry: ToolRegistry,
	options: RegisterDiscoverToolsOptions,
): void {
	// The three tools are registered outside registerAllTools, and a refused
	// argument's name is the caller's, so their errors need scrubbing too.
	guardValidationErrors(server, registry.redactValues);
	server.registerTool(
		"search_tools",
		{
			title: "Search Portkey Admin Tools",
			description:
				"Search the Portkey Admin tools this server hosts by keyword. Every word in the query must match a tool's name, title, description or domain. A query can be at most 500 characters. Use this first, then describe_tool for a tool's input schema, then call_tool to run it.",
			inputSchema: z.strictObject({
				query: z
					.string()
					.trim()
					.min(1)
					.max(MAX_QUERY_LENGTH)
					.describe(
						"Keywords to look for, such as 'list configs' or 'rate limit'",
					),
				limit: z
					.number()
					.int()
					.min(1)
					.max(MAX_SEARCH_LIMIT)
					.default(DEFAULT_SEARCH_LIMIT)
					.describe(`Maximum tools to return (1-${MAX_SEARCH_LIMIT})`),
			}),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ query, limit }) => jsonResult(searchTools(registry, query, limit)),
	);

	server.registerTool(
		"describe_tool",
		{
			title: "Describe a Portkey Admin Tool",
			description:
				"Return one tool's full description, annotations and JSON input schema, the same schema a normal tools/list entry carries. Use this before call_tool so the arguments are right.",
			inputSchema: z.strictObject({
				name: z.string().describe("Exact tool name from search_tools"),
			}),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ name }) => {
			const tool = registry.tools.get(name);
			// tools/list leaves a disabled tool out, so it isn't described either.
			if (!tool || tool.tool.enabled === false) {
				return unknownToolResult(name, registry.redactValues);
			}
			return jsonResult({
				name: tool.name,
				title: tool.title,
				description: tool.description,
				annotations: tool.annotations,
				// tools/list shows an empty object schema for a tool without one.
				inputSchema: registry.inputSchemaJson(name) ?? EMPTY_OBJECT_SCHEMA,
			});
		},
	);

	server.registerTool(
		"call_tool",
		{
			title: "Call a Portkey Admin Tool",
			description: options.readOnly
				? "Run a read tool found with search_tools, passing the arguments its input schema from describe_tool asks for. Returns the tool's own result. Write tools are not available on this server."
				: "Run a tool found with search_tools, passing the arguments its input schema from describe_tool asks for. Returns the tool's own result. Can reach write and destructive tools, so confirm the tool and arguments first.",
			inputSchema: z.strictObject({
				name: z.string().describe("Exact tool name from search_tools"),
				arguments: z
					.record(z.string(), z.unknown())
					.default({})
					.describe("Arguments for the tool, matching its input schema"),
			}),
			annotations: options.readOnly
				? {
						readOnlyHint: true,
						destructiveHint: false,
						idempotentHint: false,
						openWorldHint: true,
					}
				: {
						readOnlyHint: false,
						destructiveHint: true,
						idempotentHint: false,
						openWorldHint: true,
					},
		},
		async ({ name, arguments: args }, ctx) => {
			const tool = registry.tools.get(name);
			if (!tool) {
				return unknownToolResult(name, registry.redactValues);
			}
			const result = await registry.call(tool, args, ctx);
			if (isInputRequiredResult(result)) {
				return result;
			}
			// The last step of the SDK's tools/call handler. It goes through this
			// server's codec, the one the connection negotiated, so a non-object
			// structuredContent is wrapped or given its text fallback exactly as a
			// direct call would be, using the tool's own advertised output schema.
			return server.server.projectCallToolResult(
				result,
				tool.tool.outputSchemaJson,
			);
		},
	);
}
