import { oauthMetadataSecrets } from "../lib/secret-shapes.js";
import { BaseService } from "./base.service.js";
import type { SecretMapping } from "./shared.types.js";

// ===== Types =====

export interface McpIntegration {
	id: string;
	name: string;
	slug: string;
	description?: string | null;
	tags?: Record<string, string> | null;
	owner_id: string;
	workspace_id?: string;
	status: "active" | "archived";
	url: string;
	auth_type: string;
	transport: string;
	type?: "workspace" | "organisation";
	configurations?: Record<string, unknown>;
	global_workspace_access?: unknown;
	secret_mappings?: SecretMapping[];
	workspaces_count?: number | null;
	created_at: string;
	last_updated_at: string | null;
	object: "mcp-integration";
}

export interface ListMcpIntegrationsResponse {
	object: "list";
	total: number;
	has_more: boolean;
	data: McpIntegration[];
}

export interface ListMcpIntegrationsParams {
	current_page?: number;
	page_size?: number;
	organisation_id?: string;
	type?: "workspace" | "organisation" | "all";
	workspace_id?: string;
	search?: string;
	tags?: Record<string, string>;
}

export interface CreateMcpIntegrationRequest {
	name: string;
	url: string;
	auth_type: string;
	transport: string;
	slug?: string;
	description?: string;
	organisation_id?: string;
	workspace_id?: string;
	configurations?: Record<string, unknown> & {
		custom_headers?: Record<string, string>;
	};
	secret_mappings?: SecretMapping[];
	tags?: Record<string, string> | null;
}

export interface CreateMcpIntegrationResponse {
	id: string;
	slug: string;
}

export interface UpdateMcpIntegrationRequest {
	name?: string;
	description?: string;
	url?: string;
	auth_type?: string;
	transport?: string;
	configurations?: Record<string, unknown> & {
		custom_headers?: Record<string, string>;
	};
	secret_mappings?: SecretMapping[];
	tags?: Record<string, string> | null;
}

// Sub-resource: Capabilities
export interface McpIntegrationCapability {
	name: string;
	type: "tool" | "prompt" | "resource" | "resource_template";
	enabled: boolean;
	description?: string | null;
	input_schema?: Record<string, unknown> | null;
	output_schema?: Record<string, unknown> | null;
	uri_template?: string | null;
	mime_type?: string | null;
	created_at?: string;
	last_updated_at?: string | null;
}

export interface McpIntegrationCapabilityCounts {
	tools: { total: number; enabled: number };
	prompts: { total: number; enabled: number };
	resources: { total: number; enabled: number };
	resource_templates: { total: number; enabled: number };
}

export interface ListMcpIntegrationCapabilitiesResponse {
	object: "list";
	counts: McpIntegrationCapabilityCounts;
	total: number;
	has_more: boolean;
	data: McpIntegrationCapability[];
}

export interface UpdateMcpIntegrationCapabilitiesRequest {
	capabilities: Array<{
		name: string;
		type: "tool" | "prompt" | "resource";
		enabled: boolean;
	}>;
}

// Sub-resource: Workspaces
export interface McpIntegrationWorkspace {
	id: string;
	enabled: boolean;
	status: string;
	created_at: string;
	last_updated_at: string;
}

export interface ListMcpIntegrationWorkspacesResponse {
	workspaces: McpIntegrationWorkspace[];
	global_workspace_access: unknown;
	object: "integration";
}

export interface UpdateMcpIntegrationWorkspacesRequest {
	workspaces: Array<{
		id: string;
		enabled: boolean;
	}>;
	global_workspace_access?: { enabled: boolean };
	override_existing_workspace_access?: boolean;
}

// Sub-resource: Metadata
export interface McpIntegrationMetadata {
	server_name: string | null;
	server_version: string | null;
	title: string | null;
	description: string | null;
	website_url: string | null;
	icons: unknown;
	protocol_version: string | null;
	capability_flags: unknown;
	instructions: string | null;
	sync_status: "pending" | "synced" | "error";
	last_synced_at: string | null;
	sync_error: string | null;
	object: "metadata";
}

/**
 * What an MCP integration write must keep out of errors and logs.
 * secret_mappings only names references, and its name would mask them.
 */
export function mcpIntegrationSecrets(
	data: CreateMcpIntegrationRequest | UpdateMcpIntegrationRequest,
): unknown {
	const { secret_mappings: _references, configurations, ...sent } = data;
	const { oauth_metadata, ...settings } = configurations ?? {};
	return {
		...sent,
		configurations: settings,
		oauth: oauthMetadataSecrets(oauth_metadata),
	};
}

// ===== Service =====

export class McpIntegrationsService extends BaseService {
	async listMcpIntegrations(
		params?: ListMcpIntegrationsParams,
	): Promise<ListMcpIntegrationsResponse> {
		return this.get<ListMcpIntegrationsResponse>("/mcp-integrations", {
			current_page: params?.current_page,
			page_size: params?.page_size,
			organisation_id: params?.organisation_id,
			type: params?.type,
			workspace_id: params?.workspace_id,
			tags:
				params?.tags === undefined ? undefined : JSON.stringify(params.tags),
			search: params?.search,
		});
	}

	async createMcpIntegration(
		data: CreateMcpIntegrationRequest,
	): Promise<CreateMcpIntegrationResponse> {
		return this.post<CreateMcpIntegrationResponse>(
			"/mcp-integrations",
			data,
			mcpIntegrationSecrets(data),
		);
	}

	async getMcpIntegration(id: string): Promise<McpIntegration> {
		return this.get<McpIntegration>(
			`/mcp-integrations/${this.encodePathSegment(id)}`,
		);
	}

	async updateMcpIntegration(
		id: string,
		data: UpdateMcpIntegrationRequest,
	): Promise<{ success: boolean }> {
		await this.put(
			`/mcp-integrations/${this.encodePathSegment(id)}`,
			data,
			undefined,
			mcpIntegrationSecrets(data),
		);
		return { success: true };
	}

	async deleteMcpIntegration(id: string): Promise<{ success: boolean }> {
		await this.delete(`/mcp-integrations/${this.encodePathSegment(id)}`);
		return { success: true };
	}

	async getMcpIntegrationMetadata(id: string): Promise<McpIntegrationMetadata> {
		return this.get<McpIntegrationMetadata>(
			`/mcp-integrations/${this.encodePathSegment(id)}/metadata`,
		);
	}

	async listMcpIntegrationCapabilities(
		id: string,
		params?: {
			current_page?: number;
			page_size?: number;
			type?: McpIntegrationCapability["type"];
		},
	): Promise<ListMcpIntegrationCapabilitiesResponse> {
		return this.get<ListMcpIntegrationCapabilitiesResponse>(
			`/mcp-integrations/${this.encodePathSegment(id)}/capabilities`,
			{
				// Zero-based tool input; the endpoint takes a 1-based page.
				page:
					params?.current_page === undefined
						? undefined
						: params.current_page + 1,
				page_size: params?.page_size,
				type: params?.type,
			},
		);
	}

	async updateMcpIntegrationCapabilities(
		id: string,
		data: UpdateMcpIntegrationCapabilitiesRequest,
	): Promise<{ success: boolean }> {
		await this.put(
			`/mcp-integrations/${this.encodePathSegment(id)}/capabilities`,
			data,
		);
		return { success: true };
	}

	async listMcpIntegrationWorkspaces(
		id: string,
	): Promise<ListMcpIntegrationWorkspacesResponse> {
		return this.get<ListMcpIntegrationWorkspacesResponse>(
			`/mcp-integrations/${this.encodePathSegment(id)}/workspaces`,
		);
	}

	async updateMcpIntegrationWorkspaces(
		id: string,
		data: UpdateMcpIntegrationWorkspacesRequest,
	): Promise<{ success: boolean }> {
		await this.put(
			`/mcp-integrations/${this.encodePathSegment(id)}/workspaces`,
			data,
		);
		return { success: true };
	}
}
