/**
 * Argument names Portkey's API documents that a create tool takes as other
 * fields, or not at all. Input validation strips unknown keys, so without these
 * a nested budget or a provider credential was dropped and the call reported
 * success. Each name is declared in the tool's input schema, refused by its
 * handler, and left out of tools/list.
 */
import { z } from "zod";

const USAGE_LIMIT_FIELDS =
	"credit_limit, alert_threshold, usage_limit_type, periodic_reset or periodic_reset_days";

// create_integration passes its configurations object through as given.
const INTEGRATION = "create_integration's configurations";

/** Tool, then each refused name and the fields to use for it. */
export const REFUSED_ARGUMENTS = {
	create_api_key: {
		usage_limits: USAGE_LIMIT_FIELDS,
		defaults:
			"default_config_id, default_metadata or default_allow_config_override",
	},
	create_provider: {
		usage_limits: USAGE_LIMIT_FIELDS,
		rate_limits: "rate_limit_value and rate_limit_unit",
	},
	create_workspace: {
		defaults:
			"metadata and is_default; update_workspace sets default guardrails and the config",
	},
	create_virtual_key: {
		awsAuthType: "aws_auth_type",
		awsAccessKeyId: "aws_access_key_id",
		awsSecretAccessKey: "aws_secret_access_key",
		awsRegion: "aws_region",
		awsRoleArn: "aws_role_arn",
		awsExternalId: "aws_external_id",
		vertexProjectId: "vertex_project_id",
		vertexRegion: "vertex_region",
		vertexServiceAccountJson: "vertex_service_account_json",
		workersAiAccountId: "workers_ai_account_id",
		azureAuthMode: `${INTEGRATION}.azure_auth_mode`,
		azureEntraClientId: `${INTEGRATION}.azure_entra_client_id`,
		azureEntraClientSecret: `${INTEGRATION}.azure_entra_client_secret`,
		azureEntraTenantId: `${INTEGRATION}.azure_entra_tenant_id`,
		azureEntraScope: INTEGRATION,
		azureManagedClientId: `${INTEGRATION}.azure_managed_client_id`,
		oraclePrivateKey: `${INTEGRATION}.oracle_private_key`,
		oracleKeyPassphrase: INTEGRATION,
		oracleTenancy: INTEGRATION,
		oracleUser: INTEGRATION,
		oracleFingerprint: INTEGRATION,
		oracleRegion: INTEGRATION,
		oracleCompartmentId: INTEGRATION,
		oracleApiVersion: INTEGRATION,
	},
} as const;

type RefusingTool = keyof typeof REFUSED_ARGUMENTS;

/** Schema entries that let the refused names reach the handler. */
export function refusedArgumentShape(tool: RefusingTool) {
	return Object.fromEntries(
		Object.keys(REFUSED_ARGUMENTS[tool]).map((name) => [
			name,
			z.unknown().optional(),
		]),
	);
}

/** Throws, naming the fields to use, when a refused name was passed. */
export function assertNoRefusedArguments(
	tool: RefusingTool,
	params: Record<string, unknown>,
): void {
	const passed = Object.entries(REFUSED_ARGUMENTS[tool]).filter(
		([name]) => params[name] !== undefined && params[name] !== null,
	);
	if (passed.length === 0) return;
	const hints = passed
		.map(([name, use]) => `${tool} doesn't take ${name} (use ${use})`)
		.join(". ");
	throw new Error(`${hints}. Nothing was created.`);
}
