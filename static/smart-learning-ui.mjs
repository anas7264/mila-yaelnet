/**
 * Mila smart-learning dashboard UI.
 *
 * Responsibility: render the learner-guidance panel, onboarding preferences,
 * local search, command palette, and optional Gemini study helpers.
 * Dependencies are injected: pure smart-learning engine, AI client, learner
 * snapshot, persistence callback, and the existing app's navigation/session
 * callbacks. No learning state is mutated here and AI responses stay transient.
 */
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));
const readValue = (root, key) => {
  const item = root?.querySelector?.('[data-smart-input="' + key + '"]');
  return typeof item?.value === "string" ? item.value : "";
};
const readChecked = (root, key) => root?.querySelector?.('[data-smart-input="' + key + '"]')?.checked === true;
const safeNumber = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;

function createSmartLearningUI(options = {}) {
  const engine = options.engine || null;
  if (!engine) throw new TypeError("Smart-learning engine is required.");
  const getContext = typeof options.getContext === "function" ? options.getContext : () => ({});
  const aiClient = options.aiClient || null;
  const localFallback = typeof options.localFallback === "function"
    ? options.localFallback
    : (task, input) => engine.createLocalAIResult(task, input, getContext());
  const root = options.root || (typeof document !== "undefined" ? document : null);
  const state = {
    preferences: engine.normalizeSmartPreferences(options.getPreferences?.()),
    searchQuery: "",
    searchResults: [],
    aiResult: null,
    aiBusy: false,
    paletteOpen: false,
    paletteQuery: "",
    initialized: false,
    reminderDismissed: false
  };

  function context() {
    try { return getContext() || {}; } catch { return {}; }
  }
  function refreshPreferences() {
    try { state.preferences = engine.normalizeSmartPreferences(options.getPreferences?.(), state.preferences); }
    catch { state.preferences = engine.normalizeSmartPreferences(state.preferences); }
    return state.preferences;
  }
  function renderPlan(plan) {
    return (plan?.tasks || []).map(task =>
      '<li class="smart-plan-task"><div><strong>' + escapeHTML(task.title) +
      '</strong><small>' + escapeHTML(task.reason) + '</small></div><span>' +
      escapeHTML(task.minutes) + ' د</span></li>'
    ).join("");
  }
  function renderWeakList(items) {
    if (!items.length) return '<p class="smart-muted">لا توجد بيانات كافية لتحديد كلمات ضعيفة بعد.</p>';
    return items.slice(0, 4).map(item =>
      '<li><span dir="auto"><strong>' + escapeHTML(item.he) + '</strong><small>' +
      escapeHTML(item.ar) + '</small></span><span class="smart-weak-score">' +
      escapeHTML(item.accuracy) + '%</span></li>'
    ).join("");
  }
  function renderConfusions(items) {
    if (!items.length) return '<p class="smart-muted">ستظهر الكلمات المتشابهة بعد تسجيل أخطاء اختيار فعلية.</p>';
    return items.slice(0, 4).map(item =>
      '<li><span dir="auto"><strong>' + escapeHTML(item.hebrew) + '</strong><small>' +
      escapeHTML(item.meaningArabic) + '</small></span><span class="smart-confusion-arrow">↔</span><span dir="auto"><strong>' +
      escapeHTML(item.confusedHebrew) + '</strong><small>' + escapeHTML(item.confusedMeaningArabic) +
      '</small></span><small class="smart-confusion-count">' + escapeHTML(item.count) + ' مرات</small></li>'
    ).join("");
  }
  function renderHeatmap(items) {
    if (!items.length) return '<p class="smart-muted">ستظهر الخريطة بعد تسجيل محاولات في المراحل التعليمية.</p>';
    return items.map(item =>
      '<div class="smart-heat-row"><span>' + escapeHTML(item.stageTitle) +
      '</span><div class="smart-heat-directions"><small>عبري ← عربي ' +
      escapeHTML(item.directions["he-ar"].accuracy) + '%</small><small>عربي ← عبري ' +
      escapeHTML(item.directions["ar-he"].accuracy) + '%</small></div><strong>' +
      escapeHTML(item.accuracy) + '%</strong></div>'
    ).join("");
  }
  function renderReport(report) {
    return '<div class="smart-report-grid"><div><strong>' + escapeHTML(report.attempts) +
      '</strong><small>محاولة</small></div><div><strong>' + escapeHTML(report.accuracy) +
      '%</strong><small>دقة</small></div><div><strong>' + escapeHTML(report.studyDays) +
      '</strong><small>أيام دراسة</small></div></div>';
  }
  function renderSearchResults(items = state.searchResults) {
    if (!items.length) return state.searchQuery
      ? '<p class="smart-muted">لم نعثر على نتيجة مطابقة.</p>'
      : '<p class="smart-muted">اكتب كلمة عبرية أو معنى عربيًا للبحث في قاموسك.</p>';
    return items.map(item => {
      if (item.type === "expression") {
        return '<article class="smart-search-item"><div><strong>' + escapeHTML(item.title) +
          '</strong><small>' + escapeHTML(item.subtitle) + '</small></div><button type="button" data-action="smart-open-expression" data-expression-id="' +
          escapeHTML(item.id) + '">فتح</button></article>';
      }
      if (item.type === "activity") {
        return '<article class="smart-search-item"><div><strong>' + escapeHTML(item.title) +
          '</strong><small>' + escapeHTML(item.subtitle) + '</small></div><button type="button" data-action="smart-command-run" data-command="' +
          escapeHTML(item.action) + '">ابدأ</button></article>';
      }
      return '<article class="smart-search-item"><div dir="auto"><strong>' + escapeHTML(item.title) +
        '</strong><small>' + escapeHTML(item.subtitle) + '</small></div><div class="smart-search-actions">' +
        '<button type="button" data-action="smart-ai-explain" data-word-id="' + escapeHTML(item.id) +
        '">شرح</button><button type="button" data-action="smart-ai-examples" data-word-id="' +
        escapeHTML(item.id) + '">أمثلة</button></div></article>';
    }).join("");
  }
  function renderAIResult(result = state.aiResult) {
    if (state.aiBusy) return '<p role="status" class="smart-ai-loading">جارٍ تجهيز المساعدة التعليمية…</p>';
    if (!result) return '<p class="smart-muted">تظهر هنا الشروحات والتصحيحات التي تطلبها. لا تُغيّر النتائج تقدمك تلقائيًا.</p>';
    if (!result.ok) return '<p role="status" class="smart-muted">هذه المساعدة غير متاحة الآن. يمكنك متابعة التدريب المحلي.</p>';
    const source = result.source === "gemini" ? "Gemini" : "المحرك المحلي";
    const data = result.data || {};
    let body = "";
    if (Array.isArray(data.examples)) {
      body = data.examples.map(item => '<p dir="auto"><strong>' + escapeHTML(item.hebrew) +
        '</strong><small>' + escapeHTML(item.arabic) + '</small></p>').join("");
    } else if (Array.isArray(data.items)) {
      body = data.items.map(item => '<article><strong>' + escapeHTML(item.question) +
        '</strong><p dir="auto">' + escapeHTML(item.answer) + '</p><small>' +
        escapeHTML(item.explanationArabic) + '</small></article>').join("");
    } else if (Array.isArray(data.errors) || Array.isArray(data.corrections)) {
      const errors = data.errors || data.corrections || [];
      body = '<p>' + escapeHTML(data.summaryArabic || data.feedbackArabic || "") + '</p>' +
        errors.map(item => '<p><strong>' + escapeHTML(item.original || item.expected || item.type || "ملاحظة") +
        '</strong> ← ' + escapeHTML(item.suggestion || "") + '<small>' +
        escapeHTML(item.explanationArabic || item.reasonArabic || "") + '</small></p>').join("");
      if (data.correctedText) body += '<blockquote dir="auto">' + escapeHTML(data.correctedText) + '</blockquote>';
    } else {
      body = '<p><strong>' + escapeHTML(data.meaningArabic || "") + '</strong></p><p>' +
        escapeHTML(data.nuanceArabic || "") + '</p>';
    }
    return '<div class="smart-ai-result"><span class="smart-source-label">المصدر: ' + source + '</span>' + body +
      (result.fallbackReason ? '<small class="smart-muted">استخدمنا الحل المحلي بدل Gemini (' +
        escapeHTML(result.fallbackReason) + ').</small>' : "") + '</div>';
  }

  function renderDashboardPanel() {
    refreshPreferences();
    const ctx = context();
    const prefs = state.preferences;
    const now = options.now?.() || new Date().toISOString();
    const plan = engine.buildStudyPlan(ctx, prefs, now);
    const recommendation = engine.recommendNextAction(ctx, plan);
    const weak = engine.rankWeakWords(ctx.words, ctx.progress, ctx.adaptiveState, null, now);
    const confusions = engine.findConfusableWords(ctx.words, ctx.mistakes);
    const heatmap = engine.buildSkillHeatmap(ctx);
    const readiness = engine.estimateReadiness(ctx);
    const readinessConfidence = ({ low: "منخفضة", medium: "متوسطة", high: "مرتفعة" })[readiness.confidence] || "غير محددة";
    const report = engine.buildWeeklyReport(ctx, now);
    const reminder = engine.getReminderState(ctx, prefs, now);
    const goalSuggestion = engine.suggestDailyGoal(ctx, prefs.dailyGoal);
    const resume = engine.getResumeTarget(ctx);
    const help = engine.getContextualHelp(ctx.activeArea || "dashboard");
    return '<section class="smart-learning-panel" dir="rtl" aria-labelledby="smart-learning-title">' +
      '<header class="smart-panel-head"><div><p class="smart-eyebrow">تعلم موجه بالبيانات</p><h2 id="smart-learning-title">مسار تعلمك الذكي</h2>' +
      '<p>Gemini عند توفره، ومحرك Mila المحلي بديل دائم عند انقطاع الخدمة.</p></div><div class="smart-panel-head-actions">' +
      '<button type="button" class="button button-secondary button-small" data-action="smart-open-palette">لوحة الأوامر · Ctrl K</button>' +
      (resume ? '<button type="button" class="button button-quiet button-small" data-action="smart-resume">متابعة آخر دراسة</button>' : "") +
      '</div></header>' +
      '<details class="smart-onboarding"' + (prefs.onboardingComplete ? "" : " open") + '><summary>' + (prefs.onboardingComplete ? "تعديل خطة التعلم" : "إعداد خطة تعلمك الشخصية") + '</summary><p>اختر مستوى تقريبيًا والوقت الذي تستطيع تخصيصه يوميًا.</p>' +
        '<div class="smart-onboarding-grid"><label>المستوى<select class="control" data-smart-input="level"><option value="beginner"' + (prefs.level === "beginner" ? " selected" : "") + '>مبتدئ</option><option value="intermediate"' + (prefs.level === "intermediate" ? " selected" : "") + '>متوسط</option><option value="advanced"' + (prefs.level === "advanced" ? " selected" : "") + '>متقدم</option></select></label>' +
        '<label>دقائق الدراسة يوميًا<input class="control" type="number" min="5" max="120" value="' + escapeHTML(prefs.dailyMinutes) + '" data-smart-input="daily-minutes"></label>' +
        '<label>هدف الكلمات يوميًا<input class="control" type="number" min="1" max="100" value="' + escapeHTML(prefs.dailyGoal) + '" data-smart-input="daily-goal"></label>' +
        '<label>اتجاه التدريب<select class="control" data-smart-input="preferred-direction"><option value="he-ar"' + (prefs.preferredDirection === "he-ar" ? " selected" : "") + '>عبري ← عربي</option><option value="ar-he"' + (prefs.preferredDirection === "ar-he" ? " selected" : "") + '>عربي ← عبري</option></select></label>' +
        '<label>موعد الامتحان (اختياري)<input class="control" type="date" value="' + escapeHTML(prefs.targetDate || "") + '" data-smart-input="target-date"></label></div>' +
        '<label class="smart-reminder-toggle"><input type="checkbox" data-smart-input="reminders-enabled" ' + (prefs.remindersEnabled ? "checked" : "") + '> تنبيه داخل الموقع عند وجود مراجعات مستحقة أو هدف غير مكتمل</label>' +
        '<label>تكرار التنبيه<select class="control" data-smart-input="reminder-frequency"><option value="daily"' + (prefs.reminderFrequency === "daily" ? " selected" : "") + '>مرة واحدة يوميًا (يمكن إخفاؤه لبقية اليوم)</option><option value="each_visit"' + (prefs.reminderFrequency === "each_visit" ? " selected" : "") + '>في كل زيارة للموقع</option></select></label>' +
        '<button type="button" class="button button-primary button-small" data-action="smart-save-profile">حفظ الخطة</button></details>' +
      '<div class="smart-next-action"><div><span class="smart-eyebrow">أفضل خطوة تالية</span><h3>' + escapeHTML(recommendation.title) +
      '</h3><p>' + escapeHTML(recommendation.reason) + '</p></div><button type="button" class="button button-primary" data-action="smart-next-action" data-next="' +
      escapeHTML(recommendation.action) + '">ابدأ الآن</button></div>' +
      '<div class="smart-metrics-grid"><article><small>الاستعداد التعليمي</small><strong>' +
      (readiness.value === null ? "غير كافٍ" : escapeHTML(readiness.value) + "%") +
      '</strong><span>ثقة ' + readinessConfidence + ' · عينة ' + escapeHTML(readiness.sampleSize) + '</span>' +
      '<small class="smart-readiness-sources">المصادر: تغطية ' + escapeHTML(readiness.coverage ?? 0) + '% · دقة ' +
      escapeHTML(readiness.accuracy ?? 0) + '% · انتظام ' + escapeHTML(readiness.consistency ?? 0) + '%</small></article>' +
      '<article><small>الكلمات الضعيفة</small><strong>' + weak.length + '</strong><span>حسب المحاولات والأخطاء</span></article>' +
      '<article><small>المراجعات المستحقة</small><strong>' + escapeHTML(plan.dueCount) + '</strong><span>وفق مواعيد المراجعة</span></article>' +
      '<article><small>هدف اليوم</small><strong>' + escapeHTML(prefs.dailyGoal) + '</strong><span>كلمة جديدة أو مراجعة</span></article></div>' +
      '<p class="smart-disclaimer">' + escapeHTML(readiness.disclaimer) + '</p>' +
      '<div class="smart-practice-actions"><button type="button" data-action="smart-practice-due">مستحق للمراجعة</button><button type="button" data-action="smart-practice-weak">الكلمات الضعيفة</button><button type="button" data-action="smart-practice-new">كلمات جديدة</button><button type="button" data-action="smart-practice-mistakes">إعادة الأخطاء</button><button type="button" data-action="smart-daily-quiz">اختبار اليوم</button><button type="button" data-action="smart-diagnostic">اختبار تشخيصي</button><button type="button" data-action="smart-timed-challenge">تحدي 60 ثانية</button><button type="button" data-action="smart-exam-simulation">محاكاة اختبار مفردات · 15 دقيقة</button><button type="button" data-action="smart-accuracy-first">إعادة ذكية دون مؤقت</button></div>' +
      '<div class="smart-two-column"><section class="smart-subpanel"><h3>خطة اليوم · ' + prefs.dailyMinutes + ' دقيقة</h3><ol class="smart-plan-list">' + renderPlan(plan) + '</ol></section>' +
      '<section class="smart-subpanel"><h3>الكلمات التي تحتاج إلى تقوية</h3><ul class="smart-weak-list">' + renderWeakList(weak) + '</ul></section></div>' +
      '<div class="smart-two-column"><section class="smart-subpanel"><h3>كلمات تختلط عليك</h3><ul class="smart-confusion-list">' + renderConfusions(confusions) + '</ul></section>' +
      '<section class="smart-subpanel"><h3>خريطة الإتقان</h3><div class="smart-heatmap">' + renderHeatmap(heatmap) + '</div></section></div>' +
      '<section class="smart-subpanel"><div class="smart-subpanel-heading"><h3>تقرير الأسبوع · آخر 7 أيام</h3><span>' + report.attempts + ' محاولة</span></div>' + renderReport(report) + '</section>' +
      '<section class="smart-subpanel"><h3>ابحث في مفرداتك</h3><label class="smart-search-field"><span class="sr-only">ابحث عن كلمة عبرية أو معناها العربي</span><input class="control" type="search" autocomplete="off" placeholder="اكتب كلمة عبرية أو معنى عربيًا…" value="' +
      escapeHTML(state.searchQuery) + '" data-smart-input="search"></label><div id="smart-search-results" class="smart-search-results">' + renderSearchResults() + '</div></section>' +
      '<section class="smart-subpanel"><h3>مساعد اللغة</h3><p>اختر كلمة من نتائج البحث لشرحها أو إنشاء أمثلة. ويمكنك أيضًا فحص إجابة أو فقرة.</p>' +
      '<p class="smart-privacy-note">تنبيه خصوصية: عند اختيار مساعدة Gemini، يُرسل النص الذي أدخلته إلى Google Gemini API لمعالجته. لا ترسل معلومات شخصية أو حساسة. المحرك المحلي لا يرسل هذه النصوص إلى Google.</p>' +
      '<div class="smart-ai-forms"><label>الكلمة العبرية<input class="control" data-smart-input="ai-word" placeholder="مثال: השפעה"></label><button type="button" class="button button-secondary button-small" data-action="smart-ai-explain-current">اشرح الكلمة</button><button type="button" class="button button-secondary button-small" data-action="smart-ai-examples-current">أنشئ أمثلة</button>' +
      '<label>النص المستهدف<textarea class="control" rows="2" data-smart-input="target-text" placeholder="اكتب النص العبري المطلوب"></textarea></label><label>إجابتك<textarea class="control" rows="2" data-smart-input="learner-text" placeholder="اكتب إجابتك هنا"></textarea></label><button type="button" class="button button-secondary button-small" data-action="smart-ai-diagnose">حلّل إجابتي</button><button type="button" class="button button-secondary button-small" data-action="smart-ai-review">راجع الفقرة</button>' +
      '<label>موضوع تدريب إضافي<input class="control" data-smart-input="drill-focus" placeholder="مثال: كلمات عن التعليم والمجتمع"></label><button type="button" class="button button-secondary button-small" data-action="smart-ai-drill">أنشئ تدريبًا موجّهًا</button></div>' +
      '<div id="smart-ai-output" class="smart-ai-output" aria-live="polite">' + renderAIResult() + '</div></section>' +
      '<div class="smart-footer-actions"><button type="button" class="button button-quiet button-small" data-action="smart-goal-suggestion">اقترح هدفًا يوميًا</button>' +
      (reminder.visible && !state.reminderDismissed
        ? '<div class="smart-reminder-banner" role="status"><span>' + escapeHTML(reminder.message) + (reminder.dueCount ? ' · ' + reminder.dueCount + ' مراجعة' : '') + '</span><button type="button" class="button button-quiet button-small" data-action="smart-dismiss-reminder">إخفاء</button></div>'
        : '<span class="smart-reminder-empty">لا توجد تنبيهات دراسية حاليًا</span>') + '</div>' +
      '<details class="smart-help"><summary>كيف أستخدم هذا المسار؟</summary><p>' + escapeHTML(help) +
      '</p><p>المراجعة المحلية والاختبارات تعمل دون Gemini. الشرح والتوليد الذكي يعرضان مصدر النتيجة، ولا يغيران تقدمك أو مواعيد المراجعة.</p></details>' +
      '</section>';
  }

  function showSearchResults() {
    const target = root?.querySelector?.("#smart-search-results");
    if (target) target.innerHTML = renderSearchResults();
  }
  function showAIResult() {
    const target = root?.querySelector?.("#smart-ai-output");
    if (target) target.innerHTML = renderAIResult();
  }
  function getWord(wordId) {
    return (context().words || []).find(word => word.id === wordId) || null;
  }
  async function runAI(task, input) {
    state.aiBusy = true;
    state.aiResult = null;
    showAIResult();
    let result;
    try {
      result = aiClient ? await aiClient.run(task, input) : null;
      if (!result) {
        const data = await localFallback(task, input, "ai_client_unavailable");
        result = data ? { ok: true, source: "local", data, fallbackReason: "ai_client_unavailable" }
          : { ok: false, source: "local", error: "local_fallback_unavailable" };
      }
    } catch {
      result = { ok: false, source: "local", error: "ai_request_failed" };
    }
    state.aiBusy = false;
    state.aiResult = result;
    showAIResult();
    return result;
  }
  function savePreferences(next) {
    state.preferences = engine.normalizeSmartPreferences(next, state.preferences);
    state.reminderDismissed = false;
    const saved = options.onSavePreferences ? options.onSavePreferences(state.preferences) : false;
    if (saved === false) return { ok: false, error: "save_failed" };
    // Refresh the reminder in place: the dashboard is not re-rendered after a
    // settings save, so otherwise enabling reminders would appear to do nothing
    // until the learner navigates away and returns.
    refreshReminderDisplay();
    options.onToast?.("تم حفظ خطة التعلم الشخصية.");
    return { ok: true, preferences: state.preferences };
  }
  function refreshReminderDisplay() {
    const container = root?.querySelector?.(".smart-footer-actions");
    const current = container?.querySelector?.(".smart-reminder-banner, .smart-reminder-empty");
    if (!current) return;
    const reminder = engine.getReminderState(context(), state.preferences, options.now?.() || new Date().toISOString());
    const visible = reminder.visible && !state.reminderDismissed;
    current.outerHTML = visible
      ? '<div class="smart-reminder-banner" role="status"><span>' + escapeHTML(reminder.message) +
        (reminder.dueCount ? ' · ' + reminder.dueCount + ' مراجعة' : '') +
        '</span><button type="button" class="button button-quiet button-small" data-action="smart-dismiss-reminder">إخفاء</button></div>'
      : '<span class="smart-reminder-empty">لا توجد تنبيهات دراسية حاليًا</span>';
  }
  function dispatchPractice(kind) {
    const contextSnapshot = context();
    const now = options.now?.() || new Date().toISOString();
    const config = {
      source: "all",
      count: "all",
      mode: state.preferences.preferredDirection === "ar-he" ? "ar-he" : "he-ar"
    };
    if (kind === "due") config.source = "due";
    if (kind === "weak") config.source = "weak";
    if (kind === "new") config.source = "new";
    if (kind === "mistakes") config.source = "mistakes";

    // Use the tested local selectors instead of asking the generic session
    // builder to shuffle the entire catalogue for every smart quiz.
    if (kind === "daily" || kind === "timed" || kind === "accuracy") {
      const quiz = kind === "accuracy"
        ? engine.buildAccuracyFirstPractice(contextSnapshot, { count: 10, now })
        : kind === "timed"
          ? engine.createTimedChallenge(contextSnapshot, { count: 10, now })
          : engine.createDailyQuiz(contextSnapshot, { count: 10, now });
      config.targetWordIds = quiz.questions.map(question => question.wordId);
      config.count = config.targetWordIds.length;
      if (kind === "timed") config.timerSeconds = quiz.durationSeconds;
      if (kind === "accuracy") {
        config.timerSeconds = quiz.timerSeconds;
      }
    }
    if (kind === "diagnostic" || kind === "exam") {
      const quiz = engine.createDiagnosticQuiz(contextSnapshot.words, contextSnapshot.progress, {
        count: kind === "exam" ? 30 : 20
      });
      config.targetWordIds = quiz.questions.map(question => question.wordId);
      config.count = config.targetWordIds.length;
      if (kind === "exam") config.timerSeconds = 900;
    }
    if (typeof options.onStartSession === "function") {
      return options.onStartSession(config);
    }
    if (typeof options.onDispatch === "function") {
      return options.onDispatch("practice-source", {
        source: config.source, count: config.count, timerSeconds: config.timerSeconds,
        targetWordIds: config.targetWordIds, mode: config.mode
      });
    }
    return false;
  }
  async function handleAction(action, target = { dataset: {} }) {
    const dataset = target?.dataset || {};
    if (action === "smart-save-profile") {
      const next = {
        ...state.preferences,
        level: readValue(root, "level"),
        dailyMinutes: safeNumber(readValue(root, "daily-minutes"), state.preferences.dailyMinutes),
        dailyGoal: safeNumber(readValue(root, "daily-goal"), state.preferences.dailyGoal),
        targetDate: readValue(root, "target-date") || null,
        preferredDirection: readValue(root, "preferred-direction"),
        remindersEnabled: readChecked(root, "reminders-enabled"),
        reminderFrequency: readValue(root, "reminder-frequency"),
        onboardingComplete: true
      };
      return savePreferences(next);
    }
    if (action === "smart-practice-due") return dispatchPractice("due");
    if (action === "smart-practice-weak") return dispatchPractice("weak");
    if (action === "smart-practice-new") return dispatchPractice("new");
    if (action === "smart-practice-mistakes") return dispatchPractice("mistakes");
    if (action === "smart-daily-quiz") return dispatchPractice("daily");
    if (action === "smart-diagnostic") return dispatchPractice("diagnostic");
    if (action === "smart-timed-challenge") return dispatchPractice("timed");
    if (action === "smart-exam-simulation") return dispatchPractice("exam");
    if (action === "smart-accuracy-first") return dispatchPractice("accuracy");
    if (action === "smart-next-action") {
      const actionMap = {
        "practice-due": "due", "practice-weak": "weak", "practice-new": "new",
        "practice-expression": "expression", "practice-all": "all", diagnostic: "diagnostic"
      };
      const next = actionMap[dataset.next] || "weak";
      if (next === "expression") return options.onNavigate?.({ view: "expressions" });
      if (next === "all") return dispatchPractice("daily");
      if (next === "diagnostic") return dispatchPractice("diagnostic");
      return dispatchPractice(next);
    }
    if (action === "smart-ai-explain" || action === "smart-ai-examples") {
      const word = getWord(dataset.wordId);
      if (!word) return { ok: false, error: "word_not_found" };
      return runAI(action === "smart-ai-explain" ? "explain_word" : "context_examples",
        { wordHebrew: word.he, meaningArabic: word.ar, arabicHint: word.ar, count: 3 });
    }
    if (action === "smart-ai-explain-current" || action === "smart-ai-examples-current") {
      const wordHebrew = readValue(root, "ai-word").trim();
      const word = (context().words || []).find(item => String(item.he).trim() === wordHebrew);
      if (!word) {
        options.onToast?.("اختر كلمة موجودة في قاموس الموقع أو ابحث عنها أولًا.");
        return { ok: false, error: "word_not_found" };
      }
      return runAI(action === "smart-ai-explain-current" ? "explain_word" : "context_examples",
        { wordHebrew: word.he, meaningArabic: word.ar, arabicHint: word.ar, count: 3 });
    }
    if (action === "smart-ai-diagnose" || action === "smart-ai-review") {
      const targetText = readValue(root, "target-text").trim();
      const learnerText = readValue(root, "learner-text").trim();
      if (!targetText || !learnerText) {
        options.onToast?.("أدخل النص المستهدف وإجابتك أولًا.");
        return { ok: false, error: "missing_text" };
      }
      return runAI(action === "smart-ai-diagnose" ? "diagnose_answer" : "review_paragraph",
        action === "smart-ai-diagnose"
          ? { targetHebrew: targetText, learnerAnswer: learnerText }
          : { targetText, learnerText });
    }
    if (action === "smart-ai-drill") {
      const focus = readValue(root, "drill-focus").trim();
      if (!focus) {
        options.onToast?.("اكتب موضوع التدريب أولًا.");
        return { ok: false, error: "missing_focus" };
      }
      const weak = engine.rankWeakWords(context().words, context().progress, context().adaptiveState, null)
        .slice(0, 8).map(word => word.he);
      return runAI("generate_drill", { level: state.preferences.level, focus, words: weak });
    }
    if (action === "smart-dismiss-reminder") {
      if (state.preferences.reminderFrequency === "daily") {
        const date = new Date(options.now?.() || new Date().toISOString());
        const today = date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
        const saved = savePreferences({ ...state.preferences, lastReminderDismissedDate: today });
        if (!saved.ok) return saved;
      } else {
        state.reminderDismissed = true;
      }
      refreshReminderDisplay();
      return { ok: true };
    }
    if (action === "smart-goal-suggestion") {
      const suggestion = engine.suggestDailyGoal(context(), state.preferences.dailyGoal);
      const saved = savePreferences({ ...state.preferences, dailyGoal: suggestion.goal });
      if (saved.ok) options.onToast?.(suggestion.reason);
      return saved;
    }
    if (action === "smart-resume") {
      const resume = engine.getResumeTarget(context());
      if (!resume) {
        options.onToast?.("لا توجد جلسة سابقة يمكن استئنافها.");
        return false;
      }
      return options.onNavigate?.(resume);
    }
    if (action === "smart-open-expression") {
      return options.onNavigate?.({ view: "expressions", expressionId: dataset.expressionId });
    }
    if (action === "smart-open-palette") return openPalette();
    if (action === "smart-close-palette") return closePalette();
    if (action === "smart-command-run") return runCommand(dataset.command);
    return false;
  }
  function handleInput(target) {
    const name = target?.dataset?.smartInput;
    if (name === "search") {
      state.searchQuery = String(target.value || "").slice(0, 120);
      state.searchResults = engine.searchLearningContent(state.searchQuery, context(), 20);
      showSearchResults();
      return state.searchResults;
    }
    if (name === "command-search") {
      state.paletteQuery = String(target.value || "").slice(0, 80);
      renderPalette();
      const input = root?.querySelector?.('[data-smart-input="command-search"]');
      input?.focus?.();
      input?.setSelectionRange?.(state.paletteQuery.length, state.paletteQuery.length);
      return getFilteredCommands();
    }
    return null;
  }
  function getFilteredCommands() {
    const query = String(state.paletteQuery || "").trim().toLocaleLowerCase();
    return engine.buildCommandSuggestions(context()).filter(command =>
      !query || command.label.toLocaleLowerCase().includes(query) || command.id.includes(query)
    );
  }
  function renderPalette() {
    if (!root || typeof root.getElementById !== "function") return;
    let host = root.getElementById("smart-command-overlay-root");
    if (!host && root.body && typeof root.createElement === "function") {
      host = root.createElement("div");
      host.id = "smart-command-overlay-root";
      root.body.append(host);
    }
    if (!host) return;
    if (!state.paletteOpen) { host.innerHTML = ""; return; }
    const commands = getFilteredCommands();
    host.innerHTML = '<div class="smart-command-backdrop" data-action="smart-close-palette"><section class="smart-command-dialog" role="dialog" aria-modal="true" aria-label="لوحة الأوامر">' +
      '<header><strong>ماذا تريد أن تفعل؟</strong><button type="button" data-action="smart-close-palette" aria-label="إغلاق">×</button></header>' +
      '<input class="control" type="search" autofocus placeholder="ابحث عن أمر…" data-smart-input="command-search" value="' +
      escapeHTML(state.paletteQuery) + '">' +
      '<div class="smart-command-list">' + (commands.length ? commands.map(command =>
        '<button type="button" data-action="smart-command-run" data-command="' + escapeHTML(command.action) + '">' +
        '<span>' + escapeHTML(command.label) + '</span>' + (command.shortcut ? '<kbd>' + escapeHTML(command.shortcut) + '</kbd>' : '') +
        '</button>').join("") : '<p>لا توجد أوامر مطابقة.</p>') + '</div></section></div>';
  }
  function openPalette() {
    state.paletteOpen = true;
    state.paletteQuery = "";
    renderPalette();
    root?.querySelector?.('[data-smart-input="command-search"]')?.focus?.();
    return true;
  }
  function closePalette() {
    state.paletteOpen = false;
    state.paletteQuery = "";
    renderPalette();
    return true;
  }
  function runCommand(command) {
    closePalette();
    const map = {
      "practice-due": () => dispatchPractice("due"),
      "practice-weak": () => dispatchPractice("weak"),
      "practice-mistakes": () => dispatchPractice("mistakes"),
      "daily-quiz": () => dispatchPractice("daily"),
      diagnostic: () => dispatchPractice("diagnostic"),
      "open-library": () => options.onNavigate?.({ view: "library" }),
      "open-expressions": () => options.onNavigate?.({ view: "expressions" }),
      "open-analytics": () => options.onNavigate?.({ view: "analytics" }),
      "open-settings": () => options.onNavigate?.({ view: "settings" })
    };
    return map[command]?.() || false;
  }
  function initialize() {
    if (state.initialized || !root?.addEventListener) return false;
    state.initialized = true;
    root.addEventListener("input", event => handleInput(event.target));
    root.addEventListener("keydown", event => {
      const active = event.target;
      const typing = active && (active.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName));
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openPalette();
      } else if (event.key === "Escape" && state.paletteOpen) {
        event.preventDefault();
        closePalette();
      } else if (event.key === "Enter" && state.paletteOpen && !typing) {
        const first = getFilteredCommands()[0];
        if (first) runCommand(first.action);
      }
    });
    renderPalette();
    return true;
  }
  function getSnapshot() {
    return {
      preferences: { ...state.preferences },
      searchQuery: state.searchQuery,
      searchResults: state.searchResults.map(item => ({ ...item })),
      aiResult: state.aiResult ? { ...state.aiResult } : null,
      aiBusy: state.aiBusy,
      paletteOpen: state.paletteOpen,
      paletteQuery: state.paletteQuery
    };
  }

  return Object.freeze({
    renderDashboardPanel, handleAction, handleInput, initialize,
    openPalette, closePalette, getSnapshot
  });
}

export { createSmartLearningUI };
