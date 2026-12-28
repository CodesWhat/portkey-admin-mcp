import { BaseService, isNoContent } from "./base.service.js";

// Types
export interface Collection {
	id: string;
	name: string;
	slug: string;
	workspace_id: string;
	created_at: string;
	last_updated_at: string;
	description?: string;
	parent_collection_id?: string | null;
	child_collections?: ChildCollection[];
	is_default?: boolean;
	status?: "active" | "archived";
	/** List responses only. */
	collection_details?: CollectionDetails;
	object: "collection";
}

export interface CollectionDetails {
	child_collections_count: number;
	prompts_count: number;
	child_collections_last_updated_at: string | null;
	prompts_last_updated_at: string | null;
}

export interface ChildCollection {
	id: string;
	name: string;
	last_updated_at: string;
	collection_details: CollectionDetails;
}

export interface ListCollectionsParams {
	workspace_id?: string;
	current_page?: number;
	page_size?: number;
	search?: string;
}

export interface ListCollectionsResponse {
	data: Collection[];
	total: number;
	object: "list";
}

export interface CreateCollectionRequest {
	name: string;
	workspace_id?: string;
	parent_collection_id?: string;
}

export interface CreateCollectionResponse {
	id: string;
	slug: string;
	object: "collection";
}

// Phase 1 types
export interface UpdateCollectionRequest {
	name?: string;
	description?: string;
}

export class CollectionsService extends BaseService {
	async listCollections(
		params?: ListCollectionsParams,
	): Promise<ListCollectionsResponse> {
		return this.get<ListCollectionsResponse>("/collections", {
			workspace_id: params?.workspace_id,
			current_page: params?.current_page,
			page_size: params?.page_size,
			search: params?.search,
		});
	}

	async createCollection(
		data: CreateCollectionRequest,
	): Promise<CreateCollectionResponse> {
		return this.post<CreateCollectionResponse>("/collections", data);
	}

	async getCollection(collectionId: string): Promise<Collection> {
		return this.get<Collection>(
			`/collections/${this.encodePathSegment(collectionId)}`,
		);
	}

	// Phase 1: Collection CRUD
	async updateCollection(
		collectionId: string,
		data: UpdateCollectionRequest,
	): Promise<Record<string, never>> {
		return this.put<Record<string, never>>(
			`/collections/${this.encodePathSegment(collectionId)}`,
			data,
		);
	}

	async deleteCollection(collectionId: string): Promise<{ success: boolean }> {
		const result = await this.delete<{ success: boolean }>(
			`/collections/${this.encodePathSegment(collectionId)}`,
		);
		return isNoContent(result) ? { success: true } : result;
	}
}
