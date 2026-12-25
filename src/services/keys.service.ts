import { vertexSecrets } from "../lib/secret-shapes.js";
import { BaseService } from "./base.service.js";
import type { SecretMapping } from "./shared.types.js";

// Virtual Key Types
export interface VirtualKeyRateLimit {
	type: "requests" | "tokens";
	unit: "rpd" | "rph" | "rpm" | "rps" | "rpw";
	value: number;
}

export interface VirtualKeyDeploymentConfig {
	apiVersion: string;
	deploymentName: string;
	alias?: string;
	is_default?: boolean;
}

export interface VirtualKeyUsageLimits {
	type: "cost" | "tokens";
	alert_threshold: number;
	credit_limit: number;
	periodic_reset: "monthly" | "weekly" | string | null;
	periodic_reset_days?: number | null;
	next_usage_reset_at?: string | null;
}

export interface VirtualKey {
	name: string;
	note: string | null;
	status: "active" | "exhausted";
	usage_limits: VirtualKeyUsageLimits | null;
	reset_usage: number | null;
	created_at: string;
	slug: string;
	model_config: Record<string, unknown>;
	rate_limits: VirtualKeyRateLimit[] | null;
	expires_at?: string | null;
	secret_mappings?: SecretMapping[];
	object: "virtual-key";
}

export interface ListVirtualKeysResponse {
	object: "list";
	total: number;
	data: VirtualKey[];
}

// Phase 2: Virtual Key Create/Update Types
export interface CreateVirtualKeyRequest {
	name: string;
	provider: string;
	key?: string;
	note?: string | null;
	workspace_id?: string;
	apiVersion?: string | null;
	resourceName?: string | null;
	deploymentName?: string | null;
	deploymentConfig?: VirtualKeyDeploymentConfig[];
	usage_limits?: Partial<VirtualKeyUsageLimits>;
	rate_limits?: VirtualKeyRateLimit[];
	expires_at?: string;
	secret_mappings?: SecretMapping[];
	awsAuthType?: string;
	awsAccessKeyId?: string;
	awsSecretAccessKey?: string;
	awsRegion?: string;
	awsRoleArn?: string;
	awsExternalId?: string;
	vertexProjectId?: string;
	vertexRegion?: string;
	vertexServiceAccountJson?: Record<string, unknown>;
	workersAiAccountId?: string;
}

/**
 * What a virtual key create must keep out of errors and logs. `key` and the AWS
 * external ID are listed under `secret` because their names don't say they are
 * one. secret_mappings only names references, and its name would mask them.
 */
export function virtualKeySecrets(
	data: CreateVirtualKeyRequest | UpdateVirtualKeyRequest,
): unknown {
	const {
		secret_mappings: _references,
		vertexServiceAccountJson: account,
		...sent
	} = data as CreateVirtualKeyRequest;
	return {
		sent,
		vertex: vertexSecrets(account),
		secret: [data.key, sent.awsExternalId],
	};
}

export interface CreateVirtualKeyResponse {
	success: boolean;
	data: {
		slug: string;
	};
}

export interface UpdateVirtualKeyRequest {
	name?: string;
	key?: string;
	note?: string | null;
	deploymentConfig?: VirtualKeyDeploymentConfig[];
	usage_limits?: Partial<VirtualKeyUsageLimits>;
	rate_limits?: VirtualKeyRateLimit[];
	secret_mappings?: SecretMapping[];
}

// Phase 2: API Key Types
export interface ApiKeyRateLimit {
	type: "requests" | "tokens";
	unit: "rpd" | "rph" | "rpm" | "rps" | "rpw";
	value: number;
}

export interface ApiKeyUsageLimits {
	type: "cost" | "tokens";
	credit_limit: number;
	periodic_reset: "monthly" | "weekly" | string | null;
	periodic_reset_days?: number | null;
	next_usage_reset_at?: string | null;
	alert_threshold: number;
}

export interface ApiKeyDefaults {
	metadata?: Record<string, string>;
	config_id?: string;
	allow_config_override?: boolean;
}

export interface ApiKeyRotationPolicy {
	rotation_period?: "weekly" | "monthly" | null;
	next_rotation_at?: string | null;
	key_transition_period_ms?: number;
}

export interface ApiKey {
	last_rotated_at?: string | null;
	id: string;
	key: string;
	name: string;
	description?: string;
	type: "organisation-service" | "workspace-service" | "workspace-user";
	organisation_id: string;
	workspace_id?: string;
	user_id?: string;
	status: "active" | "exhausted";
	created_at: string;
	last_updated_at: string;
	creation_mode: "ui" | "api" | "auto";
	rate_limits: ApiKeyRateLimit[] | null;
	usage_limits: ApiKeyUsageLimits | null;
	reset_usage: number | null;
	scopes: string[];
	defaults: ApiKeyDefaults | null;
	/** The config override flag, returned here as 0, 1 or null. */
	allow_config_override?: number | boolean | null;
	alert_emails: string[];
	expires_at: string | null;
	allowed_ips?: string[] | null;
	object: "api-key";
}

export interface ListApiKeysResponse {
	total: number;
	object: "list";
	data: ApiKey[];
}

export interface ListApiKeysParams {
	page_size?: number;
	current_page?: number;
	workspace_id?: string;
}

export interface CreateApiKeyRequest {
	name: string;
	description?: string;
	organisation_id?: string;
	workspace_id?: string;
	user_id?: string;
	rate_limits?: ApiKeyRateLimit[] | null;
	usage_limits?: Partial<ApiKeyUsageLimits>;
	scopes?: string[];
	defaults?: ApiKeyDefaults;
	alert_emails?: string[];
	expires_at?: string;
	allowed_ips?: string[] | null;
	rotation_policy?: ApiKeyRotationPolicy | null;
}

export interface CreateApiKeyResponse {
	id: string;
	key: string;
	object: "api-key";
}

export interface UpdateApiKeyRequest {
	name?: string;
	description?: string;
	rate_limits?: ApiKeyRateLimit[] | null;
	usage_limits?: Partial<ApiKeyUsageLimits>;
	reset_usage?: boolean;
	scopes?: string[];
	defaults?: ApiKeyDefaults;
	alert_emails?: string[];
	expires_at?: string | null;
	allowed_ips?: string[] | null;
	rotation_policy?: ApiKeyRotationPolicy | null;
}

export interface RotateApiKeyRequest {
	key_transition_period_ms?: number;
}

export interface RotateApiKeyResponse {
	id: string;
	key: string;
	key_transition_expires_at?: string;
}

export interface ListVirtualKeysParams {
	page_size?: number;
	current_page?: number;
}

export class KeysService extends BaseService {
	// Virtual Keys
	async listVirtualKeys(
		params?: ListVirtualKeysParams,
	): Promise<ListVirtualKeysResponse> {
		return this.get<ListVirtualKeysResponse>("/virtual-keys", {
			page_size: params?.page_size,
			current_page: params?.current_page,
		});
	}

	// Phase 2: Virtual Keys CRUD
	async createVirtualKey(
		data: CreateVirtualKeyRequest,
	): Promise<CreateVirtualKeyResponse> {
		return this.post<CreateVirtualKeyResponse>(
			"/virtual-keys",
			data,
			virtualKeySecrets(data),
		);
	}

	async getVirtualKey(slug: string): Promise<VirtualKey> {
		return this.get<VirtualKey>(
			`/virtual-keys/${this.encodePathSegment(slug)}`,
		);
	}

	async updateVirtualKey(
		slug: string,
		data: UpdateVirtualKeyRequest,
	): Promise<{ success: true }> {
		await this.put<Record<string, never>>(
			`/virtual-keys/${this.encodePathSegment(slug)}`,
			data,
			undefined,
			virtualKeySecrets(data),
		);
		return { success: true };
	}

	async deleteVirtualKey(slug: string): Promise<{ success: boolean }> {
		await this.delete(`/virtual-keys/${this.encodePathSegment(slug)}`);
		return { success: true };
	}

	// Phase 2: API Keys CRUD
	async createApiKey(
		type: "organisation" | "workspace",
		subType: "user" | "service",
		data: CreateApiKeyRequest,
		sentSecrets?: unknown,
	): Promise<CreateApiKeyResponse> {
		return this.post<CreateApiKeyResponse>(
			`/api-keys/${this.encodePathSegment(type)}/${this.encodePathSegment(subType)}`,
			data,
			sentSecrets,
		);
	}

	async listApiKeys(params?: ListApiKeysParams): Promise<ListApiKeysResponse> {
		return this.get<ListApiKeysResponse>("/api-keys", {
			page_size: params?.page_size,
			current_page: params?.current_page,
			workspace_id: params?.workspace_id,
		});
	}

	async getApiKey(id: string, options?: { reveal?: boolean }): Promise<ApiKey> {
		return this.get<ApiKey>(
			`/api-keys/${this.encodePathSegment(id)}`,
			options?.reveal ? { reveal: true } : undefined,
		);
	}

	async updateApiKey(
		id: string,
		data: UpdateApiKeyRequest,
		sentSecrets?: unknown,
	): Promise<{ success: boolean }> {
		await this.put(
			`/api-keys/${this.encodePathSegment(id)}`,
			data,
			undefined,
			sentSecrets,
		);
		return { success: true };
	}

	async rotateApiKey(
		id: string,
		data: RotateApiKeyRequest = {},
	): Promise<RotateApiKeyResponse> {
		return this.post<RotateApiKeyResponse>(
			`/api-keys/${this.encodePathSegment(id)}/rotate`,
			data,
		);
	}

	async deleteApiKey(id: string): Promise<{ success: boolean }> {
		await this.delete(`/api-keys/${this.encodePathSegment(id)}`);
		return { success: true };
	}
}
