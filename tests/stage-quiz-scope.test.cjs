"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const app = fs.readFileSync(path.join(__dirname, "..", "static", "app.js"), "utf8");

test("both standard quiz entry points on a stage page request stage scope", () => {
  const buttons = [...app.matchAll(/data-action="practice-stage-source"[^>]*>/g)]
    .map((match) => match[0])
    .filter((button) => !/data-source="(?:due|mistakes)"/.test(button));

  assert.equal(buttons.length, 2);
  for (const button of buttons) {
    assert.match(button, /data-stage-id=/);
    assert.doesNotMatch(button, /data-source="all"/);
  }
});

test("legacy all-source stage actions are normalized to the selected stage", () => {
  const actionStart = app.indexOf('case "practice-stage-source":');
  const actionEnd = app.indexOf('case "practice-source":', actionStart);
  assert.ok(actionStart >= 0 && actionEnd > actionStart);

  const action = app.slice(actionStart, actionEnd);
  assert.match(action, /const requestedSource = target\.dataset\.source \|\| "stage"/);
  assert.match(action, /const source = requestedSource === "all" \? "stage" : requestedSource/);
  assert.match(action, /stageIds:\s*\[stageId\]/);
  assert.match(action, /scopeStageOnly:\s*source !== "stage"/);
  assert.match(action, /startStudioSession\(/);
});

test("stage source builds questions only from the selected stage", () => {
  const start = app.indexOf("function startStudioSession(");
  const end = app.indexOf("function sourceLabel(", start);
  assert.ok(start >= 0 && end > start);

  const sessionBuilder = app.slice(start, end);
  assert.match(sessionBuilder, /if \(source === "stage"\)\s*\{\s*targets = stageWords\(config\.stageId \|\| ui\.stageId/);
  assert.match(sessionBuilder, /beginSession\(targets,/);
  assert.match(sessionBuilder, /sourceLabel\(source\)/);
  assert.doesNotMatch(sessionBuilder, /if \(source === "stage"\)[\s\S]{0,250}?targets = allWords\(/);
});

test("stage-local due and mistake review entry points remain distinct", () => {
  const due = app.match(/data-action="practice-stage-source"[^>]*data-source="due"/g) || [];
  const mistakes = app.match(/data-action="practice-stage-source"[^>]*data-source="mistakes"/g) || [];
  assert.equal(due.length, 1);
  assert.equal(mistakes.length, 1);

  const labelStart = app.indexOf("function sourceLabel(");
  const labelEnd = app.indexOf("function startTimer(", labelStart);
  assert.ok(labelStart >= 0 && labelEnd > labelStart);
  const labels = app.slice(labelStart, labelEnd);
  assert.match(labels, /stage:\s*"مرحلة محددة"/);
  assert.match(labels, /due:\s*"مراجعات مستحقة"/);
  assert.match(labels, /mistakes:\s*"أخطاء سابقة"/);
});
