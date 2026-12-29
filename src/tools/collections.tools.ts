import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CurrentPageSchema, PageSizeSchema } from "../lib/schemas.js";
import type { PortkeyService } from "../services/index.js";
import { jsonResult } from "./utils.js";

const COLLECTIONS_TOOL_SCHEMAS = {
	listCollections: {
		workspace_id: z.string().optional().describe("Filter by workspace ID"),
		search: z.string().optional().describe("Search collections by name"),
		current_page: CurrentPageSchema,
		page_size: PageSizeSchema,
	},
	createCollection: {
		name: z
			.string()
			.describe(
				"Collection name (e.g., 'sample-app', 'docs-bot', 'search-assistant')",
			),
		workspace_id: z
			.string()
			.optional()
			.describe("Workspace ID to create collection in"),
		parent_collection_id: z
			.string()
			.optional()
			.describe(
				"ID or slug of the parent collection to nest under; omit for a top-level collection",
			),
	},
	getCollection: {
		collection_id: z.string().describe("Collection ID or slug to retrieve"),
	},
	updateCollection: {
		collection_id: z.string().describe("Collection ID to update"),
		name: z.string().optional().describe("New name for the collection"),
		description: z
			.string()
			.optional()
			.describe("New description for the collection"),
	},
	deleteCollection: {
		collection_id: z.string().describe("Collection ID to delete"),
	},
} as const;

export function registerCollectionsTools(
	server: McpServer,
	service: PortkeyService,
): void {
	// List collections tool
	server.registerTool(
		"list_collections",
		{
			description:
				"List prompt collections in the workspace, optionally filtering by name or workspace. Returns ids, names, slugs, parent collection ids, default flag, status, child and prompt counts, and timestamps so you can choose a collection_id before create_prompt, get_collection, or list_prompts.",
			inputSchema: COLLECTIONS_TOOL_SCHEMAS.listCollections,
		},
		async (params) => {
			const effectiveParams =
				params.page_size !== undefined && params.current_page === undefined
					? { ...params, current_page: 0 }
					: params;
			const collections =
				await service.collections.listCollections(effectiveParams);
			return jsonResult({
				total: collections.total,
				collections: collections.data.map((collection) => ({
					id: collection.id,
					name: collection.name,
					slug: collection.slug,
					workspace_id: collection.workspace_id,
					parent_collection_id: collection.parent_collection_id,
					is_default: collection.is_default,
					status: collection.status,
					collection_details: collection.collection_details,
					created_at: collection.created_at,
					last_updated_at: collection.last_updated_at,
				})),
			});
		},
	);

	// Create collection tool
	server.registerTool(
		"create_collection",
		{
			description:
				"Create a new prompt collection for organizing prompts by app. Use this when you need a new namespace before create_prompt; set parent_collection_id to nest it under an existing collection. Returns the collection id and slug, and does not move any prompts.",
			inputSchema: COLLECTIONS_TOOL_SCHEMAS.createCollection,
		},
		async (params) => {
			const result = await service.collections.createCollection(params);
			return jsonResult({
				message: `Successfully created collection "${params.name}"`,
				id: result.id,
				slug: result.slug,
			});
		},
	);

	// Get collection tool
	server.registerTool(
		"get_collection",
		{
			description:
				"Fetch one collection by id or slug and return its name, slug, workspace, parent collection id, default flag, status, child collections with prompt counts, and timestamps. Use list_collections when browsing and get_collection when you already know the target.",
			inputSchema: COLLECTIONS_TOOL_SCHEMAS.getCollection,
		},
		async (params) => {
			const collection = await service.collections.getCollection(
				params.collection_id,
			);
			return jsonResult({
				id: collection.id,
				name: collection.name,
				slug: collection.slug,
				workspace_id: collection.workspace_id,
				parent_collection_id: collection.parent_collection_id,
				is_default: collection.is_default,
				status: collection.status,
				child_collections: collection.child_collections,
				created_at: collection.created_at,
				last_updated_at: collection.last_updated_at,
			});
		},
	);

	// Update collection tool
	server.registerTool(
		"update_collection",
		{
			description:
				"Update a collection's name or description only. This does not move prompts or change membership, so use it for metadata changes rather than reorganization.",
			inputSchema: COLLECTIONS_TOOL_SCHEMAS.updateCollection,
		},
		async (params) => {
			await service.collections.updateCollection(params.collection_id, {
				name: params.name,
				description: params.description,
			});
			return jsonResult({
				message: `Successfully updated collection "${params.collection_id}"`,
				success: true,
			});
		},
	);

	// Phase 1: Delete collection tool
	server.registerTool(
		"delete_collection",
		{
			description:
				"Delete a prompt collection by ID. This cannot be undone; prompts stay in the workspace but lose their collection grouping, so reassign them first if organization matters.",
			inputSchema: COLLECTIONS_TOOL_SCHEMAS.deleteCollection,
		},
		async (params) => {
			const result = await service.collections.deleteCollection(
				params.collection_id,
			);
			return jsonResult({
				message: `Successfully deleted collection "${params.collection_id}"`,
				success: result.success,
			});
		},
	);
}
