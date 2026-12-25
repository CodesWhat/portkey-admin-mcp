import {
	maskedSecrets,
	redactCredentials,
	redactParameterSchema,
} from "./credential-redaction.js";

// Parts of a payload where the field names alone sort wrongly into secret or not.

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * JSON schemas as `sent` secrets: a property named like a credential keeps its
 * type and description, and only its values, such as a default, are secret.
 */
export function schemaSecrets(schemas: unknown[]): unknown {
	return maskedSecrets(schemas, redactParameterSchema);
}

/**
 * A guardrail's checks as a read shows them. A check's JSON schema is read as a
 * schema, so a property named like a credential can be written back.
 */
export function redactGuardrailChecks(checks: unknown): unknown {
	const masked = redactCredentials(checks);
	if (!Array.isArray(checks)) return masked;
	return (masked as unknown[]).map((shown, index) => {
		const check: unknown = checks[index];
		if (!isObject(check) || !isObject(check.parameters)) return shown;
		const { parameters } = shown as { parameters: Record<string, unknown> };
		for (const key of ["schema", "jsonSchema"]) {
			// A schema sent as a JSON string is left to the rules for any string.
			if (isObject(check.parameters[key])) {
				parameters[key] = redactParameterSchema(check.parameters[key]);
			}
		}
		return shown;
	});
}

// Where a model request or response holds a JSON schema: `response_format`,
// vLLM's `guided_json`, Gemini's `generationConfig`, Anthropic's `output_format`
// and `output_config`, and the Responses API's `text.format`, also inside the
// `response` of a stream event.
const OUTPUT_SCHEMA_PATHS: ReadonlyArray<readonly string[]> = [
	["response_format"],
	["guided_json"],
	["generationConfig", "responseSchema"],
	["generationConfig", "responseJsonSchema"],
	["output_format", "schema"],
	["output_config", "format", "schema"],
	["text", "format", "schema"],
	["response", "text", "format", "schema"],
];

/** `value` without what sits at `path`, which goes into `taken`. */
function takePath(
	value: unknown,
	[key = "", ...rest]: readonly string[],
	taken: unknown[],
): unknown {
	if (!isObject(value) || !Object.hasOwn(value, key)) return value;
	if (rest.length > 0) {
		return { ...value, [key]: takePath(value[key], rest, taken) };
	}
	const { [key]: found, ...others } = value;
	taken.push(found);
	return others;
}

/**
 * `value` without the JSON schemas a model request or response holds, and those
 * schemas on their own.
 */
export function splitOutputSchemas(value: unknown): {
	settings: unknown;
	schemas: unknown;
} {
	const taken: unknown[] = [];
	const settings = OUTPUT_SCHEMA_PATHS.reduce(
		(rest, path) => takePath(rest, path, taken),
		value,
	);
	return { settings, schemas: schemaSecrets(taken) };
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
