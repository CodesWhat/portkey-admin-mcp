import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { assertNoRedactedMarkers } from "../lib/credential-redaction.js";
import {
	CurrentPageSchema,
	numberInput,
	PageSizeSchema,
} from "../lib/schemas.js";
import type { PortkeyService } from "../services/index.js";
import type {
	AnalyticsGroup,
	PortkeyUser,
	UserInvite,
} from "../services/users.service.js";
import { inviteSecrets } from "../services/users.service.js";
import {
	CREATE_MARKER_HINT,
	formatFullName,
	jsonResult,
	scrubWriteErrors,
} from "./utils.js";

const USERS_TOOL_SCHEMAS = {
	listAllUsers: {
		current_page: CurrentPageSchema,
		page_size: PageSizeSchema.describe("Number of results per page (max 100)"),
		role: z
			.enum(["admin", "member", "owner"])
			.optional()
			.describe("Filter by organisation role"),
		email: z.string().email().optional().describe("Filter by exact email"),
	},
	inviteUser: {
		email: z.string().email().describe("Email address of the user to invite"),
		role: z
			.enum(["admin", "member"])
			.describe(
				"Organization-level role: 'admin' for full access, 'member' for limited access",
			),
		first_name: z.string().optional().describe("User's first name"),
		last_name: z.string().optional().describe("User's last name"),
		workspaces: z
			.array(
				z.object({
					id: z
						.string()
						.describe(
							"Workspace ID/slug where the user will be granted access",
						),
					role: z
						.enum(["admin", "member", "manager"])
						.describe(
							"Workspace-level role: 'admin' for full access, 'manager' for workspace management, 'member' for basic access",
						),
				}),
			)
			.describe(
				"List of workspaces and corresponding roles to grant to the user",
			),
		workspace_api_key_details: z
			.object({
				name: z
					.string()
					.optional()
					.describe("Name of the API key to be created"),
				expiry: z
					.string()
					.optional()
					.describe("Expiration date for the API key (ISO8601 format)"),
				metadata: z
					.record(z.string(), z.string())
					.optional()
					.describe("Additional metadata key-value pairs for the API key"),
				scopes: z
					.array(z.string())
					.describe("List of permission scopes for the API key"),
			})
			.optional()
			.describe("Optional API key to be created for the user"),
	},
	getUserStats: {
		time_of_generation_min: z
			.string()
			.describe(
				"Start time for the analytics period (ISO8601 format, e.g., '2024-01-01T00:00:00Z')",
			),
		time_of_generation_max: z
			.string()
			.describe(
				"End time for the analytics period (ISO8601 format, e.g., '2024-02-01T00:00:00Z')",
			),
		total_units_min: numberInput(z.number().positive())
			.optional()
			.describe("Minimum number of total tokens to filter by"),
		total_units_max: numberInput(z.number().positive())
			.optional()
			.describe("Maximum number of total tokens to filter by"),
		cost_min: numberInput(z.number().positive())
			.optional()
			.describe("Minimum cost in cents to filter by"),
		cost_max: numberInput(z.number().positive())
			.optional()
			.describe("Maximum cost in cents to filter by"),
		status_code: z
			.string()
			.optional()
			.describe("Filter by specific HTTP status codes (comma-separated)"),
		virtual_keys: z
			.string()
			.optional()
			.describe("Filter by specific virtual key slugs (comma-separated)"),
		page_size: PageSizeSchema.describe("Number of results per page (max 100)"),
	},
	getUser: {
		user_id: z.string().describe("The user ID to retrieve"),
	},
	updateUser: {
		user_id: z.string().describe("The user ID to update"),
		first_name: z.string().optional().describe("New first name"),
		last_name: z.string().optional().describe("New last name"),
		role: z
			.enum(["admin", "member"])
			.optional()
			.describe("New organization-level role"),
	},
	deleteUser: {
		user_id: z.string().describe("The user ID to delete"),
	},
	listUserInvites: {
		current_page: CurrentPageSchema,
		page_size: PageSizeSchema.describe("Number of results per page (max 100)"),
		role: z
			.enum(["admin", "member"])
			.optional()
			.describe("Filter invitations by organisation role"),
		email: z.string().email().optional().describe("Filter by invited email"),
		status: z
			.enum(["pending", "cancelled", "accepted", "expired"])
			.optional()
			.describe("Filter invitations by lifecycle status"),
	},
	getUserInvite: {
		invite_id: z.string().describe("The invite ID to retrieve"),
	},
	deleteUserInvite: {
		invite_id: z.string().describe("The invite ID to delete"),
	},
	resendUserInvite: {
		invite_id: z.string().describe("The invite ID to resend"),
	},
} as const;

function formatUser(user: PortkeyUser): {
	id: string;
	name: string;
	email: string;
	role: string;
	created_at: string;
	last_updated_at: string;
	workspace_ids?: string[];
} {
	return {
		id: user.id,
		name: formatFullName(user.first_name, user.last_name),
		email: user.email,
		role: user.role,
		created_at: user.created_at,
		last_updated_at: user.last_updated_at,
		...(user.workspace_ids !== undefined && {
			workspace_ids: user.workspace_ids,
		}),
	};
}

function formatUserInvite(invite: UserInvite): {
	id: string;
	email: string;
	role: string;
	status: string;
	created_at: string;
	expires_at: string;
	accepted_at?: string;
	invited_by?: string;
} {
	return {
		id: invite.id,
		email: invite.email,
		role: invite.role,
		status: invite.status,
		created_at: invite.created_at,
		expires_at: invite.expires_at,
		...(invite.accepted_at !== undefined && {
			accepted_at: invite.accepted_at,
		}),
		...(invite.invited_by !== undefined && { invited_by: invite.invited_by }),
	};
}

function formatUserAnalyticsGroup(group: AnalyticsGroup): {
	user: string;
	requests: string;
	cost: string;
} {
	return {
		user: group.user,
		requests: group.requests,
		cost: group.cost,
	};
}

export function registerUsersTools(
	server: McpServer,
	service: PortkeyService,
): void {
	// List all users tool
	server.registerTool(
		"list_all_users",
		{
			description:
				"List accepted org users with id, name, email, role, workspace_ids, and timestamps. Use this to find a user_id before get_user, update_user, delete_user, or add_workspace_member; use list_user_invites for pending invitations.",
			inputSchema: USERS_TOOL_SCHEMAS.listAllUsers,
		},
		async (params) => {
			const users = await service.users.listUsers({
				current_page: params.current_page,
				page_size: params.page_size,
				role: params.role,
				email: params.email,
			});
			return jsonResult({
				total: users.total,
				users: users.data.map(formatUser),
			});
		},
	);

	// Invite user tool
	server.registerTool(
		"invite_user",
		{
			description:
				"Invite a new org user and optionally provision workspace access and an API key in one call. Workspace assignments apply only after acceptance; use add_workspace_member or update_workspace_member later for follow-up changes.",
			inputSchema: USERS_TOOL_SCHEMAS.inviteUser,
		},
		async (params) => {
			// Audit logs mask credential-named metadata keys, so a replayed body
			// would store the mask.
			assertNoRedactedMarkers(
				{
					workspace_api_key_details: {
						metadata: params.workspace_api_key_details?.metadata,
					},
				},
				CREATE_MARKER_HINT,
			);
			const result = await scrubWriteErrors(inviteSecrets(params), () =>
				service.users.inviteUser(params),
			);
			return jsonResult({
				message: `Successfully invited ${params.email} as ${params.role}`,
				invite_id: result.id,
				invite_link: result.invite_link,
			});
		},
	);

	// User analytics tool
	server.registerTool(
		"get_user_stats",
		{
			description:
				"Return per-user request and cost analytics for a required time range. This is usage-by-user, not population metrics; use get_users_analytics for active-user or cohort trends.",
			inputSchema: USERS_TOOL_SCHEMAS.getUserStats,
		},
		async (params) => {
			const stats = await service.users.getUserGroupedData(params);
			return jsonResult({
				total_users: stats.total,
				users: stats.data.map(formatUserAnalyticsGroup),
			});
		},
	);

	// Phase 1: Get user tool
	server.registerTool(
		"get_user",
		{
			description:
				"Get one accepted user by id and return their profile, role, workspace_ids, and timestamps. Use list_all_users to find the id if you only have a name or email, and get_user_invite for pending invitations.",
			inputSchema: USERS_TOOL_SCHEMAS.getUser,
		},
		async (params) => {
			const user = await service.users.getUser(params.user_id);
			return jsonResult(formatUser(user));
		},
	);

	// Phase 1: Update user tool
	server.registerTool(
		"update_user",
		{
			description:
				"Update a user's first name, last name, or organization role by id. Email and workspace roles are not editable here; use update_workspace_member for workspace membership changes.",
			inputSchema: USERS_TOOL_SCHEMAS.updateUser,
		},
		async (params) => {
			const { user_id, ...updateData } = params;
			const user = await service.users.updateUser(user_id, updateData);
			return jsonResult({
				message: "Successfully updated user",
				user: formatUser(user),
			});
		},
	);

	// Phase 1: Delete user tool
	server.registerTool(
		"delete_user",
		{
			description:
				"Delete a user from the org by id. This is permanent, removes org and workspace memberships, revokes API keys, and ends active sessions; use delete_user_invite for pending invites instead.",
			inputSchema: USERS_TOOL_SCHEMAS.deleteUser,
		},
		async (params) => {
			await service.users.deleteUser(params.user_id);
			return jsonResult({
				message: `Successfully deleted user ${params.user_id}`,
				success: true,
			});
		},
	);

	// Phase 1: List user invites tool
	server.registerTool(
		"list_user_invites",
		{
			description:
				"List pending and sent invitations with id, email, role, status, and expiry. Use this to check invite state; use list_all_users for users who already accepted.",
			inputSchema: USERS_TOOL_SCHEMAS.listUserInvites,
		},
		async (params) => {
			const invites = await service.users.listUserInvites({
				current_page: params.current_page,
				page_size: params.page_size,
				role: params.role,
				email: params.email,
				status: params.status,
			});
			return jsonResult({
				total: invites.total,
				invites: invites.data.map(formatUserInvite),
			});
		},
	);

	// Phase 1: Get user invite tool
	server.registerTool(
		"get_user_invite",
		{
			description:
				"Get one invitation by invite id and return its email, role, status, and expiry. Use this for pending invites only; use get_user for accepted users.",
			inputSchema: USERS_TOOL_SCHEMAS.getUserInvite,
		},
		async (params) => {
			const invite = await service.users.getUserInvite(params.invite_id);
			return jsonResult(formatUserInvite(invite));
		},
	);

	// Phase 1: Delete user invite tool
	server.registerTool(
		"delete_user_invite",
		{
			description:
				"Delete a pending invite and revoke its invite link. This does not affect existing users; use delete_user for full user removal.",
			inputSchema: USERS_TOOL_SCHEMAS.deleteUserInvite,
		},
		async (params) => {
			await service.users.deleteUserInvite(params.invite_id);
			return jsonResult({
				message: `Successfully deleted invite ${params.invite_id}`,
				success: true,
			});
		},
	);

	// Phase 1: Resend user invite tool
	server.registerTool(
		"resend_user_invite",
		{
			description:
				"Resend the email for a pending invite that has not been accepted, unlike invite_user which creates a new invite. This sends a fresh email without modifying the invite record, expiry, or role, and returns the invite_link when Portkey provides one. The link is a credential and is exposed to this MCP transcript, so treat it like invite_user's; use get_user_invite first if you are unsure whether the invite still exists and list_user_invites to discover invite_ids.",
			inputSchema: USERS_TOOL_SCHEMAS.resendUserInvite,
		},
		async (params) => {
			const result = await service.users.resendUserInvite(params.invite_id);
			return jsonResult({
				message: `Successfully resent invite ${params.invite_id}`,
				success: true,
				...(result.invite_link !== undefined && {
					invite_link: result.invite_link,
				}),
			});
		},
	);
}
