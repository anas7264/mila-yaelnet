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


function makeCoachRoot() {
  const nodes = new Map();
  return {
    body: { append(node) { nodes.set(node.id, node); } },
    createElement(tagName) {
      return {
        tagName, id: "", innerHTML: "",
        querySelector() { return { focus() {} }; }
      };
    },
    getElementById(id) { return nodes.get(id) || null; },
    querySelector() { return null; }
  };
}

test("study coach and command palette never leave stacked modal dialogs", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const root = makeCoachRoot();
  const ui = createSmartLearningUI({ engine, root, getContext: () => context });
  await ui.handleAction("smart-open-coach");
  assert.equal(ui.getSnapshot().coachOpen, true);
  ui.openPalette();
  assert.equal(ui.getSnapshot().coachOpen, false);
  assert.equal(ui.getSnapshot().paletteOpen, true);
  ui.openCoachDialog();
  assert.equal(ui.getSnapshot().paletteOpen, false);
  assert.equal(ui.getSnapshot().coachOpen, true);
});

test("global study coach uses bounded current-page context and turns advice into actions", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const root = makeCoachRoot();
  let sent = null;
  const ui = createSmartLearningUI({
    engine, root, getContext: () => ({ ...context, activeArea: "reading-lab" }),
    getPreferences: () => ({ level: "advanced", dailyMinutes: 35 }),
    aiClient: { run: async (task, input) => {
      sent = { task, input };
      return { ok: true, source: "gemini", data: {
        answerArabic: "ابدأ بالمراجعات المستحقة.",
        steps: ["راجع خمس كلمات فقط."],
        suggestedAction: "practice_due",
        suggestedWordHebrew: "",
        confidence: "high"
      } };
    } }
  });

  await ui.handleAction("smart-open-coach");
  assert.match(root.getElementById("smart-coach-overlay-root").innerHTML, /مساعد Mila الدراسي/);
  await ui.handleAction("smart-coach-prompt", { dataset: { prompt: "ماذا أدرس الآن؟" } });
  await ui.handleAction("smart-coach-ask");

  assert.equal(sent.task, "study_coach");
  assert.equal(sent.input.question, "ماذا أدرس الآن؟");
  assert.equal(sent.input.area, "reading-lab");
  assert.equal(sent.input.level, "advanced");
  assert.equal(sent.input.dailyMinutes, 35);
  assert.equal(sent.input.dueCount, 1);
  assert.ok(sent.input.weakWords.length <= 5);
  assert.equal(ui.getSnapshot().aiBusy, false);
  assert.match(root.getElementById("smart-coach-overlay-root").innerHTML, /ابدأ بالمراجعات المستحقة/);

  let started = false;
  const actionUI = createSmartLearningUI({
    engine, root: makeCoachRoot(), getContext: () => context,
    aiClient: { run: async () => ({ ok: true, source: "gemini", data: {
      answerArabic: "ابدأ.", steps: [], suggestedAction: "practice_due", suggestedWordHebrew: "", confidence: "high"
    } }) },
    onStartSession: () => { started = true; return true; }
  });
  await actionUI.handleAction("smart-open-coach");
  await actionUI.handleInput({ dataset: { smartInput: "coach-question" }, value: "ماذا أراجع؟" });
  await actionUI.handleAction("smart-coach-ask");
  await actionUI.handleAction("smart-coach-follow-action", { dataset: { next: "practice_due" } });
  assert.equal(started, true);
});

test("essay review validates Hebrew input, sends no learning history, and renders focused feedback", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const root = makeCoachRoot();
  const toasts = [];
  let sent = null;
  const essayText = "אני אוהב ללמוד עברית כי השפה מעניינת וחשובה לעתיד.";
  const validFeedback = {
    summaryArabic: "تعبير مفهوم، ويحتاج إلى تحسين الترابط.",
    criteria: [
      { criterion: "content", status: "strong", feedbackArabic: "الفكرة واضحة." },
      { criterion: "organization", status: "developing", feedbackArabic: "استخدم رابطًا بين الجمل." },
      { criterion: "vocabulary", status: "developing", feedbackArabic: "اختر مفردة أكاديمية أدق." },
      { criterion: "grammar", status: "needs_work", feedbackArabic: "راجع الصياغة." }
    ],
    strengths: ["الفكرة مباشرة."],
    corrections: [{ original: "השפה מעניינת", suggestion: "השפה מרתקת", reasonArabic: "اقتراح أسلوبي وليس خطأ إجباريًا." }],
    nextStep: "اكتب جملة واحدة برابط سببي."
  };
  const ui = createSmartLearningUI({
    engine, root, getContext: () => context,
    aiClient: { run: async (task, input) => {
      sent = { task, input };
      return { ok: true, source: "gemini", data: validFeedback };
    } },
    onToast: message => toasts.push(message)
  });

  await ui.handleAction("smart-open-essay-review");
  await ui.handleInput({ dataset: { smartInput: "coach-topic" }, value: "חשיבות הלמידה" });
  await ui.handleInput({ dataset: { smartInput: "coach-essay" }, value: essayText });
  await ui.handleAction("smart-coach-review-essay");

  assert.equal(sent.task, "review_essay");
  assert.equal(sent.input.essayText, essayText);
  assert.equal(sent.input.topic, "חשיבות הלמידה");
  assert.equal(Object.hasOwn(sent.input, "progress"), false);
  assert.equal(ui.getSnapshot().aiResult.source, "gemini");
  const html = root.getElementById("smart-coach-overlay-root").innerHTML;
  assert.match(html, /المحتوى والارتباط بالموضوع/);
  assert.match(html, /اقتراح أسلوبي وليس خطأ إجباريًا/);
  assert.match(html, /الخطوة التالية/);

  const invalidUI = createSmartLearningUI({
    engine, root: makeCoachRoot(), getContext: () => context,
    aiClient: { run: async () => { throw new Error("must not send non-Hebrew text"); } },
    onToast: message => toasts.push(message)
  });
  await invalidUI.handleAction("smart-open-essay-review");
  await invalidUI.handleInput({ dataset: { smartInput: "coach-essay" }, value: "هذا نص عربي وليس تعبيرًا عبريًا." });
  const invalid = await invalidUI.handleAction("smart-coach-review-essay");
  assert.equal(invalid.error, "essay_not_hebrew");
  assert.ok(toasts.some(message => message.includes("باللغة العبرية")));
});

test("word-help action opens the shared coach from any vocabulary workspace", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const root = makeCoachRoot();
  let requested = null;
  const ui = createSmartLearningUI({
    engine, root, getContext: () => ({ ...context, activeArea: "library" }),
    aiClient: { run: async (task, input) => {
      requested = { task, input };
      return { ok: true, source: "gemini", data: {
        meaningArabic: "مرحبا", nuanceArabic: "تحية عند اللقاء",
        examples: [{ hebrew: "שלום לך.", arabic: "مرحبًا بك." }]
      } };
    } }
  });
  const result = await ui.handleAction("smart-ai-explain", { dataset: { wordId: "a" } });
  assert.equal(result.ok, true);
  assert.equal(requested.task, "explain_word");
  assert.equal(requested.input.wordHebrew, "שלום");
  assert.equal(ui.getSnapshot().coachOpen, true);
  const html = root.getElementById("smart-coach-overlay-root").innerHTML;
  assert.match(html, /مرحبا/);
  assert.match(html, /تحية عند اللقاء/);
  assert.match(html, /مرحبًا بك/);
});

test("reading-lab contextual explain action is bound to the exact source sentence", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const root = makeCoachRoot();
  let sent = null;
  const ui = createSmartLearningUI({
    engine, root, getContext: () => ({ ...context, activeArea: "reading-lab" }),
    aiClient: { run: async (task, input) => {
      sent = { task, input };
      return { ok: true, source: "gemini", data: {
        meaningArabic: "البحث", nuanceArabic: "المعنى في سياق الجملة",
        examples: [{ hebrew: "המחקר חשוב.", arabic: "البحث مهم." }]
      } };
    } }
  });
  const invalid = await ui.handleAction("smart-ai-explain-context", {
    dataset: { wordHebrew: "המחקר", contextSentence: "תוצאות חשובות." }
  });
  assert.equal(invalid.error, "invalid_word_context");
  assert.equal(sent, null);

  const result = await ui.handleAction("smart-ai-explain-context", {
    dataset: { wordHebrew: "המחקר", contextSentence: "המחקר חשוב מאוד." }
  });
  assert.equal(result.ok, true);
  assert.equal(sent.task, "explain_word");
  assert.deepEqual(sent.input, { wordHebrew: "המחקר", contextSentence: "המחקר חשוב מאוד." });
  assert.equal(ui.getSnapshot().coachOpen, true);
  assert.match(root.getElementById("smart-coach-overlay-root").innerHTML, /المعنى في سياق الجملة/);
});

test("smart dashboard renders the onboarding, next action, plan, insights, and offline tools", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const ui = createSmartLearningUI({ engine, getContext: () => context });
  const html = ui.renderDashboardPanel();
  for (const label of ["مسار تعلمك الذكي", "اختبار تشخيصي", "الكلمات الضعيفة", "خريطة الإتقان", "تقرير الأسبوع", "المصادر: تغطية", "ثقة منخفضة", "ابحث في مفرداتك", "Gemini", "Google Gemini API", "إعادة ذكية دون مؤقت", "محاكاة اختبار مفردات · 15 دقيقة", "فتح أدوات التصحيح والتدريب"]) {
    assert.ok(html.includes(label), "missing dashboard section: " + label);
  }
  assert.match(html, /<details class="smart-help smart-ai-tools">/,
    "advanced AI forms must be collapsed by default to reduce dashboard clutter");
  assert.doesNotMatch(html, /data-smart-input="ai-word"/,
    "manual word entry is redundant because vocabulary search results already expose contextual AI actions");
  ui.handleInput({ dataset: { smartInput: "search" }, value: "مرحبا" });
  const searchedHtml = ui.renderDashboardPanel();
  assert.match(searchedHtml, /data-action="smart-ai-explain"/,
    "word explanation must remain available directly from search results");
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


test("essay planner sends only the topic, selected stance and learner level", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  const root = makeCoachRoot();
  const values = {
    "coach-plan-topic": { value: "האם כדאי ללמוד באוניברסיטה?" },
    "coach-plan-stance": { value: "agree" }
  };
  root.querySelector = selector => {
    const key = selector.match(/data-smart-input="([^"]+)"/)?.[1];
    return key ? values[key] || null : null;
  };
  let sent = null;
  const ui = createSmartLearningUI({
    engine, root, getContext: () => context, getPreferences: () => ({ level: "intermediate" }),
    aiClient: { run: async (task, input) => {
      sent = { task, input };
      return { ok: true, source: "gemini", data: { thesisIdeaArabic: "فكرة مركزية", paragraphs: [
        { role: "introduction", purposeArabic: "مقدمة", guidingQuestionArabic: "لماذا؟", phraseHebrew: "לדעתי,", phraseMeaningArabic: "برأيي" },
        { role: "support_one", purposeArabic: "سبب أول", guidingQuestionArabic: "ما السبب؟", phraseHebrew: "ראשית,", phraseMeaningArabic: "أولًا" },
        { role: "support_two", purposeArabic: "سبب ثان", guidingQuestionArabic: "ما الآخر؟", phraseHebrew: "בנוסף,", phraseMeaningArabic: "إضافة" },
        { role: "conclusion", purposeArabic: "خاتمة", guidingQuestionArabic: "ما النتيجة؟", phraseHebrew: "לסיכום,", phraseMeaningArabic: "خلاصة" }
      ], nextStepArabic: "اكتب المقدمة بنفسك." } };
    } }
  });
  await ui.handleAction("smart-open-essay-plan");
  const html = root.getElementById("smart-coach-overlay-root").innerHTML;
  assert.match(html, /ابنِ مخطط التعبير/);
  const result = await ui.handleAction("smart-coach-build-essay-plan");
  assert.equal(result.ok, true);
  assert.equal(sent.task, "essay_plan");
  assert.deepEqual(sent.input, { topic: "האם כדאי ללמוד באוניברסיטה?", stance: "agree", level: "intermediate" });
  assert.match(root.getElementById("smart-coach-overlay-root").innerHTML, /الفكرة المركزية المقترحة/);
});

test("confusion coach uses the exact two vocabulary entries from recorded mistakes", async () => {
  const { createSmartLearningUI } = await import("../static/smart-learning-ui.mjs");
  const engine = await enginePromise;
  let sent = null;
  const ui = createSmartLearningUI({
    engine, getContext: () => context,
    aiClient: { run: async (task, input) => {
      sent = { task, input };
      return { ok: true, source: "gemini", data: {
        differenceArabic: "يختلف الاستعمال بحسب المعنى المسجل.",
        wordAUsageArabic: "المعنى الأول.", wordBUsageArabic: "المعنى الثاني.", memoryTipArabic: "اربط كل كلمة بمعناها."
      } };
    } }
  });
  const dashboard = ui.renderDashboardPanel();
  assert.match(dashboard, /data-action="smart-ai-contrast"/);
  await ui.handleAction("smart-ai-contrast", { dataset: { wordId: "a", confusedWordId: "b" } });
  assert.equal(sent.task, "contrast_words");
  assert.deepEqual(sent.input, { wordHebrew: "שלום", meaningArabic: "مرحبا", confusedHebrew: "שוויון", confusedMeaningArabic: "مساواة" });
});
