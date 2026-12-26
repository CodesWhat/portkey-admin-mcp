import {
	isRedactedKey,
	MAX_REDACTION_DEPTH,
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

// Where a JSON schema check's parameters hold the schema.
const CHECK_SCHEMA_KEYS = ["schema", "jsonSchema"];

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
		for (const key of CHECK_SCHEMA_KEYS) {
			// A schema sent as a JSON string is left to the rules for any string.
			if (isObject(check.parameters[key])) {
				parameters[key] = redactParameterSchema(check.parameters[key]);
			}
		}
		return shown;
	});
}

type Path = ReadonlyArray<string | number>;

// Where a model request or response holds a JSON schema: `response_format`,
// vLLM's `structured_outputs` and the older `guided_json`, Gemini's
// `generationConfig`, Anthropic's `output_format` and `output_config`, and the
// Responses API's `text.format`, also inside the `response` of a stream event.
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

// These take only an object as a schema. A string there, which vLLM allows,
// keeps the rules for any string.
const OBJECT_SCHEMA_PATHS: ReadonlyArray<readonly string[]> = [
	["structured_outputs", "json"],
	["generationConfig", "responseFormat", "text", "schema"],
];

/** The object in `root` that holds the last step of `path`, if there is one. */
function holderOf(
	root: unknown,
	path: Path,
): Record<string, unknown> | undefined {
	let node = root;
	for (const step of path.slice(0, -1)) {
		if (!node || typeof node !== "object" || !Object.hasOwn(node, step)) return;
		node = (node as Record<string | number, unknown>)[step];
	}
	return isObject(node) ? node : undefined;
}

/**
 * `value` without what sits at each of `paths`, which goes into `taken`. Only the
 * objects and lists on the way are copied, so `value` is left as it was, and each
 * is copied once however many paths cross it.
 */
function takePaths(
	value: unknown,
	paths: readonly Path[],
	taken: unknown[],
): unknown {
	type Node = Record<string | number, unknown>;
	const copies = new Set<unknown>();
	const copyOf = (node: unknown): Node => {
		if (copies.has(node)) return node as Node;
		const copy = (
			Array.isArray(node) ? [...node] : { ...(node as Node) }
		) as Node;
		copies.add(copy);
		return copy;
	};
	let result = value;
	for (const path of paths) {
		const key = path.at(-1) as string;
		const holder = holderOf(result, path);
		if (!holder || !Object.hasOwn(holder, key)) continue;
		let node = copyOf(result);
		result = node;
		for (const step of path.slice(0, -1)) {
			const next = copyOf(node[step]);
			node[step] = next;
			node = next;
		}
		taken.push(node[key]);
		delete node[key];
	}
	return result;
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
	const objects = OBJECT_SCHEMA_PATHS.filter((path) =>
		isObject(holderOf(value, path)?.[path.at(-1) as string]),
	);
	const settings = takePaths(
		value,
		[...OUTPUT_SCHEMA_PATHS, ...objects],
		taken,
	);
	return { settings, schemas: schemaSecrets(taken) };
}

// A config's `override_params` and `default_params` are parts of a model
// request. Only the schema inside `response_format` is read as one there, and
// `response` belongs to a stream event, not a request.
const PARAMS_SCHEMA_PATHS: readonly Path[] = [
	["response_format", "json_schema", "schema"],
	["response_format", "schema"],
	...OUTPUT_SCHEMA_PATHS.filter(
		([key]) => key !== "response_format" && key !== "response",
	),
	// A config's walks take only objects at any path.
	...OBJECT_SCHEMA_PATHS,
];

// The keys of an `input_guardrails` entry that the gateway reads as actions.
// Each other key is a check, holding its parameters.
const GUARDRAIL_ACTION_KEYS: ReadonlySet<string> = new Set([
	"deny",
	"on_fail",
	"on_success",
	"async",
	"id",
	"type",
	"guardrail_version_id",
	"sequential",
]);

/** The objects in a list, with their places in it. */
function objectsIn(list: unknown): Array<[number, Record<string, unknown>]> {
	if (!Array.isArray(list)) return [];
	return [...list.entries()].filter(
		(entry): entry is [number, Record<string, unknown>] => isObject(entry[1]),
	);
}

/** Where a model request's tool and function definitions hold their schemas. */
function toolSchemaPaths(params: Record<string, unknown>): Path[] {
	const tools = objectsIn(params.tools).flatMap(([index, tool]) => [
		["tools", index, "function", "parameters"],
		["tools", index, "input_schema"],
		// The Responses API's flat function tool.
		...(tool.type === "function" ? [["tools", index, "parameters"]] : []),
	]);
	const functions = objectsIn(params.functions).map(([index]) => [
		"functions",
		index,
		"parameters",
	]);
	return [...tools, ...functions];
}

/** Where the JSON schema checks of a list of hooks hold their schemas. */
function hookSchemaPaths(hooks: unknown): Path[] {
	return objectsIn(hooks).flatMap(([hookIndex, hook]) =>
		objectsIn(hook.checks)
			.filter(([, check]) => check.id === "default.jsonSchema")
			.flatMap(([index]) =>
				CHECK_SCHEMA_KEYS.map((key) => [
					hookIndex,
					"checks",
					index,
					"parameters",
					key,
				]),
			),
	);
}

/** The same for `input_guardrails` and `output_guardrails` entries. */
function guardrailSchemaPaths(guardrails: unknown): Path[] {
	return objectsIn(guardrails).flatMap(([index, guardrail]) =>
		Object.entries(guardrail).flatMap(([name, check]) => {
			// A check under a credential name is masked whole.
			if (GUARDRAIL_ACTION_KEYS.has(name) || isRedactedKey(name)) return [];
			if (!isObject(check)) return [];
			// The gateway adds `default.` to a check name with no dot.
			const id = check.id ?? name;
			if (id !== "jsonSchema" && id !== "default.jsonSchema") return [];
			return CHECK_SCHEMA_KEYS.map((key) => [index, name, key]);
		}),
	);
}

/** Every place a config, or one of its targets, can hold a JSON schema. */
function configSchemaPaths(node: unknown, at: Path = []): Path[] {
	// A read masks whatever is past the depth cap.
	if (!isObject(node) || at.length >= MAX_REDACTION_DEPTH) return [];
	const under = (key: string, paths: Path[]) =>
		paths.map((path) => [...at, key, ...path]);
	return [
		...["override_params", "default_params"].flatMap((key) => {
			const params = node[key];
			if (!isObject(params)) return [];
			return under(key, [...PARAMS_SCHEMA_PATHS, ...toolSchemaPaths(params)]);
		}),
		...["before_request_hooks", "after_request_hooks"].flatMap((key) =>
			under(key, hookSchemaPaths(node[key])),
		),
		...["input_guardrails", "output_guardrails"].flatMap((key) =>
			under(key, guardrailSchemaPaths(node[key])),
		),
		...objectsIn(node.targets).flatMap(([index, target]) =>
			configSchemaPaths(target, [...at, "targets", index]),
		),
	];
}

/**
 * Puts each of `stored`'s JSON schemas, read as a schema, into its masked copy
 * `shown`. `depth` is how far down the payload the config sits.
 */
function showSchemas(shown: unknown, stored: unknown, depth: number): void {
	for (const path of configSchemaPaths(stored)) {
		const key = path.at(-1) as string;
		const schema = holderOf(stored, path)?.[key];
		const holder = holderOf(shown, path);
		// What the read masked whole, at the depth cap, stays masked.
		if (holder && isObject(schema) && isObject(holder[key])) {
			holder[key] = redactParameterSchema(schema, depth + path.length);
		}
	}
}

/**
 * A config as a read shows it. Its JSON schemas are read as schemas, so a
 * property named like a credential can be written back.
 */
export function redactConfig(config: unknown): unknown {
	const shown = redactCredentials(config);
	showSchemas(shown, config, 0);
	return shown;
}

/** `redactConfig` for a config record, such as a dry run's request body. */
export function redactConfigRecord(record: { config?: unknown }): unknown {
	const shown = redactCredentials(record) as { config?: unknown };
	showSchemas(shown.config, record.config, 1);
	return shown;
}

/**
 * What a config write must keep out of errors and logs. Its JSON schemas are
 * walked as schemas, so their ordinary words aren't cut.
 */
export function configSecrets(config: unknown): unknown {
	const schemas: unknown[] = [];
	// A schema sent as a JSON string stays, for the rules for any string.
	const paths = configSchemaPaths(config).filter((path) =>
		isObject(holderOf(config, path)?.[path.at(-1) as string]),
	);
	const sent = takePaths(config, paths, schemas);
	return { sent, schemas: schemaSecrets(schemas) };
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
