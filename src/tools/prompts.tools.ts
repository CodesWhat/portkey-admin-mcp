import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	assertNoRedactedMarkers,
	REDACTED,
	redactToolDefinition,
} from "../lib/credential-redaction.js";
import { redactActiveValues } from "../lib/redact-values.js";
import {
	assertNoReservedHyperparameters,
	BillingMetadataSchema,
	CurrentPageSchema,
	HyperparametersSchema,
	PageSizeSchema,
	PromptAppIdentifierSchema,
	PromptEnvironmentIdentifierSchema,
	PromptFunctionSchema,
	PromptToolSchema,
	ToolChoiceSchema,
	toPromptToolChoice,
} from "../lib/schemas.js";
import { detectTemplateFormat } from "../lib/template-format.js";
import type { PortkeyService } from "../services/index.js";
import type { RawGetPromptResponse } from "../services/prompts.types.js";
import { jsonResult, scrubWriteErrors } from "./utils.js";

const PROMPT_VARIABLES_SCHEMA = z
	.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
	.describe("Variable values to substitute into the template");

const PROMPT_TEMPLATE_CONTENT_BLOCK_SCHEMA = z
	.object({
		type: z.string().describe("Content block type"),
		text: z.string().optional().describe("Text content for text-based blocks"),
	})
	.passthrough()
	.describe("Content block within a structured chat message");

const PROMPT_TEMPLATE_MESSAGE_SCHEMA = z
	.object({
		role: z
			.enum(["system", "user", "assistant"])
			.describe("Message role in the chat template"),
		content: z
			.array(PROMPT_TEMPLATE_CONTENT_BLOCK_SCHEMA)
			.describe("Message content blocks"),
	})
	.passthrough()
	.describe("Structured chat message in a prompt template");

type PromptTemplateMessage = z.infer<typeof PROMPT_TEMPLATE_MESSAGE_SCHEMA>;

const PROMPTS_TOOL_SCHEMAS = {
	createPrompt: {
		name: z.string().describe("Display name for the prompt"),
		collection_id: z
			.string()
			.describe(
				"Collection ID to organize the prompt in (use list_collections to find)",
			),
		string: z
			.string()
			.optional()
			.describe(
				"Legacy prompt template string. Use plain text for single-message prompts, or a JSON-encoded messages array string for multi-message chat prompts.",
			),
		messages: z
			.array(PROMPT_TEMPLATE_MESSAGE_SCHEMA)
			.optional()
			.describe(
				"Structured chat template alias. Serialized to the legacy string format before creation.",
			),
		parameters: z
			.record(z.string(), z.unknown())
			.describe("Default values for template variables"),
		virtual_key: z.string().describe("Virtual key slug for model access"),
		model: z
			.string()
			.optional()
			.describe(
				"Model identifier (e.g., 'gpt-4', 'claude-3-opus'). Required unless ai_model_id or finetune_id is provided",
			),
		ai_model_id: z
			.string()
			.optional()
			.describe(
				"AI model ID (alternative to model). Required unless model or finetune_id is provided",
			),
		finetune_id: z
			.string()
			.optional()
			.describe(
				"Fine-tune ID (alternative to model). Required unless model or ai_model_id is provided",
			),
		version_description: z
			.string()
			.optional()
			.describe("Description for this prompt version"),
		template_metadata: z
			.record(z.string(), z.unknown())
			.optional()
			.describe("Custom metadata (app, env, source_file, etc.)"),
		functions: z
			.array(PromptFunctionSchema)
			.optional()
			.describe("Function definitions for function calling"),
		tools: z
			.array(PromptToolSchema)
			.optional()
			.describe("Tool definitions for tool use"),
		tool_choice: ToolChoiceSchema.optional().describe("Tool choice strategy"),
		is_raw_template: z
			.boolean()
			.optional()
			.describe("Render the stored template as a raw structural template"),
		dry_run: z
			.boolean()
			.optional()
			.describe("When true, validate without creating"),
	},
	listPrompts: {
		collection_id: z
			.string()
			.optional()
			.describe(
				"Filter by collection ID (recommended for app-specific prompts)",
			),
		workspace_id: z.string().optional().describe("Filter by workspace ID"),
		search: z.string().optional().describe("Search prompts by name"),
		current_page: CurrentPageSchema,
		page_size: PageSizeSchema,
	},
	getPrompt: {
		prompt_id: z.string().describe("Prompt ID or slug to retrieve"),
	},
	updatePrompt: {
		prompt_id: z.string().describe("Prompt ID or slug to update"),
		name: z.string().optional().describe("New display name for the prompt"),
		collection_id: z
			.string()
			.optional()
			.describe("Move to a different collection"),
		string: z
			.string()
			.optional()
			.describe(
				"Legacy prompt template string. Use plain text for single-message prompts, or a JSON-encoded messages array string for multi-message chat prompts.",
			),
		messages: z
			.array(PROMPT_TEMPLATE_MESSAGE_SCHEMA)
			.optional()
			.describe(
				"Structured chat template alias for updates. Serialized to the legacy string format before the prompt is updated.",
			),
		parameters: z
			.record(z.string(), z.unknown())
			.optional()
			.describe("New default values for template variables"),
		model: z.string().optional().describe("New model identifier"),
		virtual_key: z.string().optional().describe("New virtual key slug"),
		version_description: z
			.string()
			.optional()
			.describe("Description for this version"),
		template_metadata: z
			.record(z.string(), z.unknown())
			.optional()
			.describe("New metadata"),
		functions: z
			.array(PromptFunctionSchema)
			.optional()
			.describe("New function definitions"),
		tools: z
			.array(PromptToolSchema)
			.optional()
			.describe("New tool definitions"),
		tool_choice: ToolChoiceSchema.optional().describe(
			"New tool choice strategy",
		),
		is_raw_template: z
			.boolean()
			.optional()
			.describe("Enable or disable raw structural-template rendering"),
		dry_run: z
			.boolean()
			.optional()
			.describe("When true, validate without updating"),
	},
	deletePrompt: {
		prompt_id: z.string().describe("Prompt ID or slug to delete"),
	},
	publishPrompt: {
		prompt_id: z.string().describe("Prompt ID or slug to publish"),
		version: z.coerce
			.number()
			.positive()
			.describe("Version number to publish as the default"),
	},
	listPromptVersions: {
		prompt_id: z.string().describe("Prompt ID or slug to list versions for"),
	},
	renderPrompt: {
		prompt_id: z.string().describe("Prompt ID or slug to render"),
		variables: PROMPT_VARIABLES_SCHEMA,
		hyperparameters: HyperparametersSchema.optional().describe(
			"Override default hyperparameters",
		),
	},
	runPromptCompletion: {
		prompt_id: z.string().describe("Prompt ID or slug to execute"),
		variables: PROMPT_VARIABLES_SCHEMA,
		metadata: BillingMetadataSchema.describe(
			"Billing metadata - client_id, app, env are REQUIRED for cost attribution",
		),
		hyperparameters: HyperparametersSchema.optional().describe(
			"Override default hyperparameters",
		),
	},
	migratePrompt: {
		name: z.string().describe("Prompt name to create or find for update"),
		app: PromptAppIdentifierSchema,
		env: PromptEnvironmentIdentifierSchema,
		collection_id: z
			.string()
			.describe("Collection ID to search in and create under"),
		string: z
			.string()
			.optional()
			.describe(
				"Legacy prompt template string with {{variable}} mustache syntax.",
			),
		messages: z
			.array(PROMPT_TEMPLATE_MESSAGE_SCHEMA)
			.optional()
			.describe(
				"Structured chat template alias for migrations. Serialized to the legacy string format before the prompt is created or updated.",
			),
		parameters: z
			.record(z.string(), z.unknown())
			.describe("Default values for template variables"),
		virtual_key: z.string().describe("Virtual key slug for model access"),
		model: z.string().optional().describe("Model identifier"),
		version_description: z
			.string()
			.optional()
			.describe("Description for this version"),
		template_metadata: z
			.record(z.string(), z.unknown())
			.optional()
			.describe("Additional custom metadata"),
		functions: z
			.array(PromptFunctionSchema)
			.optional()
			.describe("Function definitions"),
		tools: z.array(PromptToolSchema).optional().describe("Tool definitions"),
		tool_choice: ToolChoiceSchema.optional().describe("Tool choice strategy"),
		is_raw_template: z
			.boolean()
			.optional()
			.describe("Preserve raw structural-template rendering semantics"),
		dry_run: z
			.boolean()
			.optional()
			.describe(
				"When true, only check what action would be taken without making changes",
			),
	},
	promotePrompt: {
		source_prompt_id: z
			.string()
			.describe("Source prompt ID or slug (e.g., staging prompt)"),
		target_collection_id: z
			.string()
			.describe("Target collection ID for the promoted prompt"),
		target_name: z
			.string()
			.optional()
			.describe(
				"Target prompt name (defaults to source name with env suffix replaced)",
			),
		target_env: PromptEnvironmentIdentifierSchema,
		virtual_key: z
			.string()
			.optional()
			.describe(
				"Virtual key ID to use (defaults to source prompt's virtual_key)",
			),
	},
	validateCompletionMetadata: {
		client_id: z
			.string()
			.optional()
			.describe("Client ID for billing attribution"),
		app: PromptAppIdentifierSchema.optional(),
		env: PromptEnvironmentIdentifierSchema.optional(),
		project_id: z
			.string()
			.optional()
			.describe("Project ID for granular billing"),
		feature: z.string().optional().describe("Feature name for tracking"),
	},
	getPromptVersion: {
		prompt_id: z.string().describe("Prompt ID or slug"),
		version_id: z.string().describe("Version UUID to retrieve"),
	},
	updatePromptVersion: {
		prompt_id: z.string().describe("Prompt ID or slug"),
		version_id: z.string().describe("Version UUID to update"),
		label_id: z
			.string()
			.nullable()
			.describe(
				"Label ID to assign to this version, or null to remove the label",
			),
	},
} as const;

// Takes custom keys, like run_prompt_completion's metadata.
const validateCompletionMetadataSchema = z
	.object(PROMPTS_TOOL_SCHEMAS.validateCompletionMetadata)
	.catchall(z.string());

const createPromptSchema = z
	.object(PROMPTS_TOOL_SCHEMAS.createPrompt)
	.superRefine((value, ctx) => {
		if (!value.model && !value.ai_model_id && !value.finetune_id) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"At least one of model, ai_model_id, or finetune_id must be provided",
			});
		}
		if (value.string === undefined && value.messages === undefined) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "Provide either string or messages",
			});
		}
	});

const migratePromptSchema = z
	.object(PROMPTS_TOOL_SCHEMAS.migratePrompt)
	.superRefine((value, ctx) => {
		if (value.string === undefined && value.messages === undefined) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "Provide either string or messages",
			});
		}
	});

function normalizePromptTemplateString(params: {
	string?: string;
	messages?: PromptTemplateMessage[];
}): string | undefined {
	if (params.string !== undefined) {
		return params.string;
	}

	if (params.messages !== undefined) {
		return JSON.stringify(params.messages);
	}

	return undefined;
}

function extractPromptTemplateString(template: unknown): string {
	const inner =
		typeof template === "object" && template !== null && "string" in template
			? (template as Record<string, unknown>).string
			: template;

	if (inner === undefined) {
		return "";
	}

	return typeof inner === "string" ? inner : JSON.stringify(inner);
}

// Prompt text may mention the marker, so only the definitions are checked.
function assertNoMaskedDefinitions({
	tools,
	functions,
}: {
	tools?: unknown;
	functions?: unknown;
}): void {
	assertNoRedactedMarkers(
		{ tools, functions },
		"tools and functions are sent whole: send the real value, or leave that argument out.",
	);
}

/**
 * What a read would mask in the definitions, as the body for scrubWriteErrors.
 * Given them whole, it would also count the `type` and `description` of a
 * parameter named `password` as secret, and cut those words out of errors.
 */
function definitionSecrets({
	tools,
	functions,
}: {
	tools?: unknown[];
	functions?: unknown[];
}): unknown {
	const secret: unknown[] = [];
	const url: string[] = [];
	const collect = (sent: unknown, shown: unknown) => {
		if (sent === shown) return;
		if (shown === REDACTED) secret.push(sent);
		// A changed string that isn't the marker had a URL credential in it.
		else if (typeof sent === "string") url.push(sent);
		else if (sent && typeof sent === "object") {
			for (const [key, value] of Object.entries(sent)) {
				collect(value, (shown as Record<string, unknown>)[key]);
			}
		}
	};
	for (const definition of [...(tools ?? []), ...(functions ?? [])]) {
		collect(definition, redactToolDefinition(definition));
	}
	return { secret, url };
}

/** The stored definitions, whole, so a caller can write back what it read. */
function promptDefinitions({
	functions,
	tools,
}: Pick<RawGetPromptResponse, "functions" | "tools">): {
	functions?: unknown[];
	tools?: unknown[];
} {
	return {
		...(functions?.length
			? { functions: functions.map(redactToolDefinition) }
			: {}),
		...(tools?.length ? { tools: tools.map(redactToolDefinition) } : {}),
	};
}

function formatPromptVersion(version: RawGetPromptResponse): {
	prompt: {
		id: string;
		name: string;
		slug: string;
		collection_id: string;
		workspace_id?: string;
	};
	version: {
		id: string | undefined;
		number: number | undefined;
		description: string | undefined;
		status: string | undefined;
		prompt_version_label_id: string | null | undefined;
		model: string | undefined;
		virtual_key: string | undefined;
		template: string;
		parameters: Record<string, unknown> | undefined;
		metadata: Record<string, unknown> | undefined;
		function_names: string[];
		tool_names: string[];
		functions?: unknown[];
		tools?: unknown[];
		tool_choice: RawGetPromptResponse["tool_choice"];
		created_at: string;
		last_updated_at: string;
	};
} {
	return {
		prompt: {
			id: version.id,
			name: version.name,
			slug: version.slug,
			collection_id: version.collection_id,
			workspace_id: version.workspace_id,
		},
		version: {
			id: version.prompt_version_id,
			number: version.prompt_version,
			description: version.prompt_version_description,
			status: version.prompt_version_status,
			prompt_version_label_id: version.prompt_version_label_id,
			model: version.model,
			virtual_key: version.virtual_key,
			template: extractPromptTemplateString(version.string),
			parameters: version.parameters,
			metadata: version.template_metadata,
			function_names: (version.functions ?? []).map((fn) => fn.name),
			tool_names: (version.tools ?? []).map(
				(tool) => tool.function?.name ?? tool.type,
			),
			...promptDefinitions(version),
			tool_choice: version.tool_choice,
			created_at: version.created_at,
			last_updated_at: version.last_updated_at,
		},
	};
}

function formatPromptListResponse(
	prompts: Awaited<ReturnType<PortkeyService["prompts"]["listPrompts"]>>,
	params: {
		current_page?: number;
		page_size?: number;
	},
): {
	total: number;
	current_page: number;
	page_size: number;
	returned_count: number;
	has_more: boolean;
	next_offset: number | null;
	next_page: number | null;
	prompts: Array<{
		id: string;
		name: string;
		slug: string;
		collection_id: string;
		model: string | undefined;
		status: string | undefined;
		created_at: string;
		last_updated_at: string;
	}>;
} {
	// The API only paginates when current_page is supplied; with page_size
	// alone it ignores the limit and returns every record in one payload.
	// Reporting has_more/next_page in that case invented a second page that
	// does not exist.
	const paginated = params.current_page !== undefined;
	const currentPage = params.current_page ?? 0;
	const returnedCount = prompts.data.length;
	const pageSize = params.page_size ?? returnedCount;
	const nextOffset = (currentPage + 1) * pageSize;
	const hasMore = paginated && returnedCount > 0 && nextOffset < prompts.total;

	return {
		total: prompts.total,
		current_page: currentPage,
		page_size: pageSize,
		returned_count: returnedCount,
		has_more: hasMore,
		next_offset: hasMore ? nextOffset : null,
		next_page: hasMore ? currentPage + 1 : null,
		prompts: prompts.data.map((prompt) => ({
			id: prompt.id,
			name: prompt.name,
			slug: prompt.slug,
			collection_id: prompt.collection_id,
			model: prompt.model,
			status: prompt.status,
			created_at: prompt.created_at,
			last_updated_at: prompt.last_updated_at,
		})),
	};
}

export function registerPromptsTools(
	server: McpServer,
	service: PortkeyService,
): void {
	// Create prompt tool
	server.registerTool(
		"create_prompt",
		{
			description:
				"Create a new prompt template and initial version. Use this for first-time setup; use migrate_prompt for idempotent CI/CD flows. Accepts plain text or structured chat messages, creates a new version immediately, and returns the prompt id, slug, and version id. For multi-message chat prompts pass messages (preferred) or a JSON-encoded array as string.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.createPrompt,
		},
		async (rawParams) => {
			const params = createPromptSchema.parse(rawParams);
			assertNoMaskedDefinitions(params);
			// createPromptSchema.superRefine already requires string or messages,
			// so normalizePromptTemplateString cannot return undefined here.
			const templateString = normalizePromptTemplateString(params) as string;

			if (params.dry_run) {
				return jsonResult({
					dry_run: true,
					action: "create",
					message: `Would create prompt "${params.name}" in collection ${params.collection_id}`,
					prompt_preview: {
						name: params.name,
						collection_id: params.collection_id,
						model: params.model,
						template_length: templateString.length,
						parameter_count: Object.keys(params.parameters ?? {}).length,
					},
				});
			}

			const result = await scrubWriteErrors(definitionSecrets(params), () =>
				service.prompts.createPrompt({
					name: params.name,
					collection_id: params.collection_id,
					string: templateString,
					parameters: params.parameters,
					virtual_key: params.virtual_key,
					...(params.model !== undefined ? { model: params.model } : {}),
					...(params.ai_model_id !== undefined
						? { ai_model_id: params.ai_model_id }
						: {}),
					...(params.finetune_id !== undefined
						? { finetune_id: params.finetune_id }
						: {}),
					...(params.version_description !== undefined
						? { version_description: params.version_description }
						: {}),
					...(params.template_metadata !== undefined
						? { template_metadata: params.template_metadata }
						: {}),
					...(params.functions !== undefined
						? { functions: params.functions }
						: {}),
					...(params.tools !== undefined ? { tools: params.tools } : {}),
					...(params.tool_choice !== undefined
						? { tool_choice: toPromptToolChoice(params.tool_choice) }
						: {}),
					...(params.is_raw_template !== undefined
						? { is_raw_template: params.is_raw_template }
						: {}),
				}),
			);

			return jsonResult({
				message: `Successfully created prompt "${params.name}"`,
				id: result.id,
				slug: result.slug,
				version_id: result.version_id,
			});
		},
	);

	// List prompts tool
	server.registerTool(
		"list_prompts",
		{
			description:
				"List prompts across the workspace, with optional collection, workspace, or search filters. Returns a paginated summary with id, name, slug, model, and status so you can choose a prompt_id before get_prompt, update_prompt, or render_prompt.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.listPrompts,
		},
		async (params) => {
			const effectiveParams =
				params.page_size !== undefined && params.current_page === undefined
					? { ...params, current_page: 0 }
					: params;
			const prompts = await service.prompts.listPrompts(effectiveParams);
			return jsonResult(formatPromptListResponse(prompts, effectiveParams));
		},
	);

	// Get prompt tool
	server.registerTool(
		"get_prompt",
		{
			description:
				"Fetch a prompt's full definition, active version, and version history. Use this before updating, publishing, rendering, or copying a prompt when you need the stored template and metadata. template_format in the result shows whether the stored template is a plain string or a JSON messages array.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.getPrompt,
		},
		async (params) => {
			const [prompt, versions] = await Promise.all([
				service.prompts.getPrompt(params.prompt_id),
				service.prompts.listPromptVersions(params.prompt_id),
			]);

			// Resolve the raw template string — Portkey may return it as a nested { string: "..." } object
			const templateString = extractPromptTemplateString(
				prompt.current_version?.string,
			);

			// Detect format for caller guidance
			const templateFormat = detectTemplateFormat(templateString);

			return jsonResult({
				id: prompt.id,
				name: prompt.name,
				slug: prompt.slug,
				collection_id: prompt.collection_id,
				created_at: prompt.created_at,
				last_updated_at: prompt.last_updated_at,
				current_version: prompt.current_version
					? {
							id: prompt.current_version.id,
							version_number: prompt.current_version.version_number,
							description: prompt.current_version.version_description,
							model: prompt.current_version.model,
							template_format: templateFormat,
							template: templateString,
							parameters: prompt.current_version.parameters,
							metadata: prompt.current_version.template_metadata,
							has_tools: !!prompt.current_version.tools?.length,
							has_functions: !!prompt.current_version.functions?.length,
							...promptDefinitions(prompt.current_version),
							is_raw_template: prompt.current_version.is_raw_template,
							prompt_version_label_id:
								prompt.current_version.prompt_version_label_id,
						}
					: null,
				version_count: versions.length,
				versions: versions.map((v) => ({
					id: v.id,
					version_number: v.prompt_version,
					description: v.prompt_description,
					created_at: v.created_at,
					is_raw_template:
						v.is_raw_template === undefined
							? undefined
							: Boolean(v.is_raw_template),
				})),
			});
		},
	);

	// Update prompt tool
	server.registerTool(
		"update_prompt",
		{
			description:
				"Update an existing prompt and create a new archived version. Only provided fields change, and publish_prompt is what makes the new version active. For multi-message chat prompts pass messages (preferred) or a JSON-encoded array as string.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.updatePrompt,
		},
		async (params) => {
			assertNoMaskedDefinitions(params);
			const { prompt_id, dry_run, messages, ...updateData } = params;
			const templateString = normalizePromptTemplateString({
				string: updateData.string,
				messages,
			});

			if (dry_run) {
				const current = await service.prompts.getPrompt(prompt_id);
				const changes = Object.keys(updateData).filter(
					(k) => updateData[k as keyof typeof updateData] !== undefined,
				);
				if (messages !== undefined && !changes.includes("string")) {
					changes.push("string");
				}
				return jsonResult({
					dry_run: true,
					action: "update",
					message: `Would update prompt "${current.name}"`,
					current_version: current.current_version?.version_number ?? null,
					changes,
				});
			}

			const result = await scrubWriteErrors(definitionSecrets(updateData), () =>
				service.prompts.updatePrompt(prompt_id, {
					...(updateData.name !== undefined ? { name: updateData.name } : {}),
					...(updateData.collection_id !== undefined
						? { collection_id: updateData.collection_id }
						: {}),
					...(templateString !== undefined ? { string: templateString } : {}),
					...(updateData.parameters !== undefined
						? { parameters: updateData.parameters }
						: {}),
					...(updateData.model !== undefined
						? { model: updateData.model }
						: {}),
					...(updateData.virtual_key !== undefined
						? { virtual_key: updateData.virtual_key }
						: {}),
					...(updateData.version_description !== undefined
						? { version_description: updateData.version_description }
						: {}),
					...(updateData.template_metadata !== undefined
						? { template_metadata: updateData.template_metadata }
						: {}),
					...(updateData.functions !== undefined
						? { functions: updateData.functions }
						: {}),
					...(updateData.tools !== undefined
						? { tools: updateData.tools }
						: {}),
					...(updateData.tool_choice !== undefined
						? { tool_choice: toPromptToolChoice(updateData.tool_choice) }
						: {}),
					...(updateData.is_raw_template !== undefined
						? { is_raw_template: updateData.is_raw_template }
						: {}),
				}),
			);

			return jsonResult({
				message: "Successfully updated prompt",
				id: result.id,
				slug: result.slug,
				new_version_id: result.prompt_version_id,
			});
		},
	);

	// Delete prompt tool
	server.registerTool(
		"delete_prompt",
		{
			description:
				"Delete a prompt and all its versions by id. This cannot be undone, immediately breaks callers using the slug, and should only be used after checking list_prompt_versions or confirming you do not need an audit trail.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.deletePrompt,
		},
		async (params) => {
			await service.prompts.deletePrompt(params.prompt_id);
			return jsonResult({
				message: `Successfully deleted prompt "${params.prompt_id}"`,
				success: true,
			});
		},
	);

	// Publish prompt tool
	server.registerTool(
		"publish_prompt",
		{
			description:
				"Publish a specific version of a prompt as the active default, unlike promote_prompt which copies across environments or update_prompt which creates a new draft. This immediately routes all callers using the slug to that version and there is no rollback, so use list_prompt_versions to pick the version and update_prompt first if you need to create new content before promoting it.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.publishPrompt,
		},
		async (params) => {
			await service.prompts.publishPrompt(params.prompt_id, {
				version: params.version,
			});
			return jsonResult({
				message: `Successfully published version ${params.version} of prompt "${params.prompt_id}"`,
				prompt_id: params.prompt_id,
				published_version: params.version,
				success: true,
			});
		},
	);

	// List prompt versions tool
	server.registerTool(
		"list_prompt_versions",
		{
			description:
				"List all versions of one prompt, including version number, description, status, label, and a short template preview. Use this for history or to choose a version_id before publish_prompt or update_prompt_version.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.listPromptVersions,
		},
		async (params) => {
			const versions = await service.prompts.listPromptVersions(
				params.prompt_id,
			);
			return jsonResult({
				prompt_id: params.prompt_id,
				total_versions: versions.length,
				versions: versions.map((v) => ({
					id: v.id,
					version_number: v.prompt_version,
					description: v.prompt_description,
					status: v.status,
					label_id: v.label_id,
					created_at: v.created_at,
					template_preview: (() => {
						const tmpl = v.prompt_template;
						const str =
							typeof tmpl === "string"
								? tmpl
								: typeof tmpl === "object" && tmpl !== null && "string" in tmpl
									? (tmpl as { string: string }).string
									: JSON.stringify(tmpl);
						// Scrub the whole template first: a key cut off at the boundary
						// would leave a fragment the result scrubber can't match.
						const scrubbed = redactActiveValues(str);
						return (
							scrubbed.substring(0, 200) + (scrubbed.length > 200 ? "..." : "")
						);
					})(),
				})),
			});
		},
	);

	// Render prompt tool
	server.registerTool(
		"render_prompt",
		{
			description:
				"Render a prompt by substituting variables and returning the final messages without calling the model. Use this to verify template output before a completion; run_prompt_completion is the tool that actually invokes the model.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.renderPrompt,
		},
		async (params) => {
			assertNoReservedHyperparameters(params.hyperparameters);
			const result = await service.prompts.renderPrompt(params.prompt_id, {
				variables: params.variables,
				hyperparameters: params.hyperparameters,
			});

			// The render response is the full request body Portkey would send, so
			// pass every key other than messages/model through as a hyperparameter.
			const { messages, model, ...hyperparameters } = result.data;
			return jsonResult({
				success: result.success,
				rendered_messages: messages,
				model,
				hyperparameters: {
					max_tokens: hyperparameters.max_tokens,
					temperature: hyperparameters.temperature,
					top_p: hyperparameters.top_p,
					...hyperparameters,
				},
			});
		},
	);

	// Run prompt completion tool
	server.registerTool(
		"run_prompt_completion",
		{
			description:
				"Execute a prompt against the configured model and return the completion text, plus any tool_calls or function_call the model requested (returned as data, never executed). This makes a billable model call, so use render_prompt first when you want to check the template and validate_completion_metadata when billing fields are uncertain.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.runPromptCompletion,
		},
		async (params) => {
			assertNoReservedHyperparameters(params.hyperparameters);
			const result = await service.prompts.runPromptCompletion(
				params.prompt_id,
				{
					variables: params.variables,
					metadata: params.metadata,
					hyperparameters: params.hyperparameters,
					stream: false,
				},
			);

			const choice = result.choices?.[0];
			return jsonResult({
				id: result.id,
				model: result.model,
				response: choice?.message?.content ?? null,
				// Returned as data only. The server never executes a tool call.
				...(choice?.message?.tool_calls?.length
					? { tool_calls: choice.message.tool_calls }
					: {}),
				...(choice?.message?.function_call
					? { function_call: choice.message.function_call }
					: {}),
				finish_reason: choice?.finish_reason ?? null,
				usage: result.usage
					? {
							prompt_tokens: result.usage.prompt_tokens,
							completion_tokens: result.usage.completion_tokens,
							total_tokens: result.usage.total_tokens,
							...(result.usage.completion_tokens_details !== undefined
								? {
										completion_tokens_details:
											result.usage.completion_tokens_details,
									}
								: {}),
							...(result.usage.prompt_tokens_details !== undefined
								? {
										prompt_tokens_details: result.usage.prompt_tokens_details,
									}
								: {}),
						}
					: null,
				...(result.system_fingerprint !== undefined
					? { system_fingerprint: result.system_fingerprint }
					: {}),
			});
		},
	);

	// Migrate prompt tool
	server.registerTool(
		"migrate_prompt",
		{
			description:
				"Create or update a prompt in one idempotent step for CI/CD and prompt-as-code flows, unlike create_prompt which always makes a new prompt. Looks up the prompt by name within collection_id (reading at most 50 pages of 100, and failing before any write if a page repeats or that budget runs out before the list ends): if missing it creates the prompt, if found with different content it adds a new version (nothing is overwritten), and if the content already matches it no-ops; dry_run reports what would happen without changing anything. Stores app/env in template_metadata; get collection_id from list_collections. Returns the action taken (created, updated, or unchanged), dry_run flag, message, prompt id, slug, and version id.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.migratePrompt,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async (rawParams) => {
			const params = migratePromptSchema.parse(rawParams);
			assertNoMaskedDefinitions(params);
			// migratePromptSchema.superRefine already requires string or messages,
			// so normalizePromptTemplateString cannot return undefined here.
			const templateString = normalizePromptTemplateString(params) as string;

			const result = await scrubWriteErrors(definitionSecrets(params), () =>
				service.prompts.migratePrompt({
					name: params.name,
					app: params.app,
					env: params.env,
					collection_id: params.collection_id,
					string: templateString,
					parameters: params.parameters,
					virtual_key: params.virtual_key,
					...(params.model !== undefined ? { model: params.model } : {}),
					...(params.version_description !== undefined
						? { version_description: params.version_description }
						: {}),
					...(params.template_metadata !== undefined
						? { template_metadata: params.template_metadata }
						: {}),
					...(params.functions !== undefined
						? { functions: params.functions }
						: {}),
					...(params.tools !== undefined ? { tools: params.tools } : {}),
					...(params.tool_choice !== undefined
						? { tool_choice: toPromptToolChoice(params.tool_choice) }
						: {}),
					...(params.is_raw_template !== undefined
						? { is_raw_template: params.is_raw_template }
						: {}),
					...(params.dry_run !== undefined ? { dry_run: params.dry_run } : {}),
				}),
			);

			return jsonResult({
				action: result.action,
				dry_run: result.dry_run,
				message: result.message,
				prompt_id: result.prompt_id ?? undefined,
				slug: result.slug ?? undefined,
				version_id: result.version_id ?? undefined,
			});
		},
	);

	// Promote prompt tool
	server.registerTool(
		"promote_prompt",
		{
			description:
				"Copy a prompt from one environment to another and create or update the target automatically. Use this for staged releases when you want the target prompt synchronized without manual edits. The target lookup reads at most 50 pages of 100 and fails before any write if a page repeats or that budget runs out before the list ends. It returns both source and target version ids.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.promotePrompt,
		},
		async (params) => {
			const result = await service.prompts.promotePrompt({
				source_prompt_id: params.source_prompt_id,
				target_collection_id: params.target_collection_id,
				target_name: params.target_name,
				target_env: params.target_env,
				virtual_key: params.virtual_key,
			});

			return jsonResult({
				message: `Successfully promoted prompt to ${params.target_env}`,
				source: {
					prompt_id: result.source_prompt_id,
					version_id: result.source_version_id,
				},
				target: {
					prompt_id: result.target_prompt_id,
					version_id: result.target_version_id,
					action: result.action,
				},
				promoted_at: result.promoted_at,
			});
		},
	);

	// Validate completion metadata tool
	server.registerTool(
		"validate_completion_metadata",
		{
			description:
				"Preflight billing metadata before run_prompt_completion. Validates required fields and values without making changes, so you can catch attribution errors before paying for the call.",
			inputSchema: validateCompletionMetadataSchema,
		},
		async (params) => {
			const result = service.prompts.validateBillingMetadata(params);

			return jsonResult({
				valid: result.valid,
				errors: result.errors,
				warnings: result.warnings,
				metadata: params,
			});
		},
	);

	// ==================== Individual Version Management ====================

	server.registerTool(
		"get_prompt_version",
		{
			description:
				"Retrieve a specific prompt version by its version UUID. Use list_prompt_versions to find the id first; returns the template, parameters, model config, and tool and function definitions for that version.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.getPromptVersion,
		},
		async (params) => {
			const version = await service.prompts.getPromptVersion(
				params.prompt_id,
				params.version_id,
			);
			return jsonResult(formatPromptVersion(version));
		},
	);

	server.registerTool(
		"update_prompt_version",
		{
			description:
				"Update a specific prompt version's label assignment. This only assigns or removes a label, and null clears the label after you look up ids with list_prompt_labels.",
			inputSchema: PROMPTS_TOOL_SCHEMAS.updatePromptVersion,
		},
		async (params) => {
			await service.prompts.updatePromptVersion(
				params.prompt_id,
				params.version_id,
				{
					label_id: params.label_id,
				},
			);
			return jsonResult({
				message: `Successfully updated version "${params.version_id}" of prompt "${params.prompt_id}"`,
				success: true,
			});
		},
	);
}
