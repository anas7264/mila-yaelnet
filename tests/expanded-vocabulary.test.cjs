
const test = require("node:test");
const assert = require("node:assert/strict");
const Vocabulary = require("../static/expanded-vocabulary.js");

test("the expanded vocabulary module exposes no bundled groups or terms", () => {
  assert.deepEqual(Vocabulary.groups, []);
  assert.deepEqual(Vocabulary.terms, []);
  assert.equal(Vocabulary.rawCount, 0);
  assert.equal(Vocabulary.merge([]).length, 0);
});

test("merging an existing personal vocabulary never injects removed bundled words", () => {
  const custom = [
    { id: "custom-1", he: "he-personal-test", ar: "ar-personal-test", source: "extra" }
  ];
  const merged = Vocabulary.merge(custom);
  assert.deepEqual(merged, custom);
  assert.notEqual(merged, custom);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "custom-1");
});

test("the module no longer embeds the former theme-group word dataset", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const content = fs.readFileSync(path.join(__dirname, "../static/expanded-vocabulary.js"), "utf8");
  assert.match(content, /const groups = Object\.freeze\(\[\]\)/);
  assert.match(content, /const terms = Object\.freeze\(\[\]\)/);
  assert.equal(Vocabulary.groups.length, 0);
  assert.equal(Vocabulary.terms.length, 0);
});
