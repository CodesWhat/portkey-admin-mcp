import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	assertNoRedactedMarkers,
	diffRedactedForResult,
	redactCredentials,
} from "../lib/credential-redaction.js";
import {
	CurrentPageSchema,
	numberInput,
	PageSizeSchema,
	PathIdSchema,
} from "../lib/schemas.js";
import { redactGuardrailChecks } from "../lib/secret-shapes.js";
import {
	type GuardrailMcpServerMappingConfig,
	guardrailSecrets,
	type UpdateGuardrailRequest,
} from "../services/guardrails.service.js";
import type { PortkeyService } from "../services/index.js";
import { jsonResult, scrubWriteErrors } from "./utils.js";

// Zod schemas for guardrail check parameters. `checks` is sent whole, so an
// entry is loose: a stripped field would be removed from the stored check.
const guardrailCheckSchema = z.looseObject({
	id: z
		.string()
		.describe("Check identifier (e.g., 'default.jwt', 'default.pii')"),
	name: z.string().optional().describe("Display name for the check"),
	is_enabled: z.boolean().optional().describe("Whether the check is enabled"),
	parameters: z
		.record(z.string(), z.unknown())
		.optional()
		.describe(
			"Check-specific configuration. Supported examples include requestParametersCheck and parameters.forwardHeaders; forwarded headers can expose sensitive values, so allow only the minimum required names.",
		),
});

// `actions` is stored as sent, so these objects are loose: a field this server
// doesn't list has to survive a read then write back, and so do stored nulls.
const guardrailFeedbackFields = {
	value: numberInput(z.number())
		.nullable()
		.optional()
		.describe("Feedback value"),
	weight: numberInput(z.number())
		.nullable()
		.optional()
		.describe("Feedback weight"),
	metadata: z
		.union([z.string(), z.record(z.string(), z.unknown())])
		.nullable()
		.optional()
		.describe("Additional metadata"),
};

const guardrailFeedbackSchema = z.looseObject({
	feedback: z
		.looseObject(guardrailFeedbackFields)
		.nullable()
		.optional()
		.describe("Feedback to record for this outcome"),
	...guardrailFeedbackFields,
});

const guardrailActionSchema = z.looseObject({
	deny: z
		.boolean()
		.optional()
		.describe("Whether to deny the request on check failure"),
	async: z
		.boolean()
		.optional()
		.describe("Whether to run checks asynchronously"),
	sequential: z
		.boolean()
		.optional()
		.describe("Whether to run checks one after another"),
	on_success: guardrailFeedbackSchema
		.nullable()
		.optional()
		.describe("Feedback configuration for successful checks"),
	on_fail: guardrailFeedbackSchema
		.nullable()
		.optional()
		.describe("Feedback configuration for failed checks"),
	on_fail_action: z
		.string()
		.optional()
		.describe("Simple action on failure (e.g., 'block')"),
	message: z
		.string()
		.optional()
		.describe("Message to return when guardrail triggers"),
});

const workspaceGuardrailExclusionSchema = z.object({
	workspace_id: z
		.string()
		.describe("Workspace ID whose exclusion state changes"),
	excluded: z
		.boolean()
		.describe("True to exclude this workspace; false to restore enforcement"),
});

const guardrailTargetSchema = z.enum(["llm", "mcp_tools"]);
const guardrailMcpServerMappingConfigShape = {
	run_on: z
		.array(z.enum(["input", "output"]))
		.min(1)
		.default(["input", "output"])
		.describe("Guardrail phases to run for this MCP server"),
	mcp_integration_capability_ids: z
		.array(z.string().uuid())
		.nullable()
		.optional()
		.describe("MCP integration capability UUIDs covered by this mapping"),
	capability_ids: z
		.array(z.string().uuid())
		.nullable()
		.optional()
		.describe(
			"Alias for mcp_integration_capability_ids, the name reads return",
		),
} as const;
// Loose so that an unknown key reaches the handler, which refuses it by name.
// Stripping it could drop the capability list and widen the mapping.
const guardrailMcpServerMappingConfigSchema = z.looseObject(
	guardrailMcpServerMappingConfigShape,
);

// What a mapping read returns that a write doesn't take.
const GUARDRAIL_MCP_MAPPING_READ_ONLY_KEYS: ReadonlySet<string> = new Set([
	"id",
	"guardrail_id",
	"mcp_server_id",
	"created_at",
	"last_updated_at",
	"updated_at",
]);

function buildGuardrailMcpServerMapping(
	entry: z.infer<typeof guardrailMcpServerMappingConfigSchema>,
): GuardrailMcpServerMappingConfig {
	const { run_on, mcp_integration_capability_ids, capability_ids, ...rest } =
		entry;
	const unknown = Object.keys(rest).filter(
		(key) => !GUARDRAIL_MCP_MAPPING_READ_ONLY_KEYS.has(key),
	);
	if (unknown.length > 0) {
		throw new Error(
			`Unknown key in MCP-server mapping: ${unknown.join(", ")}. A mapping takes run_on and mcp_integration_capability_ids (or capability_ids).`,
		);
	}
	const sorted = (ids: string[]): string => JSON.stringify([...ids].sort());
	// A null list is one that was left out.
	if (
		mcp_integration_capability_ids &&
		capability_ids &&
		sorted(mcp_integration_capability_ids) !== sorted(capability_ids)
	) {
		throw new Error(
			"capability_ids and mcp_integration_capability_ids differ. Send one of them.",
		);
	}
	const ids = mcp_integration_capability_ids ?? capability_ids ?? undefined;
	return {
		run_on,
		...(ids === undefined ? {} : { mcp_integration_capability_ids: ids }),
	};
}

const GUARDRAILS_TOOL_SCHEMAS = {
	getOrganisationDefaults: {},
	listGuardrails: {
		workspace_id: z
			.string()
			.optional()
			.describe("Filter guardrails by workspace ID"),
		organisation_id: z
			.string()
			.optional()
			.describe("Filter guardrails by organization ID"),
		page_size: PageSizeSchema.describe(
			"Number of items per page (1-100, default: 100)",
		),
		current_page: CurrentPageSchema,
	},
	getGuardrail: {
		guardrail_id: PathIdSchema.describe(
			"The guardrail UUID or slug (with guard_ prefix) to retrieve",
		),
	},
	createGuardrail: {
		name: z.string().describe("Name of the guardrail"),
		target: guardrailTargetSchema
			.optional()
			.describe("LLM traffic by default, or MCP tool calls"),
		checks: z
			.array(guardrailCheckSchema)
			.min(1)
			.optional()
			.describe(
				"Checks to apply; at least one entry. Required when target is llm.",
			),
		actions: guardrailActionSchema
			.optional()
			.describe("Actions to take when guardrail checks pass or fail"),
		workspace_id: z
			.string()
			.optional()
			.describe("Workspace ID to create the guardrail in"),
		organisation_id: z
			.string()
			.optional()
			.describe("Organisation ID (required if workspace_id not provided)"),
	},
	updateGuardrail: {
		guardrail_id: PathIdSchema.describe("The guardrail UUID or slug to update"),
		name: z.string().optional().describe("New name for the guardrail"),
		checks: z
			.array(guardrailCheckSchema)
			.min(1)
			.optional()
			.describe("Updated array of checks to apply"),
		actions: guardrailActionSchema
			.optional()
			.describe("Updated actions configuration"),
		dry_run: z
			.boolean()
			.optional()
			.describe(
				"When true, return the request body and a diff against the current guardrail without updating",
			),
	},
	deleteGuardrail: {
		guardrail_id: PathIdSchema.describe("The guardrail UUID or slug to delete"),
	},
	updateOrganisationDefaults: {
		input_guardrails: z
			.array(z.string())
			.optional()
			.describe("Ordered guardrail IDs or slugs to enforce on model input"),
		output_guardrails: z
			.array(z.string())
			.optional()
			.describe("Ordered guardrail IDs or slugs to enforce on model output"),
	},
	listWorkspaceExclusions: {
		organisation_id: z
			.string()
			.describe("Organisation ID whose workspace exclusions should be listed"),
	},
	updateWorkspaceExclusions: {
		organisation_id: z
			.string()
			.describe("Organisation ID whose workspace exclusions should be updated"),
		workspaces: z
			.array(workspaceGuardrailExclusionSchema)
			.min(1)
			.describe("Workspace exclusion states to apply"),
		override_existing: z
			.boolean()
			.optional()
			.describe("Replace existing exclusion states instead of merging changes"),
	},
	listGuardrailMcpServerMappings: {
		guardrail_id: PathIdSchema.describe("Guardrail UUID or slug"),
	},
	replaceGuardrailMcpServerMappings: {
		guardrail_id: PathIdSchema.describe("Guardrail UUID or slug"),
		mcp_servers: z
			.record(z.string().uuid(), guardrailMcpServerMappingConfigSchema)
			.describe(
				"Complete MCP-server mapping set keyed by server UUID; an empty object clears every mapping",
			),
	},
	upsertGuardrailMcpServerMapping: {
		guardrail_id: PathIdSchema.describe("Guardrail UUID or slug"),
		mcp_server_id: z.string().uuid().describe("MCP server UUID"),
		...guardrailMcpServerMappingConfigShape,
	},
} as const;

const createGuardrailSchema = z
	.object(GUARDRAILS_TOOL_SCHEMAS.createGuardrail)
	.superRefine((value, context) => {
		if (
			(value.target ?? "llm") === "llm" &&
			(!value.checks || !value.actions)
		) {
			context.addIssue({
				code: "custom",
				path: [],
				message: "checks and actions are required when target is llm",
			});
		}
	});

// The one place update_guardrail's PUT body is built, so a dry run and the
// real call can't drift. Only defined fields are sent.
function buildUpdateGuardrailBody(params: {
	name?: string;
	checks?: z.infer<typeof guardrailCheckSchema>[];
	actions?: z.infer<typeof guardrailActionSchema>;
}): UpdateGuardrailRequest {
	const body: UpdateGuardrailRequest = {};
	if (params.name !== undefined) body.name = params.name;
	if (params.checks !== undefined) body.checks = params.checks;
	if (params.actions !== undefined) body.actions = params.actions;
	return body;
}

/** A guardrail's name, checks and actions as a dry run shows them. */
function redactGuardrail(data: { checks?: unknown }): Record<string, unknown> {
	return {
		...(redactCredentials(data) as Record<string, unknown>),
		checks: redactGuardrailChecks(data.checks),
	};
}

const replaceGuardrailMcpServerMappingsSchema = z.object(
	GUARDRAILS_TOOL_SCHEMAS.replaceGuardrailMcpServerMappings,
);
// Loose for the same reason as a mapping entry, and registered as is so the
// SDK doesn't strip an unknown argument first.
const upsertGuardrailMcpServerMappingSchema = z.looseObject(
	GUARDRAILS_TOOL_SCHEMAS.upsertGuardrailMcpServerMapping,
);

const GET_ORGANISATION_DEFAULTS_ANNOTATIONS = {
	title: "Get Organisation Guardrail Defaults",
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: true,
} as const;

export function registerGuardrailsTools(
	server: McpServer,
	service: PortkeyService,
): void {
	server.registerTool(
		"get_organisation_defaults",
		{
			description:
				"Get the organisation-wide input and output guardrails that workspaces inherit by default. Use this before update_organisation_defaults or when auditing baseline enforcement; it does not include per-workspace exclusions, which are available from the directional exclusion list tools. Requires an organisation service API key with organisation_settings.read scope.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.getOrganisationDefaults,
			annotations: GET_ORGANISATION_DEFAULTS_ANNOTATIONS,
		},
		async () => jsonResult(await service.guardrails.getOrganisationDefaults()),
	);

	server.registerTool(
		"update_organisation_defaults",
		{
			description:
				"Replace the organisation-wide default input and/or output guardrail lists inherited by workspaces. Only supplied directions change, but enforcement updates immediately across non-excluded workspaces; inspect get_organisation_defaults and the directional workspace exclusions first. Repeating the same lists is safe. Requires an organisation service API key with organisation_settings.update scope.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.updateOrganisationDefaults,
			annotations: {
				title: "Update Organisation Guardrail Defaults",
				readOnlyHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (params) =>
			jsonResult(await service.guardrails.updateOrganisationDefaults(params)),
	);

	server.registerTool(
		"list_input_guardrail_workspace_exclusions",
		{
			description:
				"List workspaces excluded from organisation-wide input guardrails for one organisation. Use this to audit exceptions or establish the current state before the matching update tool; it reads input exclusions only and does not return the organisation's default guardrail list. Requires an organisation service API key with organisation_exclusions.list scope.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.listWorkspaceExclusions,
			annotations: {
				title: "List Input Guardrail Workspace Exclusions",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (params) =>
			jsonResult(
				await service.guardrails.listWorkspaceExclusions("input", params),
			),
	);

	server.registerTool(
		"update_input_guardrail_workspace_exclusions",
		{
			description:
				"Set workspace exclusions from organisation-wide input guardrails. Each entry excludes or restores one workspace; override_existing replaces prior states while the default merge behavior preserves unmentioned workspaces. Review the matching list tool first because enforcement changes immediately. Repeating the same states is safe. Requires an organisation service API key with organisation_exclusions.update scope.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.updateWorkspaceExclusions,
			annotations: {
				title: "Update Input Guardrail Workspace Exclusions",
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (params) =>
			jsonResult(
				await service.guardrails.updateWorkspaceExclusions("input", params),
			),
	);

	server.registerTool(
		"list_output_guardrail_workspace_exclusions",
		{
			description:
				"List workspaces excluded from organisation-wide output guardrails for one organisation. Use this to audit exceptions or establish the current state before the matching update tool; it reads output exclusions only and does not return the organisation's default guardrail list. Requires an organisation service API key with organisation_exclusions.list scope.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.listWorkspaceExclusions,
			annotations: {
				title: "List Output Guardrail Workspace Exclusions",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (params) =>
			jsonResult(
				await service.guardrails.listWorkspaceExclusions("output", params),
			),
	);

	server.registerTool(
		"update_output_guardrail_workspace_exclusions",
		{
			description:
				"Set workspace exclusions from organisation-wide output guardrails. Each entry excludes or restores one workspace; override_existing replaces prior states while the default merge behavior preserves unmentioned workspaces. Review the matching list tool first because enforcement changes immediately. Repeating the same states is safe. Requires an organisation service API key with organisation_exclusions.update scope.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.updateWorkspaceExclusions,
			annotations: {
				title: "Update Output Guardrail Workspace Exclusions",
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (params) =>
			jsonResult(
				await service.guardrails.updateWorkspaceExclusions("output", params),
			),
	);

	// List guardrails tool
	server.registerTool(
		"list_guardrails",
		{
			description:
				"List guardrails in the org with id, slug, status, ownership, and optional workspace/org filters. Use this to find IDs and slugs before get_guardrail, update_guardrail, or delete_guardrail.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.listGuardrails,
		},
		async (params) => {
			const result = await service.guardrails.listGuardrails(params);
			return jsonResult({
				total: result.total,
				guardrails: result.data.map((guardrail) => ({
					id: guardrail.id,
					name: guardrail.name,
					slug: guardrail.slug,
					status: guardrail.status,
					workspace_id: guardrail.workspace_id,
					organisation_id: guardrail.organisation_id,
					created_at: guardrail.created_at,
					last_updated_at: guardrail.last_updated_at,
					owner_id: guardrail.owner_id,
					updated_by: guardrail.updated_by,
					target: guardrail.target,
				})),
			});
		},
	);

	// Get guardrail tool
	server.registerTool(
		"get_guardrail",
		{
			description:
				"Fetch one guardrail by id or slug with its full checks and actions; use list_guardrails to discover ids first. Use before update_guardrail or delete_guardrail when you need the exact enforcement policy, and returns the full check and action configuration alongside status and ownership. Credential-like values, including every value under a webhook check's headers, are masked as [REDACTED]; update_guardrail rejects a payload that still contains that marker, so re-supply real values.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.getGuardrail,
		},
		async (params) => {
			const guardrail = await service.guardrails.getGuardrail(
				params.guardrail_id,
			);
			return jsonResult({
				id: guardrail.id,
				name: guardrail.name,
				slug: guardrail.slug,
				status: guardrail.status,
				workspace_id: guardrail.workspace_id,
				organisation_id: guardrail.organisation_id,
				checks: redactGuardrailChecks(guardrail.checks),
				actions: redactCredentials(guardrail.actions),
				created_at: guardrail.created_at,
				last_updated_at: guardrail.last_updated_at,
				owner_id: guardrail.owner_id,
				updated_by: guardrail.updated_by,
				target: guardrail.target,
				mcp_server_mappings: guardrail.mcp_server_mappings,
			});
		},
	);

	// Create guardrail tool
	server.registerTool(
		"create_guardrail",
		{
			description:
				"Create an LLM or MCP-tool guardrail. LLM guardrails require checks and actions; MCP-tool guardrails can be created first and mapped to servers afterward. The new version becomes the policy anchor for downstream use.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.createGuardrail,
		},
		async (rawParams) => {
			const params = createGuardrailSchema.parse(rawParams);
			assertNoRedactedMarkers(params);
			const body = {
				name: params.name,
				...(params.target === undefined ? {} : { target: params.target }),
				checks: params.checks,
				actions: params.actions,
				workspace_id: params.workspace_id,
				organisation_id: params.organisation_id,
			};
			const result = await scrubWriteErrors(guardrailSecrets(body), () =>
				service.guardrails.createGuardrail(body),
			);
			return jsonResult({
				message: `Successfully created guardrail "${params.name}"`,
				id: result.id,
				slug: result.slug,
				version_id: result.version_id,
			});
		},
	);

	server.registerTool(
		"list_guardrail_mcp_servers",
		{
			description:
				"List every MCP-server mapping for one guardrail, including the input/output phases and mapped capability IDs. Requires a guardrail with target mcp_tools. Use this before replace_guardrail_mcp_servers because replacement removes every mapping omitted from its request.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.listGuardrailMcpServerMappings,
			annotations: {
				title: "List Guardrail MCP Servers",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async ({ guardrail_id }) =>
			jsonResult({
				mappings:
					await service.guardrails.listGuardrailMcpServerMappings(guardrail_id),
			}),
	);

	server.registerTool(
		"replace_guardrail_mcp_servers",
		{
			description:
				"Replace the complete MCP-server mapping set for one guardrail with target mcp_tools. Any existing server omitted from mcp_servers is removed, and an empty object clears all mappings. To add or replace one server and keep the rest, use upsert_guardrail_mcp_server. Read list_guardrail_mcp_servers first. Repeating the same map is safe. A mapping with no mcp_integration_capability_ids (capability_ids on reads) covers all tools on its server.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.replaceGuardrailMcpServerMappings,
			annotations: {
				title: "Replace Guardrail MCP Servers",
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (rawParams) => {
			const { guardrail_id, ...data } =
				replaceGuardrailMcpServerMappingsSchema.parse(rawParams);
			const mcp_servers = Object.fromEntries(
				Object.entries(data.mcp_servers).map(([serverId, entry]) => [
					serverId,
					buildGuardrailMcpServerMapping(entry),
				]),
			);
			return jsonResult(
				await service.guardrails.replaceGuardrailMcpServerMappings(
					guardrail_id,
					{ mcp_servers },
				),
			);
		},
	);

	server.registerTool(
		"upsert_guardrail_mcp_server",
		{
			description:
				"Add or replace one MCP-server mapping on a guardrail with target mcp_tools, leaving other servers' mappings unchanged. This replaces that server's whole mapping, so an omitted run_on goes back to both input and output, and omitted mcp_integration_capability_ids (capability_ids on reads) covers all tools on the server. To set the whole list and remove links left out, use replace_guardrail_mcp_servers. Use list_guardrail_mcp_servers to inspect the current set first. Repeating the same mapping is safe.",
			inputSchema: upsertGuardrailMcpServerMappingSchema,
			annotations: {
				title: "Upsert Guardrail MCP Server",
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (rawParams) => {
			const { guardrail_id, mcp_server_id, ...data } =
				upsertGuardrailMcpServerMappingSchema.parse(rawParams);
			return jsonResult(
				await service.guardrails.upsertGuardrailMcpServerMapping(
					guardrail_id,
					mcp_server_id,
					buildGuardrailMcpServerMapping(data),
				),
			);
		},
	);

	// Update guardrail tool
	server.registerTool(
		"update_guardrail",
		{
			description:
				"Update a guardrail's name, checks, or actions, unlike create_guardrail which registers a new one or delete_guardrail which removes it. This creates a new version that takes effect immediately for dependent configs, so review list_guardrails first. Set dry_run to read the guardrail and return the would-be request body, the current state, and a structural list of changes without writing anything; credential-like values are masked in that output, and a very large diff is cut with changes_truncated saying how many changes are shown. A payload that contains the [REDACTED] marker, as get_guardrail shows in place of stored credentials, is rejected before any request, dry runs included. Returns the updated id, slug, and version_id.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.updateGuardrail,
		},
		async (params) => {
			const { dry_run, ...fields } = params;
			const updateData = buildUpdateGuardrailBody(fields);
			// get_guardrail masks credentials, so a payload that still carries the
			// marker would overwrite the stored value. Dry runs reject it too.
			assertNoRedactedMarkers(
				updateData,
				"checks and actions are each sent whole, so omitting a field inside them removes it: send the real value or leave checks and actions out.",
			);

			if (dry_run) {
				const guardrail = await service.guardrails.getGuardrail(
					params.guardrail_id,
				);
				const before = {
					name: guardrail.name,
					checks: guardrail.checks,
					actions: guardrail.actions,
				};
				const after = { ...before, ...updateData };
				return jsonResult({
					dry_run: true,
					guardrail_id: params.guardrail_id,
					id: guardrail.id,
					slug: guardrail.slug,
					message: `Would update guardrail "${params.guardrail_id}"`,
					would_send: redactGuardrail(updateData),
					current: redactGuardrail(before),
					...diffRedactedForResult(before, after, {
						before: redactGuardrail(before),
						after: redactGuardrail(after),
					}),
				});
			}

			const result = await scrubWriteErrors(guardrailSecrets(updateData), () =>
				service.guardrails.updateGuardrail(params.guardrail_id, updateData),
			);
			return jsonResult({
				message: `Successfully updated guardrail "${params.guardrail_id}"`,
				id: result.id,
				slug: result.slug,
				version_id: result.version_id,
			});
		},
	);

	// Delete guardrail tool
	server.registerTool(
		"delete_guardrail",
		{
			description:
				"Delete a guardrail by id or slug. This is irreversible and removes the check from any configs that reference it, so review dependent configs first.",
			inputSchema: GUARDRAILS_TOOL_SCHEMAS.deleteGuardrail,
		},
		async (params) => {
			const result = await service.guardrails.deleteGuardrail(
				params.guardrail_id,
			);
			return jsonResult({
				message: `Successfully deleted guardrail "${params.guardrail_id}"`,
				success: result.success,
			});
		},
	);
}
