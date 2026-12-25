import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
	new URL("../scripts/check-codeql-results.mjs", import.meta.url),
);

const FLAGGED = "const digest = hash(key);";
const source = `const a = 1;\n\t${FLAGGED}\nconst b = 2;\n`;
const entry = {
	rule: "js/demo",
	path: "src/app.ts",
	line: FLAGGED,
	reason: "fixture",
};

type Rule = {
	id: string;
	properties?: Record<string, string>;
	defaultConfiguration?: { level: string };
};

const highRule: Rule = {
	id: "js/demo",
	properties: { "security-severity": "7.0" },
	defaultConfiguration: { level: "warning" },
};

function result(extra: Record<string, unknown> = {}) {
	return {
		ruleId: "js/demo",
		message: { text: "demo finding" },
		locations: [
			{
				physicalLocation: {
					artifactLocation: { uri: "src/app.ts" },
					region: { startLine: 2 },
				},
			},
		],
		...extra,
	};
}

function sarif(results: unknown[], rules: Rule[] = [highRule]) {
	return { runs: [{ tool: { driver: { rules } }, results }] };
}

function check(
	t: TestContext,
	files: Record<string, unknown>,
	{ reviewed = [] as unknown, code = source } = {},
) {
	const directory = mkdtempSync(join(tmpdir(), "portkey-codeql-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const write = (path: string, content: string) => {
		mkdirSync(dirname(join(directory, path)), { recursive: true });
		writeFileSync(join(directory, path), content);
	};
	write("src/app.ts", code);
	write("reviewed.json", JSON.stringify(reviewed));
	mkdirSync(join(directory, "sarif"));
	for (const [name, content] of Object.entries(files)) {
		write(
			`sarif/${name}`,
			typeof content === "string" ? content : JSON.stringify(content),
		);
	}
	const run = spawnSync(process.execPath, [script, "sarif", "reviewed.json"], {
		cwd: directory,
		encoding: "utf8",
	});
	return { status: run.status, output: run.stdout };
}

test("high security severity blocks, whatever the level", (t) => {
	const { status, output } = check(t, { "js.sarif": sarif([result()]) });
	assert.equal(status, 1);
	assert.match(
		output,
		/^::error file=src\/app\.ts,line=2::src\/app\.ts:2 js\/demo warning\(7\.0\) demo finding$/m,
	);
	assert.match(output, /CodeQL results: 1, blocking: 1/);
});

test("an error level blocks, from the result or the rule default", (t) => {
	const plain = { id: "js/demo" };
	const fromResult = check(t, {
		"js.sarif": sarif([result({ level: "error" })], [plain]),
	});
	const fromRule = check(t, {
		"js.sarif": sarif(
			[result()],
			[{ ...plain, defaultConfiguration: { level: "error" } }],
		),
	});
	assert.equal(fromResult.status, 1);
	assert.equal(fromRule.status, 1);
});

test("findings below the threshold are printed and pass", (t) => {
	const medium = {
		id: "js/demo",
		properties: { "security-severity": "6.9" },
		defaultConfiguration: { level: "error" },
	};
	const { status, output } = check(t, {
		"js.sarif": sarif([result({ level: "warning" })], [medium]),
		"actions.sarif": sarif([result()], [{ id: "js/demo" }]),
	});
	assert.equal(status, 0);
	assert.match(output, /^src\/app\.ts:2 js\/demo warning\(6\.9\) demo/m);
	assert.match(output, /^src\/app\.ts:2 js\/demo warning demo/m);
	assert.match(output, /CodeQL results: 2, blocking: 0/);
});

test("rules in tool extensions resolve by index or by id", (t) => {
	for (const reference of [
		{ rule: { index: 0, toolComponent: { index: 1 } }, ruleId: undefined },
		{},
	]) {
		const { status, output } = check(t, {
			"js.sarif": {
				runs: [
					{
						tool: {
							driver: { name: "CodeQL" },
							extensions: [{ rules: [] }, { rules: [highRule] }],
						},
						results: [result(reference)],
					},
				],
			},
		});
		assert.equal(status, 1);
		assert.match(output, /js\/demo warning\(7\.0\)/);
	}
});

test("a reviewed entry skips the line it names", (t) => {
	const { status, output } = check(
		t,
		{ "js.sarif": sarif([result()]) },
		{ reviewed: [entry, { ...entry, path: "src/gone.ts" }] },
	);
	assert.equal(status, 0);
	assert.match(output, /^reviewed, skipped: src\/app\.ts:2 .*\(fixture\)$/m);
	assert.match(
		output,
		/^note: .*matched nothing here: js\/demo src\/gone\.ts$/m,
	);
});

test("an edited line, another path or another rule is flagged again", (t) => {
	const files = { "js.sarif": sarif([result()]) };
	const edited = check(t, files, {
		reviewed: [entry],
		code: source.replace("hash(key)", "hash(password)"),
	});
	const wrongPath = check(t, files, {
		reviewed: [{ ...entry, path: "src/other.ts" }],
	});
	const wrongRule = check(t, files, {
		reviewed: [{ ...entry, rule: "js/other" }],
	});
	for (const run of [edited, wrongPath, wrongRule]) {
		assert.equal(run.status, 1);
		assert.match(run.output, /^::error /m);
	}
});

test("line numbers count U+2028 as a line break, as CodeQL does", (t) => {
	const { status } = check(
		t,
		{ "js.sarif": sarif([result()]) },
		{ reviewed: [entry], code: `// a\u2028${FLAGGED}\n` },
	);
	assert.equal(status, 0);
});

test("a suppression in the SARIF does not exempt a result", (t) => {
	const { status } = check(t, {
		"js.sarif": sarif([result({ suppressions: [{ kind: "inSource" }] })]),
	});
	assert.equal(status, 1);
});

test("a severity that isn't a number blocks", (t) => {
	for (const severity of ["", null, "n/a"]) {
		const rule = {
			...highRule,
			properties: { "security-severity": severity },
		} as unknown as Rule;
		const { status } = check(t, { "js.sarif": sarif([result()], [rule]) });
		assert.equal(status, 1, JSON.stringify(severity));
	}
});

test("missing or unreadable evidence never passes", (t) => {
	const cases: Record<string, Record<string, unknown>> = {
		"no SARIF files": {},
		"invalid JSON": { "js.sarif": "{" },
		"empty file": { "js.sarif": "" },
		"null document": { "js.sarif": "null" },
		"no runs": { "js.sarif": { runs: [] } },
		"no runs key": { "js.sarif": {} },
		"no results list": { "js.sarif": { runs: [{}] } },
		"unknown rule": { "js.sarif": sarif([result()], []) },
		"failed analysis": {
			"js.sarif": {
				runs: [{ results: [], invocations: [{ executionSuccessful: false }] }],
			},
		},
		"one good file, one bad": { "a.sarif": sarif([]), "b.sarif": "{" },
	};
	for (const [name, files] of Object.entries(cases)) {
		const { status, output } = check(t, files);
		assert.equal(status, 1, name);
		assert.match(output, /^::error::CodeQL gate: /m, name);
	}
	const badList = check(
		t,
		{ "js.sarif": sarif([]) },
		{ reviewed: [{ rule: "js/demo" }] },
	);
	assert.equal(badList.status, 1);
});

test("a clean run passes with a count", (t) => {
	const { status, output } = check(t, { "js.sarif": sarif([]) });
	assert.equal(status, 0);
	assert.match(output, /CodeQL results: 0, blocking: 0/);
});

test("annotations escape workflow command characters", (t) => {
	const location = {
		physicalLocation: {
			artifactLocation: { uri: "src/a%2Cb%3Ac%25d.ts" },
			region: { startLine: 1 },
		},
	};
	const { output } = check(t, {
		"js.sarif": sarif([
			result({
				locations: [location],
				message: { text: "50% bad\r\n::warning::forged" },
			}),
		]),
	});
	assert.match(
		output,
		/^::error file=src\/a%2Cb%3Ac%25d\.ts,line=1::src\/a,b:c%25d\.ts:1 js\/demo warning\(7\.0\) 50%25 bad ::warning::forged$/m,
	);
	assert.doesNotMatch(output, /^::warning/m);
});
