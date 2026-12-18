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
    reminderDismissed: false,
    coachOpen: false,
    coachTab: "question",
    coachQuestion: "",
    coachTopic: "",
    coachEssay: "",
    coachPlanTopic: "",
    coachReturnFocus: null,
    aiTask: "",
    aiToolsOpen: false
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
      '</small></span><small class="smart-confusion-count">' + escapeHTML(item.count) + ' مرات</small>' +
      '<button type="button" class="smart-confusion-help" data-action="smart-ai-contrast" data-word-id="' +
      escapeHTML(item.wordId) + '" data-confused-word-id="' + escapeHTML(item.confusedWithId) + '">فسّر الفرق ✦</button></li>'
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
  function fallbackCopy(reason) {
    const messages = {
      ai_not_configured: "خدمة Gemini لم تُفعّل بعد على الخادم. الإرشاد المحلي متاح، لكن مراجعة التعبير تحتاج إلى تفعيل Gemini.",
      guest_or_unauthenticated: "المساعدة المحلية متاحة الآن. سجّل الدخول لتجربة مهام Gemini عند تفعيل الخدمة.",
      session_expired: "انتهت جلسة الدخول. سجّل الدخول مجددًا، أو تابع بالأدوات المحلية.",
      session_changed: "تغيّر حساب الدخول أثناء تجهيز الإجابة؛ لم نعرض نتيجة الجلسة السابقة. أعد المحاولة.",
      quota_exceeded: "وصلت إلى حد استخدام Gemini اليوم. بقيت أدوات Mila المحلية متاحة.",
      provider_rate_limited: "Gemini يحدّ من الطلبات مؤقتًا. انتظر قليلًا أو تابع بالأدوات المحلية؛ لم نفقد نصك.",
      provider_timeout: "تأخر رد Gemini عن المهلة المحددة. يمكنك إعادة المحاولة لاحقًا أو مواصلة الدراسة محليًا.",
      provider_network_error: "تعذر الاتصال بخدمة Gemini. حافظنا على نصك ولم نغيّر تقدمك الدراسي.",
      provider_unavailable: "خدمة Gemini تواجه مشكلة مؤقتة. يمكنك متابعة التدريب المحلي دون تعطيل دراستك.",
      provider_http_error: "لم يقبل خادم الذكاء الاصطناعي الطلب. تحقق من الاتصال أو حاول لاحقًا.",
      invalid_json: "وصل رد لا يمكن قراءته من Gemini؛ لم نعرضه كإجابة تعليمية.",
      daily_ai_quota_exceeded: "اكتملت الحصة اليومية للمساعد الذكي. تابع المراجعة المحلية الآن.",
      offline: "أنت دون اتصال؛ لم نرسل نصك إلى Gemini. يمكنك متابعة الأدوات المحلية.",
      timeout: "تأخر رد Gemini. لم نوقف دراستك؛ جرّب لاحقًا أو تابع بالأدوات المحلية.",
      ai_unavailable: "Gemini غير متاح حاليًا. لم نفقد إجابتك ويمكنك متابعة الدراسة المحلية.",
      quota_service_unavailable: "تعذر التحقق من حصة Gemini. أوقفنا الطلب لحماية حسابك، ويمكنك مواصلة الدراسة محليًا.",
      invalid_ai_output: "وصل رد غير مكتمل أو غير مطابق لمتطلبات Mila؛ لم نعرضه كتصحيح موثوق.",
      local_fallback_unavailable: "هذه المهمة تحتاج إلى Gemini، ولا تتوفر الآن إجابة محلية موثوقة لها.",
      local_fallback_failed: "تعذر إكمال المساعدة المحلية. تقدمك الدراسي لم يتغير."
    };
    return messages[reason] || "تعذر إكمال المساعدة الآن. يمكنك متابعة التدريب المحلي.";
  }
  const criterionLabels = { content: "المحتوى والارتباط بالموضوع", organization: "تنظيم الأفكار والربط", vocabulary: "ثراء المفردات", grammar: "سلامة اللغة" };
  const criterionStatus = { strong: "جيد", developing: "قابل للتحسين", needs_work: "يحتاج تركيزًا" };
  function renderAIResult(result = state.aiResult) {
    if (state.aiBusy) return '<p role="status" class="smart-ai-loading">جارٍ تجهيز المساعدة التعليمية… لا حاجة لإعادة الضغط.</p>';
    if (!result) return '<p class="smart-muted">تظهر هنا المساعدة بعد طلبها. لن تُغيّر النتيجة تقدمك الدراسي تلقائيًا.</p>';
    if (!result.ok) {
      const message = result.error === "local_fallback_unavailable"
        ? fallbackCopy(result.error) + (result.fallbackReason ? " " + fallbackCopy(result.fallbackReason) : "")
        : fallbackCopy(result.fallbackReason || result.error);
      return '<div class="smart-ai-result" role="status"><p>' + escapeHTML(message) + '</p></div>';
    }
    const source = result.source === "gemini" ? "Gemini" : "المحرك المحلي · Mila";
    const data = result.data || {};
    let body = "";
    if (Array.isArray(data.criteria)) {
      body = '<p>' + escapeHTML(data.summaryArabic || "") + '</p><div class="smart-essay-criteria">' +
        data.criteria.map(item => '<article><strong>' + escapeHTML(criterionLabels[item.criterion] || item.criterion) +
          '</strong><span class="smart-criterion-status status-' + escapeHTML(item.status) + '">' +
          escapeHTML(criterionStatus[item.status] || item.status) + '</span><small>' +
          escapeHTML(item.feedbackArabic) + '</small></article>').join("") + '</div>' +
        (data.strengths?.length ? '<section><strong>نقاط نجحت فيها</strong><ul>' + data.strengths.map(item => '<li>' + escapeHTML(item) + '</li>').join("") + '</ul></section>' : "") +
        (data.corrections?.length ? '<section><strong>تعديلات قليلة ذات أولوية</strong>' + data.corrections.map(item =>
          '<article class="smart-essay-correction"><bdi dir="auto">' + escapeHTML(item.original) + ' ← ' + escapeHTML(item.suggestion) +
          '</bdi><small>' + escapeHTML(item.reasonArabic) + '</small></article>').join("") + '</section>' : "") +
        '<p class="smart-next-exercise"><strong>الخطوة التالية:</strong> ' + escapeHTML(data.nextStep || "") + '</p>';
    } else if (Array.isArray(data.steps) && typeof data.answerArabic === "string") {
      body = '<p>' + escapeHTML(data.answerArabic) + '</p>' +
        (data.steps.length ? '<ol>' + data.steps.map(item => '<li>' + escapeHTML(item) + '</li>').join("") + '</ol>' : "") +
        (data.suggestedWordHebrew ? '<p>كلمة مقترحة: <strong lang="he" dir="rtl">' + escapeHTML(data.suggestedWordHebrew) + '</strong></p><button type="button" class="button button-secondary button-small" data-action="smart-coach-practice-word" data-word-hebrew="' + escapeHTML(data.suggestedWordHebrew) + '">تدرّب على هذه الكلمة</button>' : "") +
        (data.suggestedAction && data.suggestedAction !== "none" ? '<button type="button" class="button button-primary button-small" data-action="smart-coach-follow-action" data-next="' + escapeHTML(data.suggestedAction) + '">نفّذ الخطوة المقترحة</button>' : "") +
        (data.confidence === "low" ? '<small class="smart-muted">هذه مساعدة أولية؛ لم تتوفر بيانات كافية لتوصية أدق.</small>' : "");
    } else if (Array.isArray(data.examples)) {
      body = (data.meaningArabic ? '<p><strong>' + escapeHTML(data.meaningArabic) + '</strong></p>' : "") +
        (data.nuanceArabic ? '<p>' + escapeHTML(data.nuanceArabic) + '</p>' : "") +
        data.examples.map(item => '<p dir="auto"><strong>' + escapeHTML(item.hebrew) +
          '</strong><small>' + escapeHTML(item.arabic) + '</small></p>').join("");
    } else if (Array.isArray(data.paragraphs)) {
      const roleLabels = { introduction: "المقدمة", support_one: "الفكرة الأولى", support_two: "الفكرة الثانية أو الرأي المقابل", conclusion: "الخاتمة" };
      const phraseMeanings = { "לדעתי,": "برأيي،", "ראשית,": "أولًا،", "בנוסף לכך,": "إضافة إلى ذلك،", "לסיכום,": "خلاصة القول،" };
      body = '<p><strong>الفكرة المركزية المقترحة:</strong> ' + escapeHTML(data.thesisIdeaArabic || "") + '</p>' +
        data.paragraphs.map(item => '<article class="smart-essay-plan-item"><strong>' + escapeHTML(roleLabels[item.role] || item.role) +
          '</strong><p>' + escapeHTML(item.purposeArabic) + '</p><small>سؤال يساعدك على بناء الفقرة: ' + escapeHTML(item.guidingQuestionArabic) +
          '</small><p dir="rtl"><bdi lang="he" dir="rtl">' + escapeHTML(item.phraseHebrew) + '</bdi><small>' +
          escapeHTML(phraseMeanings[item.phraseHebrew] || "") + '</small></p></article>').join("") +
        '<p class="smart-next-exercise"><strong>ابدأ بنفسك:</strong> ' + escapeHTML(data.nextStepArabic || "") + '</p>';
    } else if (Array.isArray(data.items) && data.items[0]?.questionHebrew) {
      body = '<p class="smart-muted">حاول الإجابة قبل فتح الحل. كل سؤال مرتبط بدليل مقتبس حرفيًا من النص.</p>' +
        data.items.map((item, index) => '<details class="smart-reading-question"><summary><span>سؤال ' + (index + 1) +
          '</span><strong lang="he" dir="rtl">' + escapeHTML(item.questionHebrew) + '</strong></summary>' +
          '<p><strong>الإجابة:</strong> <bdi lang="he" dir="rtl">' + escapeHTML(item.answerHebrew) + '</bdi></p>' +
          '<blockquote lang="he" dir="rtl">' + escapeHTML(item.evidenceHebrew) + '</blockquote>' +
          '<small>' + escapeHTML(item.explanationArabic) + '</small></details>').join("");
    } else if (data.differenceArabic) {
      body = '<p>' + escapeHTML(data.differenceArabic) + '</p>' +
        '<article><strong>متى تستخدم ' + escapeHTML(state.contrastWordA || "الكلمة الأولى") + '؟</strong><p>' +
        escapeHTML(data.wordAUsageArabic) + '</p></article>' +
        '<article><strong>متى تستخدم ' + escapeHTML(state.contrastWordB || "الكلمة الثانية") + '؟</strong><p>' +
        escapeHTML(data.wordBUsageArabic) + '</p></article>' +
        '<p class="smart-next-exercise"><strong>طريقة للتذكر:</strong> ' + escapeHTML(data.memoryTipArabic) + '</p>';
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
      (result.fallbackReason ? '<small class="smart-muted">' + fallbackCopy(result.fallbackReason) + '</small>' : "") +
      (result.quota && Number.isFinite(result.quota.remaining) ? '<small class="smart-muted">طلبات Gemini المتبقية اليوم: ' + result.quota.remaining + '</small>' : "") +
      '</div>';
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
      '<button type="button" class="button button-primary button-small" data-action="smart-open-coach">اسأل مساعد Mila</button>' +
      '<button type="button" class="button button-secondary button-small" data-action="smart-open-essay-review">راجع تعبيري</button><button type="button" class="button button-secondary button-small" data-action="smart-open-essay-plan">خطّط لتعبيرك</button>' +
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
      '<section class="smart-subpanel"><h3>أدوات لغوية إضافية</h3><p>اشرح الكلمات مباشرة من نتائج البحث. افتح الأدوات الإضافية فقط عندما تريد تشخيص إجابة أو مراجعة فقرة أو إنشاء تدريب موجّه.</p>' +
      '<details class="smart-help smart-ai-tools"' + (state.aiToolsOpen ? " open" : "") + '><summary>فتح أدوات التصحيح والتدريب</summary>' +
      '<p class="smart-privacy-note">تنبيه خصوصية: عند اختيار مساعدة Gemini، يُرسل النص الذي أدخلته إلى Google Gemini API لمعالجته. لا ترسل معلومات شخصية أو حساسة. المحرك المحلي لا يرسل هذه النصوص إلى Google.</p>' +
      '<div class="smart-ai-forms"><label>النص المستهدف<textarea class="control" rows="2" data-smart-input="target-text" placeholder="اكتب النص العبري المطلوب"></textarea></label><label>إجابتك<textarea class="control" rows="2" data-smart-input="learner-text" placeholder="اكتب إجابتك هنا"></textarea></label><button type="button" class="button button-secondary button-small" data-action="smart-ai-diagnose">حلّل إجابتي</button><button type="button" class="button button-secondary button-small" data-action="smart-ai-review">راجع الفقرة</button>' +
      '<label>موضوع تدريب إضافي<input class="control" data-smart-input="drill-focus" placeholder="مثال: كلمات عن التعليم والمجتمع"></label><button type="button" class="button button-secondary button-small" data-action="smart-ai-drill">أنشئ تدريبًا موجّهًا</button></div>' +
      '<div id="smart-ai-output" class="smart-ai-output" aria-live="polite">' + renderAIResult() + '</div></details></section>' +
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
    if (state.coachOpen) renderCoachDialog();
  }
  function countHebrewWords(value) {
    const tokens = String(value || "").trim().split(/\s+/u).filter(Boolean);
    return tokens.filter(token => /[א-ת]/u.test(token)).length;
  }
  function renderCoachDialog() {
    if (!root || typeof root.getElementById !== "function" || !root.body) return;
    let host = root.getElementById("smart-coach-overlay-root");
    if (!host && typeof root.createElement === "function") {
      host = root.createElement("div");
      host.id = "smart-coach-overlay-root";
      root.body.append(host);
    }
    if (!host) return;
    if (!state.coachOpen) { host.innerHTML = ""; return; }
    const ctx = context();
    const tab = ["essay", "plan"].includes(state.coachTab) ? state.coachTab : "question";
    const count = countHebrewWords(state.coachEssay);
    const areaLabel = ({
      dashboard: "الرئيسية", stages: "المراحل", stage: "المرحلة الحالية", studio: "مختبر التدريب",
      library: "مكتبة الكلمات", "reading-lab": "مختبر النصوص", expressions: "مكتبة التعابير",
      review: "المراجعة", analytics: "التحليلات"
    })[ctx.activeArea] || "مساحة التعلم";
    host.innerHTML = '<div class="smart-command-backdrop smart-coach-backdrop"><section class="smart-command-dialog smart-coach-dialog" role="dialog" aria-modal="true" aria-labelledby="smart-coach-title">' +
      '<header><div><strong id="smart-coach-title">مساعد Mila الدراسي</strong><small>خطوة واضحة، لا قائمة طويلة من المهام</small></div><button type="button" data-action="smart-close-coach" aria-label="إغلاق المساعد">×</button></header>' +
      '<div class="smart-coach-context">أنت في: ' + escapeHTML(areaLabel) + ' · يستخدم المساعد مؤشرات مختصرة عن المراجعات والكلمات التي تحتاج إلى تقوية فقط، ولا يرسل سجل تقدمك كاملًا.</div>' +
      '<div class="smart-coach-tabs" role="tablist"><button type="button" role="tab" aria-selected="' + (tab === "question") + '" class="' + (tab === "question" ? "active" : "") + '" data-action="smart-coach-tab" data-tab="question">اسأل عن دراستك</button><button type="button" role="tab" aria-selected="' + (tab === "plan") + '" class="' + (tab === "plan" ? "active" : "") + '" data-action="smart-coach-tab" data-tab="plan">خطّط للتعبير</button><button type="button" role="tab" aria-selected="' + (tab === "essay") + '" class="' + (tab === "essay" ? "active" : "") + '" data-action="smart-coach-tab" data-tab="essay">راجع تعبيرًا</button></div>' +
      (tab === "question"
        ? '<div class="smart-coach-form"><label for="smartCoachQuestion">ما الذي تريد المساعدة فيه؟</label><textarea id="smartCoachQuestion" class="control" rows="3" maxlength="700" data-smart-input="coach-question" placeholder="مثال: لدي وقت قصير اليوم، ما أفضل شيء أراجعه؟">' + escapeHTML(state.coachQuestion) + '</textarea><div class="smart-coach-suggestions"><button type="button" data-action="smart-coach-prompt" data-prompt="ماذا أدرس الآن بناءً على تقدمي؟">ماذا أدرس الآن؟</button><button type="button" data-action="smart-coach-prompt" data-prompt="لماذا أكرر الأخطاء وكيف أتدرب عليها؟">كيف أعالج أخطائي؟</button><button type="button" data-action="smart-coach-prompt" data-prompt="كيف أوزع عشر دقائق دراسة اليوم؟">خطة 10 دقائق</button></div><button type="button" class="button button-primary" data-action="smart-coach-ask" ' + (state.aiBusy || !state.coachQuestion.trim() ? "disabled" : "") + '>أرسل السؤال</button></div>'
        : tab === "essay"
          ? '<div class="smart-coach-form"><label for="smartCoachTopic">موضوع التعبير (اختياري)</label><input id="smartCoachTopic" class="control" maxlength="200" data-smart-input="coach-topic" value="' + escapeHTML(state.coachTopic) + '" placeholder="اكتب عنوان الموضوع بكلمات قليلة"><label for="smartCoachEssay">التعبير العبري</label><textarea id="smartCoachEssay" class="control smart-coach-essay" rows="8" maxlength="2500" data-smart-input="coach-essay" placeholder="الصق أو اكتب تعبيرك بالعبرية…">' + escapeHTML(state.coachEssay) + '</textarea><div class="smart-essay-count" aria-live="polite"><strong>' + count + ' كلمة عبرية</strong><span>' + (count < 100 ? 'أقل من مجال التدريب المقترح' : count > 130 ? 'أكثر من مجال التدريب المقترح' : 'ضمن مجال التدريب المقترح') + ' · الهدف التدريبي 100–130 كلمة</span></div><p class="smart-muted">التقييم تدريبي وليس علامة رسمية. سيعرض نقاط القوة وتعديلات قليلة تحافظ على فكرتك، ولا يعيد كتابة التعبير بدلًا منك.</p><button type="button" class="button button-primary" data-action="smart-coach-review-essay" ' + (state.aiBusy || !state.coachEssay.trim() ? "disabled" : "") + '>راجع التعبير</button></div>'
          : '<div class="smart-coach-form"><label for="smartCoachPlanTopic">موضوع التعبير</label><input id="smartCoachPlanTopic" class="control" maxlength="200" data-smart-input="coach-plan-topic" value="' + escapeHTML(state.coachPlanTopic) + '" placeholder="مثال: האם כדאי ללמוד באוניברסיטה?"><label for="smartCoachPlanStance">موقفك من الموضوع</label><select id="smartCoachPlanStance" class="control" data-smart-input="coach-plan-stance"><option value="unspecified">ساعدني في تحديد الموقف</option><option value="agree">أؤيد الفكرة</option><option value="disagree">أعارض الفكرة</option><option value="balanced">أعرض الجانبين بتوازن</option></select><p class="smart-muted">سيبني المساعد مخططًا من أربع فقرات وأسئلة توجيهية وبدايات جمل قصيرة؛ لن يكتب التعبير كاملًا بدلًا منك.</p><button type="button" class="button button-primary" data-action="smart-coach-build-essay-plan" ' + (state.aiBusy || !state.coachPlanTopic.trim() ? "disabled" : "") + '>ابنِ مخطط التعبير</button></div>'
      ) +
      '<div id="smart-coach-output" class="smart-coach-output" aria-live="polite">' + renderAIResult() + '</div>' +
      '<footer><small>لا نحفظ السؤال أو التعبير في سجل التعلم. عند سؤال المساعد، يُرسل السؤال مع مؤشرات تعلم محدودة (المراجعات المستحقة وما يصل إلى خمس كلمات تحتاج إلى تقوية). عند تخطيط التعبير، يُرسل عنوان الموضوع وموقفك إلى Google Gemini. عند مراجعة التعبير، يُرسل الموضوع ونص التعبير. وعند إنشاء أسئلة فهم من مختبر النصوص، يُرسل المقطع الذي اخترته فقط بعد ضغطك على زر الإنشاء.</small></footer>' +
      '</section></div>';
    const area = host.querySelector(tab === "essay" ? "#smartCoachEssay" : tab === "plan" ? "#smartCoachPlanTopic" : "#smartCoachQuestion");
    if (state.coachFocus) {
      state.coachFocus = false;
      area?.focus?.();
    }
  }
  function openCoachDialog(tab = "question") {
    if (state.paletteOpen) closePalette();
    if (!state.coachOpen) state.coachReturnFocus = root?.activeElement || null;
    state.coachOpen = true;
    state.coachTab = ["essay", "plan"].includes(tab) ? tab : "question";
    state.aiResult = null;
    state.aiTask = "";
    state.coachFocus = true;
    renderCoachDialog();
    return true;
  }
  function closeCoachDialog() {
    state.coachOpen = false;
    state.coachFocus = false;
    renderCoachDialog();
    const returnFocus = state.coachReturnFocus;
    state.coachReturnFocus = null;
    try { returnFocus?.focus?.(); } catch { /* a removed trigger must not block dialog closure */ }
    return true;
  }
  function buildCoachContext(question) {
    const ctx = context();
    const weak = engine.rankWeakWords(ctx.words || [], ctx.progress || {}, ctx.adaptiveState || null, null,
      options.now?.() || new Date().toISOString()).slice(0, 5);
    return {
      question,
      area: ["dashboard", "stages", "stage", "studio", "library", "reading-lab", "expressions", "review", "analytics"].includes(ctx.activeArea)
        ? ctx.activeArea : "dashboard",
      level: ["beginner", "intermediate", "advanced"].includes(state.preferences.level) ? state.preferences.level : "beginner",
      dailyMinutes: Math.max(5, Math.min(120, Number(state.preferences.dailyMinutes) || 20)),
      dueCount: Math.max(0, Math.min(5000, Number(ctx.dueCount) || 0)),
      weakWords: weak.map(item => ({
        he: String(item.he || "").slice(0, 120),
        ar: String(item.ar || "").slice(0, 240),
        accuracy: Math.max(0, Math.min(100, Math.round(Number(item.accuracy) || 0)))
      }))
    };
  }
  async function askCoach() {
    const question = state.coachQuestion.trim().slice(0, 700);
    if (question.length < 4) {
      options.onToast?.("اكتب سؤالًا قصيرًا أولًا.");
      return { ok: false, error: "question_too_short" };
    }
    state.coachQuestion = question;
    state.aiTask = "study_coach";
    return runAI("study_coach", buildCoachContext(question));
  }
  async function reviewEssay() {
    const essayText = state.coachEssay.trim().slice(0, 2500);
    if (!essayText) {
      options.onToast?.("أدخل تعبيرك العبري أولًا.");
      return { ok: false, error: "essay_required" };
    }
    if (!/[א-ת]/u.test(essayText)) {
      options.onToast?.("اكتب التعبير باللغة العبرية حتى تكون المراجعة دقيقة.");
      return { ok: false, error: "essay_not_hebrew" };
    }
    state.coachEssay = essayText;
    state.aiTask = "review_essay";
    return runAI("review_essay", { topic: state.coachTopic.trim().slice(0, 200), essayText });
  }
  function followCoachAction(action) {
    const map = {
      practice_due: () => dispatchPractice("due"),
      practice_weak: () => dispatchPractice("weak"),
      open_reading_lab: () => options.onNavigate?.({ view: "reading-lab" }),
      open_library: () => options.onNavigate?.({ view: "library" }),
      write_essay: () => { state.coachTab = "essay"; state.coachFocus = true; renderCoachDialog(); return true; },
      none: () => false
    };
    return map[action]?.() || false;
  }
  function getWord(wordId) {
    return (context().words || []).find(word => word.id === wordId) || null;
  }
  async function runAI(task, input) {
    if (state.aiBusy) return { ok: false, source: "local", error: "ai_busy" };
    state.aiBusy = true;
    state.aiResult = null;
    state.aiTask = task;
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
    if (action === "smart-open-coach") return openCoachDialog("question");
    if (action === "smart-open-essay-review") return openCoachDialog("essay");
    if (action === "smart-open-essay-plan") return openCoachDialog("plan");
    if (action === "smart-close-coach") return closeCoachDialog();
    if (action === "smart-coach-tab") {
      state.coachTab = ["essay", "plan"].includes(dataset.tab) ? dataset.tab : "question";
      state.aiResult = null;
      state.coachFocus = true;
      renderCoachDialog();
      return true;
    }
    if (action === "smart-coach-prompt") {
      state.coachQuestion = String(dataset.prompt || "").slice(0, 700);
      state.coachFocus = true;
      renderCoachDialog();
      return true;
    }
    if (action === "smart-coach-ask") return askCoach();
    if (action === "smart-coach-review-essay") return reviewEssay();
    if (action === "smart-coach-build-essay-plan") {
      const topic = readValue(root, "coach-plan-topic").trim().slice(0, 200);
      const stance = readValue(root, "coach-plan-stance") || "unspecified";
      if (topic.length < 5) {
        options.onToast?.("اكتب موضوعًا واضحًا من خمس حروف على الأقل.");
        return { ok: false, error: "topic_too_short" };
      }
      if (!["agree", "disagree", "balanced", "unspecified"].includes(stance)) return { ok: false, error: "invalid_stance" };
      state.coachPlanTopic = topic;
      return runAI("essay_plan", { topic, stance, level: state.preferences.level });
    }
    if (action === "smart-ai-reading-quiz") {
      const sourceText = String(dataset.sourceText || "").trim();
      if (!/[א-ת]/u.test(sourceText) || sourceText.length > 3000) {
        options.onToast?.(sourceText.length > 3000 ? "قسّم النص إلى مقطع أقصر (حتى 3000 حرف) لإنشاء أسئلة دقيقة." : "أعد تحليل نص عبري قبل إنشاء أسئلة الفهم.");
        return { ok: false, error: "invalid_reading_source" };
      }
      openCoachDialog("question");
      state.coachQuestion = "أنشئ أسئلة فهم من النص الذي أعمل عليه في مختبر النصوص.";
      state.coachFocus = false;
      renderCoachDialog();
      return runAI("reading_comprehension", { sourceText, level: state.preferences.level });
    }
    if (action === "smart-ai-contrast") {
      const first = getWord(dataset.wordId);
      const second = getWord(dataset.confusedWordId);
      if (!first || !second || first.id === second.id) return { ok: false, error: "invalid_word_pair" };
      state.contrastWordA = first.he;
      state.contrastWordB = second.he;
      openCoachDialog("question");
      state.coachQuestion = "فسّر لي الفرق بين كلمتين أخلط بينهما اعتمادًا على معاني قاموسي.";
      state.coachFocus = false;
      renderCoachDialog();
      return runAI("contrast_words", { wordHebrew: first.he, meaningArabic: first.ar, confusedHebrew: second.he, confusedMeaningArabic: second.ar });
    }
    if (action === "smart-ai-explain-context") {
      const wordHebrew = String(dataset.wordHebrew || "").trim().slice(0, 120);
      const contextSentence = String(dataset.contextSentence || "").trim().slice(0, 260);
      if (!wordHebrew || !contextSentence.includes(wordHebrew)) {
        options.onToast?.("تعذر التحقق من سياق الكلمة. أعد تحليل النص ثم حاول مجددًا.");
        return { ok: false, error: "invalid_word_context" };
      }
      openCoachDialog("question");
      state.coachQuestion = "اشرح لي معنى الكلمة العبرية «" + wordHebrew + "» في الجملة التي وجدتها فيها.";
      state.coachFocus = false;
      renderCoachDialog();
      return runAI("explain_word", { wordHebrew, contextSentence });
    }
    if (action === "smart-coach-follow-action") return followCoachAction(dataset.next);
    if (action === "smart-coach-practice-word") {
      const word = (context().words || []).find(item => item.he === dataset.wordHebrew);
      if (!word || typeof options.onStartSession !== "function") return false;
      return options.onStartSession({
        source: "all", targetWordIds: [word.id], count: 1,
        mode: state.preferences.preferredDirection === "ar-he" ? "ar-he" : "he-ar"
      });
    }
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
      state.coachOpen = true;
      state.coachTab = "question";
      state.coachQuestion = action === "smart-ai-explain"
        ? "اشرح لي معنى الكلمة العبرية «" + word.he + "» والفارق الدلالي في استعمالها."
        : "أعطني أمثلة سياقية على الكلمة العبرية «" + word.he + "».";
      state.coachFocus = false;
      state.aiResult = null;
      renderCoachDialog();
      return runAI(action === "smart-ai-explain" ? "explain_word" : "context_examples",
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
    if (name === "coach-question") {
      state.coachQuestion = String(target.value || "").slice(0, 700);
      const send = root?.querySelector?.('[data-action="smart-coach-ask"]');
      if (send) send.disabled = state.aiBusy || state.coachQuestion.trim().length < 4;
      return state.coachQuestion;
    }
    if (name === "coach-topic") {
      state.coachTopic = String(target.value || "").slice(0, 200);
      return state.coachTopic;
    }
    if (name === "coach-plan-topic") {
      state.coachPlanTopic = String(target.value || "").slice(0, 200);
      const send = root?.querySelector?.('[data-action="smart-coach-build-essay-plan"]');
      if (send) send.disabled = state.aiBusy || state.coachPlanTopic.trim().length < 5;
      return state.coachPlanTopic;
    }
    if (name === "coach-essay") {
      state.coachEssay = String(target.value || "").slice(0, 2500);
      const count = countHebrewWords(state.coachEssay);
      const countNode = root?.querySelector?.(".smart-essay-count");
      if (countNode) countNode.innerHTML = '<strong>' + count + ' كلمة عبرية</strong><span>' +
        (count < 100 ? 'أقل من مجال التدريب المقترح' : count > 130 ? 'أكثر من مجال التدريب المقترح' : 'ضمن مجال التدريب المقترح') +
        ' · الهدف التدريبي 100–130 كلمة</span>';
      const send = root?.querySelector?.('[data-action="smart-coach-review-essay"]');
      if (send) send.disabled = state.aiBusy || !state.coachEssay.trim();
      return state.coachEssay.length;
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
    if (state.coachOpen) closeCoachDialog();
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
    root.addEventListener("toggle", event => {
      if (event.target?.classList?.contains("smart-ai-tools")) state.aiToolsOpen = Boolean(event.target.open);
    }, true);
    root.addEventListener("click", event => {
      if (event.target?.classList?.contains("smart-coach-backdrop")) closeCoachDialog();
    });
    root.addEventListener("keydown", event => {
      const active = event.target;
      const typing = active && (active.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName));
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openPalette();
      } else if (event.key === "Escape" && state.coachOpen) {
        event.preventDefault();
        closeCoachDialog();
      } else if (event.key === "Tab" && state.coachOpen) {
        const dialog = root?.getElementById?.("smart-coach-overlay-root")?.querySelector?.(".smart-coach-dialog");
        const focusable = Array.from(dialog?.querySelectorAll?.(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ) || []).filter(element => !element.hidden && element.getAttribute?.("aria-hidden") !== "true");
        if (focusable.length) {
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && (active === first || !dialog.contains?.(active))) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && (active === last || !dialog.contains?.(active))) {
            event.preventDefault();
            first.focus();
          }
        }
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
      coachOpen: state.coachOpen,
      coachTab: state.coachTab,
      coachQuestionLength: state.coachQuestion.length,
      coachEssayLength: state.coachEssay.length,
      paletteOpen: state.paletteOpen,
      paletteQuery: state.paletteQuery
    };
  }

  return Object.freeze({
    renderDashboardPanel, handleAction, handleInput, initialize,
    openPalette, closePalette, openCoachDialog, closeCoachDialog, renderCoachDialog, getSnapshot
  });
}

export { createSmartLearningUI };
