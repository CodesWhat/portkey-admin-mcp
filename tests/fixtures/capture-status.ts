/**
 * Builds the manifest's `liveCaptureStatus` prose. The live-capture history is
 * a fixed record of what the credential could reach. Everything about which
 * fixtures are documentation-derived comes from the manifest's
 * `documentationDerivedFixtures` list, so a fixture that gets recorded stops
 * being described as never captured.
 */

interface DerivationNote {
	/** Fixtures this note covers. The note is dropped once none are left. */
	members: readonly string[];
	/** Subject used while every member is still documentation-derived. */
	subject: string;
	/** Rest of the sentence, with {is}, {was} and {remain} agreeing with the subject. */
	predicate: string;
}

const LIVE_CAPTURE_HISTORY = [
	"The configured credential returned HTTP 403 for organisation users, API-key creation, and Secret Reference list/create on 2026-07-14.",
	"On 2026-08-27, rate-limit, usage-limit, and MCP-integration lists were captured successfully; the hosted deployments route returned the data-plane HTTP 400 missing-provider response",
];

const ANALYTICS_CLAUSE: DerivationNote = {
	members: [
		"analytics-cache-summary",
		"analytics-providers-group",
		"usage-limit-entities-list",
	],
	subject: "analytics and usage-limit-entity fixtures",
	predicate: "{remain} documentation-derived",
};

const DERIVATION_NOTES: readonly DerivationNote[] = [
	{
		members: [
			"analytics-mcp-group",
			"analytics-a2a-group",
			"analytics-workspaces-group",
		],
		subject:
			"analytics-mcp-group, analytics-a2a-group, and analytics-workspaces-group fixtures",
		predicate:
			"{is} derived from the published GET /analytics/groups/{mcp,a2a,workspaces} response schemas in Portkey-AI/openapi (added 2026-09-16) and {was} never captured live",
	},
	{
		members: ["audit-logs-list"],
		subject: "audit-logs-list fixture",
		predicate:
			"{is} derived from the published AuditLogObjectList schema in Portkey-AI/openapi (GET /audit-logs is Enterprise-gated and the configured credential gets a permissions error, so it {was} never captured live)",
	},
	{
		members: ["collections-list", "collections-get"],
		subject: "collections-list and collections-get fixtures",
		predicate:
			"{is} derived from the published CollectionWithDetails and CollectionWithChildCollections schemas in Portkey-AI/openapi, covering nested collections (parent_collection_id, child_collections), and {was} not captured live",
	},
	{
		members: [
			"access-policies-list",
			"access-policies-get",
			"egress-allowlist-list",
			"egress-allowlist-get",
		],
		subject: "access-policies and egress-allowlist list/detail fixtures",
		predicate:
			"{is} derived from the published OpenAPI through commit 700ece6 (2026-10-13), not live captures",
	},
	{
		members: [
			"organisation-settings-get",
			"organisation-data-plane-enforcement-get",
			"organisation-log-export-enforcement-get",
			"organisation-metadata-schema-enforcement-get",
			"organisation-user-api-key-enforcement-get",
		],
		subject: "organisation-settings and organisation-*-enforcement fixtures",
		predicate:
			"{is} derived from the published GET /admin/organisation/settings and /admin/organisation/enforcements/* response schemas in Portkey-AI/openapi at 46af672f and {was} never captured live",
	},
	{
		members: [
			"organisation-data-plane-security-get",
			"organisation-encryption-settings-get",
			"organisation-security-permissions-get",
		],
		subject:
			"organisation-data-plane-security, organisation-encryption-settings and organisation-security-permissions fixtures",
		predicate:
			"{is} derived from the published GET /admin/organisation/security-settings/* response schemas at 46af672f and {was} never captured live",
	},
	{
		members: [
			"organisation-auth-settings-get",
			"organisation-jwt-settings-get",
		],
		subject:
			"organisation-auth-settings and organisation-jwt-settings fixtures",
		predicate:
			"{is} derived from the published GET /admin/organisation/auth-settings and /auth-settings/jwt response schemas at 46af672f and {was} never captured live",
	},
	{
		members: [
			"organisation-scim-settings-get",
			"organisation-scim-mappings-list",
		],
		subject:
			"organisation-scim-settings and organisation-scim-mappings-list fixtures",
		predicate:
			"{is} derived from the published GET /admin/organisation/auth-settings/scim and /scim/mappings response schemas at 46af672f and {was} never captured live",
	},
	{
		members: ["organisation-auth-domains-list"],
		subject: "organisation-auth-domains-list fixture",
		predicate:
			"{is} derived from the published GET /admin/organisation/auth-settings/domains response schema at 46af672f and {was} never captured live",
	},
];

function listNames(names: readonly string[]): string {
	if (names.length <= 1) return names.join("");
	if (names.length === 2) return `${names[0]} and ${names[1]}`;
	return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

/** Full subject while the whole note applies, else just the names left. */
function subjectFor(
	note: DerivationNote,
	remaining: readonly string[],
): string {
	if (remaining.length === note.members.length) return note.subject;
	return `${listNames(remaining)} ${remaining.length === 1 ? "fixture" : "fixtures"}`;
}

function sentence(
	note: DerivationNote,
	derived: ReadonlySet<string>,
): string | undefined {
	const remaining = note.members.filter((name) => derived.has(name));
	if (remaining.length === 0) return undefined;
	const subject = subjectFor(note, remaining);
	const plural = remaining.length > 1;
	const predicate = note.predicate
		.replaceAll("{is}", plural ? "are" : "is")
		.replaceAll("{was}", plural ? "were" : "was")
		.replaceAll("{remain}", plural ? "remain" : "remains");
	return `${subject} ${predicate}`;
}

export function buildLiveCaptureStatus(
	documentationDerivedFixtures: readonly string[],
): string {
	const derived = new Set(documentationDerivedFixtures);
	const analytics = sentence(ANALYTICS_CLAUSE, derived);
	const history = [
		LIVE_CAPTURE_HISTORY[0],
		`${LIVE_CAPTURE_HISTORY[1]}${analytics ? `, while ${analytics}` : ""}.`,
	];
	const notes = DERIVATION_NOTES.flatMap((note) => {
		const text = sentence(note, derived);
		return text ? [`The ${text}.`] : [];
	});
	return [...history, ...notes].join(" ");
}
