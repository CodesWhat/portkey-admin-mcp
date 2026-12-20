// Smoke-tests a built .mcpb bundle the way an MCPB host would use it: unpacks
// it, resolves manifest.json's server.mcp_config, starts the server over stdio,
// runs initialize and tools/list, and checks that no dev or test files shipped.
// Makes no network calls: tools/list never reaches Portkey.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const bundle = process.argv[2];
if (!bundle) {
	throw new Error("Usage: node scripts/smoke-mcpb.mjs <bundle.mcpb>");
}

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const OVERALL_TIMEOUT_MS = 30_000;
const MIN_TOOL_COUNT = 200;
const KNOWN_TOOL = "list_workspaces";
// Not a real key. The server only needs a well-formed value (16+ characters).
const FAKE_API_KEY = "pk-smoke-not-a-real-key-0000000000";
// Values a host would substitute for ${user_config.X}. The base URL is blank on
// purpose: hosts pass an empty string when an optional field is left unset.
const USER_CONFIG = {
	portkey_api_key: FAKE_API_KEY,
	portkey_base_url: "",
};
const FORBIDDEN_TOP_LEVEL = ["tests", "fuzz", ".planning", "src"];

function fail(message) {
	throw new Error(`MCPB smoke test failed: ${message}`);
}

function listBundlePaths(bundlePath) {
	const output = execFileSync("unzip", ["-Z1", bundlePath], {
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
	return output.split("\n").filter((line) => line.length > 0);
}

function checkBundleContents(paths, unpackDir) {
	const violations = [];
	for (const path of paths) {
		const segments = path.split("/").filter((segment) => segment.length > 0);
		if (segments.length === 0) continue;
		if (FORBIDDEN_TOP_LEVEL.includes(segments[0])) {
			violations.push(path);
			continue;
		}
		if (segments[0] === "node_modules") continue;
		if (segments.some((segment) => segment.startsWith(".env"))) {
			violations.push(path);
		}
	}
	if (violations.length > 0) {
		fail(
			`bundle ships dev or private paths:\n  ${violations.slice(0, 20).join("\n  ")}`,
		);
	}

	const packageJson = JSON.parse(
		readFileSync(join(root, "package.json"), "utf8"),
	);
	const devNames = Object.keys(packageJson.devDependencies ?? {});
	const lockPath = join(unpackDir, "package-lock.json");
	const lockPackages = existsSync(lockPath)
		? (JSON.parse(readFileSync(lockPath, "utf8")).packages ?? {})
		: {};
	const leaked = devNames.filter((name) => {
		if (!existsSync(join(unpackDir, "node_modules", name))) return false;
		// A devDependency that is also a production transitive dependency is
		// legitimate: the bundled lockfile marks it non-dev.
		const entry = lockPackages[`node_modules/${name}`];
		return !entry || entry.dev === true || entry.devOptional === true;
	});
	if (leaked.length > 0) {
		fail(`bundle node_modules contains devDependencies: ${leaked.join(", ")}`);
	}
	for (const required of [
		"@jazzer.js/core",
		"typescript",
		"@anthropic-ai/mcpb",
	]) {
		if (!devNames.includes(required)) {
			fail(
				`package.json no longer lists ${required} as a devDependency; update the smoke check`,
			);
		}
	}
}

// The packed manifest, the bundled package.json and the running server must
// all report one version. None of them is compared with the checkout's version.
function checkVersions(manifestVersion, packageVersion, serverVersion) {
	const versions = {
		"manifest.version": manifestVersion,
		"bundled package.json version": packageVersion,
		"serverInfo.version": serverVersion,
	};
	for (const [label, value] of Object.entries(versions)) {
		if (typeof value !== "string" || value.trim().length === 0) {
			fail(`${label} must be a nonempty string, got ${JSON.stringify(value)}`);
		}
	}
	if (manifestVersion !== packageVersion || manifestVersion !== serverVersion) {
		fail(
			`version mismatch: ${Object.entries(versions)
				.map(([label, value]) => `${label}=${value}`)
				.join(", ")}`,
		);
	}
}

function resolveTemplate(value, unpackDir) {
	return value
		.replace(/\$\{__dirname\}/g, () => unpackDir)
		.replace(/\$\{user_config\.([^}]+)\}/g, (_match, key) => {
			if (!(key in USER_CONFIG)) {
				fail(`manifest references unknown user_config.${key}`);
			}
			return USER_CONFIG[key];
		});
}

function resolveMcpConfig(manifest, unpackDir) {
	const config = manifest.server?.mcp_config;
	if (!config?.command) fail("manifest has no server.mcp_config.command");
	const env = {};
	for (const [key, value] of Object.entries(config.env ?? {})) {
		env[key] = resolveTemplate(String(value), unpackDir);
	}
	return {
		command: resolveTemplate(config.command, unpackDir),
		args: (config.args ?? []).map((arg) =>
			resolveTemplate(String(arg), unpackDir),
		),
		env,
	};
}

function waitForExit(child, timeoutMs) {
	if (child.exitCode !== null || child.signalCode !== null) {
		return Promise.resolve(true);
	}
	return new Promise((resolveExit) => {
		const onExit = () => {
			clearTimeout(timeout);
			resolveExit(true);
		};
		const timeout = setTimeout(() => {
			child.off("exit", onExit);
			resolveExit(false);
		}, timeoutMs);
		child.once("exit", onExit);
	});
}

async function stopProcess(child) {
	if (child.exitCode !== null || child.signalCode !== null) return;
	child.kill("SIGTERM");
	if (await waitForExit(child, 2_000)) return;
	child.kill("SIGKILL");
	await waitForExit(child, 2_000);
}

async function exerciseServer(config, unpackDir, deadline) {
	// Hosts do not inherit the developer's shell, so keep only what node needs
	// to start. Nothing from the caller's PORTKEY_* variables leaks in.
	const baseEnv = {};
	for (const key of ["PATH", "HOME", "SYSTEMROOT", "TMPDIR", "TEMP"]) {
		if (process.env[key] !== undefined) baseEnv[key] = process.env[key];
	}
	const child = spawn(config.command, config.args, {
		cwd: unpackDir,
		stdio: ["pipe", "pipe", "pipe"],
		env: { ...baseEnv, ...config.env },
	});
	let stdoutBuffer = "";
	let stderr = "";
	let spawnError;
	const waiters = new Map();
	child.on("error", (error) => {
		spawnError = error;
	});
	// A server that exits early makes the next write fail with EPIPE. The exit
	// is what reports the failure, so the write error must not throw past the
	// cleanup in `finally`.
	child.stdin.on("error", () => {});
	child.stdout.setEncoding("utf8");
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	child.stdout.on("data", (chunk) => {
		stdoutBuffer += chunk;
		let newline = stdoutBuffer.indexOf("\n");
		while (newline !== -1) {
			const line = stdoutBuffer.slice(0, newline).trim();
			stdoutBuffer = stdoutBuffer.slice(newline + 1);
			newline = stdoutBuffer.indexOf("\n");
			if (line.length === 0) continue;
			try {
				const message = JSON.parse(line);
				const waiter = waiters.get(message.id);
				if (waiter) {
					waiters.delete(message.id);
					waiter(message);
				}
			} catch {
				// Ignore non-JSON output; only JSON-RPC responses matter here.
			}
		}
	});

	function send(message) {
		child.stdin.write(`${JSON.stringify(message)}\n`);
	}

	function request(id, method, params) {
		return new Promise((resolveRequest, rejectRequest) => {
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				rejectRequest(new Error(`timed out before sending ${method}`));
				return;
			}
			const timer = setTimeout(() => {
				waiters.delete(id);
				rejectRequest(
					new Error(
						`${method} timed out${spawnError ? ` (${spawnError.message})` : ""}\nserver stderr:\n${stderr}`,
					),
				);
			}, remaining);
			const exitWatch = () => {
				clearTimeout(timer);
				waiters.delete(id);
				rejectRequest(
					new Error(
						`server exited (code ${child.exitCode}) before answering ${method}\nserver stderr:\n${stderr}`,
					),
				);
			};
			child.once("exit", exitWatch);
			waiters.set(id, (message) => {
				clearTimeout(timer);
				child.off("exit", exitWatch);
				resolveRequest(message);
			});
			send({ jsonrpc: "2.0", id, method, params });
		});
	}

	try {
		const init = await request(1, "initialize", {
			protocolVersion: "2025-11-25",
			capabilities: {},
			clientInfo: { name: "mcpb-smoke", version: "1.0.0" },
		});
		if (!init.result?.serverInfo) {
			fail(`initialize returned no serverInfo: ${JSON.stringify(init)}`);
		}
		send({ jsonrpc: "2.0", method: "notifications/initialized" });

		const tools = [];
		let cursor;
		let id = 2;
		do {
			const page = await request(
				id,
				"tools/list",
				cursor ? { cursor } : undefined,
			);
			id += 1;
			if (!Array.isArray(page.result?.tools)) {
				fail(`tools/list returned no tools array: ${JSON.stringify(page)}`);
			}
			tools.push(...page.result.tools);
			cursor = page.result.nextCursor;
		} while (cursor);
		return { serverInfo: init.result.serverInfo, tools };
	} finally {
		await stopProcess(child);
	}
}

const unpackDir = await mkdtemp(join(tmpdir(), "portkey-mcpb-smoke-"));
// Every request is bounded by the 30s deadline and the child is killed in a
// finally block. This timer is only a backstop for a hang outside a request.
const overall = setTimeout(() => {
	console.error(`MCPB smoke test failed: exceeded ${OVERALL_TIMEOUT_MS} ms`);
	process.exit(1);
}, OVERALL_TIMEOUT_MS + 5_000);
overall.unref();

try {
	const deadline = Date.now() + OVERALL_TIMEOUT_MS;
	const bundlePath = resolve(bundle);
	if (!existsSync(bundlePath)) fail(`bundle not found: ${bundlePath}`);

	const paths = listBundlePaths(bundlePath);
	execFileSync("unzip", ["-q", bundlePath, "-d", unpackDir]);
	checkBundleContents(paths, unpackDir);

	const manifest = JSON.parse(
		readFileSync(join(unpackDir, "manifest.json"), "utf8"),
	);
	const bundledPackage = JSON.parse(
		readFileSync(join(unpackDir, "package.json"), "utf8"),
	);
	const config = resolveMcpConfig(manifest, unpackDir);
	const { serverInfo, tools } = await exerciseServer(
		config,
		unpackDir,
		deadline,
	);

	checkVersions(manifest.version, bundledPackage.version, serverInfo.version);
	if (tools.length <= MIN_TOOL_COUNT) {
		fail(`expected more than ${MIN_TOOL_COUNT} tools, got ${tools.length}`);
	}
	if (!tools.some((tool) => tool.name === KNOWN_TOOL)) {
		fail(`tools/list is missing ${KNOWN_TOOL}`);
	}
	console.log(
		`MCPB smoke test passed: ${serverInfo.name} ${serverInfo.version} listed ${tools.length} tools, ${paths.length} bundle entries, no dev or test files.`,
	);
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
} finally {
	clearTimeout(overall);
	await rm(unpackDir, { recursive: true, force: true });
}
