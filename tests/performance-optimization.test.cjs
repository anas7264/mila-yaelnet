"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("the official vocabulary is a cached, validated JSON payload rather than executable JS data", () => {
  const loader = read("static/catalog.js");
  const data = JSON.parse(read("static/catalog-data.json"));
  const worker = read("static/sw.js");
  assert.ok(loader.length < 5000);
  assert.doesNotMatch(loader, /const rawWords\s*=/);
  assert.match(loader, /fetch\(DATA_URL,\s*\{\s*credentials:\s*"same-origin",\s*cache:\s*"force-cache"/);
  assert.match(loader, /if \(!response\.ok\)/);
  assert.match(loader, /rawWords\.length !== 1400/);
  assert.match(loader, /new Set\(rawWords\.map\(word => word\?\.id\)\)\.size !== 1400/);
  assert.match(loader, /Object\.freeze\(word\)/);
  assert.equal(data.words.length, 1400);
  assert.equal(data.stages.length, 18);
  assert.match(worker, /mila-yaelnet-v79/);
  assert.match(worker, /"\/static\/catalog-data\.json\?v=1"/);
});

test("first-page bootstrap excludes the optional workspaces and starts required assets concurrently", () => {
  const html = read("index.html");
  assert.match(html, /Promise\.all\(\[\s*window\.MilaCatalogReady,\s*smartLearningModulesReady/);
  assert.doesNotMatch(html, /import\("\/static\/reading-lab\.mjs/);
  assert.doesNotMatch(html, /import\("\/static\/expression-(?:storage|library|session|ui)\.js/);
  assert.doesNotMatch(html, /expressionModulesReady|readingLabReady/);
});

test("reading and expression workspaces use deduplicated on-demand loading with retry", () => {
  const app = read("static/app.js");
  assert.match(app, /async function ensureExpressionUI\(\)/);
  assert.match(app, /expressionModulesPromise = Promise\.all\(\[/);
  assert.match(app, /expressionModulesPromise = null/);
  assert.match(app, /async function ensureReadingLabUI\(\)/);
  assert.match(app, /readingLabModulesPromise = import\("\/static\/reading-lab\.mjs\?v=3"\)/);
  assert.match(app, /readingLabModulesPromise = null/);
  assert.match(app, /retry-view-module/);
  assert.match(app, /if \(ui\.view === "reading-lab"\) render\(\)/);
  assert.match(app, /if \(ui\.view === "expressions"\) render\(\)/);
  assert.match(app, /window\.addEventListener\("mila:auth-scope-change"/);
  assert.match(app, /applyExpressionIdentity\(expressionIdentityDetail\)/);
  assert.match(app, /await ensureExpressionUI\(\)/);
  const worker = read("static/sw.js");
  for (const asset of [
    "/static/reading-lab.mjs?v=3",
    "/static/expression-storage.js?v=1",
    "/static/expression-library.js?v=1",
    "/static/expression-session.js?v=1",
    "/static/expression-memory.mjs?v=1",
    "/static/expression-ui.js?v=3"
  ]) assert.ok(worker.includes('"' + asset + '"'), asset + " remains available offline");
});

test("derived learning views use stable indexes, memoized selectors, and explicit invalidation", () => {
  const app = read("static/app.js");
  for (const pattern of [
    /const stageByIdIndex = new Map/,
    /const wordsByStage = new Map/,
    /function getStageSummaries\(\)/,
    /let stageSummaryCache = null/,
    /let stageAccuracyCache = new Map/,
    /function getStageMistakesIndex\(\)/,
    /let wordSelectorCache = new WeakMap/,
    /let dueWordsCache = new WeakMap/,
    /now - previous\.computedAt < 750/,
    /function invalidateDerivedCaches\(\)/,
    /invalidateDerivedCaches\(\);\s*const ok = STORE\.saveState/,
    /const viewNavButtons = Array\.from\(document\.querySelectorAll/,
    /let stageNavRevision = -1/,
    /if \(stageNavRevision !== derivedVersion\)/,
    /for \(const button of stageNav\.children\)/,
    /const dateFormatter = new Intl\.DateTimeFormat/,
    /let statsCacheUntil = 0/,
    /statsCacheUntil = now \+ 5000/
  ]) assert.match(app, pattern);
});

test("navigation defers persistence and avoids unnecessary layout work", () => {
  const app = read("static/app.js");
  assert.match(app, /function scheduleNavigationContextSave\(\)/);
  assert.match(app, /window\.clearTimeout\(navigationSaveTimer\)/);
  assert.match(app, /window\.setTimeout\(\(\) => \{[\s\S]*persist\(\);[\s\S]*\}, 100\)/);
  assert.match(app, /if \(window\.scrollY > 0\) window\.scrollTo\(0, 0\)/);
  assert.match(app, /let wasDesktopLayout = window\.innerWidth > 920/);
  assert.match(app, /if \(isDesktopLayout !== wasDesktopLayout\)/);
  assert.match(app, /\}, \{ passive: true \}\)/);
  assert.doesNotMatch(app, /window\.scrollTo\(\{ top: 0, behavior: "smooth" \}\)/);
});

test("font loading is non-blocking and avoids requesting the unused third font family", () => {
  const html = read("index.html");
  const style = read("static/style.css");
  const adaptive = read("static/adaptive.css");
  assert.match(html, /rel="preload" as="style" href="https:\/\/fonts\.googleapis\.com/);
  assert.match(html, /onload="this\.onload=null;this\.rel='stylesheet'"/);
  assert.doesNotMatch(html, /family=Noto\+Sans\+Hebrew/);
  assert.doesNotMatch(style, /Noto Sans Hebrew/);
  assert.doesNotMatch(adaptive, /Noto Sans Hebrew/);
});

test("premium visual layer avoids continuous compositor work and defers offscreen content", () => {
  const css = read("static/premium-design.css");
  assert.match(css, /\.main-area::before, \.main-area::after\s*\{[^}]*display:\s*none/);
  assert.match(css, /will-change:\s*auto/);
  assert.doesNotMatch(css, /will-change:\s*transform/);
  assert.match(css, /\.dashboard-hero::before, \.dashboard-hero::after\s*\{\s*animation:\s*none/);
  assert.match(css, /\.topbar\s*\{[\s\S]*?backdrop-filter:\s*none/);
  assert.match(css, /\.toast,[\s\S]*?backdrop-filter:\s*none/);
  assert.match(css, /content-visibility:\s*auto/);
  assert.match(css, /contain-intrinsic-size/);
  assert.match(css, /@media \(max-width:920px\), \(pointer:coarse\)/);
  assert.match(css, /transition-property:\s*color, background-color, border-color, opacity/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)/);
});

test("the performance checklist contains exactly fifty numbered, implemented optimizations", () => {
  const document = read("docs/PERFORMANCE_OPTIMIZATIONS.md");
  const numbered = document.match(/^\d+\.\s/gm) || [];
  assert.equal(numbered.length, 50);
  assert.match(document, /Additional rendering-cost reductions included with the 50/);
});
