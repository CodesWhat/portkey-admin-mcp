/**
 * Smoke Test Suite
 *
 * Hits every read-only endpoint once to verify no crashes.
 * Run: npx tsx tests/smoke.ts
 */

import "dotenv/config";
import { HealthService, PortkeyService } from "../src/services/index.js";
import {
	expectedSmokeSkipReason,
	hasVerifiedTenantAccess,
	smokeExitCode,
	UPSTREAM_UNAVAILABLE_PREFIX,
} from "./smoke-outcomes.js";

// The smoke suite hits the live Portkey API. CI only invokes it when the
// release workflow provides the dedicated staging key.
if (!process.env.PORTKEY_API_KEY) {
	console.error(
		"SKIP: PORTKEY_API_KEY is not set.\n" +
			"Smoke tests require a valid Portkey API key to run.\n" +
			"Set PORTKEY_API_KEY in your environment or a local .env file.",
	);
	process.exit(0);
}

let portkey: PortkeyService;
let health: HealthService;

// Test context - stores discovered IDs for subsequent tests
interface TestContext {
	workspaceId?: string;
	workspaceSlug?: string;
	userId?: string;
	userInviteId?: string;
	collectionId?: string;
	promptId?: string;
	virtualKeySlug?: string;
	configSlug?: string;
	guardrailId?: string;
	mcpGuardrailId?: string;
	integrationSlug?: string;
	usageLimitId?: string;
	rateLimitId?: string;
	labelId?: string;
	partialId?: string;
	logExportId?: string;
	providerSlug?: string;
	apiKeyId?: string;
	mcpServerId?: string;
	mcpIntegrationId?: string;
	deploymentId?: string;
	accessPolicyId?: string;
	egressAllowlistId?: string;
}

interface TestResult {
	name: string;
	status: "PASS" | "FAIL" | "SKIP";
	message?: string;
	latency?: number;
}

const results: TestResult[] = [];
const ctx: TestContext = {};

// Analytics time range (last 24 hours)
const now = new Date();
const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
const analyticsParams = {
	time_of_generation_min: yesterday.toISOString(),
	time_of_generation_max: now.toISOString(),
};

// Helper to run a test
async function test(
	name: string,
	fn: () => Promise<unknown>,
	skipIf?: () => string | null,
): Promise<void> {
	const skipReason = skipIf?.();
	if (skipReason) {
		results.push({ name, status: "SKIP", message: skipReason });
		console.log(`  \x1b[33mSKIP\x1b[0m  ${name} (${skipReason})`);
		return;
	}

	const start = Date.now();
	try {
		await fn();
		const latency = Date.now() - start;
		results.push({ name, status: "PASS", latency });
		console.log(`  \x1b[32mPASS\x1b[0m  ${name} (${latency}ms)`);
	} catch (error) {
		const latency = Date.now() - start;
		const expectedSkip = expectedSmokeSkipReason(name, error);
		if (expectedSkip) {
			results.push({ name, status: "SKIP", message: expectedSkip, latency });
			console.log(`  \x1b[33mSKIP\x1b[0m  ${name} (${expectedSkip})`);
			return;
		}
		const message = error instanceof Error ? error.message : String(error);
		results.push({ name, status: "FAIL", message, latency });
		console.log(`  \x1b[31mFAIL\x1b[0m  ${name}: ${message}`);
	}
}

async function main() {
	console.log("\nPortkey Admin API Smoke Test");
	console.log("=".repeat(50));
	console.log(`Base URL: ${process.env.PORTKEY_BASE_URL ?? "default"}`);
	console.log(`Time: ${new Date().toISOString()}\n`);

	// Initialize services
	portkey = new PortkeyService();
	health = new HealthService();

	// ============================================================
	// Phase 1: Discovery (list endpoints)
	// ============================================================
	console.log("Discovery Phase");
	console.log("-".repeat(50));

	await test("listWorkspaces", async () => {
		const res = await portkey.workspaces.listWorkspaces();
		if (res.data?.[0]) {
			ctx.workspaceId = res.data[0].id;
			ctx.workspaceSlug = res.data[0].slug;
		}
	});

	await test("listDeployments", async () => {
		const res = await portkey.deployments.listDeployments();
		if (res.data?.[0]) ctx.deploymentId = res.data[0].id;
	});

	await test("listUsers", async () => {
		const res = await portkey.users.listUsers();
		if (res.data?.[0]) ctx.userId = res.data[0].id;
	});

	await test("listUserInvites", async () => {
		const res = await portkey.users.listUserInvites();
		if (res.data?.[0]) ctx.userInviteId = res.data[0].id;
	});

	await test("listAccessPolicies", async () => {
		const res = await portkey.accessPolicies.listAccessPolicies({
			page_size: 1,
		});
		ctx.accessPolicyId = res.data?.[0]?.id;
	});
	await test("listEgressAllowlist", async () => {
		const res = await portkey.egressAllowlist.listEgressAllowlist({
			page_size: 1,
		});
		ctx.egressAllowlistId = res.data?.[0]?.id;
	});
	await test(
		"getAccessPolicy",
		async () => {
			await portkey.accessPolicies.getAccessPolicy(ctx.accessPolicyId!);
		},
		() => (ctx.accessPolicyId ? null : "no accessPolicyId"),
	);
	await test(
		"getEgressAllowlistEntry",
		async () => {
			await portkey.egressAllowlist.getEgressAllowlistEntry(
				ctx.egressAllowlistId!,
			);
		},
		() => (ctx.egressAllowlistId ? null : "no egressAllowlistId"),
	);
	await test("listConfigs", async () => {
		const res = await portkey.configs.listConfigs();
		if (res.data?.[0]) ctx.configSlug = res.data[0].slug;
	});

	await test("listVirtualKeys", async () => {
		const res = await portkey.keys.listVirtualKeys();
		if (res.data?.[0]) ctx.virtualKeySlug = res.data[0].slug;
	});

	await test("listApiKeys", async () => {
		const res = await portkey.keys.listApiKeys();
		if (res.data?.[0]) ctx.apiKeyId = res.data[0].id;
	});

	await test(
		"listCollections",
		async () => {
			const res = await portkey.collections.listCollections({
				workspace_id: ctx.workspaceId!,
			});
			if (res.data?.[0]) ctx.collectionId = res.data[0].id;
		},
		() => (ctx.workspaceId ? null : "no workspaceId"),
	);

	await test(
		"listPrompts",
		async () => {
			const res = await portkey.prompts.listPrompts({
				workspace_id: ctx.workspaceId!,
			});
			if (res.data?.[0]) ctx.promptId = res.data[0].id;
		},
		() => (ctx.workspaceId ? null : "no workspaceId"),
	);

	await test(
		"listGuardrails",
		async () => {
			const pageSize = 100;
			for (let page = 0; page < 50; page++) {
				const res = await portkey.guardrails.listGuardrails({
					workspace_id: ctx.workspaceId!,
					current_page: page,
					page_size: pageSize,
				});
				const data = res.data ?? [];
				if (page === 0 && data[0]) ctx.guardrailId = data[0].id;
				const mcpGuardrail = data.find((g) => g.target === "mcp_tools");
				if (mcpGuardrail) {
					ctx.mcpGuardrailId = mcpGuardrail.id;
					break;
				}
				if (data.length < pageSize) break;
			}
		},
		() => (ctx.workspaceId ? null : "no workspaceId"),
	);

	await test(
		"listUsageLimits",
		async () => {
			const res = await portkey.limits.listUsageLimits({
				workspace_id: ctx.workspaceId,
			});
			if (res.data?.[0]) ctx.usageLimitId = res.data[0].id;
		},
		() => (ctx.workspaceId ? null : "no workspaceId"),
	);

	await test(
		"listRateLimits",
		async () => {
			const res = await portkey.limits.listRateLimits({
				workspace_id: ctx.workspaceId,
			});
			if (res.data?.[0]) ctx.rateLimitId = res.data[0].id;
		},
		() => (ctx.workspaceId ? null : "no workspaceId"),
	);

	await test("listLabels", async () => {
		const res = await portkey.labels.listLabels();
		if (res.data?.[0]) ctx.labelId = res.data[0].id;
	});

	await test("listPromptPartials", async () => {
		const res = await portkey.partials.listPromptPartials();
		if (res?.[0]) ctx.partialId = res[0].id;
	});

	await test(
		"listLogExports",
		async () => {
			const res = await portkey.logging.listLogExports({
				workspace_id: ctx.workspaceId!,
			});
			if (res.data?.[0]) ctx.logExportId = res.data[0].id;
		},
		() => (ctx.workspaceId ? null : "no workspaceId"),
	);

	await test("listProviders", async () => {
		const res = await portkey.providers.listProviders();
		if (res.data?.[0]) ctx.providerSlug = res.data[0].slug;
	});

	await test("listIntegrations", async () => {
		const res = await portkey.integrations.listIntegrations();
		if (res.data?.[0]) ctx.integrationSlug = res.data[0].slug;
	});

	await test("listMcpServers", async () => {
		const res = await portkey.mcpServers.listMcpServers({
			workspace_id: ctx.workspaceId,
		});
		if (res.data?.[0]) ctx.mcpServerId = res.data[0].id;
	});

	await test("listMcpIntegrations", async () => {
		const res = await portkey.mcpIntegrations.listMcpIntegrations({
			workspace_id: ctx.workspaceId,
		});
		if (res.data?.[0]) ctx.mcpIntegrationId = res.data[0].id;
	});

	await test("listScimWorkspaceMappings", async () => {
		await portkey.workspaces.listScimWorkspaceMappings({
			workspace_id: ctx.workspaceId,
		});
	});

	await test("listScimGroups", async () => {
		await portkey.workspaces.listScimGroups({ page_size: 1 });
	});

	await test(
		"listAuditLogs",
		async () => {
			await portkey.audit.listAuditLogs({
				start_time: new Date(Date.now() - 86_400_000).toISOString(),
				end_time: new Date().toISOString(),
				organisation_id: process.env.PORTKEY_ORGANISATION_ID ?? "",
				page_size: 1,
			});
		},
		() =>
			process.env.PORTKEY_ORGANISATION_ID
				? null
				: "set PORTKEY_ORGANISATION_ID (Enterprise-only route)",
	);

	// ============================================================
	// Phase 2: Read Operations (get endpoints)
	// ============================================================
	console.log("\nRead Operations");
	console.log("-".repeat(50));

	await test(
		"getWorkspace",
		async () => {
			await portkey.workspaces.getWorkspace(ctx.workspaceId!);
		},
		() => (ctx.workspaceId ? null : "no workspaceId"),
	);

	await test(
		"getDeployment",
		async () => {
			await portkey.deployments.getDeployment(ctx.deploymentId!);
		},
		() => (ctx.deploymentId ? null : "no deploymentId"),
	);

	await test(
		"listWorkspaceMembers",
		async () => {
			await portkey.workspaces.listWorkspaceMembers(ctx.workspaceId!);
		},
		() => (ctx.workspaceId ? null : "no workspaceId"),
	);

	await test(
		"getUser",
		async () => {
			await portkey.users.getUser(ctx.userId!);
		},
		() => (ctx.userId ? null : "no userId"),
	);

	await test("getUserGroupedData", async () => {
		await portkey.users.getUserGroupedData(analyticsParams);
	});

	await test(
		"getUserInvite",
		async () => {
			await portkey.users.getUserInvite(ctx.userInviteId!);
		},
		() => (ctx.userInviteId ? null : "no userInviteId"),
	);

	await test(
		"getConfig",
		async () => {
			await portkey.configs.getConfig(ctx.configSlug!);
		},
		() => (ctx.configSlug ? null : "no configSlug"),
	);

	await test(
		"listConfigVersions",
		async () => {
			await portkey.configs.listConfigVersions(ctx.configSlug!);
		},
		() => (ctx.configSlug ? null : "no configSlug"),
	);

	await test(
		"getVirtualKey",
		async () => {
			await portkey.keys.getVirtualKey(ctx.virtualKeySlug!);
		},
		() => (ctx.virtualKeySlug ? null : "no virtualKeySlug"),
	);

	await test(
		"getApiKey",
		async () => {
			await portkey.keys.getApiKey(ctx.apiKeyId!);
		},
		() => (ctx.apiKeyId ? null : "no apiKeyId"),
	);

	await test(
		"getCollection",
		async () => {
			await portkey.collections.getCollection(ctx.collectionId!);
		},
		() => (ctx.collectionId ? null : "no collectionId"),
	);

	await test(
		"getPrompt",
		async () => {
			await portkey.prompts.getPrompt(ctx.promptId!);
		},
		() => (ctx.promptId ? null : "no promptId"),
	);

	await test(
		"listPromptVersions",
		async () => {
			await portkey.prompts.listPromptVersions(ctx.promptId!);
		},
		() => (ctx.promptId ? null : "no promptId"),
	);

	await test(
		"getGuardrail",
		async () => {
			await portkey.guardrails.getGuardrail(ctx.guardrailId!);
		},
		() => (ctx.guardrailId ? null : "no guardrailId"),
	);

	await test(
		"listGuardrailMcpServerMappings",
		async () => {
			await portkey.guardrails.listGuardrailMcpServerMappings(
				ctx.mcpGuardrailId!,
			);
		},
		() => (ctx.mcpGuardrailId ? null : "no guardrail with target mcp_tools"),
	);

	await test(
		"getUsageLimit",
		async () => {
			await portkey.limits.getUsageLimit(ctx.usageLimitId!);
		},
		() => (ctx.usageLimitId ? null : "no usageLimitId"),
	);

	await test(
		"listUsageLimitEntities",
		async () => {
			await portkey.limits.listUsageLimitEntities(ctx.usageLimitId!, {
				page_size: 1,
			});
		},
		() => (ctx.usageLimitId ? null : "no usageLimitId"),
	);

	await test(
		"getRateLimit",
		async () => {
			await portkey.limits.getRateLimit(ctx.rateLimitId!);
		},
		() => (ctx.rateLimitId ? null : "no rateLimitId"),
	);

	await test(
		"getLabel",
		async () => {
			await portkey.labels.getLabel(ctx.labelId!);
		},
		() => (ctx.labelId ? null : "no labelId"),
	);

	await test(
		"getPromptPartial",
		async () => {
			await portkey.partials.getPromptPartial(ctx.partialId!);
		},
		() => (ctx.partialId ? null : "no partialId"),
	);

	await test(
		"listPartialVersions",
		async () => {
			await portkey.partials.listPartialVersions(ctx.partialId!);
		},
		() => (ctx.partialId ? null : "no partialId"),
	);

	await test(
		"getLogExport",
		async () => {
			await portkey.logging.getLogExport(ctx.logExportId!);
		},
		() => (ctx.logExportId ? null : "no logExportId"),
	);

	await test(
		"getLogExportFieldRestrictions",
		async () => {
			await portkey.logging.getLogExportFieldRestrictions({
				workspace_id: ctx.workspaceId!,
			});
		},
		() => (ctx.workspaceId ? null : "no workspaceId"),
	);

	await test(
		"getProvider",
		async () => {
			await portkey.providers.getProvider(ctx.providerSlug!);
		},
		() => (ctx.providerSlug ? null : "no providerSlug"),
	);

	await test(
		"getIntegration",
		async () => {
			await portkey.integrations.getIntegration(ctx.integrationSlug!);
		},
		() => (ctx.integrationSlug ? null : "no integrationSlug"),
	);

	await test(
		"getMcpIntegration",
		async () => {
			await portkey.mcpIntegrations.getMcpIntegration(ctx.mcpIntegrationId!);
		},
		() => (ctx.mcpIntegrationId ? null : "no mcpIntegrationId"),
	);

	await test("getOrganisationDefaults", async () => {
		await portkey.guardrails.getOrganisationDefaults();
	});

	await test(
		"listMcpServerConnections",
		async () => {
			await portkey.mcpServers.listMcpServerConnections(ctx.mcpServerId!, {
				page_size: 1,
			});
		},
		() => (ctx.mcpServerId ? null : "no mcpServerId"),
	);

	await test("getModelPricing", async () => {
		await portkey.integrations.getModelPricing("openai", "gpt-4o");
	});

	await test(
		"listIntegrationModels",
		async () => {
			await portkey.integrations.listIntegrationModels(ctx.integrationSlug!);
		},
		() => (ctx.integrationSlug ? null : "no integrationSlug"),
	);

	await test(
		"listIntegrationWorkspaces",
		async () => {
			await portkey.integrations.listIntegrationWorkspaces(
				ctx.integrationSlug!,
			);
		},
		() => (ctx.integrationSlug ? null : "no integrationSlug"),
	);

	// ============================================================
	// Phase 3: Analytics (time-bounded)
	// ============================================================
	console.log("\nAnalytics (last 24h)");
	console.log("-".repeat(50));

	await test("getCostAnalytics", async () => {
		await portkey.analytics.getCostAnalytics(analyticsParams);
	});

	await test("getRequestAnalytics", async () => {
		await portkey.analytics.getRequestAnalytics(analyticsParams);
	});

	await test("getTokenAnalytics", async () => {
		await portkey.analytics.getTokenAnalytics(analyticsParams);
	});

	await test("getLatencyAnalytics", async () => {
		await portkey.analytics.getLatencyAnalytics(analyticsParams);
	});

	await test("getErrorAnalytics", async () => {
		await portkey.analytics.getErrorAnalytics(analyticsParams);
	});

	await test("getErrorRateAnalytics", async () => {
		await portkey.analytics.getErrorRateAnalytics(analyticsParams);
	});

	await test("getCacheHitLatency", async () => {
		await portkey.analytics.getCacheHitLatency(analyticsParams);
	});

	await test("getCacheHitRate", async () => {
		await portkey.analytics.getCacheHitRate(analyticsParams);
	});

	await test(
		"getCacheSummary",
		async () => {
			await portkey.analytics.getCacheSummary({
				...analyticsParams,
				workspace_slug: ctx.workspaceSlug!,
			});
		},
		() => (ctx.workspaceSlug ? null : "no workspaceSlug"),
	);

	await test(
		"getAnalyticsGroupProviders",
		async () => {
			await portkey.analytics.getAnalyticsGroupProviders({
				...analyticsParams,
				workspace_slug: ctx.workspaceSlug!,
				page_size: 1,
				include_total: "true",
			});
		},
		() => (ctx.workspaceSlug ? null : "no workspaceSlug"),
	);

	await test("getUsersAnalytics", async () => {
		await portkey.analytics.getUsersAnalytics(analyticsParams);
	});

	// ============================================================
	// Phase 4: Health
	// ============================================================
	console.log("\nHealth");
	console.log("-".repeat(50));

	await test("ping", async () => {
		const res = await health.ping();
		console.log(`         Latency: ${res.latency_ms}ms`);
	});

	// ============================================================
	// Summary
	// ============================================================
	console.log("\n" + "=".repeat(50));
	console.log("SUMMARY");
	console.log("=".repeat(50));

	const passed = results.filter((r) => r.status === "PASS").length;
	const failed = results.filter((r) => r.status === "FAIL").length;
	const skipped = results.filter((r) => r.status === "SKIP").length;

	console.log(`\nTotal: ${results.length} endpoints`);
	console.log(`  \x1b[32mPassed:  ${passed}\x1b[0m`);
	console.log(`  \x1b[31mFailed:  ${failed}\x1b[0m`);
	console.log(`  \x1b[33mSkipped: ${skipped}\x1b[0m`);
	if (hasVerifiedTenantAccess(results)) {
		console.log("  Tenant access: verified");
	} else {
		const warningPrefix =
			process.env.GITHUB_ACTIONS === "true" ? "::warning::" : "";
		console.warn(
			`${warningPrefix}Tenant access unverified. No workspace, configuration, or API key list check passed.`,
		);
	}
	const upstreamUnavailable = results.filter(
		(r) =>
			r.status === "SKIP" && r.message?.startsWith(UPSTREAM_UNAVAILABLE_PREFIX),
	).length;
	if (upstreamUnavailable > 0) {
		console.log(
			`  \x1b[33mPortkey upstream unavailable (skipped): ${upstreamUnavailable}\x1b[0m`,
		);
	}

	if (failed > 0) {
		console.log("\nFailed Tests:");
		for (const r of results.filter((r) => r.status === "FAIL")) {
			console.log(`  - ${r.name}: ${r.message}`);
		}
	}

	const exitCode = smokeExitCode({
		passed,
		failed,
		total: results.length,
	});
	if (failed === 0 && exitCode === 1) {
		console.error(
			"\nNo endpoint passed. Every check was skipped, so the live smoke test proved nothing (upstream outage or unusable credential).",
		);
	}
	process.exit(exitCode);
}

main().catch((err) => {
	console.error("Fatal error:", err);
	process.exit(1);
});
