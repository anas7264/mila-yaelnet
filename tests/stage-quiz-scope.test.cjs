"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const app = fs.readFileSync(path.join(__dirname, "..", "static", "app.js"), "utf8");

test("stage-page quiz entry points are stage-scoped, not library-wide", () => {
  const stageButtons = [...app.matchAll(/data-action="practice-stage-source"[^>]*>/g)]
    .map((match) => match[0])
    .filter((button) => !/data-source="(?:due|mistakes)"/.test(button));

  assert.equal(stageButtons.length, 2, "both standard stage quiz entry points must exist");
  for (const button of stageButtons) {
    assert.match(button, /data-stage-id=/);
    assert.doesNotMatch(button, /data-source="all"/);
  }

  const actionStart = app.indexOf('case "practice-stage-source":');
  const actionEnd = app.indexOf('case "practice-source":', actionStart);
  assert.ok(actionStart >= 0 && actionEnd > actionStart);
  const action = app.slice(actionStart, actionEnd);

  assert.match(action, /const requestedSource = target\.dataset\.source \|\| "stage"/);
  assert.match(action, /const source = requestedSource === "all" \? "stage" : requestedSource/);
  assert.match(action, /stageId,/);
  assert.match(action, /stageIds:\s*\[stageId\]/);
  assert.match(action, /scopeStageOnly:\s*source !== "stage"/);
});

test("stage-local due and mistake entry points remain intact", () => {
  const due = app.match(/data-action="practice-stage-source"[^>]*data-source="due"/g) || [];
  const mistakes = app.match(/data-action="practice-stage-source"[^>]*data-source="mistakes"/g) || [];
  assert.equal(due.length, 1, "stage due-review action must remain available");
  assert.equal(mistakes.length, 1, "stage mistake-review action must remain available");

  const labelStart = app.indexOf("function sourceLabel(");
  const labelEnd = app.indexOf("function startTimer(", labelStart);
  assert.ok(labelStart >= 0 && labelEnd > labelStart);
  const labels = app.slice(labelStart, labelEnd);
  assert.match(labels, /stage:\s*"مرحلة محددة"/);
  assert.match(labels, /due:\s*"مراجعات مستحقة"/);
  assert.match(labels, /mistakes:\s*"أخطاء سابقة"/);
});
