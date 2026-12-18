"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const engine = import("../static/smart-learning-engine.mjs");

const NOW = "2026-12-15T12:00:00.000Z";
const WORDS = [
  { id: "a", he: "שלום", ar: "مرحبا", stageId: "s1", stageTitle: "أساسيات" },
  { id: "b", he: "שוויון", ar: "مساواة", stageId: "s1", stageTitle: "أساسيات" },
  { id: "c", he: "השפעה", ar: "تأثير", stageId: "s2", stageTitle: "أكاديمي" },
  { id: "d", he: "התפתחות", ar: "تطور", stageId: "s2", stageTitle: "أكاديمي" }
];
const CONTEXT = {
  words: WORDS,
  progress: {
    a: { attempts: 10, correct: 2, fsrs: { "he-ar": { card: { dueAt: "2026-12-14T12:00:00.000Z", reps: 3, lapses: 2 } } } },
    b: { attempts: 4, correct: 3 },
    c: { attempts: 8, correct: 7 },
    d: { attempts: 0, correct: 0 }
  },
  learningEvents: {
    "e1": { wordId: "a", correct: false, at: Date.parse(NOW) - 86400000, kind: "answer", direction: "he-ar" },
    "e2": { wordId: "b", correct: true, at: Date.parse(NOW) - 3600000, kind: "answer", direction: "ar-he" }
  },
  mistakes: [{ wordId: "a", selectedWordId: "b", createdAt: NOW }],
  sessions: [{ id: "s", finishedAt: NOW, total: 10, correct: 7, accuracy: 70 }],
  daily: { completed: 3, lastDate: "2026-12-15", streak: 2 }
};

test("normalizes bounded learner preferences and rejects invalid dates", async () => {
  const { normalizeSmartPreferences } = await engine;
  const prefs = normalizeSmartPreferences({ dailyMinutes: 999, dailyGoal: -4, targetDate: "2026-13-99", level: "unknown" });
  assert.equal(prefs.dailyMinutes, 120);
  assert.equal(prefs.dailyGoal, 1);
  assert.equal(prefs.targetDate, null);
  assert.ok(["beginner", "intermediate", "advanced"].includes(prefs.level));
});

test("classifies missing, extra, substituted, and reordered Hebrew tokens", async () => {
  const { classifyAnswerError } = await engine;
  const result = classifyAnswerError("אני אוהב ללמוד עברית", "אני אוהב עברית מאוד");
  assert.ok(result.errors.some(item => ["missing", "substitution"].includes(item.type)));
  assert.ok(result.errors.some(item => item.type === "extra" || item.type === "substitution"));
  assert.ok(Number.isFinite(result.accuracy));
  assert.equal(classifyAnswerError("שָׁלוֹם", "שלום").accuracy, 100);
});

test("ranks weak and overdue words from actual progress and FSRS dates", async () => {
  const { rankWeakWords } = await engine;
  const ranked = rankWeakWords(WORDS, CONTEXT.progress, null, null, NOW);
  assert.equal(ranked[0].id, "a");
  assert.ok(ranked[0].priorityScore > ranked[1].priorityScore);
});

test("finds confusion pairs only from recorded substitutions", async () => {
  const { findConfusableWords } = await engine;
  const pairs = findConfusableWords(WORDS, CONTEXT.mistakes);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].wordId, "a");
  assert.equal(pairs[0].confusedWithId, "b");
});

test("builds a time-bounded daily plan with a useful next action", async () => {
  const { buildStudyPlan, recommendNextAction } = await engine;
  const prefs = { dailyMinutes: 15, dailyGoal: 10 };
  const plan = buildStudyPlan(CONTEXT, prefs, NOW);
  assert.ok(plan.tasks.length >= 2);
  assert.ok(plan.tasks.reduce((sum, task) => sum + task.minutes, 0) <= 15);
  const next = recommendNextAction(CONTEXT, plan);
  assert.ok(next.title);
  assert.ok(next.reason);
});

test("readiness estimate is finite, sample-aware, and conservative with empty history", async () => {
  const { estimateReadiness } = await engine;
  const empty = estimateReadiness({ words: [], progress: {}, sessions: [], learningEvents: {} });
  assert.equal(empty.value, null);
  assert.equal(empty.confidence, "low");
  const estimate = estimateReadiness(CONTEXT);
  assert.ok(estimate.value >= 0 && estimate.value <= 100);
  assert.ok(estimate.sampleSize > 0);
  assert.ok(["low", "medium", "high"].includes(estimate.confidence));
  const narrowWords = WORDS.slice(0, 2);
  const narrow = estimateReadiness({
    words: narrowWords,
    progress: { a: { attempts: 50, correct: 35 }, b: { attempts: 50, correct: 35 } },
    sessions: CONTEXT.sessions
  });
  assert.equal(narrow.confidence, "low", "many repeated attempts on two words are not broad evidence");
  const broadWords = Array.from({ length: 20 }, (_, index) => ({ id: "w" + index, he: "מילה" + index, ar: "كلمة" + index }));
  const broadProgress = Object.fromEntries(broadWords.map(word => [word.id, { attempts: 4, correct: 3 }]));
  const broad = estimateReadiness({ words: broadWords, progress: broadProgress, sessions: CONTEXT.sessions });
  assert.equal(broad.confidence, "high", "confidence also requires broad vocabulary coverage");
  assert.match(estimate.disclaimer, /تقدير|رسمي/);
});

test("builds stage and direction heatmap without dividing by zero", async () => {
  const { buildSkillHeatmap } = await engine;
  const map = buildSkillHeatmap(CONTEXT);
  assert.ok(map.length > 0);
  assert.ok(map.every(item => Number.isFinite(item.accuracy) && item.accuracy >= 0 && item.accuracy <= 100));
});

test("weekly report counts only actual events in the requested seven-day window", async () => {
  const { buildWeeklyReport } = await engine;
  const report = buildWeeklyReport(CONTEXT, NOW);
  assert.equal(report.attempts, 2);
  assert.equal(report.correct, 1);
  assert.equal(report.accuracy, 50);
});

test("diagnostic and daily quizzes return known words without inventing vocabulary", async () => {
  const { createDiagnosticQuiz, createDailyQuiz } = await engine;
  const diagnostic = createDiagnosticQuiz(WORDS, CONTEXT.progress, { count: 3, random: () => 0.5 });
  const daily = createDailyQuiz(CONTEXT, { count: 3, now: NOW, random: () => 0.5 });
  assert.equal(diagnostic.questions.length, 3);
  assert.equal(daily.questions.length, 3);
  for (const question of [...diagnostic.questions, ...daily.questions]) assert.ok(WORDS.some(word => word.id === question.wordId));
});

test("timed challenge is 60 seconds and accuracy-first practice disables the timer", async () => {
  const { createTimedChallenge, buildAccuracyFirstPractice } = await engine;
  const timed = createTimedChallenge(CONTEXT, { count: 4, now: NOW, random: () => 0.5 });
  const calm = buildAccuracyFirstPractice(CONTEXT, { count: 4, now: NOW });
  assert.equal(timed.durationSeconds, 60);
  assert.equal(timed.questions.length, 4);
  assert.equal(calm.timerSeconds, 0);
  assert.equal(calm.feedbackTiming, "instant");
});

test("search finds Hebrew terms, Arabic meanings, and expression titles safely", async () => {
  const { searchLearningContent } = await engine;
  const results = searchLearningContent("مساواة", { ...CONTEXT, expressions: [{ id: "x", title: "أهمية المساواة", paragraphs: [] }] });
  assert.ok(results.some(item => item.id === "b"));
  assert.ok(results.some(item => item.id === "x"));
  const activities = searchLearningContent("مراجعة الكلمات المستحقة", CONTEXT);
  assert.ok(activities.some(item => item.type === "activity" && item.action === "practice-due"));
});

test("command palette and continue-learning target are useful with sparse state", async () => {
  const { buildCommandSuggestions, getResumeTarget } = await engine;
  const commands = buildCommandSuggestions(CONTEXT);
  assert.ok(commands.some(item => item.id === "review-due"));
  const resume = getResumeTarget({ ...CONTEXT, lastLearningContext: { view: "stage", stageId: "s2" } });
  assert.deepEqual(resume, { view: "stage", stageId: "s2" });
});

test("reminders are quiet and only report genuinely due work", async () => {
  const { getReminderState } = await engine;
  const reminder = getReminderState({ ...CONTEXT, dueCount: 2 }, { remindersEnabled: true }, NOW);
  assert.equal(reminder.visible, true);
  const disabled = getReminderState(CONTEXT, { remindersEnabled: false }, NOW);
  assert.equal(disabled.visible, false);
});


test("study plan, daily quiz, and command palette prioritize recorded missed words", async () => {
  const { buildStudyPlan, createDailyQuiz, buildCommandSuggestions } = await engine;
  const plan = buildStudyPlan({ ...CONTEXT, mistakes: [{ wordId: "c", selectedWordId: "a" }] }, { dailyMinutes: 30 }, NOW);
  assert.ok(plan.tasks.some(task => task.id === "mistakes"));
  const daily = createDailyQuiz({ ...CONTEXT, mistakes: [{ wordId: "c", selectedWordId: "a" }] }, { count: 4, now: NOW, random: () => 0.5 });
  assert.ok(daily.questions.some(question => question.wordId === "c"));
  assert.ok(buildCommandSuggestions(CONTEXT).some(command => command.action === "practice-mistakes"));
});

test("reminder frequency suppresses a dismissed daily reminder but repeats each visit", async () => {
  const { getReminderState } = await engine;
  const daily = getReminderState(
    { ...CONTEXT, dueCount: 2 },
    { remindersEnabled: true, reminderFrequency: "daily", lastReminderDismissedDate: "2026-12-15" },
    NOW
  );
  const eachVisit = getReminderState(
    { ...CONTEXT, dueCount: 2 },
    { remindersEnabled: true, reminderFrequency: "each_visit", lastReminderDismissedDate: "2026-12-15" },
    NOW
  );
  assert.equal(daily.visible, false);
  assert.equal(eachVisit.visible, true);
});

test("local AI fallback supports all allowlisted tasks without inventing examples", async () => {
  const { createLocalAIResult } = await engine;
  const localContext = {
    ...CONTEXT,
    words: WORDS.map(word => word.id === "a"
      ? { ...word, examples: [{ hebrew: "שלום לך", arabic: "مرحبًا بك" }] }
      : word)
  };

  const explanation = createLocalAIResult("explain_word", { wordHebrew: "שלום" }, localContext);
  assert.equal(explanation.meaningArabic, "مرحبا");
  assert.equal(explanation.examples[0].arabic, "مرحبًا بك");

  const examples = createLocalAIResult("context_examples", { wordHebrew: "שלום" }, localContext);
  assert.equal(examples.examples.length, 1);

  const diagnosis = createLocalAIResult("diagnose_answer", {
    targetHebrew: "שלום עולם", learnerAnswer: "שלום"
  }, localContext);
  assert.ok(Array.isArray(diagnosis.errors));

  const drill = createLocalAIResult("generate_drill", { words: ["שלום"] }, localContext);
  assert.equal(drill.items.length, 1);
  assert.equal(drill.items[0].answer, "مرحبا");

  const paragraph = createLocalAIResult("review_paragraph", {
    targetText: "שלום עולם", learnerText: "שלום"
  }, localContext);
  assert.equal(paragraph.correctedText, "שלום עולם");
  assert.match(paragraph.feedbackArabic, /حرفية/);

  assert.equal(createLocalAIResult("context_examples", { wordHebrew: "מילה לא מוכרת" }, localContext), null);

  const coachDue = createLocalAIResult("study_coach", {
    question: "ماذا أدرس؟", area: "dashboard", level: "beginner",
    dailyMinutes: 15, dueCount: 3, weakWords: []
  }, localContext);
  assert.equal(coachDue.suggestedAction, "practice_due");
  assert.match(coachDue.answerArabic, /3/);

  const coachWeak = createLocalAIResult("study_coach", {
    question: "كيف أتحسن؟", area: "dashboard", level: "beginner",
    dailyMinutes: 15, dueCount: 0,
    weakWords: [{ he: "שלום", ar: "مرحبا", accuracy: 50 }]
  }, localContext);
  assert.equal(coachWeak.suggestedAction, "practice_weak");
  assert.equal(coachWeak.suggestedWordHebrew, "שלום");

  assert.equal(createLocalAIResult("review_essay", {
    essayText: "אני אוהב ללמוד"
  }, localContext), null, "local fallback must not pretend to grade an essay");
});
