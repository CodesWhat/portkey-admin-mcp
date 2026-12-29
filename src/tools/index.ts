import type {
	CallToolResult,
	McpServer,
	RegisteredTool,
	ToolCallback,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	getMaxToolResultBytes,
	MAX_TOOL_RESULT_BYTES_ENV,
} from "../lib/fetch.js";
import {
	findListPayload,
	nextPageFor,
	prefixTextSizer,
	replaceListItems,
	takeListItems,
} from "../lib/list-truncation.js";
import { Logger } from "../lib/logger.js";
import {
	redactResultValues,
	redactStringValues,
	withActiveRedactValues,
} from "../lib/redact-values.js";
import { isRecord } from "../lib/type-guards.js";
import { guardValidationErrors } from "../lib/validation-errors.js";
import {
	AccessPolicySchema,
	CreateAccessPolicyResponseSchema,
	ListAccessPoliciesResponseSchema,
} from "../schemas/contracts/access-policies.contract.js";
import {
	CreateEgressAllowlistResponseSchema,
	EgressAllowlistEntrySchema,
	ListEgressAllowlistResponseSchema,
} from "../schemas/contracts/egress-allowlist.contract.js";
import {
	CreateAuthDomainResponseSchema,
	DataPlaneEnforcementsSchema,
	DataPlaneSecuritySettingsSchema,
	EncryptionSettingsSchema,
	JwtAuthSettingsSchema,
	ListAuthDomainsResponseSchema,
	ListScimGroupMappingsResponseSchema,
	LogExportEnforcementsSchema,
	MetadataSchemaEnforcementsSchema,
	OrganisationAuthSettingsSchema,
	OrganisationAuthSettingsUpdateResponseSchema,
	OrganisationSettingsSchema,
	ScimGroupMappingSchema,
	ScimSettingsSchema,
	SecurityPermissionsSchema,
	UserApiKeyEnforcementsSchema,
} from "../schemas/contracts/organisation.contract.js";
import { SecretManagerTypeSchema } from "../schemas/contracts/secret-references.contract.js";
import type { PortkeyService } from "../services/index.js";
import { registerAccessPoliciesTools } from "./access-policies.tools.js";
import { registerAnalyticsTools } from "./analytics.tools.js";
import { registerAuditTools } from "./audit.tools.js";
import { registerCollectionsTools } from "./collections.tools.js";
import { registerConfigsTools } from "./configs.tools.js";
import { registerDeploymentsTools } from "./deployments.tools.js";
import { registerEgressAllowlistTools } from "./egress-allowlist.tools.js";
import { registerGuardrailsTools } from "./guardrails.tools.js";
import { registerIntegrationsTools } from "./integrations.tools.js";
import { registerKeysTools } from "./keys.tools.js";
import { registerLabelsTools } from "./labels.tools.js";
import { registerLimitsTools } from "./limits.tools.js";
import { registerLoggingTools } from "./logging.tools.js";
import { registerMcpIntegrationsTools } from "./mcp-integrations.tools.js";
import { registerMcpServersTools } from "./mcp-servers.tools.js";
import { registerOrganisationTools } from "./organisation.tools.js";
import { registerPartialsTools } from "./partials.tools.js";
import { registerPromptsTools } from "./prompts.tools.js";
import { registerProvidersTools } from "./providers.tools.js";
import { REFUSED_ARGUMENTS } from "./refused-arguments.js";
import { registerSecretReferencesTools } from "./secret-references.tools.js";
import { registerTracingTools } from "./tracing.tools.js";
import { registerUsersTools } from "./users.tools.js";
import { registerWorkspacesTools } from "./workspaces.tools.js";

type ToolRegistrar = (server: McpServer, service: PortkeyService) => void;

const TOOL_DOMAIN_REGISTRARS = [
	["access-policies", registerAccessPoliciesTools],
	["egress-allowlist", registerEgressAllowlistTools],
	["organisation", registerOrganisationTools],
	["users", registerUsersTools],
	["workspaces", registerWorkspacesTools],
	["configs", registerConfigsTools],
	["deployments", registerDeploymentsTools],
	["keys", registerKeysTools],
	["collections", registerCollectionsTools],
	["prompts", registerPromptsTools],
	["analytics", registerAnalyticsTools],
	["guardrails", registerGuardrailsTools],
	["limits", registerLimitsTools],
	["audit", registerAuditTools],
	["labels", registerLabelsTools],
	["partials", registerPartialsTools],
	["tracing", registerTracingTools],
	["logging", registerLoggingTools],
	["providers", registerProvidersTools],
	["secret-references", registerSecretReferencesTools],
	["integrations", registerIntegrationsTools],
	["mcp-integrations", registerMcpIntegrationsTools],
	["mcp-servers", registerMcpServersTools],
] as const satisfies readonly (readonly [string, ToolRegistrar])[];

export type ToolDomain = (typeof TOOL_DOMAIN_REGISTRARS)[number][0];

export interface RegisterAllToolsOptions {
	domains?: readonly ToolDomain[];
	/** Exact strings (such as a caller's Portkey key) to scrub from tool results and error logs. */
	redactValues?: readonly string[];
	/**
	 * Register only tools whose resolved annotations have `readOnlyHint === true`.
	 * A tool with a missing, non-boolean or false hint is left out.
	 */
	readOnly?: boolean;
	/**
	 * Register only tools with these exact names. Unset registers every tool the
	 * other filters allow. It can only narrow: a name outside the selected
	 * domains, or a write tool while `readOnly` is on, still isn't registered.
	 */
	allowTools?: readonly string[];
	/** Never register tools with these exact names. Wins over `allowTools`. */
	excludeTools?: readonly string[];
	/**
	 * Called once for every tool that passes the filters, with the tool the
	 * target server returned from `registerTool`. Discover mode uses it to build
	 * its internal registry from the same wrapped handlers full mode registers.
	 */
	onToolRegistered?: (registration: ToolRegistration) => void;
}

/** A tool that passed the registration filters. */
export interface ToolRegistration {
	name: string;
	domain: ToolDomain;
	tool: RegisteredTool;
}

export const TOOL_DOMAIN_NAMES = TOOL_DOMAIN_REGISTRARS.map(
	([domain]) => domain,
) as ToolDomain[];

const TOOL_DOMAIN_NAME_SET = new Set<string>(TOOL_DOMAIN_NAMES);

export function isToolDomain(value: string): value is ToolDomain {
	return TOOL_DOMAIN_NAME_SET.has(value);
}

export function normalizeToolDomains(
	domains: Iterable<ToolDomain>,
): ToolDomain[] {
	const selectedDomains = new Set(domains);

	return TOOL_DOMAIN_REGISTRARS.filter(([domain]) =>
		selectedDomains.has(domain),
	).map(([domain]) => domain);
}

type ToolAnnotations = {
	title?: string;
	readOnlyHint: boolean;
	destructiveHint: boolean;
	idempotentHint: boolean;
	openWorldHint: boolean;
};

const TOOL_ANNOTATION_KEYS = new Set([
	"title",
	"readOnlyHint",
	"destructiveHint",
	"idempotentHint",
	"openWorldHint",
]);

const READ_ONLY_IDEMPOTENT_TOOL_PREFIXES = [
	"get_",
	"list_",
	"validate_",
	"render_",
	"download_",
] as const;

const DESTRUCTIVE_TOOL_PREFIXES = [
	"delete_",
	"remove_",
	"cancel_",
	"reset_",
	"update_",
	"archive_",
] as const;

const ENTERPRISE_GATED_TOOL_NAMES = new Set([
	"get_cost_analytics",
	"get_request_analytics",
	"get_token_analytics",
	"get_latency_analytics",
	"get_error_analytics",
	"get_error_rate_analytics",
	"get_cache_hit_latency",
	"get_cache_hit_rate",
	"get_cache_summary",
	"get_users_analytics",
	"get_error_stacks_analytics",
	"get_error_status_codes_analytics",
	"get_user_requests_analytics",
	"get_rescued_requests_analytics",
	"get_feedback_analytics",
	"get_feedback_models_analytics",
	"get_feedback_scores_analytics",
	"get_feedback_weighted_analytics",
	"get_analytics_group_users",
	"get_analytics_group_models",
	"get_analytics_group_metadata",
	"get_analytics_group_providers",
	"get_analytics_group_mcp",
	"get_analytics_group_a2a",
	"get_analytics_group_workspaces",
	"list_deployments",
	"register_deployment",
	"get_deployment",
	"update_deployment",
	"archive_deployment",
	"ping_deployment",
	"list_audit_logs",
	"get_integration",
	"list_integration_models",
	"list_integration_workspaces",
	"list_all_users",
	"get_user",
	"list_user_invites",
	"get_user_stats",
	"get_organisation_defaults",
	"update_organisation_defaults",
	"list_input_guardrail_workspace_exclusions",
	"update_input_guardrail_workspace_exclusions",
	"list_output_guardrail_workspace_exclusions",
	"update_output_guardrail_workspace_exclusions",
	"create_log_export",
	"list_log_exports",
	"get_log_export",
	"start_log_export",
	"cancel_log_export",
	"delete_log_export",
	"download_log_export",
	"update_log_export",
	"get_log_export_field_restrictions",
	"list_scim_workspace_mappings",
	"create_scim_workspace_mapping",
	"delete_scim_workspace_mapping",
	"list_scim_groups",
	"update_encryption_settings",
]);

const ENTERPRISE_GATED_DESCRIPTION_NOTE =
	"Enterprise-gated. Returns 403 on non-Enterprise Portkey plans.";

function isToolAnnotationsLike(
	value: unknown,
): value is Partial<ToolAnnotations> {
	if (!isRecord(value)) {
		return false;
	}

	const keys = Object.keys(value);
	if (
		keys.length === 0 ||
		!keys.every((key) => TOOL_ANNOTATION_KEYS.has(key))
	) {
		return false;
	}

	return Object.values(value).every(
		(entry) =>
			entry === undefined ||
			typeof entry === "boolean" ||
			typeof entry === "string",
	);
}

function inferToolAnnotations(toolName: string): ToolAnnotations {
	if (
		READ_ONLY_IDEMPOTENT_TOOL_PREFIXES.some((prefix) =>
			toolName.startsWith(prefix),
		)
	) {
		return {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: true,
		};
	}

	if (DESTRUCTIVE_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix))) {
		return {
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: false,
			openWorldHint: true,
		};
	}

	return {
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: false,
		openWorldHint: true,
	};
}

function augmentToolDescription(
	toolName: string,
	description: string | undefined,
): string | undefined {
	if (!description || !ENTERPRISE_GATED_TOOL_NAMES.has(toolName)) {
		return description;
	}

	if (description.includes(ENTERPRISE_GATED_DESCRIPTION_NOTE)) {
		return description;
	}

	return `${description} ${ENTERPRISE_GATED_DESCRIPTION_NOTE}`;
}

/**
 * Render a schema validation failure as one actionable sentence.
 *
 * ZodError.message is a JSON dump of the raw issue array. Surfacing that to an
 * MCP client buries the useful part — the field name and what it wants — in
 * serialized noise, so issues are flattened to "field: message" instead. The
 * path is omitted when the message already names the field, which the
 * superRefine checks in this codebase generally do.
 *
 * The match is on a word boundary, not a substring: path "id" appears inside
 * Zod's stock "Invalid input" and would otherwise suppress the field name on
 * exactly the messages that need it most.
 */
function formatZodIssues(error: z.ZodError): string {
	return error.issues
		.map((issue) => {
			const path = issue.path.join(".");
			if (!path) {
				return issue.message;
			}

			const namesPath = new RegExp(`\\b${escapeRegExp(path)}\\b`).test(
				issue.message,
			);
			return namesPath ? issue.message : `${path}: ${issue.message}`;
		})
		.join("; ");
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getToolErrorMessage(error: unknown): string {
	if (error instanceof z.ZodError) {
		return formatZodIssues(error);
	}

	if (error instanceof Error && error.message) {
		return error.message;
	}

	return String(error);
}

type StandardToolSuccessEnvelope = {
	ok: true;
	data: unknown;
};

type StandardToolErrorEnvelope = {
	ok: false;
	error: {
		message: string;
		details?: unknown;
	};
};

type StandardToolEnvelope =
	| StandardToolSuccessEnvelope
	| StandardToolErrorEnvelope;

const STANDARD_TOOL_OUTPUT_SCHEMA = {
	ok: z.boolean().describe("Call succeeded"),
	data: z.unknown().optional().describe("Success payload"),
	error: z
		.object({
			message: z.string().describe("Error message"),
			details: z.unknown().optional().describe("Extra error details"),
		})
		.optional()
		.describe("Failure details"),
} as const;

/*
 * Deliberate incremental adoption, not an abandoned migration. Every tool
 * already gets a valid outputSchema via getToolOutputSchema (the
 * STANDARD_TOOL_OUTPUT_SCHEMA envelope with `data: z.unknown()`), which
 * satisfies the TDQS gate on its own. Entries land here only when a tighter
 * `data` schema earns its keep, e.g.: the payload contains a one-time secret
 * or other value an LLM client must handle specially (rotate_api_key), or the
 * tool is newly added and its response shape is being nailed down up front
 * (the secret-references tools). Add a tool here when a caller would benefit
 * from structured validation/completion on its specific success shape, not
 * as a blanket backfill exercise, since z.unknown() is already correct for
 * payloads that don't need one.
 */
const TOOL_SUCCESS_DATA_SCHEMAS: Partial<Record<string, z.ZodType>> = {
	create_access_policy: CreateAccessPolicyResponseSchema,
	list_access_policies: ListAccessPoliciesResponseSchema,
	get_access_policy: AccessPolicySchema,
	update_access_policy: z.record(z.string(), z.unknown()),
	delete_access_policy: z.object({}),
	create_egress_allowlist_entry: CreateEgressAllowlistResponseSchema,
	list_egress_allowlist: ListEgressAllowlistResponseSchema,
	get_egress_allowlist_entry: EgressAllowlistEntrySchema,
	update_egress_allowlist_entry: z.record(z.string(), z.unknown()),
	delete_egress_allowlist_entry: z.object({}),
	get_organisation_settings: OrganisationSettingsSchema,
	update_organisation_settings: OrganisationSettingsSchema,
	get_data_plane_enforcement: DataPlaneEnforcementsSchema,
	update_data_plane_enforcement: DataPlaneEnforcementsSchema,
	get_log_export_enforcement: LogExportEnforcementsSchema,
	update_log_export_enforcement: LogExportEnforcementsSchema,
	get_metadata_schema_enforcement: MetadataSchemaEnforcementsSchema,
	update_metadata_schema_enforcement: MetadataSchemaEnforcementsSchema,
	get_user_api_key_enforcement: UserApiKeyEnforcementsSchema,
	update_user_api_key_enforcement: UserApiKeyEnforcementsSchema,
	get_data_plane_security_settings: DataPlaneSecuritySettingsSchema,
	update_data_plane_security_settings: DataPlaneSecuritySettingsSchema,
	get_encryption_settings: EncryptionSettingsSchema,
	update_encryption_settings: EncryptionSettingsSchema,
	get_security_permissions: SecurityPermissionsSchema,
	update_security_permissions: SecurityPermissionsSchema,
	get_organisation_auth_settings: OrganisationAuthSettingsSchema,
	update_organisation_auth_settings:
		OrganisationAuthSettingsUpdateResponseSchema,
	get_jwt_auth_settings: JwtAuthSettingsSchema,
	update_jwt_auth_settings: JwtAuthSettingsSchema,
	list_auth_domains: ListAuthDomainsResponseSchema,
	create_auth_domain: CreateAuthDomainResponseSchema,
	update_auth_domain: z.record(z.string(), z.unknown()),
	delete_auth_domain: z.record(z.string(), z.unknown()),
	verify_auth_domain: z.record(z.string(), z.unknown()),
	get_scim_settings: ScimSettingsSchema,
	update_scim_settings: ScimSettingsSchema,
	list_scim_group_mappings: ListScimGroupMappingsResponseSchema,
	create_scim_group_mapping: ScimGroupMappingSchema,
	update_scim_group_mapping: ScimGroupMappingSchema,
	delete_scim_group_mapping: z.record(z.string(), z.unknown()),
	rotate_api_key: z.object({
		message: z.string().describe("Rotation confirmation"),
		warning: z
			.string()
			.describe("Required handling guidance for the one-time secret"),
		id: z.string().uuid().describe("Rotated API key UUID"),
		key: z.string().describe("New API key secret, returned only once"),
		// Offsets such as +00:00 are valid RFC 3339, and the field is optional in
		// the spec. A strict schema here fails after the rotation already ran,
		// which would drop the one-time secret.
		key_transition_expires_at: z.iso
			.datetime({ offset: true })
			.optional()
			.describe("Time when the previous key stops working"),
	}),
	create_secret_reference: z.object({
		message: z.string().describe("Creation confirmation"),
		id: z.string().uuid().describe("New Secret Reference UUID"),
		slug: z.string().describe("New Secret Reference slug"),
	}),
	list_secret_references: z.object({
		total: z.number().int().nonnegative().describe("Total matching references"),
		secret_references: z
			.array(
				z.object({
					id: z.string().uuid().describe("Secret Reference UUID"),
					name: z.string().describe("Human-readable name"),
					slug: z.string().describe("Stable Secret Reference slug"),
					manager_type: SecretManagerTypeSchema.describe(
						"External secret manager type",
					),
					status: z
						.string()
						.describe("Current reference status, ACTIVE for usable references"),
					created_at: z.iso
						.datetime({ offset: true })
						.describe("ISO 8601 creation timestamp"),
					last_updated_at: z.iso
						.datetime({ offset: true })
						.describe("ISO 8601 last-update timestamp"),
				}),
			)
			.describe(
				"Current page of Secret References without authentication values",
			),
	}),
	get_secret_reference: z.object({
		id: z.string().uuid().describe("Secret Reference UUID"),
		organisation_id: z.string().uuid().describe("Owning organisation UUID"),
		name: z.string().describe("Human-readable name"),
		slug: z.string().describe("Stable Secret Reference slug"),
		description: z.string().nullable().describe("Reference description"),
		manager_type: SecretManagerTypeSchema.describe(
			"External secret manager type",
		),
		secret_path: z.string().describe("Path in the external secret manager"),
		secret_key: z
			.string()
			.nullable()
			.describe("Selected key within a structured secret"),
		allow_all_workspaces: z
			.boolean()
			.describe("Whether all workspaces may use the reference"),
		tags: z
			.record(z.string(), z.string())
			.nullable()
			.describe("String metadata tags"),
		status: z.string().describe("Current reference status"),
		created_by: z.string().describe("Creator identifier"),
		created_at: z.iso
			.datetime({ offset: true })
			.describe("ISO 8601 creation timestamp"),
		last_updated_at: z.iso
			.datetime({ offset: true })
			.describe("ISO 8601 last-update timestamp"),
		auth_config: z
			.record(z.string(), z.unknown())
			.describe("Authentication configuration with sensitive values redacted"),
		object: z.literal("secret-reference").describe("Portkey object type"),
	}),
	update_secret_reference: z.object({
		message: z.string().describe("Update confirmation"),
		success: z.literal(true).describe("Whether the update succeeded"),
	}),
	delete_secret_reference: z.object({
		message: z.string().describe("Deletion confirmation"),
		success: z.literal(true).describe("Whether the deletion succeeded"),
	}),
};

function getToolOutputSchema(toolName: string) {
	const dataSchema = TOOL_SUCCESS_DATA_SCHEMAS[toolName];
	if (!dataSchema) return STANDARD_TOOL_OUTPUT_SCHEMA;

	return {
		...STANDARD_TOOL_OUTPUT_SCHEMA,
		data: dataSchema.optional().describe("Success payload"),
	};
}

function isStandardToolEnvelope(value: unknown): value is StandardToolEnvelope {
	if (!isRecord(value) || typeof value.ok !== "boolean") {
		return false;
	}

	if (value.ok) {
		return "data" in value;
	}

	return isRecord(value.error) && typeof value.error.message === "string";
}

function tryParseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function getFirstTextContent(result: CallToolResult): string | undefined {
	const first = result.content?.[0];
	return first?.type === "text" ? first.text : undefined;
}

function getSuccessData(result: CallToolResult): unknown {
	const text = getFirstTextContent(result);
	if (text === undefined) {
		return null;
	}

	const parsed = tryParseJson(text);
	return parsed !== undefined ? parsed : { message: text };
}

const DEFAULT_ERROR_MESSAGE = "Tool execution failed";

function getErrorDetails(result: CallToolResult): {
	message: string;
	details?: unknown;
} {
	const text = getFirstTextContent(result);
	// An empty text block carries no message either, and an error envelope's
	// message is never empty.
	if (text === undefined || text === "") {
		return { message: DEFAULT_ERROR_MESSAGE };
	}

	const parsed = tryParseJson(text);
	if (parsed === undefined) {
		return { message: text };
	}

	if (
		isRecord(parsed) &&
		typeof parsed.message === "string" &&
		parsed.message !== ""
	) {
		return { message: parsed.message, details: parsed };
	}

	return { message: text, details: parsed };
}

/**
 * A callback's own error envelope can carry an empty message. Give it the
 * default one, so every error envelope says something.
 */
function withErrorMessage(
	envelope: StandardToolEnvelope,
): StandardToolEnvelope {
	if (envelope.ok || envelope.error.message !== "") {
		return envelope;
	}
	return {
		...envelope,
		error: { ...envelope.error, message: DEFAULT_ERROR_MESSAGE },
	};
}

function formatToolEnvelope(envelope: StandardToolEnvelope): string {
	return JSON.stringify(envelope);
}

/** @internal Exported for tests. */
export function normalizeToolResult(result: CallToolResult): CallToolResult {
	// When a tool callback used jsonResult() (src/tools/utils.ts) with a plain
	// object payload, result.structuredContent already holds that original
	// object. Use it directly instead of re-parsing content[0].text, which
	// jsonResult built from the same object via JSON.stringify: parsing that
	// text back out would only reconstruct a value whose re-serialization is
	// byte-identical to serializing the original directly, so skipping the
	// round trip changes nothing observable. isStandardToolEnvelope is
	// checked first so a callback that already returns a full {ok, data}
	// envelope (or {ok, error}) via structuredContent is passed through as-is
	// rather than double-wrapped. An envelope that says ok while isError is set
	// contradicts itself, and the failure wins: the error is built from the
	// text instead, so a failed call never reads as a success.
	const envelope =
		isStandardToolEnvelope(result.structuredContent) &&
		!(result.isError && result.structuredContent.ok)
			? withErrorMessage(result.structuredContent)
			: result.isError
				? ({
						ok: false,
						error: getErrorDetails(result),
					} satisfies StandardToolErrorEnvelope)
				: ({
						ok: true,
						data:
							result.structuredContent !== undefined
								? result.structuredContent
								: getSuccessData(result),
					} satisfies StandardToolSuccessEnvelope);

	return {
		...result,
		content: [{ type: "text", text: formatToolEnvelope(envelope) }],
		structuredContent: envelope,
	};
}

/**
 * Bytes this result puts on the wire. The envelope travels twice: as the text
 * block, which JSON-RPC escapes as a string, and as structuredContent.
 *
 * @internal Exported for tests.
 */
export function measureToolResultBytes(result: CallToolResult): number {
	const text = getFirstTextContent(result) ?? "";
	return Buffer.byteLength(JSON.stringify(text)) + Buffer.byteLength(text);
}

/** Read tools that accept include_bodies, so their cap error can point at it. */
const BODY_OMITTING_TOOLS: ReadonlySet<string> = new Set(["get_log"]);

function hasBodiesOmitted(input: unknown): boolean {
	return (
		typeof input === "object" &&
		input !== null &&
		(input as { include_bodies?: unknown }).include_bodies === false
	);
}

/** Key under `_meta` that carries the same notice as the second text block. */
const TRUNCATION_META_KEY = "portkey/truncated";

/**
 * Tools whose upstream ignores current_page and page_size, so a paging hint
 * would only replay the same items.
 */
const PAGING_IGNORED_TOOLS: ReadonlySet<string> = new Set(["list_configs"]);

/**
 * Largest page_size a continuation hint will name. The divisor search walks
 * down from the page size limit, so an effectively unbounded limit (a bare
 * `z.number().int()` publishes the safe-integer range) must not set the loop
 * length. Lower is always valid, since the hint stays within what the tool allows.
 */
const HINT_PAGE_SIZE_CEILING = 1000;

/** A hinted page_size under this, and under half of what came back, gets a note. */
const SMALL_PAGE_FLOOR = 5;

/** Limit assumed when the schema declares none and the call gave no page_size. */
const FALLBACK_PAGE_SIZE_LIMIT = 100;

/** What a paging tool's schema says about its page_size, when it accepts paging. */
interface PagingInfo {
	/** The schema's `maximum` for page_size; undefined when it declares none. */
	maxPageSize: number | undefined;
}

/**
 * The `maximum` a tool's page_size schema declares, read from the same JSON
 * Schema tools/list publishes. Undefined when the field has no maximum, is not
 * a Zod type, or cannot be converted. A maximum past the ceiling counts as none.
 */
function declaredPageSizeMaximum(pageSizeField: unknown): number | undefined {
	// The schemas are module-level constants and the answer depends on nothing
	// else, so each is converted once however many servers get built. Undefined
	// is a result too, hence has(). Only Zod types are ever stored, and has()
	// is false for anything that isn't an object.
	if (PAGE_SIZE_MAXIMUM_BY_SCHEMA.has(pageSizeField as object)) {
		return PAGE_SIZE_MAXIMUM_BY_SCHEMA.get(pageSizeField as object);
	}
	if (!(pageSizeField instanceof z.ZodType)) return undefined;
	const maximum = readPageSizeMaximum(pageSizeField);
	PAGE_SIZE_MAXIMUM_BY_SCHEMA.set(pageSizeField, maximum);
	return maximum;
}

/** Declared page_size maximum per schema instance; see declaredPageSizeMaximum. */
const PAGE_SIZE_MAXIMUM_BY_SCHEMA = new WeakMap<object, number | undefined>();

function readPageSizeMaximum(pageSizeField: z.ZodType): number | undefined {
	try {
		const converted = z.toJSONSchema(pageSizeField, {
			io: "input",
			unrepresentable: "any",
		});
		const maximum = converted.maximum;
		return typeof maximum === "number" &&
			Number.isSafeInteger(maximum) &&
			maximum >= 1 &&
			maximum <= HINT_PAGE_SIZE_CEILING
			? maximum
			: undefined;
	} catch {
		return undefined;
	}
}

/** Paging details when the tool accepts both page_size and current_page. */
function pagingFor(
	toolName: string,
	inputSchema: unknown,
): PagingInfo | undefined {
	if (PAGING_IGNORED_TOOLS.has(toolName) || !isRecord(inputSchema)) {
		return undefined;
	}
	// A Zod object exposes its fields on .shape; a raw shape is the fields.
	const shape = isRecord(inputSchema.shape) ? inputSchema.shape : inputSchema;
	if (!("page_size" in shape && "current_page" in shape)) return undefined;
	return { maxPageSize: declaredPageSizeMaximum(shape.page_size) };
}

function integerAtLeast(value: unknown, min: number): number | undefined {
	return typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value >= min
		? value
		: undefined;
}

const NARROW_HINT = `Narrow the request with filters or a shorter time range, or raise ${MAX_TOOL_RESULT_BYTES_ENV}.`;

/** Used when the offset can't be worked out because the page size is unknown. */
const UNKNOWN_PAGE_SIZE_HINT = `The page size in effect isn't known (the call gave current_page without page_size, and the upstream default isn't documented per tool), so no paging call is offered. ${NARROW_HINT}`;

/**
 * What to do to see the items after the first `returned`. With paging params
 * it is the page_size and current_page that start at the next unseen item
 * (current_page is zero-based). The original call returned offsets
 * current_page * page_size and up, so that page size has to be the one the
 * upstream used. On the first page the base offset is 0 whatever the page size.
 * Past it, a call without page_size used an upstream default that varies by
 * endpoint and that the schemas don't carry, so the offset isn't known and the
 * hint says to narrow the request. The count of items that came back is not a
 * stand-in: a short last page returns fewer than a full one.
 *
 * The hinted page_size is the largest divisor of the next offset that the tool
 * allows, not one bounded by how many items came back. It can be bigger than
 * `returned`: if that page is too big too, it is cut again with a fresh hint.
 * The limit is the page_size `maximum` the tool's schema declares. A schema
 * with none falls back to the larger of the call's own page_size and 100.
 */
function buildContinuation(
	paging: PagingInfo | undefined,
	input: unknown,
	returned: number,
): unknown {
	if (!paging) return NARROW_HINT;
	const args = isRecord(input) ? input : {};
	const currentPage = integerAtLeast(args.current_page, 0) ?? 0;
	const requestedPageSize = integerAtLeast(args.page_size, 1);
	let baseOffset = 0;
	if (currentPage > 0) {
		if (requestedPageSize === undefined) return UNKNOWN_PAGE_SIZE_HINT;
		baseOffset = currentPage * requestedPageSize;
	}
	const nextOffset = baseOffset + returned;
	const limit =
		paging.maxPageSize ??
		Math.min(
			Math.max(requestedPageSize ?? 0, FALLBACK_PAGE_SIZE_LIMIT),
			HINT_PAGE_SIZE_CEILING,
		);
	const next = nextPageFor(nextOffset, limit);
	if (!next) return NARROW_HINT;
	// A big prime-ish offset above the limit only divides into tiny pages, which
	// is a slow way to walk the rest. Say so, and point at the cheaper route.
	if (next.page_size < SMALL_PAGE_FLOOR && next.page_size * 2 < returned) {
		return {
			...next,
			note: `Offset ${nextOffset} only divides into pages of ${next.page_size}. ${NARROW_HINT}`,
		};
	}
	return next;
}

/**
 * Cut an oversized list result to the largest prefix of items that still fits,
 * and add a second text block (and `_meta`) saying so. Every field of the
 * payload stays, so the result still matches the tool's output schema. Returns
 * undefined when the result is not list-shaped or not even one item fits.
 */
function truncateListResult(
	toolName: string,
	result: CallToolResult,
	limit: number,
	input: unknown,
	paging: PagingInfo | undefined,
): CallToolResult | undefined {
	if (result.isError) return undefined;
	const envelope = result.structuredContent;
	if (!isStandardToolEnvelope(envelope) || !envelope.ok) return undefined;
	const list = findListPayload(toolName, envelope.data);
	if (!list) return undefined;
	const available = list.items.length;

	const noticeFor = (count: number) => ({
		truncated: true,
		returned: count,
		available,
		...(list.total === undefined ? {} : { total: list.total }),
		reason: `result exceeded the ${limit}-byte limit`,
		continuation: buildContinuation(paging, input, count),
	});
	const build = (count: number): CallToolResult => {
		const kept: StandardToolSuccessEnvelope = {
			...envelope,
			data: takeListItems(envelope.data, list, count),
		};
		const notice = noticeFor(count);
		return {
			...result,
			content: [
				{ type: "text", text: formatToolEnvelope(kept) },
				{ type: "text", text: JSON.stringify(notice) },
			],
			structuredContent: kept,
			_meta: { ...result._meta, [TRUNCATION_META_KEY]: notice },
		};
	};
	// Measured as the cap measures any result, plus the notice block and _meta.
	const sizeOf = (candidate: CallToolResult): number =>
		measureToolResultBytes(candidate) +
		Buffer.byteLength(JSON.stringify(candidate.content[1])) +
		Buffer.byteLength(JSON.stringify(candidate._meta));
	const exactSize = (count: number): number => sizeOf(build(count));
	// The same number without serialising a candidate per probe: the text block
	// of each prefix is sized from per-item running totals, and the notice and
	// _meta, which are small, are measured as they are.
	// The sizer stops tabulating at the first prefix over `limit`, which can't
	// fit, so a huge list of tiny items doesn't cost a table the size of the list.
	const textBytes = prefixTextSizer(
		list.items,
		(items) => ({
			...envelope,
			data: replaceListItems(envelope.data, list, items),
		}),
		limit,
	);
	const fastSize =
		textBytes &&
		((count: number): number => {
			const notice = noticeFor(count);
			return (
				textBytes(count) +
				Buffer.byteLength(
					JSON.stringify({ type: "text", text: JSON.stringify(notice) }),
				) +
				Buffer.byteLength(
					JSON.stringify({ ...result._meta, [TRUNCATION_META_KEY]: notice }),
				)
			);
		});

	// Size grows with the item count, but the notice's own digits don't, so
	// binary search finds the neighbourhood and a short walk settles the edge.
	const largestFitting = (sizeAt: (count: number) => number): number => {
		const fits = (count: number): boolean => sizeAt(count) <= limit;
		let count = 0;
		let high = available - 1;
		while (count < high) {
			const mid = Math.ceil((count + high) / 2);
			if (fits(mid)) count = mid;
			else high = mid - 1;
		}
		while (count + 1 < available && fits(count + 1)) count += 1;
		while (count > 0 && !fits(count)) count -= 1;
		return count;
	};
	let count = largestFitting(fastSize ?? exactSize);
	let truncated = count > 0 ? build(count) : undefined;
	// The running totals are checked against a real measurement of the text
	// block of the prefix they picked. A disagreement, or nothing fitting, is
	// settled by measuring every candidate.
	if (
		textBytes &&
		(!truncated || measureToolResultBytes(truncated) !== textBytes(count))
	) {
		count = largestFitting(exactSize);
		truncated = count > 0 ? build(count) : undefined;
	}
	if (!truncated) return undefined;

	Logger.warn("Tool result truncated to fit the size limit", {
		metadata: { toolName, returned: count, available, limit },
	});
	return truncated;
}

/**
 * Keep an oversized result under the cap. A list result is cut to the largest
 * prefix of items that fits, with a notice and a continuation hint. Anything
 * else is replaced with a small explicit error, because a cut JSON payload
 * would look valid and mislead the caller.
 */
function enforceToolResultLimit(
	toolName: string,
	result: CallToolResult,
	input?: unknown,
	paging?: PagingInfo,
): CallToolResult {
	const limit = getMaxToolResultBytes();
	const bytes = measureToolResultBytes(result);
	if (bytes <= limit) return result;

	const truncated = truncateListResult(toolName, result, limit, input, paging);
	if (truncated) return truncated;

	const bodyHint =
		BODY_OMITTING_TOOLS.has(toolName) && !hasBodiesOmitted(input)
			? " Retry with include_bodies: false to replace the request and response bodies with { omitted: true, bytes } markers."
			: "";

	return normalizeToolResult({
		content: [
			{
				type: "text",
				text: `Tool "${toolName}" produced a ${bytes}-byte result, over the ${limit}-byte limit (${MAX_TOOL_RESULT_BYTES_ENV}). Nothing was truncated. Narrow the request with filters, a smaller page_size or a shorter time range, or raise the limit.${bodyHint}`,
			},
		],
		isError: true,
	} satisfies CallToolResult);
}

function wrapToolCallback(
	toolName: string,
	callback: ToolCallback,
	redactValues: readonly string[] = [],
	paging?: PagingInfo,
): ToolCallback {
	return async (...args) => {
		try {
			// Scrub before the size check: "[REDACTED]" can be longer than the
			// value it replaces, and the cap has to hold for what is returned.
			return enforceToolResultLimit(
				toolName,
				redactResultValues(
					normalizeToolResult(
						(await withActiveRedactValues(redactValues, () =>
							callback(...args),
						)) as CallToolResult,
					),
					redactValues,
				),
				args[0],
				paging,
			);
		} catch (error) {
			const message = redactStringValues(
				getToolErrorMessage(error),
				redactValues,
			);
			// A validation failure is the caller's to fix, not a tool malfunction,
			// so it gets a prefix that says which it is.
			const isValidationError = error instanceof z.ZodError;
			const text = isValidationError
				? `Invalid arguments for "${toolName}": ${message}`
				: `Tool "${toolName}" failed: ${message}`;

			Logger.error("Tool callback failed", {
				error: message,
				metadata: { toolName },
			});

			return enforceToolResultLimit(
				toolName,
				normalizeToolResult({
					content: [{ type: "text", text }],
					isError: true,
				} satisfies CallToolResult),
				args[0],
			);
		}
	};
}

// Inputs and outputs are cached apart: only an input is made strict.
const inputRegistrationSchemas = new WeakMap<object, unknown>();
const outputRegistrationSchemas = new WeakMap<object, unknown>();
const patchedRegistrationSchemas = new Map<string, unknown>();
const outputSchemasByTool = new Map<string, unknown>();

let jsonSchemaConversions = 0;

/**
 * Number of real JSON Schema conversions performed so far. A cache hit does
 * not count, so tests can assert that listing tools again is conversion-free.
 */
export function getJsonSchemaConversionCount(): number {
	return jsonSchemaConversions;
}

type InputSchemaPatch = (
	schema: Record<string, unknown>,
) => Record<string, unknown>;

/**
 * Zod `.refine()` rules are not representable in the generated JSON Schema, so
 * tools/list and lhm.plugin.json would accept `{}` for updates that need a
 * field. These patches publish the "at least one field" rule as
 * `minProperties`. It stays a plain keyword next to `type: "object"`: a
 * top-level anyOf/not trips several MCP clients, so the sso_settings versus
 * oidc_settings exclusion and the SCIM group selector stay server-side only.
 * `required` fields (the id on id-plus-fields updates) count towards the
 * minimum.
 */
const requireProperties =
	(minProperties: number): InputSchemaPatch =>
	(schema) => ({ ...schema, minProperties });

const requireOneInputField = requireProperties(1);

/** Keeps arguments a tool only declares so it can refuse them out of tools/list. */
const hideProperties =
	(names: readonly string[]): InputSchemaPatch =>
	(schema) => ({
		...schema,
		properties: Object.fromEntries(
			Object.entries(
				isRecord(schema.properties) ? schema.properties : {},
			).filter(([name]) => !names.includes(name)),
		),
	});

const TOOL_INPUT_SCHEMA_PATCHES: Record<string, InputSchemaPatch> = {
	...Object.fromEntries(
		Object.entries(REFUSED_ARGUMENTS).map(([tool, refused]) => [
			tool,
			hideProperties(Object.keys(refused)),
		]),
	),
	update_organisation_settings: requireOneInputField,
	update_data_plane_enforcement: requireOneInputField,
	update_metadata_schema_enforcement: requireOneInputField,
	update_user_api_key_enforcement: requireOneInputField,
	update_data_plane_security_settings: requireOneInputField,
	update_security_permissions: (schema) => {
		const properties = schema.properties;
		const overrides = isRecord(properties)
			? properties.workspace_overrides
			: undefined;
		return {
			...schema,
			minProperties: 1,
			...(isRecord(properties) && isRecord(overrides)
				? {
						properties: {
							...properties,
							workspace_overrides: { ...overrides, minProperties: 1 },
						},
					}
				: {}),
		};
	},
	update_organisation_auth_settings: requireOneInputField,
	update_jwt_auth_settings: requireOneInputField,
	update_scim_settings: requireOneInputField,
	update_auth_domain: requireProperties(2),
	verify_auth_domain: requireProperties(2),
	update_egress_allowlist_entry: requireProperties(2),
};

type JsonSchemaConverter = (options: unknown) => Record<string, unknown>;

/**
 * Wrap a Standard Schema so its JSON Schema conversion runs once per schema
 * identity, direction and options. tools/list converts every tool schema on
 * every request, and the schemas never change after module load. The wrapper
 * inherits everything else (validation included) from the original schema.
 */
function memoizeJsonSchemaConversion(
	schema: object,
	patchInput?: InputSchemaPatch,
): unknown {
	const standard = (
		schema as {
			"~standard"?: {
				jsonSchema?: {
					input?: JsonSchemaConverter;
					output?: JsonSchemaConverter;
				};
			};
		}
	)["~standard"];
	const converters = standard?.jsonSchema;
	if (!standard || !converters) return schema;

	const memoize = (direction: "input" | "output") => {
		const convert = converters[direction];
		if (!convert) return undefined;
		const results = new Map<string, Record<string, unknown>>();
		return (options: unknown) => {
			const key = JSON.stringify(options ?? null);
			let result = results.get(key);
			if (!result) {
				jsonSchemaConversions += 1;
				result = convert(options);
				if (direction === "input" && patchInput) result = patchInput(result);
				results.set(key, result);
			}
			return result;
		};
	};

	return Object.create(schema, {
		"~standard": {
			value: {
				...standard,
				jsonSchema: { input: memoize("input"), output: memoize("output") },
			},
		},
	});
}

/**
 * The input schema with unknown top-level arguments refused instead of
 * stripped, so a misspelled or unsupported argument can't turn into a smaller
 * request that reports success. Refinements are kept. An object that already
 * declares what to do with other keys (strict, loose or a catchall) is left as
 * is, and nested objects aren't touched.
 */
function refuseUnknownArguments(schema: Record<string, unknown>): object {
	if (!("~standard" in schema)) return z.strictObject(schema as z.ZodRawShape);
	return schema instanceof z.ZodObject && !schema.def.catchall
		? schema.strict()
		: schema;
}

function normalizeInputSchema(schema: unknown, toolName: string): unknown {
	if (!isRecord(schema)) return schema;
	const patch = TOOL_INPUT_SCHEMA_PATCHES[toolName];
	if (patch) {
		let patched = patchedRegistrationSchemas.get(toolName);
		if (!patched) {
			patched = memoizeJsonSchemaConversion(
				refuseUnknownArguments(schema),
				patch,
			);
			patchedRegistrationSchemas.set(toolName, patched);
		}
		return patched;
	}
	if (!inputRegistrationSchemas.has(schema)) {
		inputRegistrationSchemas.set(
			schema,
			memoizeJsonSchemaConversion(refuseUnknownArguments(schema)),
		);
	}
	return inputRegistrationSchemas.get(schema);
}

function normalizeOutputSchema(schema: unknown): unknown {
	if (!isRecord(schema)) return schema;
	if (!outputRegistrationSchemas.has(schema)) {
		outputRegistrationSchemas.set(
			schema,
			memoizeJsonSchemaConversion(
				"~standard" in schema ? schema : z.object(schema as z.ZodRawShape),
			),
		);
	}
	return outputRegistrationSchemas.get(schema);
}

function getRegistrationOutputSchema(toolName: string): unknown {
	let schema = outputSchemasByTool.get(toolName);
	if (!schema) {
		schema = getToolOutputSchema(toolName);
		outputSchemasByTool.set(toolName, schema);
	}
	return schema;
}

interface ToolRegistrationFilter {
	readOnly: boolean;
	allow?: ReadonlySet<string>;
	exclude?: ReadonlySet<string>;
}

interface ToolRegistrationState {
	count: number;
	/** Domain whose registrar is running, so a registration can name it. */
	domain?: ToolDomain;
	onRegistered?: (registration: ToolRegistration) => void;
}

function createSafeToolServer(
	server: McpServer,
	filter: ToolRegistrationFilter,
	registered: ToolRegistrationState,
	redactValues: readonly string[] = [],
): McpServer {
	const originalRegisterTool = server.registerTool.bind(server);
	const safeServer = Object.create(server) as McpServer;
	safeServer.registerTool = ((
		name: string,
		config: Record<string, unknown>,
		callback: ToolCallback,
	) => {
		// The name lists are checked first because they need no annotation
		// resolution. Exclude wins over allow, and neither can re-add a tool the
		// read-only check below drops.
		if (filter.exclude?.has(name)) {
			return undefined;
		}
		if (filter.allow && !filter.allow.has(name)) {
			return undefined;
		}
		const annotations: Partial<ToolAnnotations> = {
			...inferToolAnnotations(name),
			...(isToolAnnotationsLike(config.annotations) ? config.annotations : {}),
		};
		// Read-only mode filters on the same resolved annotations tools/list
		// advertises. Anything that isn't exactly `true` is excluded, so a tool
		// with a missing or malformed hint fails closed instead of open.
		if (filter.readOnly && annotations.readOnlyHint !== true) {
			return undefined;
		}
		const description = augmentToolDescription(
			name,
			typeof config.description === "string" ? config.description : undefined,
		);
		registered.count += 1;
		const registeredTool = Reflect.apply(originalRegisterTool, server, [
			name,
			{
				...config,
				...(description === undefined ? {} : { description }),
				inputSchema: normalizeInputSchema(config.inputSchema, name),
				outputSchema: normalizeOutputSchema(
					config.outputSchema ?? getRegistrationOutputSchema(name),
				),
				annotations,
			},
			wrapToolCallback(
				name,
				callback,
				redactValues,
				pagingFor(name, config.inputSchema),
			),
		]);
		if (registered.onRegistered && registered.domain) {
			registered.onRegistered({
				name,
				domain: registered.domain,
				tool: registeredTool,
			});
		}
		return registeredTool;
	}) as McpServer["registerTool"];
	return safeServer;
}

/**
 * Register all Admin API tools on the MCP server
 * @param server - The MCP server instance
 * @param service - The PortkeyService facade
 * @returns The number of tools registered after domain, name-list and
 * read-only filtering
 */
export function registerAllTools(
	server: McpServer,
	service: PortkeyService,
	options: RegisterAllToolsOptions = {},
): number {
	const registered: ToolRegistrationState = {
		count: 0,
		onRegistered: options.onToolRegistered,
	};
	// The SDK's input and output validation runs outside the wrapped callback,
	// so its errors need the same scrubbing and a size bound of their own.
	guardValidationErrors(server, options.redactValues);
	const safeServer = createSafeToolServer(
		server,
		{
			readOnly: options.readOnly === true,
			allow: options.allowTools ? new Set(options.allowTools) : undefined,
			exclude: options.excludeTools ? new Set(options.excludeTools) : undefined,
		},
		registered,
		options.redactValues,
	);
	const selectedDomains = options.domains
		? new Set(normalizeToolDomains(options.domains))
		: undefined;

	for (const [domain, registerTools] of TOOL_DOMAIN_REGISTRARS) {
		if (!selectedDomains || selectedDomains.has(domain)) {
			registered.domain = domain;
			registerTools(safeServer, service);
		}
	}

	return registered.count;
}

let toolCatalog: ReadonlyMap<string, boolean> | undefined;

/**
 * Every tool in the full catalog (all domains, no filters) mapped to whether
 * it's a read tool. PORTKEY_TOOLS and PORTKEY_TOOLS_EXCLUDE are validated
 * against this, so a write tool named while read-only is on isn't an unknown
 * name. Built once against a stub server, so it needs no Portkey credentials.
 */
export function getToolCatalog(): ReadonlyMap<string, boolean> {
	if (!toolCatalog) {
		const catalog = new Map<string, boolean>();
		const stubServer = {
			registerTool: (name: string, config: Record<string, unknown>) => {
				const annotations = config.annotations as ToolAnnotations | undefined;
				catalog.set(name, annotations?.readOnlyHint === true);
				return undefined;
			},
		} as unknown as McpServer;
		registerAllTools(stubServer, {} as PortkeyService);
		toolCatalog = catalog;
	}
	return toolCatalog;
}

// Re-export individual registration functions for selective use
export {
	registerAnalyticsTools,
	registerAuditTools,
	registerCollectionsTools,
	registerConfigsTools,
	registerGuardrailsTools,
	registerIntegrationsTools,
	registerKeysTools,
	registerLabelsTools,
	registerLimitsTools,
	registerLoggingTools,
	registerMcpIntegrationsTools,
	registerMcpServersTools,
	registerPartialsTools,
	registerPromptsTools,
	registerProvidersTools,
	registerSecretReferencesTools,
	registerTracingTools,
	registerUsersTools,
	registerWorkspacesTools,
};
