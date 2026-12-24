/**
 * Stubs globalThis.fetch for the duration of `fn`, serving `jwks` as a JSON
 * response for requests to `jwksUrl` and delegating everything else to the
 * real fetch. This is the seam jose's createRemoteJWKSet actually uses: it
 * calls the ambient `fetch` global with no override (auth.ts does not pass a
 * `[customFetch]` option), so stubbing here lets jwtVerify perform a genuine
 * signature/claims verification against a real JWKS response without any
 * network access or a throwaway HTTP server.
 */
export async function withStubbedJwksFetch<T>(
	jwksUrl: string,
	jwks: unknown,
	fn: () => Promise<T>,
): Promise<T> {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url;
		if (url === jwksUrl) {
			return new Response(JSON.stringify(jwks), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		return originalFetch(input as never, init);
	}) as typeof fetch;

	try {
		return await fn();
	} finally {
		globalThis.fetch = originalFetch;
	}
}
