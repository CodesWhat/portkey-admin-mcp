#!/usr/bin/env node
// Runs the Jazzer.js fuzz targets in fuzz/*.ts.
//
//   node scripts/fuzz.mjs <target> [--seconds 30]   one target
//   node scripts/fuzz.mjs --all [--seconds 10]      every target, in turn
//   node scripts/fuzz.mjs <target> --repro <file>   replay one input, e.g. a crash file
//
// Jazzer.js cannot instrument TypeScript directly (its docs say so too). Run
// under `node --import tsx`, src/*.ts loaded but gave no coverage feedback
// ("no interesting inputs were found"), so the fuzzer never learned anything.
// Plain ESM JavaScript instruments fine, even with tsx loaded. This script transpiles fuzz/ and src/ to plain ESM JavaScript in .fuzz-build/
// with esbuild (one file per module, no bundling, inline source maps) and
// fuzzes that. Only .fuzz-build/src/ is instrumented.
//
// New corpus entries go to .fuzz-corpus/<target>/ (the CI cache path). The
// committed seeds in fuzz/corpus/<target>/ are read but never written to.
// Crash, timeout and oom inputs land in .fuzz-artifacts/.
import { spawnSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILD_DIR = ".fuzz-build";
const WORK_CORPUS_DIR = ".fuzz-corpus";
const ARTIFACT_DIR = ".fuzz-artifacts";
// Prototype pollution stays on for the json diff and redaction targets. The
// others hook child_process, fs and network calls the targets never reach.
const DISABLED_DETECTORS = [
	"command-injection",
	"path-traversal",
	"remote-code-execution",
	"ssrf",
];

const targets = globSync("fuzz/*.ts", { cwd: root })
	.map((file) => path.basename(file, ".ts"))
	.sort();

// Jazzer.js only awaits the promise an async fuzz function returns when it
// runs without --sync; with it, a rejection is never seen and the target
// passes whatever it finds. A target declares itself async by exporting
// `async function fuzz`, and gets no --sync below.
const asyncTargets = new Set(
	targets.filter((name) =>
		/^export\s+async\s+function\s+fuzz\b/m.test(
			readFileSync(path.join(root, "fuzz", `${name}.ts`), "utf8"),
		),
	),
);

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		all: { type: "boolean", default: false },
		seconds: { type: "string", default: "30" },
		repro: { type: "string" },
	},
});

const seconds = Number(values.seconds);
if (!Number.isInteger(seconds) || seconds < 1) {
	fail(`--seconds must be a positive integer, got "${values.seconds}"`);
}
const selected = values.all ? targets : positionals;
if (selected.length === 0) {
	fail(`Name a target or pass --all. Targets: ${targets.join(", ")}`);
}
for (const name of selected) {
	if (!targets.includes(name)) {
		fail(`Unknown target "${name}". Targets: ${targets.join(", ")}`);
	}
}
if (values.repro && selected.length !== 1) {
	fail("--repro takes exactly one target");
}

function fail(message) {
	console.error(message);
	process.exit(2);
}

await build({
	absWorkingDir: root,
	entryPoints: globSync(["fuzz/**/*.ts", "src/**/*.ts"], { cwd: root }),
	outdir: BUILD_DIR,
	outbase: ".",
	format: "esm",
	platform: "node",
	target: "node24",
	sourcemap: "inline",
	logLevel: "warning",
});

const cli = createRequire(import.meta.url).resolve(
	"@jazzer.js/core/dist/cli.js",
);
mkdirSync(path.join(root, ARTIFACT_DIR), { recursive: true });

let failed = 0;
for (const name of selected) {
	const seeds = `fuzz/corpus/${name}`;
	const dictionary = `fuzz/dict/${name}.dict`;
	const corpusArgs = values.repro
		? [values.repro]
		: [
				`${WORK_CORPUS_DIR}/${name}`,
				...(existsSync(path.join(root, seeds)) ? [seeds] : []),
			];
	if (!values.repro) {
		mkdirSync(path.join(root, WORK_CORPUS_DIR, name), { recursive: true });
	}
	const engineArgs = [
		`-artifact_prefix=${ARTIFACT_DIR}/${name}-`,
		"-max_len=2048",
		...(values.repro ? [] : [`-max_total_time=${seconds}`]),
		...(existsSync(path.join(root, dictionary)) ? [`-dict=${dictionary}`] : []),
	];
	const args = [
		cli,
		`${BUILD_DIR}/fuzz/${name}.js`,
		...corpusArgs,
		...(asyncTargets.has(name) ? [] : ["--sync"]),
		`--includes=${BUILD_DIR}/src/`,
		"--excludes=node_modules",
		...DISABLED_DETECTORS.map((id) => `--disableBugDetectors=${id}`),
		"--",
		...engineArgs,
	];
	console.log(
		`\n== fuzz ${name} (${values.repro ? "replay" : `${seconds}s`}) ==`,
	);
	const result = spawnSync(process.execPath, args, {
		cwd: root,
		stdio: "inherit",
	});
	if (result.status !== 0) {
		failed++;
		console.error(
			`fuzz ${name} failed (exit ${result.status ?? result.signal})`,
		);
	}
}

if (failed > 0) {
	console.error(`\n${failed} of ${selected.length} fuzz target(s) failed.`);
	process.exit(1);
}
