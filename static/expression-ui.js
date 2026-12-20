"use strict";

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[character]));
}

function renderWordFeedback(comparison, hints = {}, answerTokens = []) {
  const results = Array.isArray(comparison?.results) ? comparison.results : [];
  if (results.length === 0) return '<div class="mila-expression-feedback-empty">اكتب إجابتك لرؤية التصحيح كلمةً كلمة.</div>';
  return `<div class="mila-expression-feedback-track" role="list">${results.map((item, index) => {
    const targetIndex = Number.isInteger(item.paragraphTokenIndex) ? item.paragraphTokenIndex : Number.isInteger(item.targetIndex) ? item.targetIndex : null;
    const hint = targetIndex !== null && Object.hasOwn(hints, targetIndex) ? `<small class="mila-expression-hint">${escapeHTML(hints[targetIndex])}</small>` : "";
    const answer = item.answerIndex !== null && item.answerIndex !== undefined
      ? (answerTokens[item.answerIndex]?.surface ?? item.answer ?? "")
      : "";
    const status = ["correct", "incorrect", "missing", "extra"].includes(item.status) ? item.status : "missing";
    const label = { correct: "صحيحة", incorrect: "غير صحيحة", missing: "ناقصة", extra: "زائدة" }[status];
    const answerMarkup = answer ? `<span class="mila-expression-feedback-word" dir="auto">${escapeHTML(answer)}</span>`
      : '<span class="mila-expression-feedback-word is-empty" aria-hidden="true">&nbsp;</span>';
    return `<span class="mila-expression-feedback-cell is-${status}" role="listitem" aria-label="كلمة ${label}">${hint}${answerMarkup}</span>`;
  }).join("")}</div>`;
}

function displayError(result, fallback = "تعذر إكمال العملية.") {
  const code = result?.error?.code;
  const messages = {
    "storage-unavailable": "التخزين المحلي غير متاح في هذا المتصفح.",
    "quota-exceeded": "مساحة التخزين ممتلئة. حرّر مساحة ثم أعد المحاولة.",
    "corrupt-library": "تعذر قراءة مكتبة التعابير. لم تُستبدل البيانات الموجودة.",
    "corrupt-outbox": "تعذر قراءة سجل التعابير المحلي. لم تُستبدل البيانات الموجودة.",
    "revision-conflict": "تغيّرت المكتبة في مكان آخر. حدّث التعبير قبل الحفظ.",
    "expected-revision-required": "أعد فتح التعبير للحصول على أحدث نسخة قبل الحفظ.",
    "scope-mismatch": "هذه النسخة الاحتياطية تخص مساحة حساب أخرى.",
    "invalid-backup": "ملف النسخة الاحتياطية غير صالح أو غير مدعوم.",
    "expression-exists": "يوجد تعبير آخر بهذا المعرّف.",
    "expression-deleted": "التعبير محذوف؛ استعده أولًا قبل إنشاء نسخة بالمعرّف نفسه.",
    "not-found": "لم يعد التعبير موجودًا في المكتبة.",
    "invalid-expression": "راجع عنوان التعبير والفقرات قبل الحفظ.",
    "invalid-update": "تعذر حفظ التعديلات. راجع تقسيم الفقرات ومحتواها.",
    "outbox-limit": "سجل العمليات المحلية ممتلئ. احتفظ بنسخة احتياطية ثم حاول لاحقًا."
  };
  return messages[code] || fallback;
}

function paragraphLabel(order, index) {
  if (order.length === 1) return "مقدمة وخاتمة";
  if (index === 0) return "مقدمة";
  if (index === order.length - 1) return "خاتمة";
  return `الفقرة ${index}`;
}

function renderOperationMessage(state) {
  if (!state.message) return "";
  const actionLabels = {
    "expression-retry": "تحديث المكتبة",
    "expression-refresh-conflict": "جلب النسخة الأحدث"
  };
  const action = actionLabels[state.messageAction];
  return `<div class="mila-expression-alert ${state.messageKind === "error" ? "is-error" : ""}" role="${state.messageKind === "error" ? "alert" : "status"}"><span>${escapeHTML(state.message)}</span>${action ? `<button type="button" class="button button-secondary button-small" data-action="${escapeHTML(state.messageAction)}">${escapeHTML(action)}</button>` : ""}</div>`;
}

function progressOf(expression) {
  const total = expression.paragraphOrder.length;
  const completed = expression.paragraphOrder.filter(id => {
    const progress = expression.progressByParagraphId[id];
    return progress?.status === "memorized" && progress.contentRevision === expression.paragraphsById[id].contentRevision;
  }).length;
  return { total, completed, percent: total ? Math.round(completed / total * 100) : 0 };
}

function paragraphFeedbackSummary(comparison) {
  if (comparison?.complete) return "اكتملت";
  const correctCount = Array.isArray(comparison?.results)
    ? comparison.results.filter(item => item.status === "correct").length
    : 0;
  const targetCount = Number.isInteger(comparison?.targetTokenCount) ? comparison.targetTokenCount : 0;
  return `${correctCount}/${targetCount} صحيحة`;
}

function reviewStatusLabel(status) {
  return ({ new: "جديد", learning: "قيد التثبيت", mastered: "متقن" })[status] || "جديد";
}

function reviewDueLabel(memory, now = Date.now()) {
  if (!memory || memory.status === "new" || Date.parse(memory.dueAt) <= now) return "مستحق للمراجعة";
  const days = Math.ceil((Date.parse(memory.dueAt) - now) / 86400000);
  return days <= 1 ? "المراجعة غدًا" : "المراجعة بعد " + days + " أيام";
}

function renderLibraryMarkup(state) {
  if (!state.identityReady && !state.error) {
    return "<section class=\"mila-expression-library\" dir=\"rtl\"><div class=\"mila-expression-state\" role=\"status\"><span class=\"mila-expression-spinner\" aria-hidden=\"true\"></span><h2>جارٍ التحقق من مساحة الحساب</h2><p>ستظهر مكتبة الضيف أو مكتبة الحساب بعد التحقق من حالة تسجيل الدخول.</p></div></section>";
  }
  if (state.loading) {
    return "<section class=\"mila-expression-library\" dir=\"rtl\"><div class=\"mila-expression-state\" role=\"status\"><span class=\"mila-expression-spinner\" aria-hidden=\"true\"></span><h2>جارٍ تحميل مكتبة التعابير</h2><p>بيانات هذه المساحة محفوظة محليًا.</p></div></section>";
  }
  if (state.error) {
    return "<section class=\"mila-expression-library\" dir=\"rtl\"><div class=\"mila-expression-state is-error\" role=\"alert\"><h2>تعذر فتح مكتبة التعابير</h2><p>" + escapeHTML(state.error) + "</p><button type=\"button\" class=\"button button-secondary\" data-action=\"expression-retry\">إعادة المحاولة</button></div></section>";
  }
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const due = state.expressions.filter(item => state.memoryModule?.isDue(item.memory, nowIso)).length;
  const statusCounts = {
    new: state.expressions.filter(item => item.memory?.status === "new").length,
    learning: state.expressions.filter(item => item.memory?.status === "learning").length,
    mastered: state.expressions.filter(item => item.memory?.status === "mastered").length
  };
  const filter = state.filter || "all";
  const visible = state.expressions.filter(expression => {
    const status = expression.memory?.status || "new";
    if (filter === "due") return state.memoryModule?.isDue(expression.memory, nowIso);
    return filter === "all" || status === filter;
  });
  const cards = visible.map(expression => {
    const progress = progressOf(expression);
    const title = expression.title || "تعبير بلا عنوان";
    const memory = expression.memory;
    const nextStatus = ({ new: "learning", learning: "mastered", mastered: "new" })[memory?.status || "new"];
    return "<article class=\"mila-expression-card\">" +
      "<div class=\"mila-expression-card-heading\"><div><p class=\"mila-expression-eyebrow\">تعبير محفوظ</p><h2>" + escapeHTML(title) + "</h2></div><span class=\"mila-expression-progress-count\">" + progress.completed + "/" + progress.total + "</span></div>" +
      "<div class=\"mila-expression-memory-meta\"><span class=\"mila-expression-status is-" + escapeHTML(memory?.status || "new") + "\">" + reviewStatusLabel(memory?.status) + "</span><span>" + escapeHTML(reviewDueLabel(memory, now)) + "</span></div>" +
      "<div class=\"mila-expression-progress\"><progress max=\"100\" value=\"" + progress.percent + "\" aria-label=\"تقدم الحفظ: " + progress.percent + "%\"></progress><span>" + progress.percent + "% محفوظ</span></div>" +
      "<div class=\"mila-expression-card-actions\">" +
      "<button type=\"button\" class=\"button button-primary button-small\" data-action=\"expression-open\" data-expression-id=\"" + escapeHTML(expression.id) + "\">فتح</button>" +
      "<button type=\"button\" class=\"button button-secondary button-small\" data-action=\"expression-status-toggle\" data-expression-id=\"" + escapeHTML(expression.id) + "\" data-status=\"" + nextStatus + "\">تغيير الحالة</button>" +
      "<button type=\"button\" class=\"button button-secondary button-small\" data-action=\"expression-review-single\" data-expression-id=\"" + escapeHTML(expression.id) + "\">راجع الآن</button>" +
      "<button type=\"button\" class=\"button button-secondary button-small\" data-action=\"expression-edit\" data-expression-id=\"" + escapeHTML(expression.id) + "\">تعديل</button>" +
      "<button type=\"button\" class=\"button button-secondary button-small\" data-action=\"expression-duplicate\" data-expression-id=\"" + escapeHTML(expression.id) + "\">نسخ</button>" +
      "<button type=\"button\" class=\"button button-danger button-small\" data-action=\"expression-delete\" data-expression-id=\"" + escapeHTML(expression.id) + "\">حذف</button></div></article>";
  }).join("");
  const deleted = state.deleted.map(item => "<div class=\"mila-expression-deleted-row\"><div><strong>" + escapeHTML(item.expression.title || "تعبير بلا عنوان") + "</strong><small>حُذف " + escapeHTML(item.deletedAt) + "</small></div><button type=\"button\" class=\"button button-secondary button-small\" data-action=\"expression-restore\" data-expression-id=\"" + escapeHTML(item.id) + "\">استعادة</button></div>").join("");
  const filters = [["all","الكل"],["due","مستحق للمراجعة"],["new","جديد"],["learning","قيد التثبيت"],["mastered","متقن"]].map(([value,label]) =>
    "<button type=\"button\" class=\"button button-small " + (filter === value ? "button-primary" : "button-secondary") + "\" data-action=\"expression-filter\" data-filter=\"" + value + "\" aria-pressed=\"" + (filter === value) + "\">" + label + "</button>"
  ).join("");
  return "<section class=\"mila-expression-library\" dir=\"rtl\">" +
    "<header class=\"mila-expression-page-head\"><div><p class=\"mila-expression-eyebrow\">مكتبة محلية منفصلة</p><h1>مكتبة التعابير</h1><p>احفظ التعابير وراجعها على فترات لتثبيتها في الذاكرة طويلة المدى.</p><span class=\"mila-expression-scope\">" + escapeHTML(state.scopeLabel) + "</span></div>" +
    "<div class=\"mila-expression-toolbar\"><button type=\"button\" class=\"button button-primary\" data-action=\"expression-new\">تعبير جديد</button><button type=\"button\" class=\"button button-primary\" data-action=\"expression-quick-session\">جلسة سريعة · 5 تعابير</button><button type=\"button\" class=\"button button-secondary\" data-action=\"expression-review-start\" data-mode=\"flashcard\" data-due-only=\"true\">مراجعة المستحق · " + due + "</button><button type=\"button\" class=\"button button-secondary\" data-action=\"expression-export-backup\">تصدير نسخة</button><button type=\"button\" class=\"button button-secondary\" data-action=\"expression-import-backup\">استيراد نسخة</button></div></header>" +
    "<div class=\"mila-expression-review-summary\" aria-label=\"ملخص حالات التعابير\"><span><strong>" + state.expressions.length + "</strong> إجمالي التعابير</span><span><strong>" + due + "</strong> مستحق للمراجعة</span><span><strong>" + statusCounts.new + "</strong> جديد</span><span><strong>" + statusCounts.learning + "</strong> قيد التثبيت</span><span><strong>" + statusCounts.mastered + "</strong> متقن</span></div>" +
    "<nav class=\"mila-expression-filters\" aria-label=\"تصفية التعابير\">" + filters + "</nav>" +
    "<input type=\"file\" accept=\".json,application/json\" data-expression-input=\"backup-file\" aria-label=\"اختيار نسخة احتياطية\" hidden>" +
    renderOperationMessage(state) +
    (visible.length ? "<div class=\"mila-expression-cards\">" + cards + "</div>" :
      "<div class=\"mila-expression-empty\"><div class=\"mila-expression-empty-mark\" aria-hidden=\"true\">מ</div><h2>" + (state.expressions.length ? "لا توجد تعابير في هذا الفلتر" : "ابدأ بأول تعبير") + "</h2><p>" + (state.expressions.length ? "جرّب حالة أخرى أو راجع موعد المراجعة القادم." : "ألصق النص كاملًا، راجع تقسيم الفقرات، ثم احفظه في مكتبتك المحلية.") + "</p><button type=\"button\" class=\"button button-primary\" data-action=\"" + (state.expressions.length ? "expression-filter" : "expression-new") + "\"" + (state.expressions.length ? " data-filter=\"all\"" : "") + ">" + (state.expressions.length ? "عرض الكل" : "إنشاء تعبير") + "</button></div>") +
    "<details class=\"mila-expression-deleted\"><summary>التعابير المحذوفة (" + state.deleted.length + ")</summary>" + (state.deleted.length ? deleted : "<p>لا توجد تعابير محذوفة قابلة للاستعادة.</p>") + "</details></section>";
}

function renderEditorMarkup(state) {
  const draft = state.draft;
  const disabled = state.editorSaving ? "disabled" : "";
  const formId = draft.mode === "edit" ? "expression-edit-form" : "expression-create-form";
  const errors = draft.errors.map(item => `<li>${escapeHTML(item.message || item.code || "خطأ في النص")}</li>`).join("");
  const preview = draft.paragraphs.length ? `<section class="mila-expression-preview" aria-label="معاينة وتقسيم الفقرات"><div class="mila-expression-preview-head"><div><h2>معاينة الفقرات</h2><p>عدّل النص أو رتّب الفقرات قبل الحفظ.</p></div><button type="button" class="button button-secondary button-small" data-action="expression-add-paragraph" ${disabled}>إضافة فقرة</button></div>
    ${draft.paragraphs.map((paragraph, index) => `<article class="mila-expression-paragraph-edit"><div class="mila-expression-paragraph-edit-heading"><strong>${escapeHTML(paragraphLabel(draft.paragraphs, index))}</strong><div class="mila-expression-paragraph-tools">
      <button type="button" class="icon-action" data-action="expression-paragraph-up" data-paragraph-id="${escapeHTML(paragraph.id)}" aria-label="تحريك الفقرة إلى الأعلى" ${index === 0 || state.editorSaving ? "disabled" : ""}>↑</button>
      <button type="button" class="icon-action" data-action="expression-paragraph-down" data-paragraph-id="${escapeHTML(paragraph.id)}" aria-label="تحريك الفقرة إلى الأسفل" ${index === draft.paragraphs.length - 1 || state.editorSaving ? "disabled" : ""}>↓</button>
      <button type="button" class="icon-action" data-action="expression-paragraph-remove" data-paragraph-id="${escapeHTML(paragraph.id)}" aria-label="حذف ${escapeHTML(paragraphLabel(draft.paragraphs, index))}" ${draft.paragraphs.length <= 1 || state.editorSaving ? "disabled" : ""}>×</button>
    </div></div><textarea class="control mila-expression-paragraph-input" rows="3" dir="auto" data-expression-input="paragraph" data-paragraph-id="${escapeHTML(paragraph.id)}" aria-label="${escapeHTML(paragraphLabel(draft.paragraphs, index))}" ${disabled} required>${escapeHTML(paragraph.sourceText)}</textarea></article>`).join("")}
    </section>` : `<div class="mila-expression-preview-placeholder"><strong>ستظهر معاينة الفقرات هنا</strong><span>كل سطر غير فارغ يصبح فقرة مستقلة.</span></div>`;
  return `<section class="mila-expression-library" dir="rtl">
    <header class="mila-expression-page-head"><div><p class="mila-expression-eyebrow">${draft.mode === "edit" ? "تعديل محفوظ" : "قالب جديد"}</p><h1>${draft.mode === "edit" ? "تعديل التعبير" : "إنشاء تعبير"}</h1><p>احتفظ بالنص كما كتبته؛ يمكنك مراجعة كل فقرة قبل الحفظ.</p></div></header>
    ${renderOperationMessage(state)}
    <form id="${formId}" class="mila-expression-editor" aria-busy="${state.editorSaving ? "true" : "false"}">
      <div class="mila-expression-field"><label for="expression-title">عنوان التعبير</label><input id="expression-title" name="title" class="control" maxlength="120" required data-expression-input="title" value="${escapeHTML(draft.title)}" ${disabled}></div>
      <div class="mila-expression-field"><label for="expression-pasted-text">النص الكامل</label><textarea id="expression-pasted-text" class="control mila-expression-paste" dir="auto" rows="7" data-expression-input="pasted-text" placeholder="ألصق التعبير كاملًا، واجعل كل فقرة في سطر مستقل" ${disabled}>${escapeHTML(draft.pastedText)}</textarea><small>تُقسّم الأسطر إلى فقرات. لا تُعدّل النص الأصلي تلقائيًا.</small></div>
      <button type="button" class="button button-secondary" data-action="expression-parse-paste" ${disabled}>تقسيم النص ومعاينته</button>
      ${errors ? `<ul class="mila-expression-validation" role="alert">${errors}</ul>` : ""}
      ${preview}
      <div class="mila-expression-form-actions"><button type="button" class="button button-quiet" data-action="expression-cancel-edit" ${disabled}>إلغاء</button><button type="submit" class="button button-primary" ${disabled}>${state.editorSaving ? "جارٍ الحفظ…" : draft.mode === "edit" ? "حفظ التعديلات" : "حفظ التعبير"}</button></div>
    </form>
  </section>`;
}

function renderDetailsMarkup(state) {
  const expression = state.currentExpression;
  const paragraphs = expression.paragraphOrder.map((id, index) => {
    const paragraph = expression.paragraphsById[id];
    return "<article class=\"mila-expression-detail-paragraph\"><div class=\"mila-expression-detail-paragraph-head\"><h3>" +
      escapeHTML(paragraphLabel(expression.paragraphOrder, index)) +
      "</h3><button type=\"button\" class=\"button button-quiet button-small\" data-action=\"expression-speak\" data-paragraph-id=\"" + escapeHTML(id) + "\" data-rate=\"1\">استماع</button><button type=\"button\" class=\"button button-quiet button-small\" data-action=\"expression-speak\" data-paragraph-id=\"" + escapeHTML(id) + "\" data-rate=\"0.75\">بطيء</button></div><p dir=\"auto\">" + escapeHTML(paragraph.sourceText) + "</p></article>";
  }).join("");
  const progress = progressOf(expression);
  const related = state.memoryModule?.findRelatedExpressions(expression, state.expressions, 3) || [];
  const relatedMarkup = related.length
    ? "<div class=\"mila-expression-related\"><h3>تعابير مرتبطة</h3>" + related.map(item =>
      "<button type=\"button\" class=\"button button-secondary button-small\" data-action=\"expression-open\" data-expression-id=\"" + escapeHTML(item.id) + "\">" + escapeHTML(item.title || "تعبير بلا عنوان") + " <small>(" + item.relatedScore + ")</small></button>"
    ).join("") + "</div>"
    : "<p class=\"mila-expression-muted\">ستظهر التعابير المتشابهة هنا عندما تحتوي المكتبة على نصوص ذات مفردات مشتركة.</p>";
  const memory = expression.memory;
  return "<section class=\"mila-expression-library\" dir=\"rtl\"><header class=\"mila-expression-page-head\"><div><p class=\"mila-expression-eyebrow\">" + progress.completed + "/" + progress.total + " فقرات محفوظة · " + reviewStatusLabel(memory.status) + "</p><h1>" + escapeHTML(expression.title || "تعبير بلا عنوان") + "</h1><p>" + escapeHTML(reviewDueLabel(memory)) + "</p></div><div class=\"mila-expression-toolbar\"><button type=\"button\" class=\"button button-primary\" data-action=\"expression-begin-memorize\">ابدأ الحفظ</button><button type=\"button\" class=\"button button-secondary\" data-action=\"expression-review-start\" data-mode=\"flashcard\" data-expression-id=\"" + escapeHTML(expression.id) + "\" data-due-only=\"false\">بطاقة سريعة</button><button type=\"button\" class=\"button button-secondary\" data-action=\"expression-edit\" data-expression-id=\"" + escapeHTML(expression.id) + "\">تعديل</button><button type=\"button\" class=\"button button-quiet\" data-action=\"expression-back-to-library\">المكتبة</button></div></header>" +
    "<section class=\"mila-expression-memory-panel\"><div><p class=\"mila-expression-eyebrow\">تقوية الذاكرة</p><h2>تلميحك الشخصي</h2><p>اكتب معنى أو موقفًا يذكّرك بموعد استخدام هذا التعبير.</p></div><textarea class=\"control\" rows=\"2\" maxlength=\"500\" data-expression-input=\"personal-hint\" placeholder=\"مثال: أستخدمه عند عرض رأي مخالف بأدب\">" + escapeHTML(state.memoryHintDraft ?? memory.personalHint ?? "") + "</textarea><div class=\"mila-expression-memory-actions\"><button type=\"button\" class=\"button button-secondary button-small\" data-action=\"expression-memory-hint-save\">حفظ التلميح</button><span class=\"mila-expression-status is-" + escapeHTML(memory.status) + "\">" + reviewStatusLabel(memory.status) + "</span></div></section>" +
    "<div class=\"mila-expression-details\">" + paragraphs + "</div>" + relatedMarkup + "</section>";
}

function renderModeMarkup(state) {
  const expression = state.currentExpression;
  return "<section class=\"mila-expression-library\" dir=\"rtl\"><header class=\"mila-expression-page-head\"><div><p class=\"mila-expression-eyebrow\">اختر طريقة واحدة</p><h1>كيف تريد الحفظ؟</h1><p>" + escapeHTML(expression.title || "تعبير بلا عنوان") + "</p></div><button type=\"button\" class=\"button button-quiet\" data-action=\"expression-back-to-details\">رجوع</button></header>" +
    "<div class=\"mila-expression-mode-grid\">" +
    "<button type=\"button\" class=\"mila-expression-mode-card\" data-action=\"expression-mode-paragraph\"><span aria-hidden=\"true\">١</span><strong>فقرة واحدة في كل مرة</strong><small>تنقّل بين الفقرات واكتب كل فقرة من ذاكرتك.</small></button>" +
    "<button type=\"button\" class=\"mila-expression-mode-card\" data-action=\"expression-mode-whole\"><span aria-hidden=\"true\">∞</span><strong>التعبير كاملًا</strong><small>اكتب التعبير كله في مساحة كتابة واحدة وبالترتيب.</small></button>" +
    "<button type=\"button\" class=\"mila-expression-mode-card\" data-action=\"expression-review-start\" data-mode=\"flashcard\" data-expression-id=\"" + escapeHTML(expression.id) + "\" data-due-only=\"false\"><span aria-hidden=\"true\">↻</span><strong>بطاقات التقليب</strong><small>اكشف الإجابة ثم قيّم سهولة استرجاعها.</small></button>" +
    "<button type=\"button\" class=\"mila-expression-mode-card\" data-action=\"expression-review-start\" data-mode=\"cloze\" data-expression-id=\"" + escapeHTML(expression.id) + "\" data-due-only=\"false\"><span aria-hidden=\"true\">…</span><strong>إكمال الناقص</strong><small>استرجع الكلمات المخفية تدريجيًا.</small></button>" +
    "<button type=\"button\" class=\"mila-expression-mode-card\" data-action=\"expression-review-start\" data-mode=\"challenge\" data-expression-id=\"" + escapeHTML(expression.id) + "\" data-due-only=\"false\"><span aria-hidden=\"true\">60</span><strong>تحدّي 60 ثانية</strong><small>اختر التعبير المناسب للموقف من بين الخيارات.</small></button>" +
    "</div></section>";
}

function renderMemorySessionMarkup(state) {
  const session = state.memorySession;
  if (!session) return "<section class=\"mila-expression-library\" dir=\"rtl\"><p>لا توجد جلسة مراجعة نشطة.</p><button type=\"button\" class=\"button button-secondary\" data-action=\"expression-memory-exit\">العودة للمكتبة</button></section>";
  const current = session.queue[session.index];
  const done = !current || session.remainingSeconds === 0;
  const progress = session.queue.length ? Math.min(session.index + (done ? 0 : 1), session.queue.length) : 0;
  const countdown = session.mode === "challenge" ? "<span data-expression-countdown role=\"timer\" aria-label=\"الوقت المتبقي\">" + session.remainingSeconds + "</span>" : "";
  const head = "<header class=\"mila-expression-page-head\"><div><p class=\"mila-expression-eyebrow\">مراجعة متباعدة · " + progress + "/" + session.queue.length + "</p><h1>" + (session.mode === "challenge" ? "تحدّي المواقف" : session.mode === "cloze" ? "إكمال الناقص" : "بطاقات التقليب") + "</h1><p>" + (session.mode === "challenge" ? "الوقت المتبقي: " + countdown + " ثانية · النقاط: " + session.score : "استرجع الإجابة قبل كشفها، ثم قيّم سهولة استرجاعها.") + "</p></div><button type=\"button\" class=\"button button-quiet\" data-action=\"expression-memory-exit\">إنهاء المراجعة</button></header>";
  if (done) {
    return "<section class=\"mila-expression-library mila-expression-memory-session\" dir=\"rtl\">" + head +
      "<div class=\"mila-expression-empty\"><div class=\"mila-expression-empty-mark\" aria-hidden=\"true\">✓</div><h2>" + (session.remainingSeconds === 0 ? "انتهى الوقت!" : "أحسنت، انتهت الجلسة") + "</h2><p>أكملت " + session.index + " من " + session.queue.length + " تعابير. تم حفظ تقييماتك وجدولة المراجعات القادمة.</p><button type=\"button\" class=\"button button-primary\" data-action=\"expression-memory-exit\">العودة للمكتبة</button></div></section>";
  }
  const text = current.paragraphOrder.map(id => current.paragraphsById[id].sourceText).join("\n");
  let body = "";
  if (session.mode === "flashcard") {
    body = "<div class=\"mila-expression-flashcard\"><p class=\"mila-expression-eyebrow\">تذكّر النص ثم اقلب البطاقة</p><h2>" + escapeHTML(current.title || "تعبير بلا عنوان") + "</h2>" +
      (session.revealed ? "<p class=\"mila-expression-memory-answer\" dir=\"auto\">" + escapeHTML(text) + "</p>" : "<p class=\"mila-expression-card-hidden\">حاول استرجاع التعبير كاملًا من ذاكرتك قبل الكشف.</p>") +
      (!session.revealed ? "<button type=\"button\" class=\"button button-primary\" data-action=\"expression-memory-reveal\">اقلب البطاقة واكشف الإجابة</button>" : "") + "</div>";
  } else if (session.mode === "cloze") {
    const cloze = session.cloze;
    const inputs = cloze.answers.map((_answer, index) => "<label class=\"mila-expression-cloze-field\">الكلمة " + (index + 1) + "<input class=\"control\" type=\"text\" autocomplete=\"off\" data-expression-input=\"cloze-answer\" data-index=\"" + index + "\" value=\"" + escapeHTML(session.clozeInputs?.[index] || "") + "\" " + (session.revealed || session.clozeCorrect ? "disabled" : "") + "></label>").join("");
    const checkMessage = session.clozeChecked
      ? (session.clozeCorrect ? "<p class=\"mila-expression-challenge-result\" role=\"status\">إجابات صحيحة، أحسنت!</p>" : "<p class=\"mila-expression-challenge-result\" role=\"status\">بعض الكلمات تحتاج إلى مراجعة. يمكنك تقييم الاسترجاع أو كشف الحل.</p>")
      : "<p class=\"mila-expression-muted\">اكتب الكلمات الناقصة ثم اضغط تحقق.</p>";
    body = "<div class=\"mila-expression-flashcard\"><p class=\"mila-expression-eyebrow\">أكمل الكلمات المخفية</p><h2>" + escapeHTML(current.title || "تعبير بلا عنوان") + "</h2><p class=\"mila-expression-cloze-prompt\" dir=\"auto\">" + escapeHTML(cloze.prompt) + "</p>" +
      (session.revealed ? "<div class=\"mila-expression-cloze-answer\"><strong>الكلمات المخفية:</strong> " + escapeHTML(cloze.answers.join(" · ")) + "</div>" : "<div class=\"mila-expression-cloze-fields\">" + inputs + "</div>") +
      checkMessage + (!session.clozeChecked && !session.revealed ? "<button type=\"button\" class=\"button button-primary\" data-action=\"expression-memory-cloze-check\">تحقق من إجاباتي</button>" : "") +
      (!session.revealed ? "<button type=\"button\" class=\"button button-quiet\" data-action=\"expression-memory-reveal\">كشف الحل</button>" : "") + "</div>";
  } else {
    const challenge = session.challenge;
    body = challenge ? "<div class=\"mila-expression-flashcard\"><p class=\"mila-expression-eyebrow\">أي تعبير يناسب هذا الموقف؟</p><h2>" + escapeHTML(challenge.prompt) + "</h2><div class=\"mila-expression-challenge-choices\">" +
      challenge.choices.map(choice => "<button type=\"button\" class=\"button button-secondary\" data-action=\"expression-memory-choice\" data-expression-id=\"" + escapeHTML(choice.id) + "\" " + (session.selectedChoice ? "disabled" : "") + ">" + escapeHTML(choice.title) + "</button>").join("") +
      "</div>" + (session.selectedChoice ? "<p class=\"mila-expression-challenge-result\" role=\"status\">" + (session.selectedChoice === challenge.answerId ? "إجابة صحيحة!" : "الإجابة الصحيحة: " + escapeHTML(challenge.choices.find(choice => choice.id === challenge.answerId)?.title || "راجع التعبير الصحيح")) + "</p>" : "") + "</div>"
      : "<div class=\"mila-expression-empty\"><h2>لا توجد مواقف جاهزة بعد</h2><p>أضف تلميحًا شخصيًا إلى تعبيرين على الأقل ليعمل تحدّي اختيار التعبير المناسب للموقف.</p><button type=\"button\" class=\"button button-secondary\" data-action=\"expression-memory-exit\">العودة للمكتبة</button></div>";
  }
  const ratings = session.revealed || session.selectedChoice || session.clozeChecked
    ? "<div class=\"mila-expression-rating-panel\"><p>كيف كان استرجاعك؟</p><button type=\"button\" class=\"button button-secondary\" data-action=\"expression-memory-rating\" data-rating=\"hard\">صعب</button><button type=\"button\" class=\"button button-secondary\" data-action=\"expression-memory-rating\" data-rating=\"good\">جيد</button><button type=\"button\" class=\"button button-primary\" data-action=\"expression-memory-rating\" data-rating=\"easy\">سهل</button></div>"
    : "";
  return "<section class=\"mila-expression-library mila-expression-memory-session\" dir=\"rtl\">" + head + renderOperationMessage(state) + body + ratings + "</section>";
}

function hintControlState(expression, paragraphId, answerTokens, hintState, engine) {
  const targetTokens = engine.tokenize(expression.paragraphsById[paragraphId].sourceText);
  const hintLimit = Math.min(engine.MAX_HINTS_PER_ATTEMPT, targetTokens.length);
  // Only count hints that can still reveal a new target token.
  const nextHint = engine.selectHint(targetTokens, answerTokens, hintState);
  const remaining = nextHint.available ? Math.max(0, hintLimit - hintState.used) : 0;
  return { remaining, disabled: !nextHint.available || remaining === 0 };
}

function renderSessionMarkup(state, engine) {
  const session = state.session.getSnapshot();
  const expression = state.currentExpression;
  const mode = session.mode;
  const answerTokens = engine.tokenize(session.answer);
  const progressMessage = state.progressSaving ? "جارٍ حفظ التقدم…"
    : state.progressError ? state.progressError
    : session.complete ? "اكتملت الإجابة بالكامل." : "تظهر الملاحظات أثناء الكتابة.";
  const completionMarkup = session.complete
    ? `<p class="mila-expression-complete" role="status">${mode === "paragraph" ? "أكملت هذه الفقرة بالكامل." : "أكملت التعبير كاملًا."} تم تسجيل التقدم محليًا.</p>`
    : "";
  const retry = state.progressError ? '<button type="button" class="button button-secondary button-small" data-action="expression-retry-progress">إعادة حفظ التقدم</button><button type="button" class="button button-quiet button-small" data-action="expression-refresh-conflict">تحديث التعبير</button>' : "";
  if (mode === "paragraph") {
    const index = expression.paragraphOrder.indexOf(session.selectedParagraphId);
    const hintState = session.hintStates[session.selectedParagraphId] || { used: 0, revealedTokenIndices: [] };
    const hintControl = hintControlState(expression, session.selectedParagraphId, answerTokens, hintState, engine);
    const label = paragraphLabel(expression.paragraphOrder, index);
    return `<section class="mila-expression-library mila-expression-workspace" dir="rtl"><header class="mila-expression-workspace-head"><div><p class="mila-expression-eyebrow">حفظ فقرة</p><h1>${escapeHTML(expression.title || "تعبير بلا عنوان")}</h1><p>${escapeHTML(label)} · ${index + 1} من ${expression.paragraphOrder.length}</p></div><button type="button" class="button button-quiet" data-action="expression-back-to-modes">إنهاء المحاولة</button></header>
      <nav class="mila-expression-paragraph-nav" aria-label="التنقل بين الفقرات"><button type="button" class="button button-secondary button-small" data-action="expression-prev-paragraph" aria-label="الفقرة السابقة" ${index === 0 ? "disabled" : ""}>السابق</button><span>${index + 1} / ${expression.paragraphOrder.length}</span><button type="button" class="button button-secondary button-small" data-action="expression-next-paragraph" aria-label="الفقرة التالية" ${index === expression.paragraphOrder.length - 1 ? "disabled" : ""}>التالي</button></nav>
      ${completionMarkup}<section class="mila-expression-writing-card"><div class="mila-expression-writing-instructions"><strong>اكتب من ذاكرتك</strong><span>لن يظهر النص الأصلي أثناء المحاولة.</span></div><div class="mila-expression-feedback-box" data-expression-feedback="${escapeHTML(session.selectedParagraphId)}" aria-live="polite">${renderWordFeedback(session.comparison, session.hintsByParagraph[session.selectedParagraphId], answerTokens)}</div>
        <textarea class="control mila-expression-answer" dir="auto" rows="8" data-expression-input="answer" aria-label="اكتب ${escapeHTML(label)} من الذاكرة" placeholder="ابدأ الكتابة هنا">${escapeHTML(session.answer)}</textarea>
        <div class="mila-expression-session-actions"><button type="button" class="button button-soft" data-action="expression-hint" data-paragraph-id="${escapeHTML(session.selectedParagraphId)}" ${hintControl.disabled ? "disabled" : ""}>تلميح (${hintControl.remaining} متبقٍ)</button><button type="button" class="button button-secondary" data-action="expression-new-attempt">محاولة جديدة</button></div><p class="mila-expression-live-status" data-expression-progress role="status">${escapeHTML(progressMessage)}</p>${retry}</section>
    </section>`;
  }
  const paragraphFeedback = expression.paragraphOrder.map((id, index) => {
    const local = session.comparison.paragraphResults[id] || { results: [], complete: false, targetTokenCount: 0, answerTokenCount: 0 };
    const hintState = session.hintStates[id] || { used: 0, revealedTokenIndices: [] };
    const targetTokens = engine.tokenize(expression.paragraphsById[id].sourceText);
    const globalOffset = expression.paragraphOrder.slice(0, index)
      .reduce((count, paragraphId) => count + engine.tokenize(expression.paragraphsById[paragraphId].sourceText).length, 0);
    const localAnswerTokens = answerTokens.slice(globalOffset, globalOffset + targetTokens.length);
    const hintControl = hintControlState(expression, id, localAnswerTokens, hintState, engine);
    return `<article class="mila-expression-whole-feedback"><div><strong>${escapeHTML(paragraphLabel(expression.paragraphOrder, index))}</strong><span data-expression-count="${escapeHTML(id)}">${paragraphFeedbackSummary(local)}</span></div><div class="mila-expression-feedback-box" data-expression-feedback="${escapeHTML(id)}" aria-live="polite">${renderWordFeedback(local, session.hintsByParagraph[id], localAnswerTokens)}</div><button type="button" class="button button-soft button-small" data-action="expression-hint" data-paragraph-id="${escapeHTML(id)}" ${hintControl.disabled ? "disabled" : ""}>تلميح لهذه الفقرة (${hintControl.remaining} متبقٍ)</button></article>`;
  }).join("");
  return `<section class="mila-expression-library mila-expression-workspace" dir="rtl"><header class="mila-expression-workspace-head"><div><p class="mila-expression-eyebrow">حفظ التعبير كاملًا</p><h1>${escapeHTML(expression.title || "تعبير بلا عنوان")}</h1><p>اكتب جميع الفقرات بترتيبها. لن يظهر النص الأصلي أثناء المحاولة.</p></div><button type="button" class="button button-quiet" data-action="expression-back-to-modes">إنهاء المحاولة</button></header>
    ${completionMarkup}<div class="mila-expression-whole-feedback-list">${paragraphFeedback}</div><section class="mila-expression-writing-card"><label class="mila-expression-writing-instructions" for="expression-whole-answer"><strong>مساحة الكتابة</strong><span>استخدم أسطرًا جديدة للفصل بين الفقرات.</span></label><textarea id="expression-whole-answer" class="control mila-expression-answer mila-expression-answer-whole" dir="auto" rows="12" data-expression-input="whole-answer" aria-label="اكتب التعبير كاملًا من الذاكرة" placeholder="اكتب التعبير كاملًا هنا">${escapeHTML(session.answer)}</textarea><div class="mila-expression-session-actions"><button type="button" class="button button-secondary" data-action="expression-new-attempt">محاولة جديدة</button></div><p class="mila-expression-live-status" data-expression-progress role="status">${escapeHTML(progressMessage)}</p>${retry}</section>
  </section>`;
}

function createExpressionUI(options = {}) {
  const state = {
    library: options.library ?? null,
    identityReady: Boolean(options.library),
    scopeLabel: options.scopeLabel || (options.library ? "محفوظ محليًا" : ""),
    loading: false,
    loaded: false,
    error: null,
    message: "",
    messageKind: "success",
    messageAction: "",
    screen: "library",
    identityGeneration: 0,
    expressions: [],
    deleted: [],
    revision: 0,
    currentExpression: null,
    currentExpressionRevision: 0,
    draft: null,
    editorSaving: false,
    session: null,
    pendingProgressIds: new Set(),
    progressSaving: false,
    progressError: "",
    filter: "all",
    memoryModule: null,
    memorySession: null,
    memoryHintDraft: "",
    memoryTimer: null,
    container: null
  };
  // Ignore repeated submits while the same editor save is in flight. A second
  // click must not generate a second expression ID and create a duplicate.
  let submitInFlight = null;
  let submitInFlightContext = null;
  let dependenciesPromise;
  const setIntervalFn = typeof options.setInterval === "function"
    ? options.setInterval
    : (callback, delay) => globalThis.setInterval(callback, delay);
  const clearIntervalFn = typeof options.clearInterval === "function"
    ? options.clearInterval
    : timer => globalThis.clearInterval(timer);
  const nowMs = typeof options.nowMs === "function" ? options.nowMs : () => Date.now();

  function dependencies() {
    if (!dependenciesPromise) {
      const sessionModulePromise = globalThis.MilaExpressionSession
        ? Promise.resolve(globalThis.MilaExpressionSession)
        : import("./expression-session.js");
      dependenciesPromise = Promise.all([
      import("./expression-model.mjs"),
      import("./expression-parser.mjs"),
      import("./expression-engine.mjs"),
      import("./expression-memory.mjs?v=1"),
      sessionModulePromise
      ]).then(([model, parser, engine, memory, sessionModule]) => {
        engineModule = engine;
        state.memoryModule = memory;
        const session = globalThis.MilaExpressionSession || sessionModule.default || sessionModule;
        return { model, parser, engine, memory, session };
      });
    }
    return dependenciesPromise;
  }

  function renderMarkup() {
    if (!state.identityReady) return renderLibraryMarkup(state);
    if (state.screen === "editor" && state.draft) return renderEditorMarkup(state);
    if (state.screen === "details" && state.currentExpression) return renderDetailsMarkup(state);
    if (state.screen === "modes" && state.currentExpression) return renderModeMarkup(state);
    if (state.screen === "session" && state.currentExpression && state.session) return renderSessionMarkup(state, engineModule);
    if (state.screen === "memory-session") return renderMemorySessionMarkup(state);
    return renderLibraryMarkup(state);
  }

  let engineModule = null;

  function emit() {
    if (state.container && (typeof options.isActive !== "function" || options.isActive())) state.container.innerHTML = renderMarkup();
  }

  function errorMessage(result, fallback) {
    return displayError(result, fallback);
  }

  async function loadLists(library = state.library) {
    if (!library || typeof library.getState !== "function") {
      return { ok: false, error: { code: "storage-unavailable" } };
    }
    const generation = state.identityGeneration;
    if (library !== state.library) return { ok: false, error: { code: "identity-changed" } };

    // Read expressions, deletion archive, and revision from one validated
    // storage snapshot. Two independent reads can straddle a mutation and
    // combine an old expression list with a newer revision/archive.
    const snapshot = await library.getState();
    if (!snapshot.ok) return snapshot;
    if (generation !== state.identityGeneration || library !== state.library) {
      return { ok: false, error: { code: "identity-changed" } };
    }
    if (!snapshot.library || !Array.isArray(snapshot.library.expressions) ||
        !Number.isSafeInteger(snapshot.revision) || !Array.isArray(snapshot.outbox?.archive)) {
      return { ok: false, error: { code: "corrupt-library" } };
    }

    state.expressions = snapshot.library.expressions;
    state.deleted = snapshot.outbox.archive;
    state.revision = snapshot.revision;
    return { ok: true, revision: snapshot.revision };
  }

  async function initialize() {
    if (!state.identityReady || !state.library) return { ok: false, error: { code: "identity-pending" } };
    const generation = state.identityGeneration;
    const library = state.library;
    try { await dependencies(); }
    catch {
      state.error = "تعذر تحميل محرك مراجعة التعابير.";
      state.loading = false;
      emit();
      return { ok: false, error: { code: "memory-module-unavailable" } };
    }
    state.loading = true;
    state.error = null;
    emit();
    let initialized;
    try { initialized = await library.initialize(); }
    catch { initialized = { ok: false, error: { code: "storage-error" } }; }
    if (generation !== state.identityGeneration || library !== state.library) return { ok: false, error: { code: "identity-changed" } };
    if (!initialized.ok) {
      state.loading = false;
      state.loaded = false;
      state.error = errorMessage(initialized, "تعذر تهيئة المكتبة المحلية.");
      emit();
      return initialized;
    }
    state.revision = initialized.revision;
    const lists = await loadLists(library);
    if (generation !== state.identityGeneration || library !== state.library) return { ok: false, error: { code: "identity-changed" } };
    state.loading = false;
    state.loaded = lists.ok;
    if (!lists.ok) state.error = errorMessage(lists, "تعذر قراءة التعابير المحفوظة.");
    emit();
    return lists.ok ? initialized : lists;
  }

  async function refreshLists() {
    const library = state.library;
    const generation = state.identityGeneration;
    const result = await loadLists(library);
    if (generation !== state.identityGeneration || library !== state.library) return result;
    if (!result.ok) state.message = errorMessage(result, "تعذر تحديث المكتبة.");
    emit();
    return result;
  }

  async function loadExpression(expressionId) {
    const library = state.library;
    const generation = state.identityGeneration;
    if (!library) return { ok: false, error: { code: "identity-pending" } };
    const result = await library.get(expressionId);
    if (generation !== state.identityGeneration || library !== state.library) return { ok: false, error: { code: "identity-changed" } };
    if (!result.ok) {
      state.message = errorMessage(result, "تعذر فتح التعبير.");
      state.messageKind = "error";
      emit();
      return result;
    }
    if (!result.expression) return { ok: false, error: { code: "not-found" } };
    state.currentExpression = result.expression;
    state.currentExpressionRevision = result.revision;
    state.revision = result.revision;
    state.memoryHintDraft = result.expression.memory?.personalHint || "";
    return { ok: true, expression: result.expression };
  }

  async function openEditor(expressionId = null) {
    state.editorSaving = false;
    state.message = "";
    state.draft = null;
    if (expressionId) {
      const loaded = await loadExpression(expressionId);
      if (!loaded.ok) return loaded;
      const expression = loaded.expression;
      state.draft = {
        mode: "edit",
        expressionId,
        originalExpression: expression,
        title: expression.title || "",
        pastedText: "",
        pasteDirty: false,
        paragraphs: expression.paragraphOrder.map(id => ({ ...expression.paragraphsById[id], original: expression.paragraphsById[id] })),
        errors: []
      };
    } else {
      state.currentExpression = null;
      state.currentExpressionRevision = 0;
      state.memoryHintDraft = "";
      state.draft = { mode: "create", expressionId: null, originalExpression: null, title: "", pastedText: "", pasteDirty: false, paragraphs: [], errors: [] };
    }
    state.screen = "editor";
    emit();
    return { ok: true };
  }

  function nowValue(model) {
    const value = typeof options.now === "function" ? options.now() : options.now ?? new Date().toISOString();
    if (!model.isValidTimestamp(value)) throw new TypeError("Clock must return a canonical UTC timestamp.");
    return value;
  }

  async function parsePaste() {
    const draft = state.draft;
    const library = state.library;
    const generation = state.identityGeneration;
    if (!draft || !library) return { ok: false, error: { code: "editor-unavailable" } };

    const { parser, model } = await dependencies();
    if (generation !== state.identityGeneration || library !== state.library || draft !== state.draft) {
      return { ok: false, error: { code: "identity-changed" } };
    }
    const parsed = parser.parsePastedText(draft.pastedText ?? "", { now: nowValue(model) });
    draft.errors = parsed.errors;
    if (parsed.ok) {
      draft.paragraphs = parsed.paragraphs.map(item => ({ ...item, original: null }));
      draft.pasteDirty = false;
    }
    state.message = parsed.ok ? "تم تقسيم النص. راجع الفقرات وعناوينها قبل الحفظ." : "راجع الأسطر المظللة؛ لم يُحفظ شيء بعد.";
    state.messageKind = parsed.ok ? "success" : "error";
    emit();
    return parsed;
  }

  async function saveEditor(event, context) {
    const draft = context.draft;
    const sameIdentity = () =>
      context.generation === state.identityGeneration && context.library === state.library;
    const sameDraft = () => sameIdentity() && state.draft === draft;

    const { model } = await dependencies();
    if (!sameDraft()) return { ok: false, error: { code: "identity-changed" } };
    if (draft.conflictPending) {
      const confirm = options.confirm || globalThis.confirm;
      const accepted = typeof confirm === "function" && confirm(
        "هذه المسودة تحتوي تعديلات محلية. قد تستبدل عند إعادة الحفظ تغييرات متعارضة أُجريت في النسخة الأحدث. هل تريد تطبيق مسودتك؟"
      );
      if (!accepted) {
        state.message = "لم يتم الحفظ. بقيت مسودتك محفوظة ويمكنك مراجعتها أو إلغاء التعديل.";
        state.messageKind = "error";
        emit();
        return { ok: false, cancelled: true, error: { code: "conflict-not-confirmed" } };
      }
      draft.conflictPending = false;
    }

    const form = event.target;
    if (draft.pasteDirty) {
      state.message = "النص الملصق تغيّر. قسّمه وراجع المعاينة قبل الحفظ.";
      state.messageKind = "error";
      emit();
      return { ok: false, error: { code: "preview-required" } };
    }
    const title = form?.elements?.title?.value ?? draft.title;
    draft.title = title;
    const timestamp = nowValue(model);
    let paragraphs;
    try {
      paragraphs = draft.paragraphs.map(item => {
        const text = item.sourceText;
        if (item.original && item.original.sourceText === text) return item.original;
        return model.createParagraph({
          id: item.id,
          sourceText: text,
          contentRevision: item.contentRevision ?? 1,
          createdAt: item.createdAt ?? timestamp,
          updatedAt: timestamp
        });
      });
    } catch (cause) {
      const validation = cause.validation?.errors || [];
      draft.errors = validation.map(item => ({ code: item.code, message: item.message }));
      state.message = errorMessage({ error: { code: "invalid-expression" } }, "راجع العنوان وكل فقرة؛ لا يمكن حفظ فقرة فارغة.");
      state.messageKind = "error";
      emit();
      return { ok: false, error: { code: "invalid-expression", validation } };
    }

    let result;
    if (draft.mode === "edit") {
      result = await context.library.update(
        draft.expressionId,
        { title, paragraphs },
        { expectedRevision: context.currentExpressionRevision }
      );
    } else {
      try {
        const expression = model.createExpression({ id: model.createId(), title, paragraphs, createdAt: timestamp, updatedAt: timestamp });
        result = await context.library.create(expression);
      } catch (cause) {
        result = { ok: false, error: { code: "invalid-expression", validation: cause.validation?.errors } };
      }
    }

    // A save may finish after logout, account switching, or another editor has
    // replaced this draft. Its write belongs to the captured library only; it
    // must never overwrite the newly active workspace's UI state.
    if (!sameDraft()) return result;
    if (!result.ok) {
      state.message = errorMessage(result, "تعذر حفظ التعبير. لم تُستبدل النسخة المحفوظة.");
      state.messageKind = "error";
      state.messageAction = result.error?.code === "revision-conflict" ? "expression-refresh-conflict" : "";
      draft.errors = result.error?.validation || [];
      emit();
      return result;
    }

    state.currentExpression = result.expression;
    state.currentExpressionRevision = result.revision;
    state.memoryHintDraft = result.expression.memory?.personalHint || "";
    state.revision = result.revision;
    state.draft = null;
    state.editorSaving = false;
    state.screen = "details";
    state.message = "تم حفظ التعبير محليًا.";
    state.messageKind = "success";
    state.messageAction = "";
    await loadLists(context.library);
    if (sameIdentity()) emit();
    return result;
  }

  async function duplicateExpression(expressionId) {
    const library = state.library;
    const generation = state.identityGeneration;
    const isCurrent = () => generation === state.identityGeneration && library === state.library;
    if (!library) return { ok: false, error: { code: "identity-pending" } };

    try {
      const { model } = await dependencies();
      if (!isCurrent()) return { ok: false, error: { code: "identity-changed" } };
      const loaded = await library.get(expressionId);
      if (!isCurrent()) return { ok: false, error: { code: "identity-changed" } };
      if (!loaded.ok || !loaded.expression) {
        const result = loaded.ok ? { ok: false, error: { code: "not-found" } } : loaded;
        state.message = errorMessage(result, "تعذر فتح التعبير لنسخه.");
        state.messageKind = "error";
        emit();
        return result;
      }

      const timestamp = nowValue(model);
      const paragraphs = loaded.expression.paragraphOrder.map(id => model.createParagraph({
        id: model.createId(), sourceText: loaded.expression.paragraphsById[id].sourceText,
        createdAt: timestamp, updatedAt: timestamp
      }));
      const duplicate = model.createExpression({
        id: model.createId(), title: `${loaded.expression.title || "تعبير بلا عنوان"} — نسخة`,
        paragraphs, createdAt: timestamp, updatedAt: timestamp
      });
      const result = await library.create(duplicate);
      if (!isCurrent()) return { ...result, staleUI: true };
      if (result.ok) {
        state.currentExpression = result.expression;
        state.currentExpressionRevision = result.revision;
        state.memoryHintDraft = result.expression.memory?.personalHint || "";
        state.revision = result.revision;
        state.screen = "details";
        state.message = "تم إنشاء نسخة مستقلة بلا تقدم سابق.";
        state.messageKind = "success";
        await loadLists(library);
      } else {
        state.message = errorMessage(result, "تعذر نسخ التعبير.");
        state.messageKind = "error";
        state.messageAction = result.error?.code === "revision-conflict" ? "expression-retry" : "";
      }
      if (isCurrent()) emit();
      return result;
    } catch (cause) {
      const result = { ok: false, error: { code: "duplicate-failed" } };
      if (isCurrent()) {
        state.message = errorMessage(result, cause.message || "تعذر نسخ التعبير بأمان.");
        state.messageKind = "error";
        emit();
      }
      return result;
    }
  }

  async function startSession(mode) {
    const library = state.library;
    const generation = state.identityGeneration;
    const expression = state.currentExpression;
    if (!library || !expression) return { ok: false, error: { code: "not-found" } };

    const { session } = await dependencies();
    if (generation !== state.identityGeneration || library !== state.library ||
        expression !== state.currentExpression) {
      return { ok: false, error: { code: "identity-changed" } };
    }
    const createdSession = await session.createExpressionSession({ expression, mode });
    if (generation !== state.identityGeneration || library !== state.library ||
        expression !== state.currentExpression) {
      return { ok: false, error: { code: "identity-changed" } };
    }
    state.session = createdSession;
    state.pendingProgressIds = new Set();
    state.progressError = "";
    state.progressSaving = false;
    state.screen = "session";
    emit();
    return { ok: true, snapshot: state.session.getSnapshot() };
  }

  function currentSessionFeedback(snapshot = state.session?.getSnapshot()) {
    if (!snapshot || !state.container) return;
    const answerTokens = engineModule.tokenize(snapshot.answer);
    if (snapshot.mode === "paragraph") {
      const panel = state.container.querySelector?.("[data-expression-feedback]");
      if (panel) panel.innerHTML = renderWordFeedback(snapshot.comparison, snapshot.hintsByParagraph[snapshot.selectedParagraphId], answerTokens);
    } else {
      for (const panel of state.container.querySelectorAll?.("[data-expression-feedback]") || []) {
        const id = panel.dataset.expressionFeedback;
        const local = snapshot.comparison.paragraphResults[id];
        if (local) panel.innerHTML = renderWordFeedback(local, snapshot.hintsByParagraph[id], answerTokens);
      }
      for (const count of state.container.querySelectorAll?.("[data-expression-count]") || []) {
        const local = snapshot.comparison.paragraphResults[count.dataset.expressionCount];
        if (local) count.textContent = paragraphFeedbackSummary(local);
      }
    }
    updateSessionHintControls(snapshot, answerTokens);
    updateProgressStatus(snapshot);
  }

  // Reconcile the live hint buttons with the same word-level comparison that
  // drives feedback. In particular, completing a paragraph must disable its
  // hint button immediately instead of waiting for another click or rerender.
  function updateSessionHintControls(snapshot, answerTokens) {
    const expression = state.currentExpression;
    if (!expression || !state.container || !snapshot) return;

    const buttons = state.container.querySelectorAll?.('[data-action="expression-hint"]') || [];
    if (!buttons.length) return;

    const ranges = new Map();
    let offset = 0;
    for (const paragraphId of expression.paragraphOrder) {
      const tokenCount = engineModule.tokenize(expression.paragraphsById[paragraphId].sourceText).length;
      ranges.set(paragraphId, { offset, tokenCount });
      offset += tokenCount;
    }

    for (const button of buttons) {
      const paragraphId = button.dataset?.paragraphId;
      const range = ranges.get(paragraphId);
      if (!range) continue;
      if (snapshot.mode === "paragraph" && paragraphId !== snapshot.selectedParagraphId) continue;
      if (snapshot.mode !== "paragraph" && snapshot.mode !== "whole") continue;

      const localAnswerTokens = snapshot.mode === "whole"
        ? answerTokens.slice(range.offset, range.offset + range.tokenCount)
        : answerTokens;
      const hintState = snapshot.hintStates?.[paragraphId] || { used: 0, revealedTokenIndices: [] };
      const control = hintControlState(expression, paragraphId, localAnswerTokens, hintState, engineModule);
      button.textContent = snapshot.mode === "whole"
        ? "تلميح لهذه الفقرة (" + control.remaining + " متبقٍ)"
        : "تلميح (" + control.remaining + " متبقٍ)";
      button.disabled = control.disabled;
    }
  }

  function updateProgressStatus(snapshot = state.session?.getSnapshot()) {
    const node = state.container?.querySelector?.("[data-expression-progress]");
    if (!node) return;
    if (state.progressSaving) node.textContent = "جارٍ حفظ التقدم المحلي…";
    else if (state.progressError) node.textContent = state.progressError;
    else if (snapshot?.complete) node.textContent = "اكتملت الإجابة بالكامل.";
    else node.textContent = "التصحيح يتحدّث مع كل كلمة.";
  }

  async function persistPendingProgress(ids) {
    const library = state.library;
    const generation = state.identityGeneration;
    const expressionId = state.currentExpression?.id;
    const session = state.session;
    const pendingIds = state.pendingProgressIds;
    if (!library || !expressionId || !session) return { ok: false, error: { code: "no-current-session" } };

    for (const id of ids) pendingIds.add(id);
    if (state.progressSaving || pendingIds.size === 0) return { ok: true, queued: true };

    const isCurrentSession = () =>
      generation === state.identityGeneration &&
      library === state.library &&
      expressionId === state.currentExpression?.id &&
      session === state.session &&
      pendingIds === state.pendingProgressIds;

    state.progressSaving = true;
    state.progressError = "";
    updateProgressStatus();
    while (pendingIds.size) {
      if (!isCurrentSession()) return { ok: false, error: { code: "identity-changed" } };
      const batch = [...pendingIds];
      const result = await library.completeParagraphs(expressionId, batch, {
        expectedRevision: state.currentExpressionRevision
      });
      if (!isCurrentSession()) return result.ok ? { ...result, staleUI: true } : result;
      if (!result.ok) {
        state.progressError = errorMessage(result, "تعذر حفظ التقدم. بقيت المحاولة في الذاكرة فقط.");
        state.progressSaving = false;
        updateProgressStatus();
        return result;
      }
      state.currentExpression = result.expression;
      state.currentExpressionRevision = result.revision;
      state.revision = result.revision;
      session.markCompletionsPersisted(batch);
      for (const id of batch) pendingIds.delete(id);
    }
    if (!isCurrentSession()) return { ok: false, error: { code: "identity-changed" } };
    state.progressSaving = false;
    state.progressError = "";
    const status = state.container?.querySelector?.("[data-expression-progress]");
    if (status) status.textContent = "اكتمل الحفظ، وتم تسجيل التقدم محليًا.";
    await loadLists(library);
    return { ok: true, revision: state.revision };
  }

  async function deleteExpression(expressionId) {
    const library = state.library;
    const generation = state.identityGeneration;
    const revision = state.revision;
    const isCurrent = () => generation === state.identityGeneration && library === state.library;
    if (!library) return { ok: false, error: { code: "identity-pending" } };
    if (typeof options.confirm === "function" && !options.confirm("هل تريد حذف هذا التعبير؟ يمكن استعادته لاحقًا.")) {
      return { ok: false, cancelled: true };
    }
    if (!isCurrent()) return { ok: false, error: { code: "identity-changed" } };

    const result = await library.delete(expressionId, { expectedRevision: revision });
    if (!isCurrent()) return { ...result, staleUI: true };
    if (!result.ok) {
      state.message = errorMessage(result, "تعذر حذف التعبير؛ لم تُحذف بياناته.");
      state.messageKind = "error";
      state.messageAction = result.error?.code === "revision-conflict" ? "expression-retry" : "";
      emit();
      return result;
    }
    state.revision = result.revision;
    state.currentExpression = null;
    state.currentExpressionRevision = 0;
    state.memoryHintDraft = "";
    state.screen = "library";
    state.message = "حُذف التعبير ويمكن استعادته من قائمة المحذوفة.";
    state.messageKind = "success";
    await loadLists(library);
    if (isCurrent()) emit();
    return result;
  }

  async function restoreExpression(expressionId) {
    const library = state.library;
    const generation = state.identityGeneration;
    const revision = state.revision;
    const isCurrent = () => generation === state.identityGeneration && library === state.library;
    if (!library) return { ok: false, error: { code: "identity-pending" } };

    const result = await library.restore(expressionId, { expectedRevision: revision });
    if (!isCurrent()) return { ...result, staleUI: true };
    if (!result.ok) {
      state.message = errorMessage(result, "تعذر استعادة التعبير.");
      state.messageKind = "error";
      state.messageAction = result.error?.code === "revision-conflict" ? "expression-retry" : "";
      emit();
      return result;
    }
    state.revision = result.revision;
    state.currentExpression = result.expression;
    state.currentExpressionRevision = result.revision;
    state.memoryHintDraft = result.expression.memory?.personalHint || "";
    state.screen = "details";
    state.message = "تمت استعادة التعبير مع تقدمه المحفوظ.";
    state.messageKind = "success";
    await loadLists(library);
    if (isCurrent()) emit();
    return result;
  }

  async function exportBackup() {
    const library = state.library;
    const generation = state.identityGeneration;
    const isCurrent = () => generation === state.identityGeneration && library === state.library;
    if (!library) return { ok: false, error: { code: "identity-pending" } };

    const result = await library.createBackup();
    if (!isCurrent()) return { ...result, staleUI: true };
    if (!result.ok) {
      state.message = errorMessage(result, "تعذر إنشاء النسخة الاحتياطية.");
      state.messageKind = "error";
      emit();
      return result;
    }
    const json = JSON.stringify(result.backup, null, 2);
    if (typeof options.download === "function") options.download(json, "mila-expression-backup.json");
    else if (typeof Blob !== "undefined" && globalThis.URL?.createObjectURL && state.container?.ownerDocument) {
      const documentRef = state.container.ownerDocument;
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const link = documentRef.createElement("a");
      link.href = url;
      link.download = "mila-expression-backup.json";
      link.click();
      URL.revokeObjectURL(url);
    }
    if (!isCurrent()) return { ok: true, backup: result.backup, staleUI: true };
    state.message = "تم تجهيز نسخة احتياطية لمكتبة التعابير فقط.";
    state.messageKind = "success";
    emit();
    return { ok: true, backup: result.backup };
  }

  async function importBackupFile(file) {
    if (!file) return { ok: false, cancelled: true };
    const library = state.library;
    const generation = state.identityGeneration;
    const isCurrent = () => generation === state.identityGeneration && library === state.library;
    if (!library) return { ok: false, error: { code: "identity-pending" } };

    if (file.size > 8 * 1024 * 1024) {
      const result = { ok: false, error: { code: "invalid-backup" } };
      state.message = errorMessage(result, "النسخة الاحتياطية أكبر من الحد المسموح.");
      state.messageKind = "error";
      emit();
      return result;
    }

    let text;
    try { text = await file.text(); }
    catch {
      const result = { ok: false, error: { code: "invalid-backup" } };
      if (isCurrent()) {
        state.message = errorMessage(result, "تعذر قراءة ملف النسخة الاحتياطية.");
        state.messageKind = "error";
        emit();
      }
      return result;
    }
    if (!isCurrent()) return { ok: false, error: { code: "identity-changed" } };

    const current = await library.getState();
    if (!isCurrent()) return { ok: false, error: { code: "identity-changed" } };
    if (!current.ok) {
      state.message = errorMessage(current, "تعذر قراءة المكتبة؛ لم تُستبدل البيانات الموجودة.");
      state.messageKind = "error";
      state.messageAction = current.error?.code === "revision-conflict" ? "expression-retry" : "";
      emit();
      return current;
    }

    const hasData = current.library.expressions.length > 0 || current.library.deletedExpressions.length > 0;
    const confirm = options.confirm || globalThis.confirm;
    if (hasData && (typeof confirm !== "function" || !confirm("سيستبدل الاستيراد مكتبة التعابير الحالية في هذه المساحة. هل تريد المتابعة؟"))) {
      return { ok: false, cancelled: true };
    }
    if (!isCurrent()) return { ok: false, error: { code: "identity-changed" } };

    const result = await library.restoreBackup(text, { expectedRevision: current.revision });
    if (!isCurrent()) return { ...result, staleUI: true };
    if (!result.ok) {
      state.message = errorMessage(result, "تعذر استيراد النسخة. بقيت المكتبة الحالية كما هي.");
      state.messageKind = "error";
      state.messageAction = result.error?.code === "revision-conflict" ? "expression-retry" : "";
      emit();
      return result;
    }
    state.revision = result.revision;
    state.message = "تم استيراد نسخة التعابير إلى هذه المساحة المحلية.";
    state.messageKind = "success";
    await loadLists(library);
    if (!isCurrent()) return { ...result, staleUI: true };
    state.screen = "library";
    emit();
    return result;
  }

  function clearMemoryTimer() {
    if (state.memoryTimer) {
      clearIntervalFn(state.memoryTimer);
      state.memoryTimer = null;
    }
  }

  function memoryExpressionText(expression) {
    return expression.paragraphOrder.map(id => expression.paragraphsById[id].sourceText).join("\n");
  }

  function challengeFor(expression, now) {
    return state.memoryModule?.selectChallenge(state.expressions, { now, targetId: expression.id }) || null;
  }

  async function startMemorySession(mode, sessionOptions = {}) {
    const library = state.library;
    const generation = state.identityGeneration;
    const isCurrent = () => generation === state.identityGeneration && library === state.library;
    if (!library) return { ok: false, error: { code: "identity-pending" } };

    const { model, memory } = await dependencies();
    if (!isCurrent()) return { ok: false, error: { code: "identity-changed" } };
    if (!["flashcard", "cloze", "challenge"].includes(mode)) return { ok: false, error: { code: "invalid-review-mode" } };
    const now = nowValue(model);
    let queue = [];
    if (sessionOptions.expressionId) {
      let selected = state.expressions.find(item => item.id === sessionOptions.expressionId);
      if (!selected && state.currentExpression?.id === sessionOptions.expressionId) selected = state.currentExpression;
      if (!selected) {
        const loaded = await library.get(sessionOptions.expressionId);
        if (!isCurrent()) return { ok: false, error: { code: "identity-changed" } };
        if (!loaded.ok) return loaded;
        if (!loaded.expression) return { ok: false, error: { code: "not-found" } };
        selected = loaded.expression;
      }
      queue = [selected];
    } else if (mode === "challenge") {
      const hinted = state.expressions.filter(item => String(item.memory?.personalHint || "").trim());
      queue = memory.buildReviewQueue(hinted, { now, limit: 5, dueOnly: false });
    } else {
      queue = memory.buildReviewQueue(state.expressions, {
        now,
        limit: sessionOptions.quick ? 5 : 20,
        dueOnly: sessionOptions.dueOnly === true
      });
    }
    if (!queue.length) {
      state.message = mode === "challenge" ? "أضف تلميحًا شخصيًا إلى تعبير واحد على الأقل، مع وجود تعبيرين على الأقل في المكتبة لبدء تحدّي المواقف." : sessionOptions.dueOnly ? "لا توجد تعابير مستحقة للمراجعة الآن." : "أضف تعبيرًا واحدًا على الأقل لبدء المراجعة.";
      state.messageKind = "error";
      state.screen = "library";
      emit();
      return { ok: false, error: { code: "empty-review-queue" } };
    }
    if (mode === "challenge" && state.expressions.length < 2) {
      state.message = "يحتاج تحدّي المواقف إلى تعبيرين على الأقل، مع تلميح شخصي لتعبير واحد على الأقل.";
      state.messageKind = "error";
      emit();
      return { ok: false, error: { code: "insufficient-challenge-data" } };
    }

    clearMemoryTimer();
    const first = queue[0];
    const challenge = mode === "challenge" ? memory.selectChallenge(state.expressions, { now, targetId: first.id }) : null;
    if (mode === "challenge" && !challenge) {
      state.message = "أضف تلميحًا شخصيًا إلى تعبير واحد على الأقل، مع وجود تعبيرين على الأقل في المكتبة.";
      state.messageKind = "error";
      emit();
      return { ok: false, error: { code: "missing-challenge-hints" } };
    }
    const activeSession = {
      mode,
      queue,
      index: 0,
      revealed: false,
      selectedChoice: null,
      challenge,
      cloze: mode === "cloze" ? memory.createCloze(memoryExpressionText(first), 3) : null,
      clozeInputs: [],
      clozeChecked: false,
      clozeCorrect: false,
      score: 0,
      remainingSeconds: mode === "challenge" ? 60 : null,
      startedAt: now
    };
    state.memorySession = activeSession;
    state.screen = "memory-session";
    if (mode === "challenge") {
      const deadline = nowMs() + 60000;
      state.memoryTimer = setIntervalFn(() => {
        if (!isCurrent() || state.memorySession !== activeSession || state.screen !== "memory-session") {
          return clearMemoryTimer();
        }
        activeSession.remainingSeconds = Math.max(0, Math.ceil((deadline - nowMs()) / 1000));
        const countdown = state.container?.querySelector?.("[data-expression-countdown]");
        if (countdown) countdown.textContent = String(activeSession.remainingSeconds);
        // Keep challenge controls and their focus stable while the clock ticks.
        // Re-render once only when the deadline changes the session UI.
        if (activeSession.remainingSeconds === 0) {
          clearMemoryTimer();
          emit();
        }
      }, 1000);
      state.memoryTimer?.unref?.();
    }
    emit();
    return { ok: true, count: queue.length, mode };
  }

  async function rateCurrentMemory(rating) {
    const library = state.library;
    const generation = state.identityGeneration;
    const session = state.memorySession;
    const current = session?.queue?.[session.index];
    const revision = state.revision;
    const isCurrent = () =>
      generation === state.identityGeneration && library === state.library && session === state.memorySession;
    if (!library || !current) return { ok: false, error: { code: "no-current-review" } };

    const { model } = await dependencies();
    if (!isCurrent()) return { ok: false, error: { code: "identity-changed" } };
    const result = await library.updateMemory(current.id, { rating }, { expectedRevision: revision });
    if (!isCurrent()) return { ...result, staleUI: true };
    if (!result.ok) {
      state.message = errorMessage(result, "تعذر حفظ تقييم المراجعة.");
      state.messageKind = "error";
      state.messageAction = result.error?.code === "revision-conflict"
        ? (state.memorySession?.queue?.[state.memorySession.index] ? "expression-refresh-conflict" : "expression-retry")
        : "";
      emit();
      return result;
    }

    state.revision = result.revision;
    state.expressions = state.expressions.map(item => item.id === result.expression.id ? result.expression : item);
    if (state.currentExpression?.id === result.expression.id) {
      state.currentExpression = result.expression;
      state.currentExpressionRevision = result.revision;
    }
    session.queue[session.index] = result.expression;
    session.index += 1;
    session.revealed = false;
    session.selectedChoice = null;
    if (session.index < session.queue.length && session.mode === "challenge") {
      session.challenge = challengeFor(session.queue[session.index], nowValue(model));
    }
    if (session.index < session.queue.length && session.mode === "cloze") {
      session.cloze = state.memoryModule.createCloze(memoryExpressionText(session.queue[session.index]), 3);
      session.clozeInputs = [];
      session.clozeChecked = false;
      session.clozeCorrect = false;
    }
    if (session.index >= session.queue.length) clearMemoryTimer();
    emit();
    return { ok: true, revision: result.revision, nextIndex: session.index };
  }

  async function saveMemoryHint() {
    const library = state.library;
    const generation = state.identityGeneration;
    const expressionId = state.currentExpression?.id;
    const revision = state.revision;
    const personalHint = state.memoryHintDraft || "";
    const isCurrent = () =>
      generation === state.identityGeneration && library === state.library &&
      expressionId === state.currentExpression?.id;
    if (!library || !expressionId) return { ok: false, error: { code: "not-found" } };

    const result = await library.updateMemory(
      expressionId,
      { personalHint },
      { expectedRevision: revision }
    );
    if (!isCurrent()) return { ...result, staleUI: true };
    if (!result.ok) {
      state.message = errorMessage(result, "تعذر حفظ التلميح الشخصي.");
      state.messageKind = "error";
      state.messageAction = result.error?.code === "revision-conflict" ? "expression-refresh-conflict" : "";
      emit();
      return result;
    }
    state.currentExpression = result.expression;
    state.currentExpressionRevision = result.revision;
    state.revision = result.revision;
    state.expressions = state.expressions.map(item => item.id === result.expression.id ? result.expression : item);
    state.message = "تم حفظ التلميح الشخصي.";
    state.messageKind = "success";
    emit();
    return result;
  }

  async function setExpressionStatus(expressionId, status) {
    const library = state.library;
    const generation = state.identityGeneration;
    const revision = state.revision;
    const isCurrent = () => generation === state.identityGeneration && library === state.library;
    if (!library) return { ok: false, error: { code: "identity-pending" } };

    const result = await library.updateMemory(expressionId, { status }, { expectedRevision: revision });
    if (!isCurrent()) return { ...result, staleUI: true };
    if (!result.ok) {
      state.message = errorMessage(result, "تعذر تغيير حالة التعبير.");
      state.messageKind = "error";
      state.messageAction = result.error?.code === "revision-conflict" ? "expression-retry" : "";
      emit();
      return result;
    }
    state.revision = result.revision;
    state.expressions = state.expressions.map(item => item.id === result.expression.id ? result.expression : item);
    if (state.currentExpression?.id === result.expression.id) {
      state.currentExpression = result.expression;
      state.currentExpressionRevision = result.revision;
    }
    emit();
    return result;
  }

  function speakParagraph(paragraphId, rate = 1) {
    const paragraph = state.currentExpression?.paragraphsById?.[paragraphId];
    const speech = globalThis.speechSynthesis;
    const Utterance = globalThis.SpeechSynthesisUtterance;
    if (!paragraph || !speech || typeof Utterance !== "function") {
      state.message = "النطق الصوتي غير متاح في هذا المتصفح.";
      state.messageKind = "error";
      emit();
      return { ok: false, error: { code: "speech-unavailable" } };
    }
    speech.cancel();
    const utterance = new Utterance(paragraph.sourceText);
    utterance.lang = "he-IL";
    utterance.rate = Math.max(0.5, Math.min(1.25, Number(rate) || 1));
    speech.speak(utterance);
    return { ok: true };
  }

  const api = {
    initialize,
    renderTo(container) {
      if (container) state.container = container;
      if (!state.container) return "";
      state.container.innerHTML = renderMarkup();
      if (state.identityReady && state.library && !state.loaded && !state.loading) void initialize();
      return state.container.innerHTML;
    },
    async setLibrary(library, scopeLabel = "محفوظ محليًا") {
      clearMemoryTimer();
      state.memorySession = null;
      state.memoryHintDraft = "";
      state.filter = "all";
      state.identityGeneration += 1;
      state.library = library;
      state.identityReady = Boolean(library);
      state.scopeLabel = scopeLabel;
      state.loading = Boolean(library);
      state.loaded = false;
      state.error = null;
      state.message = "";
      state.messageAction = "";
      state.expressions = [];
      state.deleted = [];
      state.revision = 0;
      state.currentExpression = null;
      state.currentExpressionRevision = 0;
      state.draft = null;
      state.session = null;
      state.pendingProgressIds = new Set();
      state.progressSaving = false;
      state.progressError = "";
      state.editorSaving = false;
      state.screen = "library";
      emit();
      return library ? initialize() : { ok: false, error: { code: "identity-pending" } };
    },
    setIdentityPending() {
      clearMemoryTimer();
      state.memorySession = null;
      state.identityGeneration += 1;
      state.library = null;
      state.identityReady = false;
      state.scopeLabel = "";
      state.loaded = false;
      state.loading = false;
      state.error = null;
      state.expressions = [];
      state.deleted = [];
      state.message = "";
      state.currentExpression = null;
      state.currentExpressionRevision = 0;
      state.memoryHintDraft = "";
      state.draft = null;
      state.session = null;
      state.pendingProgressIds = new Set();
      state.progressSaving = false;
      state.progressError = "";
      state.editorSaving = false;
      state.screen = "library";
      emit();
    },
    setIdentityError(message) {
      clearMemoryTimer();
      state.memorySession = null;
      state.identityGeneration += 1;
      state.library = null;
      state.identityReady = false;
      state.loading = false;
      state.error = message || "تعذر تحديد مساحة الحساب. أعد تحميل الصفحة بعد استعادة الاتصال.";
      state.scopeLabel = "";
      state.expressions = [];
      state.deleted = [];
      state.currentExpression = null;
      state.draft = null;
      state.session = null;
      state.pendingProgressIds = new Set();
      state.progressSaving = false;
      state.progressError = "";
      state.editorSaving = false;
      state.screen = "library";
      emit();
    },
    beginCreate() { return openEditor(); },
    getSnapshot() {
      return {
        screen: state.screen,
        identityReady: state.identityReady,
        scopeLabel: state.scopeLabel,
        loading: state.loading,
        error: state.error,
        message: state.message,
        expressions: state.expressions.map(item => item.id),
        // Platform-wide search receives display text only, never private review
        // metadata, memorization answers, personal hints, or backup state.
        searchExpressions: state.expressions.map(item => ({
          id: item.id,
          title: item.title,
          paragraphs: item.paragraphOrder.map(id => item.paragraphsById[id]?.sourceText).filter(Boolean)
        })),
        deleted: state.deleted.map(item => item.id),
        revision: state.revision,
        draft: state.draft ? { mode: state.draft.mode, title: state.draft.title, pastedText: state.draft.pastedText, paragraphs: state.draft.paragraphs.map(item => ({ id: item.id, sourceText: item.sourceText })), errors: [...state.draft.errors] } : null,
        expressionId: state.currentExpression?.id ?? null,
        session: state.session?.getSnapshot() ?? null,
        filter: state.filter,
        memorySession: state.memorySession ? { mode: state.memorySession.mode, index: state.memorySession.index, count: state.memorySession.queue.length, remainingSeconds: state.memorySession.remainingSeconds } : null
      };
    },
    async handleAction(action, target = { dataset: {} }) {
      const data = target?.dataset || {};
      state.message = "";
      state.messageKind = "success";
      state.messageAction = "";
      switch (action) {
        case "expression-filter":
          if (!["all", "due", "new", "learning", "mastered"].includes(data.filter)) return { ok: false, error: { code: "invalid-filter" } };
          state.filter = data.filter;
          emit();
          return { ok: true, filter: state.filter };
        case "expression-status-toggle": return setExpressionStatus(data.expressionId, data.status);
        case "expression-review-single": return startMemorySession("flashcard", { expressionId: data.expressionId });
        case "expression-review-start": return startMemorySession(data.mode || "flashcard", { expressionId: data.expressionId, dueOnly: data.dueOnly === "true" });
        case "expression-quick-session": return startMemorySession("flashcard", { quick: true, dueOnly: false });
        case "expression-memory-reveal":
          if (!state.memorySession) return { ok: false, error: { code: "no-current-review" } };
          state.memorySession.revealed = true;
          state.memorySession.clozeChecked = state.memorySession.mode === "cloze" || state.memorySession.clozeChecked;
          emit();
          return { ok: true };
        case "expression-memory-cloze-check": {
          const session = state.memorySession;
          if (!session || session.mode !== "cloze") return { ok: false, error: { code: "no-cloze-review" } };
          session.clozeCorrect = session.cloze.answers.every((answer, index) =>
            state.memoryModule.normalizeRecallAnswer(session.clozeInputs[index]) === state.memoryModule.normalizeRecallAnswer(answer));
          session.clozeChecked = true;
          emit();
          return { ok: true, correct: session.clozeCorrect };
        }
        case "expression-memory-choice": {
          const session = state.memorySession;
          const choiceId = data.expressionId;
          if (!session || session.mode !== "challenge" || session.selectedChoice || !session.challenge?.choices.some(item => item.id === choiceId)) {
            return { ok: false, error: { code: "invalid-challenge-choice" } };
          }
          session.selectedChoice = choiceId;
          if (choiceId === session.challenge.answerId) session.score += 1;
          emit();
          return { ok: true, correct: choiceId === session.challenge.answerId };
        }
        case "expression-memory-rating": return rateCurrentMemory(data.rating);
        case "expression-memory-hint-save": return saveMemoryHint();
        case "expression-speak": return speakParagraph(data.paragraphId, data.rate);
        case "expression-memory-exit":
          clearMemoryTimer();
          state.memorySession = null;
          state.screen = "library";
          await loadLists();
          emit();
          return { ok: true };
        case "expression-new": return openEditor();
        case "expression-parse-paste": return parsePaste();
        case "expression-add-paragraph": {
          const draft = state.draft;
          const library = state.library;
          const generation = state.identityGeneration;
          if (!draft || !library || state.editorSaving) return { ok: false, error: { code: "editor-unavailable" } };
          const { model } = await dependencies();
          if (generation !== state.identityGeneration || library !== state.library || draft !== state.draft) {
            return { ok: false, error: { code: "identity-changed" } };
          }
          const timestamp = nowValue(model);
          draft.paragraphs.push({ id: model.createId(), sourceText: "", contentRevision: 1, createdAt: timestamp, updatedAt: timestamp, schemaVersion: 1, original: null });
          draft.errors = [];
          emit();
          return { ok: true };
        }
        case "expression-paragraph-remove":
          state.draft.paragraphs = state.draft.paragraphs.filter(item => item.id !== data.paragraphId);
          emit();
          return { ok: true };
        case "expression-paragraph-up": case "expression-paragraph-down": {
          const index = state.draft.paragraphs.findIndex(item => item.id === data.paragraphId);
          const offset = action === "expression-paragraph-up" ? -1 : 1;
          const destination = index + offset;
          if (index < 0 || destination < 0 || destination >= state.draft.paragraphs.length) return { ok: false, error: { code: "invalid-paragraph-order" } };
          [state.draft.paragraphs[index], state.draft.paragraphs[destination]] = [state.draft.paragraphs[destination], state.draft.paragraphs[index]];
          emit();
          return { ok: true };
        }
        case "expression-cancel-edit":
          state.draft = null;
          state.screen = state.currentExpression ? "details" : "library";
          emit();
          return { ok: true };
        case "expression-open": {
          const loaded = await loadExpression(data.expressionId);
          if (loaded.ok) { state.screen = "details"; emit(); }
          return loaded;
        }
        case "expression-edit": return openEditor(data.expressionId || state.currentExpression?.id);
        case "expression-back-to-library":
          state.currentExpression = null;
          state.currentExpressionRevision = 0;
          state.memoryHintDraft = "";
          state.session = null;
          state.screen = "library";
          emit();
          return { ok: true };
        case "expression-delete": return deleteExpression(data.expressionId || state.currentExpression?.id);
        case "expression-restore": return restoreExpression(data.expressionId);
        case "expression-duplicate": return duplicateExpression(data.expressionId || state.currentExpression?.id);
        case "expression-begin-memorize":
          if (!state.currentExpression && data.expressionId) {
            const loaded = await loadExpression(data.expressionId);
            if (!loaded.ok) return loaded;
          }
          if (!state.currentExpression) return { ok: false, error: { code: "not-found" } };
          state.screen = "modes";
          emit();
          return { ok: true };
        case "expression-back-to-details":
          state.screen = "details";
          emit();
          return { ok: true };
        case "expression-mode-paragraph": return startSession("paragraph");
        case "expression-mode-whole": return startSession("whole");
        case "expression-select-paragraph": {
          const result = state.session.selectParagraph(data.paragraphId);
          emit();
          return result;
        }
        case "expression-next-paragraph": case "expression-prev-paragraph": {
          const result = state.session.navigateParagraph(action === "expression-next-paragraph" ? 1 : -1);
          emit();
          return result;
        }
        case "expression-hint": {
          const hint = state.session.requestHint(data.paragraphId || state.session.getSnapshot().selectedParagraphId);
          emit();
          return hint;
        }
        case "expression-new-attempt":
          state.session.startAttempt();
          state.pendingProgressIds.clear();
          state.progressError = "";
          emit();
          return { ok: true };
        case "expression-back-to-modes":
          state.session = null;
          state.pendingProgressIds.clear();
          state.progressError = "";
          state.screen = "modes";
          emit();
          return { ok: true };
        case "expression-retry": return initialize();
        case "expression-retry-progress": return persistPendingProgress([...state.pendingProgressIds]);
        case "expression-refresh-conflict": {
          const confirm = options.confirm || globalThis.confirm;
          if (state.session) {
            if (typeof confirm !== "function" || !confirm("سيؤدي تحديث التعبير إلى إنهاء المحاولة الحالية غير المحفوظة. هل تريد المتابعة؟")) {
              state.message = "أبقينا محاولتك الحالية دون تغيير. لن تُفقد إجابتك.";
              state.messageKind = "error";
              state.messageAction = "expression-refresh-conflict";
              emit();
              return { ok: false, cancelled: true };
            }
          }

          const library = state.library;
          const generation = state.identityGeneration;
          const draft = state.draft;
          const reviewExpression = state.memorySession?.queue?.[state.memorySession.index];
          const id = draft?.mode === "edit" ? draft.expressionId : reviewExpression?.id || state.currentExpression?.id;
          if (!library) return { ok: false, error: { code: "identity-pending" } };
          if (!id) {
            const refreshed = await initialize();
            if (generation !== state.identityGeneration || library !== state.library) return { ok: false, error: { code: "identity-changed" } };
            return refreshed;
          }

          const loaded = await library.get(id);
          if (generation !== state.identityGeneration || library !== state.library) return { ok: false, error: { code: "identity-changed" } };
          if (!loaded.ok) {
            state.message = errorMessage(loaded, "تعذر جلب أحدث نسخة.");
            state.messageKind = "error";
            emit();
            return loaded;
          }
          if (!loaded.expression) return { ok: false, error: { code: "not-found" } };

          state.currentExpression = loaded.expression;
          state.currentExpressionRevision = loaded.revision;
          state.revision = loaded.revision;
          state.progressError = "";
          state.pendingProgressIds = new Set();

          if (draft?.mode === "edit" && state.draft === draft) {
            // Keep the learner's unsaved title and paragraph text. The next
            // save reconciles those edits against this freshly loaded baseline.
            draft.originalExpression = loaded.expression;
            draft.conflictPending = true;
            state.screen = "editor";
            state.message = "احتفظنا بتعديلاتك المحلية وجلبنا النسخة الأحدث. راجع المسودة؛ سيُطلب تأكيد قبل تطبيقها فوق النسخة الجديدة.";
            state.messageKind = "success";
            state.messageAction = "";
          } else if (state.memorySession && reviewExpression?.id === id) {
            state.memorySession.queue[state.memorySession.index] = loaded.expression;
            state.screen = "memory-session";
            state.message = "تم تحديث التعبير الجاري مراجعته. أعد تقييمه للمتابعة.";
            state.messageKind = "success";
            state.messageAction = "";
          } else {
            state.session = null;
            state.screen = "details";
            state.message = "تم تحديث التعبير إلى أحدث نسخة.";
            state.messageKind = "success";
            state.messageAction = "";
          }
          emit();
          return { ok: true, expression: loaded.expression, revision: loaded.revision, draftPreserved: Boolean(draft?.mode === "edit") };
        }
        case "expression-export-backup": return exportBackup();
        case "expression-import-backup": state.container?.querySelector?.('[data-expression-input="backup-file"]')?.click(); return { ok: true };
        default: return { ok: false, error: { code: "unknown-action" } };
      }
    },
    handleInput(event) {
      const target = event?.target;
      const type = target?.dataset?.expressionInput;
      if (type === "pasted-text" && state.draft) { state.draft.pastedText = target.value; state.draft.pasteDirty = true; }
      else if (type === "title" && state.draft) state.draft.title = target.value;
      else if (type === "personal-hint") state.memoryHintDraft = target.value;
      else if (type === "cloze-answer" && state.memorySession?.mode === "cloze") {
        const index = Number(target.dataset.index);
        if (Number.isSafeInteger(index) && index >= 0 && index < state.memorySession.cloze.answers.length) {
          state.memorySession.clozeInputs[index] = target.value;
          state.memorySession.clozeChecked = false;
          state.memorySession.clozeCorrect = false;
        }
      }
      else if (type === "paragraph" && state.draft) {
        const paragraph = state.draft.paragraphs.find(item => item.id === target.dataset.paragraphId);
        if (paragraph) paragraph.sourceText = target.value;
      } else if (type === "answer" || type === "whole-answer") {
        const result = state.session?.updateAnswer(target.value);
        if (!result) return null;
        if (result.pendingCompletions.length) void persistPendingProgress(result.pendingCompletions);
        currentSessionFeedback(result.snapshot);
        return result;
      }
      return null;
    },
    async handleSubmit(event) {
      if (event?.target?.id !== "expression-create-form" && event?.target?.id !== "expression-edit-form") return { ok: false, error: { code: "unknown-form" } };
      event.preventDefault?.();
      if (!state.library || !state.draft || state.screen !== "editor") {
        return { ok: false, error: { code: "editor-unavailable" } };
      }
      if (submitInFlight && submitInFlightContext?.draft === state.draft &&
          submitInFlightContext.library === state.library &&
          submitInFlightContext.generation === state.identityGeneration) {
        return submitInFlight;
      }

      const context = {
        library: state.library,
        generation: state.identityGeneration,
        draft: state.draft,
        currentExpressionRevision: state.currentExpressionRevision
      };
      state.editorSaving = true;
      emit();

      let pending;
      pending = (async () => {
        try {
          return await saveEditor(event, context);
        } catch (cause) {
          if (context.generation === state.identityGeneration &&
              context.library === state.library &&
              context.draft === state.draft) {
            state.message = errorMessage({ error: { code: "save-failed" } }, cause?.message || "تعذر حفظ التعبير. بقيت بياناتك في المحرر.");
            state.messageKind = "error";
            emit();
          }
          return { ok: false, error: { code: "save-failed" } };
        } finally {
          if (context.generation === state.identityGeneration &&
              context.library === state.library &&
              context.draft === state.draft) {
            state.editorSaving = false;
            emit();
          }
          if (submitInFlight === pending) {
            submitInFlight = null;
            submitInFlightContext = null;
          }
        }
      })();
      submitInFlight = pending;
      submitInFlightContext = context;
      return pending;
    },
    async handleChange(event) {
      if (event?.target?.dataset?.expressionInput !== "backup-file") return null;
      const result = await importBackupFile(event.target.files?.[0]);
      event.target.value = "";
      return result;
    }
  };
  return api;
}

const api = { createExpressionUI, escapeHTML, renderWordFeedback, renderLibraryMarkup };
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof globalThis !== "undefined") globalThis.MilaExpressionUI = api;
