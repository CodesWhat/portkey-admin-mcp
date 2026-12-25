# Portkey Admin MCP Security Assurance Case

Baseline assurance review: 2026-08-11.
Input-budget and compatibility claims reviewed for 0.14.0: 2026-10-16.

This document maps the project's security requirements to its threat model,
implementation controls, and public verification evidence. It complements
[`SECURITY.md`](SECURITY.md) and the deployment guidance in
[`docs/VERCEL_DEPLOYMENT.md`](docs/VERCEL_DEPLOYMENT.md).

The SDK v2 implementation shipped in 0.15.0 retires HTTP session and replay storage. The
0.14.x implementation retains those controls. The evidence below
is local testing, not deployed assurance; [compatibility and recovery](COMPATIBILITY.md)
records remaining lifecycle/release prerequisites.

## Security requirements and limits

Portkey Admin MCP is intended to:

- keep Portkey credentials out of MCP tool schemas, logs, cache keys, and client
  responses;
- authenticate hosted HTTP transports by default and require an explicit local
  development acknowledgement to run them without authentication;
- validate MCP tool input before constructing Portkey API requests;
- encode path segments and construct query parameters without string injection;
- bound request bodies, rate-limit clients, and bound concurrent requests; and
- publish npm and MCP Registry releases only after the tagged source passes the
  complete CI gate.

The server acts with the scopes of the configured Portkey API key. It cannot
reduce permissions that Portkey itself grants to that key. A client allowed to
invoke administrative write tools can change the corresponding Portkey tenant.
Operators must use least-privilege keys, restrict exposed tools with
`PORTKEY_TOOL_DOMAINS`, `PORTKEY_READ_ONLY`, `PORTKEY_TOOLS` or
`PORTKEY_TOOLS_EXCLUDE`, and protect the MCP transport.

`PORTKEY_TOOL_MODE=discover` replaces the tool list with `search_tools`,
`describe_tool` and `call_tool`. It is a context-size option, not an access
control: `call_tool` is a dispatcher, so it can reach exactly the tools those
filters leave registered and no others. A tool a filter removes can't be
searched, described or called, and `call_tool` returns the same unknown-tool
error without making an upstream request. It runs the registered handler, so
input validation, result size limits and error handling are the same as a direct
call. `call_tool` is annotated destructive unless `PORTKEY_READ_ONLY` is on.

## Threat model and trust boundaries

Threat actors include an unauthenticated HTTP client, an authenticated but
over-privileged MCP client, a caller supplying malicious tool arguments, hostile
or malformed Portkey responses, a compromised Redis or hosting environment, and
a contributor or dependency attempting to alter a release.

The principal trust boundaries are:

1. **MCP client to transport.** Stdio inherits local process access. Hosted HTTP
   crosses an authentication, origin, rate-limit, and request-size boundary.
2. **Tool arguments to service request.** Zod schemas and cross-field validation
   turn untrusted JSON into encoded paths, query parameters, and request bodies.
3. **Service to Portkey API.** The configured key crosses to an external admin
   API. Responses are untrusted and may contain tenant data.
4. **HTTP process to Redis and Clerk.** Hosted rate-limit and
   identity state cross external-service boundaries and require TLS and scoped
   credentials.
5. **Source to package and registry entry.** Review, CI, a prebuilt tarball, OIDC
   publication, provenance, and catalog verification protect releases.

## Claims and evidence

### Fail-safe transport defaults and complete mediation

The HTTP server requires bearer or Clerk authentication by default. Deliberate
unauthenticated local testing requires `MCP_ALLOW_UNAUTHENTICATED_HTTP=true`.
Authentication, origin handling, request limits, rate limiting, and security
headers are applied by the shared HTTP application before MCP requests reach
tool handlers.

Evidence: [`src/lib/http-app.ts`](src/lib/http-app.ts),
[`tests/http-server.test.ts`](tests/http-server.test.ts),
[`tests/auth-clerk.test.ts`](tests/auth-clerk.test.ts), and the configuration in
[`README.md`](README.md).

### Input validation and credential handling

Registered tools use explicit schemas, descriptions, and annotations. Version
0.14.0 adds an SDK-enforced budget of 10,000 array elements and object members
across nested tool input before schema validation, alongside the HTTP body-size
limit. Cross-field rules are normalized into the same error envelope. Path segments are
encoded, query parameters are constructed from validated values, and service
errors are converted without exposing configured credentials. Echoed input is
bounded: `search_tools` rejects a query over 500 characters, the discover-mode
unknown-tool error scrubs the name and clips it to 100 characters, and the
`[REDACTED]` marker error names at most 20 paths and counts the rest. Upstream
error text is scrubbed before it reaches a tool error or a log line: a
credential an upstream echoes as `name=value`, `name: value`, `"name":"value"`,
a bearer value or URL `user:password@` is masked. Input and output validation
errors go through the same scrubber as results, and a large invalid output
reports the first 20 issues plus a count, with the whole message clipped to
2000 characters. Two loops stop at a budget: the `changes` list of an
`update_guardrail` or `update_config` dry run stops at 5000 changes or about
256 KB, and a cut diff carries `changes_truncated`; the exact-name prompt lookup
behind `migrate_prompt` and `promote_prompt` reads at most 50 pages of 100 and
fails before any write when a page repeats or the budget runs out. The private-host
guard judges a `PORTKEY_BASE_URL` host with trailing dots by its canonical IPv4
form, so `127.1..` is blocked like `127.1.`. The in-process
service cache stores a SHA-256 key digest rather than a plaintext API key.

Evidence: [`src/tools/`](src/tools), [`src/services/`](src/services),
[`src/lib/`](src/lib),
[`tests/security-runtime.suite.ts`](tests/security-runtime.suite.ts), and
the tool-specific test suites under [`tests/`](tests).

### Least privilege, hosted state, and secrets

Tool domains can be restricted at startup. Deployment guidance requires exact
origins, authenticated production transports, TLS Redis connections, separate
environment credentials and secrets stored outside the repository. The server
persists no MCP replay payloads. With bearer or Clerk authentication, MCP
requests are independent and authenticated every time; a retired session ID
grants no authority. The `/health`, `/ready`, `/` and `/auth/info` routes stay
unauthenticated. An interrupted mutation
can still complete upstream, so operators must inspect state before retrying.

Evidence: [`docs/VERCEL_DEPLOYMENT.md`](docs/VERCEL_DEPLOYMENT.md),
[`SECURITY.md`](SECURITY.md), and configuration tests in
[`tests/config.test.ts`](tests/config.test.ts).

### Per-caller Portkey keys

With `PORTKEY_CALLER_KEYS=true` (HTTP only, off by default), a request may send
its own Portkey key in `x-portkey-api-key`. With `PORTKEY_CALLER_KEYS=required`
it must: a request without the header gets a 401 even when `PORTKEY_API_KEY` is
set, so no caller falls back to the operator key. With `true` and an operator
key set, a request without the header does fall back to the operator key, and
startup logs a warning saying so. `required` is the isolating mode. The HTTP
server honors the setting however it's started (the `portkey-admin-mcp-http`
bin, `npm run start:http` or the Vercel handler), without needing
`MCP_TRANSPORT=http`. The Docker image runs the stdio server unless
`MCP_TRANSPORT=http` is set, and the stdio server ignores the setting and logs
a warning when it's set. The server builds a Portkey service
for that key for that request alone: it is never cached, never stored in the
shared-service memo, and no module-level cache holds a key or a per-key
response (the tool schema caches are keyed by tool name, and the health probe
cache lives on the instance, which `/ready` only builds from the env key). The
header is validated
(16 to 512 printable ASCII characters, no whitespace or control characters, not
the internal sentinel) and a bad value gets a 400 that doesn't echo it. The
16-character floor keeps exact-match scrubbing from mangling every response
with a very short value, and sits above the 10 characters of `[REDACTED]` so a
scrubbed result never grows. The key is masked in upstream error text before it
reaches a log, an error, or a tool result, and again over the final tool
result. That last pass runs before the response-size check, so the cap applies
to what is returned. It scrubs `structuredContent` values and property names
(names that collide after masking get a `#2`, `#3` suffix, so no value is
dropped), the text block rebuilt from them, error message text, and the string
values in `_meta` and in other content blocks (embedded resource text, resource
link URIs and descriptions, annotations). Base64 `data` and `blob` fields in
content blocks are skipped. Field names in the MCP envelope (`content[].type`,
`isError`, `_meta`, and the `ok`, `data` and `error` fields) stay as they are,
so the envelope keeps its shape. Scrubbing stops at depth 64: a deeper subtree
is replaced with `[REDACTED]`. Rate-limit buckets still key on client IP or
auth identity, never on the Portkey key.

The operator's own `PORTKEY_API_KEY` gets the same scrubbing whenever a request
runs on it: stdio, HTTP without caller keys, and the `PORTKEY_CALLER_KEYS=true`
fallback. A request that runs on a caller key scrubs the operator key too, in
results and in transport error logs, since an upstream record can hold it. An
operator key shorter than 16 characters, or the missing-key
placeholder, is skipped, because scrubbing a short value would mangle results.
The operator key is trimmed once where it is read, and a blank value counts as
unset, so the key that is sent and the key that is scrubbed are the same string.
The percent-encoded spelling is matched whatever the case of its hex digits,
including mixed case.

The same masking reaches places outside a tool result. The `changes` diff in a
`dry_run` of `update_config` or `update_guardrail` scrubs each value under its
own key, so userinfo in a replaced URL is masked in `before` and `after` as well
as in `current`. URL userinfo is found the way a WHATWG URL parser finds it:
for `http`, `https`, `ws`, `wss` and `ftp` the authority starts after any run of
`/` and `\` (none included), and tab, LF and CR are skipped, so
`https:///user:pass@host` and `https:\t//user:pass@host` are masked too.
Log reads mask an inline `x-portkey-config` value that opens
with `{` or `[` but isn't valid JSON as `[REDACTED]`, even with zero-width
characters before the brace, and one that holds `{` or `[` after a comma
(`pc-demo, {"api_key":"..."}`). A header or config string whose JSON repeats a
member name is re-serialised rather than returned as is. `get_log` masks
userinfo in URL-named fields such as `request.url`, the MCP integration and
server tools do the same for their `url` fields, and `list_audit_logs` masks
credential-named fields in `request_body`, including the provider `key` of an
integration, provider or virtual key write. Request logs and the oversize-response error scrub
the key from the request path and cap it at 512 characters. A write payload
nested deeper than 64 levels is refused before the `[REDACTED]` marker check
rather than walked.

The caller key is the caller's Portkey credential. It doesn't replace MCP
authentication: bearer or Clerk auth still runs first and gates the endpoint.
Keys travel in a header, so the endpoint must be served over TLS. A malicious
or compromised server operator can read keys that pass through the process, so
callers have to trust the operator; this feature moves authorization to Portkey
per person, it doesn't hide the key from the server.

Evidence: [`tests/caller-key.test.ts`](tests/caller-key.test.ts) (concurrent
isolation, fallback, validation, log and response leak checks) and
[`tests/property-caller-key.test.ts`](tests/property-caller-key.test.ts)
(generated header values against a reference validator, the key planted at
random depth in names and values, envelope shape, the response cap, concurrent
requests through the HTTP app, and the strict flag parser).

### Test, dependency, and release controls

CI applies Biome, unused-code analysis, production and test type checks,
dependency review, unit and contract tests, build verification, MCP protocol
tests, release-readiness checks, and tool-definition quality checks. The release
workflow re-runs CI for the tag, builds a tarball without publication authority,
and passes that exact artifact to an OIDC-enabled npm publish job with provenance.
The MCP Registry publish also uses GitHub OIDC.

The request parsers and the redaction code also get coverage-guided fuzzing
with Jazzer.js. The 31 targets in `fuzz/` cover the request-path and path
segment guards, the Host and Origin allow-list, the private-host guard and
`PORTKEY_BASE_URL` parsing, the caller-key header parser, credential and header
redaction, how a key name is split into words, the walk that refuses a write
payload carrying the redaction marker, exact-value scrubbing of tool results
(percent-encoded keys in any hex case included), log body omission,
`buildQueryString`, `diffJson`, the time-range check, the strict env flag
parsers, tool-domain selection, the tool allow and exclude lists, discover-mode
search, list truncation, bounded response reading, upstream error bodies, the
free-text scrub of credentials in error messages, the audit `request_body`
redaction (repeated and escaped member names included), the
normalised tool result, every registered tool's handling of malformed
arguments, and the input schemas (pagination digit strings, path ids, tool
choice) with the cap and scrub on validation errors, and the usage and rate limit
builders (the merge of an update onto the limits the API returned), the
prompt template format check, `parseConfigValue` (an upstream config that isn't
a JSON object is refused without echoing its text) and the egress allowlist
domain schema.
Each throws when an invariant breaks: an accepted path carries no dot segment,
no host or origin the WHATWG URL parser rejects is accepted, the private-host
guard agrees with a `net.BlockList` of the documented ranges, no planted secret
or key survives redaction in any spelling, a diff replays to its target, an
oversized body is rejected without being buffered, an upstream error body gives
the documented fields and never echoes the API key out of a request error, a
tool name that isn't in the catalog stops startup, every tool result is an
envelope with `ok: false` and a message when `isError` is set, and a tool given
bad input returns an error result instead of throwing. The weekly `Fuzz` workflow runs
each target for 10 minutes, keeps the corpus in the Actions cache and uploads
any crash input. Fuzzing finds bugs but doesn't prove their absence, so it
sits next to the seeded differential and property tests and the mutation run.

The weekly `Mutation` workflow runs Stryker over the security and core files
(auth, the HTTP app and its guards, credential and value redaction, caller
keys, base-URL handling, the base service and discover mode), the MCP server
setup, the tool wrapper, and every service module. It's split into five shards
that run two at a time, and each shard fails below an 85% mutation score.
Surviving mutants are either killed with a new test or recorded, with the
reason they can't change behavior, next to the tests for that file.

Evidence: [`.github/workflows/ci.yml`](.github/workflows/ci.yml),
[`.github/workflows/fuzz.yml`](.github/workflows/fuzz.yml),
[`fuzz/`](fuzz/), [`scripts/fuzz.mjs`](scripts/fuzz.mjs),
[`.github/workflows/mutation.yml`](.github/workflows/mutation.yml),
[`stryker.config.mjs`](stryker.config.mjs),
[`.github/workflows/release.yml`](.github/workflows/release.yml),
[`docs/RELEASE.md`](docs/RELEASE.md), and the public
[release history](https://github.com/CodesWhat/portkey-admin-mcp/releases).

## Residual risk

A stolen Portkey key or authorized MCP identity can perform every operation its
scopes allow. Portkey API changes may create semantic drift before fixtures and
contracts detect it. Some enterprise-only endpoints cannot be live-recorded
with the available test account, as documented in [`ROADMAP.md`](ROADMAP.md).
Operators remain responsible for least-privilege scopes, transport access,
credential rotation, Redis and identity-provider security, and reviewing tool
domains before deployment.
