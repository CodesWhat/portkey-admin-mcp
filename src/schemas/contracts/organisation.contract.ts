import { z } from "zod";
import { numberInput, optionalNumberInput } from "../../lib/schemas.js";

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

export function requireOneField<T extends Record<string, unknown>>(
	value: T,
): boolean {
	return Object.values(value).some((entry) => entry !== undefined);
}
export const AT_LEAST_ONE_FIELD = {
	message: "Provide at least one field to update",
};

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
export const UpdateEncryptionSettingsRequestSchema = z
	.object({
		encryption_settings: z
			.object({
				region: z.string().min(1).describe("AWS region of the KMS key"),
				key_arn: z.string().min(1).describe("ARN of the KMS key"),
			})
			.strict()
			.nullable()
			.describe(
				"KMS envelope-encryption configuration, replaced as a whole (region and key_arn are both required). null clears it",
			),
	})
	.strict();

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
						z
							.boolean()
							.optional()
							.describe(
								`true lets workspaces manage their own ${group.replaceAll("_", " ")} permissions; false keeps the organisation setting authoritative`,
							),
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

/*
 * Auth settings: `/admin/organisation/auth-settings` and `/auth-settings/jwt`.
 * Sign-in switches are accepted as booleans on write and always come back as
 * integers 0 or 1 (null when never set). The SCIM token is never returned and
 * the SSO client secret is masked.
 */

const SsoSettingsResponseSchema = z.object({
	issuer_url: z.string().nullable(),
	client_id: z.string().nullable(),
	client_secret: z.string().nullable().optional(),
	client_secret_configured: z.boolean(),
	type: z.string().nullable().optional(),
	token_endpoint_auth_method: z.string().nullable().optional(),
	metadata_xml: z.string().nullable().optional(),
	status: z.string().nullable(),
	last_updated_at: z.string().optional(),
});
const AuthSettingsBaseShape = {
	object: z.literal("organisation_auth_settings"),
	is_email_enabled: NullableBinaryFlagSchema,
	is_social_enabled: NullableBinaryFlagSchema,
	is_sso_enabled: NullableBinaryFlagSchema,
	disable_auto_provision_user: NullableBinaryFlagSchema,
	oauth_pattern: z.string().nullable(),
	session_settings: z.record(z.string(), z.unknown()).nullable(),
};
export const OrganisationAuthSettingsSchema = z.object({
	...AuthSettingsBaseShape,
	sso_settings: SsoSettingsResponseSchema.nullable(),
});
// The PUT response omits sso_settings.
export const OrganisationAuthSettingsUpdateResponseSchema = z.object(
	AuthSettingsBaseShape,
);

const SsoSettingsRequestSchema = z
	.object({
		type: z.enum(["oidc", "saml"]).optional().describe("SSO protocol"),
		issuer_url: z.string().optional().describe("OIDC issuer URL"),
		client_id: z.string().optional().describe("OIDC client ID"),
		client_secret: z
			.string()
			.optional()
			.describe("OIDC client secret. Write-only; never returned"),
		token_endpoint_auth_method: z
			.string()
			.optional()
			.describe("OIDC token endpoint authentication method"),
		metadata_xml: z.string().optional().describe("SAML metadata document"),
		jwks: z
			.record(z.string(), z.unknown())
			.optional()
			.describe("Client key set used for private_key_jwt authentication"),
	})
	.strict();
export const UpdateOrganisationAuthSettingsRequestSchema = z
	.object({
		is_email_enabled: z.boolean().optional().describe("Enable email sign-in"),
		is_social_enabled: z.boolean().optional().describe("Enable social sign-in"),
		is_sso_enabled: z.boolean().optional().describe("Enable SSO sign-in"),
		disable_auto_provision_user: z
			.boolean()
			.optional()
			.describe("Disable automatic user provisioning on first sign-in"),
		oauth_pattern: z
			.string()
			.nullable()
			.optional()
			.describe("OAuth group provisioning pattern; null clears it"),
		session_settings: z
			.record(z.string(), z.unknown())
			.nullable()
			.optional()
			.describe("Session settings object; null clears it"),
		sso_settings: SsoSettingsRequestSchema.nullable()
			.optional()
			.describe("SSO provider configuration; null clears it"),
		oidc_settings: SsoSettingsRequestSchema.nullable()
			.optional()
			.describe("Deprecated alias for sso_settings; send only one of the two"),
	})
	.strict()
	.refine(requireOneField, AT_LEAST_ONE_FIELD)
	.refine(
		(value) =>
			value.sso_settings === undefined || value.oidc_settings === undefined,
		{
			message: "Send only one of sso_settings or oidc_settings",
			path: ["oidc_settings"],
		},
	);

export const JwtAuthSettingsSchema = z.object({
	object: z.literal("organisation_jwt_settings"),
	jwks_url: z.string().nullable(),
	jwks: z
		.object({ keys: z.array(z.record(z.string(), z.unknown())).optional() })
		.nullable(),
});
export const JWK_PRIVATE_MEMBERS = [
	"d",
	"p",
	"q",
	"dp",
	"dq",
	"qi",
	"oth",
	"k",
] as const;
const InlineJwksSchema = z
	.object({
		keys: z
			.array(
				z
					.object({
						kty: z.string().min(1).describe("JWK key type, for example RSA"),
					})
					.catchall(z.unknown())
					.refine(
						(key) => JWK_PRIVATE_MEMBERS.every((member) => !(member in key)),
						{ message: "JWKS must contain only public keys" },
					),
			)
			.min(1)
			.describe("Public keys; at least one must be an RS256 key")
			.refine((keys) => keys.some((key) => key.alg === "RS256"), {
				message: "JWKS must include at least one RS256 key",
			}),
	})
	.catchall(z.unknown());
export const UpdateJwtAuthSettingsRequestSchema = z
	.object({
		jwks_url: z
			.url({ protocol: /^https$/ })
			.regex(/^https:\/\//, "jwks_url must use https")
			.nullable()
			.optional()
			.describe("HTTPS URL of a remote JWKS endpoint; null clears it"),
		jwks: InlineJwksSchema.nullable()
			.optional()
			.describe(
				"Inline JWKS document. Must contain only public keys, including at least one RS256 key; null clears it",
			),
	})
	.strict()
	.refine(requireOneField, {
		message: "Provide at least one of jwks_url or jwks",
	});

/*
 * Login (email) domains: `/admin/organisation/auth-settings/domains`. Flags
 * come back as integers or booleans depending on the field's history, so
 * responses accept either.
 */

const IntegerOrBooleanSchema = z.union([z.number().int(), z.boolean()]);

export const AuthDomainSchema = z.object({
	id: z.string(),
	email_domain: z.string(),
	is_auto_signin: IntegerOrBooleanSchema,
	is_verified: IntegerOrBooleanSchema,
	is_default: IntegerOrBooleanSchema,
	allow_subdomains: IntegerOrBooleanSchema,
	created_by: z.string().nullable().optional(),
	last_updated_at: z.string().optional(),
});
export const ListAuthDomainsResponseSchema = z.object({
	object: z.literal("organisation_email_domain_list"),
	domains: z.array(AuthDomainSchema),
});
export const CreateAuthDomainRequestSchema = z.object({
	domain: z
		.string()
		.min(1)
		.describe(
			"Domain to add, for example @example.com. Public mail provider domains are rejected",
		),
	allow_subdomains: BinaryFlagSchema.optional().describe(
		"1 also accepts subdomains, 0 does not. Integer, not a boolean",
	),
});
export const CreateAuthDomainResponseSchema = z.object({
	object: z.literal("organisation_email_domain"),
	id: z.string(),
});
export const UPDATE_AUTH_DOMAIN_SHAPE = {
	is_auto_signin: z
		.boolean()
		.optional()
		.describe("Automatically sign in users with an email on this domain"),
	allow_subdomains: BinaryFlagSchema.optional().describe(
		"1 also accepts subdomains, 0 does not. Integer, not a boolean",
	),
};
export const UpdateAuthDomainRequestSchema = z
	.object(UPDATE_AUTH_DOMAIN_SHAPE)
	.refine(requireOneField, AT_LEAST_ONE_FIELD);
export const VERIFY_AUTH_DOMAIN_SHAPE = {
	email: z
		.email()
		.optional()
		.describe(
			"Address on the domain that should receive a verification code (step 1)",
		),
	verification_code: z
		.string()
		.min(1)
		.optional()
		.describe("Code received by email, to complete verification (step 2)"),
};
export const VERIFY_AUTH_DOMAIN_MESSAGE = {
	message: "Provide email to request a code or verification_code to confirm it",
};
export const VerifyAuthDomainRequestSchema = z
	.object(VERIFY_AUTH_DOMAIN_SHAPE)
	.refine(requireOneField, VERIFY_AUTH_DOMAIN_MESSAGE);

/*
 * SCIM settings and group mappings: `/admin/organisation/auth-settings/scim`
 * and `/scim/mappings`. Distinct from the workspace-scoped `/scim/workspaces`
 * routes owned by the workspaces domain.
 */

const ScimGroupSettingsResponseSchema = z.looseObject({
	workspace_prefix: z.string().optional(),
	role_separator: z.string().optional(),
	group_based_user_provisioning: z.boolean().optional(),
	skip_scim_get_audit_logs: z.boolean().optional(),
});
export const ScimSettingsSchema = z.object({
	object: z.literal("organisation_scim_settings"),
	scim_enabled: z.boolean(),
	scim_settings: ScimGroupSettingsResponseSchema.nullable(),
	use_only_scim: IntegerOrBooleanSchema,
	use_only_scim_org: IntegerOrBooleanSchema,
	scim_token: z.string().optional(),
});
export const UpdateScimSettingsRequestSchema = z
	.object({
		scim_enabled: z
			.boolean()
			.optional()
			.describe(
				"Enable or disable SCIM. Enabling returns a SCIM token once; disabling revokes it and clears the SCIM-only restrictions",
			),
		scim_settings: z
			.looseObject({
				workspace_prefix: z
					.string()
					.optional()
					.describe("Prefix that marks a SCIM group name as a workspace group"),
				role_separator: z
					.string()
					.optional()
					.describe(
						"Separator between the workspace name and the role in a SCIM group name",
					),
			})
			.nullable()
			.optional()
			.describe(
				"Workspace prefix and role separator used to map SCIM groups onto workspaces; null clears it",
			),
		use_only_scim: z
			.boolean()
			.optional()
			.describe(
				"Restrict sign-in to SCIM-provisioned users. SCIM must be enabled already or in the same request",
			),
		use_only_scim_org: z
			.boolean()
			.optional()
			.describe("Organisation-level SCIM-only sign-in restriction"),
	})
	.strict()
	.refine(requireOneField, AT_LEAST_ONE_FIELD);

const ScimRoleSchema = z.enum(["admin", "manager", "member"]);
export const ScimGroupMappingSchema = z.object({
	object: z.literal("organisation_scim_mapping"),
	id: z.string(),
	workspace_id: z.string(),
	scim_group: z.string().nullable(),
	role: ScimRoleSchema,
	scim_group_id: z.string(),
});
export const ListScimGroupMappingsResponseSchema = z.object({
	object: z.literal("organisation_scim_mapping_list"),
	mappings: z.array(ScimGroupMappingSchema.omit({ object: true })),
	total_count: z.number().int(),
	page: z.number().int(),
	page_size: z.number().int(),
});
export const ListScimGroupMappingsRequestSchema = z.object({
	page: optionalNumberInput(z.number().int().min(0).optional()).describe(
		"Zero-indexed page number",
	),
	page_size: numberInput(z.number().int().min(1).max(1000))
		.optional()
		.describe("Items per page, 1-1000"),
	workspace_id: z.string().optional().describe("Filter by workspace"),
	scim_group_id: z.uuid().optional().describe("Filter by SCIM group UUID"),
	role: ScimRoleSchema.optional().describe("Filter by role"),
});
export const CreateScimGroupMappingRequestSchema = z
	.object({
		workspace_id: z.string().min(1).describe("Workspace ID or slug"),
		role: ScimRoleSchema.describe("Role granted to the group's members"),
		scim_group_id: z.uuid().optional().describe("Existing SCIM group UUID"),
		scim_group_name: z
			.string()
			.min(1)
			.optional()
			.describe("SCIM group name; created if it does not exist yet"),
	})
	.refine(
		(value) =>
			value.scim_group_id !== undefined || value.scim_group_name !== undefined,
		{
			message: "Provide scim_group_id or scim_group_name",
			path: ["scim_group_id"],
		},
	);
export const UPDATE_SCIM_GROUP_MAPPING_SHAPE = {
	role: ScimRoleSchema.describe("New role granted by the mapping"),
};
