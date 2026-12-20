"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const app = read("static/app.js");
const index = read("index.html");
const css = read("static/premium-design.css");
const sw = read("static/sw.js");
const vercel = JSON.parse(read("vercel.json"));

test("startup downloads scheduling runtime concurrently with optional modules", () => {
  assert.match(index, /const fsrsRuntimeReady = Promise\.all\(\[/);
  assert.match(index, /const \[engineModule, fsrsLibrary\] = await fsrsRuntimeReady/);
  assert.match(index, /await Promise\.all\(\[\s*window\.MilaCatalogReady/);
  assert.ok(index.indexOf("const fsrsRuntimeReady") < index.indexOf("window.MilaFSRSReady"));
});

test("catalogue-dependent stage data waits for JSON before app startup", () => {
  assert.doesNotMatch(index, /<script src="\/static\/stage-vocabulary\.js/);
  assert.match(index, /window\.MilaStageVocabularyReady\s*=\s*window\.MilaCatalogReady\.then/);
  assert.match(index, /import\("\/static\/stage-vocabulary\.js\?v=1"\)/);
  assert.match(index, /await Promise\.all\(\[\s*window\.MilaCatalogReady,\s*window\.MilaStageVocabularyReady,\s*smartLearningModulesReady/);
  assert.ok(sw.includes('"/static/stage-vocabulary.js?v=1"'), "stage data module remains pre-cached offline");
});

test("font and third-party connection hints are non-blocking and trimmed", () => {
  assert.match(index, /rel="preconnect" href="https:\/\/cdn\.jsdelivr\.net" crossorigin/);
  assert.match(index, /rel="dns-prefetch" href="\/\/cdn\.jsdelivr\.net"/);
  assert.match(index, /rel="preload" as="style"/);
  assert.match(index, /family=Heebo:wght@400;500;700;800/);
  assert.match(index, /family=IBM\+Plex\+Sans\+Arabic:wght@400;500;700/);
  assert.doesNotMatch(index, /Noto\+Sans\+Hebrew/);
  assert.match(index, /error-monitoring\.js\?v=1" defer/);
});

test("versioned catalogue assets receive immutable browser cache headers", () => {
  const catalogue = vercel.headers.find(item => item.source === "/static/catalog-data.json");
  const loader = vercel.headers.find(item => item.source === "/static/catalog.js");
  assert.equal(catalogue?.headers?.[0]?.value, "public, max-age=31536000, immutable");
  assert.equal(loader?.headers?.[0]?.value, "public, max-age=31536000, immutable");
});

test("service worker will not activate without the JSON catalogue and its loader", () => {
  assert.match(sw, /const CACHE_NAME = "mila-yaelnet-v89"/);
  assert.match(sw, /if \(!\(await cache\.match\("\/static\/catalog-data\.json\?v=1"\)\)\) await cache\.add/);
  assert.match(sw, /if \(!\(await cache\.match\("\/static\/catalog\.js\?v=3"\)\)\) await cache\.add/);
  assert.match(sw, /if \(!\(await cache\.match\(FSRS_ADAPTER_URL\)\)\)/);
  assert.match(sw, /if \(!\(await cache\.match\(FSRS_CDN_URL\)\)\)/);
});

test("stage data is pre-indexed and stage summaries use a single catalogue pass", () => {
  assert.match(app, /const stageByIdIndex = new Map\(CATALOG\.stages\.map/);
  assert.match(app, /const wordsByStage = new Map\(CATALOG\.stages\.map/);
  assert.match(app, /for \(const word of OFFICIAL\) \{[\s\S]*?const summary = summaries\.get\(word\.stageId\)/);
  assert.match(app, /const stageMasteredCount = \(id\) => stageSummary\(id\)\.mastered/);
  assert.doesNotMatch(app, /const stageWords = \(id\) => OFFICIAL\.filter/);
});

test("derived selector caches are invalidated at the persistence boundary", () => {
  for (const name of ["weak", "mistakes", "favorites", "mastered", "new", "expanded", "extra"]) {
    assert.ok(app.includes('selectWordsCached("' + name + '"'), name + " words should use a selector cache");
  }
  assert.match(app, /function invalidateDerivedCaches\(\)[\s\S]*?stageSummaryCache = null/);
  assert.match(app, /function persist\(\)[\s\S]*?invalidateDerivedCaches\(\)/);
});

test("due cache uses a bounded freshness window and statistics share one pass", () => {
  assert.match(app, /now - previous\.computedAt < 750/);
  assert.match(app, /cached\.set\(direction, \{ computedAt: now, words: result \}\)/);
  assert.match(app, /function stats\(\)[\s\S]*?for \(const word of words\)[\s\S]*?statsCacheUntil = now \+ 5000/);
  assert.match(app, /dateFormatter\.format\(timestamp\)/);
  assert.equal((app.match(/new Intl\.DateTimeFormat\("ar"/g) || []).length, 1);
});

test("library and stage searches coalesce renders and cancel stale work on navigation", () => {
  assert.match(app, /ui\.searchRenderTimer = window\.setTimeout/);
  assert.match(app, /\}, 110\)/);
  assert.match(app, /window\.clearTimeout\(ui\.searchRenderTimer\)/);
  assert.match(app, /const expectedView = ui\.view/);
  assert.match(app, /field\.focus\(\{ preventScroll: true \}\)/);
});

test("navigation avoids repeated DOM queries and avoids animated full-page scrolling", () => {
  assert.match(app, /const viewNavButtons = Array\.from\(document\.querySelectorAll\("\[data-view\]"\)\)/);
  assert.match(app, /for \(const button of viewNavButtons\)/);
  assert.match(app, /if \(stageNavRevision !== derivedVersion\)/);
  assert.match(app, /if \(window\.scrollY > 0\) window\.scrollTo\(0, 0\)/);
});

test("reading lab and expression workspace are loaded only on first navigation", () => {
  assert.doesNotMatch(index, /import\("\/static\/reading-lab\.mjs/);
  assert.doesNotMatch(index, /import\("\/static\/expression-(?:storage|library|session|ui)\.js/);
  assert.match(index, /await Promise\.all\(\[\s*window\.MilaCatalogReady/);
  assert.match(app, /async function ensureReadingLabUI\(\)/);
  assert.match(app, /async function ensureExpressionUI\(\)/);
  assert.match(app, /readingLabModulesPromise = null/);
  assert.match(app, /expressionModulesPromise = null/);
  assert.match(app, /applyExpressionIdentity\(expressionIdentityDetail\)/);
  assert.match(app, /window\.addEventListener\("mila:auth-scope-change"/);
  assert.match(app, /retry-view-module/);
  for (const asset of [
    "/static/reading-lab.mjs?v=3",
    "/static/expression-storage.js?v=2",
    "/static/expression-library.js?v=2",
    "/static/expression-session.js?v=1",
    "/static/expression-memory.mjs?v=1",
    "/static/expression-ui.js?v=11"
  ]) assert.ok(sw.includes('"' + asset + '"'), asset + " must remain precached for offline lazy loading");
  const offline = read("scripts/verify-pwa-offline.mjs");
  assert.match(offline, /optionalModuleRequests/);
  assert.match(offline, /first load must not download/);
  assert.match(offline, /window\.MilaExpressionUI\?\.createExpressionUI/);
});

test("CSS runtime profile removes expensive ambient GPU effects and defers offscreen layout", () => {
  assert.match(css, /\.main-area::before, \.main-area::after \{\s*display: none/);
  assert.match(css, /will-change: auto/);
  assert.match(css, /backdrop-filter: none/);
  assert.match(css, /content-visibility: auto/);
  assert.doesNotMatch(css, /\.panel-card\s*\{\s*content-visibility:\s*auto/);
  assert.match(css, /contain-intrinsic-size/);
  assert.match(css, /@media \(max-width:920px\), \(pointer:coarse\)/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)/);
  assert.match(css, /transition-duration: \.12s/);
});
