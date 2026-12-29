import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	assertOneRateLimitForm,
	buildRateLimits,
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
import {
	assertNoRefusedArguments,
	refusedArgumentShape,
} from "./refused-arguments.js";
import { jsonResult } from "./utils.js";

const providerRateLimitSchema = z.object({
	type: z.enum(["requests", "tokens"]).describe("What the limit counts"),
	unit: z.enum(["rpm", "rph", "rpd"]).describe("Rate window"),
	value: numberInput(z.number().int().nonnegative()).describe(
		"Maximum per window",
	),
});

const PROVIDERS_TOOL_SCHEMAS = {
	listProviders: {
		current_page: CurrentPageSchema,
		page_size: PageSizeSchema.describe(
			"Number of results per page (max 100, default 50)",
		),
		workspace_id: z
			.string()
			.optional()
			.describe(
				"Workspace ID - required when using organization admin keys, optional with workspace API keys",
			),
	},
	createProvider: {
		name: z.string().describe("Display name for the provider"),
		integration_id: z
			.string()
			.describe(
				"Integration slug for the provider (e.g., 'openai', 'anthropic', 'azure-openai')",
			),
		workspace_id: z
			.string()
			.optional()
			.describe(
				"Workspace ID - required when using organization admin API keys",
			),
		slug: z
			.string()
			.optional()
			.describe(
				"Custom slug for the provider. Auto-generated with random suffix if omitted",
			),
		note: z
			.string()
			.optional()
			.describe("Optional note or description for the provider"),
		credit_limit: numberInput(z.number().positive())
			.optional()
			.describe("Credit limit for usage"),
		alert_threshold: numberInput(z.number().min(0).max(100))
			.optional()
			.describe("Alert threshold percentage (0-100)"),
		usage_limit_type: z
			.enum(["cost", "tokens"])
			.optional()
			.describe(
				"Type of usage limit: 'cost' (monetary) or 'tokens' (token count). Defaults to 'cost'.",
			),
		periodic_reset: z
			.enum(["monthly", "weekly"])
			.optional()
			.describe(
				"Period for resetting usage limits: 'monthly' or 'weekly'. Defaults to 'monthly'.",
			),
		periodic_reset_days: numberInput(z.number().int().min(1).max(365))
			.optional()
			.describe(
				"Custom reset cadence in days, 1 through 365. Mutually exclusive with periodic_reset.",
			),
		next_usage_reset_at: nextUsageResetAtSchema,
		rate_limit_value: numberInput(z.number().positive())
			.optional()
			.describe("Must be provided together with rate_limit_unit."),
		rate_limit_unit: z
			.enum(["rpm", "rph", "rpd"])
			.optional()
			.describe(
				"Must be provided together with rate_limit_value. Values: 'rpm' (requests/min), 'rph' (requests/hour), or 'rpd' (requests/day).",
			),
		expires_at: z
			.string()
			.optional()
			.describe("Expiration date in ISO 8601 format"),
		...refusedArgumentShape("create_provider"),
	},
	getProvider: {
		slug: z
			.string()
			.describe("The unique slug identifier of the provider to retrieve"),
		workspace_id: z
			.string()
			.optional()
			.describe("Workspace ID - required when using organization admin keys"),
	},
	updateProvider: {
		slug: z.string().describe("The slug of the provider to update"),
		workspace_id: z
			.string()
			.optional()
			.describe("Workspace ID - required when using organization admin keys"),
		name: z.string().optional().describe("New display name for the provider"),
		note: z
			.string()
			.optional()
			.describe("New note or description for the provider"),
		credit_limit: numberInput(z.number().positive())
			.optional()
			.describe("New credit limit for usage"),
		alert_threshold: numberInput(z.number().min(0).max(100))
			.optional()
			.describe("New alert threshold percentage (0-100)"),
		usage_limit_type: z
			.enum(["cost", "tokens"])
			.optional()
			.describe(
				"Usage limit type: 'cost' or 'tokens'. If omitted, preserves the existing type; defaults to 'cost' when no limits exist.",
			),
		periodic_reset: z
			.enum(["monthly", "weekly"])
			.optional()
			.describe(
				"Reset period: 'monthly' or 'weekly'. If omitted, preserves the existing cadence, including custom reset days; defaults to 'monthly' when no limits exist.",
			),
		periodic_reset_days: numberInput(z.number().int().min(1).max(365))
			.optional()
			.describe(
				"Custom reset cadence in days, 1 through 365. Mutually exclusive with periodic_reset.",
			),
		next_usage_reset_at: nextUsageResetAtSchema,
		rate_limit_value: numberInput(z.number().positive())
			.optional()
			.describe(
				"Requests per window; needs rate_limit_unit. Other stored rate limits are kept.",
			),
		rate_limit_unit: z
			.enum(["rpm", "rph", "rpd"])
			.optional()
			.describe(
				"Rate limit unit: 'rpm' (requests per minute), 'rph' (requests per hour), or 'rpd' (requests per day). Must be provided together with rate_limit_value.",
			),
		rate_limits: z
			.array(providerRateLimitSchema)
			.optional()
			.describe("Replaces all rate limits; not with rate_limit_value"),
		expires_at: z
			.string()
			.optional()
			.describe("New expiration date in ISO 8601 format"),
		reset_usage: z
			.boolean()
			.optional()
			.describe("Set to true to reset accumulated usage metrics"),
		...refusedArgumentShape("update_provider"),
	},
	deleteProvider: {
		slug: z.string().describe("The slug of the provider to delete"),
		workspace_id: z
			.string()
			.optional()
			.describe("Workspace ID - required when using organization admin keys"),
	},
} as const;

const RATE_LIMIT_PAIR_MESSAGE =
	"rate_limit_value and rate_limit_unit must be provided together";

function hasCompleteRateLimitPair(value: {
	rate_limit_value?: number;
	rate_limit_unit?: string;
}): boolean {
	return (
		(value.rate_limit_value === undefined) ===
		(value.rate_limit_unit === undefined)
	);
}

const createProviderSchema = z
	.object(PROVIDERS_TOOL_SCHEMAS.createProvider)
	.refine(hasCompleteRateLimitPair, {
		path: ["rate_limit_unit"],
		message: RATE_LIMIT_PAIR_MESSAGE,
	})
	.refine(
		(value) =>
			value.periodic_reset === undefined ||
			value.periodic_reset_days === undefined,
		{
			path: ["periodic_reset_days"],
			message: "periodic_reset and periodic_reset_days are mutually exclusive",
		},
	);

const updateProviderSchema = z
	.object(PROVIDERS_TOOL_SCHEMAS.updateProvider)
	.refine(hasCompleteRateLimitPair, {
		path: ["rate_limit_unit"],
		message: RATE_LIMIT_PAIR_MESSAGE,
	})
	.refine(
		(value) =>
			value.periodic_reset === undefined ||
			value.periodic_reset_days === undefined,
		{
			path: ["periodic_reset_days"],
			message: "periodic_reset and periodic_reset_days are mutually exclusive",
		},
	);

export function registerProvidersTools(
	server: McpServer,
	service: PortkeyService,
): void {
	// List providers tool
	server.registerTool(
		"list_providers",
		{
			description:
				"List workspace-scoped provider instances and their limits or status. Use this to find provider slugs for workspace-level updates; use list_integrations for the org-level source connection. Returns total plus provider name, slug, integration, status, limits, expiration, and reset flags.",
			inputSchema: PROVIDERS_TOOL_SCHEMAS.listProviders,
		},
		async (params) => {
			const providers = await service.providers.listProviders({
				current_page: params.current_page,
				page_size: params.page_size,
				workspace_id: params.workspace_id,
			});

			return jsonResult({
				total: providers.total,
				providers: providers.data.map((provider) => ({
					name: provider.name,
					slug: provider.slug,
					integration_id: provider.integration_id,
					status: provider.status,
					note: provider.note,
					usage_limits: provider.usage_limits
						? {
								type: provider.usage_limits.type,
								credit_limit: provider.usage_limits.credit_limit,
								alert_threshold: provider.usage_limits.alert_threshold,
								periodic_reset: provider.usage_limits.periodic_reset,
								periodic_reset_days: provider.usage_limits.periodic_reset_days,
								next_usage_reset_at: provider.usage_limits.next_usage_reset_at,
							}
						: null,
					rate_limits:
						provider.rate_limits?.map((limit) => ({
							type: limit.type,
							unit: limit.unit,
							value: limit.value,
						})) ?? null,
					reset_usage: provider.reset_usage,
					expires_at: provider.expires_at,
					created_at: provider.created_at,
				})),
			});
		},
	);

	// Create provider tool
	server.registerTool(
		"create_provider",
		{
			description:
				"Create a workspace provider backed by an org integration. The provider inherits the integration key, but its limits and expiration are enforced independently for that workspace. Returns the new provider id and slug.",
			inputSchema: PROVIDERS_TOOL_SCHEMAS.createProvider,
		},
		async (rawParams) => {
			assertNoRefusedArguments("create_provider", rawParams);
			const params = createProviderSchema.parse(rawParams);
			const result = await service.providers.createProvider({
				name: params.name,
				integration_id: params.integration_id,
				workspace_id: params.workspace_id,
				slug: params.slug,
				note: params.note,
				usage_limits: buildUsageLimits({
					credit_limit: params.credit_limit,
					alert_threshold: params.alert_threshold,
					type: params.usage_limit_type,
					periodic_reset: params.periodic_reset,
					periodic_reset_days: params.periodic_reset_days,
					next_usage_reset_at: params.next_usage_reset_at,
				}),
				rate_limits:
					params.rate_limit_value !== undefined &&
					params.rate_limit_unit !== undefined
						? buildRateLimits({
								value: params.rate_limit_value,
								unit: params.rate_limit_unit,
							})
						: undefined,
				expires_at: params.expires_at,
			});

			return jsonResult({
				message: `Successfully created provider "${params.name}"`,
				id: result.id,
				slug: result.slug,
			});
		},
	);

	// Get provider tool
	server.registerTool(
		"get_provider",
		{
			description:
				"Fetch one provider by slug, including limits, rate settings, expiration, and reset status. Use this to check consumption or audit configuration before updating.",
			inputSchema: PROVIDERS_TOOL_SCHEMAS.getProvider,
		},
		async (params) => {
			const provider = await service.providers.getProvider(
				params.slug,
				params.workspace_id,
			);

			return jsonResult({
				name: provider.name,
				slug: provider.slug,
				integration_id: provider.integration_id,
				status: provider.status,
				note: provider.note,
				usage_limits: provider.usage_limits
					? {
							type: provider.usage_limits.type,
							credit_limit: provider.usage_limits.credit_limit,
							alert_threshold: provider.usage_limits.alert_threshold,
							periodic_reset: provider.usage_limits.periodic_reset,
							periodic_reset_days: provider.usage_limits.periodic_reset_days,
							next_usage_reset_at: provider.usage_limits.next_usage_reset_at,
						}
					: null,
				rate_limits:
					provider.rate_limits?.map((limit) => ({
						type: limit.type,
						unit: limit.unit,
						value: limit.value,
					})) ?? null,
				reset_usage: provider.reset_usage,
				expires_at: provider.expires_at,
				created_at: provider.created_at,
			});
		},
	);

	// Update provider tool
	server.registerTool(
		"update_provider",
		{
			description:
				"Update a provider's metadata, limits, or expiration. reset_usage clears accumulated usage counters immediately, so use it only when you intend to reset quota tracking. Returns the updated provider id and slug. Limit updates read the current limits and write them back, and Portkey has no conditional writes, so concurrent limit updates to the same resource can overwrite each other. Serialize them.",
			inputSchema: PROVIDERS_TOOL_SCHEMAS.updateProvider,
		},
		async (rawParams) => {
			assertNoRefusedArguments("update_provider", rawParams);
			const params = updateProviderSchema.parse(rawParams);
			assertOneRateLimitForm(
				params.rate_limits,
				"rate_limit_value",
				params.rate_limit_value,
			);
			// The usage and rate limit merges share one read, and a failed read
			// throws before anything is written.
			let pendingRead:
				| ReturnType<typeof service.providers.getProvider>
				| undefined;
			const readProvider = () => {
				pendingRead ??= service.providers.getProvider(
					params.slug,
					params.workspace_id,
				);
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
				async () => (await readProvider()).usage_limits,
			);
			const rateLimits =
				params.rate_limit_value !== undefined &&
				params.rate_limit_unit !== undefined
					? mergeRequestRateLimit((await readProvider()).rate_limits, {
							type: "requests",
							unit: params.rate_limit_unit,
							value: params.rate_limit_value,
						})
					: params.rate_limits;
			const result = await service.providers.updateProvider(
				params.slug,
				{
					name: params.name,
					note: params.note,
					usage_limits: usageLimits,
					rate_limits: rateLimits,
					expires_at: params.expires_at,
					reset_usage: params.reset_usage,
				},
				params.workspace_id,
			);

			return jsonResult({
				message: `Successfully updated provider "${params.slug}"`,
				id: result.id,
				slug: result.slug,
			});
		},
	);

	// Delete provider tool
	server.registerTool(
		"delete_provider",
		{
			description:
				"Delete a workspace provider by slug. This is irreversible and will break prompts, configs, and virtual keys that reference it; use delete_integration for the org source instead. Returns success after the provider is removed.",
			inputSchema: PROVIDERS_TOOL_SCHEMAS.deleteProvider,
		},
		async (params) => {
			await service.providers.deleteProvider(params.slug, params.workspace_id);

			return jsonResult({
				message: `Successfully deleted provider "${params.slug}"`,
				success: true,
			});
		},
	);
}
