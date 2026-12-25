import { configurationSecrets } from "../lib/secret-shapes.js";
import { BaseService } from "./base.service.js";
import type { SecretMapping } from "./shared.types.js";

// Integration Types
export interface IntegrationAzureDeploymentConfig {
	alias?: string;
	azure_api_version: string;
	azure_deployment_name: string;
	is_default?: boolean;
	azure_model_slug: string;
}

export interface IntegrationConfigurations {
	// OpenAI / Azure OpenAI specific
	api_version?: string;
	resource_name?: string;
	deployment_name?: string;
	// AWS Bedrock specific
	aws_region?: string;
	aws_access_key_id?: string;
	aws_secret_access_key?: string;
	aws_session_token?: string;
	// Vertex AI specific
	vertex_project_id?: string;
	vertex_region?: string;
	vertex_service_account_json?: string;
	// Custom base URL
	custom_host?: string;
	custom_headers?: Record<string, string>;
	target_field?: string;
	secret_reference_id?: string;
	secret_key?: string;
	value_format?: string;
	// Shared auth mode selectors
	provider_auth_type?: string;
	wif_identity_source?: string;
	is_key_required?: boolean;
	// OAuth client credentials / workload identity federation (OpenAI, Anthropic)
	oauth_token_endpoint?: string;
	oauth_client_id?: string;
	oauth_client_secret?: string;
	oauth_scope?: string;
	oauth_audience?: string;
	// OpenAI
	openai_organization?: string;
	openai_project?: string;
	openai_identity_provider_id?: string;
	openai_service_account_id?: string;
	// Anthropic
	anthropic_inspect_stream_for_overloaded_error?: boolean;
	anthropic_federation_rule_id?: string;
	anthropic_organization_id?: string;
	anthropic_service_account_id?: string;
	anthropic_workspace_id?: string;
	// Azure OpenAI / Azure AI Foundry
	azure_auth_mode?: string;
	azure_resource_name?: string;
	azure_deployment_config?: IntegrationAzureDeploymentConfig[];
	azure_foundry_url?: string;
	azure_api_version?: string;
	azure_deployment_name?: string;
	azure_entra_tenant_id?: string;
	azure_entra_client_id?: string;
	azure_entra_client_secret?: string;
	azure_managed_client_id?: string;
	// AWS Bedrock auth mode and role
	aws_auth_type?: string;
	aws_role_arn?: string;
	aws_external_id?: string;
	// Vertex auth mode
	vertex_auth_type?: string;
	// Workers AI, Hugging Face, Snowflake Cortex
	workers_ai_account_id?: string;
	huggingface_base_url?: string;
	snowflake_account?: string;
	// Generic key-value for provider-specific configs
	[key: string]: unknown;
}

export type IntegrationTags = Record<string, string>;

export interface IntegrationUsageLimits {
	type?: "cost" | "tokens" | null;
	credit_limit?: number | null;
	alert_threshold?: number | null;
	periodic_reset?: string | null;
	periodic_reset_days?: number | null;
	next_usage_reset_at?: string | null;
}

export interface IntegrationRateLimits {
	type?: "requests" | "tokens" | null;
	unit?: "rpm" | "rph" | "rpd" | null;
	value?: number | null;
}

export interface GlobalWorkspaceAccessSettings {
	enabled?: boolean;
	usage_limits?: IntegrationUsageLimits[] | null;
	rate_limits?: IntegrationRateLimits[] | null;
}

export interface PricingMultiplier {
	default?: number | null;
	request_token?: number | null;
	response_token?: number | null;
	cache_read_input_token?: number | null;
	cache_write_input_token?: number | null;
	cache_read_audio_input_token?: number | null;
	request_audio_token?: number | null;
	response_audio_token?: number | null;
	reasoning_token?: number | null;
	prediction_accepted_token?: number | null;
	prediction_rejected_token?: number | null;
	request_image_token?: number | null;
	response_image_token?: number | null;
	request_text_token?: number | null;
	response_text_token?: number | null;
	cache_read_image_input_token?: number | null;
	cache_read_text_input_token?: number | null;
	cache_write_text_input_token?: number | null;
	cache_write_image_input_token?: number | null;
	image?: { default?: number | null } | null;
	additional_units?: Record<string, number | null> | null;
}

export interface PricingAdjustments {
	multiplier?: PricingMultiplier;
}

export interface Integration {
	id: string;
	organisation_id: string;
	ai_provider_id: string;
	name: string;
	status: "active" | "archived";
	created_at: string;
	last_updated_at: string | null;
	slug: string;
	description: string | null;
	object: "integration";
	masked_key?: string;
	configurations?: IntegrationConfigurations;
	global_workspace_access_settings?: GlobalWorkspaceAccessSettings;
	allow_all_models?: boolean;
	workspace_count?: number;
	secret_mappings?: SecretMapping[];
	pricing_adjustments?: PricingAdjustments | null;
	tags?: IntegrationTags | null;
}

export interface ListIntegrationsResponse {
	object: "list";
	total: number;
	data: Integration[];
}

export interface ListIntegrationsParams {
	current_page?: number;
	page_size?: number;
	workspace_id?: string;
	type?: "workspace" | "organisation" | "all";
	tags?: IntegrationTags;
}

export interface CreateIntegrationRequest {
	name: string;
	ai_provider_id: string;
	slug?: string;
	key?: string;
	description?: string;
	workspace_id?: string;
	configurations?: IntegrationConfigurations;
	create_default_provider?: boolean;
	default_provider_slug?: string;
	secret_mappings?: SecretMapping[];
	pricing_adjustments?: PricingAdjustments | null;
	tags?: IntegrationTags | null;
}

export interface CreateIntegrationResponse {
	id: string;
	slug: string;
}

export interface UpdateIntegrationRequest {
	name?: string;
	key?: string;
	description?: string;
	configurations?: IntegrationConfigurations;
	secret_mappings?: SecretMapping[];
	pricing_adjustments?: PricingAdjustments | null;
	tags?: IntegrationTags | null;
}

// Integration Model Types
export interface IntegrationModelConfigurations {
	custom_host?: string | null;
	custom_headers?: Record<string, string> | null;
}

export interface TokenPricing {
	price: number | null;
}

export interface IntegrationModelPricingConfig {
	type?: string | null;
	pay_as_you_go?: {
		request_token?: TokenPricing | null;
		response_token?: TokenPricing | null;
		cache_read_input_token?: TokenPricing | null;
		cache_write_input_token?: TokenPricing | null;
	} | null;
}

export interface IntegrationModel {
	slug: string;
	name: string;
	enabled: boolean;
	is_custom?: boolean | null;
	is_finetune?: boolean | null;
	base_model_slug?: string | null;
	configurations?: IntegrationModelConfigurations | null;
	pricing_config?: IntegrationModelPricingConfig | null;
	pricing_adjustments?: PricingAdjustments | null;
	// Legacy response aliases retained for older Portkey deployments.
	id?: string;
	model_id?: string;
	model_name?: string;
	custom?: boolean;
	created_at?: string;
	last_updated_at?: string | null;
}

export interface ListIntegrationModelsResponse {
	object: "list";
	total: number;
	data: IntegrationModel[];
}

export interface ListIntegrationModelsParams {
	current_page?: number;
	page_size?: number;
}

export interface UpdateIntegrationModelsRequest {
	allow_all_models?: boolean;
	models: Array<{
		slug: string;
		model_name?: string | null;
		enabled: boolean;
		is_custom?: boolean | null;
		is_finetune?: boolean | null;
		base_model_slug?: string | null;
		configurations?: IntegrationModelConfigurations | null;
		pricing_config?: IntegrationModelPricingConfig | null;
		pricing_adjustments?: PricingAdjustments | null;
	}>;
}

// Integration Workspace Types
export interface IntegrationWorkspace {
	id: string;
	enabled: boolean;
	usage_limits?: IntegrationUsageLimits[] | null;
	rate_limits?: IntegrationRateLimits[] | null;
	workspace_id?: string;
	workspace_name?: string;
	created_at?: string;
	last_updated_at?: string | null;
}

export interface ListIntegrationWorkspacesResponse {
	object: "list";
	total: number;
	data: IntegrationWorkspace[];
	/** Set when the page has rows and Portkey sent no total, so `total` only counts them. */
	total_missing?: true;
}

export interface ListIntegrationWorkspacesParams {
	current_page?: number;
	page_size?: number;
}

export interface UpdateIntegrationWorkspacesRequest {
	workspaces: Array<{
		id: string;
		enabled: boolean;
		usage_limits?: IntegrationUsageLimits[] | null;
		rate_limits?: IntegrationRateLimits[] | null;
		reset_usage?: boolean;
		create_default_provider?: boolean;
		default_provider_slug?: string;
	}>;
	global_workspace_access?: {
		enabled: boolean;
		usage_limits?: IntegrationUsageLimits[] | null;
		rate_limits?: IntegrationRateLimits[] | null;
	};
	override_existing_workspace_access?: boolean;
	create_default_provider?: boolean;
	default_provider_slug?: string;
}

/** A node in a pricing calculation tree: an operation over operands, or a value reference. */
export interface ModelCalculateOperation {
	operation?: "sum" | "multiply";
	operands?: Array<ModelCalculateOperation | { value: string }>;
}

/** Public pricing catalog payload; calculation trees vary by model. */
export interface ModelPricingConfig {
	pay_as_you_go?: Record<string, unknown>;
	calculate?: {
		request?: ModelCalculateOperation;
		response?: ModelCalculateOperation;
	} & Record<string, unknown>;
	currency?: "USD";
	finetune_config?: {
		pay_per_token?: Record<string, unknown>;
		pay_per_hour?: Record<string, unknown>;
	} & Record<string, unknown>;
	[key: string]: unknown;
}

/**
 * A model flag as a boolean. Portkey can return 0, 1 or a string, which the
 * write doesn't take. An unrecognised string is left as it is.
 */
function readFlag(value: boolean | number | string | null): boolean | null {
	if (typeof value === "number") return value === 1;
	if (value === "true" || value === "1") return true;
	if (value === "false" || value === "0" || value === "") return false;
	return value as boolean | null;
}

/**
 * What an integration write must keep out of errors and logs. `key` and the AWS
 * external ID are listed under `secret` because their names don't say they are
 * one. Pricing is left out, since names such as request_token would read as
 * credentials, and so are the secret_mappings references.
 */
export function integrationSecrets({
	key,
	configurations,
}: Pick<UpdateIntegrationRequest, "key" | "configurations">): unknown {
	return {
		sent: configurationSecrets(configurations),
		secret: [key, configurations?.aws_external_id],
	};
}

/** `integrationSecrets` for the per-model hosts and headers. */
export function integrationModelSecrets({
	models,
}: UpdateIntegrationModelsRequest): unknown {
	return models.map((model) => configurationSecrets(model.configurations));
}

export class IntegrationsService extends BaseService {
	// Get current public catalog pricing (USD cents per token/unit).
	async getModelPricing(
		provider: string,
		model: string,
	): Promise<ModelPricingConfig> {
		return this.getPublic<ModelPricingConfig>(
			`/model-configs/pricing/${this.encodePathSegment(provider)}/${this.encodePathSegment(model)}`,
		);
	}

	// List all integrations
	async listIntegrations(
		params?: ListIntegrationsParams,
	): Promise<ListIntegrationsResponse> {
		return this.get<ListIntegrationsResponse>("/integrations", {
			current_page: params?.current_page,
			page_size: params?.page_size,
			workspace_id: params?.workspace_id,
			type: params?.type,
			tags:
				params?.tags === undefined ? undefined : JSON.stringify(params.tags),
		});
	}

	// Create a new integration
	async createIntegration(
		data: CreateIntegrationRequest,
	): Promise<CreateIntegrationResponse> {
		return this.post<CreateIntegrationResponse>(
			"/integrations",
			data,
			integrationSecrets(data),
		);
	}

	// Get a specific integration by slug
	async getIntegration(slug: string): Promise<Integration> {
		return this.get<Integration>(
			`/integrations/${this.encodePathSegment(slug)}`,
		);
	}

	// Update an integration
	async updateIntegration(
		slug: string,
		data: UpdateIntegrationRequest,
	): Promise<{ success: boolean }> {
		await this.put(
			`/integrations/${this.encodePathSegment(slug)}`,
			data,
			undefined,
			integrationSecrets(data),
		);
		return { success: true };
	}

	// Delete an integration
	async deleteIntegration(slug: string): Promise<{ success: boolean }> {
		await this.delete(`/integrations/${this.encodePathSegment(slug)}`);
		return { success: true };
	}

	// List models for an integration
	async listIntegrationModels(
		slug: string,
		params?: ListIntegrationModelsParams,
	): Promise<ListIntegrationModelsResponse> {
		type ApiFlag = boolean | number | string | null;
		type ApiModel = Omit<IntegrationModel, "is_custom" | "is_finetune"> & {
			is_custom?: ApiFlag;
			is_finetune?: ApiFlag;
		};
		const response = await this.get<
			Omit<ListIntegrationModelsResponse, "data"> & {
				data?: ApiModel[];
				models?: ApiModel[];
			}
		>(`/integrations/${this.encodePathSegment(slug)}/models`, {
			current_page: params?.current_page,
			page_size: params?.page_size,
		});
		const data = (response.data ?? response.models ?? []).map(
			({ is_custom, is_finetune, ...model }) => ({
				...model,
				...(is_custom === undefined ? {} : { is_custom: readFlag(is_custom) }),
				...(is_finetune === undefined
					? {}
					: { is_finetune: readFlag(is_finetune) }),
			}),
		);
		return {
			object: response.object ?? "list",
			total: response.total ?? data.length,
			data,
		};
	}

	// Update models for an integration
	async updateIntegrationModels(
		slug: string,
		data: UpdateIntegrationModelsRequest,
	): Promise<{ success: boolean }> {
		await this.put(
			`/integrations/${this.encodePathSegment(slug)}/models`,
			data,
			undefined,
			integrationModelSecrets(data),
		);
		return { success: true };
	}

	// Delete a specific model from an integration
	async deleteIntegrationModel(
		slug: string,
		modelSlug: string,
	): Promise<{ success: boolean }> {
		await this.delete(`/integrations/${this.encodePathSegment(slug)}/models`, {
			slugs: modelSlug,
		});
		return { success: true };
	}

	// List workspaces for an integration
	async listIntegrationWorkspaces(
		slug: string,
		params?: ListIntegrationWorkspacesParams,
	): Promise<ListIntegrationWorkspacesResponse> {
		const response = await this.get<
			ListIntegrationWorkspacesResponse & {
				workspaces?: IntegrationWorkspace[];
			}
		>(`/integrations/${this.encodePathSegment(slug)}/workspaces`, {
			current_page: params?.current_page,
			page_size: params?.page_size,
		});
		const data = response.data ?? response.workspaces ?? [];
		return {
			object: response.object ?? "list",
			total: response.total ?? data.length,
			data,
			...(response.total === undefined && data.length > 0
				? { total_missing: true as const }
				: {}),
		};
	}

	// Update workspaces for an integration
	async updateIntegrationWorkspaces(
		slug: string,
		data: UpdateIntegrationWorkspacesRequest,
	): Promise<{ success: boolean }> {
		await this.put(
			`/integrations/${this.encodePathSegment(slug)}/workspaces`,
			data,
		);
		return { success: true };
	}
}
