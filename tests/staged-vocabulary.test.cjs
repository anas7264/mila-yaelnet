
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const catalog = require("../static/catalog.js");
const expanded = require("../static/expanded-vocabulary.js");
const academicData = require("../static/academic-stage-data.js");
const stagedData = require("../static/stage-vocabulary.js");

test("the production vocabulary catalog is empty after the full reset", () => {
  assert.deepEqual(catalog.stages, []);
  assert.deepEqual(catalog.officialWords(), []);
  assert.deepEqual(expanded.groups, []);
  assert.deepEqual(expanded.terms, []);
  assert.equal(expanded.rawCount, 0);
  assert.deepEqual(academicData.groups, []);
  assert.deepEqual(academicData.terms, []);
  assert.deepEqual(stagedData.stages, []);
  assert.deepEqual(stagedData.academicStages, []);
  assert.equal(stagedData.meta.stageCount, 0);
  assert.equal(stagedData.meta.addedWordCount, 0);
  assert.equal(stagedData.academicMeta.rawTermCount, 0);
});

test("the former vocabulary data files no longer contain published word entries", () => {
  const paths = [
    "static/catalog.js",
    "static/expanded-vocabulary.js",
    "static/academic-stage-data.js",
    "static/stage-vocabulary.js"
  ];
  const removedSamples = ["מטרה", "هدف", "אוניברסיטה", "جامعة", "אלגוריתם", "خوارزمية"];
  for (const file of paths) {
    const content = fs.readFileSync(path.join(root, file), "utf8");
    for (const sample of removedSamples) {
      assert.equal(content.includes(sample), false, file + " still contains the removed sample " + sample);
    }
  }
});

test("the page runs the one-time storage purge before application scripts and invalidates old PWA caches", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const sw = fs.readFileSync(path.join(root, "static/sw.js"), "utf8");
  const resetAt = html.indexOf("__mila_learning_reset_v2");
  const appScriptAt = html.indexOf('src="/static/catalog.js"');
  assert.ok(resetAt > 0 && resetAt < appScriptAt);
  assert.match(html, /mila-yaelnet-/);
  assert.match(html, /__mila_sync_/);
  assert.match(sw, /const CACHE_NAME = "mila-yaelnet-v52"/);
  assert.ok(sw.includes('"/static/expanded-vocabulary.js?v=1"'));
  assert.ok(sw.includes('"/static/academic-stage-data.js?v=1"'));
});

test("navigation counters start at zero after the data reset", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(html, /id="stageNavCount" class="nav-count">0<\/span>/);
  assert.match(html, /id="libraryNavCount" class="nav-count">0<\/span>/);
});
