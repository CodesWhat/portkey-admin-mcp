# Distribution and directory inventory

> Last release verification: 2026-12-29. GitHub, npm provenance, the MCP
> Registry, LobeHub, Glama and the site manual were checked for 0.18.0. The
> Docker catalog submission is closed out because Docker archived its
> repositories. Other downstream observations retain their original dates.

The generated catalog in this repository is the source of truth for tool names,
counts, and descriptions. Public directory pages can lag a release or retain a
legacy repository owner, so they should not be used to validate the runtime.

## Maintained distribution records

| Surface                                                                                                                   | Current relationship                                                              | Update path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [GitHub](https://github.com/CodesWhat/portkey-admin-mcp)                                                                  | Canonical source, project description, homepage, and discovery topics             | Keep the repository description aligned with package metadata; point the homepage at the npm package                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [npm](https://www.npmjs.com/package/portkey-admin-mcp)                                                                    | Canonical package distribution                                                    | Automated from a protected release tag using `package.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [Official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.CodesWhat/portkey-admin-mcp) | Canonical MCP metadata under `io.github.CodesWhat/portkey-admin-mcp`              | Automated after npm publication using `server.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [MCPB desktop extension](https://github.com/CodesWhat/portkey-admin-mcp/releases/latest)                                  | GitHub Release asset for one-click install in Claude Desktop and other MCPB hosts | Automated from the release tag by `release.yml`, with a build-provenance attestation like the tarball                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [LobeHub](https://lobehub.com/mcp/codeswhat-portkey-admin-mcp)                                                            | Claimed marketplace listing                                                       | Run `npm run update:lobehub` after release; `lhm.plugin.json` is owner-declared metadata                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [Glama](https://glama.ai/mcp/servers/CodesWhat/portkey-admin-mcp)                                                         | Claimed directory and quality listing; lists the 0.18.0 tools since 2026-12-29    | Indexes GitHub; Glama is synced only on the last release of a run (maintainer decision 2026-11-27). Auto-Release and Glama's own sync normally do it, so check the listing first. Use **Repository > Sync Server** only if it's still behind, and **Dockerfile > Build & Release** only if Auto-Release made no build, because its default version creates a stray release (1.0.13 on 2026-11-27, 1.0.12 before). Verify the version and tool count it shows. The generated description and FAQ text are Glama's and refresh on their own schedule |
| [Awesome MCP Servers](https://github.com/punkpeye/awesome-mcp-servers/pull/13074)                                         | Community list entry; the CodesWhat correction (PR #13074) merged on 2026-09-13   | Update the entry through a new PR when the repository owner, Glama badge, or released catalog count changes                                                                                                                                                                                                                                                                                                                                                                                                                                        |

The canonical description for owner-controlled records is:

> Portkey Admin API control-plane MCP server with Prisma AIRS interoperability
> guidance.

Counts belong only in generated or release-specific records. `README.md`,
`ENDPOINTS.md`, and `lhm.plugin.json` are regenerated or verified from the
runtime catalog before release.

### GitHub Release assets

The release workflow attaches the npm tarball, a CycloneDX SBOM and the MCPB
desktop extension (`portkey-admin-mcp-<version>.tgz`, `.cdx.json` and `.mcpb`)
to each GitHub Release, and creates a build-provenance attestation for the
tarball and for the `.mcpb`, plus an SBOM attestation with the tarball as its
subject. The npm package keeps its own `--provenance`.
Verify with `gh attestation verify portkey-admin-mcp-<version>.tgz --repo
CodesWhat/portkey-admin-mcp` (the same command works on the `.mcpb`); add
`--predicate-type https://cyclonedx.org/bom` for the SBOM. Steps are in
[VERIFY_RELEASE.md](https://github.com/CodesWhat/portkey-admin-mcp/blob/main/docs/VERIFY_RELEASE.md#verify-release-assets).

### 0.18.0 publication checks, 2026-12-29

- GitHub [v0.18.0](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.18.0)
  resolves to `a198990050b83a825bcc3ca8b2652bd252a8422a` and is marked Latest.
  [Release workflow 52564257964](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/52564257964)
  succeeded.
- `gh attestation verify --bundle` passes for the tarball and the `.mcpb` with
  their `.intoto.jsonl` files. The SBOM attestation verifies too.
- The npm tarball is identical to the GitHub one. `npm audit` reported 0
  problems.
- npm reports `portkey-admin-mcp@0.18.0` with dist-tag `latest` and SLSA
  provenance.
- The npm and MCPB builds each list 227 tools and refuse an unknown argument.
  The published HTTP server refuses to start in Clerk mode.
- The official MCP Registry lists 0.18.0.
- LobeHub was updated to 0.18.0.
- The site manual is live on 0.18.0.
- Glama synced by itself. It lists 227 tools, including `delete_log_export`, and
  scores 3.7/5. Its public page doesn't show the build version or commit.

### 0.17.3 publication checks, 2026-12-29

- GitHub [v0.17.3](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.17.3)
  resolves to `1052f2c5763581722efdbafd2c2fc93c4e110962` and is marked Latest.
  [Release workflow 52495879359](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/52495879359)
  succeeded.
- This is the first release with the signed provenance files. `gh attestation
  verify --bundle` passes for the tarball and the `.mcpb` with their
  `.intoto.jsonl` files. The SBOM attestation verifies too.
- The npm tarball is identical to the GitHub one. `npm audit` reported 0
  problems.
- npm reports `portkey-admin-mcp@0.17.3` with dist-tag `latest` and SLSA
  provenance.
- The npm and MCPB builds each list 226 tools.
- The official MCP Registry lists 0.17.3.
- LobeHub was updated to 0.17.3.
- The site manual is live on 0.17.3.
- Glama published 0.17.3 through Auto-Release and synced to `e2f12ff` (`main`,
  after the site update) by itself. It lists 226 tools and scores 3.7/5.

### 0.17.2 publication checks, 2026-12-25

- GitHub [v0.17.2](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.17.2)
  resolves to `54179c425dbbe2401795bb02ef4c870a9d530925` and is marked Latest.
  [Release workflow 51733369704](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/51733369704)
  succeeded.
- Build provenance is attested on the tarball and the `.mcpb`, and the SBOM is
  attested. The npm tarball is identical to the GitHub one. `npm audit`
  reported 0 problems.
- npm reports `portkey-admin-mcp@0.17.2` with dist-tag `latest` and SLSA
  provenance for that commit.
- The npm and MCPB builds each list 226 tools.
- The official MCP Registry lists 0.17.2.
- LobeHub was updated to 0.17.2.
- Glama published 0.17.2 on 2026-12-25 and was then synced to `dc0ecf2`
  (`main`, after the site update). It lists 226 tools and scores 3.7/5
  overall.
- The site manual is live on 0.17.2.

### 0.17.1 publication checks, 2026-12-24

- GitHub [v0.17.1](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.17.1)
  resolves to `168381c053ac912b300da6d686cc20f08faa6675` and is marked Latest.
  [Release workflow 51706924554](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/51706924554)
  succeeded.
- Build provenance is attested on the tarball and the `.mcpb`, and the SBOM is
  attested. The npm tarball is identical to the GitHub one. `npm audit`
  reported 0 problems.
- npm reports `portkey-admin-mcp@0.17.1` with dist-tag `latest` and SLSA
  provenance for that commit. npm took about 10 minutes to list the version
  after the publish step succeeded.
- The npm and MCPB builds each list 226 tools.
- The official MCP Registry lists 0.17.1.
- LobeHub was updated to 0.17.1.
- Glama published 0.17.1 on 2026-12-24 and was then synced to `e263041`
  (`main`, after the site update). The score it shows was still the one from
  0.17.0.
- The site manual is live on 0.17.1.

### 0.17.0 publication checks, 2026-12-24

- GitHub [v0.17.0](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.17.0)
  resolves to `dfe6c2f6beccf010b64f531b911dcad97e7ff9ed` and is marked Latest.
  [Release workflow 51675684804](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/51675684804)
  succeeded.
- Build provenance is attested on the tarball and the `.mcpb`, and the SBOM is
  attested. The npm tarball is identical to the GitHub one. `npm audit`
  reported 0 problems.
- npm reports `portkey-admin-mcp@0.17.0` with dist-tag `latest` and SLSA
  provenance. The `rc` dist-tag is 0.17.0-rc.2.
- The npm and MCPB builds each list 226 tools.
- The official MCP Registry lists 0.17.0.
- LobeHub was updated to 0.17.0.
- Glama was synced to `d38866b` (`main`, after the site update) and its 0.17.0
  release was published 2026-12-24 with 226 tools. It scores 3.6/5 overall,
  with tool definitions averaging 4.3/5.
- Docker: `docker/mcp-registry` and `docker/mcp-gateway` are archived, so
  [#5026](https://github.com/docker/mcp-registry/pull/5026) can't merge. The
  submission is closed out, not awaiting review. The fork branch was last
  pinned to v0.17.0. A container image built from the tag was tested on
  2026-12-24: version 0.17.0, 226 tools, non-root.
- The site manual is live on 0.17.0.

### 0.16.17 publication checks, 2026-12-14

- GitHub [v0.16.17](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.17)
  resolves to `7e10263342aea462fc7f67b3fe7e38eb0e84a958` (`main`, promotion
  #322, prep #321). CodeQL on the PR head showed 0 high alerts, and the PR had
  two non-author approvals. The release was published 2026-12-14T11:20:37Z and
  is marked Latest.
  [Release workflow 49273485622](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/49273485622)
  succeeded on its first attempt, every job, including the new
  attest-release-assets job.
- The release assets are `portkey-admin-mcp-0.16.17.tgz` and
  `portkey-admin-mcp-0.16.17.cdx.json`.
  `gh attestation verify portkey-admin-mcp-0.16.17.tgz --repo
  CodesWhat/portkey-admin-mcp` passed, and so did the same command with
  `--predicate-type https://cyclonedx.org/bom`. The attested SBOM predicate
  equals the downloaded `.cdx.json` byte-for-byte after `jq -S`. The release
  tarball's sha512 matches npm's `dist.integrity` for 0.16.17.
- npm reports `portkey-admin-mcp@0.16.17` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.17 (`isLatest`).
- LobeHub: `codeswhat-portkey-admin-mcp` was updated from 0.16.16 to 0.16.17.
- Vercel: the Production deployment at `7e102633` is in state success.
  https://portkey.codeswhat.com/ shows "226 tools · 23 domains".
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `7e102633` (fork commit `ec46b762`). The PR is
  still open and waiting on a maintainer, and catalog publication remains
  pending.
- Glama: intentionally not synced for 0.16.17, so it stays at 0.16.9. Policy
  (`docs/RELEASE.md`): Glama is synced only on the last release of a run, next
  at 0.17.0.

### 0.16.16 publication checks, 2026-12-13

- GitHub [v0.16.16](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.16)
  resolves to `42d727823fa7207856c3411cda5dbabe9a7eb43f` (`main`, promotion
  #301, prep #300, and CodeQL on the PR ref showed 0 high or error alerts and
  two non-author approvals). The release was published 2026-12-13T21:31:57Z and
  is marked Latest.
  [Release workflow 49164334117](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/49164334117)
  needed two attempts. Attempt 1 was cancelled: its release-ref job hung at
  checkout until the 10-minute job timeout, so nothing was published. Attempt 2
  succeeded on every job.
- npm reports `portkey-admin-mcp@0.16.16` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.16 (`isLatest`).
- LobeHub: `codeswhat-portkey-admin-mcp` was updated from 0.16.15 to 0.16.16.
- Vercel: the Production deployment at `42d72782` is in state success.
  https://portkey.codeswhat.com/ shows "226 tools · 23 domains".
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `42d72782` (fork commit `2240667e`). The PR is
  still waiting on a maintainer, and catalog publication remains pending.
- Glama: intentionally not synced for 0.16.16, so it stays at 0.16.9. Policy
  (`docs/RELEASE.md`): Glama is synced only on the last release of a run, next
  at 0.17.0.

### 0.16.15 publication checks, 2026-12-12

- GitHub [v0.16.15](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.15)
  resolves to `28ab4e14b52e955a2433a6c9804a9337e6bebf3b` (`main`, promotion
  #293, prep #292, and CodeQL on the PR ref showed 0 high or error alerts and
  two non-author approvals). The release was published 2026-12-12T11:03:04Z and
  is marked Latest.
  [Release workflow 48966267779](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/48966267779)
  completed successfully.
- npm reports `portkey-admin-mcp@0.16.15` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.15 (`isLatest`).
- LobeHub: `codeswhat-portkey-admin-mcp` was updated from 0.16.14 to 0.16.15 with
  226 tools.
- Vercel: the Production deployment at `28ab4e14` is in state success.
  https://portkey.codeswhat.com/ shows "226 tools · 23 domains".
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `28ab4e14` (fork commit `0119ed14`). The PR is
  still waiting on a maintainer, and catalog publication remains pending.
- Glama: intentionally not synced for 0.16.15, so it stays at 0.16.9. Policy
  (`docs/RELEASE.md`): Glama is synced only on the last release of a run, next
  at 0.17.0.

### 0.16.14 publication checks, 2026-12-12

- GitHub [v0.16.14](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.14)
  resolves to `ce24552e8e9b189761e6d43d3be147104930a68d` (`main`, promotion
  #288, prep #287, and CodeQL on the PR ref showed 0 high or error alerts and
  two non-author approvals). The release was published 2026-12-12T10:05:25Z and
  is marked Latest.
  [Release workflow 48960528635](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/48960528635)
  completed successfully.
- npm reports `portkey-admin-mcp@0.16.14` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.14 (`isLatest`).
- LobeHub: `codeswhat-portkey-admin-mcp` was updated from 0.16.13 to 0.16.14 with
  226 tools.
- Vercel: the Production deployment at `ce24552e` is in state success.
  https://portkey.codeswhat.com/ shows "226 tools · 23 domains".
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `ce24552e` (fork commit `e8c50b91`). The PR is
  still waiting on a maintainer, and catalog publication remains pending.
- Glama: intentionally not synced for 0.16.14, so it stays at 0.16.9. Policy
  (`docs/RELEASE.md`): Glama is synced only on the last release of a run, next
  at 0.17.0.

### 0.16.13 publication checks, 2026-12-12

- GitHub [v0.16.13](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.13)
  resolves to `5feec623b7d06e5b16327e6642a3e0859a49d759` (`main`, promotion
  #281, prep #280, and CodeQL on the PR ref showed 0 high or error alerts and
  two non-author approvals). The release was published 2026-12-12T07:18:44Z and
  is marked Latest.
  [Release workflow 48946116433](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/48946116433)
  completed successfully.
- npm reports `portkey-admin-mcp@0.16.13` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.13 (`isLatest`).
- LobeHub: `codeswhat-portkey-admin-mcp` was updated from 0.16.12 to 0.16.13 with
  226 tools.
- Vercel: the Production deployment at `5feec623` is in state success.
  https://portkey.codeswhat.com/ shows "226 tools · 23 domains".
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `5feec623` (fork commit `ce934e84`). The PR is
  still waiting on a maintainer, and catalog publication remains pending.
- Glama: intentionally not synced for 0.16.13, so it stays at 0.16.9. Policy
  (`docs/RELEASE.md`): Glama is synced only on the last release of a run, next
  at 0.17.0.

### 0.16.12 publication checks, 2026-12-12

- GitHub [v0.16.12](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.12)
  resolves to `7210277d45894a1a290b207ddcb286e82ae0a993` (`main`, promotion
  #274, prep #273, and CodeQL on the PR ref showed 0 high or error alerts and
  two non-author approvals). The release was published 2026-12-12T03:01:05Z and
  is marked Latest.
  [Release workflow 48922173785](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/48922173785)
  completed successfully.
- npm reports `portkey-admin-mcp@0.16.12` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.12 (`isLatest`).
- LobeHub: `codeswhat-portkey-admin-mcp` was updated from 0.16.11 to 0.16.12 with
  226 tools.
- Vercel: the Production deployment at `7210277d` is in state success.
  https://portkey.codeswhat.com/ shows "226 tools · 23 domains".
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `7210277d` (fork commit `49369097`). The PR is
  still waiting on a maintainer, and catalog publication remains pending.
- Glama: intentionally not synced for 0.16.12, so it stays at 0.16.9. Policy
  (`docs/RELEASE.md`): Glama is synced only on the last release of a run, next
  at 0.17.0.

### 0.16.11 publication checks, 2026-12-12

- GitHub [v0.16.11](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.11)
  resolves to `2094fccd41e060aed951d2451cdc7471ce137233` (`main`, promotion
  #270, merged after the prep PR #269 merged origin/main into dev, and CodeQL on
  the PR ref showed 0 high or error alerts and two non-author approvals). The
  release was published 2026-12-12T00:46:43Z and is marked Latest.
  [Release workflow 48906912406](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/48906912406)
  completed successfully.
- npm reports `portkey-admin-mcp@0.16.11` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.11 (`isLatest`).
- LobeHub: `codeswhat-portkey-admin-mcp` was updated from 0.16.10 to 0.16.11 with
  226 tools.
- Vercel: the Production deployment at `2094fccd` is in state success.
  https://portkey.codeswhat.com/ was checked in headless Chrome and shows
  "226 tools · 23 domains".
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `2094fccd` (fork commit `f16712da`). The PR is
  still waiting on a maintainer, and catalog publication remains pending.
- Glama: intentionally not synced for 0.16.11, so it stays at 0.16.9. Policy
  (`docs/RELEASE.md`): Glama is synced only on the last release of a run, next
  at 0.17.0.

### 0.16.10 publication checks, 2026-11-27

- GitHub [v0.16.10](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.10)
  resolves to `9054f62a2f65cf69be65ac75d3604a2c1bf80c10` (`main`, promotion
  #257, merged after the reconcile PR #256 and CodeQL on the PR ref showed no
  high or error alerts and two non-author approvals). The release was published
  2026-11-27T18:34:36Z and is marked Latest.
  [Release workflow 46050289395](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/46050289395)
  completed successfully.
- npm reports `portkey-admin-mcp@0.16.10` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.10 (`isLatest`).
- LobeHub: `codeswhat-portkey-admin-mcp` was updated from 0.16.9 to 0.16.10 with
  195 tools.
- Vercel: the Production deployment at `9054f62a` is in state success.
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `9054f62a` (fork commit `2616d15e`). The PR is
  still waiting on a maintainer, and catalog publication remains pending.
- Glama: intentionally not synced for 0.16.10, so it stays at 0.16.9. Policy
  (maintainer decision 2026-11-27): Glama is synced only on the last release of
  a run, next at 0.17.0.

### 0.16.9 publication checks, 2026-11-27

- GitHub [v0.16.9](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.9)
  resolves to `4b1d4a66223587818c298a45b4f053c16fccc102` (`main`, promotion
  #251, merged after the reconcile PR #252 and CodeQL on the PR ref showed no
  high or error alerts and two non-author approvals). The release was published
  2026-11-27T17:13:44Z and is marked Latest.
  [Release workflow 46039828125](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/46039828125)
  completed successfully.
- npm reports `portkey-admin-mcp@0.16.9` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.9 (`isLatest`).
- LobeHub: `codeswhat-portkey-admin-mcp` was updated from 0.16.8 to 0.16.9 with
  195 tools.
- Vercel: the Production deployment at `4b1d4a66` is in state success.
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `4b1d4a66` (fork commit `57cee3fe`). The PR is
  still waiting on a maintainer, and catalog publication remains pending.
- Glama: Repository > Sync Server picked up `4b1d4a6` at 12:31 on 2026-11-27,
  Build & Release ran build test `01a21e10-c6ac-7b4b-98f4-8ecf1646ce8d`, and
  Glama now lists 0.16.9. A stray 1.0.13 was also created from the default
  version on Build & Release, the same quirk as 1.0.12.

### 0.16.8 publication checks, 2026-11-27

- GitHub [v0.16.8](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.8)
  resolves to `622f83705ae560dfece48370733244dfac19f8e4` (`main`, promotion
  #247, merged after CodeQL on the PR ref showed no high or error alerts and
  two non-author approvals). The release was published 2026-11-27T16:19:31Z and
  is marked Latest.
  [Release workflow 46031047685](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/46031047685)
  completed successfully.
- npm reports `portkey-admin-mcp@0.16.8` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.8 (`isLatest`).
- LobeHub: `codeswhat-portkey-admin-mcp` was updated from 0.16.7 to 0.16.8 with
  195 tools.
- Vercel: the Production deployment at `622f8370` is in state success.
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `622f8370` (fork commit `e800b9f0`). The PR is
  still waiting on a maintainer, and catalog publication remains pending.
- Glama: Repository > Sync Server picked up `622f837` at 11:28, build test
  `01a21dd6-6e45-73f2-a30d-d2b29133e5f4` succeeded, and Auto-Release published
  0.16.8 at 11:29 on 2026-11-27.

### 0.16.7 publication checks, 2026-11-26

- GitHub [v0.16.7](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.7)
  is an annotated tag that resolves to
  `55d1615cb658c625a816729f02053cd3084103b9` (`main`, promotion #243). The
  release was published 2026-11-26T21:10:50Z and is marked Latest.
  [Release workflow 45896044262](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/45896044262)
  completed successfully.
- npm reports `portkey-admin-mcp@0.16.7` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.7 (`isLatest`).
- LobeHub: `codeswhat-portkey-admin-mcp` is at 0.16.7 with 195 tools.
- Vercel: the Production deployment serves `55d1615c`.
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `55d1615c` (fork commit `8f6728ea`, bump
  [comment](https://github.com/docker/mcp-registry/pull/5026#issuecomment-7203559371)).
  The PR is still waiting on a maintainer, and catalog publication remains
  pending.
- Glama: Repository > Sync Server picked up `55d1615`, the Dockerfile build test
  passed, and the 0.16.7 release was published on 2026-11-27.

### 0.16.6 publication checks, 2026-11-23

- GitHub [v0.16.6](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.6)
  resolves to `f27306a08e2cce1c2dcae90184e62018222bad60` (`main`, promotion
  #231). The tag was created 2026-11-23 and the release was published
  2026-11-23T21:09:21Z and is marked Latest.
  [Release workflow 45266358015](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/45266358015)
  completed successfully.
- npm reports `portkey-admin-mcp@0.16.6` with dist-tag `latest` and SLSA
  provenance (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  with latest version 0.16.6.
- LobeHub: `npm run update:lobehub` updated `codeswhat-portkey-admin-mcp` from 0.16.5 to 0.16.6 on 2026-11-23.
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` was bumped to `f27306a0` (fork commit `82c37097`, bump
  [comment](https://github.com/docker/mcp-registry/pull/5026#issuecomment-7114257383)).
  A local image build of v0.16.6 listed 194 tools. The PR is still waiting on a
  maintainer, and catalog publication remains pending.
- Glama: Repository > Sync Server picked up commit `f27306a`. The test build
  `01a20a47-1dc0-77f5-b212-b043e1224733` passed, and Auto-Release published
  Glama release 0.16.6 on 2026-11-23.

### 0.16.5 publication checks, 2026-11-18

- GitHub [v0.16.5](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.5)
  resolves to `09f9d05e3bf409497709355fda49c259b86b0327` (`main`, promotion
  #220). The release was published 2026-11-18T22:52:57Z and is marked Latest.
  [Release workflow 44414517043](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/44414517043)
  completed successfully.
- npm reports `portkey-admin-mcp@0.16.5` with SLSA provenance
  (`https://slsa.dev/provenance/v1`).
- The official MCP Registry lists `io.github.CodesWhat/portkey-admin-mcp`
  0.16.5 as `isLatest=true`, published 2026-11-18T22:56:35Z.
- The Vercel Production deploy of `09f9d05e` succeeded. The live docs show
  0.16.4 until this manual refresh ships.
- LobeHub: `npm run update:lobehub` updated `codeswhat-portkey-admin-mcp` from 0.16.4 to 0.16.5. The market API reports version 0.16.5 with 194 tools, updated 2026-11-18T22:58:29Z.
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026):
  `source.commit` pins `09f9d05e3bf409497709355fda49c259b86b0327`
  (verified 2026-11-21 at submission head `19ba8a24`). The description still
  names 0.16.4 and its earlier test evidence; validation has not been rerun
  for the new pin. Maintainer review and catalog publication remain pending.
- Glama: Repository > Sync Server picked up commit `09f9d05`. The test build passed, and Auto-Release published 0.16.5 on 2026-11-19.

### 0.16.4 publication checks, 2026-11-14

- GitHub [v0.16.4](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.16.4)
  resolves to `17388870d75d4129fa77d06b3df920395e3dad30`.
  [Release workflow 43557844265](https://github.com/CodesWhat/portkey-admin-mcp/actions/runs/43557844265)
  completed successfully. The release body includes the matching changelog.
- npm and the official MCP Registry report 0.16.4. The npm archive matches its
  integrity digest and provenance subject; the provenance names the exact
  release commit, tag, repository, and release workflow.
- The authenticated LobeHub owner CLI reports `codeswhat-portkey-admin-mcp`
  published at 0.16.4. The legacy listing remains unpublished at 0.3.5.
  The public listing returned HTTP 403 during verification, so its rendered
  version was not verified.
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026)
  now pins the 0.16.4 release commit. The upstream PR diff and factual follow-up
  were checked. Maintainer review and catalog publication remain pending.
- Glama's public HTML is reachable and shows the active-development notice,
  but the exact 0.16.4 indexed commit, discovered inventory, build, and score
  breakdown have not been verified. The browser access host is unavailable;
  the claimed sync/build controls need a logged-in browser session. This is an
  outstanding release follow-up, not a successful refresh.

### 0.14.0 publication checks, 2026-10-16

- GitHub [v0.14.0](https://github.com/CodesWhat/portkey-admin-mcp/releases/tag/v0.14.0),
  npm, and the official MCP Registry report 0.14.0. The release workflow passed.
- The authenticated LobeHub owner CLI reports `codeswhat-portkey-admin-mcp`
  published at 0.14.0 across 15 locales, with the English summary updated to
  194 tools. Its public page still showed cached 0.13.0 during the post-publish
  check; owner publication and public-page cache refresh are separate states.
- Glama synced release commit
  [`ccaaaf5593d6ab923a6538a15b018845c91560b0`](https://github.com/CodesWhat/portkey-admin-mcp/commit/ccaaaf5593d6ab923a6538a15b018845c91560b0)
  and completed a successful build. Its server version is 0.14.0 and indexed
  inventory is 194 tools. Glama's separate hosted release number is 1.0.8.
  Before that sync, the same day's check showed 0.13.0 and 184 tools; generated
  description/FAQ text still said 150/151, and the public inventory API returned 401. Those observations describe the earlier scan, not the released server.
- Docker submission [#5026](https://github.com/docker/mcp-registry/pull/5026)
  was refreshed to that release commit with successful validation and
  194-tool discovery. Upstream maintainer review remains outstanding.

## Observed downstream listings

| Surface                                                                                     | Last verified state                                                                                                                                                                                                                  | Maintenance decision                                                                                                       |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| [LobeHub legacy listing](https://lobehub.com/mcp/scttbnsn-portkey-admin-mcp)                | Unpublished on 2026-09-08. The 2026-10-16 pre-release owner check still showed it unpublished at 0.3.5 while the canonical listing was published at 0.13.0; the canonical listing advanced to 0.14.0 in the post-release check above | Nothing to do; only the canonical listing is published                                                                     |
| [PulseMCP](https://www.pulsemcp.com/servers)                                                | A legacy record uses `io.github.s-b-e-n-s-o-n/portkey-admin-mcp` and an old count; listing changes are paused                                                                                                                        | Recheck when its submission and correction flow reopens; prefer MCP Registry ingestion                                     |
| [mcp.so](https://mcp.so/servers/portkey-admin-mcp)                                          | Live but stale under the previous owner, with a visible claim control and conflicting counts                                                                                                                                         | Claim and refresh only through its owner workflow; do not automate an undocumented interface                               |
| [mcpservers.org](https://mcpservers.org/servers/s-b-e-n-s-o-n/portkey-admin-mcp)            | Scrapes the current README but retains the previous owner slug and a 151-tool headline                                                                                                                                               | Use its **Request update** flow, then treat the result as downstream indexing rather than a release gate                   |
| [FindMCP](https://findmcp.app/servers/io-github-s-b-e-n-s-o-n-portkey-admin-mcp)            | Mirrors the legacy MCP Registry namespace and old catalog, with no canonical CodesWhat record                                                                                                                                        | Use **Claim this listing** or **Submit Update** for the CodesWhat record and report the old page as duplicate or incorrect |
| [Enterprise DNA](https://enterprisedna.co/directories/mcp/s-b-e-n-s-o-n-portkey-admin-mcp/) | Scraped page under the previous GitHub owner                                                                                                                                                                                         | Treat as a downstream mirror unless it publishes a maintainer update path                                                  |

These listings are discoverability mirrors, not release gates. Do not copy their
counts or descriptions back into project metadata.

## Recommended expansion

The [Docker MCP Catalog](https://hub.docker.com/mcp) submission,
[docker/mcp-registry#5026](https://github.com/docker/mcp-registry/pull/5026),
is closed out as of 2026-12-24. `docker/mcp-registry` and `docker/mcp-gateway`
are archived, so it can't merge. The fork branch was last pinned to v0.17.0.

[Smithery](https://smithery.ai/) shut down its API, CLI, SDKs and accounts on
2026-10-31 and is now a directory only
([source](https://www.smithery.ai/future)), so there is nothing to publish to
there. This project intentionally supports npm-based stdio and self-hosted HTTP,
and does not publish a Smithery artifact.
