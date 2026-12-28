import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { assertNoRedactedMarkers } from "../lib/credential-redaction.js";
import type { PortkeyService } from "../services/index.js";
import { resourceTagsSchema } from "./tags.schemas.js";
import { CREATE_MARKER_HINT, jsonResult, scrubWriteErrors } from "./utils.js";

const binaryFlagSchema = z.union([z.literal(0), z.literal(1)]);
const deploymentTypeSchema = z.enum(["production", "non_production"]);
const deploymentStatusSchema = z.enum(["active", "archived"]);
const deploymentTagsSchema = resourceTagsSchema;

const authSettingsSchema = {
	gateway_base_url: z.url().optional().describe("Self-hosted Gateway base URL"),
	grouped_gateway_base_url: z
		.url()
		.optional()
		.describe("Gateway base URL for grouped deployments"),
	mcp_gateway_base_url: z.url().optional().describe("MCP Gateway base URL"),
	is_dataservice_hosted: binaryFlagSchema
		.optional()
		.describe("Whether the deployment hosts its own data service"),
	is_playground_proxy_allowed: binaryFlagSchema
		.optional()
		.describe("Whether Playground proxy traffic is allowed"),
	workspaces_allowed: z
		.array(z.string())
		.optional()
		.describe("Workspace slugs this deployment may serve; empty allows all"),
	jwt_subs_allowed: z
		.array(z.string())
		.optional()
		.describe("JWT subject values allowed to use the deployment"),
	jwt_sub_workspace_mapping: z
		.record(z.string(), z.string())
		.optional()
		.describe("JWT subject to workspace-slug mapping"),
} as const;

const DEPLOYMENTS_TOOL_SCHEMAS = {
	listDeployments: {
		organisation_id: z
			.string()
			.optional()
			.describe("Filter by organisation UUID"),
		status: deploymentStatusSchema
			.optional()
			.describe("Filter by deployment status"),
		type: deploymentTypeSchema.optional().describe("Filter by deployment type"),
		workspace_slug: z
			.array(z.string())
			.optional()
			.describe("Filter by one or more workspace slugs"),
		search: z.string().optional().describe("Search deployment names"),
		tags: deploymentTagsSchema
			.optional()
			.describe("Match deployments with all supplied tags"),
	},
	registerDeployment: {
		name: z.string().min(1).describe("Deployment display name"),
		organisation_id: z.string().optional().describe("Owning organisation UUID"),
		slug: z
			.string()
			.min(1)
			.max(50)
			.optional()
			.describe("Optional deployment slug"),
		type: deploymentTypeSchema
			.optional()
			.describe("Production or non-production deployment type"),
		deployment_config: z
			.record(z.string(), z.unknown())
			.optional()
			.describe("Gateway deployment configuration"),
		is_default: z
			.boolean()
			.optional()
			.describe("Make this the default deployment"),
		tags: deploymentTagsSchema
			.nullable()
			.optional()
			.describe("Deployment tags, or null to create without tags"),
		...authSettingsSchema,
	},
	getDeployment: {
		id: z.string().min(1).describe("Deployment UUID or self"),
		organisation_id: z.string().optional().describe("Organisation UUID scope"),
	},
	updateDeployment: {
		id: z.string().min(1).describe("Deployment UUID"),
		name: z.string().optional().describe("Replacement display name"),
		type: deploymentTypeSchema
			.optional()
			.describe("Replacement deployment type"),
		status: deploymentStatusSchema
			.optional()
			.describe("Replacement deployment status"),
		deployment_config: z
			.record(z.string(), z.unknown())
			.nullable()
			.optional()
			.describe("Replacement Gateway configuration, or null to clear it"),
		is_default: z
			.boolean()
			.optional()
			.describe("Whether this is the default deployment"),
		rotate_auth: z
			.boolean()
			.optional()
			.describe("Rotate the one-time deployment authentication secret"),
		override_existing: z
			.boolean()
			.optional()
			.describe("Allow replacement of existing deployment settings"),
		tags: deploymentTagsSchema
			.nullable()
			.optional()
			.describe("Replacement deployment tags, or null to clear all tags"),
		...authSettingsSchema,
		allow_all_workspaces: z
			.boolean()
			.optional()
			.describe("Clear workspace restrictions and allow every workspace"),
		remove_workspaces_allowed: z
			.array(z.string())
			.optional()
			.describe("Workspace slugs to remove from the allowlist"),
		remove_subs_allowed: z
			.array(z.string())
			.optional()
			.describe("JWT subject values to remove from the allowlist"),
	},
	archiveDeployment: {
		id: z.string().min(1).describe("Deployment UUID to archive"),
	},
	pingDeployment: {
		id: z.string().min(1).describe("Deployment UUID to ping"),
	},
} as const;

function compact<T extends Record<string, unknown>>(value: T): T {
	return Object.fromEntries(
		Object.entries(value).filter(([, entry]) => entry !== undefined),
	) as T;
}

function authSettingsFrom(
	params: Record<string, unknown>,
	includeUpdates = false,
): Record<string, unknown> | undefined {
	const keys = [
		"gateway_base_url",
		"grouped_gateway_base_url",
		"mcp_gateway_base_url",
		"is_dataservice_hosted",
		"is_playground_proxy_allowed",
		"workspaces_allowed",
		"jwt_subs_allowed",
		"jwt_sub_workspace_mapping",
		...(includeUpdates
			? [
					"allow_all_workspaces",
					"remove_workspaces_allowed",
					"remove_subs_allowed",
				]
			: []),
	];
	const settings = compact(
		Object.fromEntries(keys.map((key) => [key, params[key]])),
	);
	return Object.keys(settings).length > 0 ? settings : undefined;
}

function mutationResult(result: object): Record<string, unknown> {
	const payload = { ...result } as Record<string, unknown>;
	if (payload.client_auth === undefined && payload.credentials === undefined) {
		return payload;
	}
	return {
		...payload,
		handling:
			"Store these one-time credentials immediately in a secret manager. They are exposed to this MCP transcript and won't be shown unmasked again.",
	};
}

export function registerDeploymentsTools(
	server: McpServer,
	service: PortkeyService,
): void {
	server.registerTool(
		"list_deployments",
		{
			description:
				"Enterprise-gated. List registered self-hosted Gateway deployments with status, type, default state, and connection health. Use this before get_deployment, update_deployment, or archive_deployment to resolve a deployment ID.",
			inputSchema: DEPLOYMENTS_TOOL_SCHEMAS.listDeployments,
		},
		async (params) => {
			const result = await service.deployments.listDeployments(params);
			return jsonResult({ total: result.total, deployments: result.data });
		},
	);

	server.registerTool(
		"register_deployment",
		{
			description:
				"Enterprise-gated. Register a self-hosted Gateway deployment when onboarding a new control-plane target; use list_deployments for existing registrations. The response can contain authentication and registry credentials exactly once, exposed to this MCP transcript, so store them securely immediately and never log them.",
			inputSchema: DEPLOYMENTS_TOOL_SCHEMAS.registerDeployment,
		},
		async (params) => {
			// Audit logs mask credentials, so a replayed body would store the mask.
			assertNoRedactedMarkers(params, CREATE_MARKER_HINT);
			const auth_settings = authSettingsFrom(params);
			const body = compact({
				name: params.name,
				organisation_id: params.organisation_id,
				slug: params.slug,
				type: params.type,
				deployment_config: params.deployment_config,
				is_default: params.is_default,
				tags: params.tags,
				auth_settings,
			});
			const result = await scrubWriteErrors(body, () =>
				service.deployments.registerDeployment(body),
			);
			return jsonResult(mutationResult(result));
		},
	);

	server.registerTool(
		"get_deployment",
		{
			description:
				"Enterprise-gated. Get one registered Gateway deployment by UUID, or use self when authenticating as that deployment. Use list_deployments to resolve an ID; read responses contain only masked authentication and registry credential values.",
			inputSchema: DEPLOYMENTS_TOOL_SCHEMAS.getDeployment,
		},
		async ({ id, organisation_id }) =>
			jsonResult(await service.deployments.getDeployment(id, organisation_id)),
	);

	server.registerTool(
		"update_deployment",
		{
			description:
				"Enterprise-gated. Update a registered Gateway deployment, its workspace or JWT-sub access, or rotate its authentication secret. Use get_deployment first to inspect current settings. Rotation returns the new secret once in this MCP transcript, so store it securely immediately.",
			inputSchema: DEPLOYMENTS_TOOL_SCHEMAS.updateDeployment,
		},
		async (params) => {
			// Audit logs mask credentials, so a replayed body would overwrite
			// the stored ones.
			assertNoRedactedMarkers(
				params,
				"deployment_config is sent whole, so leaving a key inside it out removes it: send the real value, or leave deployment_config out.",
			);
			const auth_settings = authSettingsFrom(params, true);
			const body = compact({
				name: params.name,
				type: params.type,
				status: params.status,
				deployment_config: params.deployment_config,
				is_default: params.is_default,
				rotate_auth: params.rotate_auth,
				override_existing: params.override_existing,
				tags: params.tags,
				auth_settings,
			});
			const result = await scrubWriteErrors(body, () =>
				service.deployments.updateDeployment(params.id, body),
			);
			return jsonResult(mutationResult(result));
		},
	);

	server.registerTool(
		"archive_deployment",
		{
			description:
				"Enterprise-gated. Archive a registered Gateway deployment by UUID. Use get_deployment first to confirm the target. Portkey soft-deletes the record; this stops treating it as active but does not permanently remove its history.",
			inputSchema: DEPLOYMENTS_TOOL_SCHEMAS.archiveDeployment,
		},
		async ({ id }) => {
			await service.deployments.archiveDeployment(id);
			return jsonResult({ success: true, id, status: "archived" });
		},
	);

	server.registerTool(
		"ping_deployment",
		{
			description:
				"Enterprise-gated. Run a two-way connectivity check on a registered Gateway deployment: the control plane calls the Gateway health endpoint, then waits up to 10 seconds for the Gateway to call back with a one-time code. Returns overall status (healthy, partial, or unhealthy) plus separate outbound and inbound results with the reported Gateway version. Fails with 400 when the deployment has no gateway_base_url. Use list_deployments to resolve an ID; this is a live check, not a read of cached connection_status.",
			inputSchema: DEPLOYMENTS_TOOL_SCHEMAS.pingDeployment,
			annotations: {
				title: "Ping Deployment",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async ({ id }) => jsonResult(await service.deployments.pingDeployment(id)),
	);
}
