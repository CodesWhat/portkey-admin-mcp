// Builds the .mcpb desktop extension (MCP Bundle) for Claude Desktop and other
// MCPB hosts. Stages a clean directory with the built server, its production
// dependencies and the manifest, validates it, then packs it with the official
// CLI into dist-mcpb/portkey-admin-mcp-<version>.mcpb.
import { execFileSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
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

function run(command, args, cwd) {
	execFileSync(command, args, { cwd, stdio: "inherit" });
}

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
	run(process.execPath, [mcpbCli, "pack", stage, output], root);

	const bytes = statSync(output).size;
	console.log(`\n${output}`);
	console.log(`${(bytes / (1024 * 1024)).toFixed(2)} MiB (${bytes} bytes)`);
} finally {
	rmSync(stage, { recursive: true, force: true });
}
