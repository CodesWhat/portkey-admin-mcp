/**
 * Type definitions for Portkey Prompts API
 */

// ===== Base Types =====

export interface PromptMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

export interface PromptFunctionDefinition {
	name: string;
	description?: string | null;
	parameters?: Record<string, unknown> | null;
	strict?: boolean | null;
	[key: string]: unknown;
}

export interface PromptToolDefinition {
	type: string;
	/** Present on a function tool; other tool types carry their own keys. */
	function?: PromptFunctionDefinition | null;
	[key: string]: unknown;
}

export type ToolChoice =
	| "auto"
	| "none"
	| { type: "function"; function: { name: string } };

export interface PromptTemplateMetadata {
	app?: string;
	env?: string;
	source_file?: string;
	migrated_at?: string;
	[key: string]: unknown;
}

export interface PromptHyperparameters {
	max_tokens?: number | null;
	temperature?: number | null;
	top_p?: number | null;
	top_k?: number | null;
	presence_penalty?: number | null;
	frequency_penalty?: number | null;
	stop?: string | string[] | null;
	max_completion_tokens?: number | null;
	seed?: number | null;
	response_format?: Record<string, unknown> | null;
	[key: string]: unknown;
}

// ===== Create Prompt =====

export interface CreatePromptRequest {
	name: string;
	collection_id: string;
	string: string;
	parameters: Record<string, unknown>;
	virtual_key: string;
	functions?: PromptFunctionDefinition[];
	tools?: PromptToolDefinition[];
	tool_choice?: ToolChoice;
	model?: string;
	ai_model_id?: string;
	finetune_id?: string;
	version_description?: string;
	template_metadata?: PromptTemplateMetadata;
	is_raw_template?: boolean;
}

export interface CreatePromptResponse {
	id: string;
	slug: string;
	version_id: string;
	object: "prompt";
}

// ===== List Prompts =====

export interface ListPromptsParams {
	collection_id?: string;
	workspace_id?: string;
	current_page?: number;
	page_size?: number;
	search?: string;
}

export interface PromptListItem {
	id: string;
	name: string;
	slug: string;
	collection_id: string;
	workspace_id?: string;
	model?: string;
	status?: string;
	created_at: string;
	last_updated_at: string;
	object: "prompt";
}

export interface ListPromptsResponse {
	data: PromptListItem[];
	total: number;
	object: "list";
}

// ===== Get Prompt =====

export interface PromptVersion {
	id: string;
	version_number: number;
	version_description?: string;
	string: string;
	parameters: Record<string, unknown>;
	model?: string;
	ai_model_id?: string;
	finetune_id?: string;
	virtual_key?: string;
	functions?: PromptFunctionDefinition[];
	tools?: PromptToolDefinition[];
	tool_choice?: ToolChoice;
	template_metadata?: PromptTemplateMetadata;
	is_raw_template?: boolean;
	prompt_version_label_id?: string | null;
	created_at: string;
}

// Raw API response from GET /prompts/:id — version fields are flattened at top level
export interface RawGetPromptResponse {
	id: string;
	name: string;
	slug: string;
	collection_id: string;
	workspace_id?: string;
	created_at: string;
	last_updated_at: string;
	status?: string;
	model?: string;
	ai_model_id?: string;
	finetune_id?: string;
	string?: string;
	prompt_version_id?: string;
	prompt_version?: number;
	prompt_version_description?: string;
	prompt_version_status?: string;
	prompt_version_label_id?: string | null;
	parameters?: Record<string, unknown>;
	functions?: PromptFunctionDefinition[] | null;
	tools?: PromptToolDefinition[] | null;
	tool_choice?: ToolChoice | null;
	template_metadata?: PromptTemplateMetadata;
	virtual_key?: string;
	is_raw_template?: 0 | 1;
	object: "prompt";
}

export interface GetPromptResponse {
	id: string;
	name: string;
	slug: string;
	collection_id: string;
	workspace_id?: string;
	created_at: string;
	last_updated_at: string;
	current_version?: PromptVersion;
	object: "prompt";
}

// ===== Update Prompt =====

export interface UpdatePromptRequest {
	name?: string;
	collection_id?: string;
	string?: string;
	parameters?: Record<string, unknown>;
	model?: string;
	ai_model_id?: string;
	finetune_id?: string;
	virtual_key?: string;
	functions?: PromptFunctionDefinition[];
	tools?: PromptToolDefinition[];
	tool_choice?: ToolChoice;
	version_description?: string;
	template_metadata?: PromptTemplateMetadata;
	is_raw_template?: boolean;
}

export interface UpdatePromptResponse {
	id: string;
	slug: string;
	prompt_version_id: string;
	object: "prompt";
}

// ===== Render Prompt =====

export interface RenderPromptRequest {
	variables: Record<string, string | number | boolean>;
	hyperparameters?: PromptHyperparameters;
}

export interface RenderPromptResponse {
	success: boolean;
	data: {
		messages: PromptMessage[];
		model?: string;
		max_tokens?: number;
		temperature?: number;
		top_p?: number;
		[key: string]: unknown;
	};
}

// ===== Prompt Completion =====

export interface BillingMetadata {
	client_id: string;
	app: string;
	env: string;
	project_id?: string;
	feature?: string;
	prompt_slug?: string;
	prompt_version?: string;
	[key: string]: unknown;
}

export interface PromptCompletionRequest {
	variables: Record<string, string | number | boolean>;
	metadata?: BillingMetadata;
	stream?: boolean;
	hyperparameters?: PromptHyperparameters;
}

export interface PromptCompletionToolCall {
	id: string;
	type: string;
	function: {
		name: string;
		arguments: string;
	};
}

export interface PromptCompletionFunctionCall {
	name: string;
	arguments: string;
}

export interface PromptCompletionChoice {
	index: number;
	message: {
		role: string;
		content: string | null;
		tool_calls?: PromptCompletionToolCall[];
		function_call?: PromptCompletionFunctionCall;
	};
	finish_reason: string;
}

export interface PromptCompletionUsage {
	prompt_tokens: number;
	completion_tokens: number;
	total_tokens: number;
	completion_tokens_details?: Record<string, unknown>;
	prompt_tokens_details?: Record<string, unknown>;
}

export interface PromptCompletionResponse {
	id: string;
	object: "chat.completion";
	created: number;
	model: string;
	choices: PromptCompletionChoice[];
	usage: PromptCompletionUsage;
	system_fingerprint?: string | null;
}

// ===== Migrate Prompt =====

export interface MigratePromptRequest {
	name: string;
	app: string;
	env: string;
	collection_id: string;
	string: string;
	parameters: Record<string, unknown>;
	virtual_key: string;
	model?: string;
	version_description?: string;
	template_metadata?: PromptTemplateMetadata;
	functions?: PromptFunctionDefinition[];
	tools?: PromptToolDefinition[];
	tool_choice?: ToolChoice;
	dry_run?: boolean;
	is_raw_template?: boolean;
}

export interface MigratePromptResponse {
	action: "created" | "updated" | "unchanged";
	prompt_id: string;
	slug: string;
	version_id?: string;
	dry_run: boolean;
	message: string;
}

// ===== Promote Prompt =====

export interface PromotePromptRequest {
	source_prompt_id: string;
	target_collection_id: string;
	target_name?: string;
	target_env: string;
	virtual_key?: string;
}

export interface PromotePromptResponse {
	source_prompt_id: string;
	source_version_id: string;
	target_prompt_id: string;
	target_version_id: string;
	action: "created" | "updated";
	promoted_at: string;
}

// ===== Validation =====

export interface ValidateMetadataResult {
	valid: boolean;
	errors: string[];
	warnings: string[];
}

// ===== Delete Prompt =====

export type DeletePromptResponse = Record<string, never>;

// ===== Publish Prompt (Make Default) =====

export interface PublishPromptRequest {
	version: number;
}

export type PublishPromptResponse = Record<string, never>;

// ===== List Prompt Versions =====

export interface PromptVersionListItem {
	id: string;
	prompt_id: string;
	prompt_template: string | { string: string };
	prompt_version: number;
	prompt_description?: string;
	label_id?: string;
	created_at: string;
	status: string;
	object: "prompt";
	is_raw_template?: 0 | 1;
}

export interface ListPromptVersionsResponse {
	object: "list";
	total: number;
	data: PromptVersionListItem[];
}
