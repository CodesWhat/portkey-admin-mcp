# Contributing to Portkey Admin MCP

Issues and pull requests are welcome. Use a private GitHub security advisory,
not a public issue, for suspected vulnerabilities. See [`SECURITY.md`](SECURITY.md).

## Contribution process

1. Search existing issues and pull requests for related work.
2. Fork the repository and create a focused branch from the active `dev/<minor>`
   line, currently `dev/0.17`.
3. Install Node.js 24+, npm 12, and the free [Qlty CLI](https://docs.qlty.sh/cli/quickstart), then run `npm install`. Qlty Cloud login is not required for CLI checks.
4. Make the change with tests and documentation where required.
5. Run `npm run ci`.
6. Open a pull request into that development line describing the problem, the
   chosen approach, security or compatibility effects, and the verification
   performed.

Maintainers review pull requests and may request changes. A maintainer merges a
change after the required checks and review policy pass. Opening a pull request
does not guarantee that a proposal will be accepted.

Maintainers schedule CodeRabbit reviews explicitly. Automatic reviews and reviews
on each push are disabled. Maintainers request an incremental review after a fix
batch, and merge only after the required checks and review policy pass.
Ordinary dependency updates await dashboard approval; urgent security updates
retain their existing exception.

Maintainers promote the reviewed development line to protected `main` through
a separate pull request. Version changes on `main` start the automated release
flow. [The release guide](docs/RELEASE.md) owns the active-line and promotion
procedure; Renovate targets the same development line. A new minor line starts
when its release scope is assigned, rather than from an assumed next version.

## Acceptable contributions

- Keep changes focused. Do not mix unrelated refactoring into a fix or feature.
- Use TypeScript and the existing ESM, service, schema, and tool-registration
  patterns.
- Keep tool names and input contracts backwards compatible unless the change is
  explicitly approved as a breaking release.
- Run Biome rather than hand-formatting TypeScript or JSON.
- Add automated tests for major new functionality and regression tests for bug
  fixes where a stable reproducer is possible.
- Parsers that take untrusted input get a fast-check property in
  `tests/property-parsers.test.ts` (fixed seed; a failure prints the seed and
  path to replay).
- Update `ENDPOINTS.md`, the README, roadmap, or deployment documentation when
  public behavior changes.
- Never commit API keys, tokens, `.env` files, production data, or Vercel
  environment exports.
- Keep dependencies necessary and review their license, maintenance, and
  security impact before adding them.

The complete local gate is:

```bash
npm run ci
```

It runs Qlty CLI checks, linting, unused-code analysis, production and test type checks, unit and
contract tests, the build, MCP tool-quality verification, protocol tests, and
README/tool inventory checks.

The pre-commit hook keeps the staged Biome check. Pre-push also runs
`npm run quality`, which checks all tracked files with Qlty's configured lint
and security plugins and fails on findings or tool errors. CI runs that same
command inside the existing required `checks` job. `qlty smells --all` reports
duplication and complexity locally and in CI; those existing findings remain
advisory.
Each CI run publishes `quality-reports` artifacts containing the local check
results, duplication/complexity report, and metrics. These reports identify
the analyzed commit through the workflow run and are retained for 14 days.

Qlty Cloud still owns the hosted maintainability badge and hosted issue
history. Coverage goes to Codecov instead: the separate Coverage workflow
uploads the report there on every PR and on pushes to `main` and `codex/**`, the status checks are
informational, and the coverage badge and PR comparison come from Codecov.
Cloud analysis limits do not affect the standalone CLI or the 80% coverage
floor enforced by GitHub Actions. No supported import of local `check`, `smells`, or `metrics`
results was found in the [CLI documentation](https://docs.qlty.sh/cli-vs-cloud)
or the [public API](https://api.qlty.sh/openapi.json), so local enforcement does
not refresh the official maintainability badge. Keeping that badge current
still requires Cloud analysis. See the [analysis-minute billing rules](https://docs.qlty.sh/cloud/billing/analysis-minutes).
The required check names remain `actionlint`, `dependency-review`, and `checks`.

## Mutation testing

Stryker mutates the security-critical core (`src/lib/auth.ts`, `security.ts`,
`http-app.ts`, `credential-redaction.ts`, `limits.ts`, `request-path.ts`,
`path-segment.ts` and `src/services/base.service.ts`) and reports which mutants
the tests miss. The `Mutation` workflow runs it weekly and on manual dispatch,
not on pull requests. It runs one job per shard (`redaction`, `core`, `server`, `tools` and `services`,
defined in `stryker.config.mjs`) and publishes each score in its job summary and
a `mutation-report-<shard>` artifact. A shard fails when its score drops below
85% (the first full run on 2026-12-14 scored 88.82%).

To run it locally, mutate one small file at a time and keep the concurrency low:

```sh
npx stryker run --mutate src/lib/request-path.ts --concurrency 2
```

`npm run test:mutation` runs the full file list and takes much longer, so leave
that to CI. Reports land in `reports/mutation/`, which Git ignores. The
[configuration](stryker.config.mjs) explains the runner choice.

Tests that spawn a child process, like `tests/http-server.test.ts` running
`src/server.ts`, count too. The child inherits the active mutant through the
environment, and `scripts/stryker-child-coverage.mjs` reports which mutants the
child reached back to the test process during the dry run. If you spawn another
child in a test, pass `...process.env` to it so the mutant stays active.

## Fuzzing

Jazzer.js runs coverage-guided fuzz targets from `fuzz/`, one file per target:
the request-path classifiers, the Host and Origin allow-list, the private-host
guard, credential redaction, header redaction for logs and audit records,
the word splitting behind key-name matching (`key-words`), the walk that
refuses a write payload carrying the redaction marker (`marker-walk`),
`buildQueryString`, `diffJson`, the caller-key header check, exact-value
scrubbing of tool results, the `time_range` grammar, the path segment guard,
the bounded body readers (`readBoundedText` and `readBoundedJson`), upstream
error bodies (`parseErrorResponse`), the normalised tool result
(`normalizeToolResult`), the `PORTKEY_TOOLS` and `PORTKEY_TOOLS_EXCLUDE` name
lists and the tool wrapper's handling of bad arguments. Each target
throws when an invariant breaks and judges the code against the oracles the
seeded tests already use (WHATWG `URL`, `net.BlockList`, `URLSearchParams`, a
replay of the diff). The `Fuzz` workflow runs every target for 10 minutes a
week and on manual dispatch, not on pull requests. A dispatched run can fuzz
just some targets by name (the file names in `fuzz/`; empty means all):

```sh
gh workflow run fuzz.yml -f targets=caller-key,time-range -f minutes=45
```

The `Mutation` workflow takes a `mutate` input the same way, a comma-separated list of `src/` paths (empty runs every shard; a list runs as one shard named `custom`):

```sh
gh workflow run mutation.yml -f mutate=src/lib/redact-values.ts,src/lib/caller-key.ts
```

Run one target locally for 30 seconds:

```sh
npm run fuzz -- request-path --seconds 30
```

`npm run fuzz:smoke` runs every target for 10 seconds each. Keep local runs
short and leave long ones to CI.

Jazzer.js can't instrument TypeScript directly (under tsx the code runs with no
coverage feedback), so `scripts/fuzz.mjs` transpiles `fuzz/` and `src/` to
plain ESM in `.fuzz-build/` first and instruments only `src/`. New inputs go to
`.fuzz-corpus/<target>/`. The committed seeds in `fuzz/corpus/<target>/` and
the dictionaries in `fuzz/dict/` are read but never written. A target reads its
integer choices from the end of the input and its strings from the front.

A target that needs `await` exports `async function fuzz`. `scripts/fuzz.mjs`
spots that and leaves out `--sync`, because with it Jazzer.js never awaits the
promise and a failed assertion would pass unseen.

A crash, timeout or out-of-memory input is written to `.fuzz-artifacts/`. In
CI it is the `fuzz-crash-<target>` artifact on the failed job. Replay it with:

```sh
npm run fuzz -- request-path --repro .fuzz-artifacts/request-path-crash-<hash>
```

If the input shows a bug in `src/`, add it as a regression test in `tests/`
and fix the code. If the oracle in the target was wrong, fix the target. Either
way, copy a small input that taught the fuzzer something into
`fuzz/corpus/<target>/`.

`package.json` overrides `tar` to 8.1.8 under `@jazzer.js/core`. Jazzer.js
doesn't depend on `tar` itself. It comes in through `@jazzer.js/fuzzer`, then
`cmake-js@8.0.1` (which asks for `tar@^7.5.6`) to build the native addon, and
`npm audit` flagged that 7.x range. The override clears it. Drop it once
`cmake-js` ships a `tar` range that audits clean. `npm ls tar` shows the path.

## Commit messages

Use Conventional Commits:

```text
<type>(<optional-scope>): <imperative description>
```

Common types are `feat`, `fix`, `docs`, `test`, `refactor`, `build`, `ci`, and
`chore`. Keep the subject concise, lowercase, and without a trailing period.

## License

By contributing, you agree that your contribution is licensed under the
repository's [MIT License](LICENSE).
