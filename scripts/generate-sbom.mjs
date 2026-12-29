import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

// Writes a CycloneDX SBOM of the production dependency tree for the project in
// the current directory. Run it after `npm ci`.
//
// `npm sbom --omit=dev` is not usable here: npm 11 drops runtime packages that
// a dev dependency also pulls in (such as zod), and the space form
// `--omit dev` is ignored. So take the full tree and drop the components npm
// itself marks as dev-only, which matches `npm ls --omit=dev --all`.
const output = process.argv[2];
if (!output) {
	throw new Error("Usage: node scripts/generate-sbom.mjs <output.cdx.json>");
}

const DEV_PROPERTY = "cdx:npm:package:development";

const bom = JSON.parse(
	execFileSync("npm", ["sbom", "--sbom-format", "cyclonedx"], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	}),
);

if (bom.bomFormat !== "CycloneDX" || !Array.isArray(bom.components)) {
	throw new Error("npm sbom did not produce a CycloneDX document");
}

const isDev = (component) =>
	(component.properties ?? []).some(
		(property) =>
			property.name === DEV_PROPERTY && String(property.value) === "true",
	);

const devRefs = new Set(
	bom.components.filter(isDev).map((component) => component["bom-ref"]),
);

bom.components = bom.components.filter((component) => !isDev(component));
if (Array.isArray(bom.dependencies)) {
	bom.dependencies = bom.dependencies
		.filter((entry) => !devRefs.has(entry.ref))
		.map((entry) =>
			entry.dependsOn
				? {
						...entry,
						dependsOn: entry.dependsOn.filter((ref) => !devRefs.has(ref)),
					}
				: entry,
		);
}

if (bom.components.length === 0) {
	throw new Error("SBOM has no production components");
}

writeFileSync(output, `${JSON.stringify(bom, null, 2)}\n`);
console.log(
	`Wrote ${output}: ${bom.components.length} production components (${devRefs.size} dev-only omitted)`,
);
