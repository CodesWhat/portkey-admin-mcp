import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const manual = JSON.parse(read("../content/manual.config.json"));
const sourceLink = /github\.com\/CodesWhat\/portkey-admin-mcp\/(?:tree|blob)\/([^/\s)#?"'>]+)/gi;

test("starter pages link product source at the pinned commit", () => {
  for (const slug of manual.starters) {
    const page = read(`../content/docs/portkey/${slug}.mdx`);
    assert.ok(page.match(sourceLink), `${slug}.mdx has no link to the product source`);
    for (const [link, ref] of page.matchAll(sourceLink))
      assert.equal(ref, manual.commit, `${slug}.mdx links ${link}, not the pinned commit ${manual.commit}`);
  }
});

test("at least one starter links product source, so the check is not vacuous", () => {
  const count = manual.starters
    .map((slug) => read(`../content/docs/portkey/${slug}.mdx`).match(sourceLink)?.length ?? 0)
    .reduce((a, b) => a + b, 0);
  assert.ok(count > 0);
});

test("setup and operations guides name the pinned manual release", () => {
  for (const slug of ["getting-started", "operations"]) {
    const page = read(`../content/docs/portkey/${slug}.mdx`);
    const claims = [...page.matchAll(/\bmatches\s+(?:release\s+)?v?(\S+)/gi)];
    assert.deepEqual(claims.map(([, version]) => `v${version.replace(/\.$/, "")}`), [manual.tag], slug);
  }
});

test("the setup command installs the pinned release", () => {
  const setup = read("../content/docs/portkey/getting-started.mdx");
  const commands = setup.match(/`npx\s+(?:-y\s+)?portkey-admin-mcp(?:@[^\s`]*)?`/g) ?? [];
  assert.deepEqual(commands, ["`npx -y portkey-admin-mcp@" + manual.tag.slice(1) + "`"]);
});
