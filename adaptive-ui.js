(() => {
  "use strict";
  if (window.MILA_ADAPTIVE_ENABLED === false) return;
  const Engine = window.MilaAdaptiveEngine;
  const Quiz = window.VocabularyQuizEngine;
  if (!Engine) return;
  const STORAGE_KEY = "mila-yaelnet-adaptive-v1";
  const RETENTION_OPTIONS = Object.freeze([
    { value: "today", label: "اليوم" },
    { value: "1-3-days", label: "1–3 أيام" },
    { value: "4-7-days", label: "4–7 أيام" },
    { value: "over-7-days", label: "أكثر من أسبوع" },
    { value: "not-known", label: "لم تكن محفوظة" }
  ]);
  const retentionLabel = value => RETENTION_OPTIONS.find(item => item.value === value)?.label || "لم تُحدّد";
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
  })[ch]);
  const normalize = (raw) => {
    try { return Engine.normalizeState(JSON.parse(raw || "null")); }
    catch { return Engine.createState(); }
  };
  let state = normalize(localStorage.getItem(STORAGE_KEY));
  let words = [];
  let wordMap = new Map();

  function collectWords() {
    const core = window.YaelCatalog?.officialWords?.() || [];
    const legacyAcademicTerms = window.YaelAcademicTerms || [];
    if (legacyAcademicTerms.length) {
      const byHebrew = new Map();
      for (const word of core) {
        const key = Engine.normalizeText(word.he);
        if (key && !byHebrew.has(key)) byHebrew.set(key, word);
      }
      const idMap = new Map();
      for (const term of legacyAcademicTerms) {
        const canonical = byHebrew.get(Engine.normalizeText(term.he));
        if (canonical && canonical.id !== term.id) idMap.set(term.id, canonical.id);
      }
      const migration = Engine.migrateWordIds(state, idMap);
      if (migration.migrated) {
        const previous = state;
        state = migration.state;
        if (!save()) state = previous;
      }
    }
    let extras = [];
    try {
      const legacy = window.YaelStorage?.loadState?.(localStorage, core);
      extras = Array.isArray(legacy?.extras) ? legacy.extras.map(item => ({
        ...item, category: "كلمات شخصية", level: "مخصص", source: "extra"
      })) : [];
    } catch (_) {}
    const base = [...core, ...extras];
    const combined = window.YaelExpandedVocabulary?.merge ? window.YaelExpandedVocabulary.merge(base) : base;
    const seen = new Set();
    words = combined.filter(word => {
      if (!word?.id || seen.has(word.id) || !String(word.he || "").trim() || !String(word.ar || "").trim()) return false;
      seen.add(word.id);
      return true;
    });
    wordMap = new Map(words.map(word => [word.id, word]));
    if (state.session) {
      state.session.queue = state.session.queue.filter(id => wordMap.has(id));
      state.session.cursor = Math.min(state.session.cursor, Math.max(0, state.session.queue.length - 1));
      if (!state.session.queue.length) state.session = null;
    }
  }

  function save() {
    try {
      const payload = JSON.stringify(state);
      if (payload.length > 1800000) throw new Error("حجم تقدم الوضع التكيفي تجاوز الحد الوقائي.");
      localStorage.setItem(STORAGE_KEY, payload);
      return true;
    } catch (error) {
      console.error("Adaptive progress save failed", error);
      window.MilaErrorMonitor?.captureException?.(error, { area: "storage", action: "save-adaptive-state" });
      toast(error.message || "تعذر حفظ التقدم محليًا. صدّر نسخة احتياطية من الإعدادات.", true);
      return false;
    }
  }

  function toast(message, isError = false) {
    const node = $("toast");
    if (!node) return;
    node.textContent = message;
    node.className = "toast " + (isError ? "error" : "success");
    node.hidden = false;
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(() => { node.hidden = true; }, 3600);
  }

  function directionLabel(direction) {
    return direction === "he-ar" ? "من العبرية إلى العربية" : "من العربية إلى العبرية";
  }

  function cardStats(direction) {
    const key = direction === "he-ar" ? "heToAr" : "arToHe";
    return words.reduce((sum, word) => {
      const card = state.progress[word.id]?.[key] || {};
      sum.attempts += Number(card.attempts) || 0;
      sum.correct += Number(card.correct) || 0;
      sum.mistakes += Number(card.incorrect) || 0;
      if ((Number(card.attempts) || 0) > 0) sum.practiced += 1;
      return sum;
    }, { attempts: 0, correct: 0, mistakes: 0, practiced: 0 });
  }

  function navButton() {
    let button = $("adaptiveNavButton");
    if (button) return button;
    const nav = $("mainNav");
    if (!nav) return null;
    button = document.createElement("button");
    button.id = "adaptiveNavButton";
    button.type = "button";
    button.className = "nav-item adaptive-nav-item";
    button.setAttribute("data-adaptive-open", "true");
    button.innerHTML = '<span class="nav-icon" aria-hidden="true">↻</span><span>التدريب التكيفي</span><span class="nav-chip">NEW</span>';
    const review = nav.querySelector('[data-view="review"]');
    if (review) review.insertAdjacentElement("beforebegin", button);
    else nav.appendChild(button);
    return button;
  }

  function setNavActive(active) {
    document.querySelectorAll("#mainNav .nav-item").forEach(button => button.classList.toggle("active", active && button.id === "adaptiveNavButton"));
    const button = navButton();
    if (button) {
      const hasSession = Boolean(state.session);
      button.querySelector("span:nth-child(2)").textContent = hasSession
        ? (state.session.mode === "multiple-choice" ? "استكمال الاختبار" : "استكمال التدريب")
        : "التدريب التكيفي";
    }
  }

  function seededRandom(seed) {
    let value = 2166136261;
    for (const character of String(seed)) {
      value ^= character.charCodeAt(0);
      value = Math.imul(value, 16777619);
    }
    return function nextRandom() {
      let t = value += 0x6D2B79F5;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function buildMultipleChoiceQuestion(question) {
    if (!Quiz?.buildQuestion || !question?.word) return null;
    return Quiz.buildQuestion(question.word, words, {
      mode: question.direction, optionCount: 4, random: seededRandom(question.questionId)
    });
  }

  function getMultipleChoicePool(direction) {
    if (!Quiz?.buildQuestion || !Quiz?.normalizeText) return [];
    return words.filter(word => {
      const candidate = Quiz.buildQuestion(word, words, {
        mode: direction, optionCount: 4, random: seededRandom("eligibility:" + direction + ":" + word.id)
      });
      if (!candidate || candidate.choices.length !== 4) return false;
      const labels = candidate.choices.map(choice => Quiz.normalizeText(choice.text));
      return labels.every(Boolean) && new Set(labels).size === 4;
    });
  }

  function renderHome() {
    const heAr = cardStats("he-ar"), arHe = cardStats("ar-he");
    const canStartQuiz = Boolean(words.length >= 4 && Quiz?.buildQuestion && Quiz?.gradeAnswer);
    const resumeTitle = state.session?.mode === "multiple-choice" ? "جلسة اختبار محفوظة" : "جلسة تدريب محفوظة";
    const resumeAction = state.session?.mode === "multiple-choice" ? "استكمال الاختبار" : "استكمال الجلسة";
    const resume = state.session ? `
      <section class="adaptive-resume">
        <div><span class="adaptive-eyebrow">${resumeTitle}</span><h2>${directionLabel(state.session.direction)}</h2>
        <p>${state.session.mode === "multiple-choice"
          ? (state.session.completed ? "اكتمل الاختبار · النتيجة محفوظة محليًا حتى إنهائه." : "السؤال " + Math.min(state.session.cursor + 1, state.session.questionLimit) + " من " + state.session.questionLimit)
          : "الدورة " + state.session.cycle + " · السؤال " + Math.min(state.session.cursor + 1, state.session.queue.length) + " من " + state.session.queue.length + " في الدورة"}</p></div>
        <button class="adaptive-button adaptive-primary" data-adaptive-action="resume">${resumeAction}</button>
      </section>` : "";
    $("appView").innerHTML = `
      <section class="adaptive-page" dir="rtl">
        <header class="adaptive-heading">
          <div><div class="adaptive-eyebrow">MILA · ADAPTIVE LEARNING</div><h1>التدريب التكيفي</h1>
          <p>اختر طريقة التدريب والاتجاه. يتكيف ترتيب الكلمات مع أدائك وبطاقات المراجعة المستحقة.</p></div>
          <button class="adaptive-button adaptive-quiet" data-adaptive-action="exit">العودة إلى المنصة</button>
        </header>
        <div class="adaptive-notice"><strong>حالة المكتبة:</strong> ${words.length
          ? "المفردات المتاحة: " + words.length + " كلمة. تُستخدم الكلمات الرسمية وكلماتك الشخصية المؤهلة."
          : "مكتبة المفردات فارغة حاليًا. أضف كلمات إلى مكتبتك قبل بدء التدريب."}</div>
        ${resume}
        <section class="adaptive-mode-section">
          <div class="adaptive-mode-heading"><div><span class="adaptive-card-label">MODE 01</span><h2>الاستدعاء النشط</h2><p>اكتب الترجمة من الذاكرة دون رؤية خيارات.</p></div><span class="adaptive-mode-tag">كتابة مباشرة</span></div>
          <div class="adaptive-direction-grid">
            <button class="adaptive-direction-card" data-adaptive-start="he-ar" data-adaptive-mode="recall" ${words.length ? "" : "disabled aria-disabled=\"true\""}>
              <span class="adaptive-card-label">HEBREW → ARABIC</span><strong>العبرية إلى العربية</strong>
              <small>اعرض الكلمة العبرية واكتب معناها بالعربية.</small>
              <span class="adaptive-card-stat">${heAr.practiced} كلمة جُرّبت · ${heAr.attempts} محاولة في هذا الاتجاه</span>
            </button>
            <button class="adaptive-direction-card" data-adaptive-start="ar-he" data-adaptive-mode="recall" ${words.length ? "" : "disabled aria-disabled=\"true\""}>
              <span class="adaptive-card-label">ARABIC → HEBREW</span><strong>العربية إلى العبرية</strong>
              <small>اعرض المعنى العربي واكتب الكلمة العبرية.</small>
              <span class="adaptive-card-stat">${arHe.practiced} كلمة جُرّبت · ${arHe.attempts} محاولة في هذا الاتجاه</span>
            </button>
          </div>
        </section>
        <section class="adaptive-mode-section adaptive-mcq-section">
          <div class="adaptive-mode-heading"><div><span class="adaptive-card-label">MODE 02</span><h2>اختبار أمريكي</h2><p>10 أسئلة قصيرة؛ أربعة بدائل لكل سؤال، مع تصحيح فوري ونتيجة نهائية.</p></div><span class="adaptive-mode-tag">4 اختيارات</span></div>
          <div class="adaptive-direction-grid">
            <button class="adaptive-direction-card adaptive-mcq-card" data-adaptive-start="he-ar" data-adaptive-mode="multiple-choice" ${canStartQuiz ? "" : "disabled aria-disabled=\"true\""}>
              <span class="adaptive-card-label">MULTIPLE CHOICE · 01</span><strong>العبرية إلى العربية</strong>
              <small>اختر المعنى العربي الصحيح للكلمة العبرية من أربعة بدائل.</small>
              <span class="adaptive-card-stat">ترتيب تكيفي · ${heAr.practiced} كلمة سابقة في هذا الاتجاه</span>
            </button>
            <button class="adaptive-direction-card adaptive-mcq-card" data-adaptive-start="ar-he" data-adaptive-mode="multiple-choice" ${canStartQuiz ? "" : "disabled aria-disabled=\"true\""}>
              <span class="adaptive-card-label">MULTIPLE CHOICE · 02</span><strong>العربية إلى العبرية</strong>
              <small>اختر الكلمة العبرية الصحيحة للمعنى العربي من أربعة بدائل.</small>
              <span class="adaptive-card-stat">ترتيب تكيفي · ${arHe.practiced} كلمة سابقة في هذا الاتجاه</span>
            </button>
          </div>
        </section>
        <div class="adaptive-footer-note"><span>✓ حفظ تلقائي بعد كل إجابة</span><span>✓ سجل مستقل لكل اتجاه</span><span>✓ ترتيب الاختبار وفق الأولوية والمراجعات المستحقة</span></div>
      </section>`;
    if (typeof Event !== "undefined") window.dispatchEvent(new Event("mila:learning-session-change"));
  }

  function renderMultipleChoiceCompletion() {
    const session = state.session, total = session.attempts;
    const accuracy = total ? Math.round(session.correct / total * 100) : 0;
    const wrongRows = session.results.filter(result => !result.correct).map(result => {
      const word = wordMap.get(result.wordId), selected = wordMap.get(result.selectedWordId);
      if (!word) return "";
      return `<div class="adaptive-quiz-wrong-item">
        <div><strong dir="ltr">${esc(word.he)}</strong><span>${esc(word.ar)}</span></div>
        <small>إجابتك: ${selected ? esc(session.direction === "he-ar" ? selected.ar : selected.he) : "غير متاحة"}</small>
      </div>`;
    }).join("");
    $("appView").innerHTML = `
      <section class="adaptive-page adaptive-study" dir="rtl">
        <header class="adaptive-session-top">
          <div><div class="adaptive-eyebrow">MULTIPLE CHOICE · ${directionLabel(session.direction)}</div><h1>اكتمل الاختبار</h1></div>
          <div class="adaptive-session-actions"><button class="adaptive-button adaptive-quiet" data-adaptive-action="exit">الخروج مع حفظ التقدم</button></div>
        </header>
        <section class="adaptive-quiz-result">
          <div class="adaptive-quiz-score"><strong>${accuracy}%</strong><span>الدقة النهائية</span></div>
          <div class="adaptive-quiz-metrics">
            <div><strong>${total}</strong><small>إجمالي الأسئلة</small></div>
            <div><strong>${session.correct}</strong><small>إجابات صحيحة</small></div>
            <div><strong>${session.incorrect}</strong><small>إجابات خاطئة</small></div>
          </div>
          <h2>${accuracy >= 90 ? "أداء ممتاز" : accuracy >= 70 ? "أداء جيد" : accuracy >= 50 ? "تحتاج إلى مراجعة إضافية" : "لنحوّل الأخطاء إلى خطة تدريب"}</h2>
          <p>سُجلت إجاباتك في مسار ${directionLabel(session.direction)}. الكلمات التي أخطأت فيها ارتفعت أولويتها في التدريب القادم.</p>
          <div class="adaptive-quiz-wrong"><h3>مراجعة الإجابات الخاطئة</h3>
            ${wrongRows || '<p class="adaptive-quiz-no-errors">لا توجد أخطاء في هذا الاختبار.</p>'}
          </div>
          <button class="adaptive-button adaptive-primary adaptive-full" data-adaptive-action="end">حفظ النتيجة والعودة إلى التدريب</button>
        </section>
      </section>`;
  }

  function renderSession() {
    const session = state.session;
    if (!session) return renderHome();
    if (session.mode === "multiple-choice" && session.completed) return renderMultipleChoiceCompletion();
    const q = Engine.currentQuestion(state, words);
    if (!q) { state.session = null; save(); return renderHome(); }
    const isMultipleChoice = session.mode === "multiple-choice";
    const promptField = q.direction === "he-ar" ? "he" : "ar";
    const answerField = q.direction === "he-ar" ? "ar" : "he";
    const promptDir = q.direction === "he-ar" ? "ltr" : "rtl";
    const answerDir = q.direction === "he-ar" ? "rtl" : "ltr";
    const card = Engine.getCard(state, q.wordId, q.direction);
    const pct = Math.round(((session.cursor + (session.answered ? 1 : 0)) / Math.max(1, session.queue.length)) * 100);
    const result = session.lastResult;
    const retentionControls = result && !result.retentionConfirmed ? `
      <fieldset class="adaptive-retention-field">
        <legend>منذ متى كانت هذه الكلمة محفوظة في ذاكرتك؟ <span>اختياري</span></legend>
        <p>أجب قبل كشف التصحيح إن رغبت؛ سنقارن تقريرك بطريقة الإجابة وموعد FSRS-7. يمكنك التخطي.</p>
        <div class="adaptive-retention-options">
          ${RETENTION_OPTIONS.map(item => `<button type="button" class="adaptive-retention-option"
            data-adaptive-retention="${item.value}" aria-pressed="false">${item.label}</button>`).join("")}
          <button type="button" class="adaptive-retention-option adaptive-retention-skip"
            data-adaptive-retention="" aria-pressed="false">تخطي وعرض التصحيح</button>
        </div>
      </fieldset>` : result?.retentionConfirmed
        ? `<div class="adaptive-retention-saved" role="status">مدة التذكّر: <strong>${retentionLabel(result.retentionBand)}</strong></div>`
        : "";
    const ratingControls = result?.retentionConfirmed && !result.ratingSubmitted ? `
      ${retentionControls}
      <div class="adaptive-rating-panel" aria-label="قيّم سهولة تذكّر الكلمة">
        <strong>كيف كانت قدرتك الفعلية على تذكّر الإجابة؟</strong>
        <p>${isMultipleChoice ? "صحة الاختيار وحدها لا تثبت الحفظ؛ إذا كانت الإجابة بالتخمين فاختر «Again»." : "يستخدم FSRS-7 هذا التقييم مع سجل المراجعات لحساب الموعد التالي. اختر ما يعكس قوة تذكّرك فعلًا."}</p>
        ${result.correct ? `
          <div class="adaptive-rating-actions">
            <button class="adaptive-button adaptive-forgot" data-adaptive-rating="again">${isMultipleChoice ? "كان تخمينًا" : "لم أكن أتذكرها بثبات"}</button>
            <button class="adaptive-button adaptive-quiet" data-adaptive-rating="hard">بصعوبة</button>
            <button class="adaptive-button adaptive-primary" data-adaptive-rating="good">بشكل جيد</button>
            <button class="adaptive-button adaptive-quiet" data-adaptive-rating="easy">بسهولة</button>
          </div>` : `
          <div class="adaptive-rating-actions"><button class="adaptive-button adaptive-forgot" data-adaptive-rating="again">لم أتذكرها — Again</button></div>`}
      </div>` : result?.ratingSubmitted ? `
        ${retentionControls}
        <div class="adaptive-rating-saved" role="status">تم تسجيل تقييمك وجدولة المراجعة بواسطة FSRS-7.</div>` : "";
    let feedback;
    if (isMultipleChoice) {
      const question = buildMultipleChoiceQuestion(q);
      if (!question || question.choices.length !== 4) {
        $("appView").innerHTML = `
          <section class="adaptive-page" dir="rtl"><div class="adaptive-notice" role="alert">
            تعذر إنشاء أربعة بدائل غير ملتبسة لهذا السؤال. لم تُحتسب إجابة؛ يمكنك الخروج والعودة إلى التدريب.
          </div><button class="adaptive-button adaptive-primary" data-adaptive-action="exit">العودة إلى المنصة</button></section>`;
        return;
      }
      const choices = question.choices.map((choice,index) => {
        const selected = result?.selectedWordId === choice.wordId, correctChoice = choice.wordId === q.wordId;
        const choiceClass = result ? (result.retentionConfirmed
          ? (correctChoice ? "is-correct" : selected ? "is-wrong" : "is-muted")
          : selected ? "is-selected" : "") : "";
        return `<button type="button" class="adaptive-choice ${choiceClass}" data-adaptive-choice="${esc(choice.wordId)}"
          ${result || session.paused ? "disabled" : ""} aria-pressed="${selected ? "true" : "false"}">
          <span class="adaptive-choice-number">${["١","٢","٣","٤"][index]}</span>
          <span class="adaptive-choice-text" dir="${answerDir}" lang="${q.direction === "he-ar" ? "ar" : "he"}">${esc(choice.text)}</span>
          ${result?.retentionConfirmed && correctChoice ? '<span class="adaptive-choice-mark" aria-label="الإجابة الصحيحة">✓</span>' : ""}
        </button>`;
      }).join("");
      const choiceFeedback = result ? result.retentionConfirmed ? `
        <div class="adaptive-feedback ${result.correct ? "is-correct" : "is-wrong"}" role="status" aria-live="polite">
          <strong>${result.correct ? "إجابة صحيحة" : "إجابة غير صحيحة"}</strong>
          <span class="adaptive-answer" dir="${answerDir}" lang="${q.direction === "he-ar" ? "ar" : "he"}">${esc(q.word[answerField])}</span>
          <small>${result.correct ? "قد تكون الإجابة بالتخمين؛ قيّم معرفتك الفعلية قبل رؤية البدائل." : "تم تحديد الإجابة الصحيحة أعلاه. رُفعت أولوية هذه الكلمة لتظهر في تدريبك القادم."}</small>
        </div>
        ${ratingControls}
        ${result.ratingSubmitted ? '<button class="adaptive-button adaptive-primary adaptive-full" data-adaptive-action="next">السؤال التالي <span aria-hidden="true">←</span></button>' : '<p class="adaptive-session-hint">قيّم معرفتك أولًا حتى يُحدّث FSRS-7 بطاقة المراجعة.</p>'}`
        : `${retentionControls}<p class="adaptive-session-hint">يمكنك تسجيل مدة التذكّر أو تخطيها لعرض التصحيح.</p>` : "";
      feedback = `<div class="adaptive-mcq-question">
        <div class="adaptive-prompt" dir="${promptDir}" lang="${q.direction === "he-ar" ? "he" : "ar"}">${esc(question.prompt)}</div>
        <p class="adaptive-mcq-instruction">اختر المقابل الصحيح من أربعة خيارات.</p>
        <div class="adaptive-choice-grid">${choices}</div>
        ${session.paused ? '<div class="adaptive-paused" role="status">الاختبار متوقف. ستبقى خيارات السؤال وإجاباتك محفوظة.</div>' : choiceFeedback}
      </div>`;
    } else {
      const recallFeedback = session.answered && result ? result.retentionConfirmed ? `
        <div class="adaptive-feedback ${result.correct ? "is-correct" : "is-wrong"}" role="status" aria-live="polite">
          <strong>${result.correct ? "إجابة صحيحة" : "ليست مطابقة للإجابة المسجلة"}</strong>
          <span class="adaptive-answer" dir="${answerDir}" lang="${q.direction === "he-ar" ? "ar" : "he"}">${esc(q.word[answerField])}</span>
          <small>${result.correct ? "قيّم مدى سهولة استدعائك للكلمة قبل الانتقال." : "لم تُستدعَ الكلمة بصورة صحيحة؛ ستُسجل كـ Again في FSRS-7."}</small>
        </div>
        ${ratingControls}
        ${result.ratingSubmitted ? '<button class="adaptive-button adaptive-primary adaptive-full" data-adaptive-action="next">السؤال التالي <span aria-hidden="true">←</span></button>' : '<p class="adaptive-session-hint">اختر تقييمك أولًا؛ لن ننتقل قبل تحديث بطاقة FSRS-7.</p>'}`
        : `${retentionControls}<p class="adaptive-session-hint">يمكنك تسجيل مدة التذكّر أو تخطيها لعرض التصحيح.</p>` : `
        <form id="adaptiveAnswerForm" class="adaptive-answer-form" autocomplete="off">
          <label for="adaptiveAnswer">${q.direction === "he-ar" ? "اكتب الترجمة العربية" : "اكتب الكلمة العبرية"}</label>
          <input id="adaptiveAnswer" name="answer" type="text" dir="${answerDir}" lang="${q.direction === "he-ar" ? "ar" : "he"}" autocapitalize="off" spellcheck="false" required maxlength="240" placeholder="${q.direction === "he-ar" ? "اكتب المعنى بالعربية…" : "اكتب الكلمة بالعبرية…"}">
          <div class="adaptive-answer-actions"><button class="adaptive-button adaptive-forgot" type="button" data-adaptive-action="forgot" aria-keyshortcuts="Alt+N">نسيت <kbd class="adaptive-shortcut" aria-hidden="true">Alt + N</kbd></button>
            <button class="adaptive-button adaptive-primary adaptive-submit" type="submit">تحقّق من الإجابة</button></div>
        </form>`;
      feedback = session.paused ? '<div class="adaptive-paused" role="status">الجلسة متوقفة. تقدمك محفوظ ويمكنك المتابعة في أي وقت.</div>' : recallFeedback;
    }
    $("appView").innerHTML = `
      <section class="adaptive-page adaptive-study" dir="rtl"><header class="adaptive-session-top">
        <div><div class="adaptive-eyebrow">${isMultipleChoice ? "اختبار أمريكي" : "جلسة استدعاء نشط"} · ${directionLabel(q.direction)}</div>
          <h1>${isMultipleChoice ? "اختر الإجابة الصحيحة" : "تذكّر قبل أن تكشف الإجابة"}</h1></div>
        <div class="adaptive-session-actions"><button class="adaptive-button adaptive-quiet" data-adaptive-action="pause">${session.paused ? "متابعة" : "إيقاف مؤقت"}</button>
          <button class="adaptive-button adaptive-quiet" data-adaptive-action="exit">إيقاف والخروج</button>
          <button class="adaptive-button adaptive-quiet" data-adaptive-action="end">${isMultipleChoice ? "إنهاء الاختبار" : "إنهاء الجلسة"}</button></div></header>
        <div class="adaptive-progress"><span>${isMultipleChoice ? "اختبار قصير" : "الدورة " + session.cycle}</span>
          <span>السؤال ${q.position} · ${isMultipleChoice ? session.questionLimit : q.totalInCycle}</span><div><i style="width:${pct}%"></i></div></div>
        ${isMultipleChoice ? feedback : `<article class="adaptive-question">
          <span class="adaptive-question-label">${q.word.source === "expanded" ? "مفردة موسّعة" : q.word.source === "extra" ? "كلمة شخصية" : "مفردة من مرحلة"}</span>
          <div class="adaptive-prompt" dir="${promptDir}" lang="${q.direction === "he-ar" ? "he" : "ar"}">${esc(q.word[promptField])}</div>
          <div class="adaptive-meta"><span>${esc(q.word.category || "مفردات")}</span><span>محاولات هذه الكلمة: ${card.attempts}</span><span>أخطاء: ${card.incorrect}</span></div>${feedback}</article>`}
        <div class="adaptive-session-stats"><span>الإجابات الصحيحة <b>${session.correct}</b></span><span>الأخطاء <b>${session.incorrect}</b></span><span>إجمالي المحاولات <b>${session.attempts}</b></span></div>
        <p class="adaptive-session-hint">${isMultipleChoice ? "كل سؤال يُحتسب مرة واحدة. تُحفظ الجلسة محليًا، وتُحدّث أولوية الكلمة وبطاقة FSRS-7 بعد التقييم." : "لا تُحتسب المحاولة مرتين. تُحفظ الإجابة والطابور محليًا على هذا الجهاز."}</p>
      </section>`;
    if (!isMultipleChoice && !session.answered && !session.paused) $("adaptiveAnswer")?.focus({ preventScroll: true });
    if (typeof Event !== "undefined") window.dispatchEvent(new Event("mila:learning-session-change"));
  }

  function openMode() {
    refreshVocabulary(false);
    setNavActive(true);
    if (state.session && !state.session.paused) renderSession();
    else renderHome();
    $("appView")?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function start(direction, mode = "recall") {
    if (state.session && !window.confirm("بدء جلسة جديدة سيستبدل طابور الجلسة المحفوظة. هل تريد المتابعة؟")) return;
    try {
      refreshVocabulary(false);
      const scheduleFor = (wordId, recallDirection) => window.MilaLearningBridge?.getFSRSCard?.(wordId, recallDirection) || null;
      const isMultipleChoice = mode === "multiple-choice";
      const pool = isMultipleChoice ? getMultipleChoicePool(direction) : words;
      if (isMultipleChoice && pool.length < 4) {
        toast("لا تتوفر كلمات كافية لإنشاء أربعة خيارات غير ملتبسة. أضف كلمات أخرى إلى مكتبتك قبل بدء الاختبار.", true);
        return;
      }
      state = isMultipleChoice
        ? Engine.startSession(state, pool, direction, Math.random, scheduleFor, {
            mode: "multiple-choice", questionLimit: 10
          })
        : Engine.startSession(state, words, direction, Math.random, scheduleFor);
      if (!save()) return;
      openMode();
      renderSession();
      if (isMultipleChoice && state.session?.questionLimit < 10) {
        toast("تم إنشاء اختبار من " + state.session.questionLimit + " أسئلة؛ هذا هو العدد المتاح حاليًا بأربعة خيارات غير ملتبسة.");
      }
    } catch (error) { window.MilaErrorMonitor?.captureException?.(error,{area:"adaptive",action:"start-session"}); toast(error.message || "تعذر بدء الجلسة.", true); }
  }

  function submitAdaptiveAnswer(answer) {
    if (!state.session || state.session.mode !== "recall" || state.session.answered || state.session.paused) return;
    const q = Engine.currentQuestion(state, words);
    if (!q) {
      toast("تعذر تحديد السؤال الحالي. أعد تحميل الصفحة لاستعادة الجلسة.", true);
      return;
    }
    const result = Engine.submitAnswer(state, words, answer, { questionId: q.questionId });
    if (!result.accepted) {
      toast("تم تجاهل الإرسال المكرر أو القديم.", true);
      return;
    }
    const previous = state;
    state = result.state;
    if (!save()) {
      state = previous;
      return;
    }
    renderSession();
  }

  function submitAdaptiveChoice(selectedWordId) {
    if (!state.session || state.session.mode !== "multiple-choice" || state.session.answered || state.session.paused) return;
    const current = Engine.currentQuestion(state, words);
    if (!current) { toast("تعذر تحديد السؤال الحالي. لم تُسجل إجابة.", true); return; }
    const question = buildMultipleChoiceQuestion(current);
    const graded = Quiz?.gradeAnswer?.(question, selectedWordId);
    if (!question || question.choices.length !== 4 || !graded?.selectedWordId) {
      toast("الخيار المحدد غير صالح لهذا السؤال. لم تُسجل إجابة.", true);
      return;
    }
    const result = Engine.submitChoiceAnswer(state, words, selectedWordId, {
      questionId: current.questionId, choiceIds: question.choices.map(choice => choice.wordId)
    });
    if (!result.accepted) { toast("تم تجاهل الاختيار المكرر أو غير الصالح.", true); return; }
    const previous = state; state = result.state;
    if (!save()) { state = previous; return; }
    renderSession();
  }

  function setAdaptiveRetentionBand(retentionBand) {
    if (!state.session?.answered || state.session.paused || state.session.lastResult?.ratingSubmitted) return;
    const previous = state;
    const updated = Engine.setRetentionBand(state, retentionBand);
    if (!updated.accepted) {
      toast("تعذر حفظ مدة التذكّر الاختيارية.", true);
      return;
    }
    state = updated.state;
    if (!save()) {
      state = previous;
      return;
    }
    renderSession();
  }

  function rateAdaptiveAnswer(rating) {
    const session = state.session;
    const result = session?.lastResult;
    if (!session || !session.answered || session.paused || !result ||
        !result.retentionConfirmed || result.ratingSubmitted) return;
    const allowed = ["again", "hard", "good", "easy"];
    if (!allowed.includes(rating) || (!result.correct && rating !== "again")) return;
    const q = Engine.currentQuestion(state, words);
    if (!q || q.questionId !== session.questionId) {
      toast("تعذر التحقق من السؤال الحالي. لم يتم اعتماد التقييم.", true);
      return;
    }
    const bridge = window.MilaLearningBridge;
    if (!bridge || typeof bridge.recordAdaptiveAnswer !== "function") {
      toast("تعذر تحميل وحدة حفظ التقدم. لم يُسجل التقييم؛ حدّث الصفحة وحاول مجددًا.", true);
      return;
    }

    // Validate and persist the adaptive state first. If the FSRS bridge rejects
    // the event, roll this local transition back instead of leaving split state.
    const previousState = state;
    const updated = Engine.applySelfRating(state, rating);
    if (!updated.accepted) {
      toast("لم يتم اعتماد تقييم التكيّف (" + String(updated.reason || "سبب غير محدد") + "). حاول مجددًا.", true);
      return;
    }
    state = updated.state;
    if (!save()) {
      state = previousState;
      return;
    }

    let integrated;
    try {
      integrated = bridge.recordAdaptiveAnswer({
        eventId: q.questionId,
        wordId: q.wordId,
        correct: result.correct,
        rating,
        direction: q.direction,
        format: session.mode === "multiple-choice" ? "multiple-choice" : "recall",
        at: result.at,
        sessionId: session.id,
        retentionBand: result.retentionBand || null
      });
    } catch (error) {
      state = previousState;
      save();
      window.MilaErrorMonitor?.captureException?.(error, { area: "adaptive", action: "record-fsrs-rating" });
      toast("تعذر حفظ تقييم FSRS-7. لم ننتقل إلى السؤال التالي.", true);
      return;
    }
    if (!integrated?.accepted) {
      state = previousState;
      save();
      toast("لم يتم اعتماد تقييم FSRS-7 (" + String(integrated?.reason || "سبب غير محدد") + "). حاول مجددًا.", true);
      return;
    }

    const ratedResult = state.session.lastResult;
    ratedResult.nextReviewAt = bridge.getFSRSCard?.(q.wordId, q.direction)?.dueAt || null;
    if (!save()) {
      // The FSRS event and the ratingSubmitted state were already saved; the
      // due-date display is supplementary and must not block question advance.
      delete ratedResult.nextReviewAt;
      toast("تم حفظ التقييم وجدولة FSRS-7؛ تعذر حفظ موعد العرض المحلي فقط.", true);
    }
    renderSession();
  }

  function handleAction(action) {
    if (action === "exit") {
      if (state.session) {
        const previousState = state;
        state = Engine.setPaused(state, true);
        if (!save()) {
          // Keep the visible controls and engine state in sync if local storage
          // rejects the pause write (for example, quota or privacy-mode errors).
          state = previousState;
          renderSession();
          return;
        }
      }
      setNavActive(false);
      const restored = window.MilaLearningBridge?.returnToPlatform?.();
      if (!restored) {
        setNavActive(true);
        try {
          if (state.session) renderSession();
          else renderHome();
        } catch (renderError) {
          console.error("Adaptive view recovery failed:", renderError);
        }
        toast("تعذرت العودة إلى المنصة دون إعادة تحميل. بقيت جلستك محفوظة؛ حاول مرة أخرى.", true);
      }
      return;
    }
    if (action === "resume") {
      state = Engine.setPaused(state, false);
      save();
      renderSession();
      return;
    }
    if (action === "forgot") {
      submitAdaptiveAnswer("");
      return;
    }
    if (action === "pause") {
      state = Engine.setPaused(state, !state.session?.paused);
      save();
      renderSession();
      return;
    }
    if (action === "next") {
      if (!state.session?.lastResult?.ratingSubmitted) {
        toast("قيّم تذكّرك أولًا حتى يحسب FSRS-7 موعد المراجعة.", true);
        return;
      }
      const scheduleFor = (wordId, direction) => window.MilaLearningBridge?.getFSRSCard?.(wordId, direction) || null;
      const result = Engine.advance(state, words, Math.random, scheduleFor);
      state = result.state;
      if (!save()) return;
      renderSession();
      return;
    }
    if (action === "end") {
      const session = state.session;
      if (!session) return;
      if (session.lastResult && !session.lastResult.retentionConfirmed) {
        toast("سجّل مدة التذكّر أو تخطّها لعرض التصحيح، ثم قيّم الإجابة.", true);
        return;
      }
      if (session.lastResult && !session.lastResult.ratingSubmitted) {
        toast("سجّل تقييم FSRS-7 للكلمة الحالية قبل إنهاء الجلسة.", true);
        return;
      }
      const wrongWordIds = Array.isArray(session.wrongWordIds) ? session.wrongWordIds : [...new Set(session.results.filter(item => !item.correct).map(item => item.wordId))];
      const bridge = window.MilaLearningBridge;
      const saved = session.attempts > 0 ? bridge?.recordAdaptiveSession({
        sessionId: session.id,
        direction: session.direction,
        startedAt: session.startedAt,
        finishedAt: Date.now(),
        total: session.attempts,
        correct: session.correct,
        wrongWordIds,
        format: session.mode === "multiple-choice" ? "multiple-choice" : "recall",
        completed: session.mode !== "multiple-choice" || Boolean(session.completed),
        questionLimit: session.questionLimit || null
      }) : { accepted: true, skipped: true };
      if (!saved?.accepted) {
        toast("تعذر تسجيل ملخص الجلسة في سجل المنصة الرئيسية. لم يتم إنهاء الجلسة؛ حاول مجددًا.", true);
        return;
      }
      state = Engine.endSession(state);
      if (!save()) {
        toast("سُجل ملخص الجلسة، لكن تعذر حفظ إغلاق الوضع التكيفي محليًا.", true);
        return;
      }
      renderHome();
    }
  }

  // Capture phase avoids losing taps when another component stops bubbling.
  document.addEventListener("click", event => {
    const origin = event.target instanceof Element ? event.target : event.target?.parentElement;
    const open = origin?.closest("[data-adaptive-open]");
    if (open) {
      event.preventDefault();
      try {
        // Always route through openMode so the adaptive nav state is restored
        // even after the user navigates back to a platform page.
        // A hidden main-app quiz must not keep counting down in the background.
        window.MilaLearningBridge?.pausePlatformSessionForAdaptive?.();
        openMode();
      } catch (error) {
        console.error("Adaptive navigation failed:", error);
        window.MilaErrorMonitor?.captureException?.(error,{area:"adaptive",action:"navigation"});
        toast("تعذر فتح التدريب التكيفي: " + (error?.message || "خطأ غير متوقع"), true);
      }
      return;
    }
    const retentionButton = origin?.closest("[data-adaptive-retention]");
    if (retentionButton) {
      event.preventDefault();
      try { setAdaptiveRetentionBand(retentionButton.getAttribute("data-adaptive-retention") || null); }
      catch (error) {
        console.error("Adaptive retention self-report failed:", error);
        window.MilaErrorMonitor?.captureException?.(error, { area: "adaptive", action: "retention-band" });
        toast("تعذر حفظ اختيار مدة التذكّر.", true);
      }
      return;
    }
    const choiceButton = origin?.closest("[data-adaptive-choice]");
    if (choiceButton) {
      event.preventDefault();
      try { submitAdaptiveChoice(choiceButton.getAttribute("data-adaptive-choice")); }
      catch (error) {
        console.error("Adaptive multiple-choice submission failed:", error);
        window.MilaErrorMonitor?.captureException?.(error, { area: "adaptive", action: "multiple-choice-answer" });
        toast("تعذر تسجيل الاختيار: " + (error?.message || "خطأ غير متوقع"), true);
      }
      return;
    }
    const startButton = origin?.closest("[data-adaptive-start]");
    if (startButton) {
      event.preventDefault();
      start(startButton.getAttribute("data-adaptive-start"), startButton.getAttribute("data-adaptive-mode") || "recall");
      return;
    }
    const ratingButton = origin?.closest("[data-adaptive-rating]");
    if (ratingButton) {
      event.preventDefault();
      try { rateAdaptiveAnswer(ratingButton.getAttribute("data-adaptive-rating")); }
      catch (error) {
        console.error("Adaptive FSRS rating failed:", error);
        window.MilaErrorMonitor?.captureException?.(error, { area: "adaptive", action: "rating" });
        toast("تعذر تسجيل تقييمك: " + (error?.message || "خطأ غير متوقع"), true);
      }
      return;
    }
    const actionButton = origin?.closest("[data-adaptive-action]");
    if (actionButton) {
      event.preventDefault();
      try { handleAction(actionButton.getAttribute("data-adaptive-action")); }
      catch (error) {
        console.error("Adaptive action failed:", error);
        window.MilaErrorMonitor?.captureException?.(error,{area:"adaptive",action:"delegated-action"});
        toast("تعذر تنفيذ الإجراء: " + (error?.message || "خطأ غير متوقع"), true);
      }
    }
  }, true);

  document.addEventListener("keydown", event => {
    const isForgotShortcut = event.altKey && !event.ctrlKey && !event.metaKey &&
      !event.shiftKey && event.code === "KeyN";
    const adaptiveViewActive = Boolean($("appView")?.querySelector?.(".adaptive-study"));
    if (!isForgotShortcut || !adaptiveViewActive || !state.session || state.session.mode !== "recall" ||
        state.session.paused || state.session.answered) return;
    event.preventDefault();
    event.stopPropagation();
    try { handleAction("forgot"); }
    catch (error) {
      console.error("Adaptive forgot shortcut failed:", error);
      toast("تعذر تسجيل الإجابة المنسية: " + (error?.message || "خطأ غير متوقع"), true);
    }
  }, true);

  document.addEventListener("submit", event => {
    if (event.target?.id !== "adaptiveAnswerForm") return;
    event.preventDefault();
    submitAdaptiveAnswer(event.target.elements.answer?.value ?? "");
  }, true);

  function isSessionActive() {
    return Boolean(state.session && !state.session.paused);
  }

  function refreshVocabulary(renderIfIdle = true) {
    collectWords();
    const count = $("adaptiveNavButton")?.querySelector(".nav-chip");
    if (count) count.textContent = String(words.length);
    if (renderIfIdle && document.querySelector(".adaptive-page") && !state.session) renderHome();
    return words.length;
  }

  function refreshFromStorage() {
    if (isSessionActive()) return false;
    try {
      state = normalize(localStorage.getItem(STORAGE_KEY));
      refreshVocabulary(false);
      if (document.querySelector(".adaptive-page")) {
        if (state.session) renderSession();
        else renderHome();
      }
      return true;
    } catch (error) {
      console.error("Mila adaptive state refresh after cloud sync failed:", error);
      window.MilaErrorMonitor?.captureException?.(error,{area:"adaptive",action:"cloud-state-refresh"});
      return false;
    }
  }

  window.MilaAdaptiveBridge = Object.freeze({ isSessionActive, refreshFromStorage, refreshVocabulary });

  window.addEventListener("storage", event => {
    if (event.key === "mila-yaelnet-studio-v3") refreshVocabulary();
  });

  function init() {
    collectWords();
    navButton();
    const count = $("adaptiveNavButton")?.querySelector(".nav-chip");
    if (count) count.textContent = String(words.length);
    if (state.session) {
      const button = $("adaptiveNavButton");
      if (button) button.querySelector("span:nth-child(2)").textContent = "استكمال التدريب";
    }
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") save(); });
    window.addEventListener("pagehide", save);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
