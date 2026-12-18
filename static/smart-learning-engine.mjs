/**
 * Mila smart-learning domain engine.
 *
 * Responsibility: turn already-persisted learner progress into explainable local
 * study recommendations, plans, diagnostics, reports, and search results.
 * Contract: every exported function is pure; inputs are read-only snapshots and
 * outputs are new bounded values. This module never writes storage, starts a
 * study session, calls a network service, or changes FSRS/adaptive scheduling.
 * Keep provider-specific generation in ai-client.mjs and UI side effects in
 * smart-learning-ui.mjs.
 */
const LEVELS = Object.freeze(["beginner", "intermediate", "advanced"]);
const DIRECTIONS = Object.freeze(["he-ar", "ar-he"]);
const DAY_MS = 86400000;
const clamp = (value, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Number(value) : min));

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function isoMillis(value) {
  const parsed = typeof value === "number" ? value : Date.parse(value || "");
  return Number.isFinite(parsed) ? parsed : null;
}
function normalizeText(value) {
  return String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC")
    .toLocaleLowerCase()
    .replace(/[\u0591-\u05C7]/gu, "")
    .replace(/[\u064B-\u065F\u0670\u0640]/gu, "")
    .replace(/[.,،؛:!?؟()[\]{}"'«»/|\\_–—-]/gu, " ")
    .replace(/\s+/gu, " ").trim();
}
function tokens(value) {
  return normalizeText(value).match(/[\p{L}\p{N}]+/gu) || [];
}
function validWord(word) {
  return word && typeof word.id === "string" && word.id.length <= 120 &&
    typeof word.he === "string" && word.he.trim() &&
    typeof word.ar === "string" && word.ar.trim();
}
function pickUniqueWords(words) {
  const seen = new Set();
  return (Array.isArray(words) ? words : []).filter(word => {
    if (!validWord(word) || seen.has(word.id)) return false;
    seen.add(word.id);
    return true;
  });
}
function normalizeSmartPreferences(value, defaults = {}) {
  const input = { ...record(defaults), ...record(value) };
  const targetDate = typeof input.targetDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(input.targetDate) &&
    Number.isFinite(Date.parse(input.targetDate + "T00:00:00Z")) ? input.targetDate : null;
  return {
    schemaVersion: 1,
    level: LEVELS.includes(input.level) ? input.level : "intermediate",
    dailyMinutes: Math.round(clamp(input.dailyMinutes ?? 20, 5, 120)),
    dailyGoal: Math.round(clamp(input.dailyGoal ?? 10, 1, 100)),
    targetDate,
    remindersEnabled: input.remindersEnabled === true,
    reminderFrequency: input.reminderFrequency === "each_visit" ? "each_visit" : "daily",
    lastReminderDismissedDate: typeof input.lastReminderDismissedDate === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(input.lastReminderDismissedDate) &&
      Number.isFinite(Date.parse(input.lastReminderDismissedDate + "T00:00:00Z"))
      ? input.lastReminderDismissedDate : null,
    remindersTime: typeof input.remindersTime === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(input.remindersTime)
      ? input.remindersTime : "18:00",
    preferredDirection: DIRECTIONS.includes(input.preferredDirection) ? input.preferredDirection : "he-ar",
    onboardingComplete: input.onboardingComplete === true
  };
}

/**
 * Compare a typed answer against the exact target. Uses a bounded LCS alignment
 * so missing/extra tokens are distinguished from substitutions; it never claims
 * grammatical correctness beyond this literal comparison.
 */
function classifyAnswerError(expected, actual) {
  const target = tokens(expected);
  const answer = tokens(actual);
  const maxTokens = 120;
  if (target.length > maxTokens || answer.length > maxTokens) {
    return { complete: false, accuracy: 0, errors: [{ type: "too_long", expected: "", actual: "" }], targetCount: target.length, answerCount: answer.length };
  }
  const rows = target.length + 1;
  const cols = answer.length + 1;
  const dp = Array.from({ length: rows }, () => new Uint16Array(cols));
  for (let i = target.length - 1; i >= 0; i -= 1) {
    for (let j = answer.length - 1; j >= 0; j -= 1) {
      dp[i][j] = target[i] === answer[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  if (target.length === answer.length && target.every((word, index) => word === answer[index])) {
    return { complete: true, accuracy: 100, errors: [], targetCount: target.length, answerCount: answer.length };
  }
  const errors = [];
  // Equal vocabulary in a different order is reported as a sequence error,
  // rather than misleadingly reporting every word as independently missing.
  const sortedTarget = [...target].sort().join("|");
  const sortedAnswer = [...answer].sort().join("|");
  if (target.length === answer.length && sortedTarget === sortedAnswer) {
    errors.push({ type: "order", expected: String(expected || ""), actual: String(actual || "") });
  } else {
    let i = 0, j = 0;
    const missing = [], extra = [];
    while (i < target.length || j < answer.length) {
      if (i < target.length && j < answer.length && target[i] === answer[j]) {
        i += 1; j += 1; continue;
      }
      if (i < target.length && j < answer.length && dp[i + 1][j] === dp[i][j + 1] && dp[i][j] === dp[i + 1][j + 1]) {
        missing.push(target[i]); extra.push(answer[j]); i += 1; j += 1; continue;
      }
      if (i < target.length && (j >= answer.length || dp[i + 1][j] >= dp[i][j + 1])) {
        missing.push(target[i]); i += 1;
      } else if (j < answer.length) {
        extra.push(answer[j]); j += 1;
      }
    }
    const paired = Math.min(missing.length, extra.length);
    for (let index = 0; index < paired; index += 1) {
      errors.push({ type: "substitution", expected: missing[index], actual: extra[index] });
    }
    for (let index = paired; index < missing.length; index += 1) errors.push({ type: "missing", expected: missing[index], actual: "" });
    for (let index = paired; index < extra.length; index += 1) errors.push({ type: "extra", expected: "", actual: extra[index] });
  }
  const accuracy = target.length ? Math.round(dp[0][0] / target.length * 100) : answer.length ? 0 : 100;
  return { complete: false, accuracy, errors, targetCount: target.length, answerCount: answer.length };
}

function directionsOfProgress(progress) {
  const entry = record(progress);
  return {
    attempts: Math.max(0, Number(entry.attempts) || 0),
    correct: Math.max(0, Math.min(Number(entry.attempts) || 0, Number(entry.correct) || 0)),
    heAr: record(entry.fsrs)["he-ar"] || null,
    arHe: record(entry.fsrs)["ar-he"] || null
  };
}
function cardDue(card) {
  const value = record(record(card).card).dueAt ?? record(card).dueAt;
  return isoMillis(value);
}

/**
 * Rank words by measured difficulty. Scores use observed accuracy, adaptive
 * failures/priority, overdue FSRS cards, and recency; unseen words are returned
 * separately at low priority instead of being mislabeled as weak.
 */
function rankWeakWords(words, progress, adaptiveState = null, _fsrsState = null, now = Date.now()) {
  const timestamp = isoMillis(now) ?? Date.now();
  const adaptive = record(adaptiveState);
  const adaptiveProgress = record(adaptive.progress);
  return pickUniqueWords(words).map(word => {
    const p = directionsOfProgress(record(progress)[word.id]);
    const attempts = p.attempts;
    const accuracy = attempts ? p.correct / attempts : 0;
    const adaptiveCard = record(adaptiveProgress[word.id]);
    const cards = [p.heAr, p.arHe].map(cardDue).filter(Number.isFinite);
    const dueAt = cards.length ? Math.min(...cards) : null;
    const overdueDays = dueAt !== null && dueAt < timestamp ? Math.min(365, (timestamp - dueAt) / DAY_MS) : 0;
    const failures = Math.max(0, Number(adaptiveCard.failures) || 0);
    const adaptivePriority = clamp(adaptiveCard.priority, 0, 100);
    const recency = Math.max(0, Number(adaptiveCard.lastSeenAt) || 0);
    const staleDays = recency > 0 ? Math.min(60, (timestamp - recency) / DAY_MS) : 30;
    const priorityScore = attempts === 0
      ? 5
      : (1 - accuracy) * 65 + Math.min(20, overdueDays * 2) + Math.min(12, failures * 2) +
        adaptivePriority * 0.15 + Math.min(10, staleDays * 0.15);
    return { ...word, attempts, correct: p.correct, accuracy: Math.round(accuracy * 100), dueAt,
      overdueDays: Math.round(overdueDays * 10) / 10, priorityScore: Math.round(priorityScore * 100) / 100,
      needsPractice: attempts > 0 && (accuracy < 0.75 || overdueDays > 0 || failures > 0) };
  }).filter(item => item.attempts > 0)
    .sort((a, b) => b.priorityScore - a.priorityScore || a.id.localeCompare(b.id));
}

/** Build confusion pairs only from saved wrong-answer substitutions. */
function findConfusableWords(words, mistakes, limit = 8) {
  const wordMap = new Map(pickUniqueWords(words).map(word => [word.id, word]));
  const counts = new Map();
  for (const mistake of Array.isArray(mistakes) ? mistakes.slice(-2000) : []) {
    const source = String(mistake?.wordId || "");
    const selected = String(mistake?.selectedWordId || "");
    if (!wordMap.has(source) || !wordMap.has(selected) || source === selected) continue;
    const key = source + "\u0000" + selected;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()].map(([key, count]) => {
    const [wordId, confusedWithId] = key.split("\u0000");
    const source = wordMap.get(wordId);
    const confused = wordMap.get(confusedWithId);
    return { wordId, confusedWithId, hebrew: source.he, meaningArabic: source.ar,
      confusedHebrew: confused.he, confusedMeaningArabic: confused.ar, count };
  }).sort((a, b) => b.count - a.count || a.wordId.localeCompare(b.wordId))
    .slice(0, Math.round(clamp(limit, 1, 50)));
}

function getDueCount(context, now) {
  if (Number.isFinite(Number(context.dueCount))) return Math.max(0, Number(context.dueCount));
  const progress = record(context.progress);
  const timestamp = isoMillis(now) ?? Date.now();
  let count = 0;
  for (const word of pickUniqueWords(context.words)) {
    const p = directionsOfProgress(progress[word.id]);
    const dueDates = [p.heAr, p.arHe].map(cardDue).filter(Number.isFinite);
    if (dueDates.some(date => date <= timestamp)) count += 1;
  }
  return count;
}
function buildStudyPlan(context, preferences, now = new Date().toISOString()) {
  const prefs = normalizeSmartPreferences(preferences);
  const words = pickUniqueWords(context.words);
  const weak = rankWeakWords(words, context.progress, context.adaptiveState, null, now);
  const due = getDueCount(context, now);
  const newCount = words.filter(word => directionsOfProgress(record(context.progress)[word.id]).attempts === 0).length;
  const missedIds = new Set((Array.isArray(context.mistakes) ? context.mistakes : []).map(item => item?.wordId).filter(Boolean));
  const missedCount = missedIds.size;
  const totalMinutes = prefs.dailyMinutes;
  const candidates = [
    { id: "due", title: "مراجعة الكلمات المستحقة", minutes: due ? Math.max(3, Math.round(totalMinutes * 0.3)) : 0, count: due, reason: "تثبيت ما حان موعد مراجعته" },
    { id: "weak", title: "تقوية الكلمات الضعيفة", minutes: weak.length ? Math.max(3, Math.round(totalMinutes * 0.3)) : 0, count: weak.length, reason: "تقليل الأخطاء المتكررة" },
    { id: "mistakes", title: "إعادة الكلمات التي أخطأت فيها", minutes: missedCount ? Math.max(2, Math.round(totalMinutes * 0.15)) : 0, count: missedCount, reason: "معالجة الأخطاء المسجلة قبل نسيانها" },
    { id: "new", title: "تعلم كلمات جديدة", minutes: newCount ? Math.max(2, Math.round(totalMinutes * 0.15)) : 0, count: newCount, reason: "توسيع المفردات تدريجيًا" },
    { id: "expression", title: "تدريب على التعبير", minutes: Math.max(1, Math.round(totalMinutes * 0.1)), count: 1, reason: "تطبيق المفردات في الكتابة" }
  ].filter(task => task.minutes > 0);
  if (!candidates.length) candidates.push({ id: "review", title: "جلسة تثبيت قصيرة", minutes: totalMinutes, count: words.length, reason: "حافظ على الاستمرارية" });
  // Allocate rounding drift to the final task and never exceed the learner's
  // declared daily budget.
  let remaining = totalMinutes;
  const tasks = candidates.map((task, index) => {
    const minutes = Math.max(1, Math.min(task.minutes, remaining - (candidates.length - index - 1)));
    remaining -= minutes;
    return { ...task, minutes };
  });
  return { date: String(now).slice(0, 10), totalMinutes, tasks, dueCount: due, weakCount: weak.length, newCount };
}
function recommendNextAction(context, plan) {
  const first = (plan?.tasks || []).find(task => task.id !== "expression") || plan?.tasks?.[0];
  if (!first) return { id: "start-diagnostic", title: "ابدأ باختبار تشخيصي قصير", reason: "لا توجد بيانات كافية بعد لبناء خطة شخصية.", action: "diagnostic" };
  const actionMap = { due: "practice-due", weak: "practice-weak", mistakes: "practice-mistakes", new: "practice-new", expression: "practice-expression", review: "practice-all" };
  return { id: first.id, title: first.title, reason: first.reason, action: actionMap[first.id] || "practice-all" };
}
function estimateReadiness(context) {
  const words = pickUniqueWords(context.words);
  const progress = record(context.progress);
  let attempts = 0, correct = 0, covered = 0;
  for (const word of words) {
    const p = directionsOfProgress(progress[word.id]);
    attempts += p.attempts; correct += p.correct;
    if (p.attempts > 0) covered += 1;
  }
  if (!words.length || attempts === 0) {
    return { value: null, confidence: "low", sampleSize: attempts, coverage: 0,
      accuracy: null, disclaimer: "لا توجد عينة كافية؛ هذا ليس تقديرًا لعلامة رسمية." };
  }
  const recent = (Array.isArray(context.sessions) ? context.sessions : []).slice(-8);
  const consistency = recent.length ? recent.filter(session => Number(session.total) > 0).length / Math.max(1, recent.length) : 0;
  const coverage = covered / words.length;
  const accuracy = correct / attempts;
  const value = Math.round((coverage * 30 + accuracy * 55 + consistency * 15) * 100) / 100;
  const confidence = attempts < 20 || covered < 5 ? "low" : attempts < 80 || covered < 20 ? "medium" : "high";
  return { value, confidence, sampleSize: attempts, coverage: Math.round(coverage * 100),
    accuracy: Math.round(accuracy * 100), consistency: Math.round(consistency * 100),
    disclaimer: "مؤشر تعلّم تقريبي مبني على بياناتك وعينة محدودة؛ لا يمثل تقديرًا رسميًا لعلامة ياعيلنت ولا ضمانًا لنتيجة الامتحان." };
}
function buildSkillHeatmap(context) {
  const groups = new Map();
  const adaptiveProgress = record(record(context.adaptiveState).progress);
  for (const word of pickUniqueWords(context.words)) {
    const key = String(word.stageId || "other");
    if (!groups.has(key)) groups.set(key, { stageId: key, stageTitle: word.stageTitle || key, directions: {} });
    const group = groups.get(key);
    const p = record(context.progress)[word.id] || {};
    const adaptiveCard = record(adaptiveProgress[word.id]);
    for (const direction of DIRECTIONS) {
      const key = direction === "he-ar" ? "heToAr" : "arToHe";
      const card = record(p)[key] || record(adaptiveCard)[key] || {};
      const attempts = Math.max(0, Number(card.attempts) || 0);
      const correct = Math.max(0, Math.min(attempts, Number(card.correct) || 0));
      const current = group.directions[direction] || { attempts: 0, correct: 0 };
      current.attempts += attempts; current.correct += correct;
      group.directions[direction] = current;
    }
  }
  return [...groups.values()].map(group => ({
    ...group,
    directions: Object.fromEntries(DIRECTIONS.map(direction => {
      const value = group.directions[direction] || { attempts: 0, correct: 0 };
      return [direction, { ...value, accuracy: value.attempts ? Math.round(value.correct / value.attempts * 100) : 0 }];
    })),
    accuracy: (() => {
      const directions = Object.values(group.directions);
      const attempts = directions.reduce((sum, item) => sum + item.attempts, 0);
      const correct = directions.reduce((sum, item) => sum + item.correct, 0);
      return attempts ? Math.round(correct / attempts * 100) : 0;
    })()
  })).sort((a, b) => a.stageTitle.localeCompare(b.stageTitle));
}
function buildWeeklyReport(context, now = new Date().toISOString()) {
  const timestamp = isoMillis(now) ?? Date.now();
  const windowStart = timestamp - 7 * DAY_MS;
  const events = Object.values(record(context.learningEvents)).filter(event => {
    const at = isoMillis(event?.at);
    return at !== null && at >= windowStart && at <= timestamp && event.kind !== "review-rating" &&
      typeof event.correct === "boolean";
  });
  const correct = events.filter(event => event.correct).length;
  const attempts = events.length;
  const studyDays = new Set(events.map(event => String(event.date || new Date(isoMillis(event.at)).toISOString().slice(0, 10)))).size;
  return { attempts, correct, incorrect: attempts - correct, accuracy: attempts ? Math.round(correct / attempts * 100) : 0,
    studyDays, topErrorWords: [...new Set(events.filter(event => !event.correct).map(event => event.wordId))].slice(0, 5),
    periodStart: new Date(windowStart).toISOString(), periodEnd: new Date(timestamp).toISOString() };
}
function seededShuffle(items, random = Math.random) {
  const result = items.slice();
  for (let index = result.length - 1; index > 0; index -= 1) {
    const choice = Math.floor(clamp(random(), 0, 0.999999) * (index + 1));
    [result[index], result[choice]] = [result[choice], result[index]];
  }
  return result;
}
function createDiagnosticQuiz(words, progress = {}, options = {}) {
  const pool = pickUniqueWords(words);
  const count = Math.round(clamp(options.count ?? 20, 1, 50));
  const byStage = new Map();
  pool.forEach(word => {
    const key = String(word.stageId || "other");
    if (!byStage.has(key)) byStage.set(key, []);
    byStage.get(key).push(word);
  });
  const selected = [];
  const stages = [...byStage.values()];
  let cursor = 0;
  while (selected.length < Math.min(count, pool.length) && stages.length) {
    const stage = stages[cursor % stages.length];
    const candidate = stage.shift();
    if (candidate) selected.push(candidate);
    if (!stage.length) stages.splice(cursor % stages.length, 1);
    else cursor += 1;
  }
  const randomized = seededShuffle(selected, options.random);
  return { questions: randomized.map(word => ({ wordId: word.id, direction: options.direction && DIRECTIONS.includes(options.direction) ? options.direction : (randomized.indexOf(word) % 2 ? "ar-he" : "he-ar") })),
    total: randomized.length, type: "diagnostic" };
}
function createDailyQuiz(context, options = {}) {
  const now = options.now ?? new Date().toISOString();
  const count = Math.round(clamp(options.count ?? 10, 1, 50));
  const weak = rankWeakWords(context.words, context.progress, context.adaptiveState, null, now);
  const unseen = pickUniqueWords(context.words).filter(word => directionsOfProgress(record(context.progress)[word.id]).attempts === 0);
  const missedIds = new Set((Array.isArray(context.mistakes) ? context.mistakes : []).slice(-200).map(item => item?.wordId).filter(Boolean));
  const recentlyMissed = pickUniqueWords(context.words).filter(word => missedIds.has(word.id));
  const ordered = [...weak, ...recentlyMissed, ...seededShuffle(unseen, options.random)];
  const unique = [...new Map(ordered.map(word => [word.id, word])).values()].slice(0, count);
  return { questions: unique.map((word, index) => ({ wordId: word.id, direction: index % 2 ? "ar-he" : "he-ar" })), total: unique.length, type: "daily" };
}
function createTimedChallenge(context, options = {}) {
  const daily = createDailyQuiz(context, { ...options, count: options.count ?? 10 });
  return { ...daily, type: "timed-retrieval", durationSeconds: 60, scoring: "accuracy-and-completion" };
}
function buildAccuracyFirstPractice(context, options = {}) {
  const daily = createDailyQuiz(context, { ...options, count: options.count ?? 10 });
  return { ...daily, type: "accuracy-first", timerSeconds: 0, feedbackTiming: "instant", allowPause: true };
}
function expressionSearchText(expression) {
  const paragraphs = Array.isArray(expression?.paragraphs) ? expression.paragraphs.join(" ") :
    Object.values(record(expression?.paragraphsById)).map(item => item.sourceText || "").join(" ");
  return [expression?.title, paragraphs].filter(Boolean).join(" ");
}
function searchLearningContent(query, context, limit = 20) {
  const needle = normalizeText(query);
  if (!needle) return [];
  const results = [];
  for (const word of pickUniqueWords(context.words)) {
    const haystack = normalizeText([word.he, word.ar, word.stageTitle, word.category].join(" "));
    if (haystack.includes(needle)) results.push({ id: word.id, type: "word", title: word.he, subtitle: word.ar, stageId: word.stageId || null });
  }
  for (const expression of Array.isArray(context.expressions) ? context.expressions : []) {
    if (normalizeText(expressionSearchText(expression)).includes(needle)) {
      results.push({ id: expression.id, type: "expression", title: expression.title || "تعبير محفوظ", subtitle: "مكتبة التعابير" });
    }
  }
  // Activities are searchable alongside vocabulary and expressions so the
  // global search can route directly to a relevant learning action.
  for (const command of buildCommandSuggestions(context)) {
    if (normalizeText(command.label).includes(needle)) {
      results.push({ id: command.id, type: "activity", title: command.label, subtitle: "نشاط تدريبي", action: command.action });
    }
  }
  return results.slice(0, Math.round(clamp(limit, 1, 100)));
}
function buildCommandSuggestions(context = {}) {
  const commands = [
    { id: "review-due", label: "مراجعة الكلمات المستحقة", action: "practice-due", shortcut: "R" },
    { id: "practice-weak", label: "تدريب الكلمات الضعيفة", action: "practice-weak", shortcut: "W" },
    { id: "practice-mistakes", label: "إعادة الكلمات التي أخطأت فيها", action: "practice-mistakes" },
    { id: "daily-quiz", label: "اختبار اليوم القصير", action: "daily-quiz" },
    { id: "diagnostic", label: "اختبار تشخيصي", action: "diagnostic" },
    { id: "open-library", label: "فتح مكتبة الكلمات", action: "open-library" },
    { id: "open-expressions", label: "فتح مكتبة التعابير", action: "open-expressions" },
    { id: "open-analytics", label: "عرض التحليلات", action: "open-analytics" },
    { id: "open-settings", label: "الإعدادات", action: "open-settings" }
  ];
  if (Number(context.dueCount) <= 0) return commands.filter(item => item.id !== "review-due");
  return commands;
}
function getResumeTarget(context = {}) {
  const target = record(context.lastLearningContext);
  const views = new Set(["dashboard", "stages", "stage", "studio", "library", "reading-lab", "review", "analytics", "expressions"]);
  if (views.has(target.view)) return { view: target.view, ...(typeof target.stageId === "string" ? { stageId: target.stageId } : {}) };
  const latest = (Array.isArray(context.sessions) ? context.sessions : []).slice(-1)[0];
  if (latest?.settings?.stageId) return { view: "stage", stageId: latest.settings.stageId };
  return null;
}
function getReminderState(context, preferences, now = new Date().toISOString()) {
  const prefs = normalizeSmartPreferences(preferences);
  const dueCount = getDueCount(context, now);
  const daily = record(context.daily);
  const date = new Date(now);
  const today = Number.isFinite(date.getTime())
    ? date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0")
    : String(now).slice(0, 10);
  const completed = String(daily.lastDate || "") === today ? Math.max(0, Number(daily.completed) || 0) : 0;
  const dismissedToday = prefs.reminderFrequency === "daily" && prefs.lastReminderDismissedDate === today;
  const remainingGoal = Math.max(0, prefs.dailyGoal - completed);
  const hasReminder = dueCount > 0 || remainingGoal > 0;
  return {
    visible: prefs.remindersEnabled && hasReminder && !dismissedToday,
    dueCount,
    remainingGoal,
    frequency: prefs.reminderFrequency,
    message: dueCount > 0 ? "لديك مراجعات مستحقة" : remainingGoal > 0 ? "أكمل جزءًا من هدفك اليومي" : ""
  };
}
function suggestDailyGoal(context, currentGoal = 10) {
  const recent = (Array.isArray(context.sessions) ? context.sessions : []).slice(-7)
    .map(item => Math.max(0, Number(item.total) || 0)).filter(value => value > 0);
  if (!recent.length) return { goal: Math.round(clamp(currentGoal, 1, 100)), reason: "ابدأ بهدف صغير ثم عدّله بعد توفر بيانات الدراسة." };
  const average = recent.reduce((sum, value) => sum + value, 0) / recent.length;
  return { goal: Math.round(clamp(Math.round(average * 0.8), 5, 100)), reason: "اقتراح مبني على متوسط أحجام جلساتك الأخيرة." };
}
/**
 * Deterministic provider fallback. It uses only vocabulary and text already
 * present in Mila. A missing dictionary example returns null rather than
 * fabricating one; comparison feedback describes literal token differences
 * and deliberately avoids claims about grammar or official exam scoring.
 */
function createLocalAIResult(task, input, context = {}) {
  const words = pickUniqueWords(context.words);
  const normalize = value => normalizeText(value);
  const match = words.find(word => normalize(word.he) === normalize(input?.wordHebrew));
  const knownExamples = word => (Array.isArray(word?.examples) ? word.examples : [])
    .filter(item => item && typeof (item.hebrew || item.he) === "string" && typeof (item.arabic || item.ar) === "string")
    .slice(0, 4)
    .map(item => ({ hebrew: item.hebrew || item.he, arabic: item.arabic || item.ar }));
  if (task === "study_coach") {
    const weak = Array.isArray(input?.weakWords) ? input.weakWords.filter(item =>
      item && typeof item.he === "string" && typeof item.ar === "string"
    ).slice(0, 5) : [];
    const dueCount = Math.max(0, Math.min(5000, Number(input?.dueCount) || 0));
    const firstWeak = weak[0] || null;
    if (dueCount > 0) {
      return {
        answerArabic: "لا أستطيع تحليل السؤال التفصيلي دون Gemini، لكن بياناتك تُظهر مراجعات مستحقة؛ ابدأ بها كخطوة قصيرة قبل إضافة كلمات جديدة. لديك " + dueCount + " مراجعة حان وقتها.",
        steps: ["ابدأ بخمس كلمات فقط.", "حاول استرجاع المعنى قبل كشفه.", "أعد الكلمات التي أخطأت فيها دون مؤقت."],
        suggestedAction: "practice_due", suggestedWordHebrew: "", confidence: "high"
      };
    }
    if (firstWeak) {
      return {
        answerArabic: "لا أستطيع تحليل السؤال التفصيلي دون Gemini، لكن بياناتك تُظهر كلمة تحتاج إلى تقوية. لنبدأ بها بدل مراجعة كل شيء دفعة واحدة: " + firstWeak.he + " — " + firstWeak.ar + ".",
        steps: ["راجع معنى الكلمة وسياقها.", "اختبر نفسك دون مؤقت.", "أعدها لاحقًا حتى يصبح استرجاعها أسهل."],
        suggestedAction: "practice_weak", suggestedWordHebrew: firstWeak.he, confidence: "medium"
      };
    }
    return {
      answerArabic: "لا أستطيع تحليل السؤال التفصيلي دون Gemini. ووفق بيانات التعلم المتاحة، لا تظهر مراجعات مستحقة أو كلمات ضعيفة محددة؛ يمكنك بدء مقطع قصير في مختبر النصوص.",
      steps: ["اختر فقرة عبرية قصيرة.", "استخرج كلمتين أو ثلاثًا تحتاج إلى تعلم.", "أضف معانيها بعد التأكد من السياق."],
      suggestedAction: input?.area === "reading-lab" ? "open_library" : "open_reading_lab",
      suggestedWordHebrew: "", confidence: "low"
    };
  }
  if (task === "review_essay") return null;
  if (task === "explain_word") {
    if (!match) return null;
    return {
      meaningArabic: match.ar,
      nuanceArabic: "هذا هو المعنى المسجّل في قاموس مילה. قد يتغير الاستخدام الدقيق بحسب سياق الجملة؛ لا تتوفر هنا إضافة دلالية موثقة.",
      examples: knownExamples(match)
    };
  }
  if (task === "context_examples") {
    if (!match) return null;
    const examples = knownExamples(match);
    return examples.length ? { examples } : null;
  }
  if (task === "diagnose_answer" || task === "review_paragraph") {
    const target = task === "diagnose_answer" ? input?.targetHebrew : input?.targetText;
    const answer = task === "diagnose_answer" ? input?.learnerAnswer : input?.learnerText;
    if (typeof target !== "string" || typeof answer !== "string" || !target.trim()) return null;
    const compared = classifyAnswerError(target, answer);
    const reasons = {
      missing: "كلمة موجودة في النص المستهدف ولم تظهر في إجابتك.",
      extra: "توجد كلمة في إجابتك لا تظهر في النص المستهدف.",
      substitution: "استخدمت كلمة مختلفة عن الكلمة الموجودة في النص المستهدف.",
      order: "الكلمات موجودة، لكن ترتيبها مختلف.",
      too_long: "النص أطول من الحد المدعوم للمقارنة المحلية."
    };
    const corrections = compared.errors.map(item => ({
      ...(item.expected ? { original: item.expected } : {}),
      suggestion: item.expected || item.actual || "",
      reasonArabic: reasons[item.type] || "اختلاف حرفي بين النصين."
    }));
    if (task === "diagnose_answer") {
      return {
        summaryArabic: compared.complete ? "تطابق النصان بعد تجاهل التشكيل وعلامات الترقيم." :
          "هذه مقارنة حرفية محلية فقط؛ لا تحكم على القواعد أو جودة الأسلوب.",
        correctedText: target,
        errors: compared.errors.map(item => ({
          type: ["missing", "extra", "substitution", "order"].includes(item.type) ? item.type : "spelling",
          original: item.expected || item.actual || "",
          suggestion: item.expected || "",
          explanationArabic: reasons[item.type] || "اختلاف حرفي بين النصين."
        }))
      };
    }
    return {
      correctedText: target,
      feedbackArabic: compared.complete ? "تطابق النصان حرفيًا بعد تجاهل التشكيل والترقيم." :
        "المراجعة المحلية رصدت اختلافات حرفية فقط، ولا تستطيع الحكم على القواعد أو ملاءمة الأسلوب.",
      corrections: corrections.map(item => ({
        original: item.original || "",
        suggestion: item.suggestion,
        reasonArabic: item.reasonArabic
      }))
    };
  }
  if (task === "generate_drill") {
    const requested = Array.isArray(input?.words) ? new Set(input.words.map(normalize)) : null;
    const pool = words.filter(word => !requested || requested.has(normalize(word.he)) || requested.has(normalize(word.ar)));
    const selected = (pool.length ? pool : words).slice(0, 5);
    if (!selected.length) return null;
    return { items: selected.map(word => ({
      question: "ما معنى الكلمة العبرية: " + word.he,
      answer: word.ar,
      explanationArabic: "إجابة من قاموس مילה المحلي، دون توليد معنى جديد."
    })) };
  }
  return null;
}

function getContextualHelp(area) {
  const help = {
    dashboard: "ابدأ من الإجراء المقترح؛ فهو يرتّب المراجعة والكلمات الضعيفة قبل الانتقال إلى الجديد.",
    review: "قيّم سهولة الاسترجاع بصدق؛ لا ترفع الكلمة إلى متقنة لمجرد تخمين الإجابة.",
    studio: "يمكنك تعديل اتجاه السؤال وعدد الأسئلة والوقت قبل بدء الجلسة.",
    expressions: "احفظ الفقرات منفصلة ثم استخدم الحفظ الجزئي أو المراجعة المتباعدة."
  };
  return help[area] || "يمكنك استخدام البحث السريع أو لوحة الأوامر للوصول إلى الأداة المناسبة.";
}

export {
  LEVELS, DIRECTIONS, normalizeSmartPreferences, classifyAnswerError, rankWeakWords,
  findConfusableWords, buildStudyPlan, recommendNextAction, estimateReadiness,
  buildSkillHeatmap, buildWeeklyReport, createDiagnosticQuiz, createDailyQuiz,
  createTimedChallenge, buildAccuracyFirstPractice, searchLearningContent,
  buildCommandSuggestions, getResumeTarget, getReminderState, suggestDailyGoal,
  getContextualHelp, createLocalAIResult
};
