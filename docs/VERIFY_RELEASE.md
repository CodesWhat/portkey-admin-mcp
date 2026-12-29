# Verify a Published Release

Stable npm releases are built from a version tag by
`.github/workflows/release.yml`. The workflow first runs the full CI suite,
builds one npm tarball in a job without OIDC publish permission, and then
publishes that exact artifact with npm Trusted Publishing and provenance.

## Verify npm signatures and provenance

Choose the exact version you plan to run. In a new empty directory, install it
without lifecycle scripts and ask npm to verify registry signatures and
provenance attestations:

```bash
npm init -y
npm install --ignore-scripts --save-exact portkey-admin-mcp@<version>
npm audit signatures
```

Replace `<version>` with the intended version. `npm audit signatures` needs npm 9.5.0 or later, which verifies provenance attestations as well as registry signatures. A successful audit reports verified
registry signatures and provenance for the installed dependency tree. Treat a
missing or invalid signature or attestation as a failed verification and do not
run that installation.

You can also open the version on
[npm](https://www.npmjs.com/package/portkey-admin-mcp?activeTab=versions), follow
its provenance link, and confirm that the attestation identifies:

- repository `CodesWhat/portkey-admin-mcp`;
- workflow `.github/workflows/release.yml`; and
- the expected version tag and source commit.

The npm provenance attestation connects the registry package to the GitHub
Actions build identity. It does not claim that separately generated GitHub
Release source archives are byte-for-byte identical to the npm tarball.

## Verify release assets

Each GitHub Release carries the npm tarball
(`portkey-admin-mcp-<version>.tgz`), a CycloneDX SBOM of its production
dependencies (`portkey-admin-mcp-<version>.cdx.json`) and the Claude Desktop
extension (`portkey-admin-mcp-<version>.mcpb`). The tarball and the extension
have GitHub artifact attestations, and the SBOM has one that names the tarball
as its subject. Download the assets, then verify them with the GitHub CLI:

```bash
gh release download v<version> --repo CodesWhat/portkey-admin-mcp --pattern 'portkey-admin-mcp-*'
gh attestation verify portkey-admin-mcp-<version>.tgz --repo CodesWhat/portkey-admin-mcp
gh attestation verify portkey-admin-mcp-<version>.tgz --repo CodesWhat/portkey-admin-mcp --predicate-type https://cyclonedx.org/bom --format json > verified-sbom-attestations.json
jq -e --slurpfile sbom portkey-admin-mcp-<version>.cdx.json \
  'any(.[]; .verificationResult.statement.predicate == $sbom[0])' \
  verified-sbom-attestations.json
```

The first verify checks the SLSA build provenance, and the same command works
on the `.mcpb` extension (`gh attestation verify
portkey-admin-mcp-<version>.mcpb --repo CodesWhat/portkey-admin-mcp`). The
second checks the SBOM attestation, which names the tarball as its subject, so verify the `.tgz` and
not the `.cdx.json`. The signed SBOM is carried inside that attestation, so the
`jq` step checks that the downloaded `.cdx.json` matches it; a swapped release
asset fails there. Releases published before the attestations were added have
neither asset.

The release also carries the signed build provenance bundle for the tarball and
the extension, named after the file it covers:
`portkey-admin-mcp-<version>.tgz.intoto.jsonl` and
`portkey-admin-mcp-<version>.mcpb.intoto.jsonl`. The download command above
already fetches them. Pass one with `--bundle` to verify against the file
instead of looking the attestation up through GitHub's attestation API. With
`--bundle`, `gh` checks the repository by the name recorded in the signing
certificate:

```bash
gh attestation verify portkey-admin-mcp-<version>.tgz --repo CodesWhat/portkey-admin-mcp \
  --bundle portkey-admin-mcp-<version>.tgz.intoto.jsonl
gh attestation verify portkey-admin-mcp-<version>.mcpb --repo CodesWhat/portkey-admin-mcp \
  --bundle portkey-admin-mcp-<version>.mcpb.intoto.jsonl
```

Releases up to 0.17.2 don't have the `.intoto.jsonl` files. The SBOM
attestation isn't attached, so verify it as shown above.

## Rebuild the extension and compare

The `.mcpb` is reproducible: two builds of the same commit give the same
sha256, and CI checks that on every run. The build stamps staged files with
`SOURCE_DATE_EPOCH` when it is set and otherwise with the commit time of the
checked-out commit, and it pins `TZ=UTC` for packing. To check a release asset
against the source, check out the tag, build, and compare:

```bash
git clone --branch v<version> https://github.com/CodesWhat/portkey-admin-mcp.git
cd portkey-admin-mcp
npm ci --ignore-scripts
npm run build:mcpb
shasum -a 256 dist-mcpb/portkey-admin-mcp-<version>.mcpb
shasum -a 256 portkey-admin-mcp-<version>.mcpb
```

The two hashes should match. Run the build from a checkout of the tag, because
the commit time comes from git. A different commit, or a different
`SOURCE_DATE_EPOCH`, gives a different hash.

## Verify project metadata

Confirm that the selected version agrees across these public records:

- the package version shown by `npm view portkey-admin-mcp@<version> version`;
- the matching `v<version>` tag and GitHub Release; and
- the version in `package.json` and `server.json` at that tag.

Before publication, the release workflow checks these version relationships,
installs its exact packed archive into a fresh prefix, verifies both executable
links, initializes stdio, and starts the HTTP executable on loopback.
See [the release process](./RELEASE.md) for the maintainer workflow and failure
handling.
