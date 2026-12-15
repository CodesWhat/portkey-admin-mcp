# Architecture

Portkey Admin MCP is a TypeScript adapter between Model Context Protocol (MCP)
clients and Portkey's Admin API. It exposes the same tool catalog over local
stdio and an optional HTTP transport while keeping API access, validation, and
transport policy in separate layers.

This describes the SDK v2 implementation shipped in 0.15.0. Published 0.14.x retains its
session/replay implementation; use the architecture document from that release.
See [compatibility and recovery](../COMPATIBILITY.md) before upgrading.

## Component map

| Layer              | Main code                                     | Responsibility                                                                                                                  |
| ------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Entrypoints        | `src/index.ts`, `src/server.ts`               | Start the stdio or HTTP transport and own process shutdown.                                                                     |
| MCP server         | `src/lib/mcp-server.ts`                       | Create an MCP server, register its workflow resource and prompt, select tool domains, and connect tools to one service facade.  |
| Runbook prompts    | `src/lib/runbook-prompts.ts`                  | Register the key-rotation, workspace-audit, and error-investigation runbook prompts when their required tools exist.            |
| Tool adapters      | `src/tools/*.tools.ts`                        | Define MCP schemas and annotations, validate tool input, call a domain service, and curate the MCP result.                      |
| Service clients    | `src/services/*.service.ts`                   | Map typed domain operations to Portkey Admin API paths and response contracts.                                                  |
| HTTP client base   | `src/services/base.service.ts`                | Validate the upstream URL, attach the Portkey API key, apply timeouts, encode requests, and normalize upstream errors.          |
| HTTP runtime       | `src/lib/http-app.ts`                         | Host per-request modern and legacy Streamable HTTP MCP plus health and authorization metadata endpoints.                        |
| Security and state | `src/lib/auth.ts`, `security.ts`, `limits.ts` | Enforce authentication, origin and network policy, request limits, concurrency bounds, and optional shared Redis rate limiting. |
| Contracts          | `src/schemas/contracts/`                      | Validate the current Portkey response shapes used by contract tests.                                                            |

## Request flow

1. An MCP client connects through dual-era `serveStdio` or `createMcpHandler` via the Node HTTP adapter.
2. `createMcpServer()` registers all 23 tool domains, or the subset allowed by
   `PORTKEY_TOOL_DOMAINS`. `PORTKEY_TOOLS` (allowlist) and `PORTKEY_TOOLS_EXCLUDE`
   (denylist, wins) then filter by exact tool name, and with `PORTKEY_READ_ONLY=true`
   only the tools whose resolved `readOnlyHint` annotation is `true` remain. Names are
   validated against the full catalog at startup, so an unknown name stops the server.
   With `PORTKEY_TOOL_MODE=discover`, the filtered set isn't registered on the MCP
   server. `src/tools/discover.ts` registers it on an internal `McpServer` that
   never connects to a transport, through the same `registerAllTools` path and so the
   same wrapped handlers, then registers only `search_tools`, `describe_tool` and
   `call_tool` on the public server. `call_tool` runs the registry's own input
   validation, handler and output validation, so a dispatched call behaves like a
   direct one. Full mode never builds a registry.
3. The MCP SDK enforces a 10,000-element budget across nested array elements and
   object members before validating a tool call against its Zod input schema.
   The shared tool wrapper adds the standard success/error envelope and annotations.
4. The tool callback calls its domain client on the shared `PortkeyService`
   facade.
5. `BaseService` builds the authenticated HTTPS request to the configured
   Portkey API, then the domain service validates or normalizes the response.
   It reads the response body through a byte-counting reader capped at 8 MiB
   (`PORTKEY_MAX_UPSTREAM_BODY_BYTES`) and fails with an explicit error above it.
6. The tool adapter returns a compact MCP result instead of forwarding the raw
   Admin API response. The shared tool wrapper measures the serialized result
   (text block after JSON escaping, plus `structuredContent`) and replaces one
   over 4 MiB (`PORTKEY_MAX_TOOL_RESULT_BYTES`). A list result is cut to the
   largest prefix of items that fits, with a notice and a continuation hint;
   anything else becomes an explicit error. The upstream body limit never
   truncates. A malformed value for either stops startup.

The Portkey API key is used only by the service layer. Tool results, logs, MCP
request metadata, and service-cache identifiers do not expose the raw key.

With `PORTKEY_CALLER_KEYS=true` (HTTP only), `createMcpHandler`'s request
handler reads `x-portkey-api-key`, validates it (`src/lib/caller-key.ts`), and
passes it to `createMcpServer({ portkeyApiKey })`. That builds a `PortkeyService`
for the key for that request only. It bypasses `getSharedPortkeyService`, so the
key is never memoized, and the tool wrapper masks it in tool results and error
text. With no header the request uses the shared service built from
`PORTKEY_API_KEY`; with neither it gets a 401 JSON-RPC error.
`PORTKEY_CALLER_KEYS=required` drops that fallback: a request without the
header gets the 401 even when `PORTKEY_API_KEY` is set.

## Transport boundaries

The stdio entrypoint is intended for a local MCP client and relies on the
client's process boundary. The HTTP entrypoint is a network service and adds a
separate policy boundary:

- bearer-token or Clerk JWT authentication (Clerk is deprecated: removed in 0.17.0, no earlier than 2027-01-31);
- allowed-origin, host, and public-base-URL validation;
- body-size, request-rate, and active-request limits;
- a fresh MCP server for each modern or legacy HTTP request;
- shared Redis rate limiting without persisted MCP responses; and
- readiness and graceful-shutdown handling.

HTTP authentication is a server access gate, not Portkey tenant
impersonation. Unless `PORTKEY_CALLER_KEYS` is on, all authenticated principals
use the same configured `PORTKEY_API_KEY` and can invoke any enabled tool and
scope that credential grants. Different trust levels require separate instances
or deployments with separately scoped Portkey credentials and
`PORTKEY_TOOL_DOMAINS` allowlists, or per-caller Portkey keys. A caller key
doesn't replace server auth; both apply.

The upstream `PORTKEY_BASE_URL` must be HTTPS unless both development-only
private-network opt-ins are set. Public model-pricing requests use Portkey's
public catalog origin and omit the tenant API key.

## Change boundaries

- Add or change Portkey API behavior in the matching domain service first.
- Keep MCP naming, input validation, output curation, and annotations in the
  matching tool module.
- Register a new domain in `src/tools/index.ts` and expose its client through
  `src/services/index.ts`.
- Put cross-cutting transport, authentication or request-lifecycle behavior in
  `src/lib/`, not in individual tools.

`tests/contract*.test.ts` protect API shapes, the tool suites exercise MCP
callbacks, the service and library suites cover the internal boundaries, and
`tests/mcp-e2e.test.ts` verifies the built server through MCP.

Static catalog and discovery results use a private 60-second cache hint on the
modern wire. Change-notification capabilities are disabled because no events are
emitted. GET replay and DELETE session operations return 405 after the same
authentication and Origin checks as POST.
