"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const app = fs.readFileSync(path.join(__dirname, "..", "static", "app.js"), "utf8");

test("stage-page quiz always uses the stage source and cannot be labeled as the whole library", () => {
  const stageRendererStart = app.indexOf("function renderStage()");
  const stageRendererEnd = app.indexOf("function ", stageRendererStart + 1);
  assert.ok(stageRendererStart >= 0 && stageRendererEnd > stageRendererStart);
  const stageRenderer = app.slice(stageRendererStart, stageRendererEnd);

  assert.match(stageRenderer, /data-action="practice-stage-source" data-stage-id="\$\{esc\(stage\.id\)\}"/);
  assert.doesNotMatch(stageRenderer, /data-action="practice-stage-source"[^>]*data-source="all"/);
  assert.match(stageRenderer, /data-action="practice-stage-source"[^>]*data-source="due"/);
  assert.match(stageRenderer, /data-action="practice-stage-source"[^>]*data-source="mistakes"/);

  const actionStart = app.indexOf('case "practice-stage-source":');
  const actionEnd = app.indexOf('case "practice-source":', actionStart);
  assert.ok(actionStart >= 0 && actionEnd > actionStart);
  const action = app.slice(actionStart, actionEnd);

  assert.match(action, /const requestedSource = target\.dataset\.source \|\| "stage"/);
  assert.match(action, /const source = requestedSource === "all" \? "stage" : requestedSource/);
  assert.match(action, /stageId,/);
  assert.match(action, /scopeStageOnly: source !== "stage"/);
  assert.match(action, /source,/);
  assert.match(action, /count: "all"/);
});

test("stage source selects only the selected stage and uses the stage-specific label", () => {
  const start = app.indexOf("function startStudioSession(");
  const end = app.indexOf("function sourceLabel(", start);
  assert.ok(start >= 0 && end > start);
  const sessionFactory = app.slice(start, end);
  assert.match(sessionFactory, /if \(source === "stage"\)\s*\{\s*targets = stageWords\(config\.stageId \|\| ui\.stageId \|\| CATALOG\.stages\[0\]\?\.id\);/);
  assert.match(sessionFactory, /"مختبر التدريب · " \+ sourceLabel\(source\)/);

  const labelStart = end;
  const labelEnd = app.indexOf("function startTimer(", labelStart);
  const labels = app.slice(labelStart, labelEnd);
  assert.match(labels, /stage:\s*"مرحلة محددة"/);
  assert.match(labels, /all:\s*"كل المكتبة"/);
  assert.match(labels, /due:\s*"مراجعات مستحقة"/);
  assert.match(labels, /mistakes:\s*"أخطاء سابقة"/);
});
