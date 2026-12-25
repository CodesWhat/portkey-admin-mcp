import { BaseService, isNoContent } from "./base.service.js";

// Types
export interface Config {
	id: string;
	name: string;
	slug: string;
	organisation_id: string;
	workspace_id: string;
	is_default: number;
	status: string;
	owner_id: string;
	updated_by: string;
	created_at: string;
	last_updated_at: string;
}

export interface ListConfigsResponse {
	object: "list";
	total: number;
	data: Config[];
}

type StatusCodes = Array<number | string> | null;

// A config and each of its targets share one schema. Portkey also stores fields
// that aren't listed here, such as provider-specific ones, and can store null or
// string status codes.
export interface ConfigDetails {
	auto_caching?: boolean;
	strategy?: {
		mode?: string;
		on_status_codes?: StatusCodes;
		conditions?: unknown[];
		default?: string;
	} | null;
	provider?: string | null;
	api_key?: string | null;
	virtual_key?: string | null;
	cache?: {
		mode?: string;
		max_age?: number;
	} | null;
	retry?: {
		attempts?: number;
		on_status_codes?: StatusCodes;
		use_retry_after_headers?: boolean;
	} | null;
	weight?: number | null;
	on_status_codes?: StatusCodes;
	targets?: ConfigTarget[] | null;
	request_timeout?: number | null;
	custom_host?: string | null;
	forward_headers?: string[] | null;
	passthrough?: boolean | null;
	override_params?: Record<string, unknown> | null;
	default_params?: Record<string, unknown> | null;
	drop_params?: string[] | null;
	[key: string]: unknown;
}

export type ConfigTarget = ConfigDetails;

export interface GetConfigResponse {
	id: string;
	name: string;
	workspace_id: string;
	slug: string;
	organisation_id: string;
	is_default: number;
	status: string;
	owner_id: string;
	updated_by: string;
	created_at: string;
	last_updated_at: string;
	config: ConfigDetails;
	format: string;
	type: string;
	version_id: string;
	object: "config";
}

interface RawGetConfigResponse {
	id: string;
	name: string;
	workspace_id: string;
	slug: string;
	organisation_id: string;
	is_default: number;
	status: string;
	owner_id: string;
	updated_by: string;
	created_at: string;
	last_updated_at: string;
	config: string | ConfigDetails | null;
	format: string;
	type: string;
	version_id: string;
	object: "config";
}

// Phase 1 types
export interface CreateConfigRequest {
	name: string;
	config: ConfigDetails;
	workspace_id?: string;
}

export interface CreateConfigApiResponse {
	success?: boolean;
	data?: {
		id?: string;
		version_id?: string;
	};
	id?: string;
	version_id?: string;
}

export interface CreateConfigResponse {
	id?: string;
	version_id?: string;
	note?: string;
}

export interface UpdateConfigRequest {
	name?: string;
	config?: Partial<ConfigDetails>;
	status?: string;
}

export interface ConfigVersion {
	version_id: string;
	config: ConfigDetails;
	created_at: string;
	updated_by?: string;
}

interface RawConfigVersion extends Omit<ConfigVersion, "config"> {
	config: string;
}

export interface ConfigVersionsResponse {
	object: "list";
	total: number;
	data: ConfigVersion[];
}

interface RawConfigVersionsResponse
	extends Omit<ConfigVersionsResponse, "data"> {
	data: RawConfigVersion[];
}

export interface UpdateConfigResponse {
	success: boolean;
	version_id?: string;
	note?: string;
}

export interface ListConfigsParams {
	page_size?: number;
	current_page?: number;
}

export const CONFIG_NOT_JSON_MESSAGE =
	"Portkey returned a config that is not valid JSON";
export const CONFIG_NOT_OBJECT_MESSAGE =
	"Portkey returned a config that is not a JSON object";

// A config can hold provider credentials. Newer V8 JSON.parse errors quote a
// slice of the input, so a parse failure is replaced by a fixed message and
// the original error is neither echoed nor kept as `cause`.
export function parseConfigValue(
	value: string | ConfigDetails | null | undefined,
): ConfigDetails {
	if (typeof value === "string") {
		let parsed: unknown;
		try {
			parsed = JSON.parse(value || "{}");
		} catch {
			throw new Error(CONFIG_NOT_JSON_MESSAGE);
		}
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			Array.isArray(parsed)
		) {
			throw new Error(CONFIG_NOT_OBJECT_MESSAGE);
		}
		return parsed as ConfigDetails;
	}
	return value ?? ({} as ConfigDetails);
}

export class ConfigsService extends BaseService {
	private parseConfigResponse(
		response: RawGetConfigResponse,
	): GetConfigResponse {
		return {
			...response,
			config: parseConfigValue(response.config),
		};
	}

	async listConfigs(params?: ListConfigsParams): Promise<ListConfigsResponse> {
		return this.get<ListConfigsResponse>("/configs", {
			page_size: params?.page_size,
			current_page: params?.current_page,
		});
	}

	async getConfig(slug: string): Promise<GetConfigResponse> {
		const response = await this.get<RawGetConfigResponse>(
			`/configs/${this.encodePathSegment(slug)}`,
		);
		return this.parseConfigResponse(response);
	}

	// Phase 1: Config CRUD
	async createConfig(
		data: CreateConfigRequest,
		sentSecrets?: unknown,
	): Promise<CreateConfigResponse> {
		const response = await this.post<CreateConfigApiResponse | undefined>(
			"/configs",
			data,
			sentSecrets,
		);
		const id = response?.data?.id ?? response?.id;
		const versionId = response?.data?.version_id ?? response?.version_id;
		return {
			id,
			version_id: versionId,
			...(id === undefined || versionId === undefined
				? {
						note: "The config was created, but Portkey's response did not include both id and version_id. Use list_configs to look it up.",
					}
				: {}),
		};
	}

	async updateConfig(
		slug: string,
		data: UpdateConfigRequest,
		sentSecrets?: unknown,
	): Promise<UpdateConfigResponse> {
		const response = await this.put<CreateConfigApiResponse | undefined>(
			`/configs/${this.encodePathSegment(slug)}`,
			data,
			undefined,
			sentSecrets,
		);
		const versionId = response?.data?.version_id ?? response?.version_id;
		return {
			success: response?.success ?? true,
			version_id: versionId,
			...(versionId === undefined
				? {
						note: "The config was updated, but Portkey's response did not include a version_id. Use list_config_versions to find it.",
					}
				: {}),
		};
	}

	async deleteConfig(slug: string): Promise<{ success: boolean }> {
		const result = await this.delete<{ success: boolean }>(
			`/configs/${this.encodePathSegment(slug)}`,
		);
		return isNoContent(result) ? { success: true } : result;
	}

	async listConfigVersions(slug: string): Promise<ConfigVersionsResponse> {
		const response = await this.get<RawConfigVersionsResponse>(
			`/configs/${this.encodePathSegment(slug)}/versions`,
		);
		return {
			...response,
			data: response.data.map((version) => ({
				...version,
				config: parseConfigValue(version.config),
			})),
		};
	}
}
