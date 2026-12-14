#!/usr/bin/env node
// Prints a Markdown mutation-score table from a Stryker JSON report. The
// Mutation workflow appends the output to the job summary.
import { readFileSync } from "node:fs";

const reportPath = process.argv[2] ?? "reports/mutation/mutation.json";
const { files } = JSON.parse(readFileSync(reportPath, "utf8"));

const total = {};
const rows = [];
for (const [name, file] of Object.entries(files)) {
	const counts = {};
	for (const mutant of file.mutants) {
		counts[mutant.status] = (counts[mutant.status] ?? 0) + 1;
		total[mutant.status] = (total[mutant.status] ?? 0) + 1;
	}
	rows.push([name, counts]);
}

// Same formula as Stryker's own score: detected / (detected + undetected),
// leaving out ignored, compile-error and runtime-error mutants.
function score(counts) {
	const detected = (counts.Killed ?? 0) + (counts.Timeout ?? 0);
	const valid = detected + (counts.Survived ?? 0) + (counts.NoCoverage ?? 0);
	return valid === 0 ? "n/a" : `${((detected / valid) * 100).toFixed(2)}%`;
}

console.log("## Mutation score\n");
console.log(`Total: **${score(total)}**\n`);
console.log("| File | Score | Killed | Timeout | Survived | No coverage |");
console.log("| --- | --- | --- | --- | --- | --- |");
for (const [name, c] of rows) {
	console.log(
		`| ${name} | ${score(c)} | ${c.Killed ?? 0} | ${c.Timeout ?? 0} | ${c.Survived ?? 0} | ${c.NoCoverage ?? 0} |`,
	);
}
