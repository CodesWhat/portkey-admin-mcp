import { definitionSecrets } from "./credential-redaction.js";

// Parts of a write where the field names alone sort wrongly into secret or not.

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * JSON schemas as `sent` secrets: a property named like a credential keeps its
 * type and description, and only its values, such as a default, are secret.
 */
export function schemaSecrets(schemas: unknown[]): unknown {
	return definitionSecrets({
		functions: schemas.map((parameters) => ({ parameters })),
	});
}

/**
 * `value` without the JSON schemas a model request or response holds
 * (`response_format`, and the Responses API's `text.format.schema`), and those
 * schemas on their own.
 */
export function splitOutputSchemas(value: unknown): {
	settings: unknown;
	schemas: unknown;
} {
	if (!isObject(value)) return { settings: value, schemas: undefined };
	const { response_format, ...settings } = value;
	const schemas = [response_format];
	const { text } = settings;
	if (isObject(text) && isObject(text.format)) {
		const { schema, ...format } = text.format;
		schemas.push(schema);
		settings.text = { ...text, format };
	}
	return { settings, schemas: schemaSecrets(schemas) };
}

/**
 * A Vertex service account as `sent` secrets. Its private key, and anything
 * else in it named like a credential, is found by name, so the project ID and
 * client email stay readable. Sent as a string, it is also secret whole.
 */
export function vertexSecrets(account: unknown): unknown {
	if (typeof account !== "string") return { account };
	try {
		return { account: JSON.parse(account), secret: account };
	} catch {
		return { secret: account };
	}
}

/** `configurations` with its Vertex service account sorted by `vertexSecrets`. */
export function configurationSecrets(configurations: unknown): unknown {
	if (!isObject(configurations)) return configurations;
	const { vertex_service_account_json: account, ...rest } = configurations;
	return { rest, vertex: vertexSecrets(account) };
}

// RFC 8414, RFC 9728 and OpenID fields whose names read as credentials. Their
// values are public, apart from a credential written into a URL.
const PUBLIC_OAUTH_METADATA: ReadonlySet<string> = new Set([
	"authorization_details_types_supported",
	"authorization_encryption_alg_values_supported",
	"authorization_encryption_enc_values_supported",
	"authorization_endpoint",
	"authorization_response_iss_parameter_supported",
	"authorization_servers",
	"authorization_signing_alg_values_supported",
	"backchannel_token_delivery_modes_supported",
	"bearer_methods_supported",
	"device_authorization_endpoint",
	"id_token_encryption_alg_values_supported",
	"id_token_encryption_enc_values_supported",
	"id_token_signing_alg_values_supported",
	"pushed_authorization_request_endpoint",
	"require_pushed_authorization_requests",
]);

/** OAuth server metadata as `sent` secrets. */
export function oauthMetadataSecrets(metadata: unknown): unknown {
	if (!isObject(metadata)) return metadata;
	const entries = Object.entries(metadata);
	return {
		rest: Object.fromEntries(
			entries.filter(([name]) => !PUBLIC_OAUTH_METADATA.has(name)),
		),
		// Under `url`, so a credential written into one is still found.
		url: entries
			.filter(([name]) => PUBLIC_OAUTH_METADATA.has(name))
			.map(([, value]) => value),
	};
}
