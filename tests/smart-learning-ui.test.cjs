"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const enginePromise = import("../static/smart-learning-engine.mjs");

const words = [
  { id: "a", he: "שלום", ar: "مرحبا", stageId: "s1", stageTitle: "أساسيات" },
  { id: "b", he: "שוויון", ar: "مساواة", stageId: "s1", stageTitle: "أساسيات" }
];
const context = {
  words,
  progress: { a: { attempts: 4, correct: 2 }, b: { attempts: 1, correct: 1 } },
  mistakes: [{ wordId: "a", selectedWordId: "b", createdAt: "2026-12-15T12:00:00.000Z" }],
  learningEvents: {},
  sessions: [],
  daily: { lastDate: "2026-12-15", completed: 1, streak: 1 },
  dueCount: 1
};

function makeRoot(values = {}) {
  const nodes = new Map();
  for (const [key, value] of Object.entries(values)) nodes.set(key, value);
  return {
    querySelector(selector) {
      const key = selector.match(/data-smart-input="([^"]+)"/)?.[1] ||
        (selector.startsWith("#") ? selector.slice(1) : null);
      return key ? nodes.get(key) || null : null;
    },
    getElementById(id) { return nodes.get(id) || null; }
  };
}

test("smart dashboard renders the onboarding, next action, plan, insights, and offline tools", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const ui = createSmartLearningUI({ engine, getContext: () => context });
  const html = ui.renderDashboardPanel();
  for (const label of ["مسار تعلمك الذكي", "اختبار تشخيصي", "الكلمات الضعيفة", "خريطة الإتقان", "تقرير الأسبوع", "المصادر: تغطية", "ثقة منخفضة", "ابحث في مفرداتك", "Gemini", "Google Gemini API", "إعادة ذكية دون مؤقت", "محاكاة اختبار مفردات · 15 دقيقة"]) {
    assert.ok(html.includes(label), "missing dashboard section: " + label);
  }
});

test("search uses the local engine and returns vocabulary hits", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const ui = createSmartLearningUI({ engine, getContext: () => context });
  const result = ui.handleInput({ dataset: { smartInput: "search" }, value: "مساواة" });
  assert.ok(result.some(item => item.id === "b"));
  assert.equal(ui.getSnapshot().searchResults[0].id, "b");
});

test("onboarding saves bounded preferences through the supplied persistence callback", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  let saved = null;
  const root = makeRoot({
    "daily-minutes": { value: "45" },
    "daily-goal": { value: "18" },
    "level": { value: "advanced" },
    "preferred-direction": { value: "ar-he" },
    "reminder-frequency": { value: "each_visit" },
    "target-date": { value: "2027-10-01" },
    "reminders-enabled": { checked: true }
  });
  const ui = createSmartLearningUI({
    engine, root, getContext: () => context,
    onSavePreferences: value => { saved = value; return true; }
  });
  const result = await ui.handleAction("smart-save-profile");
  assert.equal(result.ok, true);
  assert.equal(saved.dailyMinutes, 45);
  assert.equal(saved.dailyGoal, 18);
  assert.equal(saved.level, "advanced");
  assert.equal(saved.preferredDirection, "ar-he");
  assert.equal(saved.reminderFrequency, "each_visit");
  assert.equal(saved.onboardingComplete, true);
  assert.equal(saved.remindersEnabled, true);
});

test("AI action labels the source and never persists model output through the learning state", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const aiClient = { run: async () => ({ ok: true, source: "local", data: { meaningArabic: "مرحبا", nuanceArabic: "معنى قاموسي" } }) };
  const ui = createSmartLearningUI({ engine, aiClient, getContext: () => context });
  const result = await ui.handleAction("smart-ai-explain", { dataset: { wordId: "a" } });
  assert.equal(result.ok, true);
  assert.equal(result.source, "local");
  assert.equal(ui.getSnapshot().aiResult.source, "local");
  assert.equal(context.progress.a.attempts, 4);
});

test("practice actions dispatch into the existing platform session engine", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const dispatched = [];
  const ui = createSmartLearningUI({ engine, getContext: () => context, onDispatch: (...args) => dispatched.push(args) });
  await ui.handleAction("smart-practice-weak");
  assert.equal(dispatched[0][0], "practice-source");
  assert.equal(dispatched[0][1].source, "weak");
});

test("practice sessions honor the learner's selected Arabic-to-Hebrew direction", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  let started = null;
  const ui = createSmartLearningUI({
    engine,
    getContext: () => context,
    getPreferences: () => ({ preferredDirection: "ar-he" }),
    onStartSession: config => { started = config; return true; }
  });
  await ui.handleAction("smart-practice-weak");
  assert.equal(started.mode, "ar-he");
  assert.equal(started.source, "weak");
});

test("smart quizzes use adaptive local selections and timed exam settings", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const started = [];
  const ui = createSmartLearningUI({
    engine,
    getContext: () => context,
    getPreferences: () => ({ preferredDirection: "ar-he" }),
    now: () => "2026-12-16T08:00:00.000Z",
    onStartSession: config => { started.push(config); return true; }
  });

  await ui.handleAction("smart-daily-quiz");
  assert.ok(started[0].targetWordIds.length > 0);
  assert.equal(started[0].mode, "ar-he");

  await ui.handleAction("smart-timed-challenge");
  assert.equal(started[1].timerSeconds, 60);
  assert.ok(started[1].targetWordIds.length > 0);

  await ui.handleAction("smart-diagnostic");
  assert.ok(started[2].targetWordIds.length > 0);

  await ui.handleAction("smart-exam-simulation");
  assert.equal(started[3].timerSeconds, 900);
  assert.equal(started[3].count, started[3].targetWordIds.length);
});

test("global search renders learning activities with direct actions", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const resultsNode = { innerHTML: "" };
  const root = makeRoot({ "smart-search-results": resultsNode });
  const ui = createSmartLearningUI({ engine, root, getContext: () => context });
  const html = ui.renderDashboardPanel();
  ui.handleInput({ dataset: { smartInput: "search" }, value: "مراجعة الكلمات المستحقة" });
  assert.ok(ui.getSnapshot().searchResults.some(item => item.type === "activity"));
  assert.match(resultsNode.innerHTML, /data-action="smart-command-run"/);
  assert.ok(html.includes("ابحث في مفرداتك"));
});

test("reminder dismissal persists once-per-day and stays session-local for each-visit mode", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const dailySaved = [];
  const dailyUI = createSmartLearningUI({
    engine,
    getContext: () => context,
    getPreferences: () => ({ remindersEnabled: true, reminderFrequency: "daily" }),
    onSavePreferences: value => { dailySaved.push(value); return true; },
    now: () => "2026-12-15T12:00:00.000Z"
  });
  assert.match(dailyUI.renderDashboardPanel(), /smart-reminder-banner/);
  await dailyUI.handleAction("smart-dismiss-reminder");
  assert.equal(dailySaved[0].lastReminderDismissedDate, "2026-12-15");

  const visitUI = createSmartLearningUI({
    engine,
    getContext: () => context,
    getPreferences: () => ({ remindersEnabled: true, reminderFrequency: "each_visit" }),
    now: () => "2026-12-15T12:00:00.000Z"
  });
  assert.match(visitUI.renderDashboardPanel(), /smart-reminder-banner/);
  await visitUI.handleAction("smart-dismiss-reminder");
  assert.doesNotMatch(visitUI.renderDashboardPanel(), /smart-reminder-banner/);
});
