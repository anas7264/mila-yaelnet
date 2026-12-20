"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

test("beginSession defines a JSON-safe config before storing it", () => {
  const app = read("static/app.js");
  const start = app.indexOf("function beginSession(");
  const end = app.indexOf("function startStudioSession(", start);
  assert.notEqual(start, -1, "beginSession must exist");
  assert.ok(end > start, "startStudioSession must follow beginSession");

  const body = app.slice(start, end);
  const configStart = body.indexOf("const persistableConfig = {");
  const sessionStart = body.indexOf("ui.session = {");
  assert.ok(configStart >= 0 && configStart < sessionStart);

  const config = body.slice(configStart, sessionStart);
  for (const key of [
    "mode", "source", "stageId", "stageIds", "scopeStageOnly",
    "excludeMastered", "search", "category", "count", "optionCount",
    "difficulty", "timerSeconds", "feedback", "shuffle", "noRepeat",
    "distractorScope"
  ]) {
    assert.ok(config.includes(key + ":") || config.includes(key + ","), "persistableConfig must include " + key);
  }
  assert.equal(config.includes("distractorPool"), false);
  assert.equal(config.includes("currentWord"), false);
  assert.ok(body.slice(sessionStart).includes(
    "config: { ...persistableConfig, mode, targetCount: targetIds.length }"
  ));
});



test("service-worker cache version includes the automatic sync runtime", () => {
  const sw = read("static/sw.js");
  assert.ok(sw.includes('const CACHE_NAME = "mila-yaelnet-v88"'));
  assert.ok(sw.includes('"/static/reading-lab.mjs?v=3"'));
  assert.match(sw, /sync-config\.js/);
  assert.match(sw, /sync\.js/);
  assert.match(sw, /sync-core\.mjs/);
  assert.match(sw, /static\/vendor\/supabase\.umd\.js/);
});






 
test("clicking inside a modal does not trigger the backdrop dismissal handler", () => {
  const app = read("static/app.js");
  const start = app.indexOf("function bindEvents()");
  const end = app.indexOf('document.addEventListener("submit"', start);
  assert.ok(start >= 0 && end > start, "click delegation handler must exist");
  const handler = app.slice(start, end);
  const guard = "if (button?.dataset.action === \"modal-backdrop\" && origin !== button) return;";
  assert.ok(handler.includes(guard), "descendant clicks must not be handled as backdrop clicks");
  assert.ok(handler.indexOf(guard) < handler.indexOf("event.preventDefault()"),
    "modal content clicks must be ignored before action dispatch");
});


test("service worker no longer precaches superseded versioned sync bundles", () => {
  const sw = read("static/sw.js");
  for (const stale of [
    "/sync.js?v=10", "/sync.js?v=11", "/sync.js?v=12", "/sync.js?v=13",
    "/sync-core.mjs?v=7", "/sync-core.mjs?v=8",
    "/sync-merge-core.mjs?v=3"
  ]) {
    assert.equal(sw.includes(stale), false, "stale cache entry must be removed: " + stale);
  }
  for (const current of [
    "/sync.js?v=15", "/sync-core.mjs?v=9",
    "/sync-merge-core.mjs?v=6", "/sync-settings-core.mjs?v=3"
  ]) {
    assert.ok(sw.includes(current), "current runtime dependency must remain precached: " + current);
  }
});


test("service worker matches versioned runtime assets including their query strings", () => {
  const sw = read("static/sw.js");
  assert.match(sw, /const assetPath = url\.pathname \+ url\.search/);
  assert.match(sw, /CORE_ASSETS\.includes\(assetPath\)/);
  assert.match(sw, /CORE_ASSETS\.includes\(url\.pathname\)/);
});


test("dynamically imported app registers the service worker even after window load", () => {
  const app = read("static/app.js");
  const start = app.indexOf("function registerPwa()");
  const end = app.indexOf("function initialize()", start);
  assert.ok(start >= 0 && end > start, "PWA registration function must exist");
  const body = app.slice(start, end);
  assert.match(body, /document\.readyState === "complete"/);
  assert.match(body, /if \(document\.readyState === "complete"\) register\(\)/);
  assert.match(body, /addEventListener\("load", register, \{ once: true \}\)/);
});


test("service worker requires the pinned FSRS runtime before activating the offline shell", () => {
  const sw = read("static/sw.js");
  const cacheAdapter = sw.indexOf("await cache.add(FSRS_ADAPTER_URL)");
  const cacheRuntime = sw.indexOf("await cache.add(FSRS_CDN_URL)");
  const activate = sw.indexOf("await self.skipWaiting()");
  assert.ok(cacheAdapter >= 0 && cacheRuntime > cacheAdapter && activate > cacheRuntime);
  assert.match(sw, /const FSRS_ADAPTER_URL = "\/static\/fsrs-engine\.mjs\?v=4"/);
  assert.match(sw, /Required catalogue or FSRS runtime could not be cached/);
  assert.match(sw, /throw error/);
});
