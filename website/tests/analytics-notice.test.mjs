import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const site = readFileSync(
  join(import.meta.dirname, "..", "src", "components", "site.tsx"),
  "utf8",
);
const footer = site.slice(site.indexOf("<footer"), site.indexOf("</footer>")).replace(/\s+/gu, " ");

// The footer is shared by the home page, every docs page and the 404 page.
test("the footer says what analytics records", () => {
  for (const phrase of [
    "PostHog analytics, with no cookies",
    "page views, when you leave a page, page speed",
    "clicks on some docs, GitHub and npm links, the Cursor install button and the install copy buttons",
    "page path and referring domain",
    "To count daily visitors, PostHog hashes your IP address and browser&apos;s user agent with a salt that changes every day, and doesn&apos;t keep either one with the event.",
    "Nothing&apos;s sent if you have Do Not Track or Global Privacy Control on",
  ]) {
    assert.ok(footer.includes(phrase), phrase);
  }
});
