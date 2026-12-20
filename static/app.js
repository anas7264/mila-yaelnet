(() => {
  "use strict";

  const CATALOG = window.YaelCatalog;
  const ENGINE = window.VocabularyQuizEngine;
  const STORE = window.YaelStorage;
  if (!CATALOG || !ENGINE || !STORE) throw new Error("تعذر تحميل وحدات التطبيق الأساسية.");
  if (window.__MILA_LEARNING_RESET_FAILED__) {
    throw new Error("تعذرت إعادة ضبط بيانات التعلّم. أوقفنا تشغيل الموقع لمنع استعادة بيانات قديمة.");
  }

  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const localDate = (date = new Date()) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + d;
  };
  const uid = () => (window.crypto?.randomUUID?.() || "id-" + Date.now() + "-" + Math.random().toString(36).slice(2, 9));
  const OFFICIAL = CATALOG.officialWords();
  let state = STORE.loadState(localStorage, OFFICIAL);
  if (!Array.isArray(state.completedStageIds)) state.completedStageIds = [];
  if (!Array.isArray(state.mistakes)) state.mistakes = [];
  if (!Array.isArray(state.sessions)) state.sessions = [];

  const ui = {
    view: "dashboard",
    stageId: CATALOG.stages[0]?.id || null,
    stageTab: "words",
    libraryFilter: "all",
    librarySearch: "",
    wordListPage: 1,
    session: null,
    toastTimer: null,
    timerHandle: null,
    remainingSeconds: 0,
    paused: false,
    studyIndex: 0,
    studyFlipped: false,
    matching: null,
    studioDraft: {
      source: "all",
      stageId: CATALOG.stages[0]?.id || null,
      mode: "he-ar",
      count: 10,
      optionCount: 4,
      difficulty: "medium",
      timerSeconds: 0,
      shuffle: true,
      noRepeat: true,
      feedback: "instant",
      excludeMastered: false,
      distractorScope: "library",
      stageIds: CATALOG.stages.map((s) => s.id)
    }
  };
  let expressionScope = null;
  let expressionIdentityDetail = null;
  let expressionUI = null;
  let expressionModulesPromise = null;
  let readingLabUI = null;
  let readingLabModulesPromise = null;

  async function ensureExpressionUI() {
    if (expressionUI) return expressionUI;
    if (!expressionModulesPromise) {
      expressionModulesPromise = Promise.all([
        import("/static/expression-storage.js?v=2"),
        import("/static/expression-library.js?v=2"),
        import("/static/expression-session.js?v=1"),
        import("/static/expression-memory.mjs?v=1"),
        import("/static/expression-ui.js?v=10")
      ]).then(() => {
        // These legacy browser modules expose their APIs on window as a
        // deliberate side effect; they do not provide named ESM exports.
        const uiModule = window.MilaExpressionUI;
        if (typeof uiModule?.createExpressionUI !== "function" ||
            typeof window.MilaExpressionStorage?.createExpressionStorage !== "function" ||
            typeof window.MilaExpressionLibrary?.createExpressionLibrary !== "function" ||
            typeof window.MilaExpressionSession?.createExpressionSession !== "function") {
          throw new Error("Expression workspace modules loaded without their public APIs.");
        }
        expressionUI = uiModule.createExpressionUI({
          confirm: message => window.confirm(message),
          isActive: () => ui.view === "expressions"
        });
        if (expressionIdentityDetail) applyExpressionIdentity(expressionIdentityDetail);
        else expressionUI.setIdentityPending();
        return expressionUI;
      }).catch(error => {
        expressionModulesPromise = null;
        throw error;
      });
    }
    return expressionModulesPromise;
  }

  async function ensureReadingLabUI() {
    if (readingLabUI) return readingLabUI;
    if (!readingLabModulesPromise) {
      readingLabModulesPromise = import("/static/reading-lab.mjs?v=3").then(module => {
        window.MilaReadingLab = module;
        readingLabUI = module.createReadingLabUI({
          root: $("appView"),
          getWords: allWords,
          onImport: addReadingLabWords,
          onPractice: ids => {
            startStudioSession({
              ...ui.studioDraft, source: "all", targetWordIds: ids,
              count: "all", mode: "he-ar", noRepeat: true
            });
            return ui.view === "session";
          },
          onAI: sourceText => smartLearningUI?.handleAction(
            "smart-ai-reading-quiz", { dataset: { sourceText } }
          ) || false,
          onToast: (message, kind) => toast(message, kind)
        });
        return readingLabUI;
      }).catch(error => {
        readingLabModulesPromise = null;
        throw error;
      });
    }
    return readingLabModulesPromise;
  }

  function showLazyModuleError(message) {
    const view = $("appView");
    if (view) {
      view.innerHTML = '<section class="panel-card" role="alert"><h2>' +
        esc(message) + '</h2><p>لم تتأثر بيانات التعلم المحفوظة. تحقق من الاتصال ثم أعد المحاولة.</p>' +
        '<button class="button button-secondary" data-action="retry-view-module">إعادة المحاولة</button></section>';
    }
  }

  const wordIndex = window.YaelWordIndex.create({
    officialWords: OFFICIAL,
    getExtras: () => state.extras,
    mergeExpanded: (words) => window.YaelExpandedVocabulary?.merge
      ? window.YaelExpandedVocabulary.merge(words)
      : words
  });
  const allWords = () => wordIndex.getWords();
  const wordMap = () => wordIndex.getMap();

  // Stable catalogue indexes avoid rescanning all 1,400 words every time a
  // sidebar item or stage card is rendered.
  const EMPTY_WORDS = Object.freeze([]);
  const stageByIdIndex = new Map(CATALOG.stages.map(stage => [stage.id, stage]));
  const wordsByStage = new Map(CATALOG.stages.map(stage => [stage.id, []]));
  for (const word of OFFICIAL) {
    const bucket = wordsByStage.get(word.stageId);
    if (bucket) bucket.push(word);
  }
  for (const [stageId, words] of wordsByStage) wordsByStage.set(stageId, Object.freeze(words));

  let derivedVersion = 0;
  let stageAccuracyCache = new Map();
  let stageSummaryCache = null;
  let stageMistakesCache = null;
  const dateFormatter = new Intl.DateTimeFormat("ar", { day: "numeric", month: "short", year: "numeric" });
  let wordSelectorCache = new WeakMap();
  let dueWordsCache = new WeakMap();
  let statsCache = null;
  let statsCacheUntil = 0;
  let stageNavRevision = -1;
  const viewNavButtons = Array.from(document.querySelectorAll("[data-view]"));

  function invalidateDerivedCaches() {
    derivedVersion += 1;
    stageAccuracyCache = new Map();
    stageSummaryCache = null;
    stageMistakesCache = null;
    wordSelectorCache = new WeakMap();
    dueWordsCache = new WeakMap();
    statsCache = null;
    statsCacheUntil = 0;
  }

  function invalidateWordIndex() {
    wordIndex.invalidate();
    // The adaptive workspace owns a separate vocabulary snapshot. Refresh it
    // only after the platform state has been persisted successfully.
    window.MilaAdaptiveBridge?.refreshVocabulary?.();
  }
  const progressOf = (id) => state.progress[id] || {};
  const stageById = (id) => stageByIdIndex.get(id) || CATALOG.stages[0];
  const stageWords = (id) => wordsByStage.get(id) || EMPTY_WORDS;

  function getStageMistakesIndex() {
    if (stageMistakesCache) return stageMistakesCache;
    const index = wordMap();
    stageMistakesCache = new Map(CATALOG.stages.map(stage => [stage.id, []]));
    for (const mistake of state.mistakes) {
      const stageId = index.get(mistake.wordId)?.stageId;
      const bucket = stageMistakesCache.get(stageId);
      if (bucket) bucket.push(mistake);
    }
    return stageMistakesCache;
  }
  const stageMistakes = (id) => getStageMistakesIndex().get(id) || EMPTY_WORDS;

  function getStageSummaries() {
    if (stageSummaryCache) return stageSummaryCache;
    const summaries = new Map(CATALOG.stages.map(stage => [stage.id, {
      attempted: 0, correct: 0, mastered: 0, words: 0
    }]));
    // One pass over the official catalogue replaces 18 separate scans and the
    // additional mastered-word scans previously repeated by both stage pages.
    for (const word of OFFICIAL) {
      const summary = summaries.get(word.stageId);
      if (!summary) continue;
      const progress = progressOf(word.id);
      summary.words += 1;
      summary.attempted += Number(progress.attempts) || 0;
      summary.correct += Number(progress.correct) || 0;
      if (progress.mastered) summary.mastered += 1;
    }
    for (const summary of summaries.values()) {
      summary.accuracy = summary.attempted
        ? Math.round(summary.correct / summary.attempted * 100)
        : 0;
      Object.freeze(summary);
    }
    stageSummaryCache = summaries;
    return summaries;
  }
  const stageSummary = (id) => getStageSummaries().get(id) || EMPTY_WORDS;
  const stageAccuracy = (id) => {
    if (stageAccuracyCache.has(id)) return stageAccuracyCache.get(id);
    const summary = stageSummary(id);
    const result = {
      attempted: summary.attempted || 0,
      correct: summary.correct || 0,
      accuracy: summary.accuracy || 0
    };
    stageAccuracyCache.set(id, result);
    return result;
  };
  const stageMasteredCount = (id) => stageSummary(id).mastered || 0;

  function selectWordsCached(name, source, predicate) {
    let selectors = wordSelectorCache.get(source);
    if (!selectors) {
      selectors = new Map();
      wordSelectorCache.set(source, selectors);
    }
    if (!selectors.has(name)) selectors.set(name, source.filter(predicate));
    return selectors.get(name);
  }

  const dueWords = (source = allWords(), direction = window.MilaFSRS.directionForMode(
    ui.studioDraft?.mode,
    state.settings?.defaultMode === "ar-he" ? "ar-he" : "he-ar"
  )) => {
    const now = Date.now();
    let cached = dueWordsCache.get(source);
    if (!cached) {
      cached = new Map();
      dueWordsCache.set(source, cached);
    }
    const previous = cached.get(direction);
    // A short TTL keeps repeated dashboard calculations cheap without hiding
    // a card that becomes due while the learner is on the page.
    if (previous && now - previous.computedAt < 750) return previous.words;
    const result = source.filter(word => {
      const dueAt = window.MilaFSRS.getDueAt(progressOf(word.id), direction);
      return dueAt > 0 && dueAt <= now;
    });
    cached.set(direction, { computedAt: now, words: result });
    return result;
  };

  const weakWords = (source = allWords()) => selectWordsCached("weak", source, word => {
    const progress = progressOf(word.id);
    const attempts = Number(progress.attempts) || 0;
    return attempts > 0 && (Number(progress.correct) || 0) / attempts < 0.7;
  });
  const mistakeWords = (source = allWords()) => {
    const ids = new Set(state.mistakes.map(mistake => mistake.wordId));
    return selectWordsCached("mistakes", source, word =>
      ids.has(word.id) || (Number(progressOf(word.id).mistakes) || 0) > 0
    );
  };
  const favoriteWords = (source = allWords()) =>
    selectWordsCached("favorites", source, word => Boolean(progressOf(word.id).favorite));
  const masteredWords = (source = allWords()) =>
    selectWordsCached("mastered", source, word => Boolean(progressOf(word.id).mastered));
  const newWords = (source = allWords()) =>
    selectWordsCached("new", source, word => !(Number(progressOf(word.id).attempts) || 0));
  const expandedWords = (source = allWords()) =>
    selectWordsCached("expanded", source, word => word.source === "expanded" || (Array.isArray(word.expandedTopics) && word.expandedTopics.length > 0));

  /**
   * Build a read-only snapshot for smart recommendations. Existing modules remain
   * owners of vocabulary, progress, adaptive cards, and expressions; this module
   * only receives their current values and never stores a competing copy.
   */
  function getSmartLearningContext() {
    let adaptiveState = null;
    try { adaptiveState = JSON.parse(localStorage.getItem("mila-yaelnet-adaptive-v1") || "null"); }
    catch { adaptiveState = null; }
    const expressionSnapshot = expressionUI?.getSnapshot?.();
    return {
      words: allWords(), progress: state.progress, adaptiveState,
      mistakes: state.mistakes, learningEvents: state.learningEvents || {},
      sessions: state.sessions || [], daily: state.daily,
      dueCount: dueWords().length,
      expressions: expressionSnapshot?.searchExpressions || [],
      lastLearningContext: state.settings?.smartLearning?.lastLearningContext || null,
      activeArea: ui.view
    };
  }

  const smartLearningModules = window.MilaSmartLearning || null;
  const smartAIClient = smartLearningModules?.aiClient?.createAIClient?.({
    getAccessToken: async () => window.MilaAuth?.getAccessToken?.() || null,
    localFallback: (task, input) =>
      smartLearningModules.engine.createLocalAIResult(task, input, getSmartLearningContext())
  }) || null;
  const smartLearningUI = smartLearningModules?.createSmartLearningUI
    ? smartLearningModules.createSmartLearningUI({
      engine: smartLearningModules.engine, aiClient: smartAIClient,
      root: document, getContext: getSmartLearningContext,
      getPreferences: () => state.settings?.smartLearning || {},
      onSavePreferences: (preferences) => {
        state.settings.smartLearning = { ...(state.settings.smartLearning || {}), ...preferences };
        return persist();
      },
      onStartSession: (config) => startStudioSession({ ...ui.studioDraft, ...config }),
      onDispatch: (action, dataset) => handleAction(action, { dataset }),
      onNavigate: async (target) => {
        navigate(target.view, target);
        if (target.view === "expressions" && target.expressionId) {
          const moduleUI = await ensureExpressionUI();
          if (ui.view === "expressions") render();
          return moduleUI.handleAction("expression-open", { dataset: { expressionId: target.expressionId } });
        }
        return true;
      },
      onToast: (message) => toast(message),
      now: () => new Date().toISOString()
    })
    : null;

  function persist() {
    // State mutations invalidate only derived views; the saved learning schema
    // and localStorage key remain unchanged.
    invalidateDerivedCaches();
    const ok = STORE.saveState(state, localStorage);
    if (!ok) {
      window.MilaErrorMonitor?.captureException?.(new Error("Local learning state persistence failed"), { area: "storage", action: "save-main-state" });
      toast("تعذر حفظ البيانات. قد تكون مساحة المتصفح ممتلئة؛ صدّر نسخة احتياطية.", "error");
    }
    return ok;
  }

  function captureLearningCheckpoint(wordIds = []) {
    return {
      progress: wordIds.map(id => [id, state.progress[id] ? { ...state.progress[id] } : null]),
      daily: { ...state.daily },
      mistakes: state.mistakes.slice(),
      adaptiveEventIds: { ...(state.adaptiveEventIds || {}) },
      learningEvents: { ...(state.learningEvents || {}) },
      sessions: state.sessions.slice(),
      lastSessionSummary: state.lastSessionSummary,
      session: ui.session ? JSON.parse(JSON.stringify(ui.session)) : null
    };
  }

  function restoreLearningCheckpoint(checkpoint) {
    for (const [id, value] of checkpoint.progress) {
      if (value) state.progress[id] = value;
      else delete state.progress[id];
    }
    state.daily = checkpoint.daily;
    state.mistakes = checkpoint.mistakes;
    state.adaptiveEventIds = checkpoint.adaptiveEventIds;
    state.learningEvents = checkpoint.learningEvents;
    state.sessions = checkpoint.sessions;
    state.lastSessionSummary = checkpoint.lastSessionSummary;
    ui.session = checkpoint.session;
  }

  function toast(message, kind = "success") {
    const node = $("toast");
    if (!node) return;
    node.textContent = message;
    node.className = "toast " + (kind === "error" ? "error" : "success");
    node.hidden = false;
    clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(() => { node.hidden = true; }, 3400);
  }

  function setTheme(theme) {
    state.settings.theme = theme === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = state.settings.theme;
    persist();
  }

  function applySettings() {
    setThemeWithoutSave();
    const focus = Boolean(state.settings.focusMode);
    document.body.classList.toggle("focus-mode", focus);
    document.body.classList.toggle("large-text", Boolean(state.settings.largeText));
    let exit = $("focusExit");
    if (focus && !exit) {
      exit = document.createElement("button");
      exit.id = "focusExit";
      exit.type = "button";
      exit.className = "focus-exit";
      exit.textContent = "إنهاء وضع التركيز";
      exit.addEventListener("click", () => {
        state.settings.focusMode = false;
        persist();
        render();
      });
      document.body.appendChild(exit);
    } else if (!focus && exit) {
      exit.remove();
    }
  }

  function setThemeWithoutSave() {
    document.documentElement.dataset.theme = state.settings.theme === "dark" ? "dark" : "light";
  }

  function formatDate(value) {
    if (!value) return "—";
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return "—";
    return dateFormatter.format(timestamp);
  }

  function formatDuration(seconds) {
    const s = Math.max(0, Number(seconds) || 0);
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }

  function stats() {
    const now = Date.now();
    if (statsCache && now < statsCacheUntil) return statsCache;
    const words = allWords();
    const direction = window.MilaFSRS.directionForMode(
      ui.studioDraft?.mode,
      state.settings?.defaultMode === "ar-he" ? "ar-he" : "he-ar"
    );
    let attempted = 0;
    let correct = 0;
    let mastered = 0;
    let due = 0;
    let weak = 0;
    let favorites = 0;
    let expanded = 0;
    // One pass replaces three separate array filters plus the main totals loop.
    for (const word of words) {
      const progress = progressOf(word.id);
      const attempts = Number(progress.attempts) || 0;
      attempted += attempts;
      correct += Number(progress.correct) || 0;
      if (progress.mastered) mastered += 1;
      if (progress.favorite) favorites += 1;
      if (attempts > 0 && (Number(progress.correct) || 0) / attempts < 0.7) weak += 1;
      const dueAt = window.MilaFSRS.getDueAt(progress, direction);
      if (dueAt > 0 && dueAt <= now) due += 1;
      if (word.source === "expanded" || (Array.isArray(word.expandedTopics) && word.expandedTopics.length > 0)) expanded += 1;
    }
    statsCache = {
      words: words.length,
      attempted,
      correct,
      accuracy: attempted ? Math.round(correct / attempted * 100) : 0,
      mastered, due, weak, favorites, expanded,
      sessions: state.sessions.length
    };
    statsCacheUntil = now + 5000;
    return statsCache;
  }

  function renderShell() {
    // The adaptive navigation item is injected separately and has no data-view
    // attribute, so clear its active state whenever the platform renders.
    $("adaptiveNavButton")?.classList.remove("active");
    for (const button of viewNavButtons) {
      button.classList.toggle("active", button.dataset.view === ui.view);
    }
    const names = {
      dashboard: "الرئيسية", stages: "المراحل التعليمية", studio: "مختبر التدريب",
      library: "مكتبة الكلمات", review: "مركز المراجعة", analytics: "التحليلات والأداء",
      expressions: "مكتبة التعابير", "reading-lab": "مختبر النصوص", settings: "الإعدادات والنسخ", stage: stageById(ui.stageId)?.title || "المرحلة"
    };
    $("breadcrumbTitle").textContent = names[ui.view] || names.stage;
    $("stageNavCount").textContent = String(CATALOG.stages.length);
    $("libraryNavCount").textContent = String(allWords().length);
    $("reviewNavCount").textContent = String(state.mistakes.length);
    const today = localDate();
    const yesterday = localDate(new Date(Date.now() - 86400000));
    $("streakCount").textContent = String(state.daily.lastDate === today || state.daily.lastDate === yesterday ? (state.daily.streak || 0) : 0);
    const stageNav = $("stageNav");
    if (stageNavRevision !== derivedVersion) {
      stageNav.innerHTML = CATALOG.stages.map(stage => {
        const accuracy = stageAccuracy(stage.id);
        return `<button type="button" class="stage-nav-item" data-action="open-stage" data-stage-id="${esc(stage.id)}">
          <span class="stage-nav-number">${stage.number}</span><span>${esc(stage.title)}</span><small class="stage-nav-progress">${accuracy.accuracy}%</small>
        </button>`;
      }).join("");
      stageNavRevision = derivedVersion;
    }
    for (const button of Array.from(stageNav.children || [])) {
      button.classList.toggle("active", ui.view === "stage" && button.dataset.stageId === ui.stageId);
    }
  }

  function statCard(label, value, icon, note, trend = "") {
    return `<article class="stat-card">
      <div class="stat-top"><span>${esc(label)}</span><span class="stat-icon">${icon}</span></div>
      <strong class="stat-value">${esc(value)}</strong>
      <span class="stat-note">${trend ? '<span class="stat-trend">' + esc(trend) + '</span> · ' : ""}${esc(note)}</span>
    </article>`;
  }

  function pageHead(eyebrow, title, subtitle, actions = "") {
    return `<div class="page-head"><div><div class="eyebrow">${esc(eyebrow)}</div><h1 class="page-title">${esc(title)}</h1><p class="page-subtitle">${esc(subtitle)}</p></div><div class="page-actions">${actions}</div></div>`;
  }

  function emptyState(icon, title, copy, action = "") {
    return `<div class="empty-state"><div class="empty-icon">${icon}</div><strong>${esc(title)}</strong><p>${esc(copy)}</p>${action}</div>`;
  }

  function progressTrack(percent, extraClass = "") {
    return `<div class="progress-track"><div class="progress-fill ${extraClass}" style="width:${clamp(percent, 0, 100)}%"></div></div>`;
  }

  function renderDashboard() {
    const s = stats();
    const goal = Math.max(1, Number(state.settings.dailyGoal) || 10);
    const todayCompleted = state.daily.lastDate === localDate() ? Number(state.daily.completed) || 0 : 0;
    const goalPercent = Math.round(Math.min(100, todayCompleted / goal * 100));
    const due = dueWords().slice(0, 5);
    const latest = state.sessions.slice(-5).reverse();
    const stageCards = CATALOG.stages.map((stage) => {
      const words = stageWords(stage.id);
      const a = stageAccuracy(stage.id);
      const mastered = stageMasteredCount(stage.id);
      return `<article class="stage-card">
        <div class="stage-card-top"><span class="stage-number">${stage.number}</span><span class="stage-state">${a.attempted ? "قيد الدراسة" : "لم تبدأ بعد"}</span></div>
        <h3>${esc(stage.title)}</h3><p>${esc(stage.subtitle)}</p>
        ${progressTrack(words.length ? mastered / words.length * 100 : 0)}
        <div class="progress-meta"><span>${mastered} / ${words.length} كلمات متقنة</span><span>${a.accuracy}% دقة</span></div>
        <div class="stage-metrics"><span><strong>${a.attempted}</strong> إجابة</span><span><strong>${stageMistakes(stage.id).length}</strong> أخطاء</span><span><strong>${words.length}</strong> كلمة</span></div>
        <div class="stage-card-actions"><button class="button button-secondary button-small" data-action="open-stage" data-stage-id="${esc(stage.id)}">مساحة المرحلة</button><button class="button button-primary button-small" data-action="stage-quiz" data-stage-id="${esc(stage.id)}">ابدأ اختبارًا</button></div>
      </article>`;
    }).join("");
    const dueMarkup = due.length ? `<div class="due-list">${due.map((w) => `<div class="due-item"><span class="hebrew-chip" lang="he" dir="rtl">${esc(w.he)}</span><div class="due-meaning"><strong lang="ar" dir="rtl">${esc(w.ar)}</strong><small>${esc(w.stageTitle || "كلمات إضافية")}</small></div><span class="due-flag">مستحقة</span></div>`).join("")}</div><div class="form-actions"><button class="button button-soft button-small" data-action="practice-source" data-source="due">ابدأ مراجعة المستحق</button></div>` : emptyState("↻", "لا توجد مراجعات مستحقة", "سيظهر هنا ما يحين موعد مراجعته حسب تقدمك.");
    const history = latest.length ? `<div class="history-list">${latest.map((item) => `<div class="history-row"><div><strong>${esc(item.title || "جلسة تدريب")}</strong><small>${formatDate(item.finishedAt)} · ${item.total || 0} سؤال</small></div><span class="badge ${item.accuracy >= 75 ? "badge-green" : "badge-gold"}">${item.accuracy || 0}%</span></div>`).join("")}</div>` : emptyState("◷", "لا توجد جلسات بعد", "ابدأ جلسة قصيرة لتظهر نتائجك وسجلّك هنا.");
    $("appView").innerHTML = `
      ${pageHead("YOUR LEARNING DESK", "مرحبًا بك في مساحة מילה", "تضم مكتبة مילה الآن 1,400 مفردة أكاديمية مع المعاني والأمثلة والجذور المتاحة. ابدأ من المراحل التعليمية أو استكشف المكتبة كاملة.", '<button class="button button-primary" data-action="open-studio">✳ إنشاء تمرين مخصص</button>')}
      ${smartLearningUI ? smartLearningUI.renderDashboardPanel() : ""}
      <section class="dashboard-hero"><div class="hero-content">
        <div class="hero-kicker">YOUR NEXT LEVEL STARTS HERE</div><h2 class="hero-title">مكتبتك الأكاديمية جاهزة للتعلّم</h2>
        <p class="hero-copy">بين يديك 1,400 مفردة مرتبة في 18 مرحلة، مع أمثلة بالعبرية وترجمتها العربية. تقدّمك الشخصي يبدأ من الصفر ويُحفظ بشكل مستقل.</p>
        <div class="hero-actions"><button class="button button-primary" data-view="stages">ابدأ التعلّم من المراحل ↗</button><button class="button button-secondary" data-view="settings">إعدادات المزامنة</button></div>
      </div></section>
      <section class="stats-grid">
        ${statCard("إجمالي المفردات", s.words, "◇", "في المكتبة الحالية")}
        ${statCard("الإجابات الصحيحة", s.correct, "✓", "من أصل " + s.attempted + " إجابة")}
        ${statCard("دقة الإجابات", s.accuracy + "%", "◎", "مؤشر تدريبي وليس علامة رسمية")}
        ${statCard("كلمات متقنة", s.mastered, "✦", s.due + " مراجعة مستحقة", s.weak + " كلمة ضعيفة")}
      </section>
      <div class="dashboard-layout">
        <div class="stack">
          <section class="panel-card">
            <div class="panel-heading"><div><h2>هدفك اليومي</h2><p>خطوة صغيرة يوميًا أفضل من جلسة طويلة متباعدة</p></div><span class="badge badge-gold">${todayCompleted >= goal ? "اكتمل الهدف" : "هدف اليوم"}</span></div>
            <div class="goal-layout"><div class="goal-ring" style="--goal:${goalPercent}%"><div class="goal-ring-inner"><strong>${goalPercent}%</strong><small>من الهدف</small></div></div><div class="goal-copy"><strong>${todayCompleted} من ${goal} إجابة اليوم</strong><p>${goalPercent >= 100 ? "أحسنت. حافظ على الاستمرارية." : "أكمل بعض الأسئلة للوصول إلى هدفك اليومي."}</p>${progressTrack(goalPercent)}<div class="progress-meta"><span>هدف يومي ${goal} سؤال</span><button class="link-button" data-view="settings">تعديل الهدف</button></div></div></div>
          </section>
          <section class="panel-card"><div class="panel-heading"><div><h2>مراحلك التعليمية</h2><p>كل مرحلة مساحة مراجعة واختبار مستقلة</p></div><button class="link-button" data-view="stages">عرض جميع المراحل ←</button></div><div class="stage-grid">${stageCards}</div></section>
          <section class="panel-card"><div class="panel-heading"><div><h2>آخر الجلسات</h2><p>تتبّع تطور الدقة وعدد الأسئلة مع الوقت</p></div><button class="link-button" data-view="analytics">التحليلات ←</button></div>${history}</section>
        </div>
        <div class="stack">
          <section class="panel-card"><div class="panel-heading"><div><h2>المراجعة المستحقة</h2><p>كلمات حان موعد استرجاعها</p></div><span class="badge badge-red">${s.due}</span></div>${dueMarkup}</section>
          <section class="panel-card"><div class="panel-heading"><div><h2>اختصارات ذكية</h2><p>انتقل مباشرة إلى نوع المراجعة المطلوب</p></div></div>
            <div class="stack">
              <button class="button button-secondary" data-action="practice-source" data-source="weak">⌁ تدريب الكلمات الضعيفة <span class="badge badge-red">${s.weak}</span></button>
              <button class="button button-secondary" data-action="practice-source" data-source="mistakes">↻ إعادة الكلمات الخاطئة</button>
              <button class="button button-secondary" data-action="practice-source" data-source="favorites">★ الكلمات المفضلة</button>
              <button class="button button-secondary" data-action="practice-source" data-source="new">＋ كلمات لم تُدرس بعد</button>
            </div>
          </section>
          <section class="panel-card"><div class="panel-heading"><div><h2>معلومة مهمة</h2><p>عن طريقة عمل المنصة</p></div><span class="badge badge-blue">محلي</span></div><p class="page-subtitle">تُحفظ بياناتك على هذا المتصفح. استخدم النسخ الاحتياطي في الإعدادات لنقل تقدمك إلى جهاز آخر؛ لا توجد مزامنة تلقائية بين الأجهزة في هذه النسخة.</p></section>
        </div>
      </div>`;
  }

  function renderStages() {
    const cards = CATALOG.stages.map((stage) => {
      const words = stageWords(stage.id);
      const a = stageAccuracy(stage.id);
      const mastered = stageMasteredCount(stage.id);
      return `<article class="stage-card">
        <div class="stage-card-top"><span class="stage-number">${stage.number}</span><span class="badge badge-gold">${words.length} مفردة</span></div>
        <h3>${esc(stage.title)}</h3><p>${esc(stage.description)}</p>
        ${progressTrack(mastered / Math.max(1, words.length) * 100)}
        <div class="progress-meta"><span>${mastered} كلمات متقنة</span><span>${a.accuracy}% دقة · ${a.attempted} إجابة</span></div>
        <div class="stage-card-actions"><button class="button button-secondary" data-action="open-stage" data-stage-id="${esc(stage.id)}">افتح مساحة المرحلة</button><button class="button button-primary" data-action="stage-quiz" data-stage-id="${esc(stage.id)}">اختبار مستقل</button></div>
      </article>`;
    }).join("");
    $("appView").innerHTML = `
      ${pageHead("LEARNING PATH", "المراحل التعليمية", `مسار تعلّم يضم ${OFFICIAL.length.toLocaleString("ar")} مفردة موزعة على ${CATALOG.stages.length} مرحلة بحسب النوع اللغوي.`, '<button class="button button-primary" data-action="open-studio">✳ مختبر التدريب</button>')}
      <section class="stats-grid">
        ${statCard("عدد المراحل", CATALOG.stages.length, "▤", "المراحل المعرفة حاليًا")}
        ${statCard("مفردات المراحل", OFFICIAL.length, "◇", "المفردات الرسمية الموزعة على المراحل")}
        ${statCard("أخطاء مسجلة", state.mistakes.length, "↻", "تظل مرتبطة بكلمتها ومرحلتها")}
        ${statCard("جلسات تدريب", state.sessions.length, "◷", "محفوظة محليًا")}
      </section>
      <section class="stage-grid">${cards}</section>
      <div class="helper-note" style="margin-top:18px">تُقسّم المفردات إلى مراحل متخصصة، ويمكنك التدرب على كل مرحلة أو بناء جلسة مخصصة من المكتبة كاملة.</div>`;
  }

  function stageTabsMarkup() {
    const tabs = [["words","المفردات"],["study","بطاقات الدراسة"],["quiz","اختبار المرحلة"],["due","المستحقة"],["review","أخطاء المرحلة"],["favorites","المفضلة"],["stats","إحصاءات المرحلة"]];
    return `<div class="stage-tabs" role="tablist">${tabs.map(([id,label]) => `<button type="button" role="tab" aria-selected="${ui.stageTab === id}" class="stage-tab ${ui.stageTab === id ? "active" : ""}" data-action="stage-tab" data-tab="${id}">${label}</button>`).join("")}</div>`;
  }

  function wordListMarkup(words, options = {}) {
    if (!words.length) return emptyState("◇", options.emptyTitle || "لا توجد كلمات هنا", options.emptyCopy || "اختر مصدرًا آخر أو أضف كلمات جديدة.");

    // Bound the number of rendered rows. Filtering still runs against the full
    // source list before this function, so search, stage and review semantics
    // are unchanged while the DOM stays responsive on large libraries.
    const pageSize = 40;
    const totalPages = Math.max(1, Math.ceil(words.length / pageSize));
    const page = clamp(Number(ui.wordListPage) || 1, 1, totalPages);
    ui.wordListPage = page;
    const firstIndex = (page - 1) * pageSize;
    const visibleWords = words.slice(firstIndex, firstIndex + pageSize);

    const rows = visibleWords.map((word) => {
      const p = progressOf(word.id);
      const attempts = Number(p.attempts) || 0;
      const rate = attempts ? Math.round((Number(p.correct) || 0) / attempts * 100) : 0;
      return `<article class="word-row">
        <div><div class="word-he" lang="he" dir="rtl">${esc(word.he)}</div><div class="word-meta">${esc(word.category || (word.source === "extra" ? "إضافية" : "مفردة"))}</div>${word.root ? `<div class="word-meta">الجذر: ${esc(word.root)}</div>` : ""}</div>
        <div class="word-ar" lang="ar" dir="rtl"><div>${esc(word.ar)}</div><div class="word-example"><span lang="he" dir="rtl">${esc(word.exampleHe || "")}</span><span lang="ar" dir="rtl">${esc(word.exampleAr || "")}</span></div></div>
        <div class="word-meta">${esc(word.level || (word.source === "extra" ? "شخصية" : "أساسي"))}</div>
        <div class="word-progress"><small>${attempts ? rate + "% إتقان" : "جديدة"}</small>${progressTrack(rate)}</div>
        <div class="word-actions">
          <button class="icon-action ${p.favorite ? "is-active" : ""}" title="المفضلة" data-action="toggle-favorite" data-word-id="${esc(word.id)}">★</button>
          <button class="icon-action ${p.mastered ? "is-active" : ""}" title="${p.mastered ? "إلغاء الإتقان" : "تحديد كمتقنة"}" data-action="toggle-mastered" data-word-id="${esc(word.id)}">✓</button>
          <button class="icon-action" title="اشرح الكلمة بمساعدة Mila" aria-label="اشرح ${esc(word.he)} بمساعدة Mila" data-action="smart-ai-explain" data-word-id="${esc(word.id)}">✦</button>
          <button class="icon-action" title="نطق الكلمة" data-action="speak" data-word-id="${esc(word.id)}">◖</button>
          ${word.source === "extra" ? `<button class="icon-action" title="تعديل" data-action="edit-extra" data-word-id="${esc(word.id)}">✎</button><button class="icon-action" title="حذف" data-action="delete-extra" data-word-id="${esc(word.id)}">×</button>` : ""}
        </div>
      </article>`;
    }).join("");

    const lastIndex = Math.min(firstIndex + visibleWords.length, words.length);
    const pagination = totalPages > 1
      ? `<nav class="toolbar word-list-pagination" aria-label="التنقل بين صفحات الكلمات">
          <span class="badge badge-neutral" aria-live="polite">يعرض ${firstIndex + 1}–${lastIndex} من ${words.length} مفردة · الصفحة ${page} من ${totalPages}</span>
          <div class="toolbar-group">
            <button class="button button-secondary button-small" type="button" data-action="word-list-page" data-page="${page - 1}" ${page <= 1 ? "disabled" : ""}>السابق</button>
            <button class="button button-secondary button-small" type="button" data-action="word-list-page" data-page="${page + 1}" ${page >= totalPages ? "disabled" : ""}>التالي</button>
          </div>
        </nav>`
      : "";

    return `${pagination}<div class="word-list">${rows}</div>`;
  }

  function renderStage() {
    const stage = stageById(ui.stageId);
    if (!stage) { ui.view = "stages"; render(); return; }
    const words = stageWords(stage.id);
    const a = stageAccuracy(stage.id);
    const mastered = stageMasteredCount(stage.id);
    let body = "";
    if (ui.stageTab === "words") {
      const search = ui.stageSearch || "";
      const filtered = ENGINE.filterWords(words, state.progress, { stageId: stage.id, search });
      body = `<div class="toolbar"><div class="search-control"><input class="control" data-input="stage-search" value="${esc(search)}" placeholder="ابحث في كلمات هذه المرحلة فقط"></div><div class="toolbar-group"><button class="button button-secondary button-small" data-action="practice-stage-source" data-stage-id="${esc(stage.id)}">اختبار مفردات المرحلة</button><button class="button button-soft button-small" data-action="stage-tab" data-tab="favorites">المفضلة</button></div></div>${wordListMarkup(filtered)}</div>`;
    } else if (ui.stageTab === "study") {
      const word = words[ui.studyIndex % Math.max(1, words.length)];
      body = words.length ? `<div class="flashcard"><div class="question-kicker">STAGE ${stage.number} · STUDY CARD ${ui.studyIndex + 1} / ${words.length}</div><div class="question-prompt" lang="he" dir="rtl">${esc(word.he)}</div>${ui.studyFlipped ? `<div class="flashcard-back">${esc(word.ar)}</div><span class="badge badge-green">المعنى الصحيح</span>` : '<p class="question-hint">حاول تذكر المعنى قبل إظهاره</p>'}<div class="form-actions"><button class="button button-secondary" data-action="flip-card">${ui.studyFlipped ? "إخفاء المعنى" : "إظهار المعنى"}</button><button class="button button-primary" data-action="next-card">البطاقة التالية →</button><button class="icon-action ${progressOf(word.id).favorite ? "is-active" : ""}" data-action="toggle-favorite" data-word-id="${esc(word.id)}">★</button><button class="icon-action" data-action="speak" data-word-id="${esc(word.id)}">◖</button></div></div>` : emptyState("◇","لا توجد مفردات","أضف مفردات المرحلة أولًا.");
    } else if (ui.stageTab === "quiz") {
      body = `<div class="empty-hero"><div class="empty-icon">✳</div><h3>اختبار مستقل لهذه المرحلة</h3><p>ستكون الأسئلة من مفردات ${esc(stage.title)} فقط. أما المشتّتات فتُختار من بنك الكلمات الأوسع لتكون الخيارات أكثر تنوعًا دون تغيير نطاق الأسئلة.</p><button class="button button-primary" data-action="practice-stage-source" data-stage-id="${esc(stage.id)}">ابدأ الاختبار الآن</button><button class="button button-secondary" data-action="open-studio-stage" data-stage-id="${esc(stage.id)}">تخصيص إعدادات الاختبار</button></div>`;
    } else if (ui.stageTab === "due") {
      const due = dueWords(words);
      body = `${due.length ? '<div class="toolbar"><span class="badge badge-red">' + due.length + ' مراجعة مستحقة</span><button class="button button-primary button-small" data-action="practice-stage-source" data-stage-id="' + esc(stage.id) + '" data-source="due">اختبر المستحق</button></div>' : ""}${wordListMarkup(due,{emptyTitle:"لا توجد مراجعات مستحقة في هذه المرحلة",emptyCopy:"ستظهر الكلمة هنا عندما يحين موعد استعادتها حسب جدول المراجعة."})}`;
    } else if (ui.stageTab === "review") {
      const mistakes = stageMistakes(stage.id);
      const ids = new Set(mistakes.map((m) => m.wordId));
      const review = mistakeWords(words);
      body = `${review.length ? '<div class="toolbar"><span class="badge badge-red">' + review.length + ' كلمة تحتاج إعادة مراجعة</span><button class="button button-primary button-small" data-action="practice-stage-source" data-stage-id="' + esc(stage.id) + '" data-source="mistakes">اختبر الأخطاء فقط</button></div>' : ""}${wordListMarkup(review,{emptyTitle:"هذه المرحلة بلا أخطاء مسجلة",emptyCopy:"الإجابات الخاطئة ستظهر هنا تلقائيًا بعد الاختبارات."})}`;
    } else if (ui.stageTab === "favorites") {
      body = wordListMarkup(favoriteWords(words), { emptyTitle: "لم تضف مفضلات بعد", emptyCopy: "اضغط على النجمة بجوار الكلمة لحفظها هنا." });
    } else {
      body = `<div class="stats-grid">${statCard("مفردات المرحلة",words.length,"◇","الكلمات الرسمية في هذه المرحلة")}${statCard("إجابات",a.attempted,"✓","إجابات من هذه المرحلة فقط")}${statCard("دقة",a.accuracy+"%","◎","صحة إجابات هذه المرحلة")}${statCard("متقنة",mastered,"✦","من إجمالي "+words.length+" كلمة")}</div><div class="panel-card"><div class="panel-heading"><h2>تقدم إتقان المرحلة</h2><span class="badge badge-gold">${Math.round(mastered/Math.max(1,words.length)*100)}%</span></div>${progressTrack(mastered/Math.max(1,words.length)*100)}<div class="progress-meta"><span>${mastered} متقنة</span><span>${words.length-mastered} لم تتقن بعد</span></div><div class="section-divider"></div><div class="history-list"><div class="history-row"><strong>الأخطاء المسجلة</strong><span>${stageMistakes(stage.id).length}</span></div><div class="history-row"><strong>الكلمات المفضلة</strong><span>${favoriteWords(words).length}</span></div><div class="history-row"><strong>المراجعات المستحقة</strong><span>${dueWords(words).length}</span></div></div></div>`;
    }
    $("appView").innerHTML = `
      ${pageHead(`STAGE WORKSPACE · ${stage.number}`, stage.title, stage.description, '<button class="button button-primary" data-action="open-studio-stage" data-stage-id="' + esc(stage.id) + '">✳ تمرين مخصص</button>')}
      <section class="stats-grid">${statCard("عدد المفردات",words.length,"◇","في هذه المرحلة فقط")}${statCard("الإجابات",a.attempted,"✓","سجل المرحلة")}${statCard("الدقة",a.accuracy+"%","◎","لا تشمل المراحل الأخرى")}${statCard("المراجعة",stageMistakes(stage.id).length,"↻","أخطاء هذه المرحلة")}</section>
      ${stageTabsMarkup()}<section class="stack">${body}</section>`;
  }

  function renderStudio() {
    const draft = ui.studioDraft;
    const selectedStages = draft.stageIds || [];
    const stageOptions = CATALOG.stages.map((stage) => `<label class="check-row stage-check"><input type="checkbox" data-config="stageIds" value="${esc(stage.id)}" ${selectedStages.includes(stage.id) ? "checked" : ""}><span>${esc(stage.title)}</span></label>`).join("");
    const presets = [
      ["quick","تدريب سريع","10 أسئلة · خيارات متعددة"],
      ["weak","الكلمات الضعيفة","اختبار موجّه للأخطاء المتكررة"],
      ["exam","محاكاة اختبار","20 سؤالًا · مؤقت 30 ثانية"],
      ["reverse","عربي إلى عبري","استرجاع عكسي"],
      ["due","المراجعة المستحقة","الكلمات التي حان موعدها"]
    ];
    const userPresets = Array.isArray(state.settings.presets) ? state.settings.presets : [];
    $("appView").innerHTML = `
      ${pageHead("PERSONALIZED PRACTICE ENGINE", "مختبر التدريب", "صمّم تمرينًا متخصصًا من الكلمات التي تختارها. نطاق الأسئلة منفصل عن بنك المشتّتات؛ لذلك يمكن أن تختبر مجموعة صغيرة بخيارات مأخوذة من المكتبة كاملة.", '<button class="button button-secondary" data-action="show-shortcuts">⌨ اختصارات لوحة المفاتيح</button>')}
      <div class="stack">
        <section class="form-card"><div class="panel-heading"><div><h3>قوالب جاهزة</h3><p>ابدأ بقالب ثم عدّل إعداداته</p></div><span class="badge badge-gold">SMART PRESETS</span></div><div class="stage-grid">${presets.map(([id,title,copy]) => `<button class="stage-card" type="button" data-action="preset" data-preset="${id}" style="text-align:right"><div class="stage-card-top"><span class="stage-number">✳</span><span class="badge badge-neutral">جاهز</span></div><h3>${title}</h3><p>${copy}</p></button>`).join("")}</div></section>
        ${userPresets.length ? '<section class="panel-card"><div class="panel-heading"><div><h2>قوالبي المحفوظة</h2><p>إعداداتك المخصصة التي تريد استخدامها مرة أخرى</p></div><span class="badge badge-neutral">' + userPresets.length + '</span></div><div class="toolbar-group">' + userPresets.map((preset) => '<div class="history-row" style="flex:1;min-width:210px"><strong>' + esc(preset.name) + '</strong><div class="toolbar-group"><button class="button button-secondary button-small" data-action="apply-saved-preset" data-preset-id="' + esc(preset.id) + '">تطبيق</button><button class="icon-action" title="حذف القالب" data-action="delete-saved-preset" data-preset-id="' + esc(preset.id) + '">×</button></div></div>').join('') + '</div></section>' : ''}
        <form id="studioForm" class="form-card">
          <h3>1. اختر مصدر الكلمات</h3><p>هذه الكلمات هي التي ستظهر كأسئلة. لن يتم إدخال كلمات خارج المصدر المحدد ضمن الأسئلة.</p>
          <div class="form-grid three">
            <div class="field"><label for="sourceSelect">مجموعة الأسئلة</label><select class="control" id="sourceSelect" name="source">
              <option value="all" ${draft.source==="all"?"selected":""}>كل المكتبة</option>
              <option value="stage" ${draft.source==="stage"?"selected":""}>مرحلة محددة</option>
              <option value="selected-stages" ${draft.source==="selected-stages"?"selected":""}>مراحل متعددة</option>
              <option value="extra" ${draft.source==="extra"?"selected":""}>الكلمات الإضافية</option>
              <option value="expanded" ${draft.source==="expanded"?"selected":""}>المفردات الموسّعة</option>
              <option value="weak" ${draft.source==="weak"?"selected":""}>الكلمات الضعيفة</option>
              <option value="due" ${draft.source==="due"?"selected":""}>المراجعات المستحقة</option>
              <option value="mistakes" ${draft.source==="mistakes"?"selected":""}>الأخطاء السابقة</option>
              <option value="favorites" ${draft.source==="favorites"?"selected":""}>الكلمات المفضلة</option>
              <option value="new" ${draft.source==="new"?"selected":""}>كلمات جديدة</option>
            </select></div>
            <div class="field"><label for="modeSelect">نمط التدريب</label><select class="control" id="modeSelect" name="mode">
              <option value="he-ar" ${draft.mode==="he-ar"?"selected":""}>اختيار متعدد · عبري ← عربي</option>
              <option value="ar-he" ${draft.mode==="ar-he"?"selected":""}>اختيار متعدد · عربي ← عبري</option>
              <option value="typed-he-ar" ${draft.mode==="typed-he-ar"?"selected":""}>كتابة الإجابة · عبري ← عربي</option>
              <option value="typed-ar-he" ${draft.mode==="typed-ar-he"?"selected":""}>كتابة الإجابة · عربي ← عبري</option>
              <option value="flashcards" ${draft.mode==="flashcards"?"selected":""}>بطاقات تعليمية</option>
              <option value="matching" ${draft.mode==="matching"?"selected":""}>مطابقة أزواج</option>
            </select></div>
            <div class="field"><label for="countSelect">عدد الأسئلة</label><select class="control" id="countSelect" name="count">
              <option value="5" ${draft.count==5?"selected":""}>5 أسئلة</option><option value="10" ${draft.count==10?"selected":""}>10 أسئلة</option><option value="15" ${draft.count==15?"selected":""}>15 سؤالًا</option><option value="20" ${draft.count==20?"selected":""}>20 سؤالًا</option><option value="30" ${draft.count==30?"selected":""}>30 سؤالًا</option><option value="all" ${draft.count==="all"?"selected":""}>جميع الكلمات</option>
            </select></div>
          </div>
          <div id="singleStagePicker" class="advanced-panel" ${draft.source==="stage"?"":"hidden"}><strong class="field-label">اختر مرحلة واحدة فقط</strong><select id="singleStageSelect" name="stageId" class="control" style="margin-top:8px">${CATALOG.stages.map((stage)=>`<option value="${esc(stage.id)}" ${stage.id===(draft.stageId||ui.stageId)?"selected":""}>${esc(stage.title)}</option>`).join("")}</select></div>
          <div id="stagePicker" class="advanced-panel" ${draft.source==="selected-stages"?"":"hidden"}><strong class="field-label">المراحل الداخلة في مجموعة الأسئلة</strong><div class="stage-checks">${stageOptions}</div></div>
          <details class="advanced-panel" open><summary>2. إعدادات متقدمة للتحكم في صعوبة التمرين</summary><div class="advanced-content">
            <div class="form-grid four">
              <div class="field"><label for="difficultySelect">مستوى الصعوبة</label><select id="difficultySelect" class="control" name="difficulty"><option value="easy" ${draft.difficulty==="easy"?"selected":""}>سهل · خياران</option><option value="medium" ${draft.difficulty==="medium"?"selected":""}>متوسط · 3 خيارات</option><option value="hard" ${draft.difficulty==="hard"?"selected":""}>متقدم · 5 خيارات</option><option value="adaptive" ${draft.difficulty==="adaptive"?"selected":""}>متكيف مع الأداء</option><option value="custom" ${draft.difficulty==="custom"?"selected":""}>تحديد يدوي</option></select></div>
              <div class="field"><label for="optionCountSelect">عدد الخيارات</label><select id="optionCountSelect" class="control" name="optionCount"><option value="2" ${draft.optionCount==2?"selected":""}>2 خيارات</option><option value="3" ${draft.optionCount==3?"selected":""}>3 خيارات</option><option value="4" ${draft.optionCount==4?"selected":""}>4 خيارات</option><option value="5" ${draft.optionCount==5?"selected":""}>5 خيارات</option></select></div>
              <div class="field"><label for="timerSelect">الوقت لكل سؤال</label><select id="timerSelect" class="control" name="timerSeconds"><option value="0" ${draft.timerSeconds==0?"selected":""}>بدون مؤقت</option><option value="10" ${draft.timerSeconds==10?"selected":""}>10 ثوانٍ</option><option value="15" ${draft.timerSeconds==15?"selected":""}>15 ثانية</option><option value="20" ${draft.timerSeconds==20?"selected":""}>20 ثانية</option><option value="30" ${draft.timerSeconds==30?"selected":""}>30 ثانية</option><option value="45" ${draft.timerSeconds==45?"selected":""}>45 ثانية</option><option value="60" ${draft.timerSeconds==60?"selected":""}>60 ثانية</option></select></div>
              <div class="field"><label for="feedbackSelect">عرض التصحيح</label><select id="feedbackSelect" class="control" name="feedback"><option value="instant" ${draft.feedback==="instant"?"selected":""}>فوري بعد الإجابة</option><option value="end" ${draft.feedback==="end"?"selected":""}>في نهاية الجلسة</option></select></div>
            </div>
            <div class="form-grid three" style="margin-top:14px">
              <label class="check-row"><input type="checkbox" name="shuffle" ${draft.shuffle?"checked":""}> خلط ترتيب الأسئلة والخيارات</label>
              <label class="check-row"><input type="checkbox" name="noRepeat" ${draft.noRepeat?"checked":""}> منع تكرار الكلمة داخل الجلسة</label>
              <label class="check-row"><input type="checkbox" name="excludeMastered" ${draft.excludeMastered?"checked":""}> استبعاد الكلمات المتقنة</label>
            </div>
            <div class="form-grid two" style="margin-top:14px">
              <div class="field"><label for="distractorScope">مصدر الخيارات الخاطئة</label><select id="distractorScope" name="distractorScope" class="control"><option value="library" ${draft.distractorScope==="library"?"selected":""}>كل المكتبة (موصى به)</option><option value="question-source" ${draft.distractorScope==="question-source"?"selected":""}>من مجموعة الأسئلة فقط</option></select></div>
              <div class="field"><label>التكيف مع الأداء</label><div class="helper-note">في الوضع المتكيف يبدأ الاختبار بثلاثة خيارات؛ تصعب الأسئلة التالية بعد الإجابات الصحيحة وتتراجع عند تكرار الخطأ.</div></div>
            </div>
          </div></details>
          <div class="form-actions"><button class="button button-primary" type="submit">إنشاء جلسة التدريب ↗</button><button class="button button-secondary" type="button" data-action="save-preset">حفظ هذه الإعدادات</button><span class="session-footnote" id="studioAvailability"></span></div>
        </form>
        <section class="panel-card"><div class="panel-heading"><div><h2>ما الذي سيتغير حسب إعداداتك؟</h2><p>نطاق الأسئلة وعدد الخيارات والنمط والوقت لا يختلط بعضها ببعض</p></div></div><div class="stage-grid">
          <div class="stat-card"><div class="stat-top">النطاق</div><strong class="stat-value" style="font-size:16px">مجموعة أسئلة مستقلة</strong><span class="stat-note">مرحلة، مراحل، ضعيفة، مستحقة أو مكتبة كاملة.</span></div>
          <div class="stat-card"><div class="stat-top">المشتّتات</div><strong class="stat-value" style="font-size:16px">بنك منفصل</strong><span class="stat-note">إجابات خاطئة مأخوذة من مفردات أخرى غير مترادفة.</span></div>
          <div class="stat-card"><div class="stat-top">التصحيح</div><strong class="stat-value" style="font-size:16px">بالمعرّف لا بالموقع</strong><span class="stat-note">ترتيب الخيارات لا يغير نتيجة الإجابة.</span></div>
          <div class="stat-card"><div class="stat-top">النتائج</div><strong class="stat-value" style="font-size:16px">حسب الكلمة والمرحلة</strong><span class="stat-note">المراجعة والتحليلات تبقى مرتبطة بمصدرها.</span></div>
        </div></section>
      </div>`;
    updateStudioAvailability();
  }

  function updateStudioAvailability() {
    const select = $("sourceSelect");
    if (!select) return;
    const source = select.value;
    const base = allWords();
    let targets = selectWordsForSource(source);
    const exclude = Boolean($('studioForm')?.elements.excludeMastered?.checked);
    if (exclude) targets = targets.filter((w) => !progressOf(w.id).mastered);
    const label = $("studioAvailability");
    if (label) label.textContent = targets.length + " كلمة متاحة في النطاق المحدد · بنك المشتّتات " + (base.length) + " كلمة";
    const picker = $("stagePicker");
    const singlePicker = $("singleStagePicker");
    if (picker) picker.hidden = source !== "selected-stages";
    if (singlePicker) singlePicker.hidden = source !== "stage";
    const singleSelect = $("singleStageSelect");
    if (singleSelect) {
      singleSelect.innerHTML = CATALOG.stages.map((stage) => `<option value="${esc(stage.id)}" ${stage.id === (ui.studioDraft.stageId || ui.stageId) ? "selected" : ""}>${esc(stage.title)}</option>`).join("");
    }
  }

  function selectWordsForSource(source, stageId) {
    const words = allWords();
    switch (source) {
      case "stage": return stageWords(stageId || ui.stageId || CATALOG.stages[0]?.id);
      case "selected-stages": {
        // Stage arrays are already indexed; do not scan the entire 1,400-word
        // bank each time the student edits a custom exercise.
        return (ui.studioDraft.stageIds || []).flatMap(id => stageWords(id));
      }
      case "extra": return selectWordsCached("extra", words, word => word.source === "extra");
      case "expanded": return expandedWords(words);
      case "weak": return weakWords(words);
      case "due": return dueWords(words);
      case "mistakes": return mistakeWords(words);
      case "favorites": return favoriteWords(words);
      case "new": return newWords(words);
      default: return words;
    }
  }

  function renderLibrary() {
    const filters = [
      ["all","الكل"],["stage","مراحل"],["expanded","موسّعة"],["extra","إضافية"],["weak","ضعيفة"],["due","مستحقة"],["mistakes","أخطاء"],["favorites","مفضلة"],["new","جديدة"],["mastered","متقنة"]
    ];
    let words = allWords();
    const q = ui.librarySearch || "";
    if (ui.libraryFilter === "stage") words = OFFICIAL;
    else if (ui.libraryFilter === "expanded") words = expandedWords(words);
    else if (ui.libraryFilter === "extra") words = selectWordsCached("extra", words, word => word.source === "extra");
    else if (ui.libraryFilter === "weak") words = weakWords(words);
    else if (ui.libraryFilter === "due") words = dueWords(words);
    else if (ui.libraryFilter === "mistakes") words = mistakeWords(words);
    else if (ui.libraryFilter === "favorites") words = favoriteWords(words);
    else if (ui.libraryFilter === "new") words = newWords(words);
    else if (ui.libraryFilter === "mastered") words = masteredWords(words);
    words = ENGINE.filterWords(words, state.progress, { search: q });
    const addForm = `
      <form id="extraForm" class="form-card">
        <div class="panel-heading"><div><h3>إضافة مفردة إلى مكتبتك</h3><p>أدخل الكلمة ومعناها الصحيح فقط؛ خيارات الأسئلة تُنشأ آليًا من بقية المكتبة.</p></div><span class="badge badge-gold">مفردات شخصية</span></div>
        <div class="form-grid"><div class="field"><label for="extraHebrew">الكلمة بالعبرية</label><input class="control" id="extraHebrew" name="he" maxlength="100" placeholder="أدخل الكلمة بالعبرية" required dir="rtl"></div><div class="field"><label for="extraArabic">المعنى بالعربية</label><input class="control" id="extraArabic" name="ar" maxlength="240" placeholder="المعنى الصحيح" required></div></div>
        <div class="form-actions"><button class="button button-primary" type="submit">＋ إضافة الكلمة</button><button class="button button-secondary" type="button" data-action="bulk-import">إضافة مجموعة كلمات</button></div>
      </form>`;
    $("appView").innerHTML = `
      ${pageHead("WORD LIBRARY", "مكتبة الكلمات", `تضم المكتبة ${OFFICIAL.length.toLocaleString("ar")} مفردة أكاديمية مع المعاني والأمثلة والجذور المتاحة. يمكنك إضافة مفرداتك الشخصية دون تغيير القاموس الرسمي.`, '<button class="button button-secondary" data-action="export-csv">تصدير CSV ↓</button>')}
      <section class="stats-grid">${statCard("كل الكلمات",allWords().length,"◇","المراحل والإضافات")}${statCard("موسّعة",expandedWords().length,"✧","التوسعات المستقبلية")}${statCard("مفضلة",favoriteWords().length,"★","محفوظة للمراجعة")}${statCard("متقنة",masteredWords().length,"✓","حسب بيانات التقدم")}</section>
      ${addForm}
      <section class="panel-card" style="margin-top:16px"><div class="toolbar"><div class="search-control"><input class="control" data-input="library-search" value="${esc(q)}" placeholder="ابحث بالعبرية أو العربية"></div><div class="toolbar-group">${filters.map(([id,label]) => `<button class="stage-tab ${ui.libraryFilter===id?"active":""}" data-action="library-filter" data-filter="${id}">${label}</button>`).join("")}</div></div>
        <div class="panel-heading"><div><h2>نتائج المكتبة</h2><p>${words.length} كلمة مطابقة</p></div><span class="badge badge-neutral">${ui.libraryFilter === "all" ? "كل الكلمات" : esc(filters.find(f=>f[0]===ui.libraryFilter)?.[1] || "")}</span></div>
        ${wordListMarkup(words)}
      </section>`;
  }

  function renderReview() {
    const tabs = [["due","المستحقة"],["weak","الضعيفة"],["mistakes","الأخطاء"],["new","الجديدة"]];
    const source = ui.reviewFilter || "due";
    let words = source === "weak" ? weakWords() : source === "mistakes" ? mistakeWords() : source === "new" ? newWords() : dueWords();
    const list = `<section class="panel-card"><div class="panel-heading"><div><h2>قائمة المراجعة</h2><p>الكلمات المعروضة مصدرها هذا التصنيف فقط</p></div><span class="badge badge-gold">${words.length} كلمة</span></div>
      ${words.length ? '<div class="toolbar"><button class="button button-primary button-small" data-action="practice-source" data-source="' + source + '">اختبر هذه المجموعة</button></div>' : ""}
      ${wordListMarkup(words,{emptyTitle:"القائمة فارغة",emptyCopy:"ستُضاف الكلمات إلى هذا التصنيف حسب إجاباتك وجدولة المراجعة."})}
    </section>`;
    $("appView").innerHTML = `
      ${pageHead("RETRIEVAL & REVIEW", "مركز المراجعة", "استهدف الكلمات التي تحتاج عملًا بدل تكرار كل المفردات بالتساوي.", '<button class="button button-primary" data-action="open-studio">بناء جلسة مخصصة</button>')}
      <section class="stats-grid">${statCard("مستحقة",dueWords().length,"↻","حان موعد مراجعتها")}${statCard("ضعيفة",weakWords().length,"⌁","دقة أقل من 70% بعد المحاولة")}${statCard("أخطاء",state.mistakes.length,"!", "إجابات خاطئة مسجلة")}${statCard("جديدة",newWords().length,"＋","لم تُختبر بعد")}</section>
      <div class="stage-tabs">${tabs.map(([id,label])=>`<button class="stage-tab ${source===id?"active":""}" data-action="review-filter" data-filter="${id}">${label}</button>`).join("")}</div>${list}`;
  }

  function renderAnalytics() {
    const s = stats();
    const recent = state.sessions.slice(-7);
    const max = Math.max(1, ...recent.map((x) => Number(x.accuracy) || 0));
    const bars = recent.map((session) => `<div class="chart-bar-wrap"><span class="chart-bar-value">${Number(session.accuracy)||0}%</span><div class="chart-bar" style="height:${Math.max(3,(Number(session.accuracy)||0)/max*90)}%"></div><span class="chart-bar-label">${formatDate(session.finishedAt).replace(/\s*٢٠٢٦/,"")}</span></div>`).join("");
    const rows = CATALOG.stages.map((stage) => {
      const a = stageAccuracy(stage.id);
      return `<tr><td><strong>${esc(stage.title)}</strong></td><td>${stageWords(stage.id).length}</td><td>${a.attempted}</td><td>${a.correct}</td><td>${a.accuracy}%</td><td>${stageMistakes(stage.id).length}</td></tr>`;
    }).join("");
    const wordRows = allWords().map((w) => ({w,p:progressOf(w.id)}))
      .filter(({p}) => Number(p.attempts)>0)
      .sort((a,b) => ((Number(a.p.correct)||0)/(Number(a.p.attempts)||1)) - ((Number(b.p.correct)||0)/(Number(b.p.attempts)||1)))
      .slice(0,8);

    let adaptive = { directions: [], sessions: [] };
    try {
      const adaptiveEngine = window.MilaAdaptiveEngine;
      const raw = JSON.parse(localStorage.getItem("mila-yaelnet-adaptive-v1") || "null");
      if (adaptiveEngine?.getAnalytics) adaptive = adaptiveEngine.getAnalytics(raw, allWords(), state.sessions);
    } catch (error) {
      console.warn("Adaptive analytics unavailable:", error);
    }
    const directionLabels = { "he-ar": "من العبرية إلى العربية", "ar-he": "من العربية إلى العبرية" };
    const sectionLabels = { adaptive: "التدريب التكيفي", studio: "مختبر التدريب", flashcards: "البطاقات التعليمية", review: "المراجعة" };
    const scopeLabels = {
      all: "كل المكتبة", stage: "مرحلة محددة", "selected-stages": "مراحل مختارة",
      extra: "كلمات شخصية", weak: "الكلمات الضعيفة", due: "المراجعات المستحقة",
      mistakes: "سجل الأخطاء", favorites: "المفضلة", new: "كلمات جديدة",
      adaptive: "قائمة التدريب التكيفي"
    };
    const answerEvents = Object.values(state.learningEvents || {})
      .filter(event => event && event.kind !== "review-rating" && typeof event.correct === "boolean")
      .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
    const reviewEvents = Object.values(state.learningEvents || {})
      .filter(event => event?.kind === "review-rating");
    const retentionLabels = {
      today: "اليوم", "1-3-days": "1–3 أيام", "4-7-days": "4–7 أيام",
      "over-7-days": "أكثر من أسبوع", "not-known": "لم تكن محفوظة"
    };
    const retentionGroups = new Map();
    for (const event of answerEvents) {
      if (event.section !== "adaptive" || !retentionLabels[event.retentionBand]) continue;
      const mode = String(event.mode || "adaptive");
      const key = mode + "|" + event.retentionBand;
      const group = retentionGroups.get(key) || {
        mode, retentionBand: event.retentionBand, attempts: 0, correct: 0,
        fsrsIntervalDaysTotal: 0, fsrsIntervalCount: 0
      };
      group.attempts += 1;
      if (event.correct) group.correct += 1;
      const dueAt = Date.parse(event.fsrsDueAt || "");
      const answeredAt = Number(event.at) || 0;
      if (Number.isFinite(dueAt) && answeredAt > 0 && dueAt >= answeredAt) {
        group.fsrsIntervalDaysTotal += (dueAt - answeredAt) / 86400000;
        group.fsrsIntervalCount += 1;
      }
      retentionGroups.set(key, group);
    }
    const retentionRows = [...retentionGroups.values()]
      .sort((a, b) => a.mode.localeCompare(b.mode) || a.retentionBand.localeCompare(b.retentionBand))
      .map(group => {
        const modeLabel = ({
          "adaptive-he-ar": "استدعاء كتابي · عبري إلى عربي",
          "adaptive-ar-he": "استدعاء كتابي · عربي إلى عبري",
          "adaptive-mcq-he-ar": "اختبار أمريكي · عبري إلى عربي",
          "adaptive-mcq-ar-he": "اختبار أمريكي · عربي إلى عبري"
        })[group.mode] || group.mode;
        const averageDays = group.fsrsIntervalCount
          ? group.fsrsIntervalDaysTotal / group.fsrsIntervalCount : null;
        const averageInterval = averageDays === null ? "غير متاح"
          : averageDays < 1 ? Math.max(1, Math.round(averageDays * 1440)) + " دقيقة"
            : averageDays.toFixed(1) + " يوم";
        return `<tr><td>${esc(modeLabel)}</td><td>${esc(retentionLabels[group.retentionBand])}</td><td>${group.attempts}</td><td>${group.correct}</td><td>${Math.round(group.correct / Math.max(1, group.attempts) * 100)}%</td><td>${averageInterval}</td></tr>`;
      }).join("");
    const answerGroups = new Map();
    for (const event of answerEvents) {
      const scope = String(event.scope || "all");
      const section = ["adaptive", "studio", "flashcards", "review"].includes(event.section)
        ? event.section : event.source === "التدريب التكيفي" ? "adaptive" : ["due", "mistakes", "weak", "favorites"].includes(scope) ? "review" : "studio";
      const mode = String(event.mode || event.direction || "غير محدد");
      const key = section + "|" + scope + "|" + mode;
      const group = answerGroups.get(key) || { section, scope, mode, attempts: 0, correct: 0, incorrect: 0 };
      group.attempts += 1;
      if (event.correct) group.correct += 1; else group.incorrect += 1;
      answerGroups.set(key, group);
    }
    const answerGroupRows = [...answerGroups.values()]
      .sort((a, b) => b.attempts - a.attempts)
      .map(group => {
        const accuracy = Math.round(group.correct / Math.max(1, group.attempts) * 100);
        const modeLabel = directionLabels[group.mode] || ({
          "typed-he-ar": "كتابة: عبري إلى عربي", "typed-ar-he": "كتابة: عربي إلى عبري",
          "flashcards": "بطاقات تعليمية", "matching": "مطابقة",
          "adaptive-he-ar": "استدعاء نشط: عبري إلى عربي", "adaptive-ar-he": "استدعاء نشط: عربي إلى عبري",
          "adaptive-mcq-he-ar": "اختبار أمريكي: عبري إلى عربي", "adaptive-mcq-ar-he": "اختبار أمريكي: عربي إلى عبري"
        }[group.mode] || group.mode);
        return `<tr><td>${esc(sectionLabels[group.section] || group.section)}</td><td>${esc(scopeLabels[group.scope] || group.scope)}</td><td>${esc(modeLabel)}</td><td>${group.attempts}</td><td>${group.correct}</td><td>${group.incorrect}</td><td>${accuracy}%</td></tr>`;
      }).join("");
    const recentAnswerRows = answerEvents.slice(-20).reverse().map(event => {
      const word = wordMap().get(event.wordId);
      const section = ["adaptive", "studio", "flashcards", "review"].includes(event.section)
        ? event.section : event.source === "التدريب التكيفي" ? "adaptive" : "studio";
      const direction = directionLabels[event.direction] || "اتجاه غير محدد";
      return `<tr><td>${word ? esc(word.he) : esc(event.wordId)}</td><td>${esc(sectionLabels[section] || section)}</td><td>${esc(scopeLabels[event.scope] || event.scope || "كل المكتبة")}</td><td>${esc(direction)}</td><td><span class="badge ${event.correct ? "badge-green" : "badge-red"}">${event.correct ? "صحيحة" : "خاطئة"}</span></td><td>${formatDate(event.at)}</td></tr>`;
    }).join("");
    const adaptiveDirectionCards = adaptive.directions.map(direction => {
      const topWords = direction.priorityWords.slice(0, 5);
      return `<section class="panel-card adaptive-analytics-direction" dir="rtl">
        <div class="panel-heading"><div><h2>${directionLabels[direction.direction]}</h2><p>سجل المحرك التكيفي لهذا الاتجاه فقط</p></div><span class="badge badge-gold">${direction.accuracy}% دقة</span></div>
        <div class="adaptive-analytics-metrics">
          <div><strong>${direction.attempts}</strong><small>محاولة</small></div>
          <div><strong>${direction.correct}</strong><small>صحيحة</small></div>
          <div><strong>${direction.incorrect}</strong><small>خاطئة</small></div>
          <div><strong>${direction.practiced}</strong><small>كلمة تدرّبت عليها</small></div>
        </div>
        <div class="adaptive-analytics-priority"><strong>كلمات تحتاج إلى تعزيز</strong>
          ${topWords.length ? '<div class="due-list">' + topWords.map(word => `<div class="due-item"><span class="hebrew-chip" lang="he" dir="rtl">${esc(word.he)}</span><div class="due-meaning"><strong lang="ar" dir="rtl">${esc(word.ar)}</strong><small>${word.incorrect} خطأ · ${word.failures} إخفاقات متراكمة · أولوية ${word.priority}</small></div><span class="badge badge-red">${word.accuracy}%</span></div>`).join("") + '</div>' : emptyState("✦","لا توجد كلمات ذات أولوية","ستظهر الكلمات بعد تسجيل محاولات وأخطاء في هذا الاتجاه.")}
        </div>
      </section>`;
    }).join("");
    const adaptiveRecent = adaptive.sessions.slice(-7).reverse();
    const adaptiveSessionRows = adaptiveRecent.map(session => `<div class="history-row"><div><strong>${esc(session.title)} · ${esc(directionLabels[session.direction] || "اتجاه غير محدد")}</strong><small>${formatDate(session.finishedAt)} · ${session.total} سؤال · ${session.correct} صحيح · ${session.incorrect} خطأ</small></div><span class="badge ${session.accuracy>=75?"badge-green":"badge-gold"}">${session.accuracy}%</span></div>`).join("");

    $("appView").innerHTML = `
      ${pageHead("LEARNING ANALYTICS", "التحليلات والأداء", "راقب السلوك الفعلي للتعلم: الدقة، الكلمات الصعبة، التقدم المرحلي وسجل الجلسات.")}
      <section class="stats-grid">${statCard("الإجابات",s.attempted,"✓","كل الأقسام بما فيها التدريب التكيفي")}${statCard("الدقة",s.accuracy+"%","◎","الإجابات التعليمية الصحيحة من الإجمالي")}${statCard("الكلمات المتقنة",s.mastered,"✦","معلّمة كمتقنة")}${statCard("جلسات التدريب",s.sessions,"◷","كل الجلسات المكتملة بما فيها التكيفية")}</section>
      <section class="panel-card" style="margin-bottom:16px" dir="rtl">
        <div class="panel-heading"><div><h2>توزيع الإجابات حسب أقسام الموقع</h2><p>الإجمالي أعلى الصفحة تراكمي لكل الأقسام. التفصيل التالي مبني على سجل آخر ${Object.keys(state.learningEvents || {}).length} أحداث محفوظة؛ لا يضاعف إجابات التدريب التكيفي.</p></div><span class="badge badge-gold">ALL SECTIONS</span></div>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>القسم</th><th>نطاق الكلمات</th><th>النمط / الاتجاه</th><th>المحاولات</th><th>صحيحة</th><th>خاطئة</th><th>الدقة</th></tr></thead><tbody>${answerGroupRows || '<tr><td colspan="7">لا توجد إجابات مسجلة في سجل التفاصيل بعد.</td></tr>'}</tbody></table></div>
        <p class="helper-note" style="margin-top:10px">تقييمات Again / Hard / Good / Easy الخاصة بموعد المراجعة ليست إجابات اختبار، ولذلك تُعرض منفصلة: ${reviewEvents.length} تقييمًا محفوظًا.</p>
      </section>
      <section class="panel-card" style="margin-bottom:16px" dir="rtl">
        <div class="panel-heading"><div><h2>آخر الإجابات المسجلة</h2><p>من جميع أقسام الموقع، بما فيها التدريب التكيفي والبطاقات التعليمية.</p></div><span class="badge badge-neutral">${Math.min(20, answerEvents.length)} / ${answerEvents.length}</span></div>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>الكلمة</th><th>القسم</th><th>نطاق الكلمات</th><th>الاتجاه</th><th>النتيجة</th><th>التاريخ</th></tr></thead><tbody>${recentAnswerRows || '<tr><td colspan="6">لا توجد إجابات محفوظة بعد.</td></tr>'}</tbody></table></div>
      </section>
      <section class="panel-card adaptive-retention-analytics" style="margin-bottom:16px" dir="rtl">
        <div class="panel-heading"><div><h2>مدة التذكّر المبلّغ عنها</h2><p>تقرير اختياري من المستخدم، مفصول حسب طريقة الإجابة والاتجاه. لا يستبدل قياس FSRS-7 الفعلي.</p></div><span class="badge badge-neutral">${[...retentionGroups.values()].reduce((sum, item) => sum + item.attempts, 0)} تقريرًا</span></div>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>طريقة الإجابة</th><th>المدة التي أبلغ عنها المستخدم</th><th>الإجابات</th><th>صحيحة</th><th>الدقة</th><th>متوسط موعد FSRS-7 التالي</th></tr></thead><tbody>${retentionRows || '<tr><td colspan="6">لم تُسجّل تقارير مدة تذكّر بعد. هذا الحقل اختياري ويمكن تجاوزه في كل سؤال.</td></tr>'}</tbody></table></div>
        <p class="helper-note" style="margin-top:10px">المدة المبلّغ عنها تقدير ذاتي، والعمود الأخير يعرض متوسط الفاصل الذي جدوله FSRS-7 فعليًا. لا تُغيّر الإجابة الاختيارية الموعد؛ التقييم والتاريخ هما ما يحددان الجدولة.</p>
      </section>
      <div class="analytics-grid">
        <section class="panel-card"><div class="panel-heading"><div><h2>دقة آخر الجلسات</h2><p>آخر 7 جلسات محفوظة، من جميع أوضاع التدريب</p></div><span class="badge badge-gold">TREND</span></div>
          ${recent.length ? '<div class="chart-bars">' + bars + '</div>' : emptyState("▥","لا توجد بيانات بعد","أكمل جلسات التدريب لعرض منحنى الدقة.")}
        </section>
        <section class="panel-card"><div class="panel-heading"><div><h2>أضعف المفردات</h2><p>الكلمات التي سجلت أقل نسبة إجابة صحيحة في المنصة</p></div><span class="badge badge-red">${wordRows.length}</span></div>
          ${wordRows.length ? '<div class="due-list">' + wordRows.map(({w,p})=>`<div class="due-item"><span class="hebrew-chip" lang="he" dir="rtl">${esc(w.he)}</span><div class="due-meaning"><strong lang="ar" dir="rtl">${esc(w.ar)}</strong><small>${Number(p.correct)||0} صحيح من ${Number(p.attempts)||0}</small></div><span class="badge badge-red">${Math.round((Number(p.correct)||0)/(Number(p.attempts)||1)*100)}%</span></div>`).join("") + '</div>' : emptyState("⌁","لا توجد نتائج كافية","سجل عدة إجابات أولًا.")}
        </section>
        <section class="panel-card" style="grid-column:1/-1"><div class="panel-heading"><div><h2>مقارنة المراحل</h2><p>كل صف محسوب من كلمات مرحلته فقط</p></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>المرحلة</th><th>كلمات</th><th>محاولات</th><th>صحيحة</th><th>الدقة</th><th>أخطاء</th></tr></thead><tbody>${rows}</tbody></table></div></section>
      </div>
      <section class="adaptive-analytics-section" dir="rtl">
        <div class="panel-heading"><div><h2>أداء التدريب التكيفي</h2><p>تحليل مستقل لكل اتجاه، دون إضافة المحاولات مرة ثانية إلى إجمالي المنصة أعلاه.</p></div><span class="badge badge-gold">ADAPTIVE</span></div>
        ${adaptiveDirectionCards || emptyState("↻","لا توجد بيانات تكيفية","ابدأ جلسة في التدريب التكيفي لعرض الأداء حسب اتجاه الاستدعاء.")}
      </section>
      <section class="panel-card" style="margin-top:16px" dir="rtl"><div class="panel-heading"><div><h2>آخر جلسات التدريب التكيفي</h2><p>جلسات مكتملة فقط، مفصولة عن سجل الجلسات العام</p></div><span class="badge badge-neutral">${adaptive.sessions.length}</span></div>
        ${adaptiveSessionRows ? '<div class="history-list">' + adaptiveSessionRows + '</div>' : emptyState("◷","لا توجد جلسات تكيفية مكتملة","ستظهر هنا ملخصات الجلسات بعد إنهائها.")}
      </section>
      <section class="panel-card" style="margin-top:16px"><div class="panel-heading"><div><h2>سجل الجلسات العام</h2><p>النتائج الفعلية دون احتسابها كعلامة رسمية لامتحان יעלנט</p></div><button class="button button-secondary button-small" data-action="print-report">طباعة التقرير</button></div>
        ${recent.length ? '<div class="history-list">' + state.sessions.slice().reverse().map((session)=>`<div class="history-row"><div><strong>${esc(session.title || "جلسة تدريب")}</strong><small>${formatDate(session.finishedAt)} · ${session.total} سؤال · ${session.correct} صحيح</small></div><span class="badge ${session.accuracy>=75?"badge-green":"badge-gold"}">${session.accuracy}%</span></div>`).join("") + '</div>' : emptyState("◷","لا يوجد سجل","الجلسة المكتملة ستظهر هنا.")}
      </section>`;
  }

  function renderSettings() {
    const settings = state.settings;
    $("appView").innerHTML = `
      ${pageHead("PERSONALIZATION", "الإعدادات والنسخ الاحتياطي", "اضبط تجربة الاستخدام واحفظ نسخة من بياناتك لنقلها بين المتصفحات والأجهزة.")}
      <div class="settings-layout">
        <section class="form-card"><h3>تفضيلات التعلم</h3><p>إعدادات تتكيف مع عاداتك في الدراسة.</p>
          <div class="field"><label for="dailyGoalSetting">الهدف اليومي (عدد الإجابات)</label><input id="dailyGoalSetting" class="control" type="number" min="1" max="100" value="${settings.dailyGoal}"></div>
          <div class="settings-row"><div><strong>المظهر الليلي</strong><small>تبديل الثيم الفاتح/الداكن</small></div><button class="button button-secondary button-small" data-action="toggle-theme">${settings.theme==="dark"?"داكن":"فاتح"}</button></div>
          <div class="settings-row"><div><strong>وضع التركيز</strong><small>إخفاء القائمة والرأس لتقليل المشتتات</small></div><input type="checkbox" data-setting="focusMode" ${settings.focusMode?"checked":""}></div>
          <div class="settings-row"><div><strong>خط أكبر</strong><small>تحسين القراءة على الشاشات الصغيرة</small></div><input type="checkbox" data-setting="largeText" ${settings.largeText?"checked":""}></div>
          <div class="settings-row"><div><strong>النطق الصوتي</strong><small>استخدم صوت العبرية المتاح في جهازك</small></div><input type="checkbox" data-setting="sound" ${settings.sound?"checked":""}></div>
        </section>
        <section class="form-card"><h3>الخصوصية والنسخ الاحتياطي</h3><p>بيانات التعلم موجودة في localStorage على المتصفح الحالي فقط.</p>
          <div class="helper-note">لا توجد مزامنة تلقائية. احتفظ بنسخة JSON في مكان آمن وانقلها يدويًا إلى جهاز آخر.</div>
          <div class="stack" style="margin-top:14px"><button class="button button-primary" data-action="export-backup">↓ تنزيل نسخة احتياطية JSON</button><button class="button button-secondary" data-action="import-backup">↑ استعادة نسخة JSON</button><button class="button button-secondary" data-action="export-csv">تصدير الكلمات CSV</button><input type="file" id="backupFile" accept=".json,application/json" hidden></div>
        </section>
        <section class="form-card"><h3>اختصارات لوحة المفاتيح</h3><p>تنقل وأجب دون استخدام الفأرة في أثناء الاختبار.</p><div class="shortcut-list"><div class="shortcut-item"><span>اختيار الإجابة</span><kbd>1–5</kbd></div><div class="shortcut-item"><span>التالي / إظهار الإجابة</span><kbd>Enter</kbd></div><div class="shortcut-item"><span>إظهار البطاقة</span><kbd>Space</kbd></div><div class="shortcut-item"><span>إيقاف / متابعة المؤقت</span><kbd>P</kbd></div><div class="shortcut-item"><span>إغلاق النافذة</span><kbd>Esc</kbd></div><div class="shortcut-item"><span>الرئيسية</span><kbd>1</kbd></div></div></section>
        <section class="form-card"><h3>حالة المنصة</h3><p>معلومات تشغيلية عن النسخة الحالية.</p>
          <div class="history-list"><div class="history-row"><strong>إصدار البيانات</strong><span>v3</span></div><div class="history-row"><strong>مفردات رسمية</strong><span>${OFFICIAL.length}</span></div><div class="history-row"><strong>كلمات إضافية</strong><span>${state.extras.length}</span></div><div class="history-row"><strong>حفظ محلي</strong><span class="badge badge-green">نشط</span></div><div class="history-row"><strong>طريقة حفظ البيانات</strong><span class="badge badge-neutral">محلي على هذا الجهاز</span></div></div>
        </section>
      </div>`;
  }

  function render() {
    renderShell();
    applySettings();
    if (ui.view === "dashboard") renderDashboard();
    else if (ui.view === "stages") renderStages();
    else if (ui.view === "stage") renderStage();
    else if (ui.view === "studio") renderStudio();
    else if (ui.view === "library") renderLibrary();
    else if (ui.view === "review") renderReview();
    else if (ui.view === "reading-lab") {
      if (readingLabUI) readingLabUI.renderTo($("appView"));
      else {
        $("appView").innerHTML = '<div class="loading-state"><span class="loading-orbit"></span><p>جارٍ تجهيز مختبر النصوص عند الطلب…</p></div>';
        void ensureReadingLabUI().then(() => {
          if (ui.view === "reading-lab") render();
        }).catch(error => {
          console.error("Mila reading lab lazy-load failed:", error);
          showLazyModuleError("تعذر تحميل مختبر النصوص.");
        });
      }
    }
    else if (ui.view === "analytics") renderAnalytics();
    else if (ui.view === "settings") renderSettings();
    else if (ui.view === "expressions") {
      if (expressionUI) expressionUI.renderTo($("appView"));
      else {
        $("appView").innerHTML = '<div class="loading-state"><span class="loading-orbit"></span><p>جارٍ تجهيز مكتبة التعابير عند الطلب…</p></div>';
        void ensureExpressionUI().then(() => {
          if (ui.view === "expressions") render();
        }).catch(error => {
          console.error("Mila expression library lazy-load failed:", error);
          showLazyModuleError("تعذر تحميل مكتبة التعابير.");
        });
      }
    }
    else if (ui.view === "session") {
      if (ui.session?.finished && ui.session.summary) renderSessionSummary(ui.session.summary);
      else renderSession();
    }
    if (typeof Event !== "undefined") {
      const renderEvent = new Event("mila:app-render");
      renderEvent.view = ui.view;
      window.dispatchEvent(renderEvent);
      window.dispatchEvent(new Event("mila:learning-session-change"));
    }
  }

  function closeSidebar() {
    document.body.classList.remove("sidebar-open");
    const backdrop = $("sidebarBackdrop");
    if (backdrop) backdrop.hidden = true;
  }

  let navigationSaveTimer = 0;
  function scheduleNavigationContextSave() {
    window.clearTimeout(navigationSaveTimer);
    navigationSaveTimer = window.setTimeout(() => {
      navigationSaveTimer = 0;
      persist();
    }, 100);
  }

  function navigate(view, params = {}) {
    if (ui.searchRenderTimer) {
      window.clearTimeout(ui.searchRenderTimer);
      ui.searchRenderTimer = 0;
    }
    if (ui.session && view !== "session") {
      if (!confirm("الجلسة الحالية لم تكتمل. هل تريد الخروج منها؟")) return;
      stopTimer();
      ui.session = null;
    }
    const pageContextChanged = ui.view !== view || (params.stageId && ui.stageId !== params.stageId) || (params.tab && ui.stageTab !== params.tab);
    if (pageContextChanged) ui.wordListPage = 1;
    // Store only the last page/context, never an active answer or open question.
    // This metadata stays in settings and follows Mila's existing backup/sync path.
    if (smartLearningUI && ["dashboard", "stages", "stage", "studio", "library", "reading-lab", "review", "analytics", "expressions"].includes(view)) {
      const previous = state.settings.smartLearning || {};
      const target = { view, ...(view === "stage" ? { stageId: params.stageId || ui.stageId } : {}) };
      if (JSON.stringify(previous.lastLearningContext || null) !== JSON.stringify(target)) {
        state.settings.smartLearning = { ...previous, lastLearningContext: target };
        scheduleNavigationContextSave();
      }
    }
    ui.view = view;
    if (params.stageId) ui.stageId = params.stageId;
    if (params.tab) ui.stageTab = params.tab;
    if (view === "review" && params.filter) ui.reviewFilter = params.filter;
    closeSidebar();
    render();
    if (window.scrollY > 0) window.scrollTo(0, 0);
  }

  function updateDailyStreak() {
    const today = localDate();
    if (state.daily.lastDate !== today) {
      const yesterday = localDate(new Date(Date.now() - 86400000));
      state.daily.streak = state.daily.lastDate === yesterday ? (Number(state.daily.streak) || 0) + 1 : 1;
      state.daily.lastDate = today;
      state.daily.completed = 0;
    }
    state.daily.completed = (Number(state.daily.completed) || 0) + 1;
  }

  function createAnswerEventId(sessionId, questionId, wordId) {
    const parts = [sessionId, questionId, wordId].map(value => String(value ?? "").trim());
    if (parts.some(value => !value)) return "";
    return "mila-answer-v1:" + parts.map(encodeURIComponent).join(":");
  }

  function recordAnswer(wordId, correct, selectedWordId = null, source = null, eventId = null, metadata = null) {
    const ledgerKey = eventId ? "answer:" + String(eventId).slice(0, 180) : "";
    if (ledgerKey && state.adaptiveEventIds?.[ledgerKey]) return progressOf(wordId);

    const previous = progressOf(wordId);
    const now = Number(metadata?.at) > 0 ? Number(metadata.at) : Date.now();
    const scheduleOnly = metadata?.scheduleOnly === true;
    const sessionDirection = ui.session?.direction ||
      (state.settings?.defaultMode === "ar-he" ? "ar-he" : "he-ar");
    const direction = metadata?.direction === "he-ar" || metadata?.direction === "ar-he"
      ? metadata.direction
      : (sessionDirection === "ar-he" ? "ar-he" : "he-ar");
    const requestedRating = ["again", "hard", "good", "easy"].includes(metadata?.rating)
      ? metadata.rating
      : correct ? "good" : "again";
    const deferFSRS = metadata?.deferFSRS === true;
    const fsrsState = deferFSRS ? null : window.MilaFSRS.reviewCardState(
      previous.fsrs?.[direction] || null,
      wordId,
      direction,
      requestedRating,
      now
    );
    const next = {
      ...previous,
      ...(fsrsState ? { fsrs: { ...(previous.fsrs || {}), [direction]: fsrsState } } : {})
    };

    if (!scheduleOnly) {
      next.attempts = (Number(previous.attempts) || 0) + 1;
      next.correct = (Number(previous.correct) || 0) + (correct ? 1 : 0);
      next.incorrect = (Number(previous.incorrect) || 0) + (correct ? 0 : 1);
      next.mistakes = (Number(previous.mistakes) || 0) + (correct ? 0 : 1);
      next.consecutiveCorrect = correct && requestedRating !== "again"
        ? (Number(previous.consecutiveCorrect) || 0) + 1 : 0;
      next.lastAnswerAt = now;
    }
    if (fsrsState) {
      // Mastery is directional: forgetting one translation must not erase
      // a separately mastered reverse-direction card.
      next.mastered = Object.values(next.fsrs || {}).some(item =>
        item?.card?.state === 2 && item.card.reps >= 3 && item.card.scheduledDays >= 6
      );
    }
    state.progress[wordId] = next;

    if (ledgerKey) {
      if (!state.adaptiveEventIds || typeof state.adaptiveEventIds !== "object") state.adaptiveEventIds = {};
      if (!state.learningEvents || typeof state.learningEvents !== "object") state.learningEvents = {};
      state.adaptiveEventIds[ledgerKey] = now;
      state.learningEvents[ledgerKey] = {
        eventId: String(eventId).slice(0, 180),
        wordId: String(wordId).slice(0, 120),
        kind: scheduleOnly ? "review-rating" : "answer",
        rating: requestedRating,
        schedulePending: deferFSRS,
        correct: Boolean(correct),
        selectedWordId: selectedWordId ? String(selectedWordId).slice(0, 120) : null,
        source: String(source || ui.session?.title || "جلسة تدريب").slice(0, 100),
        at: now,
        date: localDate(new Date(now)),
        direction,
        section: ["adaptive", "studio", "flashcards", "review"].includes(metadata?.section)
          ? metadata.section
          : scheduleOnly ? "review"
            : (source === "التدريب التكيفي" ? "adaptive"
              : ui.session?.mode === "flashcards" ? "flashcards"
                : ["due", "mistakes", "weak", "favorites"].includes(ui.session?.config?.source) ? "review" : "studio"),
        mode: String(metadata?.mode || ui.session?.mode || (source === "التدريب التكيفي" ? "adaptive-" + direction : direction)).slice(0, 40),
        scope: String(metadata?.scope || ui.session?.config?.source || (source === "التدريب التكيفي" ? "adaptive" : "all")).slice(0, 40),
        sessionId: String(metadata?.sessionId || ui.session?.id || "").slice(0, 120) || null,
        ...(fsrsState && Number.isFinite(Date.parse(fsrsState.card.dueAt))
          ? { fsrsDueAt: new Date(fsrsState.card.dueAt).toISOString() } : {}),
        ...(fsrsState?.revlog ? { fsrsRevlog: fsrsState.revlog } : {}),
        ...( ["today", "1-3-days", "4-7-days", "over-7-days", "not-known"].includes(metadata?.retentionBand)
          ? { retentionBand: metadata.retentionBand } : {})
      };
      const eventIds = Object.keys(state.adaptiveEventIds);
      if (eventIds.length > ADAPTIVE_EVENT_LIMIT) {
        eventIds.sort((a, b) => Number(state.adaptiveEventIds[a]) - Number(state.adaptiveEventIds[b]));
        for (const id of eventIds.slice(0, eventIds.length - ADAPTIVE_EVENT_LIMIT)) {
          delete state.adaptiveEventIds[id];
          delete state.learningEvents[id];
        }
      }
    }

    if (!scheduleOnly && !correct) {
      state.mistakes.push({ id: uid(), wordId, selectedWordId, createdAt: now, source: source || ui.session?.title || "جلسة تدريب" });
      if (state.mistakes.length > 500) state.mistakes.splice(0, state.mistakes.length - 500);
    }
    if (!scheduleOnly) updateDailyStreak();
    return next;
  }

  const ADAPTIVE_EVENT_LIMIT = 2048;
  if (!state.adaptiveEventIds || typeof state.adaptiveEventIds !== "object" || Array.isArray(state.adaptiveEventIds)) state.adaptiveEventIds = {};

  function rememberAdaptiveEvent(eventId) {
    state.adaptiveEventIds[eventId] = Date.now();
    const ids = Object.keys(state.adaptiveEventIds);
    if (ids.length > ADAPTIVE_EVENT_LIMIT) {
      ids.sort((left, right) => Number(state.adaptiveEventIds[left]) - Number(state.adaptiveEventIds[right]));
      for (const id of ids.slice(0, ids.length - ADAPTIVE_EVENT_LIMIT)) {
        delete state.adaptiveEventIds[id];
        if (state.learningEvents) delete state.learningEvents[id];
      }
    }
  }

  function recordAdaptiveAnswer(event) {
    if (!event || typeof event !== "object") return { accepted: false, reason: "invalid-event" };
    const eventId = String(event.eventId || "").slice(0, 180);
    const wordId = String(event.wordId || "").slice(0, 120);
    if (!eventId || !wordId || !wordMap().has(wordId) || typeof event.correct !== "boolean" ||
        !["again", "hard", "good", "easy"].includes(event.rating) ||
        (!event.correct && event.rating !== "again") ||
        (event.format !== undefined && !["recall", "multiple-choice"].includes(event.format)) ||
        (event.retentionBand !== undefined && event.retentionBand !== null &&
          !["today", "1-3-days", "4-7-days", "over-7-days", "not-known"].includes(event.retentionBand))) {
      return { accepted: false, reason: "invalid-answer" };
    }
    const ledgerKey = "answer:" + eventId;
    if (state.adaptiveEventIds[ledgerKey]) return { accepted: true, duplicate: true };
    const previousProgress = state.progress[wordId] ? { ...state.progress[wordId] } : undefined;
    const previousDaily = { ...state.daily };
    const previousMistakes = state.mistakes.slice();
    const previousAdaptiveEventIds = { ...state.adaptiveEventIds };
    const previousLearningEvents = { ...(state.learningEvents || {}) };
    recordAnswer(wordId, event.correct, null, "التدريب التكيفي", eventId, {
      direction: event.direction, at: event.at, rating: event.rating, section: "adaptive",
      mode: (event.format === "multiple-choice" ? "adaptive-mcq-" : "adaptive-") +
        (event.direction === "ar-he" ? "ar-he" : "he-ar"),
      scope: "adaptive", sessionId: event.sessionId, retentionBand: event.retentionBand
    });
    rememberAdaptiveEvent(ledgerKey);
    if (!persist()) {
      if (previousProgress) state.progress[wordId] = previousProgress; else delete state.progress[wordId];
      state.daily = previousDaily;
      state.mistakes = previousMistakes;
      state.adaptiveEventIds = previousAdaptiveEventIds;
      state.learningEvents = previousLearningEvents;
      return { accepted: false, reason: "main-progress-save-failed" };
    }
    return { accepted: true, duplicate: false };
  }

  function recordAdaptiveSession(session) {
    if (!session || typeof session !== "object") return { accepted: false, reason: "invalid-session" };
    const sessionId = String(session.sessionId || "").slice(0, 120);
    const total = Math.max(0, Math.min(10000000, Number(session.total) || 0));
    const correct = Math.max(0, Math.min(total, Number(session.correct) || 0));
    if (!sessionId || !total) return { accepted: false, reason: "invalid-session-summary" };
    const ledgerKey = "session:" + sessionId;
    if (state.adaptiveEventIds[ledgerKey]) return { accepted: true, duplicate: true };
    const wrongWordIds = [...new Set((Array.isArray(session.wrongWordIds) ? session.wrongWordIds : [])
      .filter((id) => typeof id === "string" && wordMap().has(id)))].slice(0, 200);
    const finishedAt = Number(session.finishedAt) || Date.now();
    const isMultipleChoice = session.format === "multiple-choice";
    const completed = session.completed !== false;
    const directionTitle = session.direction === "ar-he" ? "عربي إلى عبري" : "عبري إلى عربي";
    const record = {
      id: "adaptive-" + sessionId,
      title: "التدريب التكيفي · " + (isMultipleChoice ? "اختبار أمريكي · " + directionTitle : directionTitle) +
        (isMultipleChoice && !completed ? " · غير مكتمل" : ""),
      startedAt: Number(session.startedAt) || finishedAt,
      finishedAt,
      total, correct, incorrect: total - correct,
      accuracy: Math.round(correct / total * 100),
      wrongWordIds,
      settings: {
        mode: "adaptive-" + (session.direction === "ar-he" ? "ar-he" : "he-ar"),
        format: isMultipleChoice ? "multiple-choice" : "recall",
        completed,
        questionLimit: Math.max(0, Number(session.questionLimit) || 0),
        source: "adaptive"
      }
    };
    const previousSessions = state.sessions.slice();
    const previousLastSessionSummary = state.lastSessionSummary || null;
    const previousAdaptiveEventIds = { ...state.adaptiveEventIds };
    state.sessions.push(record);
    if (state.sessions.length > 500) state.sessions.splice(0, state.sessions.length - 500);
    state.lastSessionSummary = record;
    rememberAdaptiveEvent(ledgerKey);
    if (!persist()) {
      state.sessions = previousSessions;
      state.lastSessionSummary = previousLastSessionSummary;
      state.adaptiveEventIds = previousAdaptiveEventIds;
      return { accepted: false, reason: "session-save-failed" };
    }
    return { accepted: true, duplicate: false, record };
  }

  function getFSRSCard(wordId, direction) {
    if (typeof wordId !== "string" || !["he-ar", "ar-he"].includes(direction)) return null;
    const fsrsState = progressOf(wordId).fsrs?.[direction];
    const card = fsrsState?.card;
    if (!card || !Number.isFinite(Date.parse(card.dueAt))) return null;
    return {
      dueAt: Date.parse(card.dueAt),
      reps: Math.max(0, Number(card.reps) || 0),
      lapses: Math.max(0, Number(card.lapses) || 0),
      stability: Math.max(0, Number(card.stability) || 0),
      difficulty: Math.max(0, Number(card.difficulty) || 0),
      scheduleStatus: String(card.scheduleStatus || "new")
    };
  }

  function pausePlatformSessionForAdaptive() {
    if (ui.view !== "session" || !ui.session || ui.session.finished) return false;
    if (!ui.session.paused) pauseSession();
    return true;
  }

  function returnToPlatform() {
    try {
      render();
      return true;
    } catch (error) {
      console.error("Mila platform view restore failed:", error);
      return false;
    }
  }

  function isSessionActive() {
    return Boolean(ui.view === "session" && ui.session && !ui.session.finished && !ui.session.paused);
  }

  function refreshFromStorage() {
    if (isSessionActive()) return false;
    try {
      state = STORE.loadState(localStorage, OFFICIAL);
      invalidateWordIndex();
      if (!document.querySelector(".adaptive-page")) {
        const scrollX = window.scrollX, scrollY = window.scrollY;
        const activeId = document.activeElement?.id || "";
        const activeInput = document.activeElement?.dataset?.input || "";
        const selection = typeof document.activeElement?.selectionStart === "number"
          ? [document.activeElement.selectionStart, document.activeElement.selectionEnd]
          : null;
        render();
        window.scrollTo(scrollX, scrollY);
        const target = activeId ? $(activeId) : activeInput
          ? Array.from(document.querySelectorAll("[data-input]")).find(node => node.dataset.input === activeInput)
          : null;
        if (target && document.activeElement !== target) {
          target.focus({ preventScroll: true });
          if (selection && typeof target.setSelectionRange === "function") {
            try { target.setSelectionRange(selection[0], selection[1]); } catch {}
          }
        }
      }
      return true;
    } catch (error) {
      console.error("Mila state refresh after cloud sync failed:", error);
      return false;
    }
  }

  window.MilaLearningBridge = Object.freeze({
    recordAdaptiveAnswer,
    recordAdaptiveSession,
    getFSRSCard,
    pausePlatformSessionForAdaptive,
    returnToPlatform,
    isSessionActive,
    refreshFromStorage
  });

  function setReviewRating(wordId, rating) {
    if (!["again", "hard", "good", "easy"].includes(rating)) return;
    const activeResult = ui.session?.mode === "matching"
      ? ui.session.results?.find(result => result?.targetWordId === wordId && result.needsRating)
      : ui.session?.results?.[ui.session.current];
    if (activeResult?.needsRating && activeResult.ratingSubmitted) return;
    if (activeResult?.needsRating && !activeResult.correct && rating !== "again") return;
    const checkpoint = captureLearningCheckpoint([wordId]);
    const direction = activeResult?.needsRating && activeResult.targetWordId === wordId
      ? (ui.session.mode === "matching" ? "he-ar" : ui.session.direction === "ar-he" ? "ar-he" : "he-ar")
      : window.MilaFSRS.preferredDirection(
        progressOf(wordId),
        state.settings?.defaultMode === "ar-he" ? "ar-he" : "he-ar",
        Date.now()
      );
    recordAnswer(
      wordId,
      rating !== "again",
      null,
      "تقييم المراجعة",
      createAnswerEventId("manual-review", uid(), wordId),
      { rating, direction, scheduleOnly: true }
    );
    if (activeResult?.needsRating) {
      activeResult.rating = rating;
      activeResult.ratingSubmitted = true;
    }
    if (ui.session?.mode === "matching" && activeResult?.needsRating) {
      completeMatchRoundIfRated(ui.session);
    }
    if (!persist()) {
      restoreLearningCheckpoint(checkpoint);
      toast("تعذر حفظ موعد المراجعة. لم يتغير تقدمك.", "error");
      return;
    }
    toast("تم تحديث موعد المراجعة بواسطة FSRS-7.");
    if (ui.view === "session") renderSession(); else render();
  }

  function beginSession(targetWords, config = {}, title = "جلسة تدريب") {
    if (!targetWords.length) {
      toast("لا توجد كلمات متاحة لهذا المصدر. جرّب توسيع النطاق.", "error");
      return;
    }
    const mode = config.mode || "he-ar";
    const defaultDirection = state.settings?.defaultMode === "ar-he" ? "ar-he" : "he-ar";
    const engineMode = mode === "ar-he" || mode === "typed-ar-he" ? "ar-he"
      : mode === "he-ar" || mode === "typed-he-ar" ? "he-ar" : defaultDirection;
    const pool = config.distractorPool || allWords();
    const difficulty = config.difficulty || "medium";
    const adaptiveOptions = difficulty === "easy" ? 2 : difficulty === "medium" ? 3 : difficulty === "hard" ? 5 : difficulty === "adaptive" ? 3 : Number(config.optionCount) || 4;
    const sessionData = ENGINE.buildSession(targetWords, {
      targetWords,
      distractorPool: pool,
      mode: engineMode,
      count: config.count ?? targetWords.length,
      optionCount: config.optionCount || adaptiveOptions,
      difficulty,
      shuffle: config.shuffle !== false,
      noRepeat: config.noRepeat !== false
    });
    if (!sessionData.questions.length) {
      toast("لا يمكن إنشاء أسئلة غير ملتبسة من هذه الكلمات؛ أضف مفردات أخرى للمكتبة.", "error");
      return;
    }
    const wordsMap = wordMap();
    const targetIds = sessionData.questions.map((q) => q.targetWordId);
    // Persist only JSON-safe settings; never serialize runtime objects or callbacks.
    const persistableConfig = {
      mode,
      source: typeof config.source === "string" ? config.source : "all",
      stageId: typeof config.stageId === "string" ? config.stageId : null,
      stageIds: Array.isArray(config.stageIds) ? config.stageIds.filter((id) => typeof id === "string") : [],
      scopeStageOnly: config.scopeStageOnly === true,
      excludeMastered: config.excludeMastered === true,
      search: typeof config.search === "string" ? config.search : "",
      category: typeof config.category === "string" ? config.category : "all",
      count: config.count === "all" ? "all" : (Number(config.count) || targetWords.length),
      optionCount: Number(config.optionCount) || adaptiveOptions,
      difficulty,
      timerSeconds: Math.max(0, Number(config.timerSeconds) || 0),
      feedback: config.feedback === "end" ? "end" : "instant",
      shuffle: config.shuffle !== false,
      noRepeat: config.noRepeat !== false,
      distractorScope: config.distractorScope === "question-source" ? "question-source" : "library"
    };
    ui.session = {
      id: sessionData.id,
      title,
      questions: sessionData.questions,
      targetIds,
      mode,
      direction: engineMode,
      difficulty,
      results: [],
      current: 0,
      answered: false,
      selectedWordId: null,
      feedbackVisible: false,
      paused: false,
      timerSeconds: mode === "matching" ? 0 : (Number(config.timerSeconds) || 0),
      remainingSeconds: mode === "matching" ? 0 : (Number(config.timerSeconds) || 0),
      startedAt: Date.now(),
      currentAdaptiveOptions: Number(config.optionCount) || adaptiveOptions,
      config: { ...persistableConfig, mode, targetCount: targetIds.length },
      distractorPool: pool,
      warnings: sessionData.warnings,
      matchState: null,
      flashRevealed: false,
      currentWord: () => wordsMap.get(targetIds[ui.session.current])
    };
    ui.view = "session";
    render();
    if (ui.session.timerSeconds) startTimer();
  }

  function startStudioSession(config = ui.studioDraft) {
    const source = config.source || "all";
    let targets = selectWordsForSource(source, config.stageId);
    // Smart quizzes may supply a deterministic, locally selected subset. Keep
    // ownership of vocabulary and session construction in the main app.
    if (Array.isArray(config.targetWordIds)) {
      const selectedIds = new Set(config.targetWordIds.filter(id => typeof id === "string").slice(0, 100));
      targets = targets.filter(word => selectedIds.has(word.id));
    }
    if (source === "due") {
      const direction = window.MilaFSRS.directionForMode(
        config.mode,
        state.settings?.defaultMode === "ar-he" ? "ar-he" : "he-ar"
      );
      targets = dueWords(allWords(), direction);
    }
    if (source === "stage") {
      targets = stageWords(config.stageId || ui.stageId || CATALOG.stages[0]?.id);
    }
    if (source === "selected-stages") {
      const ids = new Set(config.stageIds || []);
      targets = OFFICIAL.filter((w) => ids.has(w.stageId));
    }
    if (config.scopeStageOnly && config.stageId) targets = targets.filter((w) => w.stageId === config.stageId);
    if (config.excludeMastered) targets = targets.filter((w) => !progressOf(w.id).mastered);
    if (config.search) targets = targets.filter((w) => ENGINE.normalizeText(w.he + " " + w.ar).includes(ENGINE.normalizeText(config.search)));
    if (config.category && config.category !== "all") targets = targets.filter((w) => w.category === config.category);
    if (!targets.length) { toast("المصدر المحدد لا يحتوي على كلمات متاحة.", "error"); return; }
    const pool = config.distractorScope === "question-source" ? targets : allWords();
    beginSession(targets, { ...config, distractorPool: pool }, "مختبر التدريب · " + sourceLabel(source));
  }

  function sourceLabel(source) {
    return ({
      all:"كل المكتبة",stage:"مرحلة محددة","selected-stages":"مراحل متعددة",extra:"كلمات إضافية",
      weak:"كلمات ضعيفة",due:"مراجعات مستحقة",mistakes:"أخطاء سابقة",favorites:"المفضلة",new:"كلمات جديدة"
    })[source] || "جلسة تدريب";
  }

  function startTimer() {
    stopTimer();
    if (!ui.session || !ui.session.timerSeconds) return;
    ui.remainingSeconds = ui.session.remainingSeconds || ui.session.timerSeconds;
    ui.timerHandle = setInterval(() => {
      if (!ui.session || ui.session.paused || ui.session.answered || ui.view !== "session") return;
      ui.remainingSeconds -= 1;
      ui.session.remainingSeconds = ui.remainingSeconds;
      const node = $("sessionTimer");
      if (node) {
        node.textContent = formatDuration(ui.remainingSeconds);
        node.classList.toggle("is-warning", ui.remainingSeconds <= 5);
      }
      if (ui.remainingSeconds <= 0) {
        stopTimer();
        if (!ui.session.answered) submitCurrent(false, null, true);
      }
    }, 1000);
  }

  function stopTimer() {
    if (ui.timerHandle) clearInterval(ui.timerHandle);
    ui.timerHandle = null;
  }

  function pauseSession() {
    if (!ui.session) return;
    ui.session.paused = !ui.session.paused;
    ui.paused = ui.session.paused;
    if (ui.session.paused) stopTimer();
    else if (ui.session.timerSeconds && !ui.session.answered) startTimer();
    renderSession();
  }

  function renderSession() {
    const session = ui.session;
    if (!session) { ui.view = "dashboard"; render(); return; }
    if (session.finished && session.summary) {
      renderSessionSummary(session.summary);
      return;
    }
    const index = session.current;
    const total = session.questions.length;
    const q = session.questions[index];
    if (!q) { finishSession(); return; }
    const word = wordMap().get(q.targetWordId);
    const percent = Math.round(index / total * 100);
    const timer = session.timerSeconds ? `<span id="sessionTimer" class="session-timer ${session.remainingSeconds<=5?"is-warning":""}">${formatDuration(session.remainingSeconds)}</span>` : "";
    const prompt = q.prompt;
    const arabicPrompt = session.mode === "ar-he" || session.mode === "typed-ar-he";
    const controls = `<div class="session-controls"><span class="session-footnote">${index+1} من ${total} سؤال · ${esc(session.title)}</span><div class="toolbar-group"><button class="button button-secondary button-small" data-action="pause-session">${session.paused?"متابعة":"إيقاف مؤقت"}</button><button class="button button-quiet button-small" data-action="exit-session">إنهاء الجلسة</button></div></div>`;
    let interaction = "";
    if (session.paused) {
      interaction = emptyState("Ⅱ","الجلسة متوقفة مؤقتًا","اضغط متابعة لاستكمال التمرين.",'<button class="button button-primary" data-action="pause-session">متابعة</button>');
    } else if (session.mode === "flashcards") {
      interaction = `<div class="flashcard"><div class="question-kicker">ACTIVE RECALL · ${index+1}/${total}</div><div class="question-prompt ${arabicPrompt?"arabic":""}" lang="${arabicPrompt?"ar":"he"}" dir="rtl">${esc(prompt)}</div>${session.flashRevealed ? `<div class="flashcard-back">${esc(session.mode==="flashcards" ? (arabicPrompt?word.he:word.ar) : "")}</div><span class="badge badge-green">المعنى الصحيح</span>` : '<p class="question-hint">استرجع المعنى من ذاكرتك قبل إظهاره</p>'}<div class="form-actions"><button class="button button-secondary" data-action="speak" data-word-id="${esc(word.id)}">◖ استمع</button><button class="button button-primary" data-action="reveal-flashcard" ${session.answered?"disabled":""}>${session.flashRevealed?"تم إظهار المعنى":"إظهار المعنى"}</button></div>${session.flashRevealed && !session.answered ? '<div class="rating-row"><button class="button button-danger" data-action="flash-rate" data-rating="again">لم أتذكر</button><button class="button button-secondary" data-action="flash-rate" data-rating="hard">بصعوبة</button><button class="button button-primary" data-action="flash-rate" data-rating="good">جيد</button><button class="button button-gold" data-action="flash-rate" data-rating="easy">سهل</button></div>' : ""}</div>`;
    } else if (session.mode === "matching") {
      if (!session.matchState) createMatchRound();
      interaction = renderMatching();
    } else if (session.mode === "typed-he-ar" || session.mode === "typed-ar-he") {
      const feedback = session.feedbackVisible ? renderFeedback(q, word, session.results[index]) : "";
      interaction = `<div class="question-card"><div class="question-kicker">TYPE THE MEANING</div><div class="question-prompt ${arabicPrompt?"arabic":""}" lang="${arabicPrompt?"ar":"he"}" dir="rtl">${esc(prompt)}</div>
        <form id="typedForm" class="typed-answer-form"><input class="control" id="typedAnswer" name="answer" autocomplete="off" placeholder="اكتب الإجابة هنا" ${session.answered?"disabled":""}><button class="button button-primary" type="submit" ${session.answered?"disabled":""}>تحقق ←</button></form>
        ${feedback}
      </div>`;
    } else {
      const choices = q.choices || [];
      const feedback = session.feedbackVisible ? renderFeedback(q, word, session.results[index]) : "";
      interaction = `<div class="question-card"><div class="question-kicker">MULTIPLE CHOICE · ${session.mode==="ar-he"?"ARABIC → HEBREW":"HEBREW → ARABIC"}</div><p class="question-hint">اختر المعنى الصحيح للكلمة التالية</p><div class="question-prompt ${arabicPrompt?"arabic":""}" lang="${arabicPrompt?"ar":"he"}" dir="rtl">${esc(prompt)}</div>
        <div class="choice-grid">${choices.map((choice,i) => {
          const correct = session.answered && choice.wordId === q.correctWordId;
          const incorrect = session.answered && session.selectedWordId === choice.wordId && !correct;
          return `<button type="button" class="choice-button ${correct?"correct":incorrect?"incorrect":""}" data-action="answer-choice" data-word-id="${esc(choice.wordId)}" ${session.answered?"disabled":""}><span class="choice-index">${["أ","ب","ج","د","هـ"][i]}</span><span class="choice-text">${esc(choice.text)}</span></button>`;
        }).join("")}</div>${feedback}</div>`;
    }
    const advanceButton = session.answered
      ? `<button class="button button-primary" data-action="next-question">${index+1===total?"عرض النتيجة":"السؤال التالي"} ←</button>`
      : `<button class="button button-primary" disabled>أجب للمتابعة</button>`;
    $("appView").innerHTML = `
      ${pageHead("ACTIVE PRACTICE",session.title,"جلسة تدريب مستقلة. يتم حفظ نتائج كل مفردة وربط الأخطاء بمرحلتها.")}
      <div class="session-shell">
        <div class="session-top"><div class="session-progress-copy"><strong>${index+1}</strong> / ${total} سؤال · ${Math.round(session.results.filter(Boolean).length/total*100)}% اكتمل</div>${timer}</div>
        <div class="session-progress"><span style="width:${session.answered?Math.round((index+1)/total*100):percent}%"></span></div>
        ${session.warnings?.length && index===0 ? '<div class="helper-note">' + esc(session.warnings[0]) + '</div>' : ""}
        ${interaction}
        ${controls}
        ${!session.answered && session.mode!=="flashcards" && session.mode!=="matching" ? '<div class="session-controls"><span class="session-footnote">اختصارات: 1–5 للاختيار · Enter للمتابعة · P للإيقاف</span>' + (session.mode.startsWith("typed") ? "" : '') + '</div>' : ""}
        ${session.answered ? '<div class="session-controls"><span class="session-footnote">تم حفظ نتيجتك لهذه الكلمة.</span>' + advanceButton + '</div>' : ""}
      </div>`;
    if ((session.mode === "typed-he-ar" || session.mode === "typed-ar-he") && !session.answered) $("typedAnswer")?.focus();
    if (state.settings.sound && ui.lastAutoSpokenId !== q.targetWordId) {
      ui.lastAutoSpokenId = q.targetWordId;
      speakWord(q.targetWordId);
    }
    if (session.timerSeconds && !session.answered && !session.paused && !ui.timerHandle) startTimer();
    if (typeof Event !== "undefined") window.dispatchEvent(new Event("mila:learning-session-change"));
  }

  function renderFeedback(question, word, result) {
    const correct = Boolean(result?.correct);
    const expected = question.mode === "ar-he" ? word.he : word.ar;
    const rating = result?.needsRating
      ? `<div class="rating-row" aria-label="تقييم الاستدعاء قبل كشف الإجابة">
          <span class="session-footnote" style="align-self:center">كيف تذكّرتها؟</span>
          ${correct ? `
            <button class="button button-danger button-small" data-action="rate-word" data-word-id="${esc(word.id)}" data-rating="again">تذكّرتها بالتخمين</button>
            <button class="button button-secondary button-small" data-action="rate-word" data-word-id="${esc(word.id)}" data-rating="hard">بصعوبة</button>
            <button class="button button-primary button-small" data-action="rate-word" data-word-id="${esc(word.id)}" data-rating="good">بشكل جيد</button>
            <button class="button button-gold button-small" data-action="rate-word" data-word-id="${esc(word.id)}" data-rating="easy">بسهولة</button>
          ` : `
            <button class="button button-danger button-small" data-action="rate-word" data-word-id="${esc(word.id)}" data-rating="again">لم أتذكرها</button>
          `}
        </div>`
      : result?.ratingSubmitted
        ? '<div class="answer-feedback good">تم حفظ تقييمك وجدولة المراجعة بواسطة FSRS-7.</div>'
        : "";
    return `<div class="answer-feedback ${correct?"good":"bad"}">${correct?"إجابة صحيحة — أحسنت.":"ليست صحيحة. الإجابة الصحيحة: "} <strong>${esc(expected)}</strong></div>${rating}`;
  }

  function submitCurrent(correct, selectedWordId = null, timedOut = false) {
    const session = ui.session;
    if (!session || session.answered) return;
    const q = session.questions[session.current];
    const checkpoint = captureLearningCheckpoint([q.targetWordId]);
    const word = wordMap().get(q.targetWordId);
    const answer = ENGINE.gradeAnswer(q, selectedWordId);
    const isCorrect = Boolean(correct && answer.correct);
    session.answered = true;
    session.selectedWordId = selectedWordId;
    session.feedbackVisible = true;
    session.results[session.current] = { ...answer, correct: isCorrect, timedOut, targetWordId: q.targetWordId, needsRating: true, ratingSubmitted: false };
    recordAnswer(q.targetWordId, isCorrect, selectedWordId, null, createAnswerEventId(session.id, session.current, q.targetWordId), { deferFSRS: true });
    if (!persist()) {
      restoreLearningCheckpoint(checkpoint);
      renderSession();
      return;
    }
    stopTimer();
    renderSession();
  }

  function answerChoice(wordId) {
    const session = ui.session;
    if (!session || session.answered || !session.questions[session.current].choices.some((c)=>c.wordId===wordId)) return;
    const graded = ENGINE.gradeAnswer(session.questions[session.current], wordId);
    submitCurrent(graded.correct, wordId);
  }

  function answerTyped(value) {
    const session = ui.session;
    if (!session || session.answered) return;
    const q = session.questions[session.current];
    const checkpoint = captureLearningCheckpoint([q.targetWordId]);
    const word = wordMap().get(q.targetWordId);
    const checked = ENGINE.checkTypedAnswer(word, value, session.mode === "typed-ar-he" ? "ar-he" : "he-ar");
    session.answered = true;
    session.selectedWordId = null;
    session.feedbackVisible = true;
    session.results[session.current] = { correct: checked.correct, targetWordId: q.targetWordId, selectedWordId: null, correctWordId: q.targetWordId, needsRating: true, ratingSubmitted: false };
    recordAnswer(q.targetWordId, checked.correct, null, null, createAnswerEventId(session.id, session.current, q.targetWordId), { deferFSRS: true });
    if (!persist()) {
      restoreLearningCheckpoint(checkpoint);
      renderSession();
      return;
    }
    stopTimer();
    renderSession();
  }

  function createMatchRound() {
    const session = ui.session;
    const start = session.current;
    const entries = session.questions.slice(start, Math.min(start + 4, session.questions.length));
    const ids = entries.map((q) => q.targetWordId);
    const words = ids.map((id) => wordMap().get(id)).filter(Boolean);
    session.matchState = {
      words,
      left: ENGINE.shuffle(words.map((w)=>({id:w.id,text:w.he}))),
      right: ENGINE.shuffle(words.map((w)=>({id:w.id,text:w.ar}))),
      selectedLeft: null,
      matched: [],
      mistakes: 0
    };
  }

  function renderMatching() {
    const match = ui.session.matchState;
    if (!match) return "";
    const left = match.left.map((item)=>`<button class="match-choice ${match.selectedLeft===item.id?"selected":""} ${match.matched.includes(item.id)?"matched":""}" data-action="match-left" data-word-id="${esc(item.id)}" ${match.matched.includes(item.id)?"disabled":""}>${esc(item.text)}</button>`).join("");
    const right = match.right.map((item)=>`<button class="match-choice ${match.matched.includes(item.id)?"matched":""}" data-action="match-right" data-word-id="${esc(item.id)}" ${match.matched.includes(item.id)?"disabled":""}>${esc(item.text)}</button>`).join("");
    const ratingRows = match.words.map(word => {
      const result = ui.session.results.find(item => item?.targetWordId === word.id);
      if (!result?.needsRating) return "";
      if (result.ratingSubmitted) return `<div class="answer-feedback good">${esc(word.he)} — تم تسجيل تقييم FSRS-7.</div>`;
      return `<div class="matching-rating-row"><strong dir="rtl">${esc(word.he)} — ${esc(word.ar)}</strong>
        <div class="rating-row" aria-label="قيّم سهولة تذكّر الزوج">
          <button class="button button-danger button-small" data-action="rate-word" data-word-id="${esc(word.id)}" data-rating="again">بالتخمين</button>
          <button class="button button-secondary button-small" data-action="rate-word" data-word-id="${esc(word.id)}" data-rating="hard">بصعوبة</button>
          <button class="button button-primary button-small" data-action="rate-word" data-word-id="${esc(word.id)}" data-rating="good">بشكل جيد</button>
          <button class="button button-gold button-small" data-action="rate-word" data-word-id="${esc(word.id)}" data-rating="easy">بسهولة</button>
        </div>
      </div>`;
    }).join("");
    return `<div class="question-card"><div class="question-kicker">MATCHING PAIRS</div><h2 class="page-title">اربط كل كلمة بترجمتها</h2><p class="question-hint">اختر كلمة عبرية ثم معناها العربي الصحيح. تم ربط ${match.matched.length} / ${match.words.length}</p><div class="match-grid"><div class="match-column">${left}</div><div class="match-column">${right}</div></div>${match.matched.length===match.words.length ? '<div class="answer-feedback good">اكتمل الربط. قيّم تذكّرك لكل زوج قبل المتابعة.</div>' + ratingRows : ""}</div>`;
  }

  function completeMatchRoundIfRated(session) {
    const match = session?.matchState;
    if (!session || !match || match.matched.length !== match.words.length) return false;
    const start = session.current;
    const groupResults = session.results.slice(start, start + match.words.length);
    if (groupResults.some(result => result?.needsRating && !result.ratingSubmitted)) return false;
    session.current = start + match.words.length;
    session.answered = false;
    session.matchState = null;
    if (session.current >= session.questions.length) finishSession(false);
    else createMatchRound();
    return true;
  }

  function handleMatch(side, id) {
    const session = ui.session;
    if (!session || session.answered) return;
    const match = session.matchState;
    if (!match) return;
    if (side === "left") {
      match.selectedLeft = id;
      renderSession();
      return;
    }
    if (!match.selectedLeft) { toast("اختر الكلمة العبرية أولًا.", "error"); return; }
    const leftId = match.selectedLeft;
    const checkpoint = captureLearningCheckpoint([leftId]);
    if (leftId === id) {
      match.matched.push(id);
      match.selectedLeft = null;
      const word = wordMap().get(id);
      const q = session.questions.find((item)=>item.targetWordId===id);
      if (q) {
        const idx = session.questions.indexOf(q);
        session.results[idx] = { correct: true, targetWordId: id, needsRating: true, ratingSubmitted: false };
        recordAnswer(id, true, id, null, createAnswerEventId(session.id, idx, id + ":matching-correct"), { deferFSRS: true });
      }
      if (match.matched.length === match.words.length) {
        session.answered = true;
        completeMatchRoundIfRated(session);
      }
    } else {
      match.mistakes += 1;
      const word = wordMap().get(leftId);
      const q = session.questions.find((item)=>item.targetWordId===leftId);
      if (q) {
        const idx = session.questions.indexOf(q);
        if (!session.results[idx]) {
          session.results[idx] = { correct: false, targetWordId: leftId };
          recordAnswer(leftId, false, id, null, createAnswerEventId(session.id, idx, leftId + ":matching-wrong"));
        }
      }
      toast("هذا الربط غير صحيح. جرّب مرة أخرى.", "error");
      match.selectedLeft = null;
    }
    if (!persist()) {
      restoreLearningCheckpoint(checkpoint);
      renderSession();
      if (ui.session?.timerSeconds && !ui.session?.answered) startTimer();
      return;
    }
    renderSession();
  }

  function rateFlashcard(rating) {
    const session = ui.session;
    if (!session || session.answered) return;
    const q = session.questions[session.current];
    const checkpoint = captureLearningCheckpoint([q.targetWordId]);
    const good = rating !== "again";
    session.answered = true;
    session.feedbackVisible = true;
    session.results[session.current] = { correct: good, targetWordId: q.targetWordId, correctWordId: q.targetWordId };
    recordAnswer(
      q.targetWordId,
      good,
      null,
      null,
      createAnswerEventId(session.id, session.current, q.targetWordId),
      { rating }
    );
    if (!persist()) {
      restoreLearningCheckpoint(checkpoint);
      renderSession();
      return;
    }
    renderSession();
  }

  function nextQuestion() {
    const session = ui.session;
    if (!session || !session.answered) return;
    const checkpoint = captureLearningCheckpoint([]);
    const previousResult = session.results[session.current];
    if (previousResult?.needsRating && !previousResult.ratingSubmitted) {
      toast("قيّم سهولة تذكّرك أولًا حتى يحدد FSRS-7 موعد المراجعة.", "error");
      return;
    }
    const nextIndex = session.current + 1;
    if (session.difficulty === "adaptive" && nextIndex < session.questions.length) {
      const direction = previousResult?.correct ? 1 : -1;
      session.currentAdaptiveOptions = clamp(session.currentAdaptiveOptions + direction, 2, 5);
      const nextQuestion = session.questions[nextIndex];
      const nextWord = wordMap().get(nextQuestion.targetWordId);
      const adaptiveQuestion = ENGINE.buildQuestion(nextWord, session.distractorPool || allWords(), {
        mode: session.mode === "ar-he" || session.mode === "typed-ar-he" ? "ar-he" : "he-ar",
        optionCount: session.currentAdaptiveOptions
      });
      if (adaptiveQuestion) session.questions[nextIndex] = adaptiveQuestion;
    }
    session.current += 1;
    session.answered = false;
    session.selectedWordId = null;
    session.feedbackVisible = false;
    session.flashRevealed = false;
    session.remainingSeconds = session.timerSeconds;
    if (session.current >= session.questions.length) {
      finishSession(false);
      if (!persist()) {
        restoreLearningCheckpoint(checkpoint);
        renderSession();
        return;
      }
    } else {
      renderSession();
      if (session.timerSeconds) startTimer();
    }
  }

  function finishSession(persistState = true) {
    const session = ui.session;
    if (!session) return false;
    if (session.results.some(result => result?.needsRating && !result.ratingSubmitted)) {
      toast("قيّم الكلمات التي استدعيتها قبل إنهاء الجلسة حتى لا تضيع مراجعات FSRS-7.", "error");
      return false;
    }
    const checkpoint = persistState ? captureLearningCheckpoint([]) : null;
    stopTimer();
    const results = session.results.filter(Boolean);
    const summary = ENGINE.summarizeSession(results);
    const sessionRecord = {
      id: session.id,
      title: session.title,
      startedAt: session.startedAt,
      finishedAt: Date.now(),
      total: summary.total,
      correct: summary.correct,
      incorrect: summary.incorrect,
      accuracy: summary.accuracy,
      wrongWordIds: summary.wrongWordIds,
      settings: { ...session.config, mode: session.mode }
    };
    state.sessions.push(sessionRecord);
    if (state.sessions.length > 500) state.sessions.splice(0, state.sessions.length-500);
    const wrong = summary.wrongWordIds;
    state.lastSessionSummary = sessionRecord;
    ui.session = { ...session, summary: sessionRecord, finished: true };
    if (persistState && !persist()) {
      restoreLearningCheckpoint(checkpoint);
      renderSession();
      return false;
    }
    renderSessionSummary(sessionRecord);
    return true;
  }

  function renderSessionSummary(record) {
    const wrongWords = record.wrongWordIds.map((id)=>wordMap().get(id)).filter(Boolean);
    $("appView").innerHTML = `
      ${pageHead("SESSION COMPLETE","اكتملت جلسة التدريب","تم تسجيل نتيجة كل كلمة في مكتبتك وجدولة المراجعة التالية.")}
      <div class="session-summary"><div class="eyebrow" style="justify-content:center">YOUR SESSION REPORT</div><div class="summary-score">${record.accuracy}%</div><div class="summary-sub">دقة هذه الجلسة · ليست علامة امتحان رسمية</div>
        <div class="summary-grid"><div class="summary-metric"><strong>${record.total}</strong><small>إجمالي الأسئلة</small></div><div class="summary-metric"><strong>${record.correct}</strong><small>إجابات صحيحة</small></div><div class="summary-metric"><strong>${record.incorrect}</strong><small>إجابات خاطئة</small></div></div>
        <p class="page-subtitle">${record.accuracy>=85?"أداء قوي. انتقل إلى مستوى أصعب أو اعمل على سرعة الاسترجاع.":record.accuracy>=60?"أداء متوسط. ركز على إعادة الكلمات التي أخطأت فيها.":"هذه الجلسة كشفت نقاطًا تحتاج مراجعة؛ استخدم قائمة الأخطاء بدل إعادة المكتبة كاملة."}</p>
        ${wrongWords.length ? '<div class="section-divider"></div><div class="panel-heading"><h3>الكلمات التي تحتاج مراجعة</h3><span class="badge badge-red">' + wrongWords.length + '</span></div><div class="due-list">' + wrongWords.map(w=>`<div class="due-item"><span class="hebrew-chip" lang="he" dir="rtl">${esc(w.he)}</span><div class="due-meaning"><strong lang="ar" dir="rtl">${esc(w.ar)}</strong><small>${esc(w.stageTitle||"كلمات إضافية")}</small></div></div>`).join("") + '</div>' : '<div class="answer-feedback good">رائع — لا توجد أخطاء في هذه الجلسة.</div>'}
        <div class="summary-actions"><button class="button button-primary" data-action="replay-wrong" ${wrongWords.length?"":"disabled"}>إعادة الأخطاء</button><button class="button button-secondary" data-action="open-studio">جلسة جديدة</button><button class="button button-quiet" data-action="finish-to-dashboard">الرئيسية</button></div>
      </div>`;
    if (typeof Event !== "undefined") window.dispatchEvent(new Event("mila:learning-session-change"));
  }

  function renderExtrasPanel() {
    renderLibrary();
    $("extraHebrew")?.focus();
  }

  /**
   * Import words selected in the contextual reading lab as one atomic local
   * state update. Only the selected source sentence is retained as a plain-text
   * note; the full pasted passage is never persisted.
   */
  function addReadingLabWords(items) {
    if (!Array.isArray(items) || items.length < 1 || items.length > 30) {
      return { ok: false, error: "حدد من كلمة واحدة إلى 30 كلمة." };
    }
    if (state.extras.length + items.length > 5000) {
      return { ok: false, error: "وصلت مكتبتك الشخصية إلى الحد الأقصى البالغ 5000 مفردة." };
    }
    const known = new Set(allWords().map(word => ENGINE.normalizeText(word.he)));
    const additions = [];
    for (const item of items) {
      const he = String(item?.he || "").normalize("NFC").trim();
      const ar = String(item?.ar || "").normalize("NFC").trim();
      if (!he || !ar || he.length > 100 || ar.length > 240 || /[<>]/.test(he + ar) ||
          !/[\u05D0-\u05EA]/u.test(he)) {
        return { ok: false, error: "توجد كلمة أو ترجمة غير صالحة؛ لم يتم حفظ أي كلمة." };
      }
      const key = ENGINE.normalizeText(he);
      if (known.has(key)) continue;
      known.add(key);
      const context = String(item.context || "").replace(/[<>]/g, "").slice(0, 430);
      additions.push({
        id: uid(), he, ar, source: "extra", tags: ["مختبر النصوص"],
        notes: context ? "سياق من النص: " + context : "أضيفت من مختبر النصوص",
        createdAt: Date.now()
      });
    }
    if (!additions.length) return { ok: false, error: "كل الكلمات المحددة موجودة بالفعل في مكتبتك." };
    const previousLength = state.extras.length;
    state.extras.push(...additions);
    if (!persist()) {
      state.extras.splice(previousLength);
      return { ok: false, error: "تعذر حفظ الكلمات محليًا؛ لم نغيّر المكتبة." };
    }
    invalidateWordIndex();
    toast("أُضيفت " + additions.length + " كلمة من النص إلى مكتبتك.");
    return { ok: true, added: additions.length, ids: additions.map(item => item.id), wordIds: additions.map(item => ({ he: item.he, id: item.id })) };
  }

  function addExtra(event) {
    event.preventDefault();
    const form = event.target;
    const he = form.elements.he.value.trim().normalize("NFC");
    const ar = form.elements.ar.value.trim().normalize("NFC");
    if (!he || !ar) { toast("أدخل الكلمة ومعناها الصحيح.", "error"); return; }
    if (he.length > 100 || ar.length > 240 || /[<>]/.test(he+ar)) { toast("تحقق من طول الكلمة وعدم إدخال وسوم HTML.", "error"); return; }
    const duplicate = state.extras.some((w)=>ENGINE.normalizeText(w.he)===ENGINE.normalizeText(he));
    const duplicateOfficial = OFFICIAL.some((w)=>ENGINE.normalizeText(w.he)===ENGINE.normalizeText(he));
    if (duplicate || duplicateOfficial) { toast("هذه الكلمة موجودة مسبقًا في المكتبة.", "error"); return; }
    state.extras.push({ id: uid(), he, ar, source:"extra", tags:[], createdAt:Date.now() });
    if (!persist()) { state.extras.pop(); return; }
    invalidateWordIndex();
    toast("أضيفت المفردة إلى بنك الكلمات.");
    renderLibrary();
  }

  function editExtra(id) {
    const word = state.extras.find((w)=>w.id===id);
    if (!word) return;
    openModal("تعديل مفردة","حدّث الكلمة أو معناها الصحيح.",`
      <div class="field"><label>الكلمة بالعبرية</label><input class="control" id="editHe" value="${esc(word.he)}" maxlength="100" dir="rtl"></div>
      <div class="field" style="margin-top:10px"><label>المعنى بالعربية</label><input class="control" id="editAr" value="${esc(word.ar)}" maxlength="240"></div>`,
      "حفظ التعديل",()=>{
        const he=$("editHe").value.trim(),ar=$("editAr").value.trim();
        if (!he||!ar||/[<>]/.test(he+ar)) {toast("بيانات غير صالحة.","error");return false;}
        const duplicate=state.extras.some((w)=>w.id!==id&&ENGINE.normalizeText(w.he)===ENGINE.normalizeText(he))||OFFICIAL.some((w)=>ENGINE.normalizeText(w.he)===ENGINE.normalizeText(he));
        if(duplicate){toast("هذه الكلمة موجودة مسبقًا.","error");return false;}
        word.he=he;word.ar=ar;persist();invalidateWordIndex();render();toast("تم تحديث المفردة.");return true;
      });
  }

  function deleteExtra(id) {
    const index=state.extras.findIndex((w)=>w.id===id);
    if(index<0)return;
    const word=state.extras[index];
    openModal("حذف مفردة","سيتم حذف هذه المفردة من بنكك الشخصي. تبقى سجلات الجلسات السابقة محفوظة.",`<div class="hebrew-chip" style="display:inline-block">${esc(word.he)}</div><p>${esc(word.ar)}</p>`,"حذف",()=>{
      state.extras.splice(index,1);delete state.progress[id];state.mistakes=state.mistakes.filter(m=>m.wordId!==id);persist();invalidateWordIndex();render();toast("تم حذف المفردة.");return true;
    },"button-danger");
  }

  function bulkImport() {
    openModal("إضافة مجموعة كلمات","أدخل كلمة واحدة في كل سطر بالصيغة: الكلمة العبرية | المعنى العربي.",`
      <textarea id="bulkWords" class="control" rows="8" placeholder=""></textarea>
      <p class="helper-note">سيتم تجاهل الأسطر الفارغة والتكرارات. لا تكتب أربع إجابات؛ معنى واحد صحيح لكل كلمة.</p>`,
      "استيراد الكلمات",()=>{
        const raw=$("bulkWords").value;
        const rows=raw.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
        if(rows.length>500){toast("الحد الأقصى 500 سطر في المرة الواحدة.","error");return false;}
        let added=0,skipped=0;
        const knownWords = new Set(allWords().map(word => ENGINE.normalizeText(word.he)));
        for(const line of rows){
          const parts=line.split(/[|｜]/);
          if(parts.length<2){skipped++;continue;}
          const he=parts.shift().trim(),ar=parts.join("|").trim();
          if(!he||!ar||he.length>100||ar.length>240||/[<>]/.test(he+ar)){skipped++;continue;}
          const normalizedHebrew = ENGINE.normalizeText(he);
          if(knownWords.has(normalizedHebrew)){skipped++;continue;}
          knownWords.add(normalizedHebrew);
          state.extras.push({id:uid(),he,ar,source:"extra",tags:[],createdAt:Date.now()});added++;
        }
        if(!persist()){state.extras.splice(-added,added);return false;}
        if(added)invalidateWordIndex();
        toast("تم استيراد "+added+" كلمة"+(skipped?"، وتجاهل "+skipped+" سطرًا مكررًا أو غير صالح.":"."));renderLibrary();return true;
      });
  }

  function openModal(title, copy, body, confirmLabel, onConfirm, confirmClass="button-primary") {
    const root=$("modalRoot");
    root.innerHTML=`<div class="modal-backdrop" data-action="modal-backdrop"><div class="modal-card" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h3>${esc(title)}</h3><p>${esc(copy)}</p><div>${body}</div><div class="modal-actions"><button class="button ${confirmClass}" id="modalConfirm">${esc(confirmLabel)}</button><button class="button button-secondary" data-action="close-modal">إلغاء</button></div></div></div>`;
    $("modalConfirm").addEventListener("click",()=>{if(onConfirm()!==false)root.innerHTML="";});
  }

  function toggleFavorite(id) {
    const p=progressOf(id);
    state.progress[id]={...p,favorite:!p.favorite};
    persist();render();
    toast(state.progress[id].favorite?"أضيفت إلى المفضلة.":"أزيلت من المفضلة.");
  }

  function toggleMastered(id) {
    const p=progressOf(id);
    state.progress[id]={...p,mastered:!p.mastered};
    persist();render();
  }

  function speakWord(id) {
    const word=wordMap().get(id);
    if(!word)return;
    if(!("speechSynthesis" in window)){toast("النطق الصوتي غير مدعوم في هذا المتصفح.","error");return;}
    try{
      window.speechSynthesis.cancel();
      const utterance=new SpeechSynthesisUtterance(word.he);
      utterance.lang="he-IL";utterance.rate=.82;
      const voices=window.speechSynthesis.getVoices();
      const voice=voices.find(v=>/^he(-|_)/i.test(v.lang));
      if(voice)utterance.voice=voice;
      window.speechSynthesis.speak(utterance);
    }catch{toast("تعذر تشغيل النطق الصوتي.","error");}
  }

  function exportText(filename, content, type) {
    const blob=new Blob([content],{type});
    const url=URL.createObjectURL(blob);
    const anchor=document.createElement("a");
    anchor.href=url;anchor.download=filename;document.body.appendChild(anchor);anchor.click();anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  function exportBackup() {
    try {
      const adaptiveRaw = JSON.parse(localStorage.getItem("mila-yaelnet-adaptive-v1") || "null");
      const adaptive = window.MilaAdaptiveEngine?.normalizeState
        ? window.MilaAdaptiveEngine.normalizeState(adaptiveRaw)
        : null;
      const backup = STORE.exportBackup(state, adaptive);
      exportText("mila-yaelnet-backup-" + localDate() + ".json", backup, "application/json;charset=utf-8");
      toast("تم تنزيل النسخة الاحتياطية، وتشمل تقدم التدريب التكيفي. احتفظ بها خارج المتصفح.");
    } catch (error) {
      toast(error.message || "تعذر إنشاء النسخة.", "error");
    }
  }

  function importBackup() { $("backupFile")?.click(); }

  async function readBackupFile(file) {
    if(!file)return;
    if(file.size>4_000_000){toast("حجم الملف أكبر من 4 ميغابايت.","error");return;}
    try{
      const text = await file.text();
      const valid = STORE.validateBackup(text);
      if (!valid.ok) { toast(valid.error, "error"); return; }
      const parsedBackup = JSON.parse(text);
      const hasAdaptiveBackup = Object.prototype.hasOwnProperty.call(parsedBackup, "adaptive");
      let adaptiveBackup = null;
      if (hasAdaptiveBackup) {
        if (!parsedBackup.adaptive || parsedBackup.adaptive.version !== 1 ||
            !window.MilaAdaptiveEngine?.normalizeState) {
          toast("بيانات التدريب التكيفي في النسخة غير صالحة أو غير متوافقة.", "error");
          return;
        }
        adaptiveBackup = window.MilaAdaptiveEngine.normalizeState(parsedBackup.adaptive);
      }
      const importPayload = hasAdaptiveBackup
        ? JSON.stringify({ ...parsedBackup, adaptive: adaptiveBackup })
        : text;
      openModal("تأكيد استعادة النسخة", "سيتم استبدال بيانات التعلم الحالية بالنسخة المستوردة. صدّر نسخة من بياناتك الحالية أولًا إذا أردت الاحتفاظ بها.",
        `<div class="helper-note">الكلمات الإضافية: ${valid.state.extras.length} · الجلسات: ${valid.state.sessions.length} · سجلات التقدم: ${Object.keys(valid.state.progress).length}${hasAdaptiveBackup ? " · يتضمن تقدم التدريب التكيفي" : " · نسخة قديمة بلا بيانات تكيفية"}</div>`,
        "استعادة البيانات", () => {
          const imported = STORE.importBackup(importPayload, localStorage);
          if (!imported.ok) {
            toast(imported.error || "تعذر استعادة النسخة الاحتياطية.", "error");
            return false;
          }
          toast(hasAdaptiveBackup
            ? "تمت استعادة بيانات المنصة والتدريب التكيفي."
            : "تمت استعادة بيانات المنصة. النسخة قديمة ولم تغيّر تقدم التدريب التكيفي الحالي.");
          window.setTimeout(() => location.reload(), 250);
          return true;
        });
    }catch(error){window.MilaErrorMonitor?.captureException?.(error,{area:"backup",action:"read-import"});toast("تعذرت قراءة ملف النسخة الاحتياطية.","error");}
  }

  function exportCsv() {
    const rows=[["Hebrew","Arabic meaning","Source","Attempts","Correct","Accuracy","Favorite","Mastered"]];
    for(const word of allWords()){
      const p=progressOf(word.id),attempts=Number(p.attempts)||0,correct=Number(p.correct)||0;
      rows.push([word.he,word.ar,word.source,attempts,correct,attempts?Math.round(correct/attempts*100):0,p.favorite?"yes":"no",p.mastered?"yes":"no"]);
    }
    const csv="\uFEFF"+rows.map(row=>row.map(value=>'"'+String(value??"").replace(/"/g,'""')+'"').join(",")).join("\r\n");
    exportText("mila-vocabulary-"+localDate()+".csv",csv,"text/csv;charset=utf-8");
    toast("تم تصدير الكلمات وبيانات التقدم إلى CSV.");
  }

  function printReport() {
    window.print();
  }

  function setPreset(name) {
    const presets={
      quick:{source:"all",mode:"he-ar",count:10,optionCount:4,difficulty:"medium",timerSeconds:0,shuffle:true,noRepeat:true,feedback:"instant",excludeMastered:false,distractorScope:"library"},
      weak:{source:"weak",mode:"he-ar",count:"all",optionCount:4,difficulty:"medium",timerSeconds:0,shuffle:true,noRepeat:true,feedback:"instant",excludeMastered:false,distractorScope:"library"},
      exam:{source:"all",mode:"he-ar",count:20,optionCount:4,difficulty:"hard",timerSeconds:30,shuffle:true,noRepeat:true,feedback:"end",excludeMastered:false,distractorScope:"library"},
      reverse:{source:"all",mode:"ar-he",count:15,optionCount:4,difficulty:"hard",timerSeconds:20,shuffle:true,noRepeat:true,feedback:"instant",excludeMastered:false,distractorScope:"library"},
      due:{source:"due",mode:"he-ar",count:"all",optionCount:3,difficulty:"easy",timerSeconds:0,shuffle:true,noRepeat:true,feedback:"instant",excludeMastered:false,distractorScope:"library"}
    };
    ui.studioDraft={...ui.studioDraft,...presets[name]};
    ui.view="studio";render();
    toast("تم تطبيق قالب "+name+". راجع الإعدادات ثم أنشئ الجلسة.");
  }

  function savePreset() {
    const form = $("studioForm");
    if (form) {
      const values = new FormData(form);
      ui.studioDraft = {
        ...ui.studioDraft,
        source: String(values.get("source") || "all"),
        stageId: String(values.get("stageId") || ui.stageId || CATALOG.stages[0]?.id),
        mode: String(values.get("mode") || "he-ar"),
        count: values.get("count") === "all" ? "all" : Number(values.get("count") || 10),
        optionCount: Number(values.get("optionCount") || 4),
        difficulty: String(values.get("difficulty") || "medium"),
        timerSeconds: Number(values.get("timerSeconds") || 0),
        feedback: String(values.get("feedback") || "instant"),
        shuffle: form.querySelector('[name="shuffle"]')?.checked ?? false,
        noRepeat: form.querySelector('[name="noRepeat"]')?.checked ?? false,
        excludeMastered: form.querySelector('[name="excludeMastered"]')?.checked ?? false,
        distractorScope: String(values.get("distractorScope") || "library"),
        stageIds: [...form.querySelectorAll('[data-config="stageIds"]:checked')].map((x) => x.value)
      };
    }
    const name=prompt("اسم القالب الذي تريد حفظه:");
    if(!name?.trim())return;
    const presets=Array.isArray(state.settings.presets)?state.settings.presets:[];
    presets.push({id:uid(),name:name.trim().slice(0,50),config:{...ui.studioDraft,stageIds:[...(ui.studioDraft.stageIds||[])]}});
    state.settings.presets=presets.slice(-20);
    persist();
    renderStudio();
    toast("تم حفظ القالب وأصبح متاحًا في «قوالبي المحفوظة».");
  }

  function showShortcuts() {
    openModal("اختصارات لوحة المفاتيح","هذه الاختصارات تعمل داخل الجلسة عندما لا يكون المؤشر داخل حقل كتابة.",`
      <div class="shortcut-list">
        <div class="shortcut-item"><span>اختيار إجابة</span><kbd>1–5</kbd></div><div class="shortcut-item"><span>التالي / تحقق</span><kbd>Enter</kbd></div>
        <div class="shortcut-item"><span>كشف بطاقة</span><kbd>Space</kbd></div><div class="shortcut-item"><span>إيقاف مؤقت</span><kbd>P</kbd></div>
        <div class="shortcut-item"><span>إغلاق</span><kbd>Esc</kbd></div><div class="shortcut-item"><span>الرئيسية</span><kbd>1</kbd></div>
      </div>`,"فهمت",()=>true);
  }

  function handleAction(action, target) {
    if (action.startsWith("reading-lab-")) {
      if (!readingLabUI) { toast("مختبر النصوص غير متاح الآن. حدّث الصفحة ثم حاول مجددًا.", "error"); return; }
      try {
        const result = readingLabUI.handleAction(action, target);
        if (result && typeof result.then === "function") result.catch(error => {
          console.error("Mila reading-lab action failed:", action, error);
          window.MilaErrorMonitor?.captureException?.(error, { area: "reading-lab", action });
          toast("تعذر إكمال العملية. لم يتغير تقدمك الدراسي.", "error");
        });
      } catch (error) {
        console.error("Mila reading-lab action failed:", action, error);
        window.MilaErrorMonitor?.captureException?.(error, { area: "reading-lab", action });
        toast("تعذر إكمال العملية. لم يتغير تقدمك الدراسي.", "error");
      }
      return;
    }
    if (action.startsWith("smart-")) {
      if (!smartLearningUI) { toast("تعذر تحميل مسار التعلم الذكي. يمكنك متابعة الأدوات المعتادة.", "error"); return; }
      Promise.resolve(smartLearningUI.handleAction(action, target)).catch((error) => {
        console.error("Mila smart-learning action failed:", action, error);
        window.MilaErrorMonitor?.captureException?.(error, { area: "smart-learning", action });
        toast("تعذر إكمال المساعدة الذكية. بقي تقدمك الدراسي كما هو.", "error");
      });
      return;
    }
    if (action.startsWith("expression-")) {
      if (!expressionUI) {
        toast("تعذر تحميل مكتبة التعابير. حدّث الصفحة ثم حاول مرة أخرى.", "error");
        return;
      }
      Promise.resolve(expressionUI.handleAction(action, target)).catch((error) => {
        console.error("Mila expression action failed:", action, error);
        window.MilaErrorMonitor?.captureException?.(error, { area: "expressions", action });
        toast("تعذر إكمال العملية. بقيت بيانات التعبير المحفوظة كما هي.", "error");
      });
      return;
    }
    const id=target.dataset.wordId;
    switch(action){
      case "go-dashboard": case "finish-to-dashboard": navigate("dashboard");break;
      case "open-studio": navigate("studio");break;
      case "open-studio-stage": ui.stageId=target.dataset.stageId;ui.studioDraft.source="stage";ui.studioDraft.stageIds=[ui.stageId];navigate("studio");break;
      case "open-stage": navigate("stage",{stageId:target.dataset.stageId,tab:"words"});break;
      case "stage-quiz": ui.stageId=target.dataset.stageId;startStudioSession({...ui.studioDraft,source:"stage",stageId:ui.stageId,stageIds:[ui.stageId],count:"all"});break;
      case "stage-tab": ui.stageTab=target.dataset.tab;ui.wordListPage=1;renderStage();break;
      case "flip-card": ui.studyFlipped=!ui.studyFlipped;renderStage();break;
      case "next-card": ui.studyIndex=(ui.studyIndex+1)%stageWords(ui.stageId).length;ui.studyFlipped=false;renderStage();break;
      case "practice-stage-source": {
        const stageId = target.dataset.stageId || ui.stageId;
        const requestedSource = target.dataset.source || "stage";
        // "all" is not a valid source for a stage-page quiz. Normalize it
        // while preserving stage-local due and mistake review entry points.
        const source = requestedSource === "all" ? "stage" : requestedSource;
        ui.stageId = stageId;
        startStudioSession({
          ...ui.studioDraft,
          source,
          stageId,
          stageIds: [stageId],
          scopeStageOnly: source !== "stage",
          count: "all"
        });
        break;
      }
      case "practice-source": ui.studioDraft.source=target.dataset.source;startStudioSession({...ui.studioDraft,source:target.dataset.source,count:"all"});break;
      case "library-filter": ui.libraryFilter=target.dataset.filter;ui.wordListPage=1;renderLibrary();break;
      case "word-list-page": ui.wordListPage=Number(target.dataset.page)||1;render();break;
      case "review-filter": ui.reviewFilter=target.dataset.filter;ui.wordListPage=1;renderReview();break;
      case "toggle-favorite": toggleFavorite(id);break;
      case "toggle-mastered": toggleMastered(id);break;
      case "rate-word": setReviewRating(id,target.dataset.rating);break;
      case "speak": speakWord(id);break;
      case "edit-extra": editExtra(id);break;
      case "delete-extra": deleteExtra(id);break;
      case "bulk-import": bulkImport();break;
      case "answer-choice": answerChoice(id);break;
      case "next-question": nextQuestion();break;
      case "pause-session": pauseSession();break;
      case "exit-session": if(confirm("هل تريد إنهاء الجلسة الحالية؟")){stopTimer();ui.session=null;navigate("dashboard");}break;
      case "reveal-flashcard": if(ui.session){ui.session.flashRevealed=true;renderSession();}break;
      case "flash-rate": rateFlashcard(target.dataset.rating);break;
      case "match-left": handleMatch("left",id);break;
      case "match-right": handleMatch("right",id);break;
      case "export-backup": exportBackup();break;
      case "import-backup": importBackup();break;
      case "export-csv": exportCsv();break;
      case "print-report": printReport();break;
      case "preset": setPreset(target.dataset.preset);break;
      case "save-preset": savePreset();break;
      case "apply-saved-preset": {
        const preset=(state.settings.presets||[]).find((item)=>item.id===target.dataset.presetId);
        if(!preset){toast("القالب غير موجود.","error");break;}
        ui.studioDraft={...ui.studioDraft,...preset.config,stageIds:[...(preset.config.stageIds||[])]};
        ui.view="studio";renderStudio();toast("تم تطبيق القالب: "+preset.name);break;
      }
      case "delete-saved-preset": {
        const before=state.settings.presets||[];
        state.settings.presets=before.filter((item)=>item.id!==target.dataset.presetId);
        persist();renderStudio();toast("تم حذف القالب.");break;
      }
      case "retry-view-module":
        if (ui.view === "expressions") void ensureExpressionUI().then(render).catch(() => showLazyModuleError("تعذر تحميل مكتبة التعابير."));
        else if (ui.view === "reading-lab") void ensureReadingLabUI().then(render).catch(() => showLazyModuleError("تعذر تحميل مختبر النصوص."));
        break;
      case "show-shortcuts": showShortcuts();break;
      case "toggle-theme": setTheme(state.settings.theme==="dark"?"light":"dark");render();break;
      case "toggle-sidebar": {
        const opening = !document.body.classList.contains("sidebar-open");
        document.body.classList.toggle("sidebar-open", opening);
        if ($("sidebarBackdrop")) $("sidebarBackdrop").hidden = !opening;
        break;
      }
      case "close-modal": $("modalRoot").innerHTML="";break;
      case "replay-wrong": {
        const record=ui.session?.summary || state.sessions[state.sessions.length-1];
        const words=(record?.wrongWordIds||[]).map((wordId)=>wordMap().get(wordId)).filter(Boolean);
        ui.session=null;beginSession(words,{mode:"he-ar",count:"all",distractorPool:allWords()},"إعادة الكلمات الخاطئة");break;
      }
      case "modal-backdrop": if(target === $("modalRoot").firstElementChild) $("modalRoot").innerHTML="";break;
    }
  }

  function bindEvents() {
    // Capture-phase delegation makes controls reliable even when a nested widget
    // stops bubbling. Resolve the nearest Element defensively (SVG/text targets).
    document.addEventListener("click",(event)=>{
      const origin = event.target instanceof Element ? event.target : event.target?.parentElement;
      const button = origin?.closest("[data-action],[data-view]");
      // A click inside the modal can resolve to its backdrop ancestor. Only a
      // direct click on the backdrop surface itself should dismiss the dialog.
      if (button?.dataset.action === "modal-backdrop" && origin !== button) return;
      if(!button || button.disabled || button.getAttribute("aria-disabled") === "true") return;
      if(button.dataset.view && !button.dataset.action){
        event.preventDefault();
        try { navigate(button.dataset.view); }
        catch(error){ console.error("Mila navigation failed:", error); window.MilaErrorMonitor?.captureException?.(error,{area:"platform",action:"navigation"}); toast("تعذر فتح الصفحة. أعد المحاولة؛ إذا تكرر الخطأ فحدّث الصفحة.", "error"); }
        return;
      }
      if(button.dataset.action){
        event.preventDefault();
        try { handleAction(button.dataset.action,button); }
        catch(error){ console.error("Mila action failed:", button.dataset.action, error); window.MilaErrorMonitor?.captureException?.(error,{area:"platform",action:"delegated-action"}); toast("تعذر تنفيذ هذا الإجراء: "+(error?.message || "خطأ غير متوقع"), "error"); }
      }
    }, true);

    document.addEventListener("submit",(event)=>{
      if(event.target.id==="expression-create-form"||event.target.id==="expression-edit-form"){
        event.preventDefault();
        if(!expressionUI){toast("تعذر تحميل محرر التعابير.","error");return;}
        Promise.resolve(expressionUI.handleSubmit(event)).catch((error)=>{
          console.error("Mila expression save failed:",error);
          toast("تعذر حفظ التعبير. لم نغيّر النسخة المحفوظة.","error");
        });
        return;
      }
      if(event.target.id==="extraForm"){addExtra(event);return;}
      if(event.target.id==="typedForm"){event.preventDefault();answerTyped(event.target.elements.answer.value);return;}
      if(event.target.id==="studioForm"){
        event.preventDefault();
        const form=event.target;
        const values=new FormData(form);
        const selectedStages=[...form.querySelectorAll('[data-config="stageIds"]:checked')].map((x)=>x.value);
        ui.studioDraft={
          source:String(values.get("source")||"all"),
          mode:String(values.get("mode")||"he-ar"),
          count:values.get("count")==="all"?"all":Number(values.get("count")||10),
          optionCount:Number(values.get("optionCount")||4),
          difficulty:String(values.get("difficulty")||"medium"),
          timerSeconds:Number(values.get("timerSeconds")||0),
          shuffle:(form.querySelector('[name="shuffle"]')?.checked ?? false),
          noRepeat:(form.querySelector('[name="noRepeat"]')?.checked ?? false),
          feedback:String(values.get("feedback")||"instant"),
          excludeMastered:(form.querySelector('[name="excludeMastered"]')?.checked ?? false),
          distractorScope:String(values.get("distractorScope")||"library"),
          stageIds:selectedStages,
          stageId:String(values.get("stageId") || ui.stageId || CATALOG.stages[0]?.id)
        };
        if(ui.studioDraft.source==="selected-stages"&&!selectedStages.length){toast("اختر مرحلة واحدة على الأقل.","error");return;}
        startStudioSession(ui.studioDraft);
      }
    }, true);

    document.addEventListener("change",(event)=>{
      if(event.target.dataset?.expressionInput==="backup-file"){
        if(expressionUI)Promise.resolve(expressionUI.handleChange(event)).catch((error)=>{
          console.error("Mila expression backup restore failed:",error);
          toast("تعذر استيراد النسخة. بقيت المكتبة الحالية كما هي.","error");
        });
        return;
      }
      if(event.target.id==="sourceSelect")updateStudioAvailability();
      if(event.target.id==="singleStageSelect"){ui.studioDraft.stageId=event.target.value;updateStudioAvailability();}
      if(event.target.id==="backupFile"){readBackupFile(event.target.files?.[0]);event.target.value="";}
      if(event.target.id==="dailyGoalSetting"){
        state.settings.dailyGoal=clamp(Number(event.target.value)||10,1,100);persist();toast("تم تحديث الهدف اليومي.");render();
      }
      if(event.target.dataset.setting){
        state.settings[event.target.dataset.setting]=event.target.checked;persist();applySettings();toast("تم حفظ الإعداد.");
      }
      if(event.target.dataset.config==="stageIds"){
        ui.studioDraft.stageIds=[...document.querySelectorAll('[data-config="stageIds"]:checked')].map(x=>x.value);
        updateStudioAvailability();
      }
    });

    document.addEventListener("input",(event)=>{
      if(event.target.dataset?.expressionInput){
        try { expressionUI?.handleInput(event); }
        catch(error){ console.error("Mila expression input failed:",error); }
        return;
      }
      if(event.target.dataset.input==="library-search" || event.target.dataset.input==="stage-search"){
        // Search text stays responsive while expensive list rendering is coalesced
        // into one paint after the user pauses typing.
        const kind = event.target.dataset.input;
        if (kind === "library-search") ui.librarySearch = event.target.value;
        else ui.stageSearch = event.target.value;
        ui.wordListPage = 1;
        if (ui.searchRenderTimer) window.clearTimeout(ui.searchRenderTimer);
        const expectedView = ui.view;
        const scrollTop = window.scrollY;
        ui.searchRenderTimer = window.setTimeout(() => {
          ui.searchRenderTimer = 0;
          if (ui.view !== expectedView) return;
          if (kind === "library-search" && ui.view === "library") renderLibrary();
          else if (kind === "stage-search" && ui.view === "stage") renderStage();
          else return;
          if (window.scrollY !== scrollTop) window.scrollTo(0, scrollTop);
          const field = document.querySelector('[data-input="' + kind + '"]');
          if (field) {
            field.focus({ preventScroll: true });
            const end = field.value.length;
            try { field.setSelectionRange(end, end); } catch (_) {}
          }
        }, 110);
      }
    });

    document.addEventListener("keydown",(event)=>{
      if(event.key==="Escape"){
        if($("modalRoot").innerHTML){$("modalRoot").innerHTML="";return;}
        closeSidebar();
        return;
      }
      if(["INPUT","TEXTAREA","SELECT"].includes(document.activeElement?.tagName))return;
      if(!ui.session||ui.session.finished){
        if(event.key==="1") navigate("dashboard");
        return;
      }
      if(event.key.toLowerCase()==="p"){pauseSession();return;}
      if(event.key===" "&&ui.session.mode==="flashcards"){event.preventDefault();ui.session.flashRevealed=!ui.session.flashRevealed;renderSession();return;}
      if(event.key==="Enter"&&ui.session.answered){nextQuestion();return;}
      if(ui.session.mode==="he-ar"||ui.session.mode==="ar-he"){
        const index=Number(event.key)-1;
        const choices=ui.session.questions[ui.session.current]?.choices||[];
        if(index>=0&&index<choices.length)answerChoice(choices[index].wordId);
      }
    });

    $("sidebarBackdrop")?.addEventListener("click", closeSidebar);
    let wasDesktopLayout = window.innerWidth > 920;
    window.addEventListener("resize", () => {
      const isDesktopLayout = window.innerWidth > 920;
      if (isDesktopLayout !== wasDesktopLayout) {
        wasDesktopLayout = isDesktopLayout;
        if (isDesktopLayout) closeSidebar();
      }
    }, { passive: true });
  }

  function registerPwa() {
    if (!("serviceWorker" in navigator)) return;
    const register = () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((error) => {
        console.warn("Service worker registration failed:", error);
        window.MilaErrorMonitor?.captureException?.(error, {
          area: "pwa",
          action: "register-service-worker"
        });
      });
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
  }

  function applyExpressionIdentity(detail = {}) {
    if (!expressionUI) return;
    if (!detail.ready) {
      expressionScope = null;
      if (detail.error) expressionUI.setIdentityError("تعذر التحقق من مساحة الحساب. أعد المحاولة بعد استعادة الاتصال.");
      else expressionUI.setIdentityPending();
      return;
    }
    if (detail.userId !== null && (typeof detail.userId !== "string" || !detail.userId || detail.userId.length > 128)) {
      expressionScope = null;
      expressionUI.setIdentityError("تعذر تحديد مساحة الحساب بأمان.");
      return;
    }
    const scope = detail.userId ? `account:${detail.userId}` : "guest";
    if (scope === expressionScope) return;
    expressionScope = scope;
    try {
      const storage = window.MilaExpressionStorage.createExpressionStorage({ storage: localStorage, scope });
      const library = window.MilaExpressionLibrary.createExpressionLibrary({ storage });
      void expressionUI.setLibrary(library, detail.userId ? "محفوظ محليًا · مساحة الحساب" : "محفوظ محليًا · مساحة الضيف");
    } catch (error) {
      console.error("Mila expression storage initialization failed:", error);
      expressionUI.setIdentityError("التخزين المحلي غير متاح. لم نفتح بيانات مساحة أخرى.");
    }
  }

  function initialize() {
    applySettings();
    bindEvents();
    // Smart learning is optional and must never block the original app bootstrap.
    try { smartLearningUI?.initialize?.(); }
    catch (error) {
      console.error("Mila smart-learning UI initialization failed:", error);
      window.MilaErrorMonitor?.captureException?.(error, { area: "smart-learning", action: "initialize" });
    }
    window.addEventListener("mila:auth-scope-change", event => {
      expressionIdentityDetail = event.detail || {};
      if (expressionUI) applyExpressionIdentity(expressionIdentityDetail);
    });
    render();
    registerPwa();
    if(!Array.isArray(state.extras))state.extras=[];
  }

  initialize();
})();
