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
			.union([z.number().int().min(1).max(365), z.string()])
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

/*
 * Security settings: `/admin/organisation/security-settings/*`. Unlike the
 * enforcement routes these use real JSON booleans, and any value that has
 * never been written comes back as null.
 */

export const DataPlaneSecuritySettingsSchema = z.object({
	object: z.literal("organisation_data_plane_security_settings"),
	blockInlineConfig: z.boolean().nullable(),
});
export const UpdateDataPlaneSecuritySettingsRequestSchema = z
	.object({
		blockInlineConfig: z
			.boolean()
			.optional()
			.describe(
				"true rejects gateway requests that pass a config inline instead of referencing a saved config",
			),
	})
	.strict()
	.refine(requireOneField, AT_LEAST_ONE_FIELD);

export const EncryptionSettingsSchema = z.object({
	object: z.literal("organisation_encryption_settings"),
	type: z.literal("kms_envelope").nullable(),
	provider: z.literal("aws").nullable(),
	region: z.string().nullable(),
	key_arn: z.string().nullable(),
	multi_region: z.boolean().nullable(),
});
export const UpdateEncryptionSettingsRequestSchema = z.object({
	encryption_settings: z
		.object({
			region: z.string().min(1).describe("AWS region of the KMS key"),
			key_arn: z.string().min(1).describe("ARN of the KMS key"),
		})
		.nullable()
		.describe(
			"KMS envelope-encryption configuration, replaced as a whole (region and key_arn are both required). null clears it",
		),
});

export const SECURITY_PERMISSION_FLAGS = [
	"membersViewApiKeys",
	"membersWriteApiKeys",
	"managersViewApiKeys",
	"managersWriteApiKeys",
	"membersViewVirtualKeys",
	"membersWriteVirtualKeys",
	"managersViewVirtualKeys",
	"managersWriteVirtualKeys",
	"membersViewLogs",
	"managersViewLogs",
	"organisationAdminsViewLogs",
	"membersViewLogMetadata",
	"managersViewLogMetadata",
	"organisationAdminsViewLogMetadata",
	"membersViewAnalytics",
	"managersViewAnalytics",
	"managersWriteWsUsers",
	"managersUpdateWs",
	"membersViewConfigs",
	"membersWriteConfigs",
	"managersViewConfigs",
	"managersWriteConfigs",
	"membersViewGuardrails",
	"membersWriteGuardrails",
	"managersViewGuardrails",
	"managersWriteGuardrails",
	"membersViewAllData",
	"managersViewAllData",
	"membersViewPrompts",
	"membersWritePrompts",
	"managersViewPrompts",
	"managersWritePrompts",
	"managersWriteWsIntegrations",
	"managersWriteWsMcpIntegrations",
	"managersWriteMcpServers",
] as const;
export const WORKSPACE_OVERRIDE_GROUPS = [
	"api_keys",
	"virtual_keys",
	"logs",
	"analytics",
	"users",
	"workspaces",
	"configs",
	"guardrails",
	"data_visibility",
	"prompts",
	"workspace_integrations",
	"workspace_mcp_integrations",
	"mcp_servers",
] as const;

const SecurityPermissionsResponseShape = {
	object: z.literal("organisation_security_permissions"),
	...Object.fromEntries(
		SECURITY_PERMISSION_FLAGS.map((flag) => [flag, z.boolean().nullable()]),
	),
	workspace_overrides: z.object(
		Object.fromEntries(
			WORKSPACE_OVERRIDE_GROUPS.map((group) => [group, z.boolean().nullable()]),
		) as Record<
			(typeof WORKSPACE_OVERRIDE_GROUPS)[number],
			z.ZodNullable<z.ZodBoolean>
		>,
	),
} as {
	object: z.ZodLiteral<"organisation_security_permissions">;
	workspace_overrides: z.ZodObject<
		Record<
			(typeof WORKSPACE_OVERRIDE_GROUPS)[number],
			z.ZodNullable<z.ZodBoolean>
		>
	>;
} & Record<
	(typeof SECURITY_PERMISSION_FLAGS)[number],
	z.ZodNullable<z.ZodBoolean>
>;
export const SecurityPermissionsSchema = z.object(
	SecurityPermissionsResponseShape,
);

const SecurityPermissionsRequestShape = Object.fromEntries(
	SECURITY_PERMISSION_FLAGS.map((flag) => [
		flag,
		z.boolean().optional().describe(`Set ${flag}`),
	]),
) as Record<
	(typeof SECURITY_PERMISSION_FLAGS)[number],
	z.ZodOptional<z.ZodBoolean>
>;
export const UpdateSecurityPermissionsRequestSchema = z
	.object({
		...SecurityPermissionsRequestShape,
		workspace_overrides: z
			.object(
				Object.fromEntries(
					WORKSPACE_OVERRIDE_GROUPS.map((group) => [
						group,
						z.boolean().optional(),
					]),
				) as Record<
					(typeof WORKSPACE_OVERRIDE_GROUPS)[number],
					z.ZodOptional<z.ZodBoolean>
				>,
			)
			.strict()
			.refine(requireOneField, AT_LEAST_ONE_FIELD)
			.optional()
			.describe(
				"Delegate permission groups to workspaces: true lets workspaces manage that group, false keeps the organisation authoritative. Send only the groups to change",
			),
	})
	.strict()
	.refine(requireOneField, AT_LEAST_ONE_FIELD);
