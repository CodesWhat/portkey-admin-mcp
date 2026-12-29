import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	assertNoRedactedMarkers,
	redactLogHeaders,
} from "../lib/credential-redaction.js";
import { omitLogBodies } from "../lib/log-bodies.js";
import { numberInput, optionalNumberInput } from "../lib/schemas.js";
import type { PortkeyService } from "../services/index.js";
import {
	type InsertLogEntry,
	insertLogSecrets,
	type LogExportField,
} from "../services/logging.service.js";
import { CREATE_MARKER_HINT, jsonResult, scrubWriteErrors } from "./utils.js";

// Schema for log export fields enum
const LOG_EXPORT_FIELDS = [
	"id",
	"trace_id",
	"created_at",
	"request",
	"response",
	"is_success",
	"ai_org",
	"ai_model",
	"req_units",
	"res_units",
	"total_units",
	"request_url",
	"cost",
	"cost_currency",
	"response_time",
	"response_status_code",
	"mode",
	"config",
	"prompt_slug",
	"metadata",
	"api_key_id",
] as const satisfies readonly LogExportField[];
const logExportFieldSchema = z.enum(LOG_EXPORT_FIELDS);
const REQUESTED_FIELDS_DESCRIPTION = `Fields to include in export: ${LOG_EXPORT_FIELDS.join(", ")}`;

const getLogShape = {
	log_id: z.string().describe("Gateway log ID to retrieve"),
	path_format: z
		.enum(["v1", "v2"])
		.optional()
		.describe("Log storage path format; defaults to v1"),
	created_at: z.iso
		.datetime({ offset: true })
		.optional()
		.describe("Log creation timestamp in ISO 8601 format; required for v2"),
	type: z
		.enum(["hooks"])
		.optional()
		.describe("Set to hooks when retrieving a hook execution log"),
	include_bodies: z
		.boolean()
		.optional()
		.default(true)
		.describe(
			"Include the request and response bodies (default true). Set false to replace each body with { omitted: true, bytes } so a large log fits the tool result limit; headers, metrics and every other field stay intact.",
		),
};

// Registered as the raw shape so the cross-field rule runs inside the handler,
// where wrapToolCallback can turn the ZodError into the same message shape every
// other tool returns. Registering the refined schema instead hands validation to
// the SDK, which answers with an unenveloped "MCP error -32602" string.
const getLogSchema = z.object(getLogShape).superRefine((input, context) => {
	if (input.path_format === "v2" && input.created_at === undefined) {
		context.addIssue({
			code: "custom",
			path: ["created_at"],
			message: "created_at is required when path_format is v2",
		});
	}
});

const logExportFilterShape = {
	total_units_min: optionalNumberInput(z.number().int().optional()).describe(
		"Minimum total units (tokens) filter",
	),
	total_units_max: optionalNumberInput(z.number().int().optional()).describe(
		"Maximum total units (tokens) filter",
	),
	cost_min: optionalNumberInput(z.number().optional()).describe(
		"Minimum cost filter",
	),
	cost_max: optionalNumberInput(z.number().optional()).describe(
		"Maximum cost filter",
	),
	ai_model: z
		.union([z.string(), z.array(z.string())])
		.optional()
		.describe("Filter by AI model name"),
	prompt_token_min: optionalNumberInput(z.number().int().optional()).describe(
		"Minimum prompt token count",
	),
	prompt_token_max: optionalNumberInput(z.number().int().optional()).describe(
		"Maximum prompt token count",
	),
	completion_token_min: optionalNumberInput(
		z.number().int().optional(),
	).describe("Minimum completion token count"),
	completion_token_max: optionalNumberInput(
		z.number().int().optional(),
	).describe("Maximum completion token count"),
	status_code: z
		.string()
		.optional()
		.describe("Filter by response status code (string)"),
	metadata: z
		.record(z.string(), z.unknown())
		.optional()
		.describe("Filter by metadata key-value pairs"),
	ai_org_model: z
		.string()
		.optional()
		.describe(
			"Filter by provider and model, e.g. 'openai__gpt-3.5-turbo, anthropic__claude-2.1'",
		),
	weighted_feedback_min: optionalNumberInput(z.number().optional()).describe(
		"Minimum weighted feedback score",
	),
	weighted_feedback_max: optionalNumberInput(z.number().optional()).describe(
		"Maximum weighted feedback score",
	),
	virtual_keys: z.string().optional().describe("Filter by virtual key(s)"),
	trace_id: z.string().optional().describe("Filter by trace ID"),
	configs: z.string().optional().describe("Filter by config(s)"),
	workspace_slug: z.string().optional().describe("Filter by workspace slug"),
	prompt_slug: z.string().optional().describe("Filter by prompt slug"),
	page_size: optionalNumberInput(z.number().int().optional()).describe(
		"Page size for the export (max: 50000, default: 50000)",
	),
	current_page: optionalNumberInput(z.number().int().optional()).describe(
		"Page of results to export (starts at 0)",
	),
} as const;

const LOG_EXPORT_FILTER_KEYS = Object.keys(logExportFilterShape);

function pickLogExportFilters(
	params: Record<string, unknown>,
	timeKeys: Record<string, string>,
): Record<string, unknown> {
	const filters: Record<string, unknown> = {};
	for (const [paramName, filterName] of Object.entries(timeKeys)) {
		if (params[paramName] !== undefined) {
			filters[filterName] = params[paramName];
		}
	}
	for (const key of LOG_EXPORT_FILTER_KEYS) {
		if (params[key] !== undefined) {
			filters[key] = params[key];
		}
	}
	return filters;
}

const INSERT_LOG_DEFAULTS = {
	request_method: "post",
	response_status: 200,
	streaming_mode: false,
} as const;

// One log's fields, at the top level or as an item of entries.
const insertLogShape = {
	request_url: z.string().optional().describe("The endpoint URL being called"),
	request_provider: z
		.string()
		.optional()
		.describe("AI provider name (e.g., 'openai', 'anthropic')"),
	request_method: z
		.string()
		.optional()
		.default(INSERT_LOG_DEFAULTS.request_method)
		.describe("HTTP method used (defaults to 'post')"),
	request_headers: z
		.record(z.string(), z.string())
		.optional()
		.describe("Request headers as key-value pairs"),
	request_body: z
		.record(z.string(), z.unknown())
		.optional()
		.describe("Request payload/body"),
	// The default sits inside: tools/list drops one outside a preprocess.
	response_status: numberInput(
		z.number().optional().default(INSERT_LOG_DEFAULTS.response_status),
	).describe("HTTP response status code (defaults to 200)"),
	response_headers: z
		.record(z.string(), z.string())
		.optional()
		.describe("Response headers as key-value pairs"),
	response_body: z
		.record(z.string(), z.unknown())
		.optional()
		.describe("Response payload/body"),
	response_time: numberInput(z.number())
		.optional()
		.describe("Response latency in milliseconds"),
	streaming_mode: z
		.boolean()
		.optional()
		.default(INSERT_LOG_DEFAULTS.streaming_mode)
		.describe("Whether the response was streamed"),
	metadata_organization: z
		.string()
		.optional()
		.describe("Organization identifier for the log"),
	metadata_user: z.string().optional().describe("User identifier for the log"),
	metadata_trace_id: z
		.string()
		.optional()
		.describe("Trace ID for distributed tracing"),
	metadata_span_id: z.string().optional().describe("Span ID for tracing"),
	metadata_span_name: z.string().optional().describe("Span name for tracing"),
	metadata_parent_span_id: z
		.string()
		.optional()
		.describe("Parent span ID for tracing"),
	metadata_custom: z
		.record(z.string(), z.unknown())
		.optional()
		.describe("Additional custom metadata key-value pairs"),
} as const;

type InsertLogParams = z.infer<z.ZodObject<typeof insertLogShape>>;

function toLogEntry(params: InsertLogParams): InsertLogEntry {
	return {
		request: {
			url: params.request_url,
			provider: params.request_provider,
			method: params.request_method,
			headers: params.request_headers,
			body: params.request_body,
		},
		response: {
			status: params.response_status,
			headers: params.response_headers,
			body: params.response_body,
			response_time: params.response_time,
			streamingMode: params.streaming_mode,
		},
		metadata: {
			organization: params.metadata_organization,
			user: params.metadata_user,
			traceId: params.metadata_trace_id,
			spanId: params.metadata_span_id,
			spanName: params.metadata_span_name,
			parentSpanId: params.metadata_parent_span_id,
			...params.metadata_custom,
		},
	};
}

// The defaulted fields are filled in when omitted, so they count as given only
// when they differ from the default.
function assertNoTopLevelLogFields(params: InsertLogParams): void {
	const defaults: Record<string, unknown> = INSERT_LOG_DEFAULTS;
	const given = Object.keys(insertLogShape).filter((key) => {
		const value = params[key as keyof InsertLogParams];
		return value !== undefined && value !== defaults[key];
	});
	if (given.length > 0) {
		throw new Error(
			`Pass entries or the single-log fields, not both. Move ${given.join(", ")} into entries. Nothing was inserted.`,
		);
	}
}

export const LOGGING_TOOL_SCHEMAS = {
	getLogExportFieldRestrictions: {
		workspace_id: z
			.string()
			.describe("Workspace ID whose export field restrictions should be read"),
	},
	insertLog: {
		...insertLogShape,
		entries: z
			.array(z.strictObject(insertLogShape))
			.min(1)
			.optional()
			.describe(
				"Several logs to insert in one call, each taking the same fields as a single log. Don't set those fields at the top level too.",
			),
	},
	createLogExport: {
		workspace_id: z.string().optional().describe("Workspace ID for the export"),
		description: z
			.string()
			.optional()
			.describe("Human-readable description for the export job"),
		time_min: z
			.string()
			.describe(
				"Minimum time filter in date format (e.g., '2024-01-01' or ISO 8601)",
			),
		time_max: z
			.string()
			.describe(
				"Maximum time filter in date format (e.g., '2024-01-31' or ISO 8601)",
			),
		...logExportFilterShape,
		requested_fields: z
			.array(logExportFieldSchema)
			.describe(REQUESTED_FIELDS_DESCRIPTION),
	},
	listLogExports: {
		workspace_id: z
			.string()
			.describe("Workspace ID to list exports for (required)"),
	},
	getLogExport: {
		export_id: z.string().describe("The unique ID of the log export"),
	},
	startLogExport: {
		export_id: z.string().describe("The unique ID of the log export to start"),
	},
	cancelLogExport: {
		export_id: z.string().describe("The unique ID of the log export to cancel"),
	},
	deleteLogExport: {
		export_id: z.string().describe("The unique ID of the log export to delete"),
	},
	downloadLogExport: {
		export_id: z
			.string()
			.describe("The unique ID of the log export to download"),
	},
	updateLogExport: {
		export_id: z.string().describe("The unique ID of the log export to update"),
		workspace_id: z.string().optional().describe("Workspace ID for the export"),
		time_of_generation_min: z
			.string()
			.optional()
			.describe(
				"Minimum time filter in date format (e.g., '2024-07-01' or ISO 8601)",
			),
		time_of_generation_max: z
			.string()
			.optional()
			.describe(
				"Maximum time filter in date format (e.g., '2024-07-25' or ISO 8601)",
			),
		...logExportFilterShape,
		requested_fields: z
			.array(logExportFieldSchema)
			.optional()
			.describe(REQUESTED_FIELDS_DESCRIPTION),
	},
} as const;

export function registerLoggingTools(
	server: McpServer,
	service: PortkeyService,
): void {
	server.registerTool(
		"get_log",
		{
			description:
				"Get one gateway request log by ID, including its request, response, usage, cost, and metadata payload when available. For path_format v2, also provide the log's created_at timestamp. A log with very large bodies can exceed the tool result limit; set include_bodies to false to replace the request and response bodies with { omitted: true, bytes } markers. Values of credential-named headers (Authorization, Cookie, x-api-key, x-portkey-api-key and similar) are returned as [REDACTED], as is a comma-joined x-portkey-config header that holds an inline config, and the user:password part and credential query values of a URL are masked in url, path, href and host fields and in header values; the rest of the headers and the bodies are unchanged.",
			inputSchema: getLogShape,
			annotations: {
				title: "Get Gateway Log",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (rawParams) => {
			const params = getLogSchema.parse(rawParams);
			const result = await service.logging.getLog(params.log_id, {
				path_format: params.path_format,
				created_at: params.created_at,
				type: params.type,
			});
			return jsonResult(
				redactLogHeaders(
					params.include_bodies ? result : omitLogBodies(result),
				),
			);
		},
	);

	server.registerTool(
		"get_log_export_field_restrictions",
		{
			description:
				"Get the organisation-managed fields that a workspace is restricted from including in log exports. Use before create_log_export or update_log_export to avoid requesting disallowed fields. Requires an API key with logs.export scope; completion-log fields may additionally require completion scope.",
			inputSchema: LOGGING_TOOL_SCHEMAS.getLogExportFieldRestrictions,
			annotations: {
				title: "Get Log Export Field Restrictions",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (params) => {
			const result = await service.logging.getLogExportFieldRestrictions({
				workspace_id: params.workspace_id,
			});
			return jsonResult(result);
		},
	);

	// Insert log tool
	server.registerTool(
		"insert_log",
		{
			description:
				"Insert log records for requests that bypassed the gateway. This writes request, response, and trace metadata into Portkey immediately, and the call will fail if request_provider does not match a configured integration. Use the span fields to stitch trace hierarchies together, and entries to insert several logs in one call.",
			inputSchema: LOGGING_TOOL_SCHEMAS.insertLog,
		},
		async (params) => {
			const { entries, ...single } = params;
			if (entries) assertNoTopLevelLogFields(single);
			const body = entries ? entries.map(toLogEntry) : toLogEntry(single);

			const result = await scrubWriteErrors(insertLogSecrets(body), () =>
				service.logging.insertLog(body),
			);

			const noun = entries ? "log entries" : "log entry";
			return jsonResult({
				message:
					result.success === false
						? `Portkey reported that inserting the ${noun} failed${result.message ? `: ${result.message}` : ""}`
						: `Successfully inserted ${noun}`,
				success: result.success,
				...(entries ? { submitted: entries.length } : {}),
			});
		},
	);

	// Create log export tool
	server.registerTool(
		"create_log_export",
		{
			description:
				"Create a log export definition with filters and requested fields. This only sets up the export and does not start processing; call start_log_export next, then use get_log_export or download_log_export to inspect or retrieve the finished result.",
			inputSchema: LOGGING_TOOL_SCHEMAS.createLogExport,
		},
		async (params) => {
			const { metadata } = params;
			// Audit logs mask credential-named metadata keys.
			assertNoRedactedMarkers({ metadata }, CREATE_MARKER_HINT);
			const result = await scrubWriteErrors({ metadata }, () =>
				service.logging.createLogExport({
					workspace_id: params.workspace_id,
					description: params.description,
					filters: pickLogExportFilters(params, {
						time_min: "time_of_generation_min",
						time_max: "time_of_generation_max",
					}),
					requested_data: params.requested_fields,
				}),
			);

			return jsonResult({
				message: "Successfully created log export",
				id: result.id,
				total: result.total,
				object: result.object,
			});
		},
	);

	// List log exports tool
	server.registerTool(
		"list_log_exports",
		{
			description:
				"List log export jobs in a workspace with status, filters, and timestamps. Use this to find an export_id before calling get_log_export, start_log_export, cancel_log_export, or download_log_export.",
			inputSchema: LOGGING_TOOL_SCHEMAS.listLogExports,
		},
		async (params) => {
			const result = await service.logging.listLogExports({
				workspace_id: params.workspace_id,
			});

			return jsonResult({
				total: result.total,
				exports: result.data.map((exp) => ({
					id: exp.id,
					status: exp.status,
					description: exp.description,
					filters: exp.filters,
					requested_data: exp.requested_data,
					workspace_id: exp.workspace_id,
					created_at: exp.created_at,
					last_updated_at: exp.last_updated_at,
					created_by: exp.created_by,
				})),
			});
		},
	);

	// Get log export tool
	server.registerTool(
		"get_log_export",
		{
			description:
				"Fetch one log export job by export_id and return its status, filters, requested fields, and file metadata. Use this when you already know the target; use list_log_exports for a workspace-wide overview.",
			inputSchema: LOGGING_TOOL_SCHEMAS.getLogExport,
		},
		async (params) => {
			const result = await service.logging.getLogExport(params.export_id);

			return jsonResult({
				id: result.id,
				status: result.status,
				description: result.description,
				filters: result.filters,
				requested_data: result.requested_data,
				organisation_id: result.organisation_id,
				workspace_id: result.workspace_id,
				created_at: result.created_at,
				last_updated_at: result.last_updated_at,
				created_by: result.created_by,
			});
		},
	);

	// Start log export tool
	server.registerTool(
		"start_log_export",
		{
			description:
				"Start processing a previously created log export job. This is asynchronous, only queues the export, and does not return rows or a download file; use get_log_export to poll progress and download_log_export after the job completes.",
			inputSchema: LOGGING_TOOL_SCHEMAS.startLogExport,
		},
		async (params) => {
			const result = await service.logging.startLogExport(params.export_id);

			return jsonResult({
				message: result.message,
				export_id: params.export_id,
				status: "started",
			});
		},
	);

	// Cancel log export tool
	server.registerTool(
		"cancel_log_export",
		{
			description:
				"Cancel a pending or running log export job, unlike start_log_export which queues one or delete_integration which removes the source. This permanently stops that export, takes effect immediately, and does not roll back already-processed rows; call create_log_export and start_log_export again to retry.",
			inputSchema: LOGGING_TOOL_SCHEMAS.cancelLogExport,
		},
		async (params) => {
			const result = await service.logging.cancelLogExport(params.export_id);

			return jsonResult({
				message: result.message,
				export_id: params.export_id,
				status: "cancelled",
			});
		},
	);

	// Delete log export tool
	server.registerTool(
		"delete_log_export",
		{
			description:
				"Delete a completed, cancelled or draft log export. Portkey archives it, so it can't be seen again in list_log_exports or get_log_export. An in-progress export must be stopped with cancel_log_export first.",
			inputSchema: LOGGING_TOOL_SCHEMAS.deleteLogExport,
		},
		async (params) => {
			await service.logging.deleteLogExport(params.export_id);

			return jsonResult({
				message: "Successfully deleted log export",
				export_id: params.export_id,
				success: true,
			});
		},
	);

	// Download log export tool
	server.registerTool(
		"download_log_export",
		{
			description:
				"Get a signed URL for downloading a completed log export. The export must already be finished; use get_log_export to confirm readiness and start_log_export if it has not run yet.",
			inputSchema: LOGGING_TOOL_SCHEMAS.downloadLogExport,
		},
		async (params) => {
			const result = await service.logging.downloadLogExport(params.export_id);

			return jsonResult({
				message: "Download URL generated successfully",
				export_id: params.export_id,
				signed_url: result.signed_url,
			});
		},
	);

	// Update log export tool
	server.registerTool(
		"update_log_export",
		{
			description:
				"Update an existing log export configuration before or between export runs. You can change workspace_id, requested_fields and any of the filters create_log_export accepts, except the time range is set with time_of_generation_min and time_of_generation_max here rather than create_log_export's time_min and time_max. Use get_log_export to review the current job and start_log_export after the definition is ready.",
			inputSchema: LOGGING_TOOL_SCHEMAS.updateLogExport,
		},
		async (params) => {
			const { metadata } = params;
			// Audit logs mask credential-named metadata keys, so a replayed body
			// would overwrite the stored filter.
			assertNoRedactedMarkers({ metadata });
			const updateData: {
				filters?: Record<string, unknown>;
				workspace_id?: string;
				requested_data?: LogExportField[];
			} = {};

			const filters = pickLogExportFilters(params, {
				time_of_generation_min: "time_of_generation_min",
				time_of_generation_max: "time_of_generation_max",
			});
			if (Object.keys(filters).length > 0) {
				updateData.filters = filters;
			}

			if (params.workspace_id) {
				updateData.workspace_id = params.workspace_id;
			}

			if (params.requested_fields) {
				updateData.requested_data = params.requested_fields;
			}

			if (Object.keys(updateData).length === 0) {
				throw new Error(
					"Provide at least one field to update: workspace_id, requested_fields or a filter. A blank number filter counts as not set",
				);
			}

			const result = await scrubWriteErrors({ metadata }, () =>
				service.logging.updateLogExport(params.export_id, updateData),
			);

			return jsonResult({
				message: "Successfully updated log export",
				id: result.id,
				total: result.total,
				object: result.object,
			});
		},
	);
}
