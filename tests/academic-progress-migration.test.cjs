
const test = require("node:test");
const assert = require("node:assert/strict");
const Storage = require("../static/storage.js");
const catalog = require("../static/catalog.js");
const academicData = require("../static/academic-stage-data.js");
require("../static/stage-vocabulary.js");

test("a new installation loads the official dictionary but begins with no learner progress, favorites, or sessions", () => {
  const values = new Map();
  const storage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, value); },
    removeItem(key) { values.delete(key); }
  };
  const state = Storage.loadState(storage, catalog.officialWords());
  assert.equal(catalog.officialWords().length, 1400);
  assert.equal(catalog.stages.length, 18);
  assert.deepEqual(academicData.terms, []);
  assert.deepEqual(state.extras, []);
  assert.deepEqual(state.progress, {});
  assert.deepEqual(state.mistakes, []);
  assert.deepEqual(state.sessions, []);
  assert.deepEqual(state.learningEvents, {});
  assert.deepEqual(state.daily, { lastDate: "", streak: 0, completed: 0 });
});

test("legacy academic records cannot be migrated back into the empty vocabulary", () => {
  const state = Storage.createDefaultState();
  const legacy = { version: 1, progress: { "academic-001": { attempts: 900, correct: 899 } } };
  const result = Storage.migrateAcademicProgress(state, legacy, academicData.terms, catalog.officialWords());
  assert.equal(result.migrated, false);
  assert.equal(result.pending, true);
  assert.equal(Object.keys(result.state.progress).length, 0);
  assert.deepEqual(result.state.extras, []);
});

test("the legacy academic dataset stays separate from the restored official dictionary", () => {
  assert.deepEqual(academicData.groups, []);
  assert.deepEqual(academicData.terms, []);
  assert.equal(catalog.stages.length, 18);
  assert.equal(catalog.officialWords().length, 1400);
});
