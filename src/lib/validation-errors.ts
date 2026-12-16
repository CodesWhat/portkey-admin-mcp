/**
 * The MCP SDK validates a tool's input and output in its tools/call handler,
 * outside the callback registerAllTools wraps. Its error text therefore skipped
 * the request scrubber and the result size cap: an argument name or value
 * holding the caller's key came back verbatim, and a large list of invalid
 * rows gave one issue per missing field per row. These guards wrap the two
 * validators on a server so their errors are scrubbed and bounded before the
 * SDK turns them into a tool error.
 */
import { McpServer, ProtocolError } from "@modelcontextprotocol/server";
import { redactStringValues } from "./redact-values.js";

export const MAX_VALIDATION_ISSUES = 20;
export const MAX_VALIDATION_ERROR_CHARS = 2000;

interface StandardIssue {
	message: string;
	path?: ReadonlyArray<PropertyKey | { key: PropertyKey }>;
}

interface StandardSchemaLike {
	"~standard": {
		validate(value: unknown): unknown;
	};
}

type ValidatorName = "validateToolInput" | "validateToolOutput";

interface ValidatingServer {
	validateToolInput?: (
		tool: unknown,
		args: unknown,
		toolName: string,
	) => Promise<unknown>;
	validateToolOutput?: (
		tool: unknown,
		result: unknown,
		toolName: string,
	) => Promise<void>;
}

/** Same text the SDK gives one issue, so a short error reads as it always did. */
function formatIssue(issue: StandardIssue): string {
	if (!issue.path?.length) return issue.message;
	const path = issue.path
		.map((part) => String(typeof part === "object" ? part.key : part))
		.join(".");
	return `${path}: ${issue.message}`;
}

function isStandardSchema(value: unknown): value is StandardSchemaLike {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as StandardSchemaLike)["~standard"]?.validate === "function"
	);
}

/** The issues a schema reports for a value, or none if it can't be re-run. */
async function issuesOf(
	schema: unknown,
	value: unknown,
): Promise<readonly StandardIssue[]> {
	if (!isStandardSchema(schema)) return [];
	try {
		const result = (await schema["~standard"].validate(value)) as {
			issues?: readonly StandardIssue[];
		};
		return result.issues ?? [];
	} catch {
		return [];
	}
}

function clip(text: string): string {
	if (text.length <= MAX_VALIDATION_ERROR_CHARS) return text;
	let end = MAX_VALIDATION_ERROR_CHARS;
	const last = text.charCodeAt(end - 1);
	// Don't leave half of a surrogate pair at the cut.
	if (last >= 0xd800 && last <= 0xdbff) end -= 1;
	return `${text.slice(0, end)}...`;
}

/**
 * The message with its issue list capped, scrubbed of the given values, and
 * clipped. The scrub comes first so a key that straddles the clip is removed
 * whole instead of cut.
 */
async function boundMessage(
	message: string,
	schema: unknown,
	value: unknown,
	toolName: string,
	redactValues: readonly string[],
): Promise<string> {
	let bounded = message;
	const marker = `tool ${toolName}: `;
	const at = message.indexOf(marker);
	if (at >= 0 && /^(?:Input|Output) validation error:/.test(message)) {
		const issues = await issuesOf(schema, value);
		if (issues.length > MAX_VALIDATION_ISSUES) {
			const shown = issues
				.slice(0, MAX_VALIDATION_ISSUES)
				.map(formatIssue)
				.join(", ");
			bounded = `${message.slice(0, at + marker.length)}${shown}, +${issues.length - MAX_VALIDATION_ISSUES} more`;
		}
	}
	return clip(redactStringValues(bounded, redactValues));
}

const guarded = new WeakSet<object>();

/**
 * The server the SDK's tools/call handler runs against. Callers hand
 * registerAllTools a view made with Object.create(server), and an assignment
 * on a view would never be seen by the handler, so walk back to the instance.
 */
function rootServer(server: McpServer): McpServer {
	let root = server;
	while (Object.getPrototypeOf(root) instanceof McpServer) {
		root = Object.getPrototypeOf(root) as McpServer;
	}
	return root;
}

/**
 * Wrap `validateToolInput` and `validateToolOutput` on a server so the errors
 * they throw are scrubbed and bounded. A server without the methods, such as
 * a recording stub that isn't an McpServer, is left alone. A real McpServer
 * that lacks either method throws, because the SDK moved the hooks and the
 * errors would otherwise go out unscrubbed and unbounded without a sound.
 *
 * Wrapping happens once per server, and the first call's `redactValues` are
 * the ones used. That holds because a server never serves two caller keys:
 * HTTP mode builds a new server for every request with that request's key
 * (src/lib/http-app.ts:552-555, createMcpHandler's factory), and stdio has the
 * one operator key (src/index.ts:28). Discover mode's registry server is built
 * inside the same createMcpServer call, with the same values.
 */
export function guardValidationErrors(
	view: McpServer,
	redactValues: readonly string[] = [],
): void {
	const server = rootServer(view);
	if (!(server instanceof McpServer)) return;
	const target = server as unknown as ValidatingServer;
	for (const name of ["validateToolInput", "validateToolOutput"] as const) {
		if (typeof target[name] !== "function") {
			throw new Error(
				`The MCP SDK's McpServer has no ${name} method. Error scrubbing and bounding for tool validation hooks into it, so this SDK version needs src/lib/validation-errors.ts updated before it can be used.`,
			);
		}
	}
	if (guarded.has(server)) return;
	guarded.add(server);

	const wrap = (
		name: ValidatorName,
		schemaKey: "inputSchema" | "outputSchema",
	) => {
		const original = target[name];
		if (typeof original !== "function") return;
		target[name] = (async (
			tool: unknown,
			subject: unknown,
			toolName: string,
		) => {
			try {
				return await Reflect.apply(original, server, [tool, subject, toolName]);
			} catch (error) {
				if (!(error instanceof ProtocolError)) throw error;
				const schema = (tool as Record<string, unknown>)[schemaKey];
				const value =
					name === "validateToolInput"
						? ((subject as unknown) ?? {})
						: (subject as { structuredContent?: unknown } | undefined)
								?.structuredContent;
				throw new ProtocolError(
					error.code,
					await boundMessage(
						error.message,
						schema,
						value,
						toolName,
						redactValues,
					),
					error.data,
				);
			}
		}) as never;
	};
	wrap("validateToolInput", "inputSchema");
	wrap("validateToolOutput", "outputSchema");
}
