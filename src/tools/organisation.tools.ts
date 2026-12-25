import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { assertNoRedactedMarkers } from "../lib/credential-redaction.js";
import {
	AT_LEAST_ONE_FIELD,
	CreateAuthDomainRequestSchema,
	CreateScimGroupMappingRequestSchema,
	ListScimGroupMappingsRequestSchema,
	requireOneField,
	UPDATE_AUTH_DOMAIN_SHAPE,
	UPDATE_SCIM_GROUP_MAPPING_SHAPE,
	UpdateDataPlaneEnforcementsRequestSchema,
	UpdateDataPlaneSecuritySettingsRequestSchema,
	UpdateEncryptionSettingsRequestSchema,
	UpdateJwtAuthSettingsRequestSchema,
	UpdateLogExportEnforcementsRequestSchema,
	UpdateMetadataSchemaEnforcementsRequestSchema,
	UpdateOrganisationAuthSettingsRequestSchema,
	UpdateOrganisationSettingsRequestSchema,
	UpdateScimSettingsRequestSchema,
	UpdateSecurityPermissionsRequestSchema,
	UpdateUserApiKeyEnforcementsRequestSchema,
	VERIFY_AUTH_DOMAIN_MESSAGE,
	VERIFY_AUTH_DOMAIN_SHAPE,
} from "../schemas/contracts/organisation.contract.js";
import type { PortkeyService } from "../services/index.js";
import { organisationAuthSecrets } from "../services/organisation.service.js";
import { jsonResult, scrubWriteErrors } from "./utils.js";

const EMPTY_INPUT = {};
const AUTH_DOMAIN_ID = z
	.string()
	.uuid()
	.describe("Login domain UUID from list_auth_domains or create_auth_domain");
// The id is required but must not count towards "at least one field".
const AUTH_DOMAIN_LOOKUP = { id: AUTH_DOMAIN_ID };
const UPDATE_AUTH_DOMAIN_INPUT = z
	.object({ id: AUTH_DOMAIN_ID, ...UPDATE_AUTH_DOMAIN_SHAPE })
	.refine(
		({ id: _id, ...fields }) => requireOneField(fields),
		AT_LEAST_ONE_FIELD,
	);
const VERIFY_AUTH_DOMAIN_INPUT = z
	.object({ id: AUTH_DOMAIN_ID, ...VERIFY_AUTH_DOMAIN_SHAPE })
	.refine(
		({ id: _id, ...fields }) => requireOneField(fields),
		VERIFY_AUTH_DOMAIN_MESSAGE,
	);
const SCIM_MAPPING_ID = z
	.string()
	.uuid()
	.describe(
		"SCIM group mapping UUID from list_scim_group_mappings or create_scim_group_mapping",
	);
const SCIM_MAPPING_LOOKUP = { id: SCIM_MAPPING_ID };
const UPDATE_SCIM_GROUP_MAPPING_INPUT = z.object({
	...SCIM_MAPPING_LOOKUP,
	...UPDATE_SCIM_GROUP_MAPPING_SHAPE,
});
const POLICY_WRITE_ANNOTATIONS = {
	readOnlyHint: false,
	destructiveHint: true,
	idempotentHint: true,
};

export function registerOrganisationTools(
	server: McpServer,
	service: PortkeyService,
): void {
	server.registerTool(
		"get_organisation_settings",
		{
			description:
				"Read the organisation's display name, timezone ID and dashboard gateway and MCP gateway URLs. These are general account settings, not guardrail defaults; use get_organisation_defaults for the guardrails workspaces inherit. Requires an organisation API key with the organisation_settings.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () =>
			jsonResult(await service.organisation.getOrganisationSettings()),
	);
	server.registerTool(
		"update_organisation_settings",
		{
			description:
				"Change the organisation-wide display name, timezone ID or dashboard gateway and MCP gateway URLs. This changes organisation-wide settings for every workspace; it does not touch guardrail defaults, which update_organisation_defaults owns. Only supplied fields change, at least one is required, and a null URL clears it. Repeating the same values is safe. Returns the resulting settings. Requires an organisation API key with the organisation_settings.update scope.",
			inputSchema: UpdateOrganisationSettingsRequestSchema,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async (params) => {
			// list_audit_logs masks URL credentials in the dashboard URLs, so a
			// replayed body would overwrite them.
			assertNoRedactedMarkers(params);
			return jsonResult(
				await scrubWriteErrors(params, () =>
					service.organisation.updateOrganisationSettings(params),
				),
			);
		},
	);

	server.registerTool(
		"get_data_plane_enforcement",
		{
			description:
				"Read the organisation-wide data plane enforcement policy: response cache TTL, debug logging flag and the gateway lockout flag. Flags are integers 0 or 1. Inspect this before update_data_plane_enforcement. Requires an organisation API key with the organisation_enforcements.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () =>
			jsonResult(await service.organisation.getDataPlaneEnforcement()),
	);
	server.registerTool(
		"update_data_plane_enforcement",
		{
			description:
				"Change the organisation-wide data plane enforcement policy: response cache TTL (Enterprise, 60 seconds minimum, capped by plan), debug logging, and disable_portkey_gateway, which set to 1 blocks gateway access for the whole organisation. This changes org-wide policy for every workspace that has not overridden it. Only supplied fields change, at least one is required, and flags are integers 0 or 1, not booleans. Repeating the same values is safe. Returns the resulting policy. Requires an organisation API key with the organisation_enforcements.update scope.",
			inputSchema: UpdateDataPlaneEnforcementsRequestSchema,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async (params) =>
			jsonResult(await service.organisation.updateDataPlaneEnforcement(params)),
	);

	server.registerTool(
		"get_log_export_enforcement",
		{
			description:
				"Read the log fields the organisation excludes from log exports. An empty denied_fields list means nothing is denied. Inspect this before update_log_export_enforcement. Requires an organisation API key with the organisation_enforcements.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () =>
			jsonResult(await service.organisation.getLogExportEnforcement()),
	);
	server.registerTool(
		"update_log_export_enforcement",
		{
			description:
				"Replace the complete list of log fields excluded from exports. This changes org-wide policy and the list is replaced as a whole, not merged, so read get_log_export_enforcement and send the full list; [] or null denies nothing. Applies to workspaces that have not overridden their export settings. Repeating the same list is safe. Returns the resulting policy. Requires an organisation API key with the organisation_enforcements.update scope.",
			inputSchema: UpdateLogExportEnforcementsRequestSchema,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async (params) =>
			jsonResult(await service.organisation.updateLogExportEnforcement(params)),
	);

	server.registerTool(
		"get_metadata_schema_enforcement",
		{
			description:
				"Read whether the user API key metadata schema is enforced across the organisation and whether workspaces may override it. Flags are integers 0 or 1. Inspect this before update_metadata_schema_enforcement. Requires an organisation API key with the organisation_enforcements.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () =>
			jsonResult(await service.organisation.getMetadataSchemaEnforcement()),
	);
	server.registerTool(
		"update_metadata_schema_enforcement",
		{
			description:
				"Change whether the user API key metadata schema is enforced and whether workspaces may override it. This changes org-wide policy for workspaces that have not overridden it. Only supplied fields change and at least one is required. Disabling user_key_metadata also disables the override, and the override cannot be enabled while enforcement is off. Flags are integers 0 or 1. Repeating the same values is safe. Returns the resulting policy. Requires an organisation API key with the organisation_enforcements.update scope.",
			inputSchema: UpdateMetadataSchemaEnforcementsRequestSchema,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async (params) =>
			jsonResult(
				await service.organisation.updateMetadataSchemaEnforcement(params),
			),
	);

	server.registerTool(
		"get_user_api_key_enforcement",
		{
			description:
				"Read the limits on workspace user API keys: keys per user, default and maximum TTL, rotation period, and auto-creation behaviour and scopes. Inspect this before update_user_api_key_enforcement. Requires an organisation API key with the organisation_enforcements.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () =>
			jsonResult(await service.organisation.getUserApiKeyEnforcement()),
	);
	server.registerTool(
		"update_user_api_key_enforcement",
		{
			description:
				"Change the limits on workspace user API keys: keys per user (-1 unlimited), default and maximum TTL in seconds, rotation period (days, weekly or monthly), and auto-creation and its scopes. This changes org-wide policy for workspaces that have not overridden it, except default_workspace_user_api_key_auto_create. Only supplied fields change and at least one is required. Lowering user_api_key_count is rejected if any user already holds more keys. Repeating the same values is safe. Returns the resulting policy. Requires an organisation API key with the organisation_enforcements.update scope.",
			inputSchema: UpdateUserApiKeyEnforcementsRequestSchema,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async (params) =>
			jsonResult(
				await service.organisation.updateUserApiKeyEnforcement(params),
			),
	);

	server.registerTool(
		"get_data_plane_security_settings",
		{
			description:
				"Read the security settings enforced on gateway requests. Currently blockInlineConfig, which is null until it has been written. This is separate from get_data_plane_enforcement (cache TTL, debug logging, gateway lockout). Inspect this before update_data_plane_security_settings. Requires an organisation API key with the organisation_security.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () =>
			jsonResult(await service.organisation.getDataPlaneSecuritySettings()),
	);
	server.registerTool(
		"update_data_plane_security_settings",
		{
			description:
				"Change the security settings enforced on gateway requests. blockInlineConfig true rejects every gateway request that passes a config inline instead of a saved config ID, which changes the organisation-wide security posture and can break callers that send inline configs. Only supplied fields change and at least one is required. Repeating the same values is safe. Returns the resulting settings. Requires an organisation API key with the organisation_security.update scope.",
			inputSchema: UpdateDataPlaneSecuritySettingsRequestSchema,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async (params) =>
			jsonResult(
				await service.organisation.updateDataPlaneSecuritySettings(params),
			),
	);

	server.registerTool(
		"get_encryption_settings",
		{
			description:
				"Read the organisation's KMS envelope-encryption configuration: type, provider, region, key ARN and whether the key is multi-region. Every field is null when encryption has not been configured. Inspect this before update_encryption_settings. Requires an organisation API key with the organisation_security.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () => jsonResult(await service.organisation.getEncryptionSettings()),
	);
	server.registerTool(
		"update_encryption_settings",
		{
			description:
				"Set or clear the organisation's KMS envelope-encryption configuration (Enterprise plans). This changes the organisation-wide security posture: pointing at the wrong or an inaccessible key can make stored data unreadable. The configuration is replaced as a whole, so region and key_arn are both required, and encryption_settings null clears it. Repeating the same values is safe. Returns the resulting settings. Requires an organisation API key with the organisation_security.update scope.",
			inputSchema: UpdateEncryptionSettingsRequestSchema,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async (params) =>
			jsonResult(await service.organisation.updateEncryptionSettings(params)),
	);

	server.registerTool(
		"get_security_permissions",
		{
			description:
				"Read the role-based permission flags for workspace members, managers and organisation admins, plus workspace_overrides, which say which permission groups workspaces may manage themselves. A setting that has never been written is null. Inspect this before update_security_permissions. Requires an organisation API key with the organisation_security.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () => jsonResult(await service.organisation.getSecurityPermissions()),
	);
	server.registerTool(
		"update_security_permissions",
		{
			description:
				"Change role-based permission flags (who can view or write API keys, virtual keys, logs, configs, guardrails, prompts and more) and delegate permission groups to workspaces. This changes the organisation-wide security posture and also applies to existing workspaces, except groups delegated through workspace_overrides. Partial update: only the flags you send change, at least one is required, and workspace_overrides needs at least one group (true lets workspaces manage it, false keeps the organisation authoritative). Repeating the same values is safe. Returns the full resulting permissions. Requires an organisation API key with the organisation_security.update scope.",
			inputSchema: UpdateSecurityPermissionsRequestSchema,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async (params) =>
			jsonResult(await service.organisation.updateSecurityPermissions(params)),
	);

	server.registerTool(
		"get_organisation_auth_settings",
		{
			description:
				"Read the organisation's sign-in settings: email, social and SSO switches (integers 0 or 1), auto-provisioning, OAuth group pattern, session settings and the SSO provider configuration. The SSO client secret is masked (check client_secret_configured) and the SCIM token is never returned. SCIM has its own tools, get_scim_settings. Inspect this before update_organisation_auth_settings. Requires an organisation API key with the organisation_auth.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () =>
			jsonResult(await service.organisation.getOrganisationAuthSettings()),
	);
	server.registerTool(
		"update_organisation_auth_settings",
		{
			description:
				"Change the organisation's sign-in settings: email, social and SSO sign-in, auto-provisioning, OAuth group pattern, session settings and the SSO provider (OIDC or SAML) configuration. This changes org-wide sign-in and security posture for every user, and a wrong SSO configuration or disabling the wrong method can lock users out. Switches are booleans on write and integers 0 or 1 on read. Only supplied fields change and at least one is required; sso_settings is the current name and oidc_settings a deprecated alias, send only one. The SSO client_secret is write-only. Repeating the same values is safe. Returns the resulting settings without sso_settings. Requires an organisation API key with the organisation_auth.update scope.",
			inputSchema: UpdateOrganisationAuthSettingsRequestSchema,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async (params) => {
			// list_audit_logs masks client_secret, so a replayed body would
			// overwrite the stored SSO secret.
			assertNoRedactedMarkers(params);
			return jsonResult(
				await scrubWriteErrors(organisationAuthSecrets(params), () =>
					service.organisation.updateOrganisationAuthSettings(params),
				),
			);
		},
	);

	server.registerTool(
		"get_jwt_auth_settings",
		{
			description:
				"Read the JWKS URL and inline JWKS the organisation uses to verify JWT bearer tokens. Either can be null. Inspect this before update_jwt_auth_settings. Requires an organisation API key with the organisation_auth.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () => jsonResult(await service.organisation.getJwtAuthSettings()),
	);
	server.registerTool(
		"update_jwt_auth_settings",
		{
			description:
				"Change how JWT bearer tokens are verified, using a remote HTTPS JWKS URL or an inline public JWKS (public keys only, at least one RS256 key). This changes org-wide authentication and security posture: a wrong key set rejects valid tokens, and a hostile one would accept forged tokens. At least one of jwks_url or jwks is required, and null clears a field. Available on plans that include JWT authentication. Repeating the same values is safe. Returns the resulting settings. Requires an organisation API key with the organisation_auth.update scope.",
			inputSchema: UpdateJwtAuthSettingsRequestSchema,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async (params) => {
			// list_audit_logs masks URL credentials in jwks_url, so a replayed
			// body would overwrite them.
			assertNoRedactedMarkers(params);
			return jsonResult(
				await scrubWriteErrors(params, () =>
					service.organisation.updateJwtAuthSettings(params),
				),
			);
		},
	);

	server.registerTool(
		"list_auth_domains",
		{
			description:
				"List the organisation's login (email) domains with their verification state, auto sign-in, default and subdomain flags. These control which email domains can sign in to the organisation; they are not SCIM or egress domains. Use it to get a domain id before update_auth_domain, verify_auth_domain or delete_auth_domain. Requires an organisation API key with the organisation_auth.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () => jsonResult(await service.organisation.listAuthDomains()),
	);
	server.registerTool(
		"create_auth_domain",
		{
			description:
				"Add an email domain to the organisation's login domains, for example @example.com. This changes org-wide sign-in: users on the domain become eligible to sign in, and the first domain added becomes the default. Public mail provider domains are rejected. A new domain is unverified; run verify_auth_domain next. Not idempotent, adding a duplicate may fail. Returns the new domain id. Requires an organisation API key with the organisation_auth.update scope.",
			inputSchema: CreateAuthDomainRequestSchema,
		},
		async (params) =>
			jsonResult(await service.organisation.createAuthDomain(params)),
	);
	server.registerTool(
		"update_auth_domain",
		{
			description:
				"Change auto sign-in or subdomain handling for a login domain. With is_auto_signin true, anyone with an email on the domain is signed in automatically, which changes org-wide sign-in and security posture. Only supplied fields change and at least one is required. Ownership is proven separately with verify_auth_domain. Repeating the same values is safe. Requires an organisation API key with the organisation_auth.update scope.",
			inputSchema: UPDATE_AUTH_DOMAIN_INPUT,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async ({ id, ...params }) =>
			jsonResult(await service.organisation.updateAuthDomain(id, params)),
	);
	server.registerTool(
		"delete_auth_domain",
		{
			description:
				"Delete a login domain, so users on it can no longer sign in through the domain. This changes org-wide sign-in and cannot be undone by this tool. The organisation's default domain cannot be deleted. Inspect list_auth_domains first. Requires an organisation API key with the organisation_auth.update scope.",
			inputSchema: AUTH_DOMAIN_LOOKUP,
		},
		async ({ id }) =>
			jsonResult(await service.organisation.deleteAuthDomain(id)),
	);
	server.registerTool(
		"verify_auth_domain",
		{
			description:
				"Prove ownership of a login domain with a one-time code, which completes domain verification for org-wide sign-in. It takes two calls: first send email (an address on the domain) to have a code mailed, with resend requests rate limited, then send verification_code to confirm it before the code expires. Not idempotent, each call sends mail or consumes a code. Requires an organisation API key with the organisation_auth.update scope.",
			inputSchema: VERIFY_AUTH_DOMAIN_INPUT,
		},
		async ({ id, ...params }) =>
			jsonResult(await service.organisation.verifyAuthDomain(id, params)),
	);

	server.registerTool(
		"get_scim_settings",
		{
			description:
				"Read the organisation's SCIM provisioning configuration: whether SCIM is enabled, the workspace prefix and role separator used to map SCIM groups onto workspaces, and the SCIM-only sign-in restrictions. The SCIM token is never returned. Inspect this before update_scim_settings. Requires an organisation API key with the organisation_auth.read scope.",
			inputSchema: EMPTY_INPUT,
		},
		async () => jsonResult(await service.organisation.getScimSettings()),
	);
	server.registerTool(
		"update_scim_settings",
		{
			description:
				"Enable or disable SCIM provisioning, configure how SCIM groups map onto workspaces, and restrict sign-in to SCIM-provisioned users. This changes org-wide sign-in and security posture: use_only_scim can lock out users who were not provisioned by the identity provider, and disabling SCIM revokes its token and clears the SCIM-only restrictions. Enabling SCIM returns the new SCIM token once in this response, so store it securely. Only supplied fields change and at least one is required. Available on plans that include SCIM. Requires an organisation API key with the organisation_auth.update scope.",
			inputSchema: UpdateScimSettingsRequestSchema,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async (params) =>
			jsonResult(await service.organisation.updateScimSettings(params)),
	);

	server.registerTool(
		"list_scim_group_mappings",
		{
			description:
				"List SCIM group to workspace role mappings through the organisation auth settings API (organisation API key, organisation_auth.read scope). Pick this over list_scim_workspace_mappings (older /scim/workspaces route) when you'll change a role; a mapping id from one set doesn't work in the other. Filter by workspace, group or role; returns total_count and the current page.",
			inputSchema: ListScimGroupMappingsRequestSchema.shape,
		},
		async (params) =>
			jsonResult(await service.organisation.listScimGroupMappings(params)),
	);
	server.registerTool(
		"create_scim_group_mapping",
		{
			description:
				"Map a SCIM group to a workspace role (admin, manager or member) through the organisation auth settings API (organisation API key, organisation_auth.update scope). Prefer it to create_scim_workspace_mapping (older /scim/workspaces route) since the role can be updated later; a mapping id from one set doesn't work in the other. This changes who gets access automatically. Provide scim_group_id or scim_group_name; a new name is created. Reposting returns the existing mapping.",
			inputSchema: CreateScimGroupMappingRequestSchema,
			annotations: { idempotentHint: true },
		},
		async (params) =>
			jsonResult(await service.organisation.createScimGroupMapping(params)),
	);
	server.registerTool(
		"update_scim_group_mapping",
		{
			description:
				"Change a SCIM group mapping's role through the organisation auth settings API (organisation API key, organisation_auth.update scope). The /scim/workspaces tools can't update, and a mapping id from that set doesn't work here; get the id from list_scim_group_mappings. This changes access for every group member; workspace and group stay as they are. Repeating a role is safe. Returns the mapping.",
			inputSchema: UPDATE_SCIM_GROUP_MAPPING_INPUT,
			annotations: POLICY_WRITE_ANNOTATIONS,
		},
		async ({ id, role }) =>
			jsonResult(
				await service.organisation.updateScimGroupMapping(id, { role }),
			),
	);
	server.registerTool(
		"delete_scim_group_mapping",
		{
			description:
				"Delete a SCIM group mapping through the organisation auth settings API (organisation API key, organisation_auth.update scope), so the group stops granting that workspace role. Use it for ids from list_scim_group_mappings; a mapping id from the /scim/workspaces set doesn't work here (use delete_scim_workspace_mapping). Other mappings, the SCIM group and the workspace are not deleted.",
			inputSchema: SCIM_MAPPING_LOOKUP,
		},
		async ({ id }) =>
			jsonResult(await service.organisation.deleteScimGroupMapping(id)),
	);
}
