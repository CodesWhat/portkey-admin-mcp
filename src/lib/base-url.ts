/**
 * Read PORTKEY_BASE_URL, treating an empty or whitespace-only value as unset.
 *
 * Hosts such as the MCPB desktop extension pass an empty string when the user
 * leaves an optional field blank. `??` keeps that empty string and
 * `new URL("")` then throws at startup, so every reader of the variable goes
 * through here and falls back to the default Portkey URL instead.
 *
 * A non-blank value is returned exactly as set.
 */
export function resolveBaseUrlEnv(): string | undefined {
	const value = process.env.PORTKEY_BASE_URL;
	return value === undefined || value.trim() === "" ? undefined : value;
}
