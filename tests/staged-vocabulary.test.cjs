"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const catalog = require("../static/catalog.js");
const quiz = require("../static/quiz-engine.js");

const words = catalog.officialWords();

test("the official dictionary contains all 1,400 source records with stable IDs", () => {
  assert.equal(words.length, 1400);
  assert.equal(new Set(words.map(word => word.id)).size, 1400);
  assert.deepEqual(words.map(word => word.sourceOrder), Array.from({length:1400}, (_,i) => i + 1));
  assert.equal(words[0].id, "yael-0001");
  assert.equal(words.at(-1).id, "yael-1400");
});

test("all source records retain Hebrew, Arabic, bilingual examples and grammatical classification", () => {
  for (const word of words) {
    assert.ok(word.he.trim(), word.id + " Hebrew");
    assert.ok(word.ar.trim(), word.id + " Arabic");
    assert.ok(word.exampleHe.trim(), word.id + " Hebrew example");
    assert.ok(word.exampleAr.trim(), word.id + " Arabic example");
    assert.ok(word.partOfSpeech.trim(), word.id + " part of speech");
    assert.ok(word.stageId, word.id + " stage");
    assert.equal(word.source, "stage");
  }
  assert.equal(words.filter(word => word.root).length, 1088);
  assert.equal(new Set(words.filter(word => word.root).map(word => word.root)).size, 533);
});

test("the 18 learning stages cover every official word exactly once", () => {
  assert.equal(catalog.stages.length, 18);
  const counts = catalog.stages.reduce((sum, stage) => sum + stage.wordCount, 0);
  assert.equal(counts, 1400);
  assert.ok(catalog.stages.every(stage => stage.wordCount > 0 && stage.wordCount <= 100));
  const stageIds = new Set(catalog.stages.map(stage => stage.id));
  assert.ok(words.every(word => stageIds.has(word.stageId)));
  for (const stage of catalog.stages) {
    assert.equal(words.filter(word => word.stageId === stage.id).length, stage.wordCount);
  }
});

test("repeated Hebrew forms remain separate source records instead of being silently discarded", () => {
  const normalize = value => Array.from(value.normalize("NFC")).filter(ch => { const cp = ch.codePointAt(0); return !(cp >= 0x0591 && cp <= 0x05c7) && ch.trim() !== ""; }).join("");
  const counts = new Map();
  for (const word of words) counts.set(normalize(word.he), (counts.get(normalize(word.he)) || 0) + 1);
  assert.equal([...counts.values()].filter(count => count > 1).reduce((sum,count) => sum + count - 1, 0), 20);
});

test("the vocabulary is consumable by both directions of the current quiz engine", () => {
  const subset = words.slice(0, 24);
  for (const mode of ["he-ar", "ar-he"]) {
    const session = quiz.buildSession(subset, {targetWords:subset, distractorPool:words, count:20, mode, optionCount:4, shuffle:false});
    assert.equal(session.questions.length, 20);
    assert.ok(session.questions.every(question => question.choices.length >= 2));
    assert.ok(session.questions.every(question => subset.some(word => word.id === question.targetWordId)));
  }
});

test("production page and service worker load the versioned catalogue without changing learner reset semantics", () => {
  const root = path.join(__dirname, "..");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const sw = fs.readFileSync(path.join(root, "static/sw.js"), "utf8");
  assert.ok(html.includes('/static/catalog.js?v=3'));
  assert.ok(sw.includes('const CACHE_NAME = "mila-yaelnet-v80"'));
  assert.ok(sw.includes('"/static/catalog.js?v=3"'));
  assert.ok(sw.includes('"/static/catalog-data.json?v=1"'));
  assert.ok(sw.includes('if (!(await cache.match("/static/catalog-data.json?v=1"))'));
  const data = JSON.parse(fs.readFileSync(path.join(root, "static/catalog-data.json"), "utf8"));
  assert.equal(data.words.length, 1400);
  assert.equal(data.stages.length, 18);
  const data = JSON.parse(fs.readFileSync(path.join(root, "static/catalog-data.json"), "utf8"));
  assert.equal(data.words.length, 1400);
  assert.equal(data.stages.length, 18);
  assert.ok(html.includes("__mila_learning_reset_v4"));
});
