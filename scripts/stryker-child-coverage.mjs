// Carries Stryker's mutation coverage across child processes (roadmap 0zt).
//
// tests/http-server.test.ts runs src/server.ts in a child process. The child
// already sees the active mutant, because the instrumented code reads
// __STRYKER_ACTIVE_MUTANT__ from process.env and the test spawns it with
// `...process.env`. What it doesn't do is report coverage: the tap runner's hook
// only runs in the test process, so a mutant reached only through the child
// looks uncovered and, under perTest analysis, is never run against that suite.
//
// This file is preloaded twice, and which half runs depends on the environment.
//
// In the test process, during the dry run only, it makes a scratch directory,
// points STRYKER_CHILD_COVERAGE_DIR at it, and adds itself to NODE_OPTIONS so
// every child inherits the preload. When the test process exits it folds the
// child coverage files into the hook's coverage object. The listener is
// prepended because the hook writes its output file from its own exit listener,
// which was registered first.
//
// In a child, the directory variable is already set. It writes its static
// coverage to <dir>/<pid>.json on exit.
//
// Outside a Stryker dry run neither half does anything.
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DIR_VARIABLE = "STRYKER_CHILD_COVERAGE_DIR";
const namespace = process.env.STRYKER_NAMESPACE ?? "__stryker__";
const coverageDir = process.env[DIR_VARIABLE];

if (coverageDir) {
	process.on("exit", () => {
		const covered = globalThis[namespace]?.mutantCoverage?.static;
		if (!covered || Object.keys(covered).length === 0) return;
		try {
			writeFileSync(
				join(coverageDir, `${process.pid}.json`),
				JSON.stringify(covered),
			);
		} catch {
			// The test process already removed the directory. Nothing left to report to.
		}
	});
} else if (process.env.STRYKER_DRY_RUN === "true") {
	const dir = mkdtempSync(join(tmpdir(), "stryker-child-coverage-"));
	const self = pathToFileURL(fileURLToPath(import.meta.url)).href;
	process.env[DIR_VARIABLE] = dir;
	process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, `--import ${self}`]
		.filter(Boolean)
		.join(" ");

	process.prependListener("exit", () => {
		try {
			const ns = globalThis[namespace];
			if (!ns) return;
			ns.mutantCoverage ??= { static: {}, perTest: {} };
			const target = ns.mutantCoverage.static;
			for (const name of readdirSync(dir)) {
				const covered = JSON.parse(readFileSync(join(dir, name), "utf8"));
				for (const [mutantId, hits] of Object.entries(covered)) {
					target[mutantId] = (target[mutantId] ?? 0) + hits;
				}
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
}
