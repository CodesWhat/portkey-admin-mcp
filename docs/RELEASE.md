# Release Process

This project uses stable SemVer tags plus GitHub Releases so package registries
and catalog scanners can detect published versions.

## Publish a New Stable Release (automated)

1. On a focused branch from the active `dev/<minor>` line (currently
   `dev/0.18`), update `package.json`,
   `package-lock.json`, `server.json`, `lhm.plugin.json`,
   `mcpb/manifest.json`, and `CHANGELOG.md` for the new version. The release
   readiness test keeps all five version-bearing JSON files synchronized.
   `scripts/build-mcpb.mjs` also stamps `package.json`'s version into the
   packed manifest, so a bundle can never ship a stale version.
2. If tool schemas, tool descriptions, or a dependency that changes generated
   schema output (zod) changed, regenerate with `npm run generate:lobehub-tools`
   and then `npm run generate:endpoints`, and commit the results.
   `generate:endpoints` reads descriptions from `lhm.plugin.json`, so the
   order matters. `npm run verify:generated` fails when either file is stale.
3. Run `npm run ci`, which includes `verify:generated`.
4. Open a PR into the active development line. After required checks and review
   pass, merge it there.
5. Promote that line to protected `main` through a separate reviewed PR, and
   confirm both trees match before publication.
6. Before approving the promotion PR, check its CodeQL results. Default setup
   only analyzes `main` and PRs into `main`. PRs into dev get their own scan from
   `.github/workflows/codeql-dev.yml`, which fails on errors and on `high` or
   higher security findings but doesn't upload its results. The alert list for
   the dev ref therefore stays empty, and this promotion check still applies.

   If the dev scan flags a false positive, add an entry to
   `.github/codeql/reviewed.json` with the `rule` id, the `path`, the flagged
   source `line` (the exact text, trimmed) and a `reason`. An entry covers any
   line with that text in that file for that rule, and editing the line gets it
   flagged again. The file only affects the dev scan, so dismiss the alert on
   GitHub too if it shows up on the promotion PR.

   Once the PR's CodeQL checks finish (swap in the PR number for `<n>`):

   ```sh
   gh api "repos/CodesWhat/portkey-admin-mcp/code-scanning/analyses?ref=refs/pull/<n>/head&per_page=1" --jq '.[0].commit_sha'
   gh api --paginate "repos/CodesWhat/portkey-admin-mcp/code-scanning/alerts?state=open&ref=refs/pull/<n>/head&per_page=100" --jq '.[]|select(.rule.security_severity_level=="high" or .rule.security_severity_level=="critical" or .rule.severity=="error")|.number' | wc -l
   ```

   The first command must print the PR's head SHA. If it doesn't, the analysis
   is missing or still running, so wait rather than reading an empty alert list
   as zero. The second must print 0, because the ruleset's `code_scanning` rule
   on `main` (errors, `high_or_higher`) blocks the merge on those alerts. Fix
   each alert on dev, or dismiss it with a reason only after you've verified it's
   a false positive. Never change the ruleset.

The `dev/<minor>` branch is also Renovate's base branch (`baseBranchPatterns`
in `renovate.json`). When a new minor line starts, cut the new `dev/<minor>`
branch from protected `main` and roll `baseBranchPatterns` forward to it through
a reviewed PR. Renovate reads its config only from the default branch, so promote
that PR's commit to `main` too, before any feature merges into the new line. Assign the new minor's scope first; a planned migration does not
reserve a release number. Keep patch maintenance on the current line while it
remains the latest published minor, consistent with [the security support
policy](../SECURITY.md). [COMPATIBILITY.md](../COMPATIBILITY.md) records current
support and any assigned deprecation or removal releases.

### Reconcile the dev branch after promotion

`main` only takes a squash or merge through a PR with two approvals. A squash
promotion leaves `dev/<minor>` without main's new commit in its history, so the
next promotion PR shows as conflicting even though the content matches. After
the promotion lands, reconcile. These examples use the active `dev/0.18` line:

1. Fetch, then confirm the trees are identical with
   `git diff --quiet origin/main origin/dev/0.18`. If it exits non-zero, stop;
   the content differs and an ours-merge would discard main's changes.
2. On a branch off `origin/dev/0.18`, run `git merge -s ours origin/main`.
3. Open a PR into `dev/0.18` and merge it with a merge commit, not a squash.
   A squash would drop the second parent and the problem comes back.

The CI run includes `npm run verify:tool-quality`, a deterministic preflight
based on Glama's [Tool Definition Quality Score
(TDQS)](https://github.com/glama-ai/tool-definition-quality-score). It inspects
the actual MCP `tools/list` output and rejects missing or tautological
descriptions, undocumented parameters at any nesting depth, missing output schemas,
incomplete annotations, and low selection-guidance coverage. Glama performs
the remaining six-dimension LLM rubric and server-coherence scoring after it
indexes the tagged release.

### npm and MCP Registry publication

Everything after the merge is automatic:

- **`Auto Tag Release`** (`auto-tag.yml`) fires when `package.json` changes on
  `main`. If the version has no existing tag and `server.json` agrees, it
  creates and pushes `vX.Y.Z`, then dispatches the `Release` workflow. Tag
  creation and workflow dispatch use separate jobs, so no job can both write
  repository contents and start another workflow.
- **`Release`** (`release.yml`) re-runs the full CI suite against the tagged
  commit, pins every validated release or manifest ref to its resolved commit
  SHA, requires the workflow's selected ref to resolve to the requested tag
  commit, and rechecks that the release tag still resolves to the same commit
  immediately before each publish operation. It then runs the publish jobs:
  - **`package-npm`** first checks whether the immutable npm version already
    exists. New versions must run at the exact tag commit GitHub selected for
    the workflow; only then does the job install with lifecycle scripts disabled,
    build without OIDC permission, install that exact tarball into a fresh prefix
    with lifecycle scripts disabled, verify both executable links, initialize
    stdio, start the HTTP binary on loopback, and upload a 14-day artifact.
    Existing-version backfills skip dependency execution and packaging entirely.
    After the smoke test it also writes a CycloneDX SBOM of the production
    dependency tree (`scripts/generate-sbom.mjs`, which wraps `npm sbom` and
    drops dev-only packages) and uploads it as a separate 14-day artifact.
    It then builds the MCPB desktop extension (`scripts/build-mcpb.mjs`, which
    stages the build plus `npm ci --omit=dev --ignore-scripts` output, then
    runs `mcpb validate` and `mcpb pack`) and uploads
    `portkey-admin-mcp-<version>.mcpb` as its own 14-day artifact. CI already
    smoke-tests the unpacked bundle (`npm run smoke:mcpb`, which starts it,
    lists tools and checks no dev or test files ship). The version reported
    during initialization must match both the bundle's `manifest.json` and
    its `package.json`. CI also fails on any production `npm audit` finding.
  - **`attest-release-assets`** runs beside `publish-npm`, after `package-npm`
    and `github-release`, and is skipped when the version is already on npm.
    It creates GitHub artifact attestations for the tarball and the MCPB bundle
    (build provenance) and for the tarball's SBOM, then attaches
    `portkey-admin-mcp-<version>.tgz`, `portkey-admin-mcp-<version>.cdx.json`
    and `portkey-admin-mcp-<version>.mcpb`, plus the signed build provenance
    bundles for the tarball and the MCPB as `<asset>.intoto.jsonl`,
    to the GitHub Release with `gh release upload --clobber`, so a rerun
    replaces the assets instead of failing on them. `publish-npm` does not wait
    for it and its `--provenance` publish is unchanged, so an attestation
    outage never blocks the npm release. If this job fails, use "Re-run failed
    jobs" within 14 days, while the `npm-package`, `release-sbom` and
    `release-mcpb` artifacts are retained; a full re-run sees the version on
    npm and skips it. See
    [Verify a Published Release](./VERIFY_RELEASE.md#verify-release-assets).
  - **`publish-npm`** downloads and verifies that tarball, then publishes it via
    OIDC trusted publishing with provenance and lifecycle scripts disabled. No
    checkout, dependency install, long-lived npm token, or build step occurs in
    the OIDC-enabled job. It remains idempotent when the version already exists.
  - **`github-release`** publishes a non-prerelease GitHub Release for stable
    tags like `v0.4.0`. Tags containing a hyphen, such as `v0.4.0-beta.1`, are
    published as prereleases and are not marked as the latest release. The
    release body is the matching version section from `CHANGELOG.md` (read
    from the tag itself), with the auto-generated PR list and compare link
    appended; if no section matches, it falls back to the auto-generated
    notes alone.
  - **`publish-registry`** publishes `server.json` to the
    [MCP Registry](https://registry.modelcontextprotocol.io). It authenticates
    via GitHub Actions OIDC, verifies `server.json` matches the tag, and waits
    for the matching npm version (already satisfied since it runs after
    `publish-npm`).

### Release candidate soak

Use a SemVer prerelease such as `0.17.0-rc.1` in the same version files and
prep and promotion PRs. The workflow marks its GitHub release as a prerelease
and publishes the package to npm's `rc` dist-tag. Verify the tarball, SBOM and
MCPB attestations, install from `@rc`, and run the smoke checks on the published
artifacts. MCP Registry publication and Vercel production builds are reserved
for stable versions. Preview deployments can build the candidate. Refresh the
stable catalogs when the GA tag ships.
Renovate already targets the new line by then. Patch the published minor by hand
on its own `dev/<minor>` branch until the stable release.

When the optional live smoke step runs, check its tenant access summary. It
reports verified access when a workspace, configuration, or API key list
check passes. If the step reports unverified access, confirm the staging
credential and rerun the smoke before recording live tenant coverage.

The website manual follows the stable tag. For a candidate deployment, use
the [deployment guide](./VERCEL_DEPLOYMENT.md) and
[compatibility notes](../COMPATIBILITY.md) from the candidate tag.

If the supported stable line needs a security patch during the soak, prepare
it from the stable tag in a separate patch branch. Keep the candidate tag
immutable. Use a reviewed rollback promotion to put the stable tree back on
protected `main` before promoting the patch, so the patch tag satisfies the
release workflow's main ancestry check.

After the patch ships, pin `website/content/manual.config.json` to the patch
tag and its commit. Update the starter guide links, then run
`npm run sync:manual`, `npm run check:manual` and `npm test` in `website/`.
Land the regenerated manual and lockfile with the pin through a reviewed PR.

A rollback can leave the candidate commits in `main`'s history. Merging dev
again can then omit the reverted changes. On a branch from dev, forward-port
the patch and manual refresh and verify the diff against the original
candidate. Save that commit as the expected tree. Merge the updated
`origin/main` into this branch with `--no-ff --no-commit`, restore the candidate
changes removed by the rollback, and check `git diff --cached --exit-code
<expected-commit>` before committing the merge. Land it on dev through a
reviewed PR with a merge commit to preserve both parents. Before the next
promotion, verify that the proposed merge tree matches the prepared dev tree.

## Publish to LobeHub Marketplace

LobeHub is a manual post-release step. `lhm.plugin.json` is the owner-declared
source for the marketplace listing, so keep its `version` in sync with
`package.json` when cutting a release. Because this is an existing claimed
listing, use `plugin update` (not `plugin publish`) after the npm package and
MCP Registry release are live:

```bash
npm run update:lobehub
```

That script regenerates tools, prompts, resources, and resource templates from
the built server before running `npx -y @lobehub/market-cli@0.0.41 plugin update
--dir "$PWD"`. `npm run publish:lobehub` remains a backwards-compatible alias.

The command requires a logged-in LobeHub account with the GitHub `CodesWhat`
org listing claimed. If ownership is lost, reconnect GitHub in LobeHub and
verify that `codeswhat-portkey-admin-mcp` appears in:

```bash
npx -y @lobehub/market-cli@0.0.41 plugin list --output json
```

The old `scttbnsn-portkey-admin-mcp` listing predates the CodesWhat transfer
and was unpublished on 2026-09-08. `plugin list --output json` should show only
`codeswhat-portkey-admin-mcp` as published.

## Refresh Glama

Glama indexes the tagged GitHub repository; it does not consume a separate
versioned manifest from this project. The release must keep `glama.json` at the
repository root with a claimable maintainer, then Glama refreshes the README,
tool schemas, and scores after the release tag reaches GitHub. No source file
should be uploaded through the Glama UI.

After release, verify that the indexed commit, active-development notice,
tool inventory (compare the count with `ENDPOINTS.md`), and TDQS score
breakdown have refreshed at:

```text
https://glama.ai/mcp/servers/CodesWhat/portkey-admin-mcp
```

Glama is synced only on the last release of a run (maintainer decision
2026-11-27). A run is the set of releases cut back to back for the same piece
of work: if another release is already planned to follow this one, skip the
sync; otherwise this is the last release, so sync.

Check the listing before you do anything. Auto-Release builds each GitHub
release, and Glama syncs the repository by itself. For 0.17.3 the build took
about 40 minutes and the sync about four hours. If the listing is still behind
after that, open **Repository > Sync Server** on the claimed listing and confirm
the indexed commit matches the release. Run **Dockerfile > Build & Release** only
if Auto-Release made no build, because it creates a stray version. Verify
the successful build, server version, and discovered tool inventory. Glama's
hosted release number is separate from the npm package version. Generated FAQ
text and quality-score evaluations may lag the indexed schemas.

If sync or build still fails after Glama's normal processing window, use the
listing's support/report flow or Glama Discord and provide the GitHub release
URL and failed build details. The files under `docs/glama-score/` remain dated
audit artifacts; Glama's live Score and Schema tabs describe its current scan.

## Post-release catalog verification

Confirm the same version and current Portkey/Prisma AIRS positioning across:

- npm: `https://www.npmjs.com/package/portkey-admin-mcp`
- MCP Registry: `io.github.CodesWhat/portkey-admin-mcp`
- LobeHub: `https://lobehub.com/mcp/codeswhat-portkey-admin-mcp`
- Glama: `https://glama.ai/mcp/servers/CodesWhat/portkey-admin-mcp`

The release is complete only when npm and the MCP Registry show the new
version, LobeHub has been published manually, and Glama has indexed the new
tagged commit.

The dated owner-controlled and downstream directory inventory lives in
[DISTRIBUTION.md](./DISTRIBUTION.md). Audit it when the repository moves, the
catalog changes, or a directory adds a supported update path. Do not hold a
release for downstream aggregators that are paused or have no owner update
contract.

### One-time setup: protected release environment

Configure the GitHub `release` environment without required reviewers or a wait
timer, and restrict deployments with two custom ref policies:

- branch policy `main`;
- tag policy `v*`.

GitHub stores branch and tag policies as different rule types. A branch policy
named `v*` does not authorize version tags and causes every publish job to fail
before it can start. Keep the tag rule typed as `tag` and rerun failed workflow
jobs after correcting a misconfigured environment.

Do not configure required reviewers or a wait timer. Required non-author pull
request approvals remain the human gate before changes reach protected `main`;
the post-merge release must run unattended.

### One-time setup: npm Trusted Publisher

`publish-npm` requires a Trusted Publisher configured on npmjs.com for the
`portkey-admin-mcp` package: Package Settings → Trusted Publisher → GitHub
Actions, with organization `CodesWhat`, repository `portkey-admin-mcp`, and
workflow filename `release.yml` and environment `release`. Without it the npm
publish step fails with an auth error. Fix the trusted-publisher configuration,
then rerun the failed workflow jobs. Do not publish locally or create a
replacement tag outside the automated release path.

## Backfill an Existing Tag

Use the `Release` workflow's manual dispatch at the existing tag ref and pass
the same tag name, for example `gh workflow run release.yml --ref vX.Y.Z -f
tag=vX.Y.Z`. The workflow verifies that the tag exists and is reachable from
protected `main` before publishing. It never executes dependencies from a
dispatch-supplied ref: an npm version that already exists skips packaging, while
an unpublished version is built only when the requested tag equals the commit
GitHub selected through `--ref`. An optional `manifest_ref` may point to a
corrected `server.json`, but that ref must also be reachable from protected
`main`.
