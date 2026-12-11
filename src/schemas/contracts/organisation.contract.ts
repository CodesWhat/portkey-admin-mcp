import { z } from "zod";

/*
 * Request and response contracts for the organisation settings and
 * enforcement admin routes, from Portkey-AI/openapi at 46af672f
 * (`/admin/organisation/settings` and `/admin/organisation/enforcements/*`).
 * Error bodies use the AdminOrganisationError envelope
 * `{ success: false, data: { message, errorCode } }`, which the shared
 * error parser already unwraps.
 */

const BinaryFlagSchema = z.union([z.literal(0), z.literal(1)]);
const NullableBinaryFlagSchema = BinaryFlagSchema.nullable();

function requireOneField<T extends Record<string, unknown>>(value: T): boolean {
	return Object.values(value).some((entry) => entry !== undefined);
}
const AT_LEAST_ONE_FIELD = { message: "Provide at least one field to update" };

export const OrganisationSettingsSchema = z.object({
	object: z.literal("organisation_settings"),
	name: z.string().nullable(),
	timezone_id: z.number().int().nullable(),
	dashboard_gateway_url: z.string().nullable(),
	dashboard_mcp_gateway_url: z.string().nullable(),
});
export const UpdateOrganisationSettingsRequestSchema = z
	.object({
		name: z
			.string()
			.max(100)
			.optional()
			.describe("Organisation display name (max 100 characters)"),
		timezone_id: z
			.number()
			.int()
			.optional()
			.describe("Timezone identifier for the organisation"),
		dashboard_gateway_url: z
			.url()
			.nullable()
			.optional()
			.describe("Gateway URL used by the dashboard; null clears it"),
		dashboard_mcp_gateway_url: z
			.url()
			.nullable()
			.optional()
			.describe("MCP gateway URL used by the dashboard; null clears it"),
	})
	.refine(requireOneField, AT_LEAST_ONE_FIELD);

export const DataPlaneEnforcementsSchema = z.object({
	object: z.literal("organisation_data_plane_enforcements"),
	cache_ttl: z.number().int().min(60).nullable(),
	debug_log: NullableBinaryFlagSchema,
	disable_portkey_gateway: BinaryFlagSchema,
});
export const UpdateDataPlaneEnforcementsRequestSchema = z
	.object({
		cache_ttl: z
			.number()
			.int()
			.min(60)
			.nullable()
			.optional()
			.describe(
				"Response cache TTL in seconds, minimum 60. Enterprise plans only and capped by the plan's maximum TTL; null clears it",
			),
		debug_log: BinaryFlagSchema.optional().describe(
			"1 enables debug logging, 0 disables it. Integer, not a boolean. Applied to workspaces that have not overridden it",
		),
		disable_portkey_gateway: BinaryFlagSchema.optional().describe(
			"1 blocks gateway access for the whole organisation, 0 allows it. Integer, not a boolean",
		),
	})
	.refine(requireOneField, AT_LEAST_ONE_FIELD);

export const LOG_EXPORT_DENIED_FIELDS = [
	"id",
	"trace_id",
	"created_at",
	"request",
	"response",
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
	"config",
	"prompt_slug",
	"metadata",
] as const;
const LogExportFieldSchema = z.enum(LOG_EXPORT_DENIED_FIELDS);

export const LogExportEnforcementsSchema = z.object({
	object: z.literal("organisation_log_export_enforcements"),
	denied_fields: z.array(LogExportFieldSchema),
});
export const UpdateLogExportEnforcementsRequestSchema = z.object({
	denied_fields: z
		.array(LogExportFieldSchema)
		.nullable()
		.describe(
			"Complete list of log fields that may not be exported. Replaces the existing list rather than merging; send [] or null to deny nothing. Duplicates are ignored",
		),
});

export const MetadataSchemaEnforcementsSchema = z.object({
	object: z.literal("organisation_metadata_schema_enforcements"),
	user_key_metadata: NullableBinaryFlagSchema,
	user_key_metadata_override: NullableBinaryFlagSchema,
});
export const UpdateMetadataSchemaEnforcementsRequestSchema = z
	.object({
		user_key_metadata: BinaryFlagSchema.optional().describe(
			"1 enforces the user API key metadata schema, 0 stops enforcing it. Disabling it also disables user_key_metadata_override. Integer, not a boolean",
		),
		user_key_metadata_override: BinaryFlagSchema.optional().describe(
			"1 lets workspaces override the metadata schema, 0 does not. Cannot be 1 while enforcement is off. Integer, not a boolean",
		),
	})
	.refine(requireOneField, AT_LEAST_ONE_FIELD);

export const USER_API_KEY_AUTO_CREATE_SCOPES = [
	"completions.write",
	"logs.write",
	"prompts.render",
	"mcp.invoke",
	"agents.invoke",
] as const;
const AutoCreateScopeSchema = z.enum(USER_API_KEY_AUTO_CREATE_SCOPES);

export const UserApiKeyEnforcementsSchema = z.object({
	object: z.literal("organisation_user_api_key_enforcements"),
	user_api_key_count: z.number().int().nullable(),
	user_api_key_ttl: z.number().int().min(0).nullable(),
	user_api_key_max_ttl: z.number().int().min(0).nullable(),
	user_api_key_rotation_period: z.number().int().min(1).max(365).nullable(),
	user_api_key_auto_create: z.boolean().nullable(),
	user_api_key_auto_create_scopes: z
		.array(AutoCreateScopeSchema)
		.min(1)
		.nullable(),
	default_workspace_user_api_key_auto_create: z.boolean().nullable(),
});
export const UpdateUserApiKeyEnforcementsRequestSchema = z
	.object({
		user_api_key_count: z
			.union([z.literal(-1), z.number().int().min(1)])
			.optional()
			.describe("Maximum keys per user: -1 for unlimited, otherwise 1 or more"),
		user_api_key_ttl: z
			.number()
			.int()
			.min(0)
			.optional()
			.describe("Default key TTL in seconds"),
		user_api_key_max_ttl: z
			.number()
			.int()
			.min(0)
			.optional()
			.describe("Maximum key TTL in seconds"),
		user_api_key_rotation_period: z
			.union([
				z.number().int().min(1).max(365),
				z.enum(["weekly", "monthly", ""]),
			])
			.nullable()
			.optional()
			.describe(
				"Rotation period in days (1-365), or the strings weekly (7) or monthly (30). null or an empty string clears it",
			),
		user_api_key_auto_create: z
			.boolean()
			.optional()
			.describe("Automatically create a user API key for new users"),
		user_api_key_auto_create_scopes: z
			.array(AutoCreateScopeSchema)
			.min(1)
			.optional()
			.describe("Scopes granted to auto-created keys; must be non-empty"),
		default_workspace_user_api_key_auto_create: z
			.boolean()
			.optional()
			.describe("Default auto-creation setting for new workspaces"),
	})
	.refine(requireOneField, AT_LEAST_ONE_FIELD);
