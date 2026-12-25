// Mutation testing for the security-critical core (roadmap ST2). Runs weekly in
// .github/workflows/mutation.yml, not on pull requests.
//
// Runner: @stryker-mutator/tap-runner. The suite uses node:test through tsx, and
// the tap runner launches one `node --import tsx <file>` process per test file
// with Stryker's hook preloaded. That gives per-test coverage analysis, so each
// mutant only runs the test files that reach it. The command runner can't do
// that (it has no coverage analysis and would run the whole suite per mutant).
// The tests/mcp-e2e and tests/redis-integration files are left out because they
// need a built server or a Redis instance, and the `test` script skips them too.
//
// tsconfigFile points at a path that doesn't exist on purpose. Stryker's sandbox
// preprocessor calls ts.parseConfigFileTextToJson to rewrite tsconfig paths, and
// TypeScript 7 no longer ships that API, so it throws. The rewrite only matters
// for tsconfig files that extend or reference files outside the project, and ours
// doesn't, so skipping it is safe. tsx still reads tsconfig.json from the sandbox.
// Files to mutate, grouped into the shards the weekly workflow runs as separate
// jobs. The full list takes well over the 240 minute job timeout in one run
// (mcp-server.ts is about 40 minutes and tools/index.ts about 90, and core timed
// out at 150 minutes on 2026-12-25 before redaction was split from it), so
// mutation.yml reads this object to build its matrix. Order inside a group is
// kept; a plain `npm run test:mutation` still mutates every shard's files. The
// services shard holds the 24 service files
// other than base.service.ts, which stays in core. Scoped runs took about 12
// minutes for 23 files and 2 minutes for analytics, so it should run in about
// 14 minutes.
export const mutationShards = {
	redaction: ["src/lib/credential-redaction.ts", "src/lib/redact-values.ts"],
	core: [
		"src/lib/auth.ts",
		"src/lib/security.ts",
		"src/lib/http-app.ts",
		"src/lib/limits.ts",
		"src/lib/request-path.ts",
		"src/lib/path-segment.ts",
		"src/services/base.service.ts",
		"src/lib/caller-key.ts",
		"src/lib/base-url.ts",
		"src/tools/discover.ts",
	],
	server: ["src/lib/mcp-server.ts"],
	tools: ["src/tools/index.ts"],
	services: [
		"src/services/access-policies.service.ts",
		"src/services/analytics.service.ts",
		"src/services/audit.service.ts",
		"src/services/collections.service.ts",
		"src/services/configs.service.ts",
		"src/services/deployments.service.ts",
		"src/services/egress-allowlist.service.ts",
		"src/services/guardrails.service.ts",
		"src/services/health.service.ts",
		"src/services/integrations.service.ts",
		"src/services/keys.service.ts",
		"src/services/labels.service.ts",
		"src/services/limits.service.ts",
		"src/services/logging.service.ts",
		"src/services/mcp-integrations.service.ts",
		"src/services/mcp-servers.service.ts",
		"src/services/organisation.service.ts",
		"src/services/partials.service.ts",
		"src/services/prompts.service.ts",
		"src/services/providers.service.ts",
		"src/services/secret-references.service.ts",
		"src/services/tracing.service.ts",
		"src/services/users.service.ts",
		"src/services/workspaces.service.ts",
	],
};

export default {
	tsconfigFile: "tsconfig.stryker-skip.json",
	testRunner: "tap",
	tap: {
		// The glob package has no "!" negation, so the exclusions are an extglob.
		testFiles: ["tests/!(mcp-e2e|redis-integration).test.ts"],
		// Setting nodeArgs replaces the default, which carries --test-reporter=tap.
		// Without it Stryker can't parse results and reports test failures as errors.
		// The second --import drops the hook's signal listeners so the HTTP shutdown
		// tests can emit SIGTERM and SIGINT; see scripts/stryker-keep-signals.mjs.
		// The third --import carries coverage out of child processes the tests
		// spawn; see scripts/stryker-child-coverage.mjs.
		nodeArgs: [
			"--test-reporter=tap",
			"--import",
			"tsx",
			"--import",
			"./scripts/stryker-keep-signals.mjs",
			"--import",
			"./scripts/stryker-child-coverage.mjs",
		],
	},
	mutate: Object.values(mutationShards).flat(),
	// tests/http-server.test.ts runs src/server.ts in a child process. The child
	// inherits the active mutant through the environment, so it can kill mutants.
	// Coverage needed help: scripts/stryker-child-coverage.mjs reports what the
	// child reached back to the test process, so perTest attributes it.
	coverageAnalysis: "perTest",
	ignoreStatic: true,
	incremental: false,
	reporters: ["html", "json", "clear-text", "progress"],
	htmlReporter: { fileName: "reports/mutation/mutation.html" },
	jsonReporter: { fileName: "reports/mutation/mutation.json" },
	tempDirName: ".stryker-tmp",
	// Local qlty runs symlink cache dirs into .qlty (logs holds a unix socket
	// the sandbox copy can't handle: ENOTSUP). Keep the tracked qlty.toml,
	// which release-readiness reads, and skip qlty's local runtime output.
	ignorePatterns: [
		".qlty/logs",
		".qlty/out",
		".qlty/plugin_cachedir",
		".qlty/results",
		".qlty/sources",
		".qlty/configs",
	],
	cleanTempDir: true,
	// First full run (2026-12-14, run 49275884501) scored 88.82%. break sits a
	// few points under that so run-to-run timeout noise doesn't fail the job,
	// but a real drop in test strength does.
	thresholds: { high: 90, low: 80, break: 85 },
};
