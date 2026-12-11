import type { z } from "zod";
import {
	DataPlaneEnforcementsSchema,
	LogExportEnforcementsSchema,
	MetadataSchemaEnforcementsSchema,
	OrganisationSettingsSchema,
	type UpdateDataPlaneEnforcementsRequestSchema,
	type UpdateLogExportEnforcementsRequestSchema,
	type UpdateMetadataSchemaEnforcementsRequestSchema,
	type UpdateOrganisationSettingsRequestSchema,
	type UpdateUserApiKeyEnforcementsRequestSchema,
	UserApiKeyEnforcementsSchema,
} from "../schemas/contracts/organisation.contract.js";
import { BaseService } from "./base.service.js";

const SETTINGS_PATH = "/admin/organisation/settings";
const ENFORCEMENTS_PATH = "/admin/organisation/enforcements";

export class OrganisationService extends BaseService {
	async getOrganisationSettings(): Promise<
		z.infer<typeof OrganisationSettingsSchema>
	> {
		return OrganisationSettingsSchema.parse(await this.get(SETTINGS_PATH));
	}
	async updateOrganisationSettings(
		data: z.infer<typeof UpdateOrganisationSettingsRequestSchema>,
	): Promise<z.infer<typeof OrganisationSettingsSchema>> {
		return OrganisationSettingsSchema.parse(
			await this.put(SETTINGS_PATH, data),
		);
	}

	async getDataPlaneEnforcement(): Promise<
		z.infer<typeof DataPlaneEnforcementsSchema>
	> {
		return DataPlaneEnforcementsSchema.parse(
			await this.get(`${ENFORCEMENTS_PATH}/data-plane`),
		);
	}
	async updateDataPlaneEnforcement(
		data: z.infer<typeof UpdateDataPlaneEnforcementsRequestSchema>,
	): Promise<z.infer<typeof DataPlaneEnforcementsSchema>> {
		return DataPlaneEnforcementsSchema.parse(
			await this.put(`${ENFORCEMENTS_PATH}/data-plane`, data),
		);
	}

	async getLogExportEnforcement(): Promise<
		z.infer<typeof LogExportEnforcementsSchema>
	> {
		return LogExportEnforcementsSchema.parse(
			await this.get(`${ENFORCEMENTS_PATH}/log-exports`),
		);
	}
	async updateLogExportEnforcement(
		data: z.infer<typeof UpdateLogExportEnforcementsRequestSchema>,
	): Promise<z.infer<typeof LogExportEnforcementsSchema>> {
		return LogExportEnforcementsSchema.parse(
			await this.put(`${ENFORCEMENTS_PATH}/log-exports`, data),
		);
	}

	async getMetadataSchemaEnforcement(): Promise<
		z.infer<typeof MetadataSchemaEnforcementsSchema>
	> {
		return MetadataSchemaEnforcementsSchema.parse(
			await this.get(`${ENFORCEMENTS_PATH}/metadata-schema`),
		);
	}
	async updateMetadataSchemaEnforcement(
		data: z.infer<typeof UpdateMetadataSchemaEnforcementsRequestSchema>,
	): Promise<z.infer<typeof MetadataSchemaEnforcementsSchema>> {
		return MetadataSchemaEnforcementsSchema.parse(
			await this.put(`${ENFORCEMENTS_PATH}/metadata-schema`, data),
		);
	}

	async getUserApiKeyEnforcement(): Promise<
		z.infer<typeof UserApiKeyEnforcementsSchema>
	> {
		return UserApiKeyEnforcementsSchema.parse(
			await this.get(`${ENFORCEMENTS_PATH}/user-api-key`),
		);
	}
	async updateUserApiKeyEnforcement(
		data: z.infer<typeof UpdateUserApiKeyEnforcementsRequestSchema>,
	): Promise<z.infer<typeof UserApiKeyEnforcementsSchema>> {
		return UserApiKeyEnforcementsSchema.parse(
			await this.put(`${ENFORCEMENTS_PATH}/user-api-key`, data),
		);
	}
}
