// Builds the .mcpb desktop extension (MCP Bundle) for Claude Desktop and other
// MCPB hosts. Stages a clean directory with the built server, its production
// dependencies and the manifest, validates it, then packs it with the official
// CLI into dist-mcpb/portkey-admin-mcp-<version>.mcpb. The bundle is
// reproducible: staged files carry the commit time (or SOURCE_DATE_EPOCH), and
// the packer runs with a pinned clock and sorted file order.
import { execFileSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	lutimesSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const mcpbCli = join(root, "node_modules/@anthropic-ai/mcpb/dist/cli/cli.js");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

const packageJson = JSON.parse(
	readFileSync(join(root, "package.json"), "utf8"),
);
const version = packageJson.version;
const manifest = JSON.parse(
	readFileSync(join(root, "mcpb/manifest.json"), "utf8"),
);

if (!existsSync(mcpbCli)) {
	throw new Error(
		"@anthropic-ai/mcpb is not installed. Run npm ci in the repository root first.",
	);
}

function run(command, args, cwd, env) {
	execFileSync(command, args, {
		cwd,
		stdio: "inherit",
		...(env === undefined ? {} : { env: { ...process.env, ...env } }),
	});
}

// A zip entry's DOS date runs from 1980-01-01 to 2107-12-31, which also keeps
// the value far under year 9999 and Number.MAX_SAFE_INTEGER / 1000.
const MIN_EPOCH = 315_532_800;
const MAX_EPOCH = 4_354_819_199;

// SOURCE_DATE_EPOCH when set, otherwise the commit time.
function resolveSourceDateEpoch() {
	const fromEnv = process.env.SOURCE_DATE_EPOCH;
	const raw =
		fromEnv !== undefined && fromEnv !== ""
			? fromEnv
			: execFileSync("git", ["log", "-1", "--format=%ct"], {
					cwd: root,
					encoding: "utf8",
				}).trim();
	const seconds = Number(raw);
	if (!/^\d+$/.test(raw) || seconds < MIN_EPOCH || seconds > MAX_EPOCH) {
		throw new Error(
			`Expected whole seconds between 1980-01-01 and 2107-12-31 (the range a zip entry can store) for the build time, got "${raw}"`,
		);
	}
	return seconds;
}

// Stamp a directory and everything under it, directories and symlinks
// included, without following symlinks out of the stage.
function stampTree(dir, seconds) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			stampTree(path, seconds);
		} else {
			lutimesSync(path, seconds, seconds);
		}
	}
	lutimesSync(dir, seconds, seconds);
}

const sourceDateEpoch = resolveSourceDateEpoch();

run(npm, ["run", "build"], root);

const stage = mkdtempSync(join(tmpdir(), "portkey-mcpb-"));
try {
	cpSync(join(root, "build"), join(stage, "build"), { recursive: true });
	for (const file of [
		"package.json",
		"package-lock.json",
		"LICENSE",
		"README.md",
	]) {
		cpSync(join(root, file), join(stage, file));
	}

	// package.json is the version source of truth; the packed manifest always
	// carries it, even if mcpb/manifest.json lags behind during release prep.
	manifest.version = version;
	writeFileSync(
		join(stage, "manifest.json"),
		`${JSON.stringify(manifest, null, "\t")}\n`,
	);

	run(
		npm,
		["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
		stage,
	);

	run(
		process.execPath,
		[mcpbCli, "validate", join(stage, "manifest.json")],
		root,
	);

	const outDir = join(root, "dist-mcpb");
	const output = join(outDir, `portkey-admin-mcp-${version}.mcpb`);
	mkdirSync(outDir, { recursive: true });
	stampTree(stage, sourceDateEpoch);
	// The packer ignores file times and stamps entries with the clock, so the
	// preload pins the clock and sorts its directory walk. TZ is fixed because
	// the zip stores local wall-clock time.
	run(
		process.execPath,
		[
			"--import",
			join(root, "scripts/mcpb-pack-preload.mjs"),
			mcpbCli,
			"pack",
			stage,
			output,
		],
		root,
		{ SOURCE_DATE_EPOCH: String(sourceDateEpoch), TZ: "UTC" },
	);

	const bytes = statSync(output).size;
	console.log(`\n${output}`);
	console.log(`${(bytes / (1024 * 1024)).toFixed(2)} MiB (${bytes} bytes)`);
} finally {
	rmSync(stage, { recursive: true, force: true });
}
