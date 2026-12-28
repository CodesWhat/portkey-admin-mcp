/**
 * Shared Zod schemas used across services and tools
 */
import { z } from "zod";
import type { ToolChoice } from "../services/prompts.types.js";
import { isInvalidPathSegment } from "./path-segment.js";

// ===== Date Schemas =====

export const nextUsageResetAtSchema = z.iso
	.datetime({ offset: true })
	.optional()
	.describe(
		"Next usage reset, ISO 8601. When omitted, Portkey works it out from the cadence, and an update that keeps the cadence keeps the stored date.",
	);

// ===== Number Schemas =====

function isBlank(value: unknown): boolean {
	return value === null || (typeof value === "string" && value.trim() === "");
}

function describeValue(value: unknown): string {
	if (value === null) return "null";
	if (Array.isArray(value)) return "an array";
	if (typeof value === "object") return "an object";
	if (typeof value !== "string") return `a ${typeof value}`;
	return isBlank(value) ? "an empty string" : "a non-numeric string";
}

/**
 * A number or a numeric string. Zod's number coercion also turns null, "",
 * false and [] into 0, and true into 1, so those are refused here, before the
 * min or positive checks. A missing value is left to the schema.
 */
function toNumber(value: unknown, context: z.RefinementCtx): unknown {
	if (value === undefined || typeof value === "number") return value;
	if (typeof value === "string" && !isBlank(value)) {
		const number = Number(value);
		if (!Number.isNaN(number)) return number;
	}
	context.addIssue({
		code: "custom",
		message: `expected a number or a numeric string, received ${describeValue(value)}`,
	});
	return z.NEVER;
}

/**
 * A number argument. Wrap `z.number()` with its checks, and put `.nullable()`
 * outside when null means something.
 */
export function numberInput<T extends z.ZodType>(schema: T) {
	return z.preprocess(toNumber, schema);
}

/** A 1-or-0 number that also takes true and false, sent as 1 and 0. */
export function flagNumberInput() {
	return z.preprocess(
		(value, context) =>
			typeof value === "boolean" ? Number(value) : toNumber(value, context),
		z.number(),
	);
}

/**
 * `numberInput` for a required field that also takes null. `.nullable()` around
 * the preprocess would drop the field from `required` in tools/list.
 */
export function nullableNumberInput<T extends z.ZodType>(schema: T) {
	return z.preprocess(
		(value, context) => (value === null ? null : toNumber(value, context)),
		schema.nullable(),
	);
}

/**
 * An optional page or filter argument, where clients send null or a blank
 * string for one they don't want. Both mean not set. `schema` is optional.
 */
export function optionalNumberInput<T extends z.ZodType>(schema: T) {
	return z.preprocess(
		(value, context) => (isBlank(value) ? undefined : toNumber(value, context)),
		schema,
	);
}

// ===== Prompt-Related Schemas =====
// Loose: Portkey stores these as free-form objects, so a key this server doesn't
// list (cache_control, a vendor extension) goes through as given.
export const PromptFunctionSchema = z.looseObject({
	name: z.string().describe("Function name"),
	description: z
		.string()
		.nullable()
		.optional()
		.describe("Function description"),
	parameters: z
		.record(z.string(), z.unknown())
		.nullable()
		.optional()
		.describe("Function parameters schema"),
	strict: z
		.boolean()
		.nullable()
		.optional()
		.describe("Enforce the parameter schema exactly"),
});

export const PromptToolSchema = z
	.looseObject({
		type: z.string().describe("Tool type, usually 'function'"),
		function: PromptFunctionSchema.nullable()
			.optional()
			.describe("Required when type is 'function', unless name is set"),
	})
	// Some stored tools are flat: { type: "function", name, parameters }.
	.refine(
		(tool) =>
			tool.type !== "function" ||
			(tool.function !== undefined && tool.function !== null) ||
			typeof tool.name === "string",
		{
			path: ["function"],
			message: "function is required when type is 'function'",
		},
	);

// Loose: any other model parameter is sent as given. Each field is nullable, so
// a null goes through as null.
export const HyperparametersSchema = z.looseObject({
	max_tokens: numberInput(z.number().positive())
		.nullable()
		.optional()
		.describe("Maximum tokens to generate"),
	temperature: numberInput(z.number().min(0).max(2))
		.nullable()
		.optional()
		.describe("Sampling temperature (0-2)"),
	top_p: numberInput(z.number().min(0).max(1))
		.nullable()
		.optional()
		.describe("Top-p sampling (0-1)"),
	top_k: numberInput(z.number().positive())
		.nullable()
		.optional()
		.describe("Top-k sampling"),
	presence_penalty: numberInput(z.number().min(-2).max(2))
		.nullable()
		.optional()
		.describe("Presence penalty (-2 to 2)"),
	frequency_penalty: numberInput(z.number().min(-2).max(2))
		.nullable()
		.optional()
		.describe("Frequency penalty (-2 to 2)"),
	stop: z
		.union([z.string(), z.array(z.string())])
		.nullable()
		.optional()
		.describe("Stop sequences"),
	max_completion_tokens: numberInput(z.number().int().positive())
		.nullable()
		.optional()
		.describe("Maximum completion tokens"),
	seed: numberInput(z.number().int())
		.nullable()
		.optional()
		.describe("Sampling seed"),
	response_format: z
		.record(z.string(), z.unknown())
		.nullable()
		.optional()
		.describe("Output format, such as JSON schema"),
});

/** Body fields the render and completion tools set themselves. */
const RESERVED_HYPERPARAMETERS = ["variables", "metadata", "stream"] as const;

export function assertNoReservedHyperparameters(
	hyperparameters: Record<string, unknown> | undefined,
): void {
	const taken = RESERVED_HYPERPARAMETERS.filter(
		(name) => hyperparameters && Object.hasOwn(hyperparameters, name),
	);
	if (taken.length === 0) return;
	throw new Error(
		`hyperparameters can't set ${taken.join(", ")}: pass variables and metadata as their own arguments, and stream is always false.`,
	);
}

export const PromptAppIdentifierSchema = z
	.string()
	.min(1)
	.describe(
		"App identifier (REQUIRED). Use your deployed app name, for example 'sample-app' or 'support-console'.",
	);

export const PromptEnvironmentIdentifierSchema = z
	.string()
	.min(1)
	.describe(
		"Environment identifier (REQUIRED). Use your environment name, for example 'dev', 'staging', 'prod', or 'qa'.",
	);

export const BillingMetadataSchema = z
	.object({
		client_id: z
			.string()
			.describe("Client ID for billing attribution (REQUIRED)"),
		app: PromptAppIdentifierSchema,
		env: PromptEnvironmentIdentifierSchema,
		project_id: z
			.string()
			.optional()
			.describe("Project ID for granular billing"),
		feature: z.string().optional().describe("Feature name for tracking"),
	})
	// Portkey metadata values are strings, custom keys included.
	.catchall(z.string());

export const ToolChoiceSchema = z
	.object({
		mode: z
			.enum(["auto", "none", "function"])
			.describe(
				"Tool choice mode: auto lets the model decide, none disables tool use, function forces one function by name",
			),
		function_name: z
			.string()
			.optional()
			.describe("Required when mode is 'function'; ignored otherwise"),
	})
	.superRefine((value, ctx) => {
		if (value.mode === "function" && !value.function_name) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["function_name"],
				message: "function_name is required when mode is 'function'",
			});
		}

		if (value.mode !== "function" && value.function_name !== undefined) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["function_name"],
				message: "function_name is only allowed when mode is 'function'",
			});
		}
	});

export type ToolChoiceInput = z.infer<typeof ToolChoiceSchema>;

export function toPromptToolChoice(
	toolChoice?: ToolChoiceInput,
): ToolChoice | undefined {
	if (!toolChoice) {
		return undefined;
	}

	if (toolChoice.mode === "function") {
		// superRefine above guarantees function_name is defined when mode === "function"
		return {
			type: "function",
			function: {
				name: toolChoice.function_name as string,
			},
		};
	}

	return toolChoice.mode;
}

// ===== Pagination Schemas =====

const DIGIT_STRING = /^\s*\d+\s*$/;

/**
 * Pagination arguments arrive from clients that sometimes stringify numbers,
 * so a plain decimal digit string is converted. `z.coerce` would also turn
 * booleans, empty strings, arrays, hex and exponent strings into numbers, so
 * this converts only digit strings and lets everything else fail validation.
 * `null` means "not set".
 */
function numberOrDigitString<T extends z.ZodType>(schema: T) {
	return z.preprocess((value) => {
		if (value === null) return undefined;
		if (typeof value === "string" && DIGIT_STRING.test(value)) {
			return Number(value);
		}
		return value;
	}, schema);
}

export const CurrentPageSchema = numberOrDigitString(
	z.number().int().nonnegative().optional(),
).describe("Zero-based page number; the first page is 0");

export function pageSizeSchema(max = 100) {
	return numberOrDigitString(
		z.number().int().positive().max(max).optional(),
	).describe(`Results per page (max ${max})`);
}

export const PageSizeSchema = pageSizeSchema();

/**
 * An ID that ends up as one URL path segment. Portkey accepts UUIDs and
 * slugs, so this only rejects values that would rewrite the request path
 * ("." / ".." and their percent-encoded forms).
 */
export const PathIdSchema = z
	.string()
	.min(1)
	.refine((value) => !isInvalidPathSegment(value), {
		message: 'Must not be empty, "." or ".."',
	});
