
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
    { id: "custom-1", he: "מונח אישי", ar: "مصطلح شخصي", source: "extra" }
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
  for (const sample of ["לכן|لذلك", "סיבה|سبب", "חברה|مجتمع", "אוניברסיטה|جامعة"]) {
    assert.equal(content.includes(sample), false);
  }
});
