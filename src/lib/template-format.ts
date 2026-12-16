export const PLAIN_TEMPLATE_FORMAT = "plain string";
export const MULTI_MESSAGE_TEMPLATE_FORMAT =
	"multi-message (JSON messages array)";

/**
 * Names the shape of a prompt template for caller guidance. A string that
 * starts with `[` (after trimming), parses as a non-empty JSON array and whose
 * first element has a truthy `role` is a messages array. Everything else,
 * including a non-string, invalid JSON, `[null]` and `[1]`, is a plain string.
 * Never throws.
 */
export function detectTemplateFormat(template: unknown): string {
	if (typeof template !== "string") return PLAIN_TEMPLATE_FORMAT;
	const trimmed = template.trim();
	if (!trimmed.startsWith("[")) return PLAIN_TEMPLATE_FORMAT;
	try {
		const parsed = JSON.parse(trimmed);
		if (Array.isArray(parsed) && parsed.length > 0 && parsed[0].role) {
			return MULTI_MESSAGE_TEMPLATE_FORMAT;
		}
	} catch {
		// Not valid JSON, or the first element is null: treat as plain string.
	}
	return PLAIN_TEMPLATE_FORMAT;
}
