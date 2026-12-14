/**
 * Behavioral unit tests for the 5 untested tools in src/tools/users.tools.ts:
 * invite_user, update_user, get_user_invite, delete_user_invite,
 * resend_user_invite. The generic schema/annotation sweeps never invoke
 * these callbacks, so payload assembly and response curation were
 * previously unverified. Follows the stub-service pattern from
 * tests/tools-platform.test.ts and tests/tools-catalog.test.ts.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { registerUsersTools } from "../src/tools/users.tools.js";
import {
	parseToolResult,
	registerToolCallbacks,
} from "./helpers/tool-registry.js";

describe("user and invitation list filters", () => {
	it("forwards current role, email, status, and zero-based pagination", async () => {
		const calls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						listUsers: async (params: unknown) => {
							calls.push(["users", params]);
							return { total: 0, data: [] };
						},
						listUserInvites: async (params: unknown) => {
							calls.push(["invites", params]);
							return { total: 0, data: [] };
						},
					},
				} as never,
			);
		});

		await callbacks.get("list_all_users")?.({
			current_page: 0,
			page_size: 50,
			role: "owner",
			email: "ada@example.com",
		});
		await callbacks.get("list_user_invites")?.({
			current_page: 0,
			page_size: 50,
			role: "member",
			email: "grace@example.com",
			status: "pending",
		});

		assert.deepEqual(calls, [
			[
				"users",
				{
					current_page: 0,
					page_size: 50,
					role: "owner",
					email: "ada@example.com",
				},
			],
			[
				"invites",
				{
					current_page: 0,
					page_size: 50,
					role: "member",
					email: "grace@example.com",
					status: "pending",
				},
			],
		]);
	});
});

// ---------------------------------------------------------------------------
// invite_user
// ---------------------------------------------------------------------------

describe("invite_user", () => {
	it("forwards the full invite payload unmodified to the service", async () => {
		let capturedPayload: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						inviteUser: async (payload: unknown) => {
							capturedPayload = payload;
							return {
								id: "invite_1",
								invite_link: "https://app.portkey.ai/invite/abc123",
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("invite_user");
		assert.ok(cb, "invite_user should be registered");

		const inputPayload = {
			email: "new.user@example.com",
			role: "member" as const,
			first_name: "Ada",
			last_name: "Lovelace",
			workspaces: [{ id: "ws_1", role: "member" as const }],
			workspace_api_key_details: {
				name: "onboarding-key",
				scopes: ["logs.read"],
			},
		};

		const result = (await cb(inputPayload)) as {
			content: Array<{ text: string }>;
		};

		assert.deepEqual(capturedPayload, inputPayload);

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			message?: string;
			invite_id?: string;
			invite_link?: string;
		};
		assert.equal(payload.invite_id, "invite_1");
		assert.equal(payload.invite_link, "https://app.portkey.ai/invite/abc123");
		assert.match(payload.message ?? "", /new\.user@example\.com/);
		assert.match(payload.message ?? "", /member/);
	});
});

// ---------------------------------------------------------------------------
// update_user
// ---------------------------------------------------------------------------

describe("update_user", () => {
	it("splits user_id out of the payload and returns the formatted user", async () => {
		let capturedUserId: string | undefined;
		let capturedUpdateData: unknown;
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						updateUser: async (userId: string, updateData: unknown) => {
							capturedUserId = userId;
							capturedUpdateData = updateData;
							return {
								object: "user",
								id: "user_1",
								first_name: "Grace",
								last_name: "Hopper",
								role: "admin",
								email: "grace@example.com",
								created_at: "2026-01-01T00:00:00.000Z",
								last_updated_at: "2026-01-03T00:00:00.000Z",
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("update_user");
		assert.ok(cb, "update_user should be registered");

		const result = (await cb({
			user_id: "user_1",
			first_name: "Grace",
			last_name: "Hopper",
			role: "admin",
		})) as { content: Array<{ text: string }> };

		assert.equal(capturedUserId, "user_1");
		assert.deepEqual(capturedUpdateData, {
			first_name: "Grace",
			last_name: "Hopper",
			role: "admin",
		});
		// user_id must not leak into the update body sent to the service
		assert.equal(
			(capturedUpdateData as Record<string, unknown>).user_id,
			undefined,
		);

		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			message?: string;
			user?: Record<string, unknown>;
		};
		assert.equal(payload.message, "Successfully updated user");
		// raw envelope field must not leak through formatUser
		assert.equal(payload.user?.object, undefined);
		assert.deepEqual(payload.user, {
			id: "user_1",
			name: "Grace Hopper",
			email: "grace@example.com",
			role: "admin",
			created_at: "2026-01-01T00:00:00.000Z",
			last_updated_at: "2026-01-03T00:00:00.000Z",
		});
	});
});

// ---------------------------------------------------------------------------
// get_user_invite
// ---------------------------------------------------------------------------

describe("get_user_invite", () => {
	it("fetches by invite_id and returns the curated invite shape", async () => {
		let capturedInviteId: string | undefined;
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						getUserInvite: async (inviteId: string) => {
							capturedInviteId = inviteId;
							return {
								id: "invite_1",
								email: "pending@example.com",
								role: "member",
								status: "pending",
								created_at: "2026-01-01T00:00:00.000Z",
								expires_at: "2026-01-08T00:00:00.000Z",
								invite_link: "must-not-leak",
								accepted_at: "2026-01-02T00:00:00.000Z",
								invited_by: "user_9",
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("get_user_invite");
		assert.ok(cb, "get_user_invite should be registered");

		const result = (await cb({ invite_id: "invite_1" })) as {
			content: Array<{ text: string }>;
		};

		assert.equal(capturedInviteId, "invite_1");
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as Record<
			string,
			unknown
		>;
		assert.equal(payload.invite_link, undefined);
		assert.deepEqual(payload, {
			id: "invite_1",
			email: "pending@example.com",
			role: "member",
			status: "pending",
			created_at: "2026-01-01T00:00:00.000Z",
			expires_at: "2026-01-08T00:00:00.000Z",
			accepted_at: "2026-01-02T00:00:00.000Z",
			invited_by: "user_9",
		});
	});

	it("omits accepted_at and invited_by when the API leaves them out", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						getUserInvite: async () => ({
							id: "invite_2",
							email: "p@example.com",
							role: "member",
							status: "pending",
							created_at: "2026-01-01T00:00:00.000Z",
							expires_at: "2026-01-08T00:00:00.000Z",
						}),
					},
				} as never,
			);
		});
		const cb = callbacks.get("get_user_invite");
		assert.ok(cb);
		const result = (await cb({ invite_id: "invite_2" })) as {
			content: Array<{ text: string }>;
		};
		const payload = JSON.parse(result.content[0]?.text ?? "{}");
		assert.equal("accepted_at" in payload, false);
		assert.equal("invited_by" in payload, false);
	});
});

// ---------------------------------------------------------------------------
// delete_user_invite
// ---------------------------------------------------------------------------

describe("delete_user_invite", () => {
	it("deletes by invite_id and returns a success confirmation", async () => {
		let capturedInviteId: string | undefined;
		let callCount = 0;
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						deleteUserInvite: async (inviteId: string) => {
							callCount += 1;
							capturedInviteId = inviteId;
							return { success: true };
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("delete_user_invite");
		assert.ok(cb, "delete_user_invite should be registered");

		const result = (await cb({ invite_id: "invite_1" })) as {
			content: Array<{ text: string }>;
		};

		assert.equal(callCount, 1);
		assert.equal(capturedInviteId, "invite_1");
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			message?: string;
			success?: boolean;
		};
		assert.equal(payload.success, true);
		assert.match(payload.message ?? "", /invite_1/);
	});
});

// ---------------------------------------------------------------------------
// resend_user_invite
// ---------------------------------------------------------------------------

describe("resend_user_invite", () => {
	it("resends by invite_id without mutating the invite and returns success", async () => {
		let capturedInviteId: string | undefined;
		let callCount = 0;
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						resendUserInvite: async (inviteId: string) => {
							callCount += 1;
							capturedInviteId = inviteId;
							return {
								success: true,
								invite_link: "https://app.portkey.ai/invite/resent",
							};
						},
					},
				} as never,
			);
		});

		const cb = callbacks.get("resend_user_invite");
		assert.ok(cb, "resend_user_invite should be registered");

		const result = (await cb({ invite_id: "invite_1" })) as {
			content: Array<{ text: string }>;
		};

		assert.equal(callCount, 1);
		assert.equal(capturedInviteId, "invite_1");
		const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
			message?: string;
			success?: boolean;
			invite_link?: string;
		};
		assert.equal(payload.success, true);
		assert.equal(payload.invite_link, "https://app.portkey.ai/invite/resent");
		assert.match(payload.message ?? "", /invite_1/);
	});
});

describe("user workspace_ids", () => {
	const user = {
		object: "user",
		id: "user_1",
		first_name: "Ada",
		last_name: "Lovelace",
		role: "member",
		email: "ada@example.com",
		created_at: "2024-01-25 11:35:07",
		last_updated_at: "2024-01-25 11:35:07",
		workspace_ids: ["ws-shared-123"],
	};

	it("keeps workspace_ids in list_all_users and get_user results", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						listUsers: async () => ({ total: 1, data: [user] }),
						getUser: async () => user,
					},
				} as never,
			);
		});

		const list = (await callbacks.get("list_all_users")?.({})) as {
			content: Array<{ text: string }>;
		};
		const listed = JSON.parse(list.content[0]?.text ?? "{}") as {
			users: Array<{ workspace_ids?: string[] }>;
		};
		assert.deepEqual(listed.users[0]?.workspace_ids, ["ws-shared-123"]);

		const single = (await callbacks.get("get_user")?.({
			user_id: "user_1",
		})) as { content: Array<{ text: string }> };
		const got = JSON.parse(single.content[0]?.text ?? "{}") as {
			workspace_ids?: string[];
		};
		assert.deepEqual(got.workspace_ids, ["ws-shared-123"]);
	});

	it("leaves workspace_ids out of the result entirely when the API omits it", async () => {
		const { workspace_ids: _omitted, ...withoutWorkspaces } = user;
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						listUsers: async () => ({ total: 1, data: [withoutWorkspaces] }),
						getUser: async () => withoutWorkspaces,
					},
				} as never,
			);
		});
		const expectedKeys = [
			"created_at",
			"email",
			"id",
			"last_updated_at",
			"name",
			"role",
		];

		const single = (await callbacks.get("get_user")?.({
			user_id: "user_1",
		})) as { structuredContent: Record<string, unknown> };
		assert.deepEqual(
			Object.keys(single.structuredContent).sort(),
			expectedKeys,
		);

		const list = (await callbacks.get("list_all_users")?.({})) as {
			structuredContent: { users: Array<Record<string, unknown>> };
		};
		assert.deepEqual(
			Object.keys(list.structuredContent.users[0] ?? {}).sort(),
			expectedKeys,
		);
	});
});

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

function usersInputSchema(name: string): z.ZodType {
	const registered = new Map<string, { inputSchema: z.ZodRawShape }>();
	registerUsersTools(
		{
			registerTool: (
				toolName: string,
				config: { inputSchema: z.ZodRawShape },
			) => {
				registered.set(toolName, config);
			},
		} as never,
		{ users: {} } as never,
	);
	const tool = registered.get(name);
	assert.ok(tool, `expected ${name} to be registered`);
	return z.object(tool.inputSchema);
}

function parsedData(
	schema: z.ZodType,
	input: unknown,
): Record<string, unknown> {
	const result = schema.safeParse(input);
	assert.ok(result.success, JSON.stringify(result.error?.issues));
	return result.data as Record<string, unknown>;
}

function accepts(schema: z.ZodType, input: unknown): boolean {
	return schema.safeParse(input).success;
}

function failedPaths(schema: z.ZodType, input: unknown): string[] {
	const result = schema.safeParse(input);
	assert.equal(result.success, false, JSON.stringify(input));
	return (result.error?.issues ?? []).map((issue) => issue.path.join("."));
}

describe("user tool input schemas", () => {
	const statsBase = {
		time_of_generation_min: "2026-01-01T00:00:00Z",
		time_of_generation_max: "2026-02-01T00:00:00Z",
	};

	for (const [tool, base] of [
		["list_all_users", {}],
		["list_user_invites", {}],
		["get_user_stats", statsBase],
	] as const) {
		it(`${tool} coerces page_size and bounds it to 1..100`, () => {
			const schema = usersInputSchema(tool);
			assert.equal(
				parsedData(schema, { ...base, page_size: "10" }).page_size,
				10,
			);
			assert.equal(
				parsedData(schema, { ...base, page_size: 100 }).page_size,
				100,
			);
			assert.equal(accepts(schema, { ...base, page_size: 101 }), false);
			assert.equal(accepts(schema, { ...base, page_size: 0 }), false);
			assert.equal(accepts(schema, { ...base, page_size: 1.5 }), false);
			assert.equal("page_size" in parsedData(schema, base), false);
		});
	}

	for (const tool of ["list_all_users", "list_user_invites"]) {
		it(`${tool} accepts zero-based integer current_page only`, () => {
			const schema = usersInputSchema(tool);
			assert.equal(parsedData(schema, { current_page: "2" }).current_page, 2);
			assert.equal(parsedData(schema, { current_page: 0 }).current_page, 0);
			assert.equal(accepts(schema, { current_page: -1 }), false);
			assert.equal(accepts(schema, { current_page: 1.5 }), false);
		});
	}

	it("list_all_users accepts admin, member, and owner roles and rejects others", () => {
		const schema = usersInputSchema("list_all_users");
		for (const role of ["admin", "member", "owner"]) {
			assert.equal(parsedData(schema, { role }).role, role);
		}
		assert.equal(accepts(schema, { role: "viewer" }), false);
		assert.ok(accepts(schema, {}));
	});

	it("list_user_invites accepts admin and member roles but not owner", () => {
		const schema = usersInputSchema("list_user_invites");
		for (const role of ["admin", "member"]) {
			assert.equal(parsedData(schema, { role }).role, role);
		}
		assert.equal(accepts(schema, { role: "owner" }), false);
		assert.ok(accepts(schema, {}));
	});

	it("list_user_invites accepts the four lifecycle statuses and rejects others", () => {
		const schema = usersInputSchema("list_user_invites");
		for (const status of ["pending", "cancelled", "accepted", "expired"]) {
			assert.equal(parsedData(schema, { status }).status, status);
		}
		assert.equal(accepts(schema, { status: "revoked" }), false);
	});

	for (const [tool, base] of [
		["list_all_users", {}],
		["list_user_invites", {}],
		[
			"invite_user",
			{ email: "ada@example.com", role: "member", workspaces: [] },
		],
	] as const) {
		it(`${tool} validates email format`, () => {
			const schema = usersInputSchema(tool);
			assert.equal(
				parsedData(schema, { ...base, email: "ada@example.com" }).email,
				"ada@example.com",
			);
			assert.equal(accepts(schema, { ...base, email: "not-an-email" }), false);
		});
	}

	it("invite_user requires email, role, and workspaces only", () => {
		const schema = usersInputSchema("invite_user");
		assert.deepEqual(failedPaths(schema, {}).sort(), [
			"email",
			"role",
			"workspaces",
		]);
		assert.ok(
			accepts(schema, {
				email: "ada@example.com",
				role: "admin",
				workspaces: [],
			}),
		);
	});

	it("invite_user takes admin or member as the org role", () => {
		const schema = usersInputSchema("invite_user");
		const base = { email: "ada@example.com", workspaces: [] };
		for (const role of ["admin", "member"]) {
			assert.equal(parsedData(schema, { ...base, role }).role, role);
		}
		assert.equal(accepts(schema, { ...base, role: "owner" }), false);
	});

	it("invite_user keeps optional names and requires id and role on each workspace", () => {
		const schema = usersInputSchema("invite_user");
		const base = { email: "ada@example.com", role: "member" };
		const named = parsedData(schema, {
			...base,
			first_name: "Ada",
			last_name: "Lovelace",
			workspaces: [{ id: "ws_1", role: "manager" }],
		});
		assert.equal(named.first_name, "Ada");
		assert.equal(named.last_name, "Lovelace");

		for (const role of ["admin", "member", "manager"]) {
			assert.ok(
				accepts(schema, { ...base, workspaces: [{ id: "ws_1", role }] }),
			);
		}
		assert.equal(
			accepts(schema, { ...base, workspaces: [{ id: "ws_1", role: "owner" }] }),
			false,
		);
		assert.deepEqual(
			failedPaths(schema, { ...base, workspaces: [{ role: "member" }] }),
			["workspaces.0.id"],
		);
		assert.deepEqual(
			failedPaths(schema, { ...base, workspaces: [{ id: "ws_1" }] }),
			["workspaces.0.role"],
		);
	});

	it("invite_user api key details need scopes but everything else is optional", () => {
		const schema = usersInputSchema("invite_user");
		const base = { email: "ada@example.com", role: "member", workspaces: [] };
		assert.ok(accepts(schema, base));
		assert.deepEqual(
			parsedData(schema, {
				...base,
				workspace_api_key_details: { scopes: ["logs.read"] },
			}).workspace_api_key_details,
			{ scopes: ["logs.read"] },
		);
		assert.deepEqual(
			failedPaths(schema, { ...base, workspace_api_key_details: {} }),
			["workspace_api_key_details.scopes"],
		);
		const full = {
			name: "onboarding-key",
			expiry: "2027-01-01T00:00:00Z",
			metadata: { team: "platform" },
			scopes: ["logs.read", "logs.write"],
		};
		assert.deepEqual(
			parsedData(schema, { ...base, workspace_api_key_details: full })
				.workspace_api_key_details,
			full,
		);
		assert.equal(
			accepts(schema, {
				...base,
				workspace_api_key_details: { scopes: [], metadata: { retries: 3 } },
			}),
			false,
		);
		assert.equal(
			accepts(schema, {
				...base,
				workspace_api_key_details: { scopes: [1] },
			}),
			false,
		);
	});

	it("get_user_stats requires only the time range", () => {
		const schema = usersInputSchema("get_user_stats");
		assert.deepEqual(failedPaths(schema, {}).sort(), [
			"time_of_generation_max",
			"time_of_generation_min",
		]);
		assert.ok(accepts(schema, statsBase));
		const filtered = parsedData(schema, {
			...statsBase,
			status_code: "200,429",
			virtual_keys: "vk-a,vk-b",
		});
		assert.equal(filtered.status_code, "200,429");
		assert.equal(filtered.virtual_keys, "vk-a,vk-b");
	});

	for (const field of [
		"total_units_min",
		"total_units_max",
		"cost_min",
		"cost_max",
	]) {
		it(`get_user_stats coerces ${field} and requires it to be positive`, () => {
			const schema = usersInputSchema("get_user_stats");
			assert.equal(
				parsedData(schema, { ...statsBase, [field]: "5" })[field],
				5,
			);
			assert.equal(
				parsedData(schema, { ...statsBase, [field]: 0.5 })[field],
				0.5,
			);
			assert.equal(accepts(schema, { ...statsBase, [field]: 0 }), false);
			assert.equal(accepts(schema, { ...statsBase, [field]: -1 }), false);
			assert.equal(field in parsedData(schema, statsBase), false);
		});
	}

	for (const [tool, field] of [
		["get_user", "user_id"],
		["update_user", "user_id"],
		["delete_user", "user_id"],
		["get_user_invite", "invite_id"],
		["delete_user_invite", "invite_id"],
		["resend_user_invite", "invite_id"],
	] as const) {
		it(`${tool} requires ${field}`, () => {
			const schema = usersInputSchema(tool);
			assert.deepEqual(failedPaths(schema, {}), [field]);
			assert.equal(parsedData(schema, { [field]: "x_1" })[field], "x_1");
		});
	}

	it("update_user makes names and role optional and limits role to admin or member", () => {
		const schema = usersInputSchema("update_user");
		assert.ok(accepts(schema, { user_id: "user_1" }));
		const updated = parsedData(schema, {
			user_id: "user_1",
			first_name: "Grace",
			last_name: "Hopper",
		});
		assert.equal(updated.first_name, "Grace");
		assert.equal(updated.last_name, "Hopper");
		for (const role of ["admin", "member"]) {
			assert.equal(parsedData(schema, { user_id: "user_1", role }).role, role);
		}
		assert.equal(accepts(schema, { user_id: "user_1", role: "owner" }), false);
	});
});

describe("user tool runtime guards", () => {
	it("get_user forwards the requested id to the service", async () => {
		const ids: string[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						getUser: async (id: string) => {
							ids.push(id);
							return {
								id,
								first_name: "Ada",
								last_name: "Lovelace",
								role: "member",
								email: "ada@example.com",
								created_at: "2026-01-01T00:00:00.000Z",
								last_updated_at: "2026-01-02T00:00:00.000Z",
							};
						},
					},
				} as never,
			);
		});

		const result = parseToolResult(
			await callbacks.get("get_user")?.({ user_id: "user_42" }),
		);
		assert.deepEqual(ids, ["user_42"]);
		assert.equal(result.id, "user_42");
	});

	it("delete_user forwards the id once and names it in the confirmation", async () => {
		const ids: string[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						deleteUser: async (id: string) => {
							ids.push(id);
							return { success: true };
						},
					},
				} as never,
			);
		});

		const result = parseToolResult(
			await callbacks.get("delete_user")?.({ user_id: "user_42" }),
		);
		assert.deepEqual(ids, ["user_42"]);
		assert.deepEqual(result, {
			message: "Successfully deleted user user_42",
			success: true,
		});
	});

	it("get_user_stats forwards every filter and curates each group", async () => {
		const calls: unknown[] = [];
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						getUserGroupedData: async (params: unknown) => {
							calls.push(params);
							return {
								total: 2,
								data: [
									{
										user: "ada@example.com",
										requests: "10",
										cost: "1.5",
										object: "analytics-group",
										avg_tokens: 99,
									},
								],
							};
						},
					},
				} as never,
			);
		});
		const params = {
			time_of_generation_min: "2026-01-01T00:00:00Z",
			time_of_generation_max: "2026-02-01T00:00:00Z",
			total_units_min: 1,
			total_units_max: 1000,
			cost_min: 2,
			cost_max: 500,
			status_code: "200",
			virtual_keys: "vk-a",
			page_size: 25,
		};

		const result = parseToolResult(
			await callbacks.get("get_user_stats")?.(params),
		);

		assert.deepEqual(calls, [params]);
		assert.deepEqual(result, {
			total_users: 2,
			users: [{ user: "ada@example.com", requests: "10", cost: "1.5" }],
		});
	});

	it("list_user_invites curates each invite and keeps the total", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						listUserInvites: async () => ({
							total: 7,
							data: [
								{
									id: "invite_1",
									email: "pending@example.com",
									role: "member",
									status: "pending",
									created_at: "2026-01-01T00:00:00.000Z",
									expires_at: "2026-01-08T00:00:00.000Z",
									invite_link: "must-not-leak",
								},
							],
						}),
					},
				} as never,
			);
		});

		const result = (await callbacks.get("list_user_invites")?.({})) as {
			structuredContent: {
				total: number;
				invites: Array<Record<string, unknown>>;
			};
		};

		assert.equal(result.structuredContent.total, 7);
		assert.deepEqual(result.structuredContent.invites, [
			{
				id: "invite_1",
				email: "pending@example.com",
				role: "member",
				status: "pending",
				created_at: "2026-01-01T00:00:00.000Z",
				expires_at: "2026-01-08T00:00:00.000Z",
			},
		]);
	});

	it("get_user_invite leaves accepted_at and invited_by out of the result object", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						getUserInvite: async () => ({
							id: "invite_2",
							email: "p@example.com",
							role: "member",
							status: "pending",
							created_at: "2026-01-01T00:00:00.000Z",
							expires_at: "2026-01-08T00:00:00.000Z",
						}),
					},
				} as never,
			);
		});

		const result = (await callbacks.get("get_user_invite")?.({
			invite_id: "invite_2",
		})) as { structuredContent: Record<string, unknown> };

		assert.deepEqual(Object.keys(result.structuredContent).sort(), [
			"created_at",
			"email",
			"expires_at",
			"id",
			"role",
			"status",
		]);
	});

	it("resend_user_invite omits invite_link from the result object when Portkey sends none", async () => {
		const callbacks = registerToolCallbacks((server) => {
			registerUsersTools(
				server as never,
				{
					users: {
						resendUserInvite: async () => ({ success: true }),
					},
				} as never,
			);
		});

		const result = (await callbacks.get("resend_user_invite")?.({
			invite_id: "invite_1",
		})) as { structuredContent: Record<string, unknown> };

		assert.deepEqual(result.structuredContent, {
			message: "Successfully resent invite invite_1",
			success: true,
		});
	});
});
