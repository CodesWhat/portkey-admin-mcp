import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	assertNoRedactedMarkers,
	redactCredentials,
} from "../lib/credential-redaction.js";
import {
	buildRateLimitsRpm,
	buildUsageLimits,
	buildUsageLimitsUpdate,
	type ExistingUsageLimits,
	mergeUsageLimitsUpdate,
} from "../lib/limits.js";
import {
	CurrentPageSchema,
	nullableNumberInput,
	numberInput,
	PageSizeSchema,
} from "../lib/schemas.js";
import type { PortkeyService } from "../services/index.js";
import {
	type IntegrationRateLimits,
	type IntegrationUsageLimits,
	type IntegrationWorkspace,
	integrationModelSecrets,
	integrationSecrets,
} from "../services/integrations.service.js";
import {
	createSecretMappingSchema,
	uniqueSecretMappingsSchema,
} from "./secret-mapping.schemas.js";
import { integrationTagsSchema } from "./tags.schemas.js";
import { jsonResult, scrubWriteErrors } from "./utils.js";

const integrationSecretMappingSchema = createSecretMappingSchema({
	allowKeyTarget: true,
	targetFieldDescription:
		"Integration field populated at runtime: key or configurations.<field>",
	secretReferenceDescription:
		"Secret Reference UUID or slug accessible to the workspace",
	valueFormatDescription:
		"Treat the resolved value as a plain string or parsed JSON",
});

const integrationSecretMappingsSchema = uniqueSecretMappingsSchema(
	integrationSecretMappingSchema,
);

const nullableMultiplier = (description: string) =>
	numberInput(z.number().nonnegative())
		.nullable()
		.optional()
		.describe(description);

const pricingMultiplierSchema = z.strictObject({
	default: nullableMultiplier(
		"Fallback multiplier for pricing units; 1 is unchanged, 0.8 is a 20% discount",
	),
	request_token: nullableMultiplier("Input token price multiplier"),
	response_token: nullableMultiplier("Output token price multiplier"),
	cache_read_input_token: nullableMultiplier(
		"Cache-read input token price multiplier",
	),
	cache_write_input_token: nullableMultiplier(
		"Cache-write input token price multiplier",
	),
	cache_read_audio_input_token: nullableMultiplier(
		"Cache-read audio input token price multiplier",
	),
	request_audio_token: nullableMultiplier("Audio input token price multiplier"),
	response_audio_token: nullableMultiplier(
		"Audio output token price multiplier",
	),
	reasoning_token: nullableMultiplier("Reasoning token price multiplier"),
	prediction_accepted_token: nullableMultiplier(
		"Accepted predicted-output token price multiplier",
	),
	prediction_rejected_token: nullableMultiplier(
		"Rejected predicted-output token price multiplier",
	),
	request_image_token: nullableMultiplier("Image input token price multiplier"),
	response_image_token: nullableMultiplier(
		"Image output token price multiplier",
	),
	request_text_token: nullableMultiplier("Text input token price multiplier"),
	response_text_token: nullableMultiplier("Text output token price multiplier"),
	cache_read_image_input_token: nullableMultiplier(
		"Cache-read image input token price multiplier",
	),
	cache_read_text_input_token: nullableMultiplier(
		"Cache-read text input token price multiplier",
	),
	cache_write_text_input_token: nullableMultiplier(
		"Cache-write text input token price multiplier",
	),
	cache_write_image_input_token: nullableMultiplier(
		"Cache-write image input token price multiplier",
	),
	image: z
		.strictObject({
			default: nullableMultiplier("Default image-generation price multiplier"),
		})
		.nullable()
		.optional()
		.describe("Image-generation pricing multipliers"),
	additional_units: z
		.record(z.string(), numberInput(z.number().nonnegative()).nullable())
		.nullable()
		.optional()
		.describe(
			"Multipliers keyed by Portkey pricing unit, such as web_search or file_search",
		),
});

const pricingAdjustmentsSchema = z
	.strictObject({
		multiplier: pricingMultiplierSchema
			.optional()
			.describe("Per-unit multipliers applied over Portkey catalog pricing"),
	})
	.nullable();

// A model entry lists only `default`, to keep tools/list small. The value is
// still checked against the full schema, which the integration tools list.
const listedModelAdjustmentsSchema = z
	.strictObject({
		multiplier: z
			.looseObject({ default: pricingMultiplierSchema.shape.default })
			.optional()
			.describe("Keys as on update_integration, for this model only"),
	})
	.nullable();

// The cast is for the types only: number inputs take `unknown`, which pipe
// won't accept after a stage that has already typed `default`.
const modelPricingAdjustmentsSchema = listedModelAdjustmentsSchema.pipe(
	pricingAdjustmentsSchema as z.ZodType<
		z.output<typeof pricingAdjustmentsSchema>,
		z.output<typeof listedModelAdjustmentsSchema>
	>,
);

// Loose, so a model entry read back keeps the settings this server doesn't list.
const modelConfigurationsSchema = z.looseObject({
	custom_host: z
		.string()
		.url()
		.nullable()
		.optional()
		.describe("Custom upstream URL used only for this model"),
	custom_headers: z
		.record(z.string(), z.string())
		.nullable()
		.optional()
		.describe("Headers sent only for this model; values may contain secrets"),
});

const tokenPricingSchema = z
	.object({
		price: nullableNumberInput(z.number().nonnegative()).describe(
			"Static price per token in the integration pricing unit",
		),
	})
	.nullable()
	.optional();

const integrationModelPricingSchema = z.looseObject({
	type: z
		.string()
		.nullable()
		.describe("Pricing type: static for per-token prices, or as read"),
	pay_as_you_go: z
		.looseObject({
			request_token: tokenPricingSchema.describe("Input token pricing"),
			response_token: tokenPricingSchema.describe("Output token pricing"),
			cache_read_input_token: tokenPricingSchema.describe(
				"Cache-read input token pricing",
			),
			cache_write_input_token: tokenPricingSchema.describe(
				"Cache-write input token pricing",
			),
		})
		.nullable()
		.optional()
		.describe("Pay-as-you-go rates for this integration model"),
});

// The limit objects are loose and nullable so the arrays a read returns can be
// sent back as they are.
const limitNumber = (description: string) =>
	numberInput(z.number().nonnegative())
		.nullable()
		.optional()
		.describe(description);

const integrationUsageLimitsSchema = z
	.array(
		z.looseObject({
			type: z
				.enum(["cost", "tokens"])
				.nullable()
				.optional()
				.describe("What the limit measures"),
			credit_limit: limitNumber("Maximum cost or tokens"),
			alert_threshold: limitNumber("Usage that triggers an alert"),
			periodic_reset: z
				.string()
				.nullable()
				.optional()
				.describe("Reset cadence: monthly or weekly"),
			periodic_reset_days: limitNumber("Reset cadence in days"),
			next_usage_reset_at: z
				.string()
				.nullable()
				.optional()
				.describe("Next reset time, ISO 8601"),
		}),
	)
	.nullable()
	.optional();

const integrationRateLimitsSchema = z
	.array(
		z.looseObject({
			type: z
				.enum(["requests", "tokens"])
				.nullable()
				.optional()
				.describe("What the limit counts"),
			unit: z
				.enum(["rpd", "rph", "rpm"])
				.nullable()
				.optional()
				.describe("Per day, hour, or minute"),
			value: limitNumber("Maximum in the window"),
		}),
	)
	.nullable()
	.optional();

const integrationConfigurationsSchema = z.record(z.string(), z.unknown());

const INTEGRATION_CONFIGURATIONS_DESCRIPTION =
	"Provider-specific configuration object, passed through as given. Use the field names for the provider's variant: OpenAI (openai_organization, openai_project, provider_auth_type, oauth_*), Anthropic (anthropic_*, provider_auth_type, oauth_*), Azure OpenAI (azure_auth_mode, azure_resource_name, azure_deployment_config, azure_entra_*), Bedrock (aws_auth_type, aws_region, aws_role_arn, aws_external_id), SageMaker (the Bedrock aws_* fields plus amzn_sagemaker_*), Vertex AI (vertex_auth_type, vertex_region, vertex_project_id, vertex_service_account_json), Azure AI (azure_foundry_url, azure_auth_mode), Workers AI (workers_ai_account_id), Hugging Face (huggingface_base_url), Cortex (snowflake_account), custom host (custom_host, custom_headers). The flat fields below override matching keys.";

const INTEGRATIONS_TOOL_SCHEMAS = {
	getModelPricing: {
		provider: z
			.string()
			.describe(
				"Lowercase Portkey provider identifier, such as openai, anthropic, bedrock, or x-ai",
			),
		model: z
			.string()
			.describe("Exact provider model identifier, such as gpt-4o"),
	},
	listIntegrations: {
		current_page: CurrentPageSchema,
		page_size: PageSizeSchema.describe(
			"Number of results per page (default 100, max 100)",
		),
		workspace_id: z
			.string()
			.optional()
			.describe("Filter integrations accessible by a specific workspace"),
		type: z
			.enum(["workspace", "organisation", "all"])
			.optional()
			.describe(
				"Filter by integration type: 'workspace', 'organisation', or 'all' (default)",
			),
		tags: integrationTagsSchema
			.optional()
			.describe("Match integrations that carry all supplied tags"),
	},
	createIntegration: {
		name: z.string().describe("Human-readable name for the integration"),
		ai_provider_id: z
			.string()
			.describe(
				"ID of the AI provider (e.g., 'openai', 'anthropic', 'azure-openai', 'aws-bedrock', 'vertex-ai')",
			),
		slug: z
			.string()
			.optional()
			.describe(
				"URL-friendly identifier (auto-generated from name if not provided)",
			),
		key: z
			.string()
			.optional()
			.describe("API key for the provider (if required)"),
		description: z
			.string()
			.optional()
			.describe("Optional description of the integration"),
		workspace_id: z
			.string()
			.optional()
			.describe("Workspace ID for workspace-scoped integrations"),
		api_version: z
			.string()
			.optional()
			.describe("API version (for Azure OpenAI)"),
		resource_name: z
			.string()
			.optional()
			.describe("Resource name (for Azure OpenAI)"),
		deployment_name: z
			.string()
			.optional()
			.describe("Deployment name (for Azure OpenAI)"),
		aws_region: z.string().optional().describe("AWS region (for AWS Bedrock)"),
		aws_access_key_id: z
			.string()
			.optional()
			.describe("AWS access key ID (for AWS Bedrock)"),
		aws_secret_access_key: z
			.string()
			.optional()
			.describe("AWS secret access key (for AWS Bedrock)"),
		vertex_project_id: z
			.string()
			.optional()
			.describe("GCP project ID (for Vertex AI)"),
		vertex_region: z.string().optional().describe("GCP region (for Vertex AI)"),
		configurations: integrationConfigurationsSchema
			.optional()
			.describe(INTEGRATION_CONFIGURATIONS_DESCRIPTION),
		custom_host: z
			.string()
			.optional()
			.describe("Custom base URL for the provider"),
		create_default_provider: z
			.boolean()
			.optional()
			.describe(
				"Create a provider automatically for a workspace-scoped integration; defaults to true",
			),
		default_provider_slug: z
			.string()
			.max(255)
			.regex(/^[a-zA-Z0-9_-]+$/)
			.optional()
			.describe("Custom slug for the automatically created workspace provider"),
		secret_mappings: integrationSecretMappingsSchema
			.optional()
			.describe(
				"Unique runtime Secret Reference mappings; mapping key allows the key field to be omitted",
			),
		pricing_adjustments: pricingAdjustmentsSchema
			.optional()
			.describe(
				"Negotiated discount or markup multipliers for cost accounting",
			),
		tags: integrationTagsSchema
			.nullable()
			.optional()
			.describe("Integration tags, or null to create without tags"),
	},
	getIntegration: {
		slug: z
			.string()
			.describe("The unique slug identifier of the integration to retrieve"),
	},
	updateIntegration: {
		slug: z.string().describe("The slug of the integration to update"),
		name: z
			.string()
			.optional()
			.describe("New human-readable name for the integration"),
		key: z.string().optional().describe("New API key for the provider"),
		description: z
			.string()
			.optional()
			.describe("New description for the integration"),
		api_version: z
			.string()
			.optional()
			.describe("New API version (for Azure OpenAI)"),
		resource_name: z
			.string()
			.optional()
			.describe("New resource name (for Azure OpenAI)"),
		deployment_name: z
			.string()
			.optional()
			.describe("New deployment name (for Azure OpenAI)"),
		aws_region: z
			.string()
			.optional()
			.describe("New AWS region (for AWS Bedrock)"),
		aws_access_key_id: z
			.string()
			.optional()
			.describe("New AWS access key ID (for AWS Bedrock)"),
		aws_secret_access_key: z
			.string()
			.optional()
			.describe("New AWS secret access key (for AWS Bedrock)"),
		vertex_project_id: z
			.string()
			.optional()
			.describe("New GCP project ID (for Vertex AI)"),
		vertex_region: z
			.string()
			.optional()
			.describe("New GCP region (for Vertex AI)"),
		configurations: integrationConfigurationsSchema
			.optional()
			.describe(INTEGRATION_CONFIGURATIONS_DESCRIPTION),
		custom_host: z
			.string()
			.optional()
			.describe("New custom base URL for the provider"),
		secret_mappings: integrationSecretMappingsSchema
			.optional()
			.describe(
				"Replacement runtime Secret Reference mappings; each target_field must be unique",
			),
		pricing_adjustments: pricingAdjustmentsSchema
			.optional()
			.describe(
				"Replacement cost multiplier configuration, or null to clear adjustments",
			),
		tags: integrationTagsSchema
			.nullable()
			.optional()
			.describe("Replacement integration tags, or null to clear all tags"),
	},
	deleteIntegration: {
		slug: z.string().describe("The slug of the integration to delete"),
	},
	listIntegrationModels: {
		slug: z.string().describe("The slug of the integration"),
		current_page: CurrentPageSchema,
		page_size: PageSizeSchema.describe("Number of results per page"),
	},
	updateIntegrationModels: {
		slug: z.string().describe("The slug of the integration"),
		allow_all_models: z
			.boolean()
			.optional()
			.describe(
				"Whether newly available provider models are enabled by default",
			),
		models: z
			.array(
				z.looseObject({
					slug: z.string().describe("The model slug identifier"),
					model_name: z
						.string()
						.nullable()
						.optional()
						.describe(
							"Display name for the model (required for custom models)",
						),
					enabled: z.boolean().describe("Whether the model is enabled"),
					is_custom: z
						.boolean()
						.nullable()
						.optional()
						.describe("Whether this is a custom model (default: false)"),
					is_finetune: z
						.boolean()
						.nullable()
						.optional()
						.describe("Whether this entry is a fine-tuned model"),
					base_model_slug: z
						.string()
						.nullable()
						.optional()
						.describe("Base model slug for a fine-tuned model"),
					configurations: modelConfigurationsSchema
						.nullable()
						.optional()
						.describe("Per-model custom upstream host and headers"),
					pricing_config: integrationModelPricingSchema
						.nullable()
						.optional()
						.describe("Static custom pricing for this integration model"),
					pricing_adjustments: modelPricingAdjustmentsSchema
						.optional()
						.describe("Cost multipliers replacing the integration's"),
				}),
			)
			.describe("Array of model configurations to update"),
	},
	deleteIntegrationModel: {
		slug: z.string().describe("The slug of the integration"),
		model_slug: z.string().describe("The slug of the model to delete"),
	},
	listIntegrationWorkspaces: {
		slug: z.string().describe("The slug of the integration"),
		current_page: CurrentPageSchema,
		page_size: PageSizeSchema.describe("Number of results per page"),
	},
	updateIntegrationWorkspaces: {
		slug: z.string().describe("The slug of the integration"),
		workspaces: z
			.array(
				// Loose so the handler can drop read-only fields and name the rest.
				z.looseObject({
					id: z.string().optional().describe("The workspace ID"),
					workspace_id: z
						.string()
						.optional()
						.describe("Same as id, the name a read also uses"),
					enabled: z
						.boolean()
						.describe("Whether the workspace has access to this integration"),
					usage_limits: integrationUsageLimitsSchema.describe(
						"Usage limits as a read returns them",
					),
					rate_limits: integrationRateLimitsSchema.describe(
						"Rate limits as a read returns them",
					),
					credit_limit: numberInput(z.number().positive())
						.optional()
						.describe("Stored limit's amount; if none, sets monthly cost"),
					alert_threshold: numberInput(z.number().min(0).max(100))
						.optional()
						.describe(
							"Stored limit's alert % (0-100); if none, sets monthly cost",
						),
					rate_limit_rpm: numberInput(z.number().positive())
						.optional()
						.describe("Rate limit in requests per minute"),
					reset_usage: z
						.boolean()
						.optional()
						.describe("Reset exhausted usage status to active"),
					create_default_provider: z
						.boolean()
						.optional()
						.describe(
							"Override whether a provider is auto-created for this workspace",
						),
					default_provider_slug: z
						.string()
						.optional()
						.describe(
							"Override the auto-created provider slug for this workspace",
						),
				}),
			)
			.describe("Array of workspace configurations to update"),
		global_workspace_access_enabled: z
			.boolean()
			.optional()
			.describe(
				"Enable or disable access for all current and future workspaces",
			),
		global_usage_limits: integrationUsageLimitsSchema.describe(
			"Global usage limits as get_integration returns them",
		),
		global_rate_limits: integrationRateLimitsSchema.describe(
			"Global rate limits as get_integration returns them",
		),
		global_credit_limit: numberInput(z.number().positive())
			.optional()
			.describe("Stored global limit's amount; if none, sets a cost limit"),
		global_alert_threshold: numberInput(z.number().nonnegative().max(100))
			.optional()
			.describe("Stored global limit's alert %; if none, sets a cost limit"),
		global_rate_limit_rpm: numberInput(z.number().positive())
			.optional()
			.describe("Global requests-per-minute limit for workspace access"),
		override_existing_workspace_access: z
			.boolean()
			.optional()
			.describe("Apply global settings over existing per-workspace access"),
		create_default_provider: z
			.boolean()
			.optional()
			.describe("Auto-create providers when granting workspace access"),
		default_provider_slug: z
			.string()
			.optional()
			.describe("Default slug for providers auto-created in workspaces"),
	},
} as const;

const WORKSPACE_ENTRY_FIELDS: ReadonlySet<string> = new Set(
	Object.keys(
		INTEGRATIONS_TOOL_SCHEMAS.updateIntegrationWorkspaces.workspaces.element
			.shape,
	),
);

/** Fields list_integration_workspaces shows that the write doesn't take. */
const WORKSPACE_READ_ONLY_FIELDS: ReadonlySet<string> = new Set([
	"workspace_name",
	"created_at",
	"last_updated_at",
]);

const updateIntegrationWorkspacesSchema = z
	.object(INTEGRATIONS_TOOL_SCHEMAS.updateIntegrationWorkspaces)
	.superRefine((value, ctx) => {
		const issue = (path: Array<string | number>, message: string) => {
			ctx.addIssue({ code: "custom", path, message });
		};

		value.workspaces.forEach((ws, index) => {
			const path = ["workspaces", index];
			if (ws.id === undefined && ws.workspace_id === undefined) {
				issue(path, "id or workspace_id is required.");
			}
			if (
				ws.id !== undefined &&
				ws.workspace_id !== undefined &&
				ws.id !== ws.workspace_id
			) {
				issue(path, "id and workspace_id differ; send one.");
			}
			for (const key of Object.keys(ws)) {
				if (
					!WORKSPACE_ENTRY_FIELDS.has(key) &&
					!WORKSPACE_READ_ONLY_FIELDS.has(key)
				) {
					issue(path, `Unrecognized workspace field: ${key}`);
				}
			}
			if (
				ws.usage_limits !== undefined &&
				(ws.credit_limit !== undefined || ws.alert_threshold !== undefined)
			) {
				issue(
					path,
					"Send either usage_limits or credit_limit and alert_threshold.",
				);
			}
			if (ws.rate_limits !== undefined && ws.rate_limit_rpm !== undefined) {
				issue(path, "Send either rate_limits or rate_limit_rpm.");
			}
		});

		const hasFlatUsage =
			value.global_credit_limit !== undefined ||
			value.global_alert_threshold !== undefined;
		if (value.global_usage_limits !== undefined && hasFlatUsage) {
			issue(
				["global_usage_limits"],
				"Send either global_usage_limits or global_credit_limit and global_alert_threshold.",
			);
		}
		if (
			value.global_rate_limits !== undefined &&
			value.global_rate_limit_rpm !== undefined
		) {
			issue(
				["global_rate_limits"],
				"Send either global_rate_limits or global_rate_limit_rpm.",
			);
		}

		const hasGlobalLimits =
			hasFlatUsage ||
			value.global_rate_limit_rpm !== undefined ||
			value.global_usage_limits !== undefined ||
			value.global_rate_limits !== undefined;
		if (
			hasGlobalLimits &&
			value.global_workspace_access_enabled === undefined
		) {
			issue(
				["global_workspace_access_enabled"],
				"global_workspace_access_enabled is required when setting global limits.",
			);
		}
	});

const WORKSPACE_READ_PAGE_SIZE = 100;
const WORKSPACE_READ_MAX_PAGES = 100;

/**
 * The integration's workspace entries, under each id they carry. Throws unless
 * every wanted id was found or the whole list was read, so an unread limit is
 * never taken for no limit.
 */
async function readStoredWorkspaces(
	service: PortkeyService,
	slug: string,
	ids: ReadonlySet<string>,
): Promise<Map<string, IntegrationWorkspace>> {
	const listed = new Map<string, IntegrationWorkspace>();
	const seen = new Set<string>();
	const allFound = () => [...ids].every((id) => listed.has(id));
	let total = 0;
	let untotalled = false;
	let complete = false;
	for (let page = 0; page < WORKSPACE_READ_MAX_PAGES; page += 1) {
		const response = await service.integrations.listIntegrationWorkspaces(
			slug,
			{ current_page: page, page_size: WORKSPACE_READ_PAGE_SIZE },
		);
		const seenBefore = seen.size;
		if (response.total_missing) untotalled = true;
		else total = Math.max(total, response.total);
		for (const stored of response.data) {
			seen.add(stored.workspace_id ?? stored.id);
			listed.set(stored.id, stored);
			if (stored.workspace_id) listed.set(stored.workspace_id, stored);
		}
		// With a total, a short or empty page ends the list once the total is
		// accounted for. Without one, only a page that adds nothing new does.
		complete = untotalled
			? seen.size === seenBefore
			: response.data.length < WORKSPACE_READ_PAGE_SIZE && seen.size >= total;
		if (allFound() || complete || seen.size === seenBefore) break;
	}
	if (!complete && !allFound()) {
		throw new Error(
			"Could not read every workspace on this integration, so nothing was written. Send usage_limits and rate_limits arrays instead.",
		);
	}
	return listed;
}

interface WorkspaceMatch {
	stored?: IntegrationWorkspace;
	/** Every id and slug seen for the workspace. */
	names: ReadonlySet<string>;
}

/**
 * The list shows one form of a workspace's id, often the slug, and the caller
 * may hold the other. An id the list doesn't have is looked up.
 */
async function matchWorkspace(
	service: PortkeyService,
	listed: ReadonlyMap<string, IntegrationWorkspace>,
	id: string,
): Promise<WorkspaceMatch> {
	const names = [id];
	let stored = listed.get(id);
	if (!stored) {
		try {
			const workspace = await service.workspaces.getWorkspace(id);
			stored = listed.get(workspace.id) ?? listed.get(workspace.slug);
			names.push(workspace.id, workspace.slug);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new Error(
				`Could not look up workspace ${id}, so nothing was written. Send usage_limits and rate_limits arrays, or the id list_integration_workspaces shows. ${reason}`,
				{ cause: error },
			);
		}
	}
	if (stored) names.push(stored.id, stored.workspace_id ?? stored.id);
	return { stored, names: new Set(names) };
}

/**
 * Applies the flat credit_limit and alert_threshold to the stored usage limit,
 * keeping its type, cadence and a next reset date still ahead. `fresh` is sent
 * when nothing is stored.
 */
async function changeUsageLimit(
	changes: { credit_limit?: number; alert_threshold?: number },
	stored: IntegrationUsageLimits[] | null | undefined,
	fresh: IntegrationUsageLimits,
	where: string,
	arrayField: string,
): Promise<IntegrationUsageLimits[]> {
	const [current, ...more] = stored ?? [];
	if (!current) return [fresh];
	if (more.length > 0) {
		throw new Error(
			`${where} has ${more.length + 1} stored usage limits, so a flat value could mean any of them. Send ${arrayField} instead.`,
		);
	}
	const merged = await mergeUsageLimitsUpdate(
		buildUsageLimitsUpdate(changes),
		async () => current as ExistingUsageLimits,
	);
	return [merged as IntegrationUsageLimits];
}

/**
 * The stored limits a flat change doesn't touch, sent back because Portkey
 * doesn't say whether it keeps what a write leaves out.
 */
function unchangedLimits<T>(stored: T[] | null | undefined): T[] | undefined {
	return stored?.length ? stored : undefined;
}

/** Applies rate_limit_rpm to the stored requests-per-minute limit only. */
function changeRpm(
	rpm: number,
	stored: IntegrationRateLimits[] | null | undefined,
	where: string,
	arrayField: string,
): IntegrationRateLimits[] | undefined {
	if (!stored?.length) return buildRateLimitsRpm(rpm);
	const perMinute = stored.filter(
		(limit) => limit.type === "requests" && limit.unit === "rpm",
	);
	if (perMinute.length !== 1) {
		throw new Error(
			`${where} has no single stored limit in requests per minute, so rate_limit_rpm would replace or guess at another. Send ${arrayField} instead.`,
		);
	}
	return stored.map((limit) =>
		limit === perMinute[0] ? { ...limit, value: rpm } : limit,
	);
}

/**
 * Masks credential-like values in an integration's provider configuration
 * before they reach the MCP transcript. Recurses into nested objects and
 * arrays; custom_headers values are always masked since they commonly carry
 * auth headers.
 */
function redactIntegrationConfigurations<T extends Record<string, unknown>>(
	configurations: T | undefined,
): T | undefined {
	if (!configurations) return configurations;
	return redactCredentials(configurations) as T;
}

function buildIntegrationConfigurations(params: {
	configurations?: Record<string, unknown>;
	api_version?: string;
	resource_name?: string;
	deployment_name?: string;
	aws_region?: string;
	aws_access_key_id?: string;
	aws_secret_access_key?: string;
	vertex_project_id?: string;
	vertex_region?: string;
	custom_host?: string;
}): Record<string, unknown> | undefined {
	const configurations: Record<string, unknown> = {
		...params.configurations,
	};
	if (params.api_version !== undefined)
		configurations.api_version = params.api_version;
	if (params.resource_name !== undefined)
		configurations.resource_name = params.resource_name;
	if (params.deployment_name !== undefined)
		configurations.deployment_name = params.deployment_name;
	if (params.aws_region !== undefined)
		configurations.aws_region = params.aws_region;
	if (params.aws_access_key_id !== undefined)
		configurations.aws_access_key_id = params.aws_access_key_id;
	if (params.aws_secret_access_key !== undefined)
		configurations.aws_secret_access_key = params.aws_secret_access_key;
	if (params.vertex_project_id !== undefined)
		configurations.vertex_project_id = params.vertex_project_id;
	if (params.vertex_region !== undefined)
		configurations.vertex_region = params.vertex_region;
	if (params.custom_host !== undefined)
		configurations.custom_host = params.custom_host;
	return Object.keys(configurations).length > 0 ? configurations : undefined;
}

export function registerIntegrationsTools(
	server: McpServer,
	service: PortkeyService,
): void {
	server.registerTool(
		"get_model_pricing",
		{
			description:
				"Get Portkey's current public pricing configuration for one exact provider/model pair. Prices are returned in USD cents per token or provider-specific unit and may include cache, audio, image, fine-tuning, and calculation metadata. Use this read-only catalog lookup before setting integration pricing_adjustments or custom-model pricing; it does not return your negotiated integration multiplier or require Portkey authentication.",
			inputSchema: INTEGRATIONS_TOOL_SCHEMAS.getModelPricing,
			annotations: {
				title: "Get Model Pricing",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (params) =>
			jsonResult(
				await service.integrations.getModelPricing(
					params.provider,
					params.model,
				),
			),
	);

	// List integrations tool
	server.registerTool(
		"list_integrations",
		{
			description:
				"List org-level AI provider connections with optional workspace, type, or tag filters. Use this to find integration slugs before model or workspace updates. Returns total plus id, name, slug, provider, status, description, organisation id, tags, and timestamps.",
			inputSchema: INTEGRATIONS_TOOL_SCHEMAS.listIntegrations,
		},
		async (params) => {
			const integrations = await service.integrations.listIntegrations({
				current_page: params.current_page,
				page_size: params.page_size,
				workspace_id: params.workspace_id,
				type: params.type,
				...(params.tags !== undefined ? { tags: params.tags } : {}),
			});

			return jsonResult({
				total: integrations.total,
				integrations: integrations.data.map((integration) => ({
					id: integration.id,
					name: integration.name,
					slug: integration.slug,
					ai_provider_id: integration.ai_provider_id,
					status: integration.status,
					description: integration.description,
					organisation_id: integration.organisation_id,
					tags: integration.tags,
					created_at: integration.created_at,
					last_updated_at: integration.last_updated_at,
				})),
			});
		},
	);

	// Create integration tool
	server.registerTool(
		"create_integration",
		{
			description:
				"Create an AI-provider integration that becomes the source for workspace providers. ai_provider_id identifies the backend; provider-specific fields configure Azure, Bedrock, Vertex, or custom hosts. For workspace-scoped integrations, create_default_provider controls automatic provider creation. key is write-only, but secret_mappings can resolve it or configuration fields from Secret References at runtime. pricing_adjustments apply negotiated discounts or markups to cost accounting; tags attach key-value labels that list_integrations can filter on. Use update_integration_models and update_integration_workspaces after creation; returns the new integration id and slug.",
			inputSchema: INTEGRATIONS_TOOL_SCHEMAS.createIntegration,
			annotations: {
				title: "Create AI Provider Integration",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
		},
		async (params) => {
			assertNoRedactedMarkers(params);
			const body = {
				name: params.name,
				ai_provider_id: params.ai_provider_id,
				slug: params.slug,
				key: params.key,
				description: params.description,
				workspace_id: params.workspace_id,
				configurations: buildIntegrationConfigurations(params),
				...(params.create_default_provider !== undefined
					? { create_default_provider: params.create_default_provider }
					: {}),
				...(params.default_provider_slug !== undefined
					? { default_provider_slug: params.default_provider_slug }
					: {}),
				...(params.secret_mappings !== undefined
					? { secret_mappings: params.secret_mappings }
					: {}),
				...(params.pricing_adjustments !== undefined
					? { pricing_adjustments: params.pricing_adjustments }
					: {}),
				...(params.tags !== undefined ? { tags: params.tags } : {}),
			};
			const result = await scrubWriteErrors(integrationSecrets(body), () =>
				service.integrations.createIntegration(body),
			);

			return jsonResult({
				message: `Successfully created integration "${params.name}"`,
				id: result.id,
				slug: result.slug,
			});
		},
	);

	// Get integration tool
	server.registerTool(
		"get_integration",
		{
			description:
				"Fetch one integration by slug, including masked key, workspace access, allowed models, configuration metadata, and tags. Use this before editing provider-specific settings or auditing access.",
			inputSchema: INTEGRATIONS_TOOL_SCHEMAS.getIntegration,
		},
		async (params) => {
			const integration = await service.integrations.getIntegration(
				params.slug,
			);

			return jsonResult({
				id: integration.id,
				name: integration.name,
				slug: integration.slug,
				ai_provider_id: integration.ai_provider_id,
				status: integration.status,
				description: integration.description,
				organisation_id: integration.organisation_id,
				masked_key: integration.masked_key,
				configurations: redactIntegrationConfigurations(
					integration.configurations,
				),
				global_workspace_access_settings:
					integration.global_workspace_access_settings,
				allow_all_models: integration.allow_all_models,
				workspace_count: integration.workspace_count,
				secret_mappings: integration.secret_mappings,
				pricing_adjustments: integration.pricing_adjustments,
				// Labels that list_integrations filters on, so shown as stored.
				tags: integration.tags,
				created_at: integration.created_at,
				last_updated_at: integration.last_updated_at,
			});
		},
	);

	// Update integration tool
	server.registerTool(
		"update_integration",
		{
			description:
				"Update an integration's name, description, API key, provider config, Secret Reference mappings, pricing adjustments, or tags by slug. Only provided fields change; tags replaces the whole map and null clears it; key, secret mapping, and config changes take effect immediately and can disrupt dependent providers or live requests, while pricing multipliers change cost analytics and budget accounting. Review get_integration first, but note that it masks credentials as [REDACTED] and this tool rejects a payload containing that marker, so send real values or omit the field. Model availability and workspace access remain separate in update_integration_models and update_integration_workspaces.",
			inputSchema: INTEGRATIONS_TOOL_SCHEMAS.updateIntegration,
			annotations: {
				title: "Update AI Provider Integration",
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (params) => {
			// get_integration masks credentials, so a payload that still carries the
			// marker would overwrite the stored value.
			assertNoRedactedMarkers(params);
			const body = {
				name: params.name,
				key: params.key,
				description: params.description,
				configurations: buildIntegrationConfigurations(params),
				secret_mappings: params.secret_mappings,
				pricing_adjustments: params.pricing_adjustments,
				...(params.tags !== undefined ? { tags: params.tags } : {}),
			};
			const result = await scrubWriteErrors(integrationSecrets(body), () =>
				service.integrations.updateIntegration(params.slug, body),
			);

			return jsonResult({
				message: `Successfully updated integration "${params.slug}"`,
				success: result.success,
			});
		},
	);

	// Delete integration tool
	server.registerTool(
		"delete_integration",
		{
			description:
				"Delete an integration by slug. This is irreversible and stops the org-level connection, which will break dependent virtual keys, providers, and workspace access.",
			inputSchema: INTEGRATIONS_TOOL_SCHEMAS.deleteIntegration,
		},
		async (params) => {
			const result = await service.integrations.deleteIntegration(params.slug);

			return jsonResult({
				message: `Successfully deleted integration "${params.slug}"`,
				success: result.success,
			});
		},
	);

	// List integration models tool
	server.registerTool(
		"list_integration_models",
		{
			description:
				"List models enabled on an integration. Use this to verify model availability before creating prompts or configs. Returns total plus model ids, display names, enabled state, custom-model markers, pricing, and pricing adjustments.",
			inputSchema: INTEGRATIONS_TOOL_SCHEMAS.listIntegrationModels,
		},
		async (params) => {
			const models = await service.integrations.listIntegrationModels(
				params.slug,
				{
					current_page: params.current_page,
					page_size: params.page_size,
				},
			);

			return jsonResult({
				total: models.total,
				integration_slug: params.slug,
				models: models.data.map((model) => ({
					id: model.id,
					slug: model.slug ?? model.model_id,
					name: model.name ?? model.model_name,
					enabled: model.enabled,
					is_custom:
						model.is_custom !== undefined ? model.is_custom : model.custom,
					is_finetune: model.is_finetune,
					base_model_slug: model.base_model_slug,
					configurations: redactCredentials(model.configurations),
					// Not redacted: request_token and the like are prices.
					pricing_config: model.pricing_config,
					pricing_adjustments: model.pricing_adjustments,
					created_at: model.created_at,
					last_updated_at: model.last_updated_at,
				})),
			});
		},
	);

	// Update integration models tool
	server.registerTool(
		"update_integration_models",
		{
			description:
				"Bulk enable or disable integration models, register custom or fine-tuned models, set per-model hosts and headers, and attach static token pricing. allow_all_models controls whether future provider models start enabled. These changes affect every workspace using the integration; inspect list_integration_models first and use get_model_pricing when deriving custom rates. A list_integration_models entry can be sent back: name is used as model_name, read-only fields are dropped, and masked values need the real ones. Returns success and the number of models updated.",
			inputSchema: INTEGRATIONS_TOOL_SCHEMAS.updateIntegrationModels,
			annotations: {
				title: "Update Integration Models",
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (params) => {
			assertNoRedactedMarkers(
				params,
				"Send the real value. Leaving it out may remove the stored one.",
			);
			const body = {
				// A read calls model_name `name`; the other three are read-only.
				models: params.models.map(
					({ id, name, created_at, last_updated_at, ...model }) =>
						model.model_name === undefined && typeof name === "string"
							? { ...model, model_name: name }
							: model,
				),
				allow_all_models: params.allow_all_models,
			};
			const result = await scrubWriteErrors(integrationModelSecrets(body), () =>
				service.integrations.updateIntegrationModels(params.slug, body),
			);

			return jsonResult({
				message: `Successfully updated models for integration "${params.slug}"`,
				success: result.success,
				models_updated: params.models.length,
			});
		},
	);

	// Delete integration model tool
	server.registerTool(
		"delete_integration_model",
		{
			description:
				"Delete a custom model from an integration. Built-in models should be disabled instead, because deletion only applies to custom entries. Returns success after the custom model is removed.",
			inputSchema: INTEGRATIONS_TOOL_SCHEMAS.deleteIntegrationModel,
		},
		async (params) => {
			const result = await service.integrations.deleteIntegrationModel(
				params.slug,
				params.model_slug,
			);

			return jsonResult({
				message: `Successfully deleted model "${params.model_slug}" from integration "${params.slug}"`,
				success: result.success,
			});
		},
	);

	// List integration workspaces tool
	server.registerTool(
		"list_integration_workspaces",
		{
			description:
				"List workspaces that can use an integration, with their limits. Use this to audit access or confirm per-workspace cost and rate settings. Returns total plus workspace ids, names, enabled state, usage limits, and rate limits.",
			inputSchema: INTEGRATIONS_TOOL_SCHEMAS.listIntegrationWorkspaces,
		},
		async (params) => {
			const workspaces = await service.integrations.listIntegrationWorkspaces(
				params.slug,
				{
					current_page: params.current_page,
					page_size: params.page_size,
				},
			);

			return jsonResult({
				total: workspaces.total,
				integration_slug: params.slug,
				workspaces: workspaces.data.map((ws) => ({
					id: ws.id,
					workspace_id: ws.workspace_id ?? ws.id,
					workspace_name: ws.workspace_name,
					enabled: ws.enabled,
					usage_limits: ws.usage_limits,
					rate_limits: ws.rate_limits,
					created_at: ws.created_at,
					last_updated_at: ws.last_updated_at,
				})),
			});
		},
	);

	// Update integration workspaces tool
	server.registerTool(
		"update_integration_workspaces",
		{
			description:
				"Control per-workspace and global access to an integration, including cost/rate limits, usage resets, and automatic default-provider creation. global_workspace_access_enabled affects current and future workspaces; override_existing_workspace_access determines whether it replaces explicit workspace settings. Per-workspace default-provider fields override top-level values. usage_limits and rate_limits take the arrays reads return. credit_limit, alert_threshold and rate_limit_rpm, global ones included, change only that value on the stored limit, and are refused when it's unclear which limit they mean. Review list_integration_workspaces first because access and limits change downstream usage immediately.",
			inputSchema: INTEGRATIONS_TOOL_SCHEMAS.updateIntegrationWorkspaces,
			annotations: {
				title: "Update Integration Workspace Access",
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async (rawParams) => {
			const params = updateIntegrationWorkspacesSchema.parse(rawParams);
			const entries = params.workspaces.map((ws) => ({
				...ws,
				id: (ws.id ?? ws.workspace_id) as string,
			}));

			// Every read happens before the write, so a failed one writes nothing.
			const flatIds = new Set(
				entries
					.filter(
						(ws) =>
							ws.credit_limit !== undefined ||
							ws.alert_threshold !== undefined ||
							ws.rate_limit_rpm !== undefined,
					)
					.map((ws) => ws.id),
			);
			const listed =
				flatIds.size > 0
					? await readStoredWorkspaces(service, params.slug, flatIds)
					: new Map<string, IntegrationWorkspace>();
			const matches = new Map<string, WorkspaceMatch>();
			for (const id of flatIds) {
				matches.set(id, await matchWorkspace(service, listed, id));
			}
			for (const [index, ws] of entries.entries()) {
				const names = matches.get(ws.id)?.names;
				const other = entries.find(
					(entry, at) => at !== index && names?.has(entry.id),
				);
				if (other) {
					throw new Error(
						`${ws.id} and ${other.id} name the same workspace, so nothing was written. List it once.`,
					);
				}
			}

			const hasFlatGlobalUsage =
				params.global_credit_limit !== undefined ||
				params.global_alert_threshold !== undefined;
			const storedGlobal =
				hasFlatGlobalUsage || params.global_rate_limit_rpm !== undefined
					? (await service.integrations.getIntegration(params.slug))
							.global_workspace_access_settings
					: undefined;

			const globalUsageLimits = hasFlatGlobalUsage
				? await changeUsageLimit(
						{
							credit_limit: params.global_credit_limit,
							alert_threshold: params.global_alert_threshold,
						},
						storedGlobal?.usage_limits,
						{
							type: "cost",
							credit_limit: params.global_credit_limit,
							alert_threshold: params.global_alert_threshold,
						},
						"Global workspace access",
						"global_usage_limits",
					)
				: params.global_usage_limits !== undefined
					? params.global_usage_limits
					: unchangedLimits(storedGlobal?.usage_limits);
			const globalRateLimits =
				params.global_rate_limit_rpm !== undefined
					? changeRpm(
							params.global_rate_limit_rpm,
							storedGlobal?.rate_limits,
							"Global workspace access",
							"global_rate_limits",
						)
					: params.global_rate_limits !== undefined
						? params.global_rate_limits
						: unchangedLimits(storedGlobal?.rate_limits);
			const globalWorkspaceAccess =
				params.global_workspace_access_enabled !== undefined
					? {
							enabled: params.global_workspace_access_enabled,
							usage_limits: globalUsageLimits,
							rate_limits: globalRateLimits,
						}
					: undefined;

			const workspaces = await Promise.all(
				entries.map(async (ws) => {
					const where = `Workspace ${ws.id}`;
					const current = matches.get(ws.id)?.stored;
					const fresh = buildUsageLimits({
						credit_limit: ws.credit_limit,
						alert_threshold: ws.alert_threshold,
					});
					return {
						id: ws.id,
						enabled: ws.enabled,
						usage_limits: fresh
							? await changeUsageLimit(
									{
										credit_limit: ws.credit_limit,
										alert_threshold: ws.alert_threshold,
									},
									current?.usage_limits,
									fresh,
									where,
									"usage_limits",
								)
							: ws.usage_limits !== undefined
								? ws.usage_limits
								: unchangedLimits(current?.usage_limits),
						rate_limits:
							ws.rate_limit_rpm !== undefined
								? changeRpm(
										ws.rate_limit_rpm,
										current?.rate_limits,
										where,
										"rate_limits",
									)
								: ws.rate_limits !== undefined
									? ws.rate_limits
									: unchangedLimits(current?.rate_limits),
						reset_usage: ws.reset_usage,
						create_default_provider: ws.create_default_provider,
						default_provider_slug: ws.default_provider_slug,
					};
				}),
			);

			const result = await service.integrations.updateIntegrationWorkspaces(
				params.slug,
				{
					workspaces,
					global_workspace_access: globalWorkspaceAccess,
					override_existing_workspace_access:
						params.override_existing_workspace_access,
					create_default_provider: params.create_default_provider,
					default_provider_slug: params.default_provider_slug,
				},
			);

			return jsonResult({
				message: `Successfully updated workspace access for integration "${params.slug}"`,
				success: result.success,
				workspaces_updated: params.workspaces.length,
			});
		},
	);
}
