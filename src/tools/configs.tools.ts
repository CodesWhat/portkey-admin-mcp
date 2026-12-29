import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	assertNoRedactedMarkers,
	diffRedactedForResult,
} from "../lib/credential-redaction.js";
import {
	CurrentPageSchema,
	numberInput,
	PageSizeSchema,
} from "../lib/schemas.js";
import {
	configSecrets,
	redactConfig,
	redactConfigRecord,
} from "../lib/secret-shapes.js";
import type { ConfigDetails } from "../services/configs.service.js";
import type { PortkeyService } from "../services/index.js";
import { jsonResult, scrubWriteErrors } from "./utils.js";

// Objects and nested targets stay loosely typed to keep tools/list small.
const looseObject = z.record(z.string(), z.unknown());

// The documented target fields. Nothing is coerced or stripped: every key,
// listed here or not, is sent to Portkey as given. Null is accepted so a stored
// config can be written back as get_config showed it.
const configTargetSchema = z
	.object({
		strategy: looseObject
			.nullish()
			.describe("Routing strategy over nested targets, such as {mode}"),
		provider: z
			.string()
			.nullish()
			.describe("Provider slug to route requests to"),
		api_key: z.string().nullish().describe("Provider API key"),
		virtual_key: z
			.string()
			.nullish()
			.describe("Virtual key slug to use for this routing target"),
		cache: looseObject.nullish().describe("Cache settings: {mode, max_age}"),
		retry: looseObject
			.nullish()
			.describe("Retry settings: {attempts, on_status_codes}"),
		weight: z.number().nullish().describe("Load balancing weight"),
		on_status_codes: z
			.array(z.union([z.number(), z.string()]))
			.nullish()
			.describe("Status codes that trigger fallback"),
		targets: z
			.array(looseObject)
			.nullish()
			.describe("Nested targets with these same fields"),
		request_timeout: z.number().nullish().describe("Timeout in ms"),
		custom_host: z
			.string()
			.nullish()
			.describe("Base URL to use for the provider"),
		forward_headers: z
			.array(z.string())
			.nullish()
			.describe("Header names to forward to the provider"),
		passthrough: z
			.boolean()
			.nullish()
			.describe(
				"When true, the target doesn't require provider; the provider is resolved from the incoming request.",
			),
		override_params: looseObject
			.nullish()
			.describe("Params that override the request's"),
		default_params: looseObject
			.nullish()
			.describe("Params used when the request omits them"),
		drop_params: z
			.array(z.string())
			.nullish()
			.describe("Paths of params to remove from the request"),
	})
	.passthrough()
	// Portkey decides what a target needs; only one that says nothing is refused.
	.refine((target) => Object.values(target).some((value) => value !== null), {
		message:
			"Each target needs at least one field that isn't null; an empty target is refused",
	});

const strategyModeSchema = z.enum([
	"single",
	"loadbalance",
	"fallback",
	"conditional",
]);
const STRATEGY_MODE_HELP =
	"Routing strategy: single, loadbalance, fallback or conditional. conditional needs conditions and default, which go in config.strategy; send mode there too and omit strategy_mode";

const CONFIG_HELP =
	"Any top-level config keys, sent as given, for example signals, input_guardrails, output_guardrails, before_request_hooks, after_request_hooks, strategy with conditions or sticky, provider, virtual_key, prompt_id, request_timeout, override_params, forward_headers, cb_config";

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
		cache_max_age: numberInput(z.number().positive())
			.optional()
			.describe("Cache max age in seconds"),
		retry_attempts: numberInput(z.number().positive().max(5))
			.optional()
			.describe("Number of retry attempts (1-5)"),
		retry_on_status_codes: z
			.array(numberInput(z.number()))
			.optional()
			.describe("HTTP status codes to retry on (e.g., [429, 500, 502, 503])"),
		strategy_mode: strategyModeSchema.optional().describe(STRATEGY_MODE_HELP),
		targets: z
			.array(configTargetSchema)
			.optional()
			.describe(
				"Routing targets, sent as given for Portkey to validate. An empty target, or one with only null values, is refused",
			),
		config: looseObject
			.optional()
			.describe(`${CONFIG_HELP}. Null keys are left out`),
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
		cache_max_age: numberInput(z.number().positive())
			.optional()
			.describe("Cache max age in seconds"),
		retry_attempts: numberInput(z.number().positive().max(5))
			.optional()
			.describe("Number of retry attempts (1-5)"),
		retry_on_status_codes: z
			.array(numberInput(z.number()))
			.optional()
			.describe("HTTP status codes to retry on"),
		strategy_mode: strategyModeSchema.optional().describe(STRATEGY_MODE_HELP),
		targets: z
			.array(configTargetSchema)
			.optional()
			.describe(
				"Replaces all targets. Read them with get_config first and send each back complete, with any value shown as [REDACTED] supplied again",
			),
		config: looseObject
			.optional()
			.describe(
				`${CONFIG_HELP}. Each key replaces the stored one whole, null removes it, other keys stay`,
			),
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
	cache_max_age: numberInput(z.number().positive()).optional(),
	retry_attempts: numberInput(z.number().positive().max(5)).optional(),
	retry_on_status_codes: z.array(numberInput(z.number())).optional(),
	strategy_mode: strategyModeSchema.optional(),
	targets: z.array(configTargetSchema).optional(),
	config: looseObject.optional(),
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
		targets: params.targets,
	};
}

type ConfigPayload = ReturnType<typeof buildConfigPayload>;

// Each config key and the flat fields that set the same thing.
const FLAT_FIELDS = {
	cache: ["cache_mode", "cache_max_age"],
	retry: ["retry_attempts", "retry_on_status_codes"],
	strategy: ["strategy_mode"],
	targets: ["targets"],
	auto_caching: ["auto_caching"],
} as const;

// A setting given twice is refused, and config.targets gets the check the
// targets field has, here so tools/list doesn't carry the target schema twice.
function checkConfigInput(
	params: ConfigPayloadParams,
	ctx: z.RefinementCtx,
): void {
	const { config } = params;
	if (config === undefined) return;
	for (const [key, fields] of Object.entries(FLAT_FIELDS)) {
		if (
			Object.hasOwn(config, key) &&
			fields.some((field) => params[field] !== undefined)
		) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: `Pass config.${key} or ${fields.join("/")}, not both`,
			});
		}
	}
	if (config.targets === undefined || config.targets === null) return;
	const targets = z.array(configTargetSchema).safeParse(config.targets);
	for (const issue of targets.error?.issues ?? []) {
		ctx.addIssue({
			code: z.ZodIssueCode.custom,
			path: ["config", "targets", ...issue.path],
			message: issue.message,
		});
	}
}

// Runs that check on its own, leaving the other fields as they arrived.
const configInputCheck = z
	.custom<ConfigPayloadParams>()
	.superRefine(checkConfigInput);

// PUT /configs/{slug} replaces the whole config, so merge the provided
// settings into the current one. cache and retry merge field by field;
// strategy merges field by field too (mode overrides, other keys stay),
// and targets replace as a whole value. Each key in `raw` (the config input)
// replaces the stored one whole, and null removes it.
function mergeConfigDetails(
	current: ConfigDetails,
	patch: ConfigPayload,
	raw: Record<string, unknown> = {},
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
	const result: ConfigDetails = { ...merged, ...raw };
	for (const [key, value] of Object.entries(raw)) {
		if (value === null) delete result[key];
	}
	return result;
}

// create_config has nothing stored, so a null key in `config` is left out.
function buildCreateConfig(params: ConfigPayloadParams): ConfigDetails {
	const given = Object.entries(params.config ?? {}).filter(
		([, value]) => value !== null,
	);
	return { ...buildConfigPayload(params), ...Object.fromEntries(given) };
}

function hasConfigSettings(config: ConfigDetails | ConfigPayload): boolean {
	return Object.values(config).some((value) => value !== undefined);
}

// A null in `config` removes a key, so on update it counts as a change.
function changesConfig(params: ConfigPayloadParams): boolean {
	return (
		hasConfigSettings(buildConfigPayload(params)) ||
		Object.keys(params.config ?? {}).length > 0
	);
}

// The one place update_config's PUT body is built, so a dry run and the real
// call can't drift. Only defined fields are included. The current config is
// read only when a setting changes, and the caller supplies it.
function buildUpdateConfigBody(
	params: ConfigPayloadParams & { name?: string; status?: string },
	currentConfig: ConfigDetails | undefined,
): Record<string, unknown> {
	const body: Record<string, unknown> = {};
	if (params.name !== undefined) body.name = params.name;
	if (params.status !== undefined) body.status = params.status;
	if (changesConfig(params)) {
		body.config = mergeConfigDetails(
			currentConfig ?? {},
			buildConfigPayload(params),
			params.config,
		);
	}
	return body;
}

const createConfigSchema = z
	.object(CONFIGS_TOOL_SCHEMAS.createConfig)
	.superRefine((value, ctx) => {
		checkConfigInput(value, ctx);
		if (!hasConfigSettings(buildCreateConfig(value))) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"At least one config setting (config, auto_caching, cache_mode, retry_attempts, strategy_mode, or targets) must be provided",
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
				"Get one config by slug and return the whole stored config: every routing, cache, retry, and target setting, with credential-like values such as a target's api_key, and URL passwords, masked as [REDACTED]. Requires a known slug; use list_configs to discover one. Read a config here before replacing its targets.",
			inputSchema: CONFIGS_TOOL_SCHEMAS.getConfig,
		},
		async (params) => {
			const response = await service.configs.getConfig(params.slug);
			return jsonResult({
				id: response.id,
				slug: response.slug,
				name: response.name,
				status: response.status,
				config: redactConfig(response.config),
			});
		},
	);

	// Phase 1: Create configuration tool
	server.registerTool(
		"create_config",
		{
			description:
				"Create a config that defines routing, cache, retry, targets, and any other config key for requests; use update_config to modify an existing one and list_config_versions for history. At least one setting is required, new configs become active immediately once referenced by a key or prompt, and the call returns the new id and version_id.",
			inputSchema: CONFIGS_TOOL_SCHEMAS.createConfig,
		},
		async (params) => {
			const validated = createConfigSchema.parse(params);
			assertNoRedactedMarkers(
				validated,
				"A new config has nothing stored to keep, so send the real value or omit the field.",
			);
			const config = buildCreateConfig(validated);

			const sent = configSecrets(config);
			const result = await scrubWriteErrors(sent, () =>
				service.configs.createConfig(
					{
						name: validated.name,
						config,
						workspace_id: validated.workspace_id,
					},
					sent,
				),
			);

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
				"Update a config by slug; every call creates a new config version rather than overwriting, so earlier versions stay recoverable via list_config_versions. Only provided fields change: name, status, and all routing/cache/retry settings (auto_caching, cache_mode, cache_max_age, retry_attempts, retry_on_status_codes, strategy_mode, targets, and any top-level key through config) are editable, while the slug stays fixed. Changes apply immediately to every API key and prompt referencing the config. Setting fields read the current config and write the merged result back (cache, retry, and strategy merge field by field, so strategy_mode keeps other strategy keys like on_status_codes and conditions; each key in config replaces the stored one whole and null removes it; targets replace as a whole list, so read them with get_config first and send every target back complete, supplying again any value shown as [REDACTED]), and Portkey has no conditional writes, so concurrent updates to the same config can overwrite each other. Serialize them. Set dry_run to read the config and return the would-be request body, the current state, and a structural list of changes without writing anything; credential-like values are masked in that output, and a very large diff is cut with changes_truncated saying how many changes are shown. A payload that contains the [REDACTED] marker, the mask get_config and list_config_versions show in place of stored credentials, is rejected before any request, dry runs included. Returns the update acknowledgement and new version_id.",
			inputSchema: CONFIGS_TOOL_SCHEMAS.updateConfig,
			annotations: {
				readOnlyHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async (params) => {
			const { dry_run, ...fields } = params;
			// get_config and list_config_versions mask credentials, so a payload
			// that still carries the marker would overwrite the stored value. Dry
			// runs reject it too.
			assertNoRedactedMarkers(
				fields,
				"Targets replace as a whole list, so omitting a field inside targets removes it: send the real value or leave targets out. A key in config is sent whole too: send the real value or leave that key out.",
			);
			configInputCheck.parse(fields);

			if (dry_run) {
				const current = await service.configs.getConfig(params.slug);
				const body = buildUpdateConfigBody(fields, current.config);
				const before = {
					name: current.name,
					status: current.status,
					config: current.config ?? {},
				};
				const after = { ...before, ...body };
				return jsonResult({
					dry_run: true,
					slug: params.slug,
					message: `Would update configuration "${params.slug}"`,
					would_send: redactConfigRecord(body),
					current: redactConfigRecord(before),
					...diffRedactedForResult(before, after, {
						before: redactConfigRecord(before),
						after: redactConfigRecord(after),
					}),
				});
			}

			// A failed read throws here, before anything is written.
			const current = changesConfig(fields)
				? await service.configs.getConfig(params.slug)
				: undefined;
			const updateData = buildUpdateConfigBody(fields, current?.config);

			const sent = {
				...updateData,
				config: configSecrets(updateData.config),
			};
			const result = await scrubWriteErrors(sent, () =>
				service.configs.updateConfig(params.slug, updateData, sent),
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
					config: redactConfig(version.config),
					created_at: version.created_at,
					updated_by: version.updated_by,
				})),
			});
		},
	);
}
