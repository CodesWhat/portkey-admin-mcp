import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	assertNoRedactedMarkers,
	REDACTED,
	redactCredentials,
} from "../lib/credential-redaction.js";
import {
	assertOneRateLimitForm,
	assertResetCadenceExclusive,
	buildRateLimitsRpm,
	buildUsageLimits,
	buildUsageLimitsUpdate,
	mergeRequestRateLimit,
	mergeUsageLimitsUpdate,
} from "../lib/limits.js";
import {
	CurrentPageSchema,
	nextUsageResetAtSchema,
	numberInput,
	PageSizeSchema,
} from "../lib/schemas.js";
import type { PortkeyService } from "../services/index.js";
import type {
	ApiKey,
	ApiKeyRateLimit,
	ApiKeyUsageLimits,
	CreateVirtualKeyRequest,
	UpdateApiKeyRequest,
	UpdateVirtualKeyRequest,
	VirtualKey,
	VirtualKeyRateLimit,
	VirtualKeyUsageLimits,
} from "../services/keys.service.js";
import { virtualKeySecrets } from "../services/keys.service.js";
import {
	assertNoRefusedArguments,
	refusedArgumentShape,
} from "./refused-arguments.js";
import {
	CREATE_MARKER_HINT,
	jsonResult,
	scrubWriteErrors,
	withoutNullValues,
} from "./utils.js";

const virtualKeySecretMappingSchema = z.object({
	target_field: z
		.string()
		.refine(
			(value) => value === "key" || value.startsWith("model_config."),
			"target_field must be 'key' or start with 'model_config.'",
		)
		.describe("Virtual Key field populated from the Secret Reference"),
	secret_reference_id: z
		.string()
		.describe("Secret Reference ID that owns the external secret"),
	secret_key: z
		.string()
		.nullable()
		.optional()
		.describe("Optional key selected from a structured external secret"),
	value_format: z
		.enum(["json", "string"])
		.nullable()
		.optional()
		.describe("Whether Portkey reads the mapped value as JSON or a string"),
});

const virtualKeyDeploymentSchema = z.object({
	api_version: z.string().min(1).describe("Azure OpenAI API version"),
	deployment_name: z.string().min(1).describe("Azure deployment name"),
	alias: z
		.string()
		.optional()
		.describe("Optional model alias for the deployment"),
	is_default: z
		.boolean()
		.optional()
		.describe("Whether this is the default Azure deployment"),
});

const apiKeyRateLimitSchema = z.object({
	type: z
		.enum(["requests", "tokens"])
		.describe("Whether the limit counts requests or tokens"),
	unit: z
		.enum(["rpd", "rph", "rpm", "rps", "rpw"])
		.describe("Rate window unit for the request or token count"),
	value: numberInput(z.number().int().nonnegative()).describe(
		"Maximum count in the selected rate window",
	),
});

const rotationPolicySchema = z
	.object({
		rotation_period: z
			.enum(["weekly", "monthly"])
			.nullable()
			.optional()
			.describe("Built-in weekly or monthly automatic rotation cadence"),
		next_rotation_at: z.iso
			.datetime({ offset: true })
			.nullable()
			.optional()
			.describe("Explicit next rotation timestamp in ISO 8601 format"),
		key_transition_period_ms: numberInput(z.number().int().min(1_800_000))
			.optional()
			.describe("Overlap in milliseconds before the previous key expires"),
	})
	.superRefine((value, context) => {
		if (value.rotation_period && value.next_rotation_at) {
			context.addIssue({
				code: "custom",
				path: [],
				message: "next_rotation_at and rotation_period are mutually exclusive",
			});
		}
	})
	.describe("Automatic API-key rotation policy, or null to remove it");

const usageLimitCadenceFields = {
	usage_limit_type: z
		.enum(["cost", "tokens"])
		.optional()
		.describe(
			"Whether the limit measures cost or tokens. On create it defaults to cost; on update an omitted value keeps the existing type.",
		),
	periodic_reset: z
		.enum(["monthly", "weekly"])
		.optional()
		.describe(
			"Built-in reset cadence. Mutually exclusive with periodic_reset_days. On create it defaults to monthly unless periodic_reset_days is set.",
		),
	periodic_reset_days: numberInput(z.number().int().min(1).max(365))
		.optional()
		.describe(
			"Custom reset cadence in days, 1 through 365. Mutually exclusive with periodic_reset.",
		),
	next_usage_reset_at: nextUsageResetAtSchema,
};

// Provider credentials beyond `key`, sent under the camelCase names Portkey uses.
const virtualKeyCredentialFields = {
	aws_auth_type: z
		.string()
		.trim()
		.optional()
		.describe("AWS auth: accessKey, assumedRole, serviceRole or apiKey"),
	aws_access_key_id: z.string().optional().describe("AWS access key ID"),
	aws_secret_access_key: z
		.string()
		.optional()
		.describe("AWS secret access key"),
	aws_region: z.string().optional().describe("AWS region"),
	aws_role_arn: z.string().optional().describe("AWS role ARN"),
	aws_external_id: z.string().optional().describe("AWS external ID"),
	vertex_project_id: z.string().optional().describe("Vertex AI project ID"),
	vertex_region: z.string().optional().describe("Vertex AI region"),
	vertex_service_account_json: z
		.record(z.string(), z.unknown())
		.optional()
		.describe("Vertex AI service account JSON"),
	workers_ai_account_id: z
		.string()
		.optional()
		.describe("Workers AI account ID"),
};

const KEYS_TOOL_SCHEMAS = {
	listVirtualKeys: {
		current_page: CurrentPageSchema,
		page_size: PageSizeSchema.describe("Number of results per page (max 100)"),
	},
	createVirtualKey: {
		name: z.string().describe("Display name for the virtual key"),
		provider: z
			.string()
			.describe(
				"Provider slug (e.g., 'openai', 'anthropic', 'azure-openai', 'google')",
			),
		key: z
			.string()
			.optional()
			.describe(
				"Provider API key; omit when secret_mappings or AWS or Vertex credentials supply it",
			),
		note: z
			.string()
			.optional()
			.describe("Optional note or description for this key"),
		workspace_id: z
			.string()
			.optional()
			.describe("Workspace ID to create the key in"),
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
		deployment_configurations: z
			.array(virtualKeyDeploymentSchema)
			.optional()
			.describe(
				"Azure deployment configurations with API versions and aliases",
			),
		expires_at: z.iso
			.datetime({ offset: true })
			.optional()
			.describe("Expiration in ISO 8601 format"),
		secret_mappings: z
			.array(virtualKeySecretMappingSchema)
			.optional()
			.describe("Secret Reference mappings for key or model_config fields"),
		credit_limit: numberInput(z.number().positive())
			.optional()
			.describe("Maximum usage cost threshold"),
		alert_threshold: numberInput(z.number().min(0).max(100))
			.optional()
			.describe(
				"Percentage of credit_limit at which to send alert emails (0-100)",
			),
		...usageLimitCadenceFields,
		rate_limit_rpm: numberInput(z.number().positive())
			.optional()
			.describe("Requests per minute limit"),
		...virtualKeyCredentialFields,
		...refusedArgumentShape("create_virtual_key"),
	},
	getVirtualKey: {
		slug: z
			.string()
			.describe("The unique slug identifier of the virtual key to retrieve"),
	},
	updateVirtualKey: {
		slug: z.string().describe("The slug of the virtual key to update"),
		name: z.string().optional().describe("New display name for the key"),
		key: z.string().optional().describe("New provider API key value"),
		note: z.string().optional().describe("New note or description"),
		credit_limit: numberInput(z.number().positive())
			.optional()
			.describe("New credit limit for usage"),
		alert_threshold: numberInput(z.number().min(0).max(100))
			.optional()
			.describe("New alert threshold percentage (0-100)"),
		...usageLimitCadenceFields,
		rate_limit_rpm: numberInput(z.number().positive())
			.optional()
			.describe("Requests per minute; other stored rate limits are kept"),
		rate_limits: z
			.array(apiKeyRateLimitSchema)
			.optional()
			.describe("Replaces all rate limits; not with rate_limit_rpm"),
		deployment_configurations: z
			.array(virtualKeyDeploymentSchema)
			.optional()
			.describe("Replacement Azure deployment configurations"),
		secret_mappings: z
			.array(virtualKeySecretMappingSchema)
			.optional()
			.describe(
				"Replaces the stored list, so include the existing mappings you want kept",
			),
		...refusedArgumentShape("update_virtual_key"),
	},
	deleteVirtualKey: {
		slug: z.string().describe("The slug of the virtual key to delete"),
	},
	createApiKey: {
		type: z
			.enum(["organisation", "workspace"])
			.describe(
				"Key type: 'organisation' for org-wide access or 'workspace' for workspace-scoped",
			),
		sub_type: z
			.enum(["user", "service"])
			.describe(
				"Sub-type: 'user' for user-associated keys or 'service' for service accounts",
			),
		name: z.string().describe("Display name for the API key"),
		description: z
			.string()
			.optional()
			.describe("Optional description for the key"),
		organisation_id: z.string().optional().describe("Organisation UUID"),
		workspace_id: z
			.string()
			.optional()
			.describe("Workspace ID (required for workspace-type keys)"),
		user_id: z
			.string()
			.optional()
			.describe("User ID (required for user sub-type keys)"),
		scopes: z
			.array(z.string())
			.describe(
				"Permission scopes for the key (e.g., ['logs.read', 'analytics.read'])",
			),
		credit_limit: numberInput(z.number().positive())
			.optional()
			.describe("Credit limit for usage"),
		alert_threshold: numberInput(z.number().min(0).max(100))
			.optional()
			.describe("Alert threshold percentage (0-100)"),
		...usageLimitCadenceFields,
		rate_limit_rpm: numberInput(z.number().positive())
			.optional()
			.describe("Rate limit in requests per minute"),
		rate_limits: z
			.array(apiKeyRateLimitSchema)
			.nullable()
			.optional()
			.describe("Request or token rate limits, or null to clear them"),
		default_config_id: z
			.string()
			.optional()
			.describe("Default configuration ID to use with this key"),
		default_metadata: z
			.record(z.string(), z.string())
			.optional()
			.describe("Default metadata key-value pairs"),
		default_allow_config_override: z
			.boolean()
			.optional()
			.describe("Allow callers to override the default config"),
		alert_emails: z
			.array(z.string())
			.optional()
			.describe("Email addresses for alerts"),
		expires_at: z.iso
			.datetime({ offset: true })
			.optional()
			.describe("Expiration date in ISO 8601 format"),
		allowed_ips: z
			.array(z.string())
			.min(1)
			.max(100)
			.nullable()
			.optional()
			.describe(
				"IP addresses or CIDR ranges allowed to use this key (1 to 100 entries; organisation service keys only); null removes the allowlist",
			),
		rotation_policy: rotationPolicySchema
			.nullable()
			.optional()
			.describe("Automatic API-key rotation policy, or null to disable it"),
		...refusedArgumentShape("create_api_key"),
	},
	listApiKeys: {
		page_size: PageSizeSchema.describe("Number of results per page (max 100)"),
		current_page: CurrentPageSchema,
		workspace_id: z.string().optional().describe("Filter by workspace ID"),
	},
	getApiKey: {
		id: z.string().uuid().describe("The UUID of the API key to retrieve"),
		reveal: z
			.boolean()
			.optional()
			.default(false)
			.describe(
				"Ask Portkey to reveal the raw key and include the returned value in the output. Default false. Portkey only reveals to signed-in users with update permission; requests made with an API key, as this server sends, still get the masked value",
			),
	},
	updateApiKey: {
		id: z.string().uuid().describe("The UUID of the API key to update"),
		name: z.string().optional().describe("New display name for the key"),
		description: z.string().optional().describe("New description for the key"),
		scopes: z
			.array(z.string())
			.optional()
			.describe("New permission scopes for the key"),
		credit_limit: numberInput(z.number().positive())
			.optional()
			.describe("New credit limit for usage"),
		alert_threshold: numberInput(z.number().min(0).max(100))
			.optional()
			.describe("New alert threshold percentage (0-100)"),
		...usageLimitCadenceFields,
		rate_limit_rpm: numberInput(z.number().positive())
			.optional()
			.describe("Requests per minute; other stored rate limits are kept"),
		rate_limits: z
			.array(apiKeyRateLimitSchema)
			.nullable()
			.optional()
			.describe(
				"Replaces all rate limits, or null to clear; not with rate_limit_rpm",
			),
		reset_usage: z
			.boolean()
			.optional()
			.describe(
				"Set to true to reset current usage; an exhausted key returns to active",
			),
		default_config_id: z
			.string()
			.optional()
			.describe("New default configuration ID"),
		default_metadata: z
			.record(z.string(), z.string())
			.optional()
			.describe("New default metadata key-value pairs"),
		default_allow_config_override: z
			.boolean()
			.optional()
			.describe("Whether callers may override the key's default config"),
		alert_emails: z
			.array(z.string())
			.optional()
			.describe("New email addresses for alerts"),
		expires_at: z.iso
			.datetime({ offset: true })
			.nullable()
			.optional()
			.describe(
				"New expiration date in ISO 8601 format, or null to remove expiration",
			),
		allowed_ips: z
			.array(z.string())
			.min(1)
			.max(100)
			.nullable()
			.optional()
			.describe(
				"IP addresses or CIDR ranges allowed to use this key (1 to 100 entries; organisation service keys only); null removes the allowlist",
			),
		rotation_policy: rotationPolicySchema
			.nullable()
			.optional()
			.describe("Replacement rotation policy, or null to disable it"),
		...refusedArgumentShape("update_api_key"),
	},
	rotateApiKey: {
		id: z.string().uuid().describe("API key UUID obtained from list_api_keys"),
		key_transition_period_ms: numberInput(z.number().int().min(1_800_000))
			.optional()
			.describe(
				"Overlap in milliseconds while the previous key remains valid; minimum 1,800,000 (30 minutes), for example 3,600,000 for 1 hour",
			),
	},
	deleteApiKey: {
		id: z.string().uuid().describe("The UUID of the API key to delete"),
	},
} as const;

/** Providers that can't work without a credential, so a blank `key` is none. */
const AWS_PROVIDERS: ReadonlySet<string> = new Set(["bedrock", "sagemaker"]);

/** Why a virtual key create lacks a usable credential, or undefined if it has one. */
function credentialProblem(
	value: z.infer<z.ZodObject<typeof KEYS_TOOL_SCHEMAS.createVirtualKey>>,
): string | undefined {
	// A secret mapping stands in for the field it targets.
	const mapped = new Set(
		value.secret_mappings?.map((mapping) => mapping.target_field),
	);
	// Inside the AWS auth types a blank value is a missing one.
	const has = (inline: string | undefined, field: string) =>
		Boolean(inline?.trim()) || mapped.has(field);
	const hasKey = has(value.key, "key");
	const hasAccessKeyId = has(
		value.aws_access_key_id,
		"model_config.awsAccessKeyId",
	);
	const hasSecretKey = has(
		value.aws_secret_access_key,
		"model_config.awsSecretAccessKey",
	);
	const hasRoleArn = has(value.aws_role_arn, "model_config.awsRoleArn");
	// The schema has trimmed aws_auth_type, so a blank one is empty here.
	const authType =
		(value.aws_auth_type || undefined) ??
		(!hasRoleArn && (hasAccessKeyId || hasSecretKey) ? "accessKey" : undefined);

	const missing: string[] = [];
	switch (authType) {
		case "serviceRole":
			return undefined;
		case "accessKey":
			if (!hasAccessKeyId) {
				missing.push("aws_access_key_id");
			}
			// The Terraform provider's integration example (README, "AWS Bedrock
			// with Access Keys") passes the secret access key in `key`.
			if (!hasSecretKey && !hasKey) {
				missing.push("aws_secret_access_key (or key)");
			}
			break;
		case "assumedRole":
			if (!hasRoleArn) {
				missing.push("aws_role_arn");
			}
			break;
		case "apiKey":
			if (!hasKey) {
				missing.push("key");
			}
			break;
		default: {
			// Outside AWS an empty `key` counts: a self-hosted provider may
			// need none.
			if (
				(value.key !== undefined && !AWS_PROVIDERS.has(value.provider)) ||
				hasKey ||
				hasAccessKeyId ||
				hasRoleArn ||
				value.vertex_service_account_json !== undefined ||
				mapped.has("model_config.vertexServiceAccountJson") ||
				mapped.has("model_config.azureEntraClientSecret")
			) {
				return undefined;
			}
			const spelling = [
				"accessKey",
				"assumedRole",
				"serviceRole",
				"apiKey",
			].find((type) => type.toLowerCase() === authType?.toLowerCase());
			return spelling
				? `aws_auth_type is case-sensitive, use ${spelling}`
				: "key or a secret_mappings entry targeting key is required (AWS providers can pass aws_access_key_id with aws_secret_access_key, aws_role_arn or aws_auth_type serviceRole instead, Vertex AI vertex_service_account_json; Vertex AI and Azure Entra credentials can also come through secret_mappings targeting model_config.vertexServiceAccountJson or model_config.azureEntraClientSecret)";
		}
	}
	return missing.length === 0
		? undefined
		: `AWS ${authType} auth is missing ${missing.join(" and ")}; pass each inline or through secret_mappings`;
}

const createVirtualKeySchema = z
	.object(KEYS_TOOL_SCHEMAS.createVirtualKey)
	.superRefine((value, context) => {
		if (
			value.periodic_reset !== undefined &&
			value.periodic_reset_days !== undefined
		) {
			context.addIssue({
				code: "custom",
				path: ["periodic_reset_days"],
				message:
					"periodic_reset and periodic_reset_days are mutually exclusive",
			});
		}
		const message = credentialProblem(value);
		if (message !== undefined) {
			context.addIssue({ code: "custom", path: [], message });
		}
	});

const createApiKeySchema = z
	.object(KEYS_TOOL_SCHEMAS.createApiKey)
	.superRefine((value, ctx) => {
		if (
			value.periodic_reset !== undefined &&
			value.periodic_reset_days !== undefined
		) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["periodic_reset_days"],
				message:
					"periodic_reset and periodic_reset_days are mutually exclusive",
			});
		}
		if (value.type === "workspace" && !value.workspace_id) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["workspace_id"],
				message: "workspace_id is required when type is 'workspace'",
			});
		}
		if (value.sub_type === "user" && !value.user_id) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["user_id"],
				message: "user_id is required when sub_type is 'user'",
			});
		}
	});

function formatKeyUsageLimits(
	limits: VirtualKeyUsageLimits | ApiKeyUsageLimits | null,
): Pick<
	VirtualKeyUsageLimits | ApiKeyUsageLimits,
	| "type"
	| "credit_limit"
	| "alert_threshold"
	| "periodic_reset"
	| "periodic_reset_days"
	| "next_usage_reset_at"
> | null {
	return limits
		? {
				type: limits.type,
				credit_limit: limits.credit_limit,
				alert_threshold: limits.alert_threshold,
				periodic_reset: limits.periodic_reset,
				periodic_reset_days: limits.periodic_reset_days,
				next_usage_reset_at: limits.next_usage_reset_at,
			}
		: null;
}

function formatKeyRateLimits(
	limits: (VirtualKeyRateLimit | ApiKeyRateLimit)[] | null | undefined,
):
	| Pick<VirtualKeyRateLimit | ApiKeyRateLimit, "type" | "unit" | "value">[]
	| null {
	return (
		limits?.map((limit) => ({
			type: limit.type,
			unit: limit.unit,
			value: limit.value,
		})) ?? null
	);
}

/** The credentials that were passed, under the names Portkey's API uses. */
function providerCredentials(
	params: z.infer<z.ZodObject<typeof virtualKeyCredentialFields>>,
): Partial<CreateVirtualKeyRequest> {
	const named = {
		awsAuthType: params.aws_auth_type,
		awsAccessKeyId: params.aws_access_key_id,
		awsSecretAccessKey: params.aws_secret_access_key,
		awsRegion: params.aws_region,
		awsRoleArn: params.aws_role_arn,
		awsExternalId: params.aws_external_id,
		vertexProjectId: params.vertex_project_id,
		vertexRegion: params.vertex_region,
		vertexServiceAccountJson: params.vertex_service_account_json,
		workersAiAccountId: params.workers_ai_account_id,
	};
	return Object.fromEntries(
		Object.entries(named).filter(([, value]) => value !== undefined),
	);
}

// Portkey treats the AWS external ID as a stored secret; its name doesn't say so.
function formatModelConfig(
	modelConfig: VirtualKey["model_config"],
): Record<string, unknown> {
	const masked = redactCredentials(modelConfig) as Record<string, unknown>;
	return masked?.awsExternalId
		? { ...masked, awsExternalId: REDACTED }
		: masked;
}

function formatVirtualKey(key: VirtualKey): {
	name: string;
	slug: string;
	status: VirtualKey["status"];
	note: string | null;
	usage_limits: ReturnType<typeof formatKeyUsageLimits>;
	rate_limits: ReturnType<typeof formatKeyRateLimits>;
	reset_usage: number | null;
	created_at: string;
	model_config: Record<string, unknown>;
	expires_at?: string | null;
	secret_mappings?: VirtualKey["secret_mappings"];
} {
	return {
		name: key.name,
		slug: key.slug,
		status: key.status,
		note: key.note,
		usage_limits: formatKeyUsageLimits(key.usage_limits),
		rate_limits: formatKeyRateLimits(key.rate_limits),
		reset_usage: key.reset_usage,
		created_at: key.created_at,
		model_config: formatModelConfig(key.model_config),
		expires_at: key.expires_at,
		secret_mappings: key.secret_mappings,
	};
}

/**
 * A key's defaults with the config override flag it really has. The API returns
 * the flag at the top level, as 0, 1 or null, and can hold a stale false under
 * `defaults` for a key with nothing set, which sent back would lock the config.
 * The nested value only counts when there's no top-level field.
 */
function defaultsWithOverride(apiKey: ApiKey): ApiKey["defaults"] {
	const { allow_config_override: flag, defaults } = apiKey;
	if (flag === undefined) return defaults;
	const { allow_config_override: _nested, ...rest } = defaults ?? {};
	if (flag === null) return defaults ? rest : null;
	return { ...rest, allow_config_override: Boolean(flag) };
}

/**
 * list_api_keys omits reset_usage to keep list payloads lean; get_api_key
 * surfaces it between expires_at and created_at. Both share the same
 * usage_limits/rate_limits mapping via formatKeyUsageLimits/formatKeyRateLimits
 * but are kept as separate literals so each preserves its own JSON field order.
 */
function formatApiKeySummary(apiKey: ApiKey): {
	id: string;
	name: string;
	description?: string;
	type: ApiKey["type"];
	status: ApiKey["status"];
	organisation_id: string;
	workspace_id?: string;
	user_id?: string;
	scopes: string[];
	usage_limits: ReturnType<typeof formatKeyUsageLimits>;
	rate_limits: ReturnType<typeof formatKeyRateLimits>;
	defaults: ApiKey["defaults"];
	alert_emails: string[];
	expires_at: string | null;
	allowed_ips?: string[] | null;
	created_at: string;
	last_updated_at: string;
	last_rotated_at?: string | null;
	creation_mode: ApiKey["creation_mode"];
} {
	return {
		id: apiKey.id,
		name: apiKey.name,
		description: apiKey.description,
		type: apiKey.type,
		status: apiKey.status,
		organisation_id: apiKey.organisation_id,
		workspace_id: apiKey.workspace_id,
		user_id: apiKey.user_id,
		scopes: apiKey.scopes,
		usage_limits: formatKeyUsageLimits(apiKey.usage_limits),
		rate_limits: formatKeyRateLimits(apiKey.rate_limits),
		defaults: defaultsWithOverride(apiKey),
		alert_emails: apiKey.alert_emails,
		expires_at: apiKey.expires_at,
		allowed_ips: apiKey.allowed_ips,
		created_at: apiKey.created_at,
		last_updated_at: apiKey.last_updated_at,
		last_rotated_at: apiKey.last_rotated_at,
		creation_mode: apiKey.creation_mode,
	};
}

function formatApiKey(
	apiKey: ApiKey,
	reveal = false,
): {
	id: string;
	name: string;
	description?: string;
	type: ApiKey["type"];
	status: ApiKey["status"];
	organisation_id: string;
	workspace_id?: string;
	user_id?: string;
	scopes: string[];
	usage_limits: ReturnType<typeof formatKeyUsageLimits>;
	rate_limits: ReturnType<typeof formatKeyRateLimits>;
	defaults: ApiKey["defaults"];
	alert_emails: string[];
	expires_at: string | null;
	reset_usage: number | null;
	allowed_ips?: string[] | null;
	created_at: string;
	last_updated_at: string;
	last_rotated_at?: string | null;
	creation_mode: ApiKey["creation_mode"];
	key?: string;
} {
	return {
		id: apiKey.id,
		name: apiKey.name,
		description: apiKey.description,
		type: apiKey.type,
		status: apiKey.status,
		organisation_id: apiKey.organisation_id,
		workspace_id: apiKey.workspace_id,
		user_id: apiKey.user_id,
		scopes: apiKey.scopes,
		usage_limits: formatKeyUsageLimits(apiKey.usage_limits),
		rate_limits: formatKeyRateLimits(apiKey.rate_limits),
		defaults: defaultsWithOverride(apiKey),
		alert_emails: apiKey.alert_emails,
		expires_at: apiKey.expires_at,
		reset_usage: apiKey.reset_usage,
		allowed_ips: apiKey.allowed_ips,
		created_at: apiKey.created_at,
		last_updated_at: apiKey.last_updated_at,
		last_rotated_at: apiKey.last_rotated_at,
		creation_mode: apiKey.creation_mode,
		...(reveal ? { key: apiKey.key } : {}),
	};
}

export function registerKeysTools(
	server: McpServer,
	service: PortkeyService,
): void {
	// List virtual keys tool
	server.registerTool(
		"list_virtual_keys",
		{
			description:
				"List provider API keys stored as virtual keys in your Portkey org. Use this to find slugs before wiring prompts/configs or auditing limits. Returns total plus name, slug, status, usage limits, rate limits, reset state, and model config.",
			inputSchema: KEYS_TOOL_SCHEMAS.listVirtualKeys,
		},
		async (params) => {
			const virtualKeys = await service.keys.listVirtualKeys({
				current_page: params.current_page,
				page_size: params.page_size,
			});
			return jsonResult({
				total: virtualKeys.total,
				virtual_keys: virtualKeys.data.map(formatVirtualKey),
			});
		},
	);

	// Phase 2: Create virtual key tool
	server.registerTool(
		"create_virtual_key",
		{
			description:
				"Store a provider API key as a virtual key. The raw key is encrypted and only returned at creation time, so save the returned slug and use it in prompts/configs. Optional usage and rate limits apply immediately, and the tool returns the new slug.",
			inputSchema: KEYS_TOOL_SCHEMAS.createVirtualKey,
		},
		async (params) => {
			assertNoRefusedArguments("create_virtual_key", params);
			const validated = createVirtualKeySchema.parse(params);
			assertNoRedactedMarkers(validated);
			const body: CreateVirtualKeyRequest = {
				name: validated.name,
				provider: validated.provider,
				key: validated.key,
				note: validated.note,
				workspace_id: validated.workspace_id,
				apiVersion: validated.api_version,
				resourceName: validated.resource_name,
				deploymentName: validated.deployment_name,
				deploymentConfig: validated.deployment_configurations?.map(
					(configuration) => ({
						apiVersion: configuration.api_version,
						deploymentName: configuration.deployment_name,
						...(configuration.alias !== undefined
							? { alias: configuration.alias }
							: {}),
						...(configuration.is_default !== undefined
							? { is_default: configuration.is_default }
							: {}),
					}),
				),
				usage_limits: buildUsageLimits({
					credit_limit: validated.credit_limit,
					alert_threshold: validated.alert_threshold,
					type: validated.usage_limit_type,
					periodic_reset: validated.periodic_reset,
					periodic_reset_days: validated.periodic_reset_days,
					next_usage_reset_at: validated.next_usage_reset_at,
				}),
				rate_limits: buildRateLimitsRpm(validated.rate_limit_rpm),
				expires_at: validated.expires_at,
				secret_mappings: validated.secret_mappings,
				...providerCredentials(validated),
			};
			const result = await scrubWriteErrors(virtualKeySecrets(body), () =>
				service.keys.createVirtualKey(body),
			);

			// Handle both response formats: { data: { slug } } or { slug }
			const slug = result.data?.slug ?? (result as { slug?: string }).slug;
			return jsonResult({
				message: `Successfully created virtual key "${validated.name}"`,
				success: result.success,
				slug,
			});
		},
	);

	// Phase 2: Get virtual key tool
	server.registerTool(
		"get_virtual_key",
		{
			description:
				"Fetch one virtual key by slug, including metadata, a masked secret, limits, status, and model config. Credential-like model config values are masked as [REDACTED]. Use this before updating or to inspect the current configuration.",
			inputSchema: KEYS_TOOL_SCHEMAS.getVirtualKey,
		},
		async (params) => {
			const virtualKey = await service.keys.getVirtualKey(params.slug);
			return jsonResult(formatVirtualKey(virtualKey));
		},
	);

	// Phase 2: Update virtual key tool
	server.registerTool(
		"update_virtual_key",
		{
			description:
				"Update a virtual key's name, secret, note, or limits. Rotating the key takes effect immediately, and limit changes apply to downstream prompts and configs using this slug. Returns success when Portkey accepts the update. Limit updates read the current limits and write them back, and Portkey has no conditional writes, so concurrent limit updates to the same resource can overwrite each other. Serialize them.",
			inputSchema: KEYS_TOOL_SCHEMAS.updateVirtualKey,
		},
		async (params) => {
			assertNoRefusedArguments("update_virtual_key", params);
			// list_audit_logs masks the bare `key` on a virtual key write, so a
			// replayed body would overwrite the stored provider key.
			assertNoRedactedMarkers(params);
			assertResetCadenceExclusive(params);
			assertOneRateLimitForm(
				params.rate_limits,
				"rate_limit_rpm",
				params.rate_limit_rpm,
			);
			// The usage and rate limit merges share one read, and a failed read
			// throws before anything is written.
			let pendingRead:
				| ReturnType<typeof service.keys.getVirtualKey>
				| undefined;
			const readKey = () => {
				pendingRead ??= service.keys.getVirtualKey(params.slug);
				return pendingRead;
			};
			const usageLimits = await mergeUsageLimitsUpdate(
				buildUsageLimitsUpdate({
					credit_limit: params.credit_limit,
					alert_threshold: params.alert_threshold,
					type: params.usage_limit_type,
					periodic_reset: params.periodic_reset,
					periodic_reset_days: params.periodic_reset_days,
					next_usage_reset_at: params.next_usage_reset_at,
				}),
				async () => (await readKey()).usage_limits,
			);
			const rateLimits =
				params.rate_limit_rpm === undefined
					? params.rate_limits
					: mergeRequestRateLimit((await readKey()).rate_limits, {
							type: "requests",
							unit: "rpm",
							value: params.rate_limit_rpm,
						});
			const body: UpdateVirtualKeyRequest = {
				name: params.name,
				key: params.key,
				note: params.note,
				usage_limits: usageLimits,
				rate_limits: rateLimits,
				deploymentConfig: params.deployment_configurations?.map(
					(configuration) => ({
						apiVersion: configuration.api_version,
						deploymentName: configuration.deployment_name,
						...(configuration.alias !== undefined
							? { alias: configuration.alias }
							: {}),
						...(configuration.is_default !== undefined
							? { is_default: configuration.is_default }
							: {}),
					}),
				),
				secret_mappings: params.secret_mappings,
			};
			const result = await scrubWriteErrors(virtualKeySecrets(body), () =>
				service.keys.updateVirtualKey(params.slug, body),
			);

			return jsonResult({
				message: `Successfully updated virtual key "${params.slug}"`,
				success: result.success,
			});
		},
	);

	// Phase 2: Delete virtual key tool
	server.registerTool(
		"delete_virtual_key",
		{
			description:
				"Delete a virtual key by slug. This is irreversible and will break prompts and configs that reference the slug, so confirm no active dependencies first. Returns success after removal.",
			inputSchema: KEYS_TOOL_SCHEMAS.deleteVirtualKey,
		},
		async (params) => {
			const result = await service.keys.deleteVirtualKey(params.slug);
			return jsonResult({
				message: `Successfully deleted virtual key "${params.slug}"`,
				success: result.success,
			});
		},
	);

	// Phase 2: Create API key tool
	server.registerTool(
		"create_api_key",
		{
			description:
				"Create a Portkey API key for auth. Org keys grant broader access; workspace keys are scoped. WARNING: The key secret is returned ONCE in the tool result and will be visible in MCP transcripts and LLM context, so store it securely immediately. Using the key grants access immediately according to its scopes, defaults, and limits. Workspace keys require workspace_id and user keys require user_id.",
			inputSchema: KEYS_TOOL_SCHEMAS.createApiKey,
		},
		async (params) => {
			assertNoRefusedArguments("create_api_key", params);
			const validated = createApiKeySchema.parse(params);
			// Audit logs mask credential-named metadata keys, so a replayed body
			// would store the mask.
			assertNoRedactedMarkers(
				{ default_metadata: validated.default_metadata },
				CREATE_MARKER_HINT,
			);
			const body = {
				name: validated.name,
				description: validated.description,
				organisation_id: validated.organisation_id,
				workspace_id: validated.workspace_id,
				user_id: validated.user_id,
				scopes: validated.scopes,
				usage_limits: buildUsageLimits({
					credit_limit: validated.credit_limit,
					alert_threshold: validated.alert_threshold,
					type: validated.usage_limit_type,
					periodic_reset: validated.periodic_reset,
					periodic_reset_days: validated.periodic_reset_days,
					next_usage_reset_at: validated.next_usage_reset_at,
				}),
				rate_limits:
					validated.rate_limits === undefined
						? buildRateLimitsRpm(validated.rate_limit_rpm)
						: validated.rate_limits,
				defaults: (() => {
					const d: Record<string, unknown> = {};
					if (validated.default_config_id !== undefined)
						d.config_id = validated.default_config_id;
					if (validated.default_metadata !== undefined)
						d.metadata = validated.default_metadata;
					if (validated.default_allow_config_override !== undefined)
						d.allow_config_override = validated.default_allow_config_override;
					return Object.keys(d).length > 0 ? d : undefined;
				})(),
				alert_emails: validated.alert_emails,
				expires_at: validated.expires_at,
				...(validated.allowed_ips !== undefined
					? { allowed_ips: validated.allowed_ips }
					: {}),
				rotation_policy: validated.rotation_policy,
			};
			const result = await scrubWriteErrors(body, () =>
				service.keys.createApiKey(
					validated.type,
					validated.sub_type,
					body,
					body,
				),
			);

			return jsonResult({
				message: `Successfully created API key "${validated.name}"`,
				id: result.id,
				key: result.key,
			});
		},
	);

	// Phase 2: List API keys tool
	server.registerTool(
		"list_api_keys",
		{
			description:
				"List Portkey API keys for auditing access, scopes, defaults, limits, and expiration. Use this for API keys only; use list_virtual_keys for provider keys. Returns total plus id, type, status, workspace/user scope, limits, defaults, alert emails, creation mode, and the last rotation timestamp when available.",
			inputSchema: KEYS_TOOL_SCHEMAS.listApiKeys,
		},
		async (params) => {
			const apiKeys = await service.keys.listApiKeys({
				page_size: params.page_size,
				current_page: params.current_page,
				workspace_id: params.workspace_id,
			});

			return jsonResult({
				total: apiKeys.total,
				api_keys: apiKeys.data.map(formatApiKeySummary),
			});
		},
	);

	// Phase 2: Get API key tool
	server.registerTool(
		"get_api_key",
		{
			description:
				"Fetch one API key by UUID. By default the key value is not included in the output; reveal=true asks Portkey to reveal it and includes whatever comes back. Portkey only reveals to signed-in users with update permission, so with this server's API-key auth the value usually stays masked. Use this to inspect scopes, defaults, limits, expiration, reset state, and the last rotation timestamp when available before changing access.",
			inputSchema: KEYS_TOOL_SCHEMAS.getApiKey,
		},
		async (params) => {
			const apiKey = await service.keys.getApiKey(
				params.id,
				params.reveal ? { reveal: true } : undefined,
			);
			return jsonResult(formatApiKey(apiKey, params.reveal));
		},
	);

	// Phase 2: Update API key tool
	server.registerTool(
		"update_api_key",
		{
			description:
				"Update an API key's name, description, scopes, defaults, or limits, unlike delete_api_key which revokes it or create_api_key which issues a new one. Changes take effect immediately for downstream callers, type and sub-type stay fixed after creation, and the call returns success without rotating the secret. Limit updates read the current limits and write them back, and Portkey has no conditional writes, so concurrent limit updates to the same resource can overwrite each other. Serialize them. Passing any default_* argument also reads the key's defaults, overlays the passed fields and writes them back, so serialize those too.",
			inputSchema: KEYS_TOOL_SCHEMAS.updateApiKey,
		},
		async (params) => {
			assertNoRefusedArguments("update_api_key", params);
			const suppliedDefaults = {
				...(params.default_config_id !== undefined
					? { config_id: params.default_config_id }
					: {}),
				...(params.default_metadata !== undefined
					? { metadata: params.default_metadata }
					: {}),
				...(params.default_allow_config_override !== undefined
					? { allow_config_override: params.default_allow_config_override }
					: {}),
			};
			// Audit logs mask credential-named metadata keys, so a replayed body
			// would overwrite the stored value.
			assertNoRedactedMarkers(
				{ default_metadata: params.default_metadata },
				"default_metadata is sent whole, so leaving a key out removes it: send the real value, or leave default_metadata out altogether.",
			);
			assertResetCadenceExclusive(params);
			assertOneRateLimitForm(
				params.rate_limits,
				"rate_limit_rpm",
				params.rate_limit_rpm,
			);
			// The usage limit, rate limit and defaults merges share one read, and a
			// failed read throws before anything is written.
			let pendingRead: ReturnType<typeof service.keys.getApiKey> | undefined;
			const readKey = () => {
				pendingRead ??= service.keys.getApiKey(params.id);
				return pendingRead;
			};
			const usageLimits = await mergeUsageLimitsUpdate(
				buildUsageLimitsUpdate({
					credit_limit: params.credit_limit,
					alert_threshold: params.alert_threshold,
					type: params.usage_limit_type,
					periodic_reset: params.periodic_reset,
					periodic_reset_days: params.periodic_reset_days,
					next_usage_reset_at: params.next_usage_reset_at,
				}),
				async () => (await readKey()).usage_limits,
			);
			const rateLimits =
				params.rate_limit_rpm === undefined
					? params.rate_limits
					: mergeRequestRateLimit((await readKey()).rate_limits, {
							type: "requests",
							unit: "rpm",
							value: params.rate_limit_rpm,
						});
			const defaults =
				Object.keys(suppliedDefaults).length > 0
					? {
							...withoutNullValues(defaultsWithOverride(await readKey())),
							...suppliedDefaults,
						}
					: undefined;
			const body: UpdateApiKeyRequest = {
				name: params.name,
				description: params.description,
				scopes: params.scopes,
				usage_limits: usageLimits,
				rate_limits: rateLimits,
				...(params.reset_usage !== undefined
					? { reset_usage: params.reset_usage }
					: {}),
				defaults,
				alert_emails: params.alert_emails,
				expires_at: params.expires_at,
				...(params.allowed_ips !== undefined
					? { allowed_ips: params.allowed_ips }
					: {}),
				...(params.rotation_policy !== undefined
					? { rotation_policy: params.rotation_policy }
					: {}),
			};
			const result = await scrubWriteErrors(body, () =>
				service.keys.updateApiKey(params.id, body, body),
			);

			return jsonResult({
				message: `Successfully updated API key "${params.id}"`,
				success: result.success,
			});
		},
	);

	// Phase 2: Delete API key tool
	server.registerTool(
		"delete_api_key",
		{
			description:
				"Delete an API key by UUID. This cannot be undone, revokes access immediately, and can break active sessions using the key. Returns success after revocation.",
			inputSchema: KEYS_TOOL_SCHEMAS.deleteApiKey,
		},
		async (params) => {
			const result = await service.keys.deleteApiKey(params.id);
			return jsonResult({
				message: `Successfully deleted API key "${params.id}"`,
				success: result.success,
			});
		},
	);

	server.registerTool(
		"rotate_api_key",
		{
			description:
				"Rotate an API key without changing its identity or scopes. The new secret is returned once and exposed to this MCP transcript, while the previous secret remains valid until key_transition_expires_at. Store the new key securely, update callers during the transition window, and never log either secret.",
			inputSchema: KEYS_TOOL_SCHEMAS.rotateApiKey,
			annotations: {
				title: "Rotate API Key",
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: true,
			},
		},
		async (params) => {
			const result = await service.keys.rotateApiKey(params.id, {
				key_transition_period_ms: params.key_transition_period_ms,
			});
			return jsonResult({
				message: `Successfully rotated API key "${result.id}"`,
				warning:
					"Copy this new key now; it is returned only once. Replace callers before key_transition_expires_at and never log either key.",
				id: result.id,
				key: result.key,
				key_transition_expires_at: result.key_transition_expires_at,
			});
		},
	);
}
