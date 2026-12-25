import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// Runs the real client.ts and contract.ts against a stand-in for posthog-js that
// applies before_send and records what would have been sent. Nothing leaves the
// process. A "?load=N" suffix on the importing module is passed down, so each
// load gets fresh module state, the way a full page load does.
const POSTHOG_STUB = `export default {
  init(_key, options) { this.options = options; },
  capture(event, properties) {
    const sent = this.options.before_send({
      event,
      uuid: "uuid-1",
      properties: {
        ...properties,
        token: "phc_project-token",
        $cookieless_mode: true,
        $process_person_profile: false,
        $raw_user_agent: "Mozilla/5.0 (Test Runner)",
        $host: "portkey.codeswhat.com",
      },
    });
    if (sent) globalThis.sentEvents.push(sent);
  },
};`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const load = context.parentURL?.match(/\?load=\d+$/u)?.[0] ?? "";
    if (specifier.startsWith("posthog-js/")) {
      return { url: stubUrl(load), shortCircuit: true };
    }
    if (load && specifier.startsWith(".")) {
      const file = /\.[a-z]+$/u.test(specifier) ? specifier : `${specifier}.ts`;
      return { url: `${new URL(file, context.parentURL).href}${load}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

let loads = 0;
const stubUrl = (load) => `data:text/javascript,${encodeURIComponent(`${POSTHOG_STUB}\n// ${load}`)}`;

// One full page load of the production site and every event it can send: a page
// view, a CTA click, web vitals and posthog's own page leave. It also blanks the
// query string and sends a second page view, as a client-side route change would.
// The site has none today: its links are full page loads, so each is a new visit().
async function visit(search, { navigator = {}, hostname = "portkey.codeswhat.com", then } = {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.sentEvents = [];
  globalThis.window = { navigator, location: { hostname, search } };
  try {
    loads += 1;
    const client = await import(`../src/lib/analytics/client.ts?load=${loads}`);
    const { default: posthog } = await import(stubUrl(`?load=${loads}`));
    client.initializeAnalytics("phc_project-token", "https://e.codeswhat.com", "https://us.posthog.com");
    client.capturePageview("/");
    const vitals = client.createWebVitalsReporter("/");
    globalThis.window.location.search = "";
    client.capturePageview("/docs");
    client.captureCta("/docs", "docs_root", "header");
    vitals.record("FCP", 100);
    vitals.flush();
    if (posthog.options) posthog.capture("$pageleave", { path: "/docs" });
    then?.(posthog);
    return globalThis.sentEvents;
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete globalThis.window;
    delete globalThis.sentEvents;
  }
}

const EVERY_EVENT = ["$pageview", "$pageview", "cta activated", "$web_vitals", "$pageleave"];
const sources = (events) => events.map((event) => event.properties.utm_source);
const unmarked = (events) => events.filter((event) => "utm_source" in event.properties).length === 0;

test("a marked page load marks every event it sends", async () => {
  for (const search of [
    "?utm_source=codeswhat-test",
    "?utm_medium=email&utm_source=codeswhat-test&gclid=click-id",
    "?utm_source=codeswhat-test&utm_source=codeswhat-test",
  ]) {
    const events = await visit(search);
    assert.deepEqual(events.map((event) => event.event), EVERY_EVENT, search);
    assert.deepEqual(sources(events), Array(EVERY_EVENT.length).fill("codeswhat-test"), search);
    for (const { properties } of events) {
      for (const key of ["utm_medium", "gclid"]) assert.equal(key in properties, false, key);
    }
  }
});

test("no other campaign value marks a visit", async () => {
  for (const search of [
    "",
    "?utm_source=newsletter",
    "?utm_source=CodesWhat-Test",
    "?UTM_SOURCE=codeswhat-test",
    "?utm_source=codeswhat-test-2",
    "?utm_source=codeswhat-test%20",
    "?utm_source=",
    "?utm_source=codeswhat-test&utm_source=newsletter",
    "?utm_source=newsletter&utm_source=codeswhat-test",
    "?utm_campaign=codeswhat-test&fbclid=codeswhat-test",
  ]) {
    const events = await visit(search);
    assert.equal(events.length, EVERY_EVENT.length, search);
    assert.equal(unmarked(events), true, search);
  }
});

test("the next page load is unmarked unless its own URL has the parameter", async () => {
  assert.equal(sources(await visit("?utm_source=codeswhat-test"))[0], "codeswhat-test");
  const reloaded = await visit("");
  assert.equal(reloaded.length, EVERY_EVENT.length);
  assert.equal(unmarked(reloaded), true);
});

test("a test visit does not get past DNT, GPC or the production hostname check", async () => {
  const search = "?utm_source=codeswhat-test";
  assert.deepEqual(await visit(search, { navigator: { doNotTrack: "1" } }), []);
  assert.deepEqual(await visit(search, { navigator: { globalPrivacyControl: true } }), []);
  assert.deepEqual(await visit(search, { hostname: "localhost" }), []);
});

test("the utm_source on an incoming envelope is never what gets sent", async () => {
  const push = (utm_source) => (posthog) => posthog.capture("$pageview", { path: "/", utm_source });

  for (const incoming of ["newsletter", "codeswhat-test"]) {
    const events = await visit("", { then: push(incoming) });
    assert.equal(unmarked(events), true, incoming);
  }
  const marked = await visit("?utm_source=codeswhat-test", { then: push("newsletter") });
  assert.equal(marked.at(-1).properties.utm_source, "codeswhat-test");
});
