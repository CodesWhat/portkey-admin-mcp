import type { z } from "zod";
import {
	type CreateAuthDomainRequestSchema,
	CreateAuthDomainResponseSchema,
	type CreateScimGroupMappingRequestSchema,
	DataPlaneEnforcementsSchema,
	DataPlaneSecuritySettingsSchema,
	EncryptionSettingsSchema,
	JWK_PRIVATE_MEMBERS,
	JwtAuthSettingsSchema,
	ListAuthDomainsResponseSchema,
	type ListScimGroupMappingsRequestSchema,
	ListScimGroupMappingsResponseSchema,
	LogExportEnforcementsSchema,
	MetadataSchemaEnforcementsSchema,
	OrganisationAuthSettingsSchema,
	OrganisationAuthSettingsUpdateResponseSchema,
	OrganisationSettingsSchema,
	ScimGroupMappingSchema,
	ScimSettingsSchema,
	SecurityPermissionsSchema,
	type UpdateAuthDomainRequestSchema,
	type UpdateDataPlaneEnforcementsRequestSchema,
	type UpdateDataPlaneSecuritySettingsRequestSchema,
	type UpdateEncryptionSettingsRequestSchema,
	type UpdateJwtAuthSettingsRequestSchema,
	type UpdateLogExportEnforcementsRequestSchema,
	type UpdateMetadataSchemaEnforcementsRequestSchema,
	type UpdateOrganisationAuthSettingsRequestSchema,
	type UpdateOrganisationSettingsRequestSchema,
	type UpdateScimSettingsRequestSchema,
	type UpdateSecurityPermissionsRequestSchema,
	type UpdateUserApiKeyEnforcementsRequestSchema,
	UserApiKeyEnforcementsSchema,
	type VerifyAuthDomainRequestSchema,
} from "../schemas/contracts/organisation.contract.js";
import { BaseService, isNoContent } from "./base.service.js";

const SETTINGS_PATH = "/admin/organisation/settings";
const ENFORCEMENTS_PATH = "/admin/organisation/enforcements";
const SECURITY_PATH = "/admin/organisation/security-settings";
const AUTH_PATH = "/admin/organisation/auth-settings";

/**
 * What an auth settings write must keep out of errors. The private members of
 * the SSO client key set are listed under `secret` because their names don't
 * say they are one.
 */
export function organisationAuthSecrets(
	data: z.infer<typeof UpdateOrganisationAuthSettingsRequestSchema>,
): unknown {
	const keys = (data.sso_settings ?? data.oidc_settings)?.jwks?.keys;
	const secret = (Array.isArray(keys) ? keys : []).flatMap((key) =>
		JWK_PRIVATE_MEMBERS.map(
			(member) => (key as Record<string, unknown> | null)?.[member],
		),
	);
	return { sent: data, secret };
}

export class OrganisationService extends BaseService {
	async getOrganisationSettings(): Promise<
		z.infer<typeof OrganisationSettingsSchema>
	> {
		return OrganisationSettingsSchema.parse(await this.getV2(SETTINGS_PATH));
	}
	async updateOrganisationSettings(
		data: z.infer<typeof UpdateOrganisationSettingsRequestSchema>,
	): Promise<z.infer<typeof OrganisationSettingsSchema>> {
		return OrganisationSettingsSchema.parse(
			await this.putV2(SETTINGS_PATH, data, data),
		);
	}

	async getDataPlaneEnforcement(): Promise<
		z.infer<typeof DataPlaneEnforcementsSchema>
	> {
		return DataPlaneEnforcementsSchema.parse(
			await this.getV2(`${ENFORCEMENTS_PATH}/data-plane`),
		);
	}
	async updateDataPlaneEnforcement(
		data: z.infer<typeof UpdateDataPlaneEnforcementsRequestSchema>,
	): Promise<z.infer<typeof DataPlaneEnforcementsSchema>> {
		return DataPlaneEnforcementsSchema.parse(
			await this.putV2(`${ENFORCEMENTS_PATH}/data-plane`, data),
		);
	}

	async getLogExportEnforcement(): Promise<
		z.infer<typeof LogExportEnforcementsSchema>
	> {
		return LogExportEnforcementsSchema.parse(
			await this.getV2(`${ENFORCEMENTS_PATH}/log-exports`),
		);
	}
	async updateLogExportEnforcement(
		data: z.infer<typeof UpdateLogExportEnforcementsRequestSchema>,
	): Promise<z.infer<typeof LogExportEnforcementsSchema>> {
		return LogExportEnforcementsSchema.parse(
			await this.putV2(`${ENFORCEMENTS_PATH}/log-exports`, data),
		);
	}

	async getMetadataSchemaEnforcement(): Promise<
		z.infer<typeof MetadataSchemaEnforcementsSchema>
	> {
		return MetadataSchemaEnforcementsSchema.parse(
			await this.getV2(`${ENFORCEMENTS_PATH}/metadata-schema`),
		);
	}
	async updateMetadataSchemaEnforcement(
		data: z.infer<typeof UpdateMetadataSchemaEnforcementsRequestSchema>,
	): Promise<z.infer<typeof MetadataSchemaEnforcementsSchema>> {
		return MetadataSchemaEnforcementsSchema.parse(
			await this.putV2(`${ENFORCEMENTS_PATH}/metadata-schema`, data),
		);
	}

	async getUserApiKeyEnforcement(): Promise<
		z.infer<typeof UserApiKeyEnforcementsSchema>
	> {
		return UserApiKeyEnforcementsSchema.parse(
			await this.getV2(`${ENFORCEMENTS_PATH}/user-api-key`),
		);
	}
	async updateUserApiKeyEnforcement(
		data: z.infer<typeof UpdateUserApiKeyEnforcementsRequestSchema>,
	): Promise<z.infer<typeof UserApiKeyEnforcementsSchema>> {
		return UserApiKeyEnforcementsSchema.parse(
			await this.putV2(`${ENFORCEMENTS_PATH}/user-api-key`, data),
		);
	}

	async getDataPlaneSecuritySettings(): Promise<
		z.infer<typeof DataPlaneSecuritySettingsSchema>
	> {
		return DataPlaneSecuritySettingsSchema.parse(
			await this.getV2(`${SECURITY_PATH}/data-plane`),
		);
	}
	async updateDataPlaneSecuritySettings(
		data: z.infer<typeof UpdateDataPlaneSecuritySettingsRequestSchema>,
	): Promise<z.infer<typeof DataPlaneSecuritySettingsSchema>> {
		return DataPlaneSecuritySettingsSchema.parse(
			await this.putV2(`${SECURITY_PATH}/data-plane`, data),
		);
	}

	async getEncryptionSettings(): Promise<
		z.infer<typeof EncryptionSettingsSchema>
	> {
		return EncryptionSettingsSchema.parse(
			await this.getV2(`${SECURITY_PATH}/encryption`),
		);
	}
	async updateEncryptionSettings(
		data: z.infer<typeof UpdateEncryptionSettingsRequestSchema>,
	): Promise<z.infer<typeof EncryptionSettingsSchema>> {
		return EncryptionSettingsSchema.parse(
			await this.putV2(`${SECURITY_PATH}/encryption`, data),
		);
	}

	async getSecurityPermissions(): Promise<
		z.infer<typeof SecurityPermissionsSchema>
	> {
		return SecurityPermissionsSchema.parse(
			await this.getV2(`${SECURITY_PATH}/permissions`),
		);
	}
	async updateSecurityPermissions(
		data: z.infer<typeof UpdateSecurityPermissionsRequestSchema>,
	): Promise<z.infer<typeof SecurityPermissionsSchema>> {
		return SecurityPermissionsSchema.parse(
			await this.putV2(`${SECURITY_PATH}/permissions`, data),
		);
	}

	async getOrganisationAuthSettings(): Promise<
		z.infer<typeof OrganisationAuthSettingsSchema>
	> {
		return OrganisationAuthSettingsSchema.parse(await this.getV2(AUTH_PATH));
	}
	async updateOrganisationAuthSettings(
		data: z.infer<typeof UpdateOrganisationAuthSettingsRequestSchema>,
	): Promise<z.infer<typeof OrganisationAuthSettingsUpdateResponseSchema>> {
		return OrganisationAuthSettingsUpdateResponseSchema.parse(
			await this.putV2(AUTH_PATH, data, organisationAuthSecrets(data)),
		);
	}

	async getJwtAuthSettings(): Promise<z.infer<typeof JwtAuthSettingsSchema>> {
		return JwtAuthSettingsSchema.parse(await this.getV2(`${AUTH_PATH}/jwt`));
	}
	async updateJwtAuthSettings(
		data: z.infer<typeof UpdateJwtAuthSettingsRequestSchema>,
	): Promise<z.infer<typeof JwtAuthSettingsSchema>> {
		return JwtAuthSettingsSchema.parse(
			await this.putV2(`${AUTH_PATH}/jwt`, data, data),
		);
	}

	async listAuthDomains(): Promise<
		z.infer<typeof ListAuthDomainsResponseSchema>
	> {
		return ListAuthDomainsResponseSchema.parse(
			await this.getV2(`${AUTH_PATH}/domains`),
		);
	}
	async createAuthDomain(
		data: z.infer<typeof CreateAuthDomainRequestSchema>,
	): Promise<z.infer<typeof CreateAuthDomainResponseSchema>> {
		return CreateAuthDomainResponseSchema.parse(
			await this.postV2(`${AUTH_PATH}/domains`, data),
		);
	}
	async updateAuthDomain(
		id: string,
		data: z.infer<typeof UpdateAuthDomainRequestSchema>,
	): Promise<Record<string, unknown>> {
		return this.putV2(
			`${AUTH_PATH}/domains/${this.encodePathSegment(id)}`,
			data,
		);
	}
	async deleteAuthDomain(id: string): Promise<Record<string, unknown>> {
		const result = await this.deleteV2<Record<string, unknown>>(
			`${AUTH_PATH}/domains/${this.encodePathSegment(id)}`,
		);
		return isNoContent(result) ? {} : result;
	}
	async verifyAuthDomain(
		id: string,
		data: z.infer<typeof VerifyAuthDomainRequestSchema>,
	): Promise<Record<string, unknown>> {
		return this.postV2(
			`${AUTH_PATH}/domains/${this.encodePathSegment(id)}/verify`,
			data,
		);
	}

	async getScimSettings(): Promise<z.infer<typeof ScimSettingsSchema>> {
		return ScimSettingsSchema.parse(await this.getV2(`${AUTH_PATH}/scim`));
	}
	async updateScimSettings(
		data: z.infer<typeof UpdateScimSettingsRequestSchema>,
	): Promise<z.infer<typeof ScimSettingsSchema>> {
		return ScimSettingsSchema.parse(
			await this.putV2(`${AUTH_PATH}/scim`, data),
		);
	}

	async listScimGroupMappings(
		params?: z.infer<typeof ListScimGroupMappingsRequestSchema>,
	): Promise<z.infer<typeof ListScimGroupMappingsResponseSchema>> {
		return ListScimGroupMappingsResponseSchema.parse(
			await this.getV2(`${AUTH_PATH}/scim/mappings`, params),
		);
	}
	async createScimGroupMapping(
		data: z.infer<typeof CreateScimGroupMappingRequestSchema>,
	): Promise<z.infer<typeof ScimGroupMappingSchema>> {
		return ScimGroupMappingSchema.parse(
			await this.postV2(`${AUTH_PATH}/scim/mappings`, data),
		);
	}
	async updateScimGroupMapping(
		id: string,
		data: { role: z.infer<typeof ScimGroupMappingSchema>["role"] },
	): Promise<z.infer<typeof ScimGroupMappingSchema>> {
		return ScimGroupMappingSchema.parse(
			await this.putV2(
				`${AUTH_PATH}/scim/mappings/${this.encodePathSegment(id)}`,
				data,
			),
		);
	}
	async deleteScimGroupMapping(id: string): Promise<Record<string, unknown>> {
		const result = await this.deleteV2<Record<string, unknown>>(
			`${AUTH_PATH}/scim/mappings/${this.encodePathSegment(id)}`,
		);
		return isNoContent(result) ? {} : result;
	}
}
