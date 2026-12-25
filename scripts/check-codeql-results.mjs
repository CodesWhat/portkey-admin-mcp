// Gates a CodeQL SARIF result without uploading it: fails on errors and on
// security severity high or above, which is what the main ruleset blocks on.
// Usage: node scripts/check-codeql-results.mjs <sarif file or dir> [reviewed.json]
// Run from the repository root; source lines are read relative to it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const HIGH_SECURITY_SEVERITY = 7;
const DEFAULT_REVIEWED = ".github/codeql/reviewed.json";
// The line breaks JavaScript counts, so numbering matches CodeQL's.
const LINE_BREAK = /\r\n|\r|\n|\u2028|\u2029/;

const escapeData = (text) =>
	text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const escapeProperty = (text) =>
	escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
const oneLine = (text) => text.replace(/[\r\n\u2028\u2029]+/g, " ");

function readJson(path) {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		throw new Error(`cannot read ${path}: ${error.message}`);
	}
}

function sarifFiles(target) {
	const files = statSync(target).isDirectory()
		? readdirSync(target)
				.filter((name) => name.endsWith(".sarif"))
				.map((name) => join(target, name))
		: [target];
	if (files.length === 0) {
		throw new Error(`no SARIF files in ${target}`);
	}
	return files;
}

function readReviewed(path) {
	const entries = readJson(path);
	const complete = (entry) =>
		["rule", "path", "line", "reason"].every(
			(key) => typeof entry?.[key] === "string" && entry[key] !== "",
		);
	if (!Array.isArray(entries) || !entries.every(complete)) {
		throw new Error(
			`${path} must be a list of entries with rule, path, line and reason`,
		);
	}
	return entries;
}

function findRule(run, result) {
	const id = result.ruleId ?? result.rule?.id;
	const component = result.rule?.toolComponent?.index;
	const index = result.rule?.index ?? result.ruleIndex;
	const driver = run.tool?.driver;
	const extensions = run.tool?.extensions ?? [];
	const owner = component >= 0 ? extensions[component] : driver;
	const indexed = index >= 0 ? owner?.rules?.[index] : undefined;
	if (indexed && (id === undefined || indexed.id === id)) {
		return indexed;
	}
	const rule =
		id === undefined
			? undefined
			: [driver, ...extensions]
					.flatMap((tool) => tool?.rules ?? [])
					.find((candidate) => candidate.id === id);
	if (!rule) {
		// Without the rule there is no severity to judge.
		throw new Error(`result names a rule the SARIF does not define: ${id}`);
	}
	return rule;
}

function readResult(run, result) {
	const rule = findRule(run, result);
	const physical = result.locations?.[0]?.physicalLocation;
	const artifact = physical?.artifactLocation;
	const uri = artifact?.uri ?? run.artifacts?.[artifact?.index]?.location?.uri;
	const security = rule.properties?.["security-severity"];
	const level = result.level ?? rule.defaultConfiguration?.level ?? "warning";
	const suppressions = result.suppressions ?? [];
	return {
		rule: rule.id,
		path: uri ? decodeURIComponent(uri) : "",
		startLine: physical?.region?.startLine ?? 0,
		message: result.message?.text ?? "",
		severity: security === undefined ? level : `${level}(${security})`,
		// A severity that isn't a number can't be shown to be below the bar.
		blocking:
			level === "error" ||
			(security !== undefined && !(Number(security) < HIGH_SECURITY_SEVERITY)),
		suppressed:
			suppressions.some((item) => item.kind === "inSource") &&
			suppressions.every((item) => (item.status ?? "accepted") === "accepted"),
	};
}

function readResults(file) {
	const { runs } = readJson(file) ?? {};
	if (!Array.isArray(runs) || runs.length === 0) {
		throw new Error(`${file} has no runs`);
	}
	return runs.flatMap((run) => {
		if (!Array.isArray(run.results)) {
			throw new Error(`${file} has a run with no results list`);
		}
		if (run.invocations?.some((item) => item.executionSuccessful === false)) {
			throw new Error(`${file} reports an unsuccessful analysis`);
		}
		return run.results.map((result) => readResult(run, result));
	});
}

const sources = new Map();
function sourceLine(path, number) {
	if (!sources.has(path)) {
		let lines = [];
		try {
			lines = readFileSync(path, "utf8").split(LINE_BREAK);
		} catch {
			// An unreadable source matches no reviewed entry, so it still blocks.
		}
		sources.set(path, lines);
	}
	return sources.get(path)[number - 1]?.trim();
}

function main([target, reviewedPath = DEFAULT_REVIEWED]) {
	if (!target) {
		throw new Error("usage: check-codeql-results.mjs <sarif> [reviewed.json]");
	}
	const reviewed = readReviewed(reviewedPath);
	const results = sarifFiles(target).flatMap(readResults);
	const used = new Set();
	let blocking = 0;

	for (const result of results) {
		const { path, startLine, rule, severity } = result;
		const text = oneLine(
			`${path}:${startLine} ${rule} ${severity} ${result.message}`,
		);
		const entry = reviewed.find(
			(item) =>
				item.rule === rule &&
				item.path === path &&
				item.line === sourceLine(path, startLine),
		);
		if (entry) {
			used.add(entry);
			console.log(`reviewed, skipped: ${text} (${oneLine(entry.reason)})`);
		} else if (result.suppressed) {
			console.log(`suppressed in source: ${text}`);
		} else if (result.blocking) {
			blocking++;
			console.log(
				`::error file=${escapeProperty(path)},line=${startLine}::${escapeData(text)}`,
			);
		} else {
			console.log(text);
		}
	}

	// Each language leg sees only its own entries, so this is a note, not a failure.
	for (const entry of reviewed.filter((item) => !used.has(item))) {
		console.log(
			`note: reviewed entry matched nothing here: ${oneLine(`${entry.rule} ${entry.path}`)}`,
		);
	}
	console.log(`CodeQL results: ${results.length}, blocking: ${blocking}`);
	return blocking === 0 ? 0 : 1;
}

try {
	process.exitCode = main(process.argv.slice(2));
} catch (error) {
	console.log(`::error::${escapeData(`CodeQL gate: ${error.message}`)}`);
	process.exitCode = 1;
}
