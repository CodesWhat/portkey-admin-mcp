import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { redactUrlUserinfo } from "../lib/credential-redaction.js";
import {
	CurrentPageSchema,
	PageSizeSchema,
	pageSizeSchema,
} from "../lib/schemas.js";
import type { PortkeyService } from "../services/index.js";
import type {
	McpServerUserAccess,
	McpServer as PortkeyMcpServer,
	TestMcpServerResponse,
} from "../services/mcp-servers.service.js";
import { resourceTagsSchema } from "./tags.schemas.js";
import { formatFullName, jsonResult } from "./utils.js";

const MCP_SERVERS_TOOL_SCHEMAS = {
	listMcpServers: {
		tags: resourceTagsSchema
			.optional()
			.describe("Match resources carrying all supplied tags"),
		current_page: CurrentPageSchema,
		page_size: PageSizeSchema.describe("Number of results per page (max 100)"),
		workspace_id: z.string().optional().describe("Filter by workspace ID"),
		id: z
			.string()
			.optional()
			.describe("Filter by MCP server ID, or several IDs separated by commas"),
		search: z
			.string()
			.max(255)
			.optional()
			.describe("Search MCP servers (up to 255 characters)"),
	},
	createMcpServer: {
		tags: resourceTagsSchema
			.nullable()
			.optional()
			.describe(
				"Key-value tags. Replaces existing tags; pass null to clear. Keys allow letters, numbers, underscores, and hyphens",
			),
		name: z.string().describe("Display name for the MCP server"),
		mcp_integration_id: z
			.string()
			.describe("ID or slug of the MCP integration this server belongs to"),
		slug: z
			.string()
			.optional()
			.describe("Custom slug. Auto-generated if omitted"),
		description: z
			.string()
			.optional()
			.describe("Description of the MCP server"),
		workspace_id: z
			.string()
			.optional()
			.describe(
				"Workspace ID or slug; required with an organisation admin API key",
			),
	},
	getMcpServer: {
		id: z.string().describe("The MCP server ID or slug to retrieve"),
	},
	updateMcpServer: {
		tags: resourceTagsSchema
			.nullable()
			.optional()
			.describe(
				"Key-value tags. Replaces existing tags; pass null to clear. Keys allow letters, numbers, underscores, and hyphens",
			),
		id: z.string().describe("The MCP server ID or slug to update"),
		name: z.string().optional().describe("New display name"),
		description: z.string().optional().describe("New description"),
	},
	deleteMcpServer: {
		id: z.string().describe("The MCP server ID or slug to delete"),
	},
	testMcpServer: {
		id: z.string().describe("The MCP server ID or slug to test"),
	},
	listMcpServerCapabilities: {
		id: z.string().describe("The MCP server ID or slug"),
		current_page: CurrentPageSchema,
		page_size: pageSizeSchema(500).describe(
			"Number of results per page, from 1 through 500; defaults to 100",
		),
		type: z
			.enum(["tool", "prompt", "resource", "resource_template"])
			.optional()
			.describe("Only return capabilities of this type"),
	},
	updateMcpServerCapabilities: {
		id: z.string().describe("The MCP server ID or slug"),
		capabilities: z
			.array(
				z.object({
					name: z.string().describe("Capability name"),
					type: z
						.enum(["tool", "prompt", "resource"])
						.describe("Capability type"),
					enabled: z.boolean().describe("Whether to enable the capability"),
				}),
			)
			.min(1)
			.describe("Array of capability updates"),
	},
	listMcpServerUserAccess: {
		id: z.string().describe("The MCP server ID or slug"),
		current_page: CurrentPageSchema,
		page_size: pageSizeSchema(500).describe(
			"Number of results per page, from 1 through 500; defaults to 100",
		),
		search: z.string().optional().describe("Search by user name or email"),
	},
	updateMcpServerUserAccess: {
		id: z.string().describe("The MCP server ID or slug"),
		users: z
			.array(
				z.object({
					user_id: z.string().describe("User ID"),
					enabled: z.boolean().describe("Whether user has access"),
				}),
			)
			.min(1)
			.optional()
			.describe("Array of user access updates"),
		default_user_access: z
			.enum(["allow", "deny"])
			.optional()
			.describe(
				"Server default for users without an explicit override. Provide this, users, or both",
			),
	},
	listMcpServerConnections: {
		id: z.string().describe("MCP server ID or slug whose connections to list"),
		user_id: z
			.string()
			.uuid()
			.optional()
			.describe(
				"User UUID to filter; user-scoped keys default to their own user when omitted",
			),
		workspace_id: z
			.string()
			.optional()
			.describe(
				"Workspace ID or slug; required with an organisation admin API key",
			),
		current_page: CurrentPageSchema.describe(
			"Zero-based results page; defaults to 0",
		),
		page_size: pageSizeSchema(500).describe(
			"Connections per page, from 1 through 500; defaults to 100",
		),
	},
	disconnectMcpServerConnection: {
		id: z
			.string()
			.describe("MCP server ID or slug containing the active connection"),
		user_id: z
			.string()
			.uuid()
			.optional()
			.describe(
				"User UUID to disconnect; required with service keys and derived from user keys when omitted",
			),
		workspace_id: z
			.string()
			.optional()
			.describe(
				"Workspace ID or slug; required with an organisation admin API key",
			),
	},
} as const;

const updateMcpServerUserAccessSchema = z
	.object(MCP_SERVERS_TOOL_SCHEMAS.updateMcpServerUserAccess)
	.refine(
		(value) =>
			value.users !== undefined || value.default_user_access !== undefined,
		{
			message: "Provide users, default_user_access, or both",
			path: ["users"],
		},
	);

function formatMcpServer(server: PortkeyMcpServer): {
	id: string;
	name: string;
	slug: string;
	description?: string | null;
	tags?: Record<string, string> | null;
	mcp_integration_id: string;
	mcp_integration_slug?: string | null;
	mcp_integration_url?: string | null;
	mcp_integration_details?: {
		id: string;
		slug: string;
		status: string;
		url: string;
		transport: string;
		auth_type: string;
		configuration_keys?: string[];
	} | null;
	status: "active" | "archived";
	created_at: string;
	workspace_id?: string | null;
	workspace_name?: string | null;
	workspace_slug?: string | null;
	auth_type?: string;
	url?: string;
	organisation_id?: string;
	owner_id?: string;
} {
	const details = server.mcp_integration_details;
	return {
		id: server.id,
		name: server.name,
		slug: server.slug,
		description: server.description,
		tags: server.tags,
		mcp_integration_id: server.mcp_integration_id,
		mcp_integration_slug: server.mcp_integration_slug,
		mcp_integration_url: redactUrlUserinfo(server.mcp_integration_url),
		// Configuration values can hold credentials, so only key names go out.
		mcp_integration_details: details
			? {
					id: details.id,
					slug: details.slug,
					status: details.status,
					url: redactUrlUserinfo(details.url),
					transport: details.transport,
					auth_type: details.auth_type,
					configuration_keys: details.configurations
						? Object.keys(details.configurations)
						: undefined,
				}
			: details,
		status: server.status,
		created_at: server.created_at,
		workspace_id: server.workspace_id,
		workspace_name: server.workspace_name,
		workspace_slug: server.workspace_slug,
		auth_type: server.auth_type,
		url: redactUrlUserinfo(server.url),
		organisation_id: server.organisation_id,
		owner_id: server.owner_id,
	};
}

function formatMcpServerTest(result: TestMcpServerResponse): {
	success: boolean;
	server_name?: string;
	url?: string;
	status_code?: number;
	response_time_ms?: number;
	error?: string;
} {
	return {
		success: result.success,
		server_name: result.server_name,
		url: redactUrlUserinfo(result.url),
		status_code: result.status_code,
		response_time_ms: result.response_time_ms,
		error: result.error,
	};
}

function formatMcpServerUserAccess(user: McpServerUserAccess): {
	user_id: string;
	name: string;
	enabled: boolean;
	has_override: boolean;
	connection_status: string;
} {
	return {
		user_id: user.user_id,
		name: formatFullName(user.first_name, user.last_name),
		enabled: user.enabled,
		has_override: user.has_override,
		connection_status: user.connection_status,
	};
}

export function registerMcpServersTools(
	server: McpServer,
	service: PortkeyService,
): void {
	server.registerTool(
		"list_mcp_server_connections",
		{
			description:
				"List active connection records for one Portkey-managed MCP server, including user, connected state, and connection timestamps. Use it to audit sessions or identify the user/workspace before disconnect_mcp_server_connection; service keys can list all users, while user keys default to their own user. Organisation admin keys must provide workspace_id. This reads live connection state and does not test upstream server reachability (use test_mcp_server for that).",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.listMcpServerConnections,
			annotations: {
				title: "List MCP Server Connections",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (params) => {
			const result = await service.mcpServers.listMcpServerConnections(
				params.id,
				{
					user_id: params.user_id,
					workspace_id: params.workspace_id,
					current_page: params.current_page,
					page_size: params.page_size,
				},
			);
			return jsonResult({
				total: result.total,
				has_more: result.has_more,
				connections: result.data,
			});
		},
	);

	server.registerTool(
		"disconnect_mcp_server_connection",
		{
			description:
				"Disconnect one user's active session from a Portkey-managed MCP server. This immediately ends that connection but does not revoke future access; use update_mcp_server_user_access when access itself should be removed. Provide user_id with service keys (user keys derive it), and workspace_id with organisation admin keys. Inspect list_mcp_server_connections first when the target is uncertain.",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.disconnectMcpServerConnection,
			annotations: {
				title: "Disconnect MCP Server Connection",
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (params) => {
			const result = await service.mcpServers.disconnectMcpServerConnection(
				params.id,
				{
					user_id: params.user_id,
					workspace_id: params.workspace_id,
				},
			);
			return jsonResult({
				message: `Disconnected MCP server connection for "${params.id}"`,
				...result,
			});
		},
	);

	server.registerTool(
		"list_mcp_servers",
		{
			description:
				"List MCP servers in the organization. Returns paginated server records, including workspace, auth type and gateway URL, plus total for discovering server IDs; use get_mcp_server for one server's details and list_mcp_integrations for the parent integration.",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.listMcpServers,
		},
		async (params) => {
			const result = await service.mcpServers.listMcpServers(params);
			return jsonResult({
				total: result.total,
				servers: result.data.map(formatMcpServer),
			});
		},
	);

	server.registerTool(
		"create_mcp_server",
		{
			description:
				"Create an MCP server under an existing integration. Registers the server and returns the new id and slug; use list_mcp_integrations first to find the parent integration, then capabilities or access tools to configure it.",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.createMcpServer,
		},
		async (params) => {
			const result = await service.mcpServers.createMcpServer(params);
			return jsonResult({
				message: `Successfully created MCP server "${params.name}"`,
				id: result.id,
				slug: result.slug,
			});
		},
	);

	server.registerTool(
		"get_mcp_server",
		{
			description:
				"Retrieve one MCP server by id or slug. Returns server details including the parent integration, workspace id, status, and created time; use get_mcp_server for the server record, and get_mcp_integration for the parent integration's URL, auth, and transport configuration.",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.getMcpServer,
		},
		async (params) => {
			const mcpServer = await service.mcpServers.getMcpServer(params.id);
			return jsonResult(formatMcpServer(mcpServer));
		},
	);

	server.registerTool(
		"update_mcp_server",
		{
			description:
				"Update an MCP server's name, description, or tags. Changes apply immediately, but URL and auth live on the parent integration, so use update_mcp_integration for those fields.",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.updateMcpServer,
		},
		async (params) => {
			const { id, ...data } = params;
			await service.mcpServers.updateMcpServer(id, data);
			return jsonResult({
				message: `Successfully updated MCP server "${id}"`,
				success: true,
			});
		},
	);

	server.registerTool(
		"delete_mcp_server",
		{
			description:
				"Delete an MCP server instance. This is irreversible, removes connected users' access immediately, and should be used only after confirming no workflows depend on the server.",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.deleteMcpServer,
		},
		async (params) => {
			await service.mcpServers.deleteMcpServer(params.id);
			return jsonResult({
				message: `Successfully deleted MCP server "${params.id}"`,
				success: true,
			});
		},
	);

	server.registerTool(
		"test_mcp_server",
		{
			description:
				"Test connectivity to an MCP server. Sends a live check and returns success, response time, HTTP status, and any error; use this before changing configuration or when diagnosing reachability.",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.testMcpServer,
		},
		async (params) => {
			const result = await service.mcpServers.testMcpServer(params.id);
			return jsonResult(formatMcpServerTest(result));
		},
	);

	server.registerTool(
		"list_mcp_server_capabilities",
		{
			description:
				"List capabilities exposed by an MCP server instance. Returns total, counts by type and the current tool, resource, and prompt surface; use this instead of the integration-level capability list when you need server-specific exposure.",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.listMcpServerCapabilities,
		},
		async (params) => {
			const result = await service.mcpServers.listMcpServerCapabilities(
				params.id,
				{
					current_page: params.current_page,
					page_size: params.page_size,
					type: params.type,
				},
			);
			return jsonResult({
				total: result.total,
				has_more: result.has_more,
				counts: result.counts,
				capabilities: result.data,
			});
		},
	);

	server.registerTool(
		"update_mcp_server_capabilities",
		{
			description:
				"Enable or disable capabilities on an MCP server. Changes take effect immediately and override the integration-level settings for this server; use list_mcp_server_capabilities first to inspect the current surface.",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.updateMcpServerCapabilities,
		},
		async (params) => {
			await service.mcpServers.updateMcpServerCapabilities(params.id, {
				capabilities: params.capabilities,
			});
			return jsonResult({
				message: `Successfully updated capabilities for MCP server "${params.id}"`,
				success: true,
			});
		},
	);

	server.registerTool(
		"list_mcp_server_user_access",
		{
			description:
				"List per-user access for an MCP server. Returns the default access mode, override flags, and connection status so you can audit who can use it; use before update_mcp_server_user_access.",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.listMcpServerUserAccess,
		},
		async (params) => {
			const result = await service.mcpServers.listMcpServerUserAccess(
				params.id,
				{
					current_page: params.current_page,
					page_size: params.page_size,
					search: params.search,
				},
			);
			return jsonResult({
				default_user_access: result.default_user_access,
				total: result.total,
				has_more: result.has_more,
				users: result.data.map(formatMcpServerUserAccess),
			});
		},
	);

	server.registerTool(
		"update_mcp_server_user_access",
		{
			description:
				"Grant or revoke individual user access to an MCP server, and/or set the server default (default_user_access) for users without an override. Changes take effect immediately and override the default access setting for the selected users; use list_mcp_server_user_access first if you need the current state.",
			inputSchema: MCP_SERVERS_TOOL_SCHEMAS.updateMcpServerUserAccess,
		},
		async (rawParams) => {
			const params = updateMcpServerUserAccessSchema.parse(rawParams);
			await service.mcpServers.updateMcpServerUserAccess(params.id, {
				...(params.users !== undefined ? { user_access: params.users } : {}),
				...(params.default_user_access !== undefined
					? { default_user_access: params.default_user_access }
					: {}),
			});
			return jsonResult({
				message: `Successfully updated user access for MCP server "${params.id}"`,
				success: true,
			});
		},
	);
}
