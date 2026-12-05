"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const app = fs.readFileSync(path.join(__dirname, "..", "static", "app.js"), "utf8");

test("review list and due-session builder use the same active direction resolver", () => {
  const dueWordsStart = app.indexOf("const dueWords =");
  const dueWordsEnd = app.indexOf("const weakWords =", dueWordsStart);
  assert.ok(dueWordsStart >= 0 && dueWordsEnd > dueWordsStart);
  const dueWords = app.slice(dueWordsStart, dueWordsEnd);
  assert.match(dueWords, /direction = window\.MilaFSRS\.directionForMode\(/);
  assert.match(dueWords, /ui\.studioDraft\?\.mode/);

  const sessionStart = app.indexOf("function startStudioSession(");
  const sessionEnd = app.indexOf("function sourceLabel(", sessionStart);
  assert.ok(sessionStart >= 0 && sessionEnd > sessionStart);
  const session = app.slice(sessionStart, sessionEnd);
  assert.match(session, /const direction = window\.MilaFSRS\.directionForMode\(/);
  assert.match(session, /config\.mode/);
  assert.match(session, /targets = dueWords\(allWords\(\), direction\)/);
});

test("due-session source does not maintain a separate mode-to-direction mapping", () => {
  const start = app.indexOf("function startStudioSession(");
  const end = app.indexOf("function sourceLabel(", start);
  const session = app.slice(start, end);
  assert.doesNotMatch(session, /selectedMode === "ar-he"/);
  assert.doesNotMatch(session, /selectedMode === "he-ar"/);
});
