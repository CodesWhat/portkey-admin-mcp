import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { z } from "zod";
import {
	DataPlaneEnforcementsSchema,
	DataPlaneSecuritySettingsSchema,
	EncryptionSettingsSchema,
	JwtAuthSettingsSchema,
	ListAuthDomainsResponseSchema,
	LogExportEnforcementsSchema,
	MetadataSchemaEnforcementsSchema,
	OrganisationAuthSettingsSchema,
	OrganisationSettingsSchema,
	SecurityPermissionsSchema,
	UserApiKeyEnforcementsSchema,
} from "../src/schemas/contracts/organisation.contract.js";
import { PortkeyService } from "../src/services/index.js";
import { registerAllTools, TOOL_DOMAIN_NAMES } from "../src/tools/index.js";
import { parseToolResult } from "./helpers/tool-registry.js";

const FIXTURES = [
	["organisation-settings-get", OrganisationSettingsSchema],
	["organisation-data-plane-enforcement-get", DataPlaneEnforcementsSchema],
	["organisation-log-export-enforcement-get", LogExportEnforcementsSchema],
	[
		"organisation-metadata-schema-enforcement-get",
		MetadataSchemaEnforcementsSchema,
	],
	["organisation-user-api-key-enforcement-get", UserApiKeyEnforcementsSchema],
	["organisation-data-plane-security-get", DataPlaneSecuritySettingsSchema],
	["organisation-encryption-settings-get", EncryptionSettingsSchema],
	["organisation-security-permissions-get", SecurityPermissionsSchema],
	["organisation-auth-settings-get", OrganisationAuthSettingsSchema],
	["organisation-jwt-settings-get", JwtAuthSettingsSchema],
	["organisation-auth-domains-list", ListAuthDomainsResponseSchema],
] as const;

function loadFixture(name: string): Record<string, unknown> {
	return JSON.parse(
		readFileSync(
			new URL(`./fixtures/responses/${name}.json`, import.meta.url),
			"utf8",
		),
	);
}

function organisationTools() {
	const tools = new Map<
		string,
		{
			schema: z.ZodType;
			call: (args: never) => Promise<unknown>;
			annotations?: Record<string, unknown>;
		}
	>();
	registerAllTools(
		{
			tool() {},
			registerTool(
				name: string,
				config: {
					inputSchema: z.ZodType | z.ZodRawShape;
					annotations?: Record<string, unknown>;
				},
				call: (args: never) => Promise<unknown>,
			) {
				tools.set(name, {
					schema:
						config.inputSchema instanceof z.ZodType
							? config.inputSchema
							: z.object(config.inputSchema),
					call,
					annotations: config.annotations,
				});
			},
		} as never,
		new PortkeyService("organisation-test-key"),
	);
	return (name: string) => {
		const tool = tools.get(name);
		assert.ok(tool, `expected ${name} to be registered`);
		return tool;
	};
}

const READ_TOOLS = [
	"get_organisation_settings",
	"get_data_plane_enforcement",
	"get_log_export_enforcement",
	"get_metadata_schema_enforcement",
	"get_user_api_key_enforcement",
	"get_data_plane_security_settings",
	"get_encryption_settings",
	"get_security_permissions",
	"get_organisation_auth_settings",
	"get_jwt_auth_settings",
];
const WRITE_TOOLS = [
	...READ_TOOLS.map((name) => name.replace("get_", "update_")),
	"update_auth_domain",
];

describe("organisation response contracts", () => {
	for (const [name, schema] of FIXTURES) {
		it(`parses the documentation-derived ${name} fixture`, () => {
			const data = loadFixture(name);
			assert.ok(schema.safeParse(data).success);
			assert.equal(
				schema.safeParse({ ...data, object: "incorrect-resource" }).success,
				false,
			);
			const { object: _object, ...withoutObject } = data;
			assert.equal(schema.safeParse(withoutObject).success, false);
		});
	}
	it("rejects out-of-range and non-integer flags in responses", () => {
		const data = loadFixture("organisation-data-plane-enforcement-get");
		assert.equal(
			DataPlaneEnforcementsSchema.safeParse({ ...data, debug_log: true })
				.success,
			false,
		);
		assert.equal(
			DataPlaneEnforcementsSchema.safeParse({
				...data,
				disable_portkey_gateway: null,
			}).success,
			false,
		);
		assert.equal(
			DataPlaneEnforcementsSchema.safeParse({ ...data, cache_ttl: 30 }).success,
			false,
		);
	});
});

describe("organisation tool discovery", () => {
	it("exposes organisation as a selectable domain", () => {
		assert.ok(TOOL_DOMAIN_NAMES.includes("organisation" as never));
	});
	it("marks reads as read-only and writes as idempotent policy changes", () => {
		const tools = organisationTools();
		for (const name of READ_TOOLS) {
			assert.equal(tools(name).annotations?.readOnlyHint, true);
			assert.equal(tools(name).annotations?.destructiveHint, false);
		}
		assert.equal(tools("list_auth_domains").annotations?.readOnlyHint, true);
		for (const name of ["create_auth_domain", "verify_auth_domain"]) {
			const { annotations } = tools(name);
			assert.equal(annotations?.readOnlyHint, false);
			assert.equal(annotations?.idempotentHint, false);
		}
		assert.equal(
			tools("delete_auth_domain").annotations?.destructiveHint,
			true,
		);
		for (const name of WRITE_TOOLS) {
			const { annotations } = tools(name);
			assert.equal(annotations?.readOnlyHint, false);
			assert.equal(annotations?.destructiveHint, true);
			assert.equal(annotations?.idempotentHint, true);
		}
	});
});

describe("organisation request validation", () => {
	const parses = (tool: string, args: unknown) =>
		organisationTools()(tool).schema.safeParse(args).success;

	it("requires at least one field on partial updates", () => {
		for (const tool of [
			"update_organisation_settings",
			"update_data_plane_enforcement",
			"update_metadata_schema_enforcement",
			"update_user_api_key_enforcement",
			"update_data_plane_security_settings",
			"update_security_permissions",
			"update_organisation_auth_settings",
			"update_jwt_auth_settings",
			"update_auth_domain",
			"verify_auth_domain",
		]) {
			assert.equal(parses(tool, {}), false, tool);
		}
	});
	it("validates organisation settings fields", () => {
		assert.ok(parses("update_organisation_settings", { name: "Acme" }));
		assert.ok(
			parses("update_organisation_settings", { dashboard_gateway_url: null }),
		);
		assert.equal(
			parses("update_organisation_settings", { name: "x".repeat(101) }),
			false,
		);
		assert.equal(
			parses("update_organisation_settings", {
				dashboard_gateway_url: "not a url",
			}),
			false,
		);
		assert.equal(
			parses("update_organisation_settings", { timezone_id: 1.5 }),
			false,
		);
	});
	it("uses integer flags and a 60 second cache TTL floor for data plane policy", () => {
		assert.ok(
			parses("update_data_plane_enforcement", {
				debug_log: 1,
				cache_ttl: null,
			}),
		);
		assert.equal(
			parses("update_data_plane_enforcement", { debug_log: true }),
			false,
		);
		assert.equal(
			parses("update_data_plane_enforcement", { debug_log: 2 }),
			false,
		);
		assert.equal(
			parses("update_data_plane_enforcement", { cache_ttl: 59 }),
			false,
		);
		assert.equal(
			parses("update_data_plane_enforcement", {
				disable_portkey_gateway: null,
			}),
			false,
		);
	});
	it("requires denied_fields and only accepts documented fields for log exports", () => {
		assert.equal(parses("update_log_export_enforcement", {}), false);
		assert.ok(parses("update_log_export_enforcement", { denied_fields: [] }));
		assert.ok(parses("update_log_export_enforcement", { denied_fields: null }));
		assert.equal(
			parses("update_log_export_enforcement", { denied_fields: ["password"] }),
			false,
		);
	});
	it("accepts the documented user API key limits and rejects the rest", () => {
		const tool = "update_user_api_key_enforcement";
		assert.ok(parses(tool, { user_api_key_count: -1 }));
		assert.ok(parses(tool, { user_api_key_count: 5 }));
		assert.equal(parses(tool, { user_api_key_count: 0 }), false);
		assert.equal(parses(tool, { user_api_key_count: -2 }), false);
		assert.ok(parses(tool, { user_api_key_rotation_period: "monthly" }));
		assert.ok(parses(tool, { user_api_key_rotation_period: null }));
		assert.equal(parses(tool, { user_api_key_rotation_period: 366 }), false);
		assert.equal(parses(tool, { user_api_key_ttl: -1 }), false);
		assert.equal(parses(tool, { user_api_key_auto_create_scopes: [] }), false);
		assert.equal(
			parses(tool, { user_api_key_auto_create_scopes: ["admin.write"] }),
			false,
		);
		assert.ok(
			parses(tool, { user_api_key_auto_create_scopes: ["mcp.invoke"] }),
		);
	});
	it("validates security settings requests", () => {
		assert.ok(
			parses("update_data_plane_security_settings", {
				blockInlineConfig: true,
			}),
		);
		assert.equal(
			parses("update_data_plane_security_settings", { blockInlineConfig: 1 }),
			false,
		);
		assert.equal(
			parses("update_data_plane_security_settings", { other: true }),
			false,
		);
		const encryption = "update_encryption_settings";
		assert.ok(
			parses(encryption, {
				encryption_settings: { region: "us-east-1", key_arn: "arn:aws:kms:x" },
			}),
		);
		assert.ok(parses(encryption, { encryption_settings: null }));
		assert.equal(parses(encryption, {}), false);
		assert.equal(
			parses(encryption, { encryption_settings: { region: "us-east-1" } }),
			false,
		);
	});
	it("accepts partial permission updates and rejects unknown groups", () => {
		const tool = "update_security_permissions";
		assert.ok(parses(tool, { membersViewApiKeys: true }));
		assert.ok(parses(tool, { workspace_overrides: { logs: false } }));
		assert.equal(parses(tool, { workspace_overrides: {} }), false);
		assert.equal(
			parses(tool, { workspace_overrides: { unknown_group: true } }),
			false,
		);
		assert.equal(parses(tool, { membersViewApiKeys: null }), false);
		assert.equal(parses(tool, { notAFlag: true }), false);
	});
	it("validates auth settings requests", () => {
		const tool = "update_organisation_auth_settings";
		assert.ok(parses(tool, { is_email_enabled: true, oauth_pattern: null }));
		assert.ok(
			parses(tool, {
				sso_settings: { type: "oidc", issuer_url: "https://idp.example.com" },
			}),
		);
		assert.ok(parses(tool, { sso_settings: null }));
		assert.equal(parses(tool, { is_email_enabled: 1 }), false);
		assert.equal(parses(tool, { sso_settings: { type: "ldap" } }), false);
		assert.equal(parses(tool, { sso_settings: {}, oidc_settings: {} }), false);
		assert.equal(parses(tool, { unknown: true }), false);
	});
	it("requires jwks_url or jwks for JWT settings", () => {
		const tool = "update_jwt_auth_settings";
		assert.ok(parses(tool, { jwks_url: "https://idp.example.com/jwks.json" }));
		assert.ok(parses(tool, { jwks: { keys: [] } }));
		assert.ok(parses(tool, { jwks: null }));
		assert.equal(parses(tool, {}), false);
		assert.equal(
			parses(tool, { jwks_url: "http://idp.example.com/jwks.json" }),
			false,
		);
	});
	it("validates login domain requests", () => {
		const id = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
		assert.ok(parses("create_auth_domain", { domain: "@example.com" }));
		assert.ok(
			parses("create_auth_domain", {
				domain: "@example.com",
				allow_subdomains: 1,
			}),
		);
		assert.equal(parses("create_auth_domain", {}), false);
		assert.equal(
			parses("create_auth_domain", {
				domain: "@example.com",
				allow_subdomains: true,
			}),
			false,
		);
		assert.ok(parses("update_auth_domain", { id, is_auto_signin: true }));
		assert.equal(parses("update_auth_domain", { is_auto_signin: true }), false);
		assert.equal(
			parses("update_auth_domain", { id, is_auto_signin: 1 }),
			false,
		);
		assert.equal(
			parses("update_auth_domain", { id: "not-a-uuid", is_auto_signin: true }),
			false,
		);
		assert.ok(parses("verify_auth_domain", { id, email: "admin@example.com" }));
		assert.ok(
			parses("verify_auth_domain", { id, verification_code: "123456" }),
		);
		assert.equal(parses("verify_auth_domain", { id }), false);
		assert.equal(
			parses("verify_auth_domain", { id, email: "not-an-email" }),
			false,
		);
		assert.equal(parses("delete_auth_domain", {}), false);
	});
});

describe("organisation tool requests", () => {
	const cases = [
		{
			name: "get_organisation_settings",
			method: "GET",
			path: "/admin/organisation/settings",
			args: {},
			fixture: "organisation-settings-get",
		},
		{
			name: "update_organisation_settings",
			method: "PUT",
			path: "/admin/organisation/settings",
			args: { name: "Acme Corp", dashboard_mcp_gateway_url: null },
			body: { name: "Acme Corp", dashboard_mcp_gateway_url: null },
			fixture: "organisation-settings-get",
		},
		{
			name: "get_data_plane_enforcement",
			method: "GET",
			path: "/admin/organisation/enforcements/data-plane",
			args: {},
			fixture: "organisation-data-plane-enforcement-get",
		},
		{
			name: "update_data_plane_enforcement",
			method: "PUT",
			path: "/admin/organisation/enforcements/data-plane",
			args: { debug_log: 1, cache_ttl: 3600 },
			body: { debug_log: 1, cache_ttl: 3600 },
			fixture: "organisation-data-plane-enforcement-get",
		},
		{
			name: "get_log_export_enforcement",
			method: "GET",
			path: "/admin/organisation/enforcements/log-exports",
			args: {},
			fixture: "organisation-log-export-enforcement-get",
		},
		{
			name: "update_log_export_enforcement",
			method: "PUT",
			path: "/admin/organisation/enforcements/log-exports",
			args: { denied_fields: ["request", "response"] },
			body: { denied_fields: ["request", "response"] },
			fixture: "organisation-log-export-enforcement-get",
		},
		{
			name: "get_metadata_schema_enforcement",
			method: "GET",
			path: "/admin/organisation/enforcements/metadata-schema",
			args: {},
			fixture: "organisation-metadata-schema-enforcement-get",
		},
		{
			name: "update_metadata_schema_enforcement",
			method: "PUT",
			path: "/admin/organisation/enforcements/metadata-schema",
			args: { user_key_metadata: 1, user_key_metadata_override: 0 },
			body: { user_key_metadata: 1, user_key_metadata_override: 0 },
			fixture: "organisation-metadata-schema-enforcement-get",
		},
		{
			name: "get_user_api_key_enforcement",
			method: "GET",
			path: "/admin/organisation/enforcements/user-api-key",
			args: {},
			fixture: "organisation-user-api-key-enforcement-get",
		},
		{
			name: "update_user_api_key_enforcement",
			method: "PUT",
			path: "/admin/organisation/enforcements/user-api-key",
			args: {
				user_api_key_ttl: 86400,
				user_api_key_rotation_period: "monthly",
			},
			body: {
				user_api_key_ttl: 86400,
				user_api_key_rotation_period: "monthly",
			},
			fixture: "organisation-user-api-key-enforcement-get",
		},
		{
			name: "get_data_plane_security_settings",
			method: "GET",
			path: "/admin/organisation/security-settings/data-plane",
			args: {},
			fixture: "organisation-data-plane-security-get",
		},
		{
			name: "update_data_plane_security_settings",
			method: "PUT",
			path: "/admin/organisation/security-settings/data-plane",
			args: { blockInlineConfig: true },
			body: { blockInlineConfig: true },
			fixture: "organisation-data-plane-security-get",
		},
		{
			name: "get_encryption_settings",
			method: "GET",
			path: "/admin/organisation/security-settings/encryption",
			args: {},
			fixture: "organisation-encryption-settings-get",
		},
		{
			name: "update_encryption_settings",
			method: "PUT",
			path: "/admin/organisation/security-settings/encryption",
			args: {
				encryption_settings: {
					region: "us-east-1",
					key_arn: "arn:aws:kms:us-east-1:111122223333:key/example-key-id",
				},
			},
			body: {
				encryption_settings: {
					region: "us-east-1",
					key_arn: "arn:aws:kms:us-east-1:111122223333:key/example-key-id",
				},
			},
			fixture: "organisation-encryption-settings-get",
		},
		{
			name: "update_encryption_settings",
			method: "PUT",
			path: "/admin/organisation/security-settings/encryption",
			args: { encryption_settings: null },
			body: { encryption_settings: null },
			fixture: "organisation-encryption-settings-get",
		},
		{
			name: "get_security_permissions",
			method: "GET",
			path: "/admin/organisation/security-settings/permissions",
			args: {},
			fixture: "organisation-security-permissions-get",
		},
		{
			name: "update_security_permissions",
			method: "PUT",
			path: "/admin/organisation/security-settings/permissions",
			args: {
				membersViewApiKeys: true,
				membersWriteApiKeys: false,
				workspace_overrides: { logs: true },
			},
			body: {
				membersViewApiKeys: true,
				membersWriteApiKeys: false,
				workspace_overrides: { logs: true },
			},
			fixture: "organisation-security-permissions-get",
		},
		{
			name: "get_organisation_auth_settings",
			method: "GET",
			path: "/admin/organisation/auth-settings",
			args: {},
			fixture: "organisation-auth-settings-get",
		},
		{
			name: "update_organisation_auth_settings",
			method: "PUT",
			path: "/admin/organisation/auth-settings",
			args: {
				is_email_enabled: true,
				is_sso_enabled: false,
				sso_settings: { type: "oidc", client_secret: "s3cret" },
			},
			body: {
				is_email_enabled: true,
				is_sso_enabled: false,
				sso_settings: { type: "oidc", client_secret: "s3cret" },
			},
			// The PUT response omits sso_settings.
			response: {
				object: "organisation_auth_settings",
				is_email_enabled: 1,
				is_social_enabled: 1,
				is_sso_enabled: 0,
				disable_auto_provision_user: 0,
				oauth_pattern: null,
				session_settings: null,
			},
			fixture: "organisation-auth-settings-get",
		},
		{
			name: "get_jwt_auth_settings",
			method: "GET",
			path: "/admin/organisation/auth-settings/jwt",
			args: {},
			fixture: "organisation-jwt-settings-get",
		},
		{
			name: "update_jwt_auth_settings",
			method: "PUT",
			path: "/admin/organisation/auth-settings/jwt",
			args: { jwks_url: "https://idp.example.com/.well-known/jwks.json" },
			body: { jwks_url: "https://idp.example.com/.well-known/jwks.json" },
			fixture: "organisation-jwt-settings-get",
		},
		{
			name: "list_auth_domains",
			method: "GET",
			path: "/admin/organisation/auth-settings/domains",
			args: {},
			fixture: "organisation-auth-domains-list",
		},
		{
			name: "create_auth_domain",
			method: "POST",
			path: "/admin/organisation/auth-settings/domains",
			args: { domain: "@example.com", allow_subdomains: 0 },
			body: { domain: "@example.com", allow_subdomains: 0 },
			response: {
				object: "organisation_email_domain",
				id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
			},
			fixture: "organisation-auth-domains-list",
		},
		{
			name: "update_auth_domain",
			method: "PUT",
			path: "/admin/organisation/auth-settings/domains/7c9e6679-7425-40de-944b-e07fc1f90ae7",
			args: {
				id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
				is_auto_signin: true,
			},
			body: { is_auto_signin: true },
			response: {
				object: "organisation_email_domain",
				id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
			},
			fixture: "organisation-auth-domains-list",
		},
		{
			name: "delete_auth_domain",
			method: "DELETE",
			path: "/admin/organisation/auth-settings/domains/7c9e6679-7425-40de-944b-e07fc1f90ae7",
			args: { id: "7c9e6679-7425-40de-944b-e07fc1f90ae7" },
			response: { success: true },
			fixture: "organisation-auth-domains-list",
		},
		{
			name: "verify_auth_domain",
			method: "POST",
			path: "/admin/organisation/auth-settings/domains/7c9e6679-7425-40de-944b-e07fc1f90ae7/verify",
			args: {
				id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
				email: "admin@example.com",
			},
			body: { email: "admin@example.com" },
			response: { success: true },
			fixture: "organisation-auth-domains-list",
		},
	] as const;

	for (const scenario of cases) {
		it(`${scenario.name} sends ${scenario.method} ${scenario.path} on the v2 base`, async () => {
			const { schema, call } = organisationTools()(scenario.name);
			const response: Record<string, unknown> =
				"response" in scenario
					? { ...scenario.response }
					: loadFixture(scenario.fixture);
			const originalFetch = globalThis.fetch;
			const requests: Array<{ url: URL; init?: RequestInit }> = [];
			globalThis.fetch = async (url, init) => {
				requests.push({ url: new URL(String(url)), init });
				return new Response(JSON.stringify(response), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			};
			try {
				const result = parseToolResult(
					await call(schema.parse(scenario.args) as never),
				);
				assert.equal(result.ok, true);
				assert.deepEqual(result.data, response);
				assert.equal(requests.length, 1);
				const { url, init } = requests[0];
				assert.equal(url.pathname, `/v2${scenario.path}`);
				assert.equal(init?.method, scenario.method);
				assert.equal(
					new Headers(init?.headers).get("x-portkey-api-key"),
					"organisation-test-key",
				);
				if ("body" in scenario)
					assert.deepEqual(JSON.parse(String(init?.body)), scenario.body);
				else assert.equal(init?.body, undefined);
			} finally {
				globalThis.fetch = originalFetch;
			}
		});
	}

	it("surfaces the AdminOrganisationError message and code", async () => {
		const { schema, call } = organisationTools()(
			"update_data_plane_enforcement",
		);
		const originalFetch = globalThis.fetch;
		globalThis.fetch = async () =>
			new Response(
				JSON.stringify({
					success: false,
					data: {
						message: "cache_ttl exceeds the plan maximum",
						errorCode: "AB01",
					},
				}),
				{ status: 400, headers: { "content-type": "application/json" } },
			);
		try {
			const result = await call(schema.parse({ cache_ttl: 999999 }) as never);
			assert.equal((result as { isError?: boolean }).isError, true);
			assert.match(
				JSON.stringify(result),
				/cache_ttl exceeds the plan maximum/,
			);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("rejects a response that violates the published schema", async () => {
		const { schema, call } = organisationTools()("get_data_plane_enforcement");
		const originalFetch = globalThis.fetch;
		globalThis.fetch = async () =>
			new Response(
				JSON.stringify({
					object: "organisation_data_plane_enforcements",
					cache_ttl: null,
					debug_log: true,
					disable_portkey_gateway: 0,
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		try {
			const result = await call(schema.parse({}) as never);
			assert.equal((result as { isError?: boolean }).isError, true);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
