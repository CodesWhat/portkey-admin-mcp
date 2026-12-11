import type { McpServer } from "@modelcontextprotocol/server";
import {
	UpdateDataPlaneEnforcementsRequestSchema,
	UpdateLogExportEnforcementsRequestSchema,
	UpdateMetadataSchemaEnforcementsRequestSchema,
	UpdateOrganisationSettingsRequestSchema,
	UpdateUserApiKeyEnforcementsRequestSchema,
} from "../schemas/contracts/organisation.contract.js";
import type { PortkeyService } from "../services/index.js";
import { jsonResult } from "./utils.js";

const EMPTY_INPUT = {};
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
		async (params) =>
			jsonResult(await service.organisation.updateOrganisationSettings(params)),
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
}
