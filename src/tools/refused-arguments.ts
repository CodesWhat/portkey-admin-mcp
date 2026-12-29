/**
 * Argument names Portkey's API documents that a create or update tool takes as
 * other fields, or not at all. Input validation strips unknown keys, so without
 * these a nested budget or a provider credential was dropped and the call
 * reported success. Each name is declared in the tool's input schema, refused by its
 * handler, and left out of tools/list.
 */
import { z } from "zod";

const USAGE_LIMIT_FIELDS =
	"credit_limit, alert_threshold, usage_limit_type, periodic_reset, periodic_reset_days or next_usage_reset_at";

// create_integration passes its configurations object through as given.
const INTEGRATION = "create_integration's configurations";
const DEFAULT_FIELDS =
	"default_config_id, default_metadata or default_allow_config_override";

// update_virtual_key has no inputs for a provider's settings. secret_mappings
// takes any model_config field, so these point there.
const MAPPED_ON_UPDATE = Object.fromEntries(
	[
		"resourceName",
		"awsAuthType",
		"awsAccessKeyId",
		"awsSecretAccessKey",
		"awsRegion",
		"awsRoleArn",
		"awsExternalId",
		"vertexProjectId",
		"vertexRegion",
		"vertexServiceAccountJson",
		"workersAiAccountId",
		"azureAuthMode",
		"azureEntraClientId",
		"azureEntraClientSecret",
		"azureEntraTenantId",
		"azureEntraScope",
		"azureManagedClientId",
		"oraclePrivateKey",
		"oracleKeyPassphrase",
		"oracleTenancy",
		"oracleUser",
		"oracleFingerprint",
		"oracleRegion",
		"oracleCompartmentId",
		"oracleApiVersion",
	].map((name) => [
		name,
		`secret_mappings with target_field model_config.${name}`,
	]),
);

/** Tool, then each refused name and the fields to use for it. */
export const REFUSED_ARGUMENTS = {
	create_api_key: {
		usage_limits: USAGE_LIMIT_FIELDS,
		defaults: DEFAULT_FIELDS,
	},
	create_provider: {
		usage_limits: USAGE_LIMIT_FIELDS,
		rate_limits: "rate_limit_value and rate_limit_unit",
	},
	create_workspace: {
		defaults:
			"metadata and is_default; update_workspace sets default guardrails and the config",
	},
	update_workspace: {
		defaults:
			"metadata, input_guardrails, output_guardrails, user_api_key_config or is_default",
	},
	create_virtual_key: {
		usage_limits: USAGE_LIMIT_FIELDS,
		rate_limits: "rate_limit_rpm",
		resourceName: "resource_name",
		deploymentName: "deployment_name",
		apiVersion: "api_version",
		deploymentConfig: "deployment_configurations",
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
	update_api_key: {
		usage_limits: USAGE_LIMIT_FIELDS,
		defaults: DEFAULT_FIELDS,
	},
	update_virtual_key: {
		usage_limits: USAGE_LIMIT_FIELDS,
		deploymentConfig: "deployment_configurations",
		apiVersion: "deployment_configurations",
		deploymentName: "deployment_configurations",
		...MAPPED_ON_UPDATE,
	},
	update_provider: { usage_limits: USAGE_LIMIT_FIELDS },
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
	const done = tool.startsWith("update_") ? "changed" : "created";
	throw new Error(`${hints}. Nothing was ${done}.`);
}
