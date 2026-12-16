import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	assertNoRedactedMarkers,
	diffRedactedForResult,
	redactCredentials,
} from "../lib/credential-redaction.js";
import { CurrentPageSchema, PageSizeSchema } from "../lib/schemas.js";
import type { ConfigDetails } from "../services/configs.service.js";
import type { PortkeyService } from "../services/index.js";
import { jsonResult } from "./utils.js";

const configTargetSchema = z
	.object({
		provider: z
			.string()
			.optional()
			.describe("Provider slug to route requests to"),
		virtual_key: z
			.string()
			.optional()
			.describe("Virtual key slug to use for this routing target"),
	})
	// Keep unknown keys so assertNoRedactedMarkers sees a "[REDACTED]" under
	// any of them; buildConfigPayload sends only provider and virtual_key.
	.passthrough()
	.refine((target) => target.provider || target.virtual_key, {
		message: "Each target must have at least provider or virtual_key",
	});

const CONFIGS_TOOL_SCHEMAS = {
	listConfigs: {
		current_page: CurrentPageSchema.describe(
			"Accepted for compatibility; Portkey ignores it for configs and GET /configs returns the full list",
		),
		page_size: PageSizeSchema.describe(
			"Accepted for compatibility; Portkey ignores it for configs and GET /configs returns the full list",
		),
	},
	getConfig: {
		slug: z
			.string()
			.describe(
				"The unique identifier (slug) of the configuration to retrieve. " +
					"This can be found in the configuration's URL or from the list_configs tool response",
			),
	},
	createConfig: {
		auto_caching: z
			.boolean()
			.optional()
			.describe(
				"Automatically add Anthropic prompt caching. Set false to disable",
			),
		name: z.string().describe("Name for the new configuration"),
		workspace_id: z
			.string()
			.optional()
			.describe("Workspace ID to create config in"),
		cache_mode: z
			.enum(["simple", "semantic"])
			.optional()
			.describe("Cache mode: 'simple' or 'semantic'"),
		cache_max_age: z.coerce
			.number()
			.positive()
			.optional()
			.describe("Cache max age in seconds"),
		retry_attempts: z.coerce
			.number()
			.positive()
			.max(5)
			.optional()
			.describe("Number of retry attempts (1-5)"),
		retry_on_status_codes: z
			.array(z.coerce.number())
			.optional()
			.describe("HTTP status codes to retry on (e.g., [429, 500, 502, 503])"),
		strategy_mode: z
			.enum(["loadbalance", "fallback"])
			.optional()
			.describe("Routing strategy: 'loadbalance' or 'fallback'"),
		targets: z
			.array(configTargetSchema)
			.optional()
			.describe("Array of target providers with virtual keys"),
	},
	updateConfig: {
		auto_caching: z
			.boolean()
			.optional()
			.describe(
				"Automatically add Anthropic prompt caching. Set false to disable",
			),
		slug: z.string().describe("Configuration slug to update"),
		name: z.string().optional().describe("New name for the configuration"),
		status: z
			.enum(["active", "inactive"])
			.optional()
			.describe("Configuration status"),
		cache_mode: z
			.enum(["simple", "semantic"])
			.optional()
			.describe("Cache mode: 'simple' or 'semantic'"),
		cache_max_age: z.coerce
			.number()
			.positive()
			.optional()
			.describe("Cache max age in seconds"),
		retry_attempts: z.coerce
			.number()
			.positive()
			.max(5)
			.optional()
			.describe("Number of retry attempts (1-5)"),
		retry_on_status_codes: z
			.array(z.coerce.number())
			.optional()
			.describe("HTTP status codes to retry on"),
		strategy_mode: z
			.enum(["loadbalance", "fallback"])
			.optional()
			.describe("Routing strategy"),
		targets: z
			.array(configTargetSchema)
			.optional()
			.describe("Array of target providers"),
		dry_run: z
			.boolean()
			.optional()
			.describe(
				"When true, return the request body and a diff against the current config without updating",
			),
	},
	deleteConfig: {
		slug: z.string().describe("Configuration slug to delete"),
	},
	listConfigVersions: {
		slug: z.string().describe("Configuration slug to list versions for"),
	},
} as const;

const configPayloadSchema = z.object({
	auto_caching: z.boolean().optional(),
	cache_mode: z.enum(["simple", "semantic"]).optional(),
	cache_max_age: z.coerce.number().positive().optional(),
	retry_attempts: z.coerce.number().positive().max(5).optional(),
	retry_on_status_codes: z.array(z.coerce.number()).optional(),
	strategy_mode: z.enum(["loadbalance", "fallback"]).optional(),
	targets: z.array(configTargetSchema).optional(),
});

type ConfigPayloadParams = z.infer<typeof configPayloadSchema>;

function buildConfigPayload(params: ConfigPayloadParams) {
	const cache =
		params.cache_mode !== undefined || params.cache_max_age !== undefined
			? {
					...(params.cache_mode !== undefined
						? { mode: params.cache_mode }
						: {}),
					...(params.cache_max_age !== undefined
						? { max_age: params.cache_max_age }
						: {}),
				}
			: undefined;
	const retry =
		params.retry_attempts !== undefined ||
		params.retry_on_status_codes !== undefined
			? {
					...(params.retry_attempts !== undefined
						? { attempts: params.retry_attempts }
						: {}),
					...(params.retry_on_status_codes !== undefined
						? { on_status_codes: params.retry_on_status_codes }
						: {}),
				}
			: undefined;

	return {
		...(params.auto_caching !== undefined
			? { auto_caching: params.auto_caching }
			: {}),
		cache,
		retry,
		strategy:
			params.strategy_mode !== undefined
				? { mode: params.strategy_mode }
				: undefined,
		targets: params.targets?.map(({ provider, virtual_key }) => ({
			...(provider !== undefined ? { provider } : {}),
			...(virtual_key !== undefined ? { virtual_key } : {}),
		})),
	};
}

type ConfigPayload = ReturnType<typeof buildConfigPayload>;

// PUT /configs/{slug} replaces the whole config, so merge the provided
// settings into the current one. cache and retry merge field by field;
// strategy merges field by field too (mode overrides, other keys stay),
// and targets replace as a whole value.
function mergeConfigDetails(
	current: ConfigDetails,
	patch: ConfigPayload,
): ConfigDetails {
	const merged: ConfigDetails = { ...current };
	if (patch.auto_caching !== undefined)
		merged.auto_caching = patch.auto_caching;
	if (patch.cache !== undefined) {
		merged.cache = { ...current.cache, ...patch.cache };
	}
	if (patch.retry !== undefined) {
		merged.retry = { ...current.retry, ...patch.retry };
	}
	if (patch.strategy !== undefined) {
		merged.strategy = { ...current.strategy, ...patch.strategy };
	}
	if (patch.targets !== undefined) merged.targets = patch.targets;
	return merged;
}

function hasConfigSettings(
	config: ReturnType<typeof buildConfigPayload>,
): boolean {
	return (
		config.auto_caching !== undefined ||
		config.cache !== undefined ||
		config.retry !== undefined ||
		config.strategy !== undefined ||
		config.targets !== undefined
	);
}

// The one place update_config's PUT body is built, so a dry run and the real
// call can't drift. Only defined fields are included. The current config is
// read only when a setting changes, and the caller supplies it.
function buildUpdateConfigBody(
	params: ConfigPayloadParams & { name?: string; status?: string },
	currentConfig: ConfigDetails | undefined,
): Record<string, unknown> {
	const config = buildConfigPayload(params);
	const body: Record<string, unknown> = {};
	if (params.name !== undefined) body.name = params.name;
	if (params.status !== undefined) body.status = params.status;
	if (hasConfigSettings(config)) {
		body.config = mergeConfigDetails(currentConfig ?? {}, config);
	}
	return body;
}

const createConfigSchema = z
	.object(CONFIGS_TOOL_SCHEMAS.createConfig)
	.superRefine((value, ctx) => {
		if (!hasConfigSettings(buildConfigPayload(value))) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"At least one config setting (auto_caching, cache_mode, retry_attempts, strategy_mode, or targets) must be provided",
			});
		}
	});

export function registerConfigsTools(
	server: McpServer,
	service: PortkeyService,
): void {
	// List configurations tool
	server.registerTool(
		"list_configs",
		{
			description:
				"List configs in the org with id, slug, name, status, workspace, and timestamps. Use this summary view to find a slug; use get_config for the full routing, cache, retry, and target settings before updating or deleting. Portkey currently returns the full list and ignores current_page and page_size.",
			inputSchema: CONFIGS_TOOL_SCHEMAS.listConfigs,
		},
		async (params) => {
			const configs = await service.configs.listConfigs({
				current_page: params.current_page,
				page_size: params.page_size,
			});
			return jsonResult({
				total: configs.total,
				configurations: (configs.data ?? []).map((config) => ({
					id: config.id,
					name: config.name,
					slug: config.slug,
					workspace_id: config.workspace_id,
					status: config.status,
					is_default: config.is_default,
					created_at: config.created_at,
					last_updated_at: config.last_updated_at,
					owner_id: config.owner_id,
					updated_by: config.updated_by,
				})),
			});
		},
	);

	// Get configuration details tool
	server.registerTool(
		"get_config",
		{
			description:
				"Get one config by slug and return its routing, cache, retry, and target settings. Requires a known slug; use list_configs to discover one before editing.",
			inputSchema: CONFIGS_TOOL_SCHEMAS.getConfig,
		},
		async (params) => {
			const response = await service.configs.getConfig(params.slug);
			return jsonResult({
				id: response.id,
				slug: response.slug,
				name: response.name,
				status: response.status,
				config: {
					auto_caching: response.config.auto_caching,
					cache: response.config.cache && {
						mode: response.config.cache.mode,
						max_age: response.config.cache.max_age,
					},
					retry: response.config.retry && {
						attempts: response.config.retry.attempts,
						on_status_codes: response.config.retry.on_status_codes,
					},
					strategy: response.config.strategy && {
						mode: response.config.strategy.mode,
					},
					targets: response.config.targets?.map(
						(target: { provider?: string; virtual_key?: string }) => ({
							provider: target.provider,
							virtual_key: target.virtual_key,
						}),
					),
				},
			});
		},
	);

	// Phase 1: Create configuration tool
	server.registerTool(
		"create_config",
		{
			description:
				"Create a config that defines routing, cache, retry, and targets for requests; use update_config to modify an existing one and list_config_versions for history. At least one setting is required, new configs become active immediately once referenced by a key or prompt, and the call returns the new id and version_id.",
			inputSchema: CONFIGS_TOOL_SCHEMAS.createConfig,
		},
		async (params) => {
			const validated = createConfigSchema.parse(params);
			assertNoRedactedMarkers(validated);
			const config = buildConfigPayload(validated);

			const result = await service.configs.createConfig({
				name: validated.name,
				config,
				workspace_id: validated.workspace_id,
			});

			return jsonResult({
				message: `Successfully created configuration "${validated.name}"`,
				id: result.id,
				version_id: result.version_id,
				...(result.note ? { note: result.note } : {}),
			});
		},
	);

	// Phase 1: Update configuration tool
	server.registerTool(
		"update_config",
		{
			description:
				"Update a config by slug; every call creates a new config version rather than overwriting, so earlier versions stay recoverable via list_config_versions. Only provided fields change: name, status, and all routing/cache/retry settings (auto_caching, cache_mode, cache_max_age, retry_attempts, retry_on_status_codes, strategy_mode, targets) are editable, while the slug stays fixed. Changes apply immediately to every API key and prompt referencing the config. Setting fields read the current config and write the merged result back (cache, retry, and strategy merge field by field, so strategy_mode keeps other strategy keys like on_status_codes and conditions; targets replace whole), and Portkey has no conditional writes, so concurrent updates to the same config can overwrite each other. Serialize them. Set dry_run to read the config and return the would-be request body, the current state, and a structural list of changes without writing anything; credential-like values are masked in that output, and a very large diff is cut with changes_truncated saying how many changes are shown. A payload that contains the [REDACTED] marker, the mask list_config_versions shows in place of stored credentials, is rejected before any request, dry runs included. Returns the update acknowledgement and new version_id.",
			inputSchema: CONFIGS_TOOL_SCHEMAS.updateConfig,
			annotations: {
				readOnlyHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async (params) => {
			const { dry_run, ...fields } = params;
			// list_config_versions masks credentials, so a payload that still
			// carries the marker would overwrite the stored value. Dry runs reject
			// it too.
			assertNoRedactedMarkers(fields);

			if (dry_run) {
				const current = await service.configs.getConfig(params.slug);
				const body = buildUpdateConfigBody(fields, current.config);
				const before = {
					name: current.name,
					status: current.status,
					config: current.config ?? {},
				};
				return jsonResult({
					dry_run: true,
					slug: params.slug,
					message: `Would update configuration "${params.slug}"`,
					would_send: redactCredentials(body),
					current: redactCredentials(before),
					...diffRedactedForResult(before, { ...before, ...body }),
				});
			}

			// A failed read throws here, before anything is written.
			const current = hasConfigSettings(buildConfigPayload(fields))
				? await service.configs.getConfig(params.slug)
				: undefined;
			const updateData = buildUpdateConfigBody(fields, current?.config);

			const result = await service.configs.updateConfig(
				params.slug,
				updateData,
			);

			return jsonResult({
				message: `Successfully updated configuration "${params.slug}"`,
				success: result.success,
				version_id: result.version_id,
				...(result.note ? { note: result.note } : {}),
			});
		},
	);

	// Phase 1: Delete configuration tool
	server.registerTool(
		"delete_config",
		{
			description:
				"Delete a config by slug. This is permanent, removes all versions, and breaks anything still pointing at that slug; check list_config_versions first.",
			inputSchema: CONFIGS_TOOL_SCHEMAS.deleteConfig,
		},
		async (params) => {
			const result = await service.configs.deleteConfig(params.slug);
			return jsonResult({
				message: `Successfully deleted configuration "${params.slug}"`,
				success: result.success,
			});
		},
	);

	// Phase 1: List configuration versions tool
	server.registerTool(
		"list_config_versions",
		{
			description:
				"List every version of a config with version_id, structured config payload, updater, and timestamp. Credential-like values in the payload, such as a target's api_key or custom_headers, are masked as [REDACTED]. Use this to audit history or compare revisions before update_config or delete_config.",
			inputSchema: CONFIGS_TOOL_SCHEMAS.listConfigVersions,
		},
		async (params) => {
			const result = await service.configs.listConfigVersions(params.slug);
			return jsonResult({
				total: result.total,
				versions: (result.data ?? []).map((version) => ({
					version_id: version.version_id,
					config: redactCredentials(version.config),
					created_at: version.created_at,
					updated_by: version.updated_by,
				})),
			});
		},
	);
}
