# Portkey Admin MCP roadmap

> Last reviewed: 2026-12-29
> Status: active compatibility maintenance
> Current catalog: 227 tools across 23 domains, including 59 Enterprise-gated tools

Portkey continues to publish control-plane additions after its acquisition by
Palo Alto Networks. This project follows the stable public Portkey OpenAPI and
official product documentation. Prisma AIRS remains a separate interoperability
track and is not treated as a compatible `PORTKEY_BASE_URL`.

## Current coverage

| Domain            | Tools | Current scope                                                                                                                                                                    |
| ----------------- | ----: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Users             |    10 | Accepted users, invitations, stats, lifecycle                                                                                                                                    |
| Workspaces        |    14 | Workspace lifecycle, members, SCIM mappings/groups                                                                                                                               |
| Configs           |     6 | Gateway configuration lifecycle and versions                                                                                                                                     |
| Deployments       |     6 | Self-hosted Gateway registration, tags, reads, updates, archival                                                                                                                 |
| Keys              |    11 | Virtual Keys and API keys, rotation, IP allowlists, limits/defaults; keys and providers take `usage_limit_type` plus `periodic_reset` or `periodic_reset_days` for reset cadence |
| Collections       |     5 | Prompt collections, including nested collections                                                                                                                                 |
| Prompts           |    14 | Lifecycle, versions, render, completion, migration, promotion                                                                                                                    |
| Analytics         |    25 | Graphs, cache summary, and grouped user/model/provider/metadata/MCP/A2A/workspace views, filterable by deployment                                                                |
| Guardrails        |    14 | LLM and MCP-tool policies, server mappings, organisation defaults, workspace exclusions                                                                                          |
| Access Policies   |     5 | Versioned allow/deny policies for users, groups, agents, MCP tools, and provider models                                                                                          |
| Egress Allowlist  |     5 | Organisation trust for custom outbound hosts                                                                                                                                     |
| Organisation      |    31 | Org settings, enforcement and security policies, encryption, sign-in/SSO/JWT, login domains, SCIM settings and group mappings                                                    |
| Limits            |    12 | Rate/usage policies, tracked entities, counter reset                                                                                                                             |
| Audit             |     1 | Audit-log reads                                                                                                                                                                  |
| Labels            |     5 | Prompt version labels                                                                                                                                                            |
| Partials          |     7 | Prompt partial lifecycle and versions                                                                                                                                            |
| Tracing           |     2 | Feedback creation and updates                                                                                                                                                    |
| Logging           |    11 | Logs, export jobs, downloads, field restrictions                                                                                                                                 |
| Providers         |     5 | Workspace provider configurations                                                                                                                                                |
| Secret References |     5 | External-secret reference lifecycle                                                                                                                                              |
| Integrations      |    11 | Provider integrations, tags, models, workspace access, public pricing, `configurations` passthrough                                                                              |
| MCP Integrations  |    10 | External MCP integration lifecycle and access                                                                                                                                    |
| MCP Servers       |    12 | Registry, tests, capabilities, access, live connections                                                                                                                          |

The complete generated tool catalog and route matrix lives in
[ENDPOINTS.md](./ENDPOINTS.md). `npm run verify:readme-tools` checks the source,
README, endpoint catalog, domain counts, and Enterprise-gated inventory together.

## Published 0.18.0

[0.18.0](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.18.0)
is the latest published release. Tools refuse arguments they don't know, Clerk
auth mode is gone, and `get_api_key` no longer takes `reveal`. It also adds
`delete_log_export`, batch `insert_log` and any config key through `config`. See
the [changelog](./CHANGELOG.md#0180---2026-12-29) for the full list.

## Completed 2026-12-29 (0.18.0)

- Published 0.18.0: tag `v0.18.0` at
  `a198990050b83a825bcc3ca8b2652bd252a8422a`, GitHub Latest, npm dist-tag
  `latest` with SLSA provenance, and the MCP Registry entry at 0.18.0. Release
  workflow [52564257964](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/52564257964)
  succeeded.
- Removed Clerk auth mode ahead of the 2027-01-31 date announced earlier.
- LobeHub was updated to 0.18.0, Glama lists the 0.18.0 tools and the site manual
  is live on 0.18.0. See `docs/DISTRIBUTION.md`.

## Completed 2026-12-29 (0.17.3)

- Published 0.17.3: tag `v0.17.3` at
  `1052f2c5763581722efdbafd2c2fc93c4e110962`, GitHub Latest, npm dist-tag
  `latest` with SLSA provenance, and the MCP Registry entry at 0.17.3. Release
  workflow [52495879359](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/52495879359)
  succeeded.
- LobeHub was updated to 0.17.3, Glama published 0.17.3 and the site manual is
  live on 0.17.3. See `docs/DISTRIBUTION.md`.

## Completed 2026-12-25 (0.17.2)

- Published 0.17.2: tag `v0.17.2` at
  `54179c425dbbe2401795bb02ef4c870a9d530925`, GitHub Latest, npm dist-tag
  `latest` with SLSA provenance, and the MCP Registry entry at 0.17.2. Release
  workflow [51733369704](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/51733369704)
  succeeded.
- LobeHub was updated to 0.17.2, Glama published 0.17.2 and the site manual is
  live on 0.17.2. See `docs/DISTRIBUTION.md`.

## Completed 2026-12-24 (0.17.1)

- Published 0.17.1: tag `v0.17.1` at
  `168381c053ac912b300da6d686cc20f08faa6675`, GitHub Latest, npm dist-tag
  `latest` with SLSA provenance, and the MCP Registry entry at 0.17.1. Release
  workflow [51706924554](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/51706924554)
  succeeded.
- LobeHub was updated to 0.17.1, Glama published 0.17.1 and the site manual is
  live on 0.17.1. See `docs/DISTRIBUTION.md`.

## Completed 2026-12-24 (0.17.0)

- Published 0.17.0: tag `v0.17.0` at
  `dfe6c2f6beccf010b64f531b911dcad97e7ff9ed`, GitHub Latest, npm dist-tag
  `latest` with SLSA provenance, and the MCP Registry entry at 0.17.0. Release
  workflow [51675684804](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/51675684804)
  succeeded.
- LobeHub was updated to 0.17.0, Glama published 0.17.0 (226 tools) and the
  site manual is live on 0.17.0.
- Docker catalog #5026 is closed out because Docker archived its repositories.
  See `docs/DISTRIBUTION.md`.

## Completed 2026-12-14 (0.16.18)

- Published 0.16.18 with pagination input fixes, server-side read-only mode,
  per-tool allow and deny lists, dry runs for config and guardrail updates, and
  coverage-guided fuzzing. See the
  [changelog](./CHANGELOG.md#01618---2026-12-14).

## Completed 2026-12-14 (0.16.17)

- Added release-asset SBOM and provenance attestations. The release workflow
  now attaches `portkey-admin-mcp-0.16.17.tgz` and
  `portkey-admin-mcp-0.16.17.cdx.json` and attests both, in the new
  attest-release-assets job.
- Fixed empty upstream error messages, `promote_prompt` with an empty template,
  dotted `custom.headers` redaction, and `LOG_LEVEL` inherited keys.
- Added Stryker mutation testing and the property tests.
- Published 0.16.17: annotated tag `v0.16.17` at
  `7e10263342aea462fc7f67b3fe7e38eb0e84a958` (`main`, promotion #322, prep #321,
  CodeQL on the PR head showed 0 high alerts, and two non-author approvals),
  GitHub Release marked Latest, npm with SLSA provenance and dist-tag `latest`,
  and the MCP Registry entry at 0.16.17 (`isLatest`). Release workflow
  49273485622 succeeded on its first attempt, every job. `gh attestation verify`
  passed for the tarball and for the SBOM predicate, and the tarball sha512
  matches npm's `dist.integrity`.
- LobeHub was updated to 0.16.17. The Vercel production deploy serves
  `7e102633`, and https://portkey.codeswhat.com/ shows "226 tools · 23
  domains".
- Docker catalog #5026 now pins `7e102633` (fork commit `ec46b762`). Upstream
  review and catalog publication remain pending.
- Glama was intentionally not synced for 0.16.17 and stays at 0.16.9. Next sync
  is at 0.17.0. See `docs/DISTRIBUTION.md`.

## Completed 2026-12-13 (0.16.16)

- Fixed the rate-limit environment parser (#299). `parsePositiveIntegerEnv` in
  `src/lib/security.ts` now rejects values past `Number.MAX_SAFE_INTEGER`
  instead of accepting an integer that has already lost precision. A seeded
  corpus of rate-limit and env integer inputs covers it.
- Added test suites for the guard and corpus paths: the combined guard and
  corpus suite (#296), the keys tools guards (#297), and the integrations tools
  guards plus the rate-limit env corpus (#298, #299).
- Published 0.16.16: annotated tag `v0.16.16` at
  `42d727823fa7207856c3411cda5dbabe9a7eb43f` (`main`, promotion #301, prep #300,
  and CodeQL on the PR ref showed 0 high or error alerts and two non-author
  approvals), GitHub Release marked Latest, npm with SLSA provenance and
  dist-tag `latest`, and the MCP Registry entry at 0.16.16 (`isLatest`). Release
  workflow 49164334117 needed two attempts. Attempt 1 was cancelled when its
  release-ref job hung at checkout until the 10-minute job timeout, and nothing
  was published. Attempt 2 succeeded on every job.
- LobeHub was updated to 0.16.16. The Vercel production deploy serves
  `42d72782`, and https://portkey.codeswhat.com/ shows "226 tools · 23
  domains".
- Docker catalog #5026 now pins `42d72782` (fork commit `2240667e`). Upstream
  review and catalog publication remain pending.
- Glama was intentionally not synced for 0.16.16 and stays at 0.16.9. Next sync
  is at 0.17.0. See `docs/DISTRIBUTION.md`.

## Completed 2026-12-12 (0.16.15)

- Fixed credential masking in `get_integration` and `get_secret_reference`
  (#289). Both tools now share one matcher in `src/lib/credential-redaction.ts`
  that recurses into arrays, matches camelCase and kebab-case keys such as
  `apiKey` and `x-api-key`, masks every leaf under `custom_headers`, and keeps
  settings like `max_tokens` visible. A seeded corpus of 3000 nested configs
  checks that no credential value reaches the output.
- Published 0.16.15: annotated tag `v0.16.15` at
  `28ab4e14b52e955a2433a6c9804a9337e6bebf3b` (`main`, promotion #293, prep #292,
  and CodeQL on the PR ref showed 0 high or error alerts and two non-author
  approvals), GitHub Release marked Latest, npm with SLSA provenance and
  dist-tag `latest`, and the MCP Registry entry at 0.16.15 (`isLatest`). Release
  workflow 48966267779 succeeded.
- LobeHub was updated to 0.16.15 (226 tools). The Vercel production deploy
  serves `28ab4e14`, and https://portkey.codeswhat.com/ shows "226 tools · 23
  domains".
- Docker catalog #5026 now pins `28ab4e14` (fork commit `0119ed14`). Upstream
  review and catalog publication remain pending.
- Glama was intentionally not synced for 0.16.15 and stays at 0.16.9. Next sync
  is at 0.17.0. See `docs/DISTRIBUTION.md`.

## Completed 2026-12-12 (0.16.14)

- Fixed the private-host guard so every trailing dot is stripped before the
  localhost check (#284), backed by a seeded private-host differential corpus.
- Added the MT2 and MT3 hand guard-mutation tests (#278, #279).
- Published 0.16.14: annotated tag `v0.16.14` at
  `ce24552e8e9b189761e6d43d3be147104930a68d` (`main`, promotion #288, prep #287,
  and CodeQL on the PR ref showed 0 high or error alerts and two non-author
  approvals), GitHub Release marked Latest, npm with SLSA provenance and
  dist-tag `latest`, and the MCP Registry entry at 0.16.14 (`isLatest`). Release
  workflow 48960528635 succeeded.
- LobeHub was updated to 0.16.14 (226 tools). The Vercel production deploy
  serves `ce24552e`, and https://portkey.codeswhat.com/ shows "226 tools · 23
  domains".
- Docker catalog #5026 now pins `ce24552e` (fork commit `e8c50b91`). Upstream
  review and catalog publication remain pending.
- Glama was intentionally not synced for 0.16.14 and stays at 0.16.9. Next sync
  is at 0.17.0. See `docs/DISTRIBUTION.md`.

## Completed 2026-12-12 (0.16.13)

- Fixed upstream error bodies with wrong-typed fields so they no longer pass
  through as-is (#276), and fixed the HTTP server advertising `localhost`
  instead of the configured address when `MCP_HOST` is an IPv6 literal (#277).
- Added the FZ2 seeded corpus tests for upstream error bodies and URL path
  segments, and the MT1 hand guard-mutation tests for the HTTP app.
- Published 0.16.13: annotated tag `v0.16.13` at
  `5feec623b7d06e5b16327e6642a3e0859a49d759` (`main`, promotion #281, prep #280,
  and CodeQL on the PR ref showed 0 high or error alerts and two non-author
  approvals), GitHub Release marked Latest, npm with SLSA provenance and
  dist-tag `latest`, and the MCP Registry entry at 0.16.13 (`isLatest`). Release
  workflow 48946116433 succeeded.
- LobeHub was updated to 0.16.13 (226 tools). The Vercel production deploy
  serves `5feec623`, and https://portkey.codeswhat.com/ shows "226 tools · 23
  domains".
- Docker catalog #5026 now pins `5feec623` (fork commit `ce934e84`). Upstream
  review and catalog publication remain pending.
- Glama was intentionally not synced for 0.16.13 and stays at 0.16.9. Next sync
  is at 0.17.0. See `docs/DISTRIBUTION.md`.

## Completed 2026-12-12 (0.16.12)

- Fixed HTTP Host validation so a Host with userinfo or a bad port is rejected
  (#268), and published `minProperties` on update tool schemas plus open output
  records for `update_access_policy` and `update_egress_allowlist_entry` (#271).
- Published 0.16.12: annotated tag `v0.16.12` at
  `7210277d45894a1a290b207ddcb286e82ae0a993` (`main`, promotion #274, prep #273,
  and CodeQL on the PR ref showed 0 high or error alerts and two non-author
  approvals), GitHub Release marked Latest, npm with SLSA provenance and
  dist-tag `latest`, and the MCP Registry entry at 0.16.12 (`isLatest`). Release
  workflow 48922173785 succeeded.
- LobeHub was updated to 0.16.12 (226 tools). The Vercel production deploy
  serves `7210277d`, and https://portkey.codeswhat.com/ shows "226 tools · 23
  domains".
- Docker catalog #5026 now pins `7210277d` (fork commit `49369097`). Upstream
  review and catalog publication remain pending.
- Glama was intentionally not synced for 0.16.12 and stays at 0.16.9. Next sync
  is at 0.17.0. See `docs/DISTRIBUTION.md`.

## Completed 2026-12-12 (0.16.11)

- Published 0.16.11: annotated tag `v0.16.11` at
  `2094fccd41e060aed951d2451cdc7471ce137233` (`main`, promotion #270, merged
  after prep #269 merged origin/main into dev, and CodeQL on the PR ref showed 0
  high or error alerts and two non-author approvals), GitHub Release marked
  Latest, npm with SLSA provenance and dist-tag `latest`, and the MCP Registry
  entry at 0.16.11 (`isLatest`). Release workflow 48906912406 succeeded.
- LobeHub was updated to 0.16.11 (226 tools). The Vercel production deploy
  serves `2094fccd`, and https://portkey.codeswhat.com/ shows "226 tools · 23
  domains".
- Docker catalog #5026 now pins `2094fccd` (fork commit `f16712da`). Upstream
  review and catalog publication remain pending.
- Glama was intentionally not synced for 0.16.11 and stays at 0.16.9. Policy
  (maintainer decision 2026-11-27): Glama is synced only on the last release of
  a run, next at 0.17.0. See `docs/DISTRIBUTION.md`.

## Completed 2026-11-27 (0.16.10)

- Published 0.16.10: annotated tag `v0.16.10` at
  `9054f62a2f65cf69be65ac75d3604a2c1bf80c10` (`main`, promotion #257, merged
  after the reconcile PR #256 and CodeQL on the PR ref showed no high or error
  alerts and two non-author approvals), GitHub Release marked Latest, npm with
  SLSA provenance and dist-tag `latest`, and the MCP Registry entry at 0.16.10
  (`isLatest`). Release workflow 46050289395 succeeded.
- 0.16.10 deprecates Clerk auth mode (`MCP_AUTH_MODE=clerk`): it logs a startup
  warning, and removal is planned for 0.17.0, no earlier than 2027-01-31. Use
  bearer auth instead (#255). #254 dropped the live-tenant checks from the
  roadmap.
- LobeHub was updated to 0.16.10 (195 tools). The Vercel production deploy
  serves `9054f62a`.
- Docker catalog #5026 now pins `9054f62a` (fork commit `2616d15e`). Upstream
  review and catalog publication remain pending.
- Glama was intentionally not synced for 0.16.10 and stays at 0.16.9. Policy
  (maintainer decision 2026-11-27): Glama is synced only on the last release of
  a run, next at 0.17.0. See `docs/DISTRIBUTION.md`.

## Completed 2026-11-27 (0.16.9)

- Published 0.16.9: annotated tag `v0.16.9` at
  `4b1d4a66223587818c298a45b4f053c16fccc102` (`main`, promotion #251, merged
  after the reconcile PR #252 and CodeQL on the PR ref showed no high or error
  alerts and two non-author approvals), GitHub Release marked Latest, npm with
  SLSA provenance and dist-tag `latest`, and the MCP Registry entry at 0.16.9
  (`isLatest`). Release workflow 46039828125 succeeded.
- 0.16.9 adds `next_usage_reset_at` to key and provider reads, SageMaker in the
  integration `configurations` description, and a fetch-level `configurations`
  test (#249, release prep #250).
- LobeHub was updated to 0.16.9 (195 tools). The Vercel production deploy
  serves `4b1d4a66`.
- Docker catalog #5026 now pins `4b1d4a66` (fork commit `57cee3fe`). Upstream
  review and catalog publication remain pending.
- Glama synced to `4b1d4a6` on 2026-11-27 at 12:31, Build & Release ran build
  test `01a21e10-c6ac-7b4b-98f4-8ecf1646ce8d`, and Glama now lists 0.16.9. A
  stray 1.0.13 also appeared from the default version on Build & Release, the
  same quirk as 1.0.12. See `docs/DISTRIBUTION.md`.

## Completed 2026-11-27 (0.16.8)

- Published 0.16.8: annotated tag `v0.16.8` at
  `622f83705ae560dfece48370733244dfac19f8e4` (`main`, promotion #247, merged
  after CodeQL on the PR ref showed no high or error alerts and two non-author
  approvals), GitHub Release marked Latest, npm with SLSA provenance and
  dist-tag `latest`, and the MCP Registry entry at 0.16.8 (`isLatest`). Release
  workflow 46031047685 succeeded.
- 0.16.8 adds key and provider usage-limit reset options (`usage_limit_type`,
  `periodic_reset`, `periodic_reset_days`), the integration `configurations`
  passthrough, and `update_config` merging the strategy field by field (#245,
  #246).
- LobeHub was updated to 0.16.8 (195 tools). The Vercel production deploy
  serves `622f8370`.
- Docker catalog #5026 now pins `622f8370` (fork commit `e800b9f0`). Upstream
  review and catalog publication remain pending.
- Glama synced to `622f837` on 2026-11-27 at 11:28, the build test
  `01a21dd6-6e45-73f2-a30d-d2b29133e5f4` succeeded, and Auto-Release published
  0.16.8 at 11:29. See `docs/DISTRIBUTION.md`.

## Completed 2026-11-26 (0.16.7)

- Published 0.16.7: annotated tag `v0.16.7` at
  `55d1615cb658c625a816729f02053cd3084103b9` (`main`, promotion #243), GitHub
  Release marked Latest, npm with SLSA provenance and dist-tag `latest`, and
  the MCP Registry entry at 0.16.7 (`isLatest`). Release workflow 45896044262
  succeeded.
- LobeHub was updated to 0.16.7 (195 tools). The Vercel production deploy
  serves `55d1615c`.
- Docker catalog #5026 now pins `55d1615c` (fork commit `8f6728ea`). Upstream
  review and catalog publication remain pending.
- Glama synced to `55d1615` and published 0.16.7 on 2026-11-27 after a passing build
  test. See `docs/DISTRIBUTION.md`.

## Completed 2026-11-23 (0.16.6)

- Published 0.16.6: tag `v0.16.6` at `f27306a08e2cce1c2dcae90184e62018222bad60`
  (`main`, promotion #231), GitHub Release marked Latest, npm with SLSA
  provenance and dist-tag `latest`, and the MCP Registry entry at 0.16.6.
  Release workflow 45266358015 succeeded.
- LobeHub was updated to 0.16.6.
- Glama synced to `f27306a`, test build `01a20a47-1dc0-77f5-b212-b043e1224733`
  passed, and Auto-Release published 0.16.6 on 2026-11-23.
- Docker catalog #5026 now pins `f27306a0` (fork commit `82c37097`); a local
  image build of v0.16.6 listed 194 tools. Upstream review and catalog
  publication remain pending. See `docs/DISTRIBUTION.md`.

## Completed 2026-11-18 (0.16.5)

- Published 0.16.5: tag `v0.16.5` at `09f9d05e3bf409497709355fda49c259b86b0327`
  (`main`, promotion #220), GitHub Release marked Latest, npm with SLSA
  provenance, and the MCP Registry entry marked latest. Release workflow
  44414517043 succeeded and the Vercel Production deploy succeeded.
- LobeHub was updated to 0.16.5 (market API: 194 tools).
- Glama synced to `09f9d05` and Auto-Release published 0.16.5 on 2026-11-19.
- Docker catalog #5026 now pins the 0.16.5 release commit; upstream review
  and catalog publication remain pending. See `docs/DISTRIBUTION.md`.

## Completed 2026-11-14 (0.16.4)

- Revalidated Portkey OpenAPI commit `57ddb9ac` (November 10) and backend 1.31.0.
  MCP integration and server tools now support tag fields and list filters.
- Added config `auto_caching` and API-key `last_rotated_at` output.
- Corrected the descriptions of ignored config paging inputs and fixed the
  website's small-screen WebKit table-of-contents menu.
- Patched Hono and its Node adapter to resolve seven dependency alerts, and
  refreshed dependencies with versions older than seven days. Both npm audits
  report zero vulnerabilities.
- Verified 652 server tests, 28 website tests, and 194-tool discovery over both
  container transports. Live read-only smoke: 39 passed, 0 failed, 30 expected
  skips.

## Compatibility decisions

OCR Python snippets and API-key curl path corrections require no runtime change.
MCP request timeouts already pass through `configurations.request_timeout`;
new organisation API-key scopes are accepted as strings.

Access policies and egress allowlists are covered. Existing published contracts
are unchanged from the September baseline. Egress calls use the hosted `/v2`
base: `/v1` returns the inference gateway fallback, while `/v2` reaches the
organisation permission check. The configured credential can list access
policies but cannot read the egress allowlist; access-policy create/read/replace/version-conflict/delete behavior was verified
with a disposable disabled policy. Egress read and mutation contracts stay
documentation-derived. No scoped tenant is planned, so they won't be live-verified.

Prisma AIRS now publishes management contracts. The interoperability guide
records the authentication, route, domain, and verification differences. A native
adapter isn't planned, since there's no tenant to verify those contracts against; a base
URL substitution remains unsupported.
No maintainer Prisma AIRS tenant is available, and acquiring paid access is
outside this project's maintenance plan. Palo Alto Networks advertises a
[contact-based free trial](https://www.paloaltonetworks.com/blog/network-security/enterprise-grade-ai-security-prisma-airs-and-truefoundry-ai-gateway/),
but free AI Gateway management access has not been verified. A contributor with
an appropriately scoped tenant can supply live contract evidence.

## Completed 2026-11-02 (0.16.3)

- Added the Star History chart, moved coverage reporting to Codecov and made the smoke suite skip `ping` on upstream 502, 503 and 504.
- Patched runtime dependencies (`redis`, `express-rate-limit`, `jose`) and the website's fumadocs and React versions.

## Completed 2026-11-01 (0.16.2)

- `list_collections` sends the first page when only a page size is given.
- Documented that Portkey ignores paging on `GET /configs`.
- Added security.txt to the site and fixed the docs layout for pages without headings.

## Completed 2026-10-30 (0.16.0)

- Added Node 26 CI coverage and the Node 26 runtime image while retaining Node 24
  as the supported floor and the npm build runtime.
- Refused dot path segments before sending Portkey requests, preserving domain
  restrictions, and separated coverage execution from the OIDC upload job.
- Published the site design, metadata, styled 404, and guide finder improvements.

## Completed 2026-10-25 (0.15.0)

- Moved to the MCP 2026-07-28 specification and the v2 TypeScript SDK in 0.15.0,
  serving modern and older clients from the same endpoint. The release retires
  the HTTP session and replay stores; `MCP_SESSION_MODE`, `MCP_SESSION_TIMEOUT`,
  and `MCP_EVENT_*` now warn and are ignored. The catalog is unchanged at 194
  tools.
- Finalized the versioned compatibility and deprecation table in
  [COMPATIBILITY.md](COMPATIBILITY.md), covering warning behavior, loss of
  sessions, GET-stream/replay and `Last-Event-ID` recovery, interrupted-mutation
  recovery, and the retained Redis rate limiter and concurrency cap.
- Added organisation-scope filters (`include_all_workspaces`,
  `exclude_workspace_slugs`) to the analytics tools.

## Completed 2026-10-24 (0.14.1)

- Patched the dependency lock's body-parser, fast-uri, Hono, and ip-address
  advisories; the full npm audit is clear. Updated the declared npm toolchain
  and the pinned CodeQL action while retaining the seven-day release-age policy
  for non-security updates.
- Enforced standalone Qlty CLI checks in CI and pre-push, with published
  commit-specific check, duplication, complexity, and metrics reports. Existing
  Cloud badges and coverage uploads remain in place; local quality results have
  no verified import path for the official Cloud maintainability badge.
- Verified the Docker HTTP health check, non-root UID, authenticated 194-tool
  discovery, and stdio discovery in the isolated NAS testbed.

## Completed 2026-10-16 (0.14.0)

- Added five versioned access-policy tools and five organisation egress-allowlist
  tools, bringing the catalog to 194 tools across 22 domains. Access-policy
  mutations were verified with a disabled disposable policy; egress contracts
  remain documentation-derived behind the available credential's 403 response.
- Updated the MCP SDK to 1.32.1 and enabled its 10,000-element input budget
  before schema validation. Refreshed Express, runtime and development
  dependencies, the Node image, and pinned workflow actions.
- Corrected the Prisma AIRS management-contract guidance while retaining the
  credentialed-tenant gate for a separate adapter.
- Verified npm, MCP Registry, and owner-controlled marketplace publication at
  0.14.0, rebuilt Glama's 194-tool inventory, and refreshed the Docker submission.
  [Distribution records](docs/DISTRIBUTION.md) distinguish publication from
  downstream caches and pending upstream review.

## Completed 2026-10-16 (documentation and maintenance audit)

- Repaired changelog comparison links and aligned contribution, governance,
  release, and Renovate branching guidance around the active development line
  and reviewed promotion to protected `main`.
- Published [compatibility and deprecation status](COMPATIBILITY.md), separating
  current 0.14.0 behavior from the unassigned MCP migration. Exact future
  warning/removal releases and the operator cutover guide remain migration work.
- Added README documentation and roadmap navigation, retained the themed
  CodesWhat footer, and corrected the single-container HTTP example's explicit
  in-memory rate-limit acknowledgement.
- Recorded post-release catalog evidence and the Glama sync/build procedure,
  preserving dated earlier observations and audits.
- Checked GitHub security alerts and dependency health after 0.14.0: no open
  Dependabot, code-scanning, secret-scanning, or repository advisory findings;
  full and production npm audits reported no vulnerabilities. Direct packages
  are current within the supported Node.js 24 line. Updated the release-only
  MCP publisher to 1.8.1 and pinned the LobeHub maintenance CLI to 0.0.41.
  CodeQL action 4.39.0 remains queued under Renovate's seven-day release-age
  policy; security updates bypass that delay.

## Completed 2026-10-02 (0.13.0)

- Analytics: the `deployment_id` filter on every analytics tool, and the MCP,
  A2A, and workspace grouped views.
- Integrations: `tags` on list, create, and update.
- Collections: `parent_collection_id` on create, and parent and child
  collections on read.
- ENDPOINTS.md marks the routes the public OpenAPI doesn't document.
- Closed the review comments deferred from 0.12.1: guardrail mapping
  prerequisites, the optional guardrail target, and three test reliability
  fixes.

## Completed 2026-10-02 (0.12.2)

- Corrected the `list_audit_logs` row in ENDPOINTS.md, which ships in the npm
  package, and added `npm run verify:generated` so a stale ENDPOINTS.md or
  LobeHub manifest fails CI.
- Raised the MCP SDK and zod floors to the tested versions and brought the
  README environment reference, distribution inventory, and release guide up
  to date.

## Completed 2026-10-02 (0.12.1)

- Cleared the two moderate advisories in transitive runtime dependencies with a
  lockfile update: `ip-address` 10.7.3 and `fast-uri` 3.1.8.
- Brought `list_audit_logs` in line with the published contract: it reads
  `records`, returns the request-level fields, requires the time range and
  organisation ID, and filters by `user_id` and the other documented
  parameters. The route is Enterprise-gated, so the fixture is
  documentation-derived and a live capture is still outstanding.
- Took the pending dependency updates, including MCP SDK 1.31.0 and the
  Node 24.21 image, and taught Renovate to move the Biome schema URL and Qlty
  plugin pin with the Biome package.
- ISO 8601 timestamp inputs need seconds (`2026-01-01T00:00:00Z`) since the zod
  4.6 update, and minute precision is rejected. That stays on purpose.

## Completed 2026-09-08

- Revalidated the official Portkey OpenAPI through commit `3fa53f2`. Added the
  stable September contracts for deployment tags, expanded usage-limit policy
  updates, and guardrail MCP targets and server mappings.
- Deployment list filters encode tag maps as JSON, create and update preserve
  flat string tags, and `null` clears all tags where the API permits it.
- Usage-limit updates now support descriptions, complete condition replacement,
  custom reset-day intervals, explicit next-reset timestamps, and the documented
  null-clear fields. Weekly/monthly and custom-day reset modes cannot be active
  together.
- Guardrails can target LLM or MCP-tool traffic. Three MCP tools list, replace,
  and upsert server mappings, with replacement semantics and default input/output
  phases surfaced in their runtime schemas and descriptions.
- Corrected Renovate's base branch to the active development line and verified
  npm 12 still installs the repository's lefthook-managed Git hooks.
- Refreshed the generated endpoint and LobeHub inventories for 181 tools.
- Aligned npm and MCP Registry descriptions, documented every maintained and
  observed distribution surface, and refreshed Awesome MCP Servers PR #13074
  against current upstream with the CodesWhat owner and 181-tool inventory.

## Completed 2026-08-28

- Revalidated the catalog against the latest official Portkey OpenAPI commit.
  The upstream specification has not changed since 2026-08-21, so there are no
  new stable Admin API routes to expose and the validation watchlist remains
  intentionally deferred.
- Rechecked Prisma AIRS' August 2026 additions. They extend runtime, model,
  skill, discovery, and red-team security rather than publishing a
  Portkey-compatible AI Gateway administration contract.
- Hardened CI's actionlint installation with the upstream release SHA-256 and
  split automatic tag creation from release dispatch so their write grants are
  isolated to separate jobs.
- Submitted [awesome-mcp-servers #13074](https://github.com/punkpeye/awesome-mcp-servers/pull/13074)
  to update the moved repository, Glama badge, and 178-tool inventory.

## Completed 2026-08-27

### Whole-app review remediation

- Release tags and corrected manifests must be reachable from protected `main`.
  Publish jobs use the protected `release` environment, and the npm archive is
  installed and smoke-tested before OIDC publication.
- Manual release backfills never execute dependencies from a dispatch-supplied
  ref. New archives build only from GitHub's selected tag commit, existing npm
  versions skip packaging, and hosted Qlty uses the repository's Biome version.
- Validated release and manifest refs are pinned to immutable commit SHAs. Every
  release run must originate at the requested tag commit, and every public
  publisher rechecks the tag before changing external state.
- Workspace-member, prompt migration/promotion, config update/version, user
  pagination, analytics-bound, prompt-variable, and integration-delete contracts
  now match current behavior.
- Key and workspace timestamps use strict ISO 8601 validation, cross-field errors
  identify every involved input, and MCP integration header/pagination contracts
  match their accepted payloads.
- Readiness checks coalesce and back off; replay polling backs off; the in-memory
  replay store has event/byte caps and indexed eviction.
- Private IPv6 coverage is complete, trust-all proxy mode is rejected, stateful
  transport failures return JSON-RPC, and the duplicate HTTP limiter is gone.
- Every confirmed review finding has focused regression coverage in the repository
  test suite, with implementation history retained in the merged pull requests.
- HTTP docs state that every authenticated principal shares the configured
  Portkey credential and that separate trust levels need separately scoped
  deployments and tool-domain allowlists.

### Current Portkey API additions

- Added deployment list/register/get/update/archive without the deprecated ping
  operation. One-time deployment credentials include explicit transcript handling.
- Added cache summary and provider-grouped analytics.
- Replaced legacy rate/usage policy shapes with the current condition, grouping,
  target, unit, entity, and reset contracts.
- Expanded Virtual Key, API-key, workspace, user/invitation/member, and MCP
  integration fields and filters that are present in the public OpenAPI.
- Preserved raw-template semantics through every prompt workflow.
- Added current fixture-backed contracts for deployments, analytics, limits, and
  MCP integrations, plus explicit fixture-capture outcomes and expanded live smoke.
- Regenerated LobeHub metadata and the complete endpoint/tool inventory.
- Documented the current Virtual Keys/Providers terminology boundary.

## Upstream watchlist

Revisit these items when a stable public contract or the required live evidence
becomes available:

- Prompt and partial share/fork/unshare, shared-type filters, and share metadata.
- Agent Gateway management.
- SDK-only MCP integration sync, credential, client-info, access-check, and richer
  metadata operations beyond the existing public metadata route that do not yet
  have safe public contracts.
- MCP integration test/named authorization parameters, guardrail `ids`, and
  workspace `name_format=plain`, which are absent from the current public OpenAPI.
- Disputed limit-policy extensions such as `tpm|tph|tpd`, requests-based usage
  policies, and fields absent from the published schemas. Custom reset cadence
  (`periodic_reset_days`) shipped in 0.16.8.

Live-tenant verification is out of scope: the project has no Portkey or Prisma
AIRS tenant and won't get one. That rules out credentialed route-availability
checks and a native Prisma AIRS adapter (see `docs/PRISMA_AIRS_INTEROPERABILITY.md`
for the side-by-side model).

## Distribution follow-up

Catalog follow-ups that depend on an external maintainer or a supported update
path can be checked during the next maintenance pass.

- Docker MCP Catalog: closed out 2026-12-24.
  [docker/mcp-registry #5026](https://github.com/docker/mcp-registry/pull/5026)
  can't merge because `docker/mcp-registry` and `docker/mcp-gateway` are
  archived. The fork branch was last pinned to v0.17.0.
- Awesome MCP Servers: [#13074](https://github.com/punkpeye/awesome-mcp-servers/pull/13074)
  merged on 2026-09-13.
- Glama: synced to the 0.18.0 tools by itself on 2026-12-29.
  It is synced only on the last release of a run (maintainer decision
  2026-11-27). Generated descriptions and quality-score evaluation can lag the
  inventory. See the dated publication record in `docs/DISTRIBUTION.md`.
- Recheck PulseMCP after listing changes reopen. Its legacy record still uses the
  pre-organization namespace and is not currently editable.
- Claim or refresh the stale mcp.so record when its owner workflow is available.
  Treat FindMCP and Enterprise DNA as downstream mirrors unless they publish a
  supported correction path.
- Smithery is directory-only; there is no API, CLI or account publication
  workflow. See `docs/DISTRIBUTION.md`.

## Fixture evidence boundary

Most committed fixtures are live captures. Rate-limit, usage-limit, and MCP
integration list fixtures were refreshed live on 2026-08-27. API-key rotation,
Secret References, analytics additions, usage-limit entities, and deployments
remain documentation-derived for the explicit scope or route outcomes recorded in
`tests/fixtures/manifest.json`.

The live read-only smoke run also confirms unavailable operations through explicit
HTTP 401 or 403 permission responses for the configured credential. Those scope
outcomes are skips; every unexpected response remains a failure.
