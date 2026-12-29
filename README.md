<div align="center">

<img src="./assets/portkey-balloon-spin-light.webp" alt="Portkey Admin MCP icon" width="180" height="180">

<h1>Portkey Admin MCP Server</h1>

**The [Portkey](https://portkey.ai/) Admin API as an MCP server: 227 tools across prompts, configs, keys, analytics, governance, deployments, and more.**

Website: [portkey.codeswhat.com](https://portkey.codeswhat.com/). Docs: [portkey.codeswhat.com/docs](https://portkey.codeswhat.com/docs/).

</div>

<p align="center">
  <a href="https://www.npmjs.com/package/portkey-admin-mcp"><img src="https://img.shields.io/npm/v/portkey-admin-mcp.svg" alt="npm version"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D24-brightgreen.svg" alt="Node.js"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://github.com/CodesWhat/portkey-admin-mcp/actions/workflows/ci.yml"><img src="https://github.com/CodesWhat/portkey-admin-mcp/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://securityscorecards.dev/viewer/?uri=github.com/CodesWhat/portkey-admin-mcp"><img src="https://img.shields.io/ossf-scorecard/github.com/CodesWhat/portkey-admin-mcp?label=openssf+scorecard&style=flat" alt="OpenSSF Scorecard"></a>
  <a href="https://www.bestpractices.dev/projects/14031"><img src="https://www.bestpractices.dev/projects/14031/badge" alt="OpenSSF Best Practices"></a>
  <a href="https://qlty.sh/gh/CodesWhat/projects/portkey-admin-mcp"><img src="https://qlty.sh/gh/CodesWhat/projects/portkey-admin-mcp/maintainability.svg" alt="Maintainability"></a>
  <a href="https://codecov.io/gh/CodesWhat/portkey-admin-mcp"><img src="https://codecov.io/gh/CodesWhat/portkey-admin-mcp/graph/badge.svg" alt="Code Coverage"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/portkey-admin-mcp"><img src="https://img.shields.io/npm/dm/portkey-admin-mcp.svg" alt="npm downloads"></a>
  <a href="https://github.com/punkpeye/awesome-mcp-servers"><img src="https://awesome.re/mentioned-badge.svg" alt="Mentioned in Awesome MCP Servers"></a>
  <a href="https://registry.modelcontextprotocol.io/v0/servers?search=io.github.CodesWhat/portkey-admin-mcp"><img src="https://img.shields.io/badge/MCP-Registry-blue" alt="MCP Registry"></a>
  <a href="https://github.com/sponsors/CodesWhat"><img src="https://img.shields.io/badge/Sponsor-ea4aaa?logo=githubsponsors&logoColor=white" alt="Sponsor"></a>
</p>

<hr>

> [!IMPORTANT]
> **Active compatibility development.** Palo Alto Networks completed its Portkey acquisition on 2026‑05‑29 and now presents Portkey as the core of Prisma AIRS AI Gateway. The Portkey Admin API remains live, and its official OpenAPI and product changelog continued adding control-plane surfaces through October 2026; this project has therefore resumed API-coverage work. It targets the Portkey-compatible API (`x-portkey-api-key`), not Prisma AIRS/Strata Cloud Manager directly. Palo Alto now publishes a Prisma AIRS management specification, but it uses different authentication, multiple management bases, and a smaller domain set, so it is not a `PORTKEY_BASE_URL` swap. See the short [Prisma AIRS interoperability guide](./docs/PRISMA_AIRS_INTEROPERABILITY.md) for the supported side-by-side model and adapter criteria.

<h2 align="center">Contents</h2>

- [Documentation](#documentation)
- [Quick start](#quick-start)
- [What you can do](#what-you-can-do)
- [API key scopes](#api-key-scopes)
- [HTTP server (experimental)](#http-server)
- [Architecture](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/docs/ARCHITECTURE.md)
- [Distribution and directories](./docs/DISTRIBUTION.md)
- [Prisma AIRS interoperability](./docs/PRISMA_AIRS_INTEROPERABILITY.md)
- [Verify a release](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/docs/VERIFY_RELEASE.md)
- [Development](#development)
- [Roadmap](#roadmap)
- [Community](#community)
- [Star history](#star-history)
- [Built with](#built-with)
- [Contributing](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/CONTRIBUTING.md)
- [Governance](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/GOVERNANCE.md)
- [Security assurance](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/SECURITY-ASSURANCE.md)
- [Full tool list (ENDPOINTS.md)](./ENDPOINTS.md)

<hr>

<h2 align="center" id="documentation">Documentation</h2>

| Resource                       | Link                                                                                                                                                                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tool reference                 | [ENDPOINTS.md](./ENDPOINTS.md)                                                                                                                                                                                                                                                       |
| Compatibility and deprecations | [COMPATIBILITY.md](./COMPATIBILITY.md)                                                                                                                                                                                                                                               |
| Changelog                      | [CHANGELOG.md](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/CHANGELOG.md)                                                                                                                                                                                                |
| Roadmap                        | [ROADMAP.md](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/ROADMAP.md)                                                                                                                                                                                                    |
| Architecture                   | [Architecture](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/docs/ARCHITECTURE.md)                                                                                                                                                                                        |
| Deployment                     | [HTTP configuration](#http-server), [Vercel guide](./docs/VERCEL_DEPLOYMENT.md)                                                                                                                                                                                                      |
| Distribution                   | [Directories and release records](./docs/DISTRIBUTION.md), [verify a release](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/docs/VERIFY_RELEASE.md)                                                                                                                       |
| Prisma AIRS                    | [Interoperability guide](./docs/PRISMA_AIRS_INTEROPERABILITY.md)                                                                                                                                                                                                                     |
| Contributing and governance    | [CONTRIBUTING.md](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/CONTRIBUTING.md), [GOVERNANCE.md](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/GOVERNANCE.md), [Code of Conduct](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/CODE_OF_CONDUCT.md) |
| Security                       | [Reporting policy](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/SECURITY.md), [assurance case](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/SECURITY-ASSURANCE.md)                                                                                           |

<hr>

<h2 align="center" id="quick-start">Quick start</h2>

You need a **Portkey API key** with appropriate scopes. Get one from your [Portkey dashboard](https://app.portkey.ai/) under API Keys.

Since 0.15.0 the server uses MCP SDK v2 and serves protocol revision `2026-07-28` and
older clients on the same endpoint. Over stdio, a first message carrying the
`2026-07-28` `_meta` envelope gets the new revision; a bare `initialize` gets
`2025-11-25`. It retires HTTP sessions and replay;
obsolete settings warn and are ignored. See
[compatibility and deprecations](./COMPATIBILITY.md) before upgrading from 0.14.x.

### Claude Desktop (one-click)

Download `portkey-admin-mcp-<version>.mcpb` from the [latest GitHub Release](https://github.com/CodesWhat/portkey-admin-mcp/releases/latest) and open it. Claude Desktop (and any other MCPB host) asks for your Portkey API key during install and stores it in the OS secret store. The bundle includes its dependencies and declares Node 24 or newer as its runtime.

### Claude Code

```bash
claude mcp add -e PORTKEY_API_KEY=your_key portkey-admin -- npx -y portkey-admin-mcp
```

### Cursor / Windsurf

Add to your MCP config (Cursor: `.cursor/mcp.json` or `~/.cursor/mcp.json`; Windsurf: `~/.codeium/windsurf/mcp_config.json`):

```json
{
	"mcpServers": {
		"portkey-admin": {
			"command": "npx",
			"args": ["-y", "portkey-admin-mcp"],
			"env": {
				"PORTKEY_API_KEY": "your_api_key"
			}
		}
	}
}
```

### VS Code

VS Code's `.vscode/mcp.json` uses a top-level `servers` key and needs a `type`:

```json
{
	"servers": {
		"portkey-admin": {
			"type": "stdio",
			"command": "npx",
			"args": ["-y", "portkey-admin-mcp"],
			"env": {
				"PORTKEY_API_KEY": "your_api_key"
			}
		}
	}
}
```

VS Code caps a single chat request at 128 enabled tools, and this server exposes 227.
Set `PORTKEY_TOOL_DOMAINS` in the server's `env` (for example `"PORTKEY_TOOL_DOMAINS": "prompts,analytics"`) to narrow the set below that limit.

### Run directly

```bash
PORTKEY_API_KEY=your_key npx -y portkey-admin-mcp
```

`--help` lists the main environment variables and `--version` prints the version. Neither needs an API key.

To expose only a focused subset of tools in stdio clients, set `PORTKEY_TOOL_DOMAINS`:

```bash
PORTKEY_API_KEY=your_key \
PORTKEY_TOOL_DOMAINS=prompts,analytics \
npx -y portkey-admin-mcp
```

Scoping domains is also the biggest lever on context cost, not just access. `tools/list`
returns every tool in a single response with no `nextCursor`, and the complete
227-tool catalog is roughly 620 KB of JSON. Narrowing to the domains a client
actually needs cuts that roughly proportionally.

### Read-only mode

Set `PORTKEY_READ_ONLY=true` to register only the read tools, so an agent can inspect
an organisation but can't change it:

```bash
PORTKEY_API_KEY=your_key \
PORTKEY_READ_ONLY=true \
npx -y portkey-admin-mcp
```

The filter runs at registration on each tool's resolved `readOnlyHint` annotation, the
same one `tools/list` shows. Every tool starts from defaults inferred from its name: the
prefixes `get_`, `list_`, `validate_`, `render_` and `download_` infer
`readOnlyHint: true`, and every other name infers `false`. A tool's own annotations, when
valid, override those defaults key by key, so `ping_deployment` registers on its explicit
`readOnlyHint: true`, and a tool whose annotations omit `readOnlyHint` keeps the inferred
one. Annotations that fail validation are dropped and the name defaults stand. Only
tools whose resolved hint is `true` register. Excluded tools
never appear in `tools/list`, and calling one returns the usual unknown-tool error. It
applies to stdio and HTTP alike and runs after domain filtering, so
`PORTKEY_TOOL_DOMAINS` and `?tools=` intersect with it. That leaves 112 of the 227
tools. `true`, `false`, `1` and `0` are accepted in any case; any other value, such as
`yes`, stops startup with an error instead of leaving write tools exposed. If
`PORTKEY_TOOL_DOMAINS` and read-only mode together leave no tools (for example `tracing`
with `PORTKEY_READ_ONLY=true`), startup logs one warning that the server exposes no tools.

Read-only mode limits what this server registers. It doesn't change what the Portkey
API key itself is allowed to do, so keep using a least-privileged key too.

### Choosing tools

To pick individual tools rather than whole domains, use two comma-separated lists of
exact tool names:

```bash
PORTKEY_API_KEY=your_key \
PORTKEY_TOOLS=list_prompts,get_prompt,render_prompt \
npx -y portkey-admin-mcp
```

`PORTKEY_TOOLS` is an allowlist: only those tools register. `PORTKEY_TOOLS_EXCLUDE` is a
denylist: everything registers except those tools. Spaces around names and empty entries
are ignored, and unset or empty means the list is off.

All the filters combine as an intersection, in this order:

```
registered = (tools in the enabled domains)
           ∩ (PORTKEY_TOOLS, or every tool if unset)
           − PORTKEY_TOOLS_EXCLUDE
           ∩ (read tools only, if PORTKEY_READ_ONLY is on)
```

Exclude always wins over the allowlist, and read-only always wins over both, so the
allowlist can't bring back a write tool. A name in `PORTKEY_TOOLS` that sits outside the
enabled domains, or is a write tool under read-only mode, just isn't registered, and
startup logs the write tools it dropped. HTTP `?tools=` still selects domains per
request, and the lists apply on top of it.

Names are checked against the full catalog at startup. An unknown name, such as a typo,
stops startup with an error that lists it, so the server never runs with a different set
than you asked for. Startup also fails when these name lists leave no tools. (A domain or read-only selection that leaves none only logs a warning.) When either list
is set, the server instructions say only a subset of tools is enabled.

### Low-context mode

The full catalog is about 620 KB of `tools/list`, which is too much for a client with a
small context window. Set `PORTKEY_TOOL_MODE=discover` and the server lists three tools
instead, about 2 KB:

```bash
PORTKEY_API_KEY=your_key \
PORTKEY_TOOL_MODE=discover \
npx -y portkey-admin-mcp
```

- `search_tools` takes `query` (at most 500 characters) and an optional `limit`, 1 to 50, default 20. Every word
  has to match the tool's name, title, description or domain, and name matches rank
  first. It returns `name`, `title`, a one-sentence `summary`, `domain` and `readOnly`
  for each hit, plus the `total`.
- `describe_tool` takes a tool `name` and returns its description, annotations and the
  same JSON input schema `tools/list` shows in full mode.
- `call_tool` takes a tool `name` and its `arguments` and runs it. The result is the
  tool's own result, unchanged.

The tools behind `call_tool` are the ones full mode would have registered, after
`PORTKEY_TOOL_DOMAINS`, `?tools=`, `PORTKEY_TOOLS`, `PORTKEY_TOOLS_EXCLUDE` and
`PORTKEY_READ_ONLY`. A tool those filters leave out can't be found, described or called;
asking for one returns the same `Tool <name> not found` error full mode gives. `call_tool`
runs each tool's real handler, so argument validation, secret redaction, the result size
cap and error text match a direct call. It's annotated `readOnlyHint: false` and
`destructiveHint: true` because it can reach write tools, and `readOnlyHint: true` only
when read-only mode is on. In discover mode every write goes through the single
`call_tool`, so a client that auto-approves by tool name approves them all. Set
`PORTKEY_READ_ONLY=true` if you use auto-approve.

`full` is the default and leaves the tool list as it was. The value is case-insensitive;
anything other than `full` or `discover` stops startup with an error. It applies to stdio
and HTTP alike.

<details>
<summary><strong>Build from source</strong></summary>

```bash
git clone https://github.com/CodesWhat/portkey-admin-mcp.git
cd portkey-admin-mcp
npm install && npm run build
```

Then use this config:

```json
{
	"mcpServers": {
		"portkey-admin": {
			"command": "node",
			"args": ["/path/to/portkey-admin-mcp/build/index.js"],
			"env": {
				"PORTKEY_API_KEY": "your_api_key"
			}
		}
	}
}
```

</details>

<hr>

<h2 align="center" id="what-you-can-do">What you can do</h2>

| Category               | Tools | Examples                                                                                                                                             |
| ---------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Prompts**            | 14    | Create, version, render, execute, migrate, promote prompts                                                                                           |
| **Prompt Partials**    | 7     | Reusable prompt fragments with versioning                                                                                                            |
| **Prompt Labels**      | 5     | Organize prompt versions (production, staging, dev)                                                                                                  |
| **Configs**            | 6     | Gateway routing, caching, retry, loadbalancing                                                                                                       |
| **Deployments**        | 6     | Register, inspect, update, archive, and ping self-hosted Gateways                                                                                    |
| **API Keys**           | 6     | Create, rotate, and manage scoped API keys                                                                                                           |
| **Secret References**  | 5     | Manage AWS, Azure, and HashiCorp external-secret references                                                                                          |
| **Virtual Keys**       | 5     | Manage provider access keys                                                                                                                          |
| **Collections**        | 5     | Group prompts by app or project                                                                                                                      |
| **Providers**          | 5     | Manage AI provider configurations                                                                                                                    |
| **Integrations**       | 11    | Provider integrations, model pricing, models, workspace access                                                                                       |
| **MCP Integrations**   | 10    | External MCP tool integrations                                                                                                                       |
| **MCP Servers**        | 12    | MCP server registry, capabilities, and live connections                                                                                              |
| **Guardrails**         | 14    | LLM and MCP-tool policies, server mappings, organisation defaults, workspace exclusions                                                              |
| **Access Policies**    | 5     | Allow/deny users, groups, and agents access to MCP tools and provider models                                                                         |
| **Egress Allowlist**   | 5     | Organisation trust for custom outbound hosts                                                                                                         |
| **Organisation**       | 31    | Organisation settings, enforcement policies, security and encryption settings, sign-in and SSO, JWT, login domains, SCIM settings and group mappings |
| **Usage Limits**       | 7     | Cost and token consumption limits                                                                                                                    |
| **Rate Limits**        | 5     | Request frequency controls                                                                                                                           |
| **Analytics**          | 25    | Cost, latency, errors, tokens, cache, feedback, provider, MCP, A2A, and workspace groups; organisation scope and workspace exclusions                |
| **Logging**            | 11    | Log retrieval, ingestion, export, and field restrictions                                                                                             |
| **Tracing**            | 2     | Feedback creation and updates on traces                                                                                                              |
| **Users & Workspaces** | 24    | User management, invites, workspace members, SCIM group mappings                                                                                     |
| **Audit**              | 1     | Audit log access                                                                                                                                     |

**227 tools total across 23 tool domains.** See [ENDPOINTS.md](./ENDPOINTS.md) for the full list with descriptions.

Portkey's newer product language increasingly presents provider credentials as
Providers, while the current Admin API still exposes both `/virtual-keys` and
`/providers`. This server keeps both domains: Virtual Keys manage provider access
credentials, and Providers manage workspace provider configurations.

### Prompts

The server also publishes MCP prompts that clients can offer as slash commands or templates. Each runbook renders a step-by-step plan that uses only tools from this server, and tells the agent to stay within the tool domains the server is configured with. A runbook is listed when every tool it requires is registered, so `PORTKEY_READ_ONLY=true` hides `rotate_api_key_runbook` (it requires `rotate_api_key`), and a `PORTKEY_TOOL_DOMAINS` subset hides each runbook whose required tools fall outside it. Optional tools only serve one step each: when one isn't registered, the prompt leaves that step out, renumbers the rest, and never names the missing tool. For example, `PORTKEY_TOOL_DOMAINS=analytics` still lists `investigate_errors_runbook`, without the `get_log` step and the workspace slug lookup. `time_range` takes one line of plain text up to 80 characters, with no control, line-separator or invisible format characters.

| Prompt                        | Arguments                                                  | What it does                                                                                                                  |
| ----------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `plan_portkey_admin_workflow` | `task`, optional `area`                                    | Plans a safe Portkey admin task and attaches the workflow guide.                                                              |
| `rotate_api_key_runbook`      | `api_key_id`, optional `workspace_id`                      | Confirms the key, checks recent usage, rotates it, verifies it, and lists the consumers to update before the old key expires. |
| `audit_workspace_runbook`     | `workspace_id`                                             | Read-only audit of members, keys, limits, configs, guardrails, and audit logs, ending in a findings report.                   |
| `investigate_errors_runbook`  | optional `time_range`, `workspace_id`, `provider`, `model` | Reads error rate, status codes, and stacks, localises by provider and model, then summarises causes and next actions.         |

<hr>

<h2 align="center" id="api-key-scopes">API key scopes</h2>

Most tools work with a **workspace-scoped service key** that has Select All permissions enabled. That covers prompts, configs, virtual/API keys, providers, guardrails, workspace integrations, MCP servers, rate/usage limits, logs, prompt completions, and workspace user management.

If a tool returns a `403` with Portkey error `AB03`, your key is missing a scope. The endpoint isn't broken.

<details>
<summary><strong>Enterprise-gated tools and other scope requirements</strong></summary>

### Enterprise-gated tools (59)

The following tools require an **organisation-level scope that is only available on Portkey Enterprise plans**. They return `403 You do not have enough permissions to execute this request` on workspace plans. Their descriptions include an `Enterprise-gated. Returns 403 on non-Enterprise Portkey plans.` suffix so MCP clients know upfront.

| Area                        | Tools                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Required scope                                                                |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Analytics (25)              | `get_cost_analytics`, `get_request_analytics`, `get_token_analytics`, `get_latency_analytics`, `get_error_analytics`, `get_error_rate_analytics`, `get_cache_hit_latency`, `get_cache_hit_rate`, `get_cache_summary`, `get_users_analytics`, `get_error_stacks_analytics`, `get_error_status_codes_analytics`, `get_user_requests_analytics`, `get_rescued_requests_analytics`, `get_feedback_analytics`, `get_feedback_models_analytics`, `get_feedback_scores_analytics`, `get_feedback_weighted_analytics`, `get_analytics_group_users`, `get_analytics_group_models`, `get_analytics_group_metadata`, `get_analytics_group_providers`, `get_analytics_group_mcp`, `get_analytics_group_a2a`, `get_analytics_group_workspaces` | org-level `analytics.view`                                                    |
| Deployments (6)             | `list_deployments`, `register_deployment`, `get_deployment`, `update_deployment`, `archive_deployment`, `ping_deployment`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Enterprise deployment administration                                          |
| Audit                       | `list_audit_logs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `audit_logs.list`                                                             |
| Org-level integrations      | `get_integration`, `list_integration_models`, `list_integration_workspaces`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `organisation_integrations.read`                                              |
| Org-level users             | `list_all_users`, `get_user`, `get_user_stats`, `list_user_invites`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `organisation_users.list` / `organisation_users.read`                         |
| Organisation guardrails (6) | `get_organisation_defaults`, `update_organisation_defaults`, `list_input_guardrail_workspace_exclusions`, `update_input_guardrail_workspace_exclusions`, `list_output_guardrail_workspace_exclusions`, `update_output_guardrail_workspace_exclusions`                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `organisation_settings.read/update` and `organisation_exclusions.list/update` |
| Log exports (9)             | `create_log_export`, `list_log_exports`, `get_log_export`, `start_log_export`, `cancel_log_export`, `delete_log_export`, `download_log_export`, `update_log_export`, `get_log_export_field_restrictions`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Enterprise Logs Export + `logs.export`                                        |
| SCIM groups (4)             | `list_scim_groups`, `list_scim_workspace_mappings`, `create_scim_workspace_mapping`, `delete_scim_workspace_mapping`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | SCIM enabled + organisation admin access                                      |
| Organisation security (1)   | `update_encryption_settings`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `organisation_security.update`                                                |

### Other scope requirements

| Feature                                                 | Required                                                    |
| ------------------------------------------------------- | ----------------------------------------------------------- |
| Prompt completions (`run_prompt_completion`)            | `completions.write` scope + billing metadata (`app`, `env`) |
| Org-level service API key creation via `create_api_key` | `organisation_service_api_keys.create` (Enterprise)         |

</details>

<hr>

<h2 align="center" id="http-server">HTTP server (experimental)</h2>

> **Status**: The HTTP transport works locally and is covered by the integration test suite, but it is a proof of concept. There is **no hosted version** of this server, and hosted deployment is not currently a goal. Use stdio (npx) as the supported transport.

The server supports Streamable HTTP for remote access:

HTTP authentication controls access to the server, but it does not impersonate
separate Portkey tenants. By default all authenticated principals use the same
configured `PORTKEY_API_KEY` and can invoke any enabled tool and scope that
credential grants. Run separate instances or deployments with separately scoped
Portkey credentials and `PORTKEY_TOOL_DOMAINS` allowlists for different trust
levels, or turn on [per-caller Portkey keys](#per-caller-portkey-keys-http) so
each caller brings their own.

```bash
PORTKEY_API_KEY=your_key \
MCP_HOST=127.0.0.1 \
MCP_PORT=3000 \
MCP_PUBLIC_BASE_URL=https://mcp.example.com \
MCP_AUTH_MODE=bearer \
MCP_AUTH_TOKEN=your_secret \
node build/server.js
```

Or via npx (the `portkey-admin-mcp` package includes the HTTP binary):

```bash
PORTKEY_API_KEY=your_key MCP_AUTH_MODE=bearer MCP_AUTH_TOKEN=your_secret \
  npx -y -p portkey-admin-mcp portkey-admin-mcp-http
```

For local-only HTTP use, leave `MCP_HOST` at its default `127.0.0.1`. Set `MCP_HOST=0.0.0.0` only when you intentionally need to accept connections from outside the local machine, such as Docker or a reverse proxy on another interface.

### Per-caller Portkey keys (HTTP)

Set `PORTKEY_CALLER_KEYS=true` and each caller can send their own Portkey API
key, so Portkey's own RBAC and audit trail apply per person instead of
everyone sharing one `PORTKEY_API_KEY`. It's off by default and HTTP only;
the stdio server ignores it and logs a warning. The HTTP server applies it
whether or not `MCP_TRANSPORT` is set.

```bash
curl https://mcp.example.com/mcp \
  -H "Authorization: Bearer $MCP_AUTH_TOKEN" \
  -H "x-portkey-api-key: $MY_PORTKEY_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

- The value must be 16 to 512 printable ASCII characters with no whitespace or
  control characters. Anything else gets a 400 and the value is never echoed.
  The 16-character floor is there because the key is scrubbed from results by
  exact match, and a very short value would mangle every response.
- No header means the server falls back to `PORTKEY_API_KEY`. If that isn't set
  either, the request gets a 401 JSON-RPC error saying a key is required. With
  the flag on, `PORTKEY_API_KEY` is optional at startup.
- With `true` and `PORTKEY_API_KEY` set, a caller who leaves the header out
  doesn't get an error. They use the operator key, with the operator's access
  and audit identity. Set `PORTKEY_CALLER_KEYS=required` (any case) to close
  that: a request without `x-portkey-api-key` gets the same 401 JSON-RPC error
  as having neither key, even when `PORTKEY_API_KEY` is set. `PORTKEY_API_KEY`
  isn't needed at startup in that mode, and startup logs `callerKeys` as
  `"required"`. `required` is the only mode that isolates callers: with `true`
  and `PORTKEY_API_KEY` set, startup logs a warning that callers without the
  header use the operator key.
- With the flag off, the header is ignored.
- Each request with a caller key gets its own service for that key, built for
  that request only. The key is never cached, logged, or returned in a tool
  result, an error message, or a status page. An upstream error body that
  echoes it is masked before it reaches a log or a result. In a result it is
  masked in the payload only (`structuredContent` values and property names,
  the text block built from them, and error message text, plus string values in
  `_meta` and in non-text content blocks such as embedded resource text, but not
  base64 `data` or `blob`), so the MCP envelope fields such as `content[].type`
  and `isError` are never rewritten. The percent-encoded form of the key is
  masked as well as the raw one, whatever the case of the hex digits. If two
  property names mask to the same text, the later ones get a `#2`, `#3`
  suffix so no value is lost. The operator's `PORTKEY_API_KEY` is scrubbed the
  same way for callers, since an upstream record can hold it. Credentials
  echoed in upstream error text (`api_key=...`, bearer values, URL
  `user:password@`) are masked, and validation errors are bounded to 20 issues
  and 2000 characters.
- The caller key is the caller's Portkey credential. It doesn't replace the
  server's own `MCP_AUTH_MODE` auth, which still gates the endpoint, and rate
  limits still key on client IP or auth identity.

The key travels in a request header, so serve the endpoint over TLS. The server
holds a key only for the length of the request, but a malicious or compromised
operator could still read keys in transit through the process, so callers must
trust whoever runs the server.

<details>
<summary><strong>Full environment variable reference</strong></summary>

| Variable                                                                         | Default                                | Description                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PORTKEY_API_KEY`                                                                | (required)                             | Your Portkey API key. Optional only in HTTP mode with `PORTKEY_CALLER_KEYS` on (stdio always needs it). Leading and trailing whitespace is trimmed, and a blank value counts as unset                                                                                                                                                                                                                                                            |
| `PORTKEY_BASE_URL`                                                               | `https://api.portkey.ai/v1`            | Portkey Admin API base URL. An empty or blank value falls back to the default. Prisma AIRS/SCM URLs are not compatible; credentialed requests never auto-follow redirects. A host with trailing dots, such as `127.1..`, is judged by its canonical IPv4 form, so it is blocked like `127.1.` unless the private opt-in is set                                                                                                                   |
| `PORTKEY_ALLOW_PRIVATE_BASE_URL`                                                 | None                                   | Set to `true` to allow a literal loopback/private `PORTKEY_BASE_URL`                                                                                                                                                                                                                                                                                                                                                                             |
| `PORTKEY_ALLOW_INSECURE_HTTP`                                                    | None                                   | Separately set to `true` only when a trusted self-hosted gateway cannot use HTTPS                                                                                                                                                                                                                                                                                                                                                                |
| `PORTKEY_CALLER_KEYS`                                                            | `false`                                | HTTP only. `true` or `1` lets each caller send their own Portkey key in the `x-portkey-api-key` header; `false` or `0` turns it off; `required` (any case) also refuses a request that sends no key, even when `PORTKEY_API_KEY` is set. Any other value stops startup. Stdio ignores it. See [per-caller Portkey keys](#per-caller-portkey-keys-http)                                                                                           |
| `PORTKEY_MAX_UPSTREAM_BODY_BYTES`                                                | `8388608` (8 MiB)                      | Largest Portkey API response body the server will read. A larger response fails the call with an explicit error instead of being truncated. Positive integer, up to 1073741824                                                                                                                                                                                                                                                                   |
| `PORTKEY_MAX_TOOL_RESULT_BYTES`                                                  | `4194304` (4 MiB)                      | Largest serialized tool result the server will return, counting the text block (JSON-escaped) and `structuredContent`. A larger list result is cut to the items that fit, plus a second text block (also `_meta["portkey/truncated"]`) with `returned`, `available` and a `continuation` hint; any other larger result becomes an explicit error. Positive integer, up to 1073741824                                                             |
| `PORTKEY_TOOL_DOMAINS`                                                           | None                                   | Server-side allowlist of the 23 domains: `users`, `workspaces`, `configs`, `deployments`, `keys`, `collections`, `prompts`, `analytics`, `guardrails`, `limits`, `audit`, `labels`, `partials`, `tracing`, `logging`, `providers`, `secret-references`, `integrations`, `mcp-integrations`, `mcp-servers`, `access-policies`, `egress-allowlist`, `organisation`. HTTP `?tools=` may narrow it but cannot expand it. Unset enables every domain. |
| `MCP_TOOL_DOMAINS`                                                               | None                                   | Fallback for `PORTKEY_TOOL_DOMAINS`, used only when that is unset                                                                                                                                                                                                                                                                                                                                                                                |
| `PORTKEY_READ_ONLY`                                                              | None                                   | Set to `true` (or `1`) to register only tools annotated `readOnlyHint: true`, in stdio and HTTP. `false`/`0`, unset or empty leave every tool on; any other value stops startup with an error. Combines with `PORTKEY_TOOL_DOMAINS` as an intersection. See [Read-only mode](#read-only-mode)                                                                                                                                                    |
| `PORTKEY_TOOLS`                                                                  | None                                   | Comma-separated allowlist of exact tool names. Only those tools register. Unset or empty leaves every tool on. An unknown name stops startup. Combines with `PORTKEY_TOOL_DOMAINS`, `PORTKEY_TOOLS_EXCLUDE` and `PORTKEY_READ_ONLY` as an intersection; it can't re-add a write tool under read-only mode. See [Choosing tools](#choosing-tools)                                                                                                 |
| `PORTKEY_TOOLS_EXCLUDE`                                                          | None                                   | Comma-separated denylist of exact tool names. Those tools never register, and it wins over `PORTKEY_TOOLS`. Same parsing and unknown-name check. Startup also fails if the lists leave no tools. See [Choosing tools](#choosing-tools)                                                                                                                                                                                                           |
| `PORTKEY_TOOL_MODE`                                                              | `full`                                 | `full` lists every registered tool. `discover` lists only `search_tools`, `describe_tool` and `call_tool`, a few KB instead of about 620 KB, and runs the filtered set through `call_tool`. Case-insensitive; unset or empty means `full`, and any other value stops startup with an error. Applies to stdio and HTTP. See [Low-context mode](#low-context-mode)                                                                                 |
| `MCP_TRANSPORT`                                                                  | `stdio`                                | `stdio` or `http`; the Docker image picks its entrypoint from this (set `http` for the HTTP server)                                                                                                                                                                                                                                                                                                                                              |
| `MCP_HOST`                                                                       | `127.0.0.1`                            | Bind address                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `MCP_PORT`                                                                       | `3000`                                 | Port                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `PORT`                                                                           | None                                   | Port override; takes precedence over `MCP_PORT` when set                                                                                                                                                                                                                                                                                                                                                                                         |
| `MCP_PUBLIC_BASE_URL`                                                            | None                                   | Public absolute base URL to advertise from `/auth/info` and the status page; recommended for hosted deployments                                                                                                                                                                                                                                                                                                                                  |
| `MCP_AUTH_MODE`                                                                  | `none`                                 | `none`, `bearer`, or `clerk` (`none` is blocked for HTTP unless explicitly overridden). The `clerk` mode is deprecated and will be removed in 0.18.0, no earlier than 2027-01-31; `none` and `bearer` stay.                                                                                                                                                                                                                                      |
| `MCP_AUTH_TOKEN`                                                                 | None                                   | Secret for bearer auth                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `CLERK_ISSUER` / `CLERK_AUDIENCE`                                                | None                                   | Required issuer and audience when `MCP_AUTH_MODE=clerk`. Deprecated: removed in 0.18.0, no earlier than 2027-01-31; use `bearer`.                                                                                                                                                                                                                                                                                                                |
| `CLERK_JWKS_URL`                                                                 | `<CLERK_ISSUER>/.well-known/jwks.json` | JWKS endpoint for Clerk JWT verification; must be HTTPS. Set it only when the JWKS isn't at the default path. Deprecated: removed in 0.18.0, no earlier than 2027-01-31; use `bearer`.                                                                                                                                                                                                                                                           |
| `CLERK_ALLOWED_SUBJECTS`                                                         | None                                   | CSV subject allowlist for Clerk. Clerk mode requires this or `CLERK_ALLOWED_ORGANIZATION_IDS`. Deprecated: removed in 0.18.0, no earlier than 2027-01-31; use `bearer`.                                                                                                                                                                                                                                                                          |
| `CLERK_ALLOWED_ORGANIZATION_IDS` / `CLERK_ALLOWED_ROLES`                         | None                                   | CSV organization and role constraints. Organization IDs can satisfy the identity requirement on their own; roles can only narrow it. Every configured constraint must match. Deprecated: removed in 0.18.0, no earlier than 2027-01-31; use `bearer`.                                                                                                                                                                                            |
| `CLERK_REQUIRED_PERMISSIONS`                                                     | None                                   | Optional CSV permissions that must all be present in the verified Clerk JWT. Can only narrow the policy, not satisfy the identity requirement. Deprecated: removed in 0.18.0, no earlier than 2027-01-31; use `bearer`.                                                                                                                                                                                                                          |
| `MCP_ALLOW_UNAUTHENTICATED_HTTP`                                                 | None                                   | Set to `true` only for intentional local unauthenticated HTTP debugging                                                                                                                                                                                                                                                                                                                                                                          |
| `MCP_MAX_SESSIONS`                                                               | `100`                                  | Maximum concurrent HTTP MCP request handlers (retained name)                                                                                                                                                                                                                                                                                                                                                                                     |
| `MCP_REDIS_URL`                                                                  | None                                   | Fallback Redis URL for shared rate limiting, after `RATE_LIMIT_REDIS_URL` and before `REDIS_URL`; production requires `rediss://`                                                                                                                                                                                                                                                                                                                |
| `MCP_SESSION_MODE`, `MCP_SESSION_TIMEOUT`, `MCP_EVENT_*`, `MCP_REDIS_KEY_PREFIX` | Ignored as of 0.15.0                   | Old session/replay settings produce a warning containing names only. 0.14.x behavior is unchanged; see [compatibility](./COMPATIBILITY.md).                                                                                                                                                                                                                                                                                                      |
| `MCP_TLS_KEY_PATH`                                                               | None                                   | TLS key for native HTTPS                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `MCP_TLS_CERT_PATH`                                                              | None                                   | TLS cert for native HTTPS                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `MCP_TLS_CA_PATH`                                                                | None                                   | Optional CA bundle for native HTTPS; only used when the TLS key and cert are set                                                                                                                                                                                                                                                                                                                                                                 |
| `MCP_SHUTDOWN_TIMEOUT_MS`                                                        | `10000`                                | How long graceful shutdown waits before the process is forced to exit, in milliseconds; must be positive                                                                                                                                                                                                                                                                                                                                         |
| `MCP_MAX_REQUEST_SIZE`                                                           | `1mb`                                  | Maximum HTTP request body size; tool arguments also have a fixed budget of 10,000 array elements and object members, counted across nested input                                                                                                                                                                                                                                                                                                 |
| `MCP_READY_CHECK_MODE`                                                           | `local`                                | `local` or `portkey`; `portkey` makes `/ready` also check Portkey connectivity                                                                                                                                                                                                                                                                                                                                                                   |
| `LOG_LEVEL`                                                                      | `info`                                 | `debug`, `info`, `warn`, or `error`                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ALLOWED_ORIGINS`                                                                | Localhost origins                      | CORS allow-list; also used to validate the `Host` header (DNS-rebinding protection) when `MCP_AUTH_MODE=none`                                                                                                                                                                                                                                                                                                                                    |
| `CORS_ORIGIN`                                                                    | None                                   | Legacy fallback for `ALLOWED_ORIGINS`, used only when that is unset                                                                                                                                                                                                                                                                                                                                                                              |
| `MCP_TRUST_PROXY`                                                                | `loopback`                             | Express trust-proxy policy. Use an exact nonnegative hop count or trusted proxy subnet; `true` is rejected because it trusts forwarding headers from every peer                                                                                                                                                                                                                                                                                  |
| `RATE_LIMIT_STORE`                                                               | `memory`                               | `redis` for multi-instance/serverless deployments; production memory mode requires `RATE_LIMIT_SINGLE_PROCESS=true`                                                                                                                                                                                                                                                                                                                              |
| `RATE_LIMIT_ENABLED`                                                             | `true`                                 | Set to `false` to turn the pre-authentication rate limiter off                                                                                                                                                                                                                                                                                                                                                                                   |
| `RATE_LIMIT_SINGLE_PROCESS`                                                      | None                                   | Set to `true` to acknowledge a single-process deployment when using in-memory limiting in production                                                                                                                                                                                                                                                                                                                                             |
| `RATE_LIMIT_REDIS_URL`                                                           | None                                   | Shared limiter Redis URL, falling back to `MCP_REDIS_URL`/`REDIS_URL`; production requires `rediss://`                                                                                                                                                                                                                                                                                                                                           |
| `RATE_LIMIT_REDIS_KEY_PREFIX`                                                    | `mcp:rate-limit`                       | Redis namespace for atomic pre-authentication IP and principal-plus-IP token buckets                                                                                                                                                                                                                                                                                                                                                             |
| `RATE_LIMIT_MAX`                                                                 | `60`                                   | Maximum tokens in each pre-authentication IP and principal-plus-IP bucket                                                                                                                                                                                                                                                                                                                                                                        |
| `RATE_LIMIT_WINDOW_MS`                                                           | `60000`                                | Rate-limit window in milliseconds                                                                                                                                                                                                                                                                                                                                                                                                                |
| `RATE_LIMIT_REFILL`                                                              | `60`                                   | Tokens refilled each window                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `RATE_LIMIT_MAX_BUCKETS`                                                         | `10000`                                | Maximum local buckets in explicit memory mode before new clients share overflow capacity                                                                                                                                                                                                                                                                                                                                                         |

Production containers must choose their rate-limit topology explicitly: set
`RATE_LIMIT_STORE=redis` for multi-instance deployments, or set
`RATE_LIMIT_SINGLE_PROCESS=true` only for a single long-lived process.

</details>

<details>
<summary><strong>Vercel deployment</strong></summary>

Vercel support is kept as a reference proof of concept. We do not run a hosted deployment. See [docs/VERCEL_DEPLOYMENT.md](./docs/VERCEL_DEPLOYMENT.md) if you want to self-deploy.

Key points:

- Uses stateless request handling and a shared atomic Redis rate limiter (SDK v2); GET replay is retired
- Requires Clerk or bearer auth
- Leave `MCP_TLS_*` unset (Vercel terminates HTTPS)
- Set `MCP_PUBLIC_BASE_URL` to your deployment URL so advertised MCP endpoints never depend on request headers
- Vercel does not support WebSockets. Use Streamable HTTP/SSE

</details>

<details>
<summary><strong>Docker</strong></summary>

```bash
docker build -t portkey-admin-mcp .
docker run \
  -e PORTKEY_API_KEY=your_key \
  -e MCP_TRANSPORT=http \
  -e MCP_HOST=0.0.0.0 \
  -e MCP_PORT=3000 \
  -e MCP_AUTH_MODE=bearer \
  -e MCP_AUTH_TOKEN=your_secret \
  -e RATE_LIMIT_SINGLE_PROCESS=true \
  -p 3000:3000 \
  portkey-admin-mcp
```

This example runs one long-lived container with in-memory rate limiting. Use
`RATE_LIMIT_STORE=redis` and a TLS Redis URL for multiple instances.

</details>

### Health endpoints

| Path             | Purpose                                                  |
| ---------------- | -------------------------------------------------------- |
| `GET /health`    | Server liveness                                          |
| `GET /ready`     | Readiness (includes optional Portkey connectivity check) |
| `GET /auth/info` | Auth configuration metadata                              |

<hr>

<h2 align="center" id="development">Development</h2>

```bash
npm run dev           # stdio with hot reload
npm run dev:http      # HTTP with hot reload
npm test              # unit + contract tests
npm run test:coverage # unit + contract tests with the enforced coverage floors
npm run test:e2e      # MCP protocol tests
npm run test:http     # HTTP endpoint smoke test
npm run smoke         # credentialed read-only Portkey API smoke suite
npm run ci            # full pipeline (lint + typecheck + coverage + build + e2e + verify)
```

The live smoke suite reports expected credential-scope denials and the explicitly
tracked hosted control-plane route gaps as skips. Unexpected HTTP responses,
network errors, and response-contract failures still fail the run.

`list_audit_logs` is Enterprise-only, so the smoke suite skips its check unless
`PORTKEY_ORGANISATION_ID` is set. Set it to your organisation ID to exercise that route.

The required CI and release gates measure every TypeScript source file and fail
below 95% line, 89% branch or 95% function coverage. The CI and Coverage
workflow reports show the current line, branch, and function coverage.

The [CI workflow](https://github.com/CodesWhat/portkey-admin-mcp/actions/workflows/ci.yml)
also runs the standalone Qlty CLI and publishes `quality-reports` artifacts for
each analyzed commit, including lint/security results, duplication, complexity,
and metrics. The Qlty maintainability badge remains Cloud-generated; local
analysis does not update it. Coverage is reported through Codecov, not Qlty,
and the Coverage workflow uploads it on every PR and on pushes to `main` and `codex/**`.

`npm run dev:http` now requires `MCP_AUTH_MODE=bearer` or `MCP_AUTH_MODE=clerk` by default. For deliberate local-only unauthenticated testing, set `MCP_ALLOW_UNAUTHENTICATED_HTTP=true`.

Contributions use pull requests and the checks documented in
[`CONTRIBUTING.md`](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/CONTRIBUTING.md). Project decisions and maintainer roles are
documented in [`GOVERNANCE.md`](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/GOVERNANCE.md). Report vulnerabilities through
[`SECURITY.md`](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/SECURITY.md), and see [`SECURITY-ASSURANCE.md`](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/SECURITY-ASSURANCE.md)
for the public threat model and assurance case.

<hr>

<h2 align="center" id="roadmap">Roadmap</h2>

Since 0.15.0 the server runs on MCP SDK v2 and the 2026-07-28 spec.
The [roadmap](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/ROADMAP.md) separates completed work from upstream contract and
tenant-verification gates. The MCP v2 migration shipped in 0.15.0 and keeps older
clients on the same endpoint while retiring session and replay storage. See [compatibility and deprecations](./COMPATIBILITY.md).

<hr>

<h2 align="center" id="community">Community</h2>

Questions and bug reports belong in [Issues](https://github.com/CodesWhat/portkey-admin-mcp/issues); broader discussion, ideas, and help using the server belong in [Discussions](https://github.com/CodesWhat/portkey-admin-mcp/discussions).

The maintained package, registry, marketplace, and directory records are listed
in [Distribution and directories](./docs/DISTRIBUTION.md). Treat the generated
tool catalog in this repository as authoritative when a third-party index lags.

<hr>

<h2 align="center" id="star-history">Star history</h2>

<a href="https://www.star-history.com/#CodesWhat/portkey-admin-mcp&type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=CodesWhat/portkey-admin-mcp&type=date&legend=top-left&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=CodesWhat/portkey-admin-mcp&type=date&legend=top-left" />
    <img alt="Star History chart for CodesWhat/portkey-admin-mcp" src="https://api.star-history.com/chart?repos=CodesWhat/portkey-admin-mcp&type=date&legend=top-left" />
  </picture>
</a>

---

<div align="center">

<h2 align="center" id="built-with">Built with</h2>

[![TypeScript](https://img.shields.io/badge/TypeScript_7.0-3178C6?logo=typescript&logoColor=fff)](https://www.typescriptlang.org/)
[![MCP SDK](https://img.shields.io/badge/MCP_SDK_2.4-000?logo=modelcontextprotocol&logoColor=fff)](https://github.com/modelcontextprotocol/typescript-sdk)
[![Zod 4](https://img.shields.io/badge/Zod_4-3E67B1?logo=zod&logoColor=fff)](https://zod.dev/)
[![Biome](https://img.shields.io/badge/Biome_2.5-60a5fa?logo=biome&logoColor=fff)](https://biomejs.dev/)
[![Node 24 | 26](https://img.shields.io/badge/Node_24_%7C_26-339933?logo=nodedotjs&logoColor=fff)](https://nodejs.org/)
[![Anthropic](https://img.shields.io/badge/Anthropic-CC785C?style=flat&logo=anthropic&logoColor=white)](https://claude.ai/)

[![SemVer](https://img.shields.io/badge/semver-2.0.0-blue)](https://semver.org/)
[![Conventional Commits](https://img.shields.io/badge/commits-conventional-fe5196?logo=conventionalcommits&logoColor=fff)](https://www.conventionalcommits.org/)
[![Keep a Changelog](https://img.shields.io/badge/changelog-Keep%20a%20Changelog-E05735)](https://keepachangelog.com/)

Marketplace listings on [LobeHub](https://lobehub.com/mcp/codeswhat-portkey-admin-mcp) and [Glama](https://glama.ai/mcp/servers/CodesWhat/portkey-admin-mcp):

[![LobeHub MCP](https://lobehub.com/badge/mcp/codeswhat-portkey-admin-mcp)](https://lobehub.com/mcp/codeswhat-portkey-admin-mcp)

<a href="https://glama.ai/mcp/servers/CodesWhat/portkey-admin-mcp"><img src="https://glama.ai/mcp/servers/CodesWhat/portkey-admin-mcp/badges/card.svg" alt="portkey-admin-mcp MCP server"></a>

---

**[MIT License](LICENSE)** · Inspired by [r-huijts/portkey-admin-mcp-server](https://github.com/r-huijts/portkey-admin-mcp-server)

<a href="https://codeswhat.com">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/codeswhat-logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/codeswhat-logo-original.svg" />
    <img src="assets/codeswhat-logo-original.svg" alt="CodesWhat" height="28">
  </picture>
</a>

[CodesWhat](https://codeswhat.com): small, sharp tools from one developer and a lot of agents.

<a href="#portkey-admin-mcp-server">Back to top</a>

</div>
