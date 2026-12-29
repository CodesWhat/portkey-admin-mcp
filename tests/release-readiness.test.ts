import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

test("candidate versions leave stable distribution channels in place", (t) => {
	const directory = mkdtempSync(join(tmpdir(), "portkey-candidate-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const metadata = join(directory, "package.json");
	writeFileSync(
		join(directory, "git"),
		'#!/bin/sh\ncat "$PORTKEY_TEST_RELEASE_METADATA"\n',
		{ mode: 0o755 },
	);

	for (const config of ["vercel.json", "website/vercel.json"]) {
		const { ignoreCommand } = JSON.parse(
			readFileSync(join(root, config), "utf8"),
		);
		assert.ok(ignoreCommand.length <= 256, `${config} exceeds Vercel's limit`);
		for (const [channel, version, code] of [
			["production", "0.17.0-rc.1", 0],
			["production", "0.17.0", 1],
			["production", "01.2.3", 0],
			["production", "1.01.3", 0],
			["production", "1.2.03", 0],
			["production", ["0.17.0"], 0],
			["preview", "0.17.0-rc.1", 1],
			["development", "0.17.0-rc.1", 1],
		] as const) {
			writeFileSync(metadata, JSON.stringify({ version }));
			const result = spawnSync("sh", ["-c", ignoreCommand], {
				env: {
					...process.env,
					PATH: `${directory}:${process.env.PATH}`,
					PORTKEY_TEST_RELEASE_METADATA: metadata,
					VERCEL_ENV: channel,
				},
			});
			assert.equal(result.status, code, `${config} ${channel} ${version}`);
		}
	}

	const workflow = readFileSync(
		join(root, ".github/workflows/release.yml"),
		"utf8",
	);
	assert.match(
		workflow,
		/ {2}publish-registry:\n(?: {4}[^\n]+\n)*? {4}if: \$\{\{ !contains\(needs\.release-ref\.outputs\.tag, '-'\) \}\}/,
	);
});

test("Docker startup selects the same normalized transport as its probe", (t) => {
	const directory = mkdtempSync(join(tmpdir(), "portkey-launcher-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	mkdirSync(join(directory, "build"));
	writeFileSync(join(directory, "build/server.js"), "console.log('http')");
	writeFileSync(join(directory, "build/index.js"), "console.log('stdio')");
	const dockerfile = readFileSync(`${root}Dockerfile`, "utf8");
	const commands = [...dockerfile.matchAll(/^\s*CMD (\[.*\])$/gm)];
	const command = commands.at(-1)?.[1];
	assert.ok(command);
	const [executable, ...args] = JSON.parse(command) as string[];
	assert.ok(executable);
	const cases: [string | undefined, string][] = [
		[undefined, "stdio"],
		[" http ", "http"],
		["http", "http"],
		["\thttp\n", "http"],
		["stdio", "stdio"],
		["", "stdio"],
	];
	for (const [transport, expected] of cases) {
		const env = { ...process.env };
		if (transport === undefined) {
			delete env.MCP_TRANSPORT;
		} else {
			env.MCP_TRANSPORT = transport;
		}
		const result = spawnSync(executable, args, {
			cwd: directory,
			env,
			encoding: "utf8",
			timeout: 5000,
		});
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), expected, JSON.stringify(transport));
	}
});

test("Docker health check uses the server's normalized transport and port", async (t) => {
	let requests = 0;
	let status = 200;
	const server = createServer((_request, response) => {
		requests += 1;
		response.writeHead(status).end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const dockerfile = readFileSync(`${root}Dockerfile`, "utf8");
	const command = dockerfile.match(/HEALTHCHECK[\s\S]*?\n\s*CMD (\[.*\])/)?.[1];
	assert.ok(command);
	const [executable, ...args] = JSON.parse(command) as string[];
	assert.ok(executable);
	const check = (environment: Record<string, string>) =>
		new Promise<number | null>((resolve, reject) => {
			const child = spawn(executable, args, {
				env: { ...process.env, PORT: "", MCP_PORT: "", ...environment },
				stdio: "ignore",
				timeout: 5000,
			});
			child.once("error", reject);
			child.once("exit", resolve);
		});
	const port = String(address.port);
	assert.equal(await check({ MCP_TRANSPORT: " http ", PORT: ` ${port} ` }), 0);
	assert.equal(requests, 1, "HTTP mode must actually request /health");
	assert.equal(
		await check({ MCP_TRANSPORT: "http", PORT: " ", MCP_PORT: ` ${port} ` }),
		0,
	);
	assert.equal(requests, 2, "blank PORT must fall back to trimmed MCP_PORT");
	status = 503;
	assert.equal(await check({ MCP_TRANSPORT: "http", PORT: port }), 1);
	assert.equal(await check({ MCP_TRANSPORT: "stdio", PORT: port }), 0);
	assert.equal(requests, 3, "stdio health checks must not make HTTP requests");
});

function readJson(path: string): Record<string, unknown> {
	return JSON.parse(readFileSync(`${root}${path}`, "utf8"));
}

test("all published manifests use the npm package version", () => {
	const packageJson = readJson("package.json");
	const packageLock = readJson("package-lock.json");
	const server = readJson("server.json");
	const lobeHub = readJson("lhm.plugin.json");
	const lockPackages = packageLock.packages as Record<
		string,
		Record<string, unknown>
	>;
	const serverPackages = server.packages as Array<Record<string, unknown>>;

	assert.equal(packageLock.version, packageJson.version);
	assert.equal(lockPackages[""].version, packageJson.version);
	assert.equal(server.version, packageJson.version);
	assert.equal(serverPackages[0]?.version, packageJson.version);
	assert.equal(lobeHub.version, packageJson.version);
});

test("the MCP Registry description satisfies the current length limit", () => {
	const server = readJson("server.json");
	const description = server.description;

	assert.equal(typeof description, "string");
	assert.ok(
		(description as string).length <= 100,
		"server.json description must be at most 100 characters",
	);
});

test("npm and MCP Registry use the same canonical project description", () => {
	const packageJson = readJson("package.json");
	const server = readJson("server.json");

	assert.equal(server.description, `${packageJson.description}.`);
});

test("the distribution inventory covers maintained and observed listings", () => {
	const inventory = readFileSync(`${root}docs/DISTRIBUTION.md`, "utf8");

	for (const surface of [
		"npm",
		"MCP Registry",
		"LobeHub",
		"Glama",
		"Awesome MCP Servers",
		"Docker MCP Catalog",
		"PulseMCP",
		"mcp.so",
		"mcpservers.org",
		"FindMCP",
		"Enterprise DNA",
		"Smithery",
	]) {
		assert.match(inventory, new RegExp(surface, "i"));
	}
	assert.match(inventory, /scttbnsn-portkey-admin-mcp/);
});

test("an existing release can republish a corrected MCP Registry manifest", () => {
	const workflowSource = readFileSync(
		`${root}.github/workflows/release.yml`,
		"utf8",
	);

	assert.match(workflowSource, /manifest_ref:/);
	assert.match(workflowSource, /needs\.release-ref\.outputs\.manifest_commit/);
	assert.match(workflowSource, /needs\.release-ref\.outputs\.tag_commit/);
	assert.match(
		workflowSource,
		/git merge-base --is-ancestor "\$manifest_commit" origin\/main/,
	);
});

test("Qlty pins Biome and leaves Knip to the locked CI install", () => {
	const packageJson = readJson("package.json");
	const devDependencies = packageJson.devDependencies as Record<string, string>;
	const scripts = packageJson.scripts as Record<string, string>;
	const biomeVersion = devDependencies["@biomejs/biome"];
	const biomeConfig = readJson("biome.json");
	const qltyConfig = readFileSync(`${root}.qlty/qlty.toml`, "utf8");

	assert.equal(
		biomeConfig.$schema,
		`https://biomejs.dev/schemas/${biomeVersion}/schema.json`,
	);
	assert.match(
		qltyConfig,
		new RegExp(
			`\\[\\[plugin\\]\\]\\s+name = "biome"\\s+version = "${biomeVersion}"`,
		),
	);
	assert.doesNotMatch(qltyConfig, /\[\[plugin\]\]\s+name = "knip"/);
	assert.match(scripts.ci, /npm run knip/);
});

test("every publishing job uses the protected release environment", () => {
	const workflowSource = readFileSync(
		`${root}.github/workflows/release.yml`,
		"utf8",
	);
	const releaseGuide = readFileSync(`${root}docs/RELEASE.md`, "utf8");

	assert.match(
		workflowSource,
		/git merge-base --is-ancestor "\$tag_commit" origin\/main/,
	);
	assert.equal(
		workflowSource.match(/^\s{4}environment: release$/gm)?.length,
		4,
		"GitHub Release, npm publish, MCP Registry publish and the attestation signing job must all use the release environment",
	);
	const attestHeader = workflowSource.match(
		/^ {2}attest-release-assets:\n[\s\S]*?(?=^ {2}permissions:|^ {4}permissions:)/m,
	);
	assert.match(
		attestHeader?.[0] ?? "",
		/^ {4}environment: release$/m,
		"attest-release-assets holds id-token: write and must run in the release environment",
	);
	assert.match(
		releaseGuide,
		/Do not configure required reviewers or a wait timer/i,
		"release publishing must run without a manual deployment approval",
	);
	assert.match(releaseGuide, /branch policy `main`/i);
	assert.match(releaseGuide, /tag policy `v\*`/i);
	assert.doesNotMatch(releaseGuide, /Prevent self-review/i);
});

test("release assets get an SBOM and attestations without gating the npm publish", () => {
	const workflowSource = readFileSync(
		`${root}.github/workflows/release.yml`,
		"utf8",
	);
	const jobBlock = (name: string): string => {
		const match = workflowSource.match(
			new RegExp(
				`^ {2}${name}:\\n[\\s\\S]*?(?=^ {2}[a-z][\\w-]*:\\n|(?![\\s\\S]))`,
				"m",
			),
		);
		assert.ok(match, `release.yml must define the ${name} job`);
		return match[0];
	};
	const attestJob = jobBlock("attest-release-assets");
	const publishJob = jobBlock("publish-npm");

	assert.match(workflowSource, /node scripts\/generate-sbom\.mjs "\$sbom"/);
	assert.match(
		attestJob,
		/needs: \[release-ref, github-release, package-npm, package-mcpb\]/,
	);
	assert.match(
		attestJob,
		/permissions:\n\s+contents: write.*\n\s+id-token: write.*\n\s+attestations: write.*\n/,
	);
	assert.match(attestJob, /actions\/attest-build-provenance@[0-9a-f]{40}/);
	assert.match(attestJob, /actions\/attest@[0-9a-f]{40}/);
	assert.match(attestJob, /sbom-path:/);
	assert.match(attestJob, /gh release upload .* --clobber/);
	// The signed provenance bundles ship as <asset>.intoto.jsonl assets.
	assert.match(
		attestJob,
		/Attest tarball build provenance\n\s+id: attest-tarball\n/,
	);
	assert.match(
		attestJob,
		/TARBALL_BUNDLE: \$\{\{ steps\.attest-tarball\.outputs\.bundle-path \}\}/,
	);
	assert.equal(
		attestJob.match(/outputs\.bundle-path/g)?.length,
		2,
		"bundle paths reach the shell through env only",
	);
	assert.match(attestJob, /if \[\[ ! -s "\$bundle" \]\]; then[\s\S]*?exit 1/);
	assert.match(attestJob, /\$\(basename "\$asset"\)\.intoto\.jsonl/);
	assert.match(
		attestJob,
		/Release tag moved after validation[\s\S]*?attach_provenance "\$TARBALL" "\$TARBALL_BUNDLE"[\s\S]*?gh release upload/,
		"the tag-moved check must run before any asset is prepared or uploaded",
	);
	assert.doesNotMatch(
		publishJob,
		/attest-release-assets/,
		"publish-npm must not wait on the attestation job",
	);
	assert.match(publishJob, /--provenance/);
});

test("the dev PR CodeQL scan never uploads and only reads", () => {
	const workflow = readFileSync(
		`${root}.github/workflows/codeql-dev.yml`,
		"utf8",
	);

	assert.match(workflow, /pull_request:\n\s+branches: \["dev\/\*\*"\]/);
	assert.doesNotMatch(workflow, /^\s*(push|schedule|pull_request_target):/m);
	assert.doesNotMatch(workflow, /^\s*paths(-ignore)?:/m);
	assert.match(workflow, /^permissions: \{\}$/m);
	assert.match(workflow, /^ {4}permissions:\n {6}contents: read\n(?! {6})/m);
	assert.doesNotMatch(workflow, /:\s*write\b/);
	// Anchored, so the header comment can't satisfy it.
	assert.match(workflow, /^ {10}upload: never$/m);
	assert.match(
		workflow,
		/^ {6}CODEQL_ACTION_DIFF_INFORMED_QUERIES: "false"$/m,
		"the gate has to see the whole tree, not only the PR's lines",
	);
	assert.doesNotMatch(workflow, /continue-on-error/);
	assert.doesNotMatch(workflow, /upload: (always|failure-only)|upload-sarif/);
	assert.match(workflow, /upload-database: false/);
	assert.match(workflow, /persist-credentials: false/);
	assert.match(
		workflow,
		/node scripts\/check-codeql-results\.mjs "\$SARIF_DIR"/,
	);
});

test("the MCPB manifest tracks the package and keeps the API key in the secret store", () => {
	const packageJson = readJson("package.json");
	const manifest = readJson("mcpb/manifest.json");
	const server = manifest.server as {
		type: string;
		entry_point: string;
		mcp_config: {
			command: string;
			args: string[];
			env: Record<string, string>;
		};
	};
	const userConfig = manifest.user_config as Record<
		string,
		Record<string, unknown>
	>;
	const bin = packageJson.bin as Record<string, string>;

	assert.equal(manifest.name, packageJson.name);
	assert.equal(manifest.version, packageJson.version);
	assert.equal(manifest.license, packageJson.license);
	assert.equal(manifest.tools_generated, true);

	assert.equal(userConfig.portkey_api_key?.type, "string");
	assert.equal(userConfig.portkey_api_key?.sensitive, true);
	assert.equal(userConfig.portkey_api_key?.required, true);
	assert.equal(
		server.mcp_config.env.PORTKEY_API_KEY,
		`\${user_config.portkey_api_key}`,
	);
	for (const [key, option] of Object.entries(userConfig)) {
		if (key !== "portkey_api_key") {
			assert.notEqual(option.sensitive, true, `${key} must not be sensitive`);
		}
	}

	assert.equal(server.type, "node");
	assert.equal(server.entry_point, bin["portkey-admin-mcp"]);
	assert.equal(server.entry_point, packageJson.main);
	assert.equal(server.mcp_config.command, "node");
	assert.deepEqual(server.mcp_config.args, [
		`\${__dirname}/${server.entry_point}`,
	]);

	const buildScript = readFileSync(`${root}scripts/build-mcpb.mjs`, "utf8");
	assert.match(buildScript, /npm.*"ci", "--omit=dev", "--ignore-scripts"/s);
	assert.match(buildScript, /portkey-admin-mcp-\$\{version\}\.mcpb/);
});

test("the release workflow builds, attests and uploads the MCPB bundle", () => {
	const workflowSource = readFileSync(
		`${root}.github/workflows/release.yml`,
		"utf8",
	);
	const jobBlock = (name: string): string => {
		const match = workflowSource.match(
			new RegExp(
				`^ {2}${name}:\\n[\\s\\S]*?(?=^ {2}[a-z][\\w-]*:\\n|(?![\\s\\S]))`,
				"m",
			),
		);
		assert.ok(match, `release.yml must define the ${name} job`);
		return match[0];
	};
	const npmJob = jobBlock("package-npm");
	const mcpbJob = jobBlock("package-mcpb");
	const publishJob = jobBlock("publish-npm");
	const attestJob = jobBlock("attest-release-assets");

	// The bundle is built in its own read-only job so a bundle failure can
	// never fail package-npm or hold up publish-npm.
	assert.doesNotMatch(npmJob, /build-mcpb|release-mcpb/);
	assert.match(mcpbJob, /node scripts\/build-mcpb\.mjs/);
	assert.match(mcpbJob, /dist-mcpb\/portkey-admin-mcp-\$\{VERSION\}\.mcpb/);
	assert.match(mcpbJob, /name: release-mcpb/);
	assert.match(mcpbJob, /permissions:\n\s+contents: read\n/);
	assert.doesNotMatch(mcpbJob, /id-token|attestations|contents: write/);
	assert.match(mcpbJob, /needs: \[release-ref, ci, package-npm\]/);
	assert.doesNotMatch(
		// The block runs on into the next job's leading comment, so drop comments.
		publishJob.replace(/^\s*#.*$/gm, ""),
		/package-mcpb/,
		"publish-npm must not wait on the MCPB job",
	);

	// attest-release-assets still ships the tarball and SBOM when the bundle
	// job failed, and takes the bundle only when it succeeded.
	assert.match(attestJob, /if: \$\{\{ !cancelled\(\) &&/);
	assert.match(attestJob, /needs\.package-npm\.result == 'success'/);
	assert.doesNotMatch(
		attestJob.match(/^ {4}if: .*$/m)?.[0] ?? "",
		/package-mcpb/,
		"the attest job's if must not require the MCPB job",
	);
	assert.match(attestJob, /name: release-mcpb/);
	assert.match(
		attestJob,
		/Download MCPB artifact\n\s+if: needs\.package-mcpb\.result == 'success'/,
	);
	assert.match(
		attestJob,
		/Attest MCPB build provenance\n\s+if: needs\.package-mcpb\.result == 'success'\n\s+id: attest-mcpb\n\s+uses: actions\/attest-build-provenance@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+subject-path: \$\{\{ steps\.assets\.outputs\.mcpb \}\}/,
	);
	assert.match(attestJob, /::warning::[^\n]*no \.mcpb bundle/);
	assert.match(attestJob, /assets\+=\("\$MCPB"\)/);
	assert.match(
		attestJob,
		/MCPB_BUNDLE: \$\{\{ steps\.attest-mcpb\.outputs\.bundle-path \}\}/,
	);
	assert.match(
		attestJob,
		/if \[\[ -n "\$MCPB" \]\]; then\n\s+attach_provenance "\$MCPB" "\$MCPB_BUNDLE"/,
	);
	assert.match(
		attestJob,
		/gh release upload "\$RELEASE_TAG" "\$\{assets\[@\]\}" --clobber/,
	);
});

test("the CI checks job validates the MCPB manifest", () => {
	const ciSource = readFileSync(`${root}.github/workflows/ci.yml`, "utf8");
	const packageJson = readJson("package.json");
	const scripts = packageJson.scripts as Record<string, string>;

	assert.match(ciSource, /run: npm run validate:mcpb/);
	assert.equal(scripts["validate:mcpb"], "mcpb validate mcpb/manifest.json");
	assert.equal(scripts["build:mcpb"], "node scripts/build-mcpb.mjs");
});

test("the CI checks job smoke-tests the MCPB bundle and audits production dependencies", () => {
	const ciSource = readFileSync(`${root}.github/workflows/ci.yml`, "utf8");
	const packageJson = readJson("package.json");
	const scripts = packageJson.scripts as Record<string, string>;

	assert.match(ciSource, /run: npm run build:mcpb/);
	assert.match(ciSource, /run: npm run smoke:mcpb -- /);
	assert.match(
		ciSource,
		/Check MCPB bundle builds reproducibly[\s\S]*?cp "\$bundle" "\$first"\s+npm run build:mcpb[\s\S]*?sha256sum[\s\S]*?not reproducible[\s\S]*?Smoke-test unpacked MCPB bundle/,
	);
	assert.match(ciSource, /if npm audit --omit=dev; then/);
	assert.equal(scripts["smoke:mcpb"], "node scripts/smoke-mcpb.mjs");
	// The CI rebuild can't vary the timezone (the pack step overrides it), so
	// pin the override itself: zip entries store local time, and without TZ=UTC
	// the bundle bytes would depend on the builder's timezone.
	const buildSource = readFileSync(`${root}scripts/build-mcpb.mjs`, "utf8");
	assert.match(
		buildSource,
		/mcpb-pack-preload\.mjs[\s\S]*?"pack"[\s\S]*?\{ SOURCE_DATE_EPOCH: String\(sourceDateEpoch\), TZ: "UTC" \}/,
	);
});

test("the npm artifact includes every local document linked from README", () => {
	const packageJson = readJson("package.json");
	const files = packageJson.files as string[];

	assert.ok(files.includes("ENDPOINTS.md"));
	assert.ok(files.includes("docs/DISTRIBUTION.md"));
	assert.ok(files.includes("docs/PRISMA_AIRS_INTEROPERABILITY.md"));
	assert.ok(files.includes("docs/VERCEL_DEPLOYMENT.md"));
});

test("a credentialed smoke run is not disabled solely because it is in CI", () => {
	const smokeSource = readFileSync(`${root}tests/smoke.ts`, "utf8");
	const workflowSource = readFileSync(
		`${root}.github/workflows/ci.yml`,
		"utf8",
	);

	assert.doesNotMatch(smokeSource, /if \(process\.env\.CI\)/);
	assert.match(workflowSource, /PORTKEY_API_KEY_STAGING/);
});

test("the live smoke suite covers new read-only compatibility surfaces", () => {
	const smokeSource = readFileSync(`${root}tests/smoke.ts`, "utf8");

	for (const method of [
		"getOrganisationDefaults",
		"getLogExportFieldRestrictions",
		"listScimWorkspaceMappings",
		"listScimGroups",
		"listMcpServers",
		"listMcpServerConnections",
		"getModelPricing",
		"listDeployments",
		"getDeployment",
		"listMcpIntegrations",
		"getMcpIntegration",
		"listGuardrailMcpServerMappings",
		"listUsageLimitEntities",
		"getCacheSummary",
		"getAnalyticsGroupProviders",
	]) {
		assert.match(smokeSource, new RegExp(`\\.${method}\\(`));
	}
});

test("README verification checks categories, domains, and gated inventory", () => {
	const verifierSource = readFileSync(
		`${root}scripts/verify-readme-tools.mjs`,
		"utf8",
	);

	assert.match(verifierSource, /README_CATEGORY_SOURCES/);
	assert.match(verifierSource, /TOOL_DOMAIN_REGISTRARS/);
	assert.match(verifierSource, /ENTERPRISE_GATED_TOOL_NAMES/);
	assert.match(
		verifierSource,
		/ENDPOINTS\.md must contain exactly one catalog row/,
	);
});

test("the release guide covers every published catalog", () => {
	const releaseGuide = readFileSync(`${root}docs/RELEASE.md`, "utf8");

	for (const catalog of ["npm", "MCP Registry", "LobeHub", "Glama"]) {
		assert.match(
			releaseGuide,
			new RegExp(`^#{2,3} .*${catalog}`, "im"),
			`RELEASE.md needs a ${catalog} section`,
		);
	}
});

test("HTTP deployment docs disclose the shared Portkey credential boundary", () => {
	const readme = readFileSync(`${root}README.md`, "utf8");
	const architecture = readFileSync(`${root}docs/ARCHITECTURE.md`, "utf8");

	for (const source of [readme, architecture]) {
		assert.match(source, /all authenticated principals/i);
		assert.match(source, /PORTKEY_API_KEY/);
		assert.match(source, /separate (?:instance|deployment)/i);
	}
});

test("release verification includes a Glama TDQS-compatible tool-definition gate", () => {
	const packageJson = readJson("package.json");
	const scripts = packageJson.scripts as Record<string, string>;
	const releaseGuide = readFileSync(`${root}docs/RELEASE.md`, "utf8");
	const workflowSource = readFileSync(
		`${root}.github/workflows/ci.yml`,
		"utf8",
	);
	const qualitySource = readFileSync(
		`${root}scripts/check-tool-definition-quality.mjs`,
		"utf8",
	);

	assert.match(scripts["verify:tool-quality"] ?? "", /tool-definition-quality/);
	assert.match(scripts.ci ?? "", /verify:tool-quality/);
	assert.match(workflowSource, /npm run verify:tool-quality/);
	assert.match(releaseGuide, /TDQS|Tool Definition Quality Score/i);
	assert.match(qualitySource, /walkParameters/);
	assert.match(qualitySource, /manifestToolCount/);
	assert.match(qualitySource, /transport\.stderr/);
});

test("LobeHub release automation updates the claimed listing and all MCP capabilities", () => {
	const packageJson = readJson("package.json");
	const scripts = packageJson.scripts as Record<string, string>;
	const generatorSource = readFileSync(
		`${root}scripts/generate-lobehub-tools.mjs`,
		"utf8",
	);
	const releaseGuide = readFileSync(`${root}docs/RELEASE.md`, "utf8");

	assert.match(scripts["update:lobehub"] ?? "", /plugin update/);
	assert.doesNotMatch(scripts["update:lobehub"] ?? "", /plugin publish/);
	assert.match(generatorSource, /\blistTools\b/);
	assert.match(generatorSource, /\blistPrompts\b/);
	assert.match(generatorSource, /\blistResources\b/);
	assert.match(generatorSource, /\blistResourceTemplates\b/);
	assert.match(generatorSource, /finally/);
	assert.match(releaseGuide, /plugin update/);
});

type WorkflowJob = { name: string; text: string };

function splitWorkflow(source: string): {
	topLevel: string;
	jobs: WorkflowJob[];
} {
	const jobsStart = source.search(/^jobs:\s*$/m);
	assert.ok(jobsStart >= 0, "workflow has no jobs: block");
	const topLevel = source.slice(0, jobsStart);
	const jobs: WorkflowJob[] = [];
	let current: WorkflowJob | undefined;
	for (const line of source.slice(jobsStart).split("\n").slice(1)) {
		const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
		if (header?.[1]) {
			current = { name: header[1], text: "" };
			jobs.push(current);
		} else if (current) {
			current.text += `${line}\n`;
		}
	}
	return { topLevel, jobs };
}

function grantsIdTokenWrite(text: string, indent: number): boolean {
	const lines = text.split("\n");
	const start = lines.findIndex((l) =>
		new RegExp(`^ {${indent}}permissions:`).test(l),
	);
	if (start < 0) return false;
	const inline = (lines[start]?.split("permissions:")[1] ?? "")
		.replace(/\s+#.*$/, "")
		.trim();
	if (inline === "write-all") return true;
	if (inline.startsWith("{")) return /\bid-token\s*:\s*write\b/.test(inline);
	for (const line of lines.slice(start + 1)) {
		if (line.trim() && !line.startsWith(`${" ".repeat(indent + 1)}`)) break;
		if (/^\s*id-token:\s*write\s*(?:#.*)?$/.test(line)) return true;
	}
	return false;
}

function runBodies(text: string): string[] {
	const lines = text.split("\n");
	const bodies: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const match = /^(\s*)(?:- )?run:\s*(.*)$/.exec(lines[i] ?? "");
		if (!match) continue;
		const indent = (match[1] ?? "").length;
		const first = (match[2] ?? "").trim();
		if (!/^[|>][+-]?$/.test(first)) {
			bodies.push(first);
			continue;
		}
		const block: string[] = [];
		for (let j = i + 1; j < lines.length; j++) {
			const line = lines[j] ?? "";
			if (line.trim() && line.search(/\S/) <= indent) break;
			block.push(line);
		}
		bodies.push(block.join("\n"));
	}
	return bodies.map((body) =>
		body
			.split("\n")
			.filter((line) => !line.trim().startsWith("#"))
			.join("\n"),
	);
}

const oidcForbidden: [RegExp, string][] = [
	[/\bnpm\s+run\b/, "npm run"],
	[/\bnpm\s+(?:test|t)\b/, "npm test"],
	[/\bnpx\b/, "npx"],
	[/\bnpm\s+exec\b/, "npm exec"],
	// Inline `node -e` / `node -p` are allowed; running a script file is not.
	[/(?:^|[\s;&|(])node\s+(?!-[ep]\b)/m, "node <file>"],
];

function oidcBodyViolations(body: string): string[] {
	const out: string[] = [];
	for (const m of body.matchAll(/\bnpm\s+(?:ci|install|i|add)\b[^\n;&|]*/g)) {
		// A `#` after whitespace (or at line start) starts a shell comment.
		const command = m[0].replace(/(?:^|\s)#.*$/, "");
		const ignoresScripts = command
			.split(/\s+/)
			.some(
				(arg) => arg === "--ignore-scripts" || arg === "--ignore-scripts=true",
			);
		if (!ignoresScripts) {
			out.push(`installs dependencies with lifecycle scripts: ${m[0].trim()}`);
		}
	}
	for (const [pattern, name] of oidcForbidden) {
		if (pattern.test(body)) out.push(`runs "${name}"`);
	}
	if (/(?:^|[\s;&|(])node\s+-[ep]\b/m.test(body)) {
		if (/\bimport\s*\(/.test(body)) out.push("inline node uses import()");
		for (const m of body.matchAll(/\brequire\s*\(\s*([^)]*)\)/g)) {
			if (!/^(['"`])[^'"`]*\.json\1$/.test((m[1] ?? "").trim())) {
				out.push(`inline node requires a non-JSON module: ${m[0]}`);
			}
		}
	}
	return out;
}

test("OIDC guard helpers catch the known evasions", () => {
	const flow = "permissions: { contents: read, id-token: write }\n";
	assert.equal(grantsIdTokenWrite(flow, 0), true);
	assert.equal(grantsIdTokenWrite("permissions:{id-token:write}\n", 0), true);
	assert.equal(
		grantsIdTokenWrite("permissions: { contents: read }\n", 0),
		false,
	);
	assert.equal(
		grantsIdTokenWrite(
			"permissions:\n  id-token: write # needed for upload\n",
			0,
		),
		true,
	);
	assert.equal(
		grantsIdTokenWrite("permissions:\n  id-token: read # no\n", 0),
		false,
	);
	assert.ok(oidcBodyViolations("npm exec foo").length > 0);
	assert.ok(oidcBodyViolations("npx foo").length > 0);
	assert.ok(oidcBodyViolations("node -e \"import('x')\"").length > 0);
	assert.ok(oidcBodyViolations("node -p \"require('./a.js')\"").length > 0);
	assert.ok(oidcBodyViolations('node -p "require(name)"').length > 0);
	assert.deepEqual(
		oidcBodyViolations("node -p \"require('./server.json').version\""),
		[],
	);
	assert.ok(oidcBodyViolations("npm ci && npm ci --ignore-scripts").length > 0);
	assert.deepEqual(
		oidcBodyViolations("npm ci --ignore-scripts && echo hi"),
		[],
	);
	assert.ok(oidcBodyViolations("npm ci --ignore-scripts\nnpm i").length > 0);
	assert.ok(oidcBodyViolations("npm ci # --ignore-scripts").length > 0);
	assert.ok(oidcBodyViolations("npm ci --ignore-scripts=false").length > 0);
	assert.deepEqual(oidcBodyViolations("npm ci --ignore-scripts"), []);
	assert.deepEqual(oidcBodyViolations("npm ci --ignore-scripts=true"), []);
});

test("workflow jobs that hold id-token: write run no dependency or repository code", () => {
	const dir = `${root}.github/workflows/`;
	const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
	assert.ok(files.length > 0);
	let checked = 0;
	for (const file of files) {
		const { topLevel, jobs } = splitWorkflow(
			readFileSync(`${dir}${file}`, "utf8"),
		);
		const topGrants = grantsIdTokenWrite(topLevel, 0);
		for (const job of jobs) {
			const hasOwn = /^ {4}permissions:/m.test(job.text);
			const effective = hasOwn ? grantsIdTokenWrite(job.text, 4) : topGrants;
			if (!effective) continue;
			checked++;
			for (const body of runBodies(job.text)) {
				const label = `${file}#${job.name}`;
				assert.deepEqual(
					oidcBodyViolations(body),
					[],
					`${label} breaks the OIDC job rules while holding id-token: write`,
				);
			}
		}
	}
	assert.ok(checked >= 3, "expected to inspect the OIDC-bearing jobs");
});

test("the fuzz workflow derives its matrix from fuzz/*.ts and takes a targets input", () => {
	const workflow = readFileSync(`${root}.github/workflows/fuzz.yml`, "utf8");
	assert.match(workflow, /^ {6}targets:$/m, "missing the targets input");
	assert.match(workflow, /^ {2}plan:$/m, "missing the plan job");
	assert.match(workflow, /for file in fuzz\/\*\.ts; do/);
	assert.match(workflow, /^ {4}needs: plan$/m);
	assert.match(
		workflow,
		/target: \$\{\{ fromJSON\(needs\.plan\.outputs\.targets\) \}\}/,
	);
	assert.doesNotMatch(
		workflow,
		/^ {10}- [a-z-]+$/m,
		"the matrix must not hard-code target names",
	);
	// The input reaches the shell through env, never through the script text.
	assert.match(workflow, /TARGETS: \$\{\{ inputs\.targets \}\}/);
	const runLines = workflow
		.split("\n")
		.filter((line) => /\$\{\{ inputs\.targets \}\}/.test(line));
	assert.equal(runLines.length, 1, "inputs.targets is read only through env");
});

test("the mutation workflow takes a validated mutate input and the config covers the MT33 files", async () => {
	const workflow = readFileSync(
		`${root}.github/workflows/mutation.yml`,
		"utf8",
	);
	assert.match(workflow, /^ {6}mutate:$/m, "missing the mutate input");
	// The input reaches the shell through env, never through the script text.
	assert.match(workflow, /MUTATE: \$\{\{ inputs\.mutate \}\}/);
	const exprLines = workflow
		.split("\n")
		.filter((line) => /\$\{\{ inputs\.mutate \}\}/.test(line));
	assert.equal(exprLines.length, 1, "inputs.mutate is read only through env");
	// Each entry is checked against the path regex and for existence.
	assert.ok(
		workflow.includes("^src/[A-Za-z0-9/._-]+\\.ts$"),
		"missing the mutate path regex",
	);
	assert.match(workflow, /\[ ! -f "\$entry" \]/);
	assert.match(workflow, /::error::/);
	// Each shard's file list reaches the shell through env too, and the matrix
	// keeps at most two shards on the shared runner pool at once.
	assert.match(workflow, /FILES: \$\{\{ matrix\.shard\.files \}\}/);
	assert.match(workflow, /npm run test:mutation -- --mutate "\$FILES"/);
	assert.match(workflow, /fromJSON\(needs\.plan\.outputs\.shards\)/);
	assert.match(workflow, /max-parallel: 2/);
	assert.match(workflow, /timeout-minutes: 240/);

	const config = readFileSync(`${root}stryker.config.mjs`, "utf8");
	assert.match(config, /export const mutationShards/);
	const { mutationShards } = await import(`${root}stryker.config.mjs`);
	const sharded = Object.values<string[]>(mutationShards).flat();
	assert.equal(
		new Set(sharded).size,
		sharded.length,
		"a file is in two shards",
	);
	assert.ok(
		mutationShards.redaction.includes("src/lib/credential-redaction.ts"),
	);
	const services = readdirSync(`${root}src/services`)
		.filter((file) => file.endsWith(".service.ts"))
		.map((file) => `src/services/${file}`);
	for (const file of [
		...services,
		"src/lib/auth.ts",
		"src/lib/security.ts",
		"src/lib/http-app.ts",
		"src/lib/limits.ts",
		"src/lib/request-path.ts",
		"src/lib/path-segment.ts",
		"src/lib/redact-values.ts",
		"src/lib/caller-key.ts",
		"src/lib/base-url.ts",
		"src/tools/discover.ts",
		"src/lib/mcp-server.ts",
		"src/tools/index.ts",
	]) {
		assert.ok(sharded.includes(file), `${file} missing from mutate`);
	}
});

test("the Docker builder and CI install dependencies without lifecycle scripts", () => {
	const dockerfile = readFileSync(`${root}Dockerfile`, "utf8");
	const builder = dockerfile.split(/^FROM .* AS production$/m)[0];
	assert.match(builder, /^RUN npm ci --ignore-scripts$/m);
	assert.doesNotMatch(builder, /^RUN npm ci$/m);

	for (const name of [
		"ci",
		"coverage",
		"mutation",
		"fuzz",
		"website",
		"release",
	]) {
		const source = readFileSync(`${root}.github/workflows/${name}.yml`, "utf8");
		const installs = source
			.split("\n")
			.filter((line) => /^\s*run: npm ci\b/.test(line));
		assert.ok(installs.length > 0, `${name}.yml has no npm ci step`);
		for (const line of installs) {
			assert.match(
				line,
				/^\s*run: npm ci\b.*--ignore-scripts\b/,
				`${name}.yml installs with lifecycle scripts: ${line.trim()}`,
			);
		}
	}
});

test("no pull request workflow keys a concurrency group on the head branch name", () => {
	// github.head_ref has no fork-owner prefix, so a fork PR from a branch named
	// like a maintainer's would share its group and cancel its CI. The PR number
	// can't be aliased.
	const directory = `${root}.github/workflows`;
	const workflows = readdirSync(directory).filter((name) =>
		/\.ya?ml$/.test(name),
	);
	assert.ok(workflows.length > 0);
	for (const name of workflows) {
		const source = readFileSync(join(directory, name), "utf8");
		for (const [, group] of source.matchAll(/^\s*group:\s*(.*)$/gm)) {
			assert.doesNotMatch(
				group ?? "",
				/github\.head_ref/,
				`${name} keys a concurrency group on github.head_ref`,
			);
		}
	}
	for (const [name, prefix] of [
		["ci.yml", "ci"],
		["coverage.yml", "coverage"],
		["website.yml", "website"],
	] as const) {
		assert.match(
			readFileSync(join(directory, name), "utf8"),
			new RegExp(
				`^\\s*group: ${prefix}-\\$\\{\\{ github\\.event_name \\}\\}-\\$\\{\\{ github\\.event\\.pull_request\\.number \\|\\| github\\.ref \\}\\}$`,
				"m",
			),
			name,
		);
	}
});

test("mcpb's dev-only transitive dependencies are overridden to patched versions", () => {
	const overrides = readJson("package.json").overrides as Record<
		string,
		Record<string, string>
	>;
	assert.equal(overrides["@anthropic-ai/mcpb"]?.tmp, "0.2.7");
	assert.equal(overrides["@anthropic-ai/mcpb"]?.zod, "4.6.7");
});

// A Renovate lockfile refresh once kept an old tmp despite the override above.
// npm ci accepts that; npm ls doesn't.
test("both lockfiles honour package.json's ranges and overrides", () => {
	for (const directory of [root, `${root}website`]) {
		const { status, stdout, stderr } = spawnSync(
			"npm",
			["ls", "--all", "--package-lock-only"],
			{ cwd: directory, encoding: "utf8" },
		);
		const problems = `${stdout}\n${stderr}`
			.split("\n")
			.filter((line) => /invalid|missing|npm error/i.test(line));
		assert.equal(status, 0, `${directory}: ${problems.join("; ")}`);
	}
});

test("every test file runs in the test and test:coverage scripts", () => {
	const scripts = readJson("package.json").scripts as Record<string, string>;
	const testFiles = (script: string | undefined): string[] =>
		(script?.match(/tests\/[^\s'"]+\.test\.ts/g) ?? []).map((file) =>
			file.slice("tests/".length),
		);
	// Files that CI runs through their own named script instead.
	const ownScript: Record<string, string> = {
		"mcp-e2e.test.ts": "test:e2e",
		"redis-integration.test.ts": "test:redis",
	};
	const onDisk = readdirSync(`${root}tests`).filter((name) =>
		name.endsWith(".test.ts"),
	);
	const listed = {
		test: new Set(testFiles(scripts.test)),
		"test:coverage": new Set(testFiles(scripts["test:coverage"])),
	};

	for (const [script, files] of Object.entries(listed)) {
		const missing = onDisk.filter(
			(name) => !(name in ownScript) && !files.has(name),
		);
		assert.deepEqual(
			missing,
			[],
			`test files missing from the "${script}" script: ${missing.join(", ")}`,
		);
		const stale = [...files].filter((name) => !onDisk.includes(name));
		assert.deepEqual(
			stale,
			[],
			`"${script}" names test files that don't exist: ${stale.join(", ")}`,
		);
		const excluded = [...files].filter((name) => name in ownScript);
		assert.deepEqual(
			excluded,
			[],
			`"${script}" runs files that have their own script: ${excluded.join(", ")}`,
		);
	}

	for (const [name, script] of Object.entries(ownScript)) {
		assert.ok(onDisk.includes(name), `${name} does not exist`);
		assert.ok(
			testFiles(scripts[script]).includes(name),
			`${name} is missing from the "${script}" script`,
		);
	}
});

test("MCPB smoke requires one nonempty version across manifest, package and server", (t) => {
	const directory = mkdtempSync(join(tmpdir(), "portkey-mcpb-versions-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const tools = Array.from({ length: 205 }, (_unused, index) => ({
		name: index === 0 ? "list_workspaces" : `tool_${index}`,
		inputSchema: { type: "object" },
	}));
	const serverSource = `
const tools = ${JSON.stringify(tools)};
const serverInfo = { name: "fixture", version: process.argv[2] };
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
 const { id, method } = JSON.parse(line);
 if (id === undefined) return;
 const result = method === "initialize" ? { serverInfo } : { tools };
 console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`;

	const smoke = (
		name: string,
		manifestVersion: unknown,
		packageVersion: unknown,
		serverVersion: string | undefined,
	) => {
		const source = join(directory, `${name}-src`);
		mkdirSync(source);
		writeFileSync(join(source, "server.js"), serverSource);
		writeFileSync(
			join(source, "manifest.json"),
			JSON.stringify({
				version: manifestVersion,
				server: {
					mcp_config: {
						command: "node",
						args:
							serverVersion === undefined
								? ["server.js"]
								: ["server.js", serverVersion],
					},
				},
			}),
		);
		writeFileSync(
			join(source, "package.json"),
			JSON.stringify({ version: packageVersion }),
		);
		const bundle = join(directory, `${name}.mcpb`);
		const zipped = spawnSync(
			"zip",
			["-q", "-r", bundle, "manifest.json", "package.json", "server.js"],
			{ cwd: source, encoding: "utf8" },
		);
		assert.equal(zipped.status, 0, zipped.stderr);
		return spawnSync(
			process.execPath,
			[join(root, "scripts/smoke-mcpb.mjs"), bundle],
			{ encoding: "utf8", timeout: 60_000 },
		);
	};

	// A candidate version never has to match the checkout's package.json.
	const rc = "9.9.9-rc.1";
	const ok = smoke("match", rc, rc, rc);
	assert.equal(ok.status, 0, ok.stderr);
	assert.match(ok.stdout, /MCPB smoke test passed/);

	for (const [name, manifest, pkg, server] of [
		["manifest-differs", "9.9.9", rc, rc],
		["package-differs", rc, "9.9.9", rc],
		["server-differs", rc, rc, "9.9.8"],
	] as const) {
		const result = smoke(name, manifest, pkg, server);
		assert.equal(result.status, 1, name);
		assert.match(result.stderr, /version mismatch/, name);
	}

	for (const [name, manifest, pkg, server, label] of [
		["manifest-missing", undefined, rc, rc, "manifest.version"],
		["package-missing", rc, undefined, rc, "bundled package.json version"],
		["server-missing", rc, rc, undefined, "serverInfo.version"],
		["manifest-empty", "", rc, rc, "manifest.version"],
		["blank", " ", " ", " ", "manifest.version"],
		["manifest-nonstring", 1, rc, rc, "manifest.version"],
	] as const) {
		const result = smoke(name, manifest, pkg, server);
		assert.equal(result.status, 1, name);
		assert.ok(result.stderr.includes(`${label} must be a nonempty`), name);
	}
});
