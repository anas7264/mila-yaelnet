/**
 * Contextual Hebrew reading lab.
 *
 * Turns a pasted Hebrew passage into a bounded, local vocabulary analysis.
 * Matching is exact after removing Hebrew vowel/cantillation marks; this is
 * intentionally not a Hebrew morphological analyser and never invents roots.
 * The source passage stays in memory only and is never persisted or uploaded.
 */
const MAX_TEXT_CHARS = 10000;
const MAX_CANDIDATES = 80;
const MAX_IMPORT = 30;
const HEBREW_TOKEN = /[\u05D0-\u05EA][\u05D0-\u05EA\u0591-\u05C7]*/gu;
const STOP_WORDS = new Set((
  "את של על עם זה זו הוא היא הם הן אני אתה אתי אנחנו אתם אתן אשר כי אם או גם לא כן כל בין מן אל עד כאשר כבר עוד רק יותר פחות כך שם כאן היה היתה היו להיות יש אין ישנו ישנה וגם אבל לכן אולם אשר כדי כמו כגון אותו אותה אותם אותן אלו אלה זאת זאתו מי מה איך למה מתי איפה כמה כלום שום בלי תוך לפני אחרי תחת מעל אצל עבור נגד בזמן בזמן־ זהו זוהי"
).split(/\s+/u));

const record = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const normalizeHebrew = value => String(value ?? "").normalize("NFD")
  .replace(/[\u0591-\u05C7]/gu, "").normalize("NFC").toLocaleLowerCase("he")
  .replace(/[\u05F3\u05F4־]/gu, "").trim();
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/gu, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));
const escapeAttr = escapeHTML;

function analyzeHebrewText(input, words = []) {
  const text = typeof input === "string" ? input.trim() : "";
  if (!text) return { ok: false, error: "empty_text" };
  if (text.length > MAX_TEXT_CHARS) return { ok: false, error: "text_too_long", maxChars: MAX_TEXT_CHARS };
  if (!/[\u05D0-\u05EA]/u.test(text)) return { ok: false, error: "no_hebrew_text" };

  const existing = new Map();
  for (const word of Array.isArray(words) ? words : []) {
    const key = normalizeHebrew(word?.he);
    if (key && !existing.has(key) && typeof word.id === "string") existing.set(key, word);
  }

  const sentenceRanges = Array.from(text.matchAll(/[^.!?׃\n]+/gu), match => ({
    start: match.index,
    end: match.index + match[0].length,
    text: match[0].trim()
  })).filter(item => item.text);
  const stats = new Map();
  let totalTokens = 0;
  let sentenceIndex = 0;
  for (const match of text.matchAll(HEBREW_TOKEN)) {
    while (sentenceIndex < sentenceRanges.length && match.index >= sentenceRanges[sentenceIndex].end) sentenceIndex++;
    const display = match[0].normalize("NFC");
    const key = normalizeHebrew(display);
    if (!key || key.length < 2 || STOP_WORDS.has(key)) continue;
    totalTokens += 1;
    let item = stats.get(key);
    if (!item) {
      item = { he: display, key, count: 0, contexts: [] };
      stats.set(key, item);
    }
    item.count += 1;
    if (item.contexts.length < 2) {
      const sentence = sentenceRanges[sentenceIndex]?.text || "";
      if (sentence && !item.contexts.includes(sentence)) item.contexts.push(sentence.slice(0, 220));
    }
  }

  const known = [];
  const candidates = [];
  for (const item of stats.values()) {
    const match = existing.get(item.key);
    if (match) {
      known.push({
        he: item.he, ar: String(match.ar || ""), id: match.id,
        count: item.count, contexts: item.contexts
      });
    } else {
      candidates.push({
        he: item.he, count: item.count, contexts: item.contexts
      });
    }
  }
  const rank = (a, b) => b.count - a.count || b.he.length - a.he.length || a.he.localeCompare(b.he, "he");
  known.sort(rank);
  candidates.sort(rank);
  return {
    ok: true,
    totalTokens,
    uniqueTokens: stats.size,
    knownCount: known.length,
    unknownCount: candidates.length,
    known: known.slice(0, 30),
    candidates: candidates.slice(0, MAX_CANDIDATES),
    truncated: candidates.length > MAX_CANDIDATES
  };
}

function createReadingLabUI(options = {}) {
  const root = options.root || (typeof document !== "undefined" ? document : null);
  const getWords = typeof options.getWords === "function" ? options.getWords : () => [];
  const onImport = typeof options.onImport === "function" ? options.onImport : () => ({ ok: false });
  const onPractice = typeof options.onPractice === "function" ? options.onPractice : () => false;
  const onAI = typeof options.onAI === "function" ? options.onAI : () => false;
  const onToast = typeof options.onToast === "function" ? options.onToast : () => {};
  const state = {
    text: "",
    analysis: null,
    selected: new Set(),
    meanings: Object.create(null),
    imported: new Map(),
    status: ""
  };

  function renderCandidates() {
    const candidates = state.analysis?.candidates || [];
    if (!candidates.length) {
      return '<p class="reading-lab-empty">لم نعثر على كلمات جديدة بعد استبعاد الكلمات الشائعة ومطابقة مكتبتك.</p>';
    }
    return candidates.map(item => {
      const imported = state.imported.has(item.he);
      const checked = state.selected.has(item.he);
      const context = item.contexts[0] || "لم يتوفر سياق واضح.";
      return '<article class="reading-lab-word' + (imported ? ' is-imported' : '') + '">' +
        '<label class="reading-lab-word-select"><input type="checkbox" data-reading-select="' + escapeAttr(item.he) + '"' +
        (checked ? " checked" : "") + (imported ? " disabled" : "") + '><span class="reading-lab-hebrew" lang="he" dir="rtl">' +
        escapeHTML(item.he) + '</span><small>تكررت ' + item.count + ' مرة</small></label>' +
        '<p class="reading-lab-context" dir="auto">' + escapeHTML(context) + '</p>' +
        (context.includes(item.he) ? '<button type="button" class="reading-lab-ai-explain" data-action="smart-ai-explain-context" data-word-hebrew="' +
          escapeAttr(item.he) + '" data-context-sentence="' + escapeAttr(context) + '">اشرح معنى الكلمة في هذا السياق ✦</button>' : '') +
        (imported ? '<span class="reading-lab-imported">أضيفت إلى مكتبتك</span>' :
          '<label class="reading-lab-meaning">المعنى العربي' +
          '<input class="control" maxlength="240" data-reading-meaning="' + escapeAttr(item.he) +
          '" value="' + escapeAttr(state.meanings[item.he] || "") + '" placeholder="اكتب المعنى الأدق في هذا السياق"></label>') +
        '</article>';
    }).join("");
  }

  function renderKnown() {
    const known = state.analysis?.known || [];
    if (!known.length) return '<p class="reading-lab-muted">لا توجد كلمات من النص تطابق مكتبتك الحالية.</p>';
    return '<div class="reading-lab-known-list">' + known.slice(0, 12).map(item =>
      '<span><strong lang="he" dir="rtl">' + escapeHTML(item.he) + '</strong><small>' +
      escapeHTML(item.ar) + ' · ' + item.count + '×</small></span>'
    ).join("") + '</div>';
  }

  function renderTo(target = root) {
    if (!target) return;
    const analysis = state.analysis;
    const selectedCount = state.selected.size;
    const importedIds = Array.from(state.imported.keys());
    target.innerHTML =
      '<section class="reading-lab" dir="rtl">' +
      '<header class="reading-lab-hero"><div><span class="eyebrow">CONTEXTUAL READING ENGINE</span>' +
      '<h1>مختبر النصوص</h1><p>حوّل نصًا عبريًا حقيقيًا إلى مفردات شخصية قابلة للمراجعة، مع الاحتفاظ بالجملة التي ظهرت فيها كل كلمة.</p></div>' +
      '<div class="reading-lab-hero-mark" aria-hidden="true">א↔ع</div></header>' +
      '<section class="reading-lab-input panel-card"><div class="panel-heading"><div><h2>1. أدخل النص العبري</h2>' +
      '<p>مقال، فقرة من كتاب، أو نص تدريبي. التحليل محلي ولا يرفع النص الكامل. عند استيراد كلمة، يُحفظ سياق جملتها ضمن مكتبتك وقد تتم مزامنته مع حسابك عبر مزامنة Mila المعتادة.</p></div><span class="badge badge-neutral">تحليل محلي</span></div>' +
      '<textarea class="control reading-lab-source" data-reading-text maxlength="' + MAX_TEXT_CHARS +
      '" placeholder="الصق هنا فقرة باللغة العبرية…" dir="rtl">' + escapeHTML(state.text) + '</textarea>' +
      '<div class="reading-lab-input-footer"><small>' + state.text.length + ' / ' + MAX_TEXT_CHARS + ' حرف</small>' +
      '<button type="button" class="button button-primary" data-action="reading-lab-analyze">حلّل النص ←</button></div></section>' +
      (analysis ? (
        '<section class="reading-lab-results"><div class="reading-lab-stats">' +
        '<article><strong>' + analysis.totalTokens + '</strong><small>ظهور مفردات</small></article>' +
        '<article><strong>' + analysis.uniqueTokens + '</strong><small>مفردة فريدة</small></article>' +
        '<article><strong>' + analysis.knownCount + '</strong><small>مطابقة للمكتبة</small></article>' +
        '<article><strong>' + analysis.unknownCount + '</strong><small>مفردة جديدة</small></article></div>' +
        '<section class="panel-card"><div class="panel-heading"><div><h2>2. الكلمات التي تعرفها المنصة</h2>' +
        '<p>مطابقة حرفية بعد إزالة التشكيل العبري، وليست تحليلًا للجذور.</p></div></div>' + renderKnown() + '</section>' +
        '<section class="panel-card"><div class="panel-heading"><div><h2>3. ابنِ قاموس النص الشخصي</h2>' +
        '<p>اختر الكلمات المهمة، ثم اكتب معناها الدقيق في سياق الجملة. يمكنك أيضًا إنشاء أسئلة فهم؛ عند الضغط على الزر سيُرسل النص الكامل إلى Google Gemini، ولا يحدث ذلك تلقائيًا.</p></div><span class="badge badge-gold">' +
        selectedCount + ' محددة</span></div>' +
        (analysis.truncated ? '<p class="reading-lab-notice">عُرضت أكثر ' + MAX_CANDIDATES + ' مفردة تكرارًا؛ يمكنك تقسيم النص الطويل إلى مقاطع لتحليل أدق.</p>' : '') +
        '<div class="reading-lab-candidates">' + renderCandidates() + '</div>' +
        '<div class="reading-lab-actions"><button type="button" class="button button-primary" data-action="reading-lab-import"' +
        (selectedCount ? "" : " disabled") + '>أضف المحدد إلى مكتبتي (' + selectedCount + ')</button>' +
        (state.text.length <= 3000 ? '<button type="button" class="button button-secondary" data-action="reading-lab-ai-quiz">أنشئ أسئلة فهم من النص ✦</button>' :
          '<p class="reading-lab-muted">لإنشاء أسئلة فهم بالذكاء الاصطناعي، قسّم النص إلى مقاطع لا تتجاوز 3000 حرف.</p>') +
        (importedIds.length ? '<button type="button" class="button button-secondary" data-action="reading-lab-practice">اختبر الكلمات المضافة (' + importedIds.length + ')</button>' : '') +
        '<button type="button" class="button button-quiet" data-action="reading-lab-clear">مسح المختبر</button></div>' +
        (state.status ? '<p class="reading-lab-status" role="status">' + escapeHTML(state.status) + '</p>' : '') +
        '</section></section>'
      ) : '<section class="reading-lab-how panel-card"><h2>كيف يعمل؟</h2><ol><li>الصق نصًا عبريًا لا يتجاوز 10,000 حرف.</li><li>نستخرج الكلمات ونرتبها حسب تكرارها.</li><li>نقارنها بمكتبتك ونُظهر سياق كل كلمة جديدة.</li><li>اختر ما يستحق الحفظ ثم اختبر نفسك به.</li></ol></section>') +
      '<p class="reading-lab-footnote">حدود التحليل: لا نشتق الجذور ولا نزيل اللواصق العبرية؛ لذلك قد تظهر صيغة صرفية ككلمة جديدة حتى لو كانت مادتها الأساسية معروفة. راجع المعنى قبل الحفظ.</p>' +
      '</section>';
  }

  function invalidateAnalysisAfterSourceEdit() {
    state.analysis = null;
    state.selected.clear();
    state.meanings = Object.create(null);
    state.imported.clear();
    state.status = "";

    // Results belong to the exact source passage that produced them. Remove
    // them immediately without re-rendering the textarea or interrupting typing.
    const results = root?.querySelector?.(".reading-lab-results");
    if (!results) return;
    const ownerDocument = results.ownerDocument || root?.ownerDocument ||
      (typeof document !== "undefined" ? document : null);
    const notice = ownerDocument?.createElement?.("p");
    if (!notice) {
      results.remove?.();
      return;
    }
    notice.className = "reading-lab-stale";
    notice.setAttribute?.("role", "status");
    notice.textContent = "تغيّر النص بعد التحليل. أعد تحليل النص لتحديث الكلمات والسياقات قبل الاستيراد.";
    if (typeof results.replaceWith === "function") results.replaceWith(notice);
    else results.remove?.();
  }

  function handleInput(target) {
    if (target?.dataset?.readingText !== undefined) {
      const nextText = String(target.value || "").slice(0, MAX_TEXT_CHARS);
      if (nextText !== state.text && state.analysis) invalidateAnalysisAfterSourceEdit();
      state.text = nextText;
      const counter = target.parentElement?.querySelector?.(".reading-lab-input-footer small");
      if (counter) counter.textContent = state.text.length + " / " + MAX_TEXT_CHARS + " حرف";
      return true;
    }
    if (target?.dataset?.readingMeaning !== undefined) {
      const key = String(target.dataset.readingMeaning || "");
      state.meanings[key] = String(target.value || "").slice(0, 240);
      return true;
    }
    return false;
  }

  function handleChange(target) {
    if (target?.dataset?.readingSelect !== undefined) {
      const key = String(target.dataset.readingSelect || "");
      if (target.checked) state.selected.add(key);
      else state.selected.delete(key);
      const button = root?.querySelector?.('[data-action="reading-lab-import"]');
      if (button) {
        button.disabled = state.selected.size === 0;
        button.textContent = "أضف المحدد إلى مكتبتي (" + state.selected.size + ")";
      }
      const candidatePanel = root?.querySelector?.(".reading-lab-candidates")?.closest?.(".panel-card");
      const selectedBadge = candidatePanel?.querySelector?.(".badge");
      if (selectedBadge) selectedBadge.textContent = state.selected.size + " محددة";
      return true;
    }
    return false;
  }

  function handleAction(action) {
    if (action === "reading-lab-ai-quiz") {
      if (!state.analysis || !/[א-ת]/u.test(state.text) || state.text.length > 3000) return { ok: false, error: "invalid_reading_source" };
      return onAI(state.text);
    }
    if (action === "reading-lab-analyze") {
      const result = analyzeHebrewText(state.text, getWords());
      if (!result.ok) {
        const messages = {
          empty_text: "الصق نصًا عبريًا أولًا.",
          text_too_long: "النص أطول من الحد المسموح؛ قسّمه إلى مقاطع.",
          no_hebrew_text: "لم نعثر على أحرف عبرية في النص."
        };
        onToast(messages[result.error] || "تعذر تحليل النص.", "error");
        return result;
      }
      state.analysis = result;
      state.selected.clear();
      state.meanings = Object.create(null);
      state.imported.clear();
      state.status = "";
      renderTo();
      return { ok: true, analysis: result };
    }
    if (action === "reading-lab-import") {
      if (!state.analysis || state.selected.size === 0) return { ok: false, error: "nothing_selected" };
      const selected = state.analysis.candidates.filter(item => state.selected.has(item.he));
      const missing = selected.filter(item => !String(state.meanings[item.he] || "").trim());
      if (missing.length) {
        onToast("أضف المعنى العربي لكل كلمة محددة قبل الاستيراد: " + missing.slice(0, 3).map(item => item.he).join("، "), "error");
        return { ok: false, error: "missing_meanings", words: missing.map(item => item.he) };
      }
      if (selected.length > MAX_IMPORT) {
        onToast("يمكن إضافة 30 كلمة كحد أقصى في العملية الواحدة.", "error");
        return { ok: false, error: "import_limit" };
      }
      const payload = selected.map(item => ({
        he: item.he,
        ar: String(state.meanings[item.he]).trim(),
        context: item.contexts[0] || ""
      }));
      const result = onImport(payload);
      if (!result || result.ok !== true) {
        onToast(result?.error || "تعذر حفظ الكلمات. لم يتغير تقدمك.", "error");
        return { ok: false, error: "import_failed" };
      }
      const returnedWordIds = new Map((Array.isArray(result.wordIds) ? result.wordIds : [])
        .filter(item => item && typeof item.he === "string" && typeof item.id === "string")
        .map(item => [item.he, item.id]));
      const hasWordIdMap = Array.isArray(result.wordIds);
      const fallbackIds = Array.isArray(result.ids) ? result.ids : [];
      selected.forEach((item, index) => {
        const id = hasWordIdMap ? returnedWordIds.get(item.he) : fallbackIds[index];
        if (typeof id === "string" && id) state.imported.set(item.he, id);
        state.selected.delete(item.he);
      });
      state.status = "أُضيفت " + (Number(result.added) || selected.length) + " كلمة إلى مكتبتك، وحُفظ سياقها.";
      renderTo();
      return { ok: true, ids: Array.isArray(result.ids) ? result.ids : [] };
    }
    if (action === "reading-lab-practice") {
      const ids = Array.from(state.imported.values()).filter(id => typeof id === "string" && id);
      if (!ids.length) return { ok: false, error: "no_imported_words" };
      return onPractice(ids);
    }
    if (action === "reading-lab-clear") {
      state.text = "";
      state.analysis = null;
      state.selected.clear();
      state.meanings = Object.create(null);
      state.imported.clear();
      state.status = "";
      renderTo();
      return { ok: true };
    }
    return false;
  }

  if (root?.addEventListener) {
    root.addEventListener("input", event => handleInput(event.target));
    root.addEventListener("change", event => handleChange(event.target));
  }

  return { renderTo, handleInput, handleChange, handleAction, getSnapshot: () => ({
    textLength: state.text.length,
    analysis: state.analysis,
    selected: Array.from(state.selected),
    imported: Array.from(state.imported.keys())
  }) };
}

export { MAX_TEXT_CHARS, MAX_CANDIDATES, MAX_IMPORT, normalizeHebrew, analyzeHebrewText, createReadingLabUI };
