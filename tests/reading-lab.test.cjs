"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

const modulePromise = import("../static/reading-lab.mjs");

test("Hebrew normalisation ignores vowel marks, cantillation, and maqaf", async () => {
  const { normalizeHebrew } = await modulePromise;
  assert.equal(normalizeHebrew("שָׁלוֹם־עָלֶיךָ"), "שלוםעליך");
  assert.equal(normalizeHebrew("שָׁלוֹם"), normalizeHebrew("שלום"));
});

test("analysis ranks unknown vocabulary and preserves the sentence context", async () => {
  const { analyzeHebrewText } = await modulePromise;
  const result = analyzeHebrewText(
    "המחקר מציג תוצאות חשובות. המחקר דורש בדיקה נוספת.",
    [{ id: "known", he: "בדיקה", ar: "فحص" }]
  );
  assert.equal(result.ok, true);
  assert.equal(result.totalTokens, 8);
  assert.equal(result.knownCount, 1);
  assert.equal(result.known[0].he, "בדיקה");
  assert.equal(result.candidates[0].he, "המחקר");
  assert.equal(result.candidates[0].count, 2);
  assert.match(result.candidates[0].contexts[0], /המחקר/);
});

test("common Hebrew stop words are excluded and exact known words are matched", async () => {
  const { analyzeHebrewText } = await modulePromise;
  const result = analyzeHebrewText("הוא אמר כי המחקר חשוב וגם תוצאות ברורות.", [
    { id: "w1", he: "מחקר", ar: "بحث" },
    { id: "w2", he: "תוצאות", ar: "نتائج" }
  ]);
  assert.equal(result.knownCount, 1);
  assert.equal(result.known[0].he, "תוצאות");
  assert.ok(!result.candidates.some(item => ["הוא", "כי", "וגם"].includes(item.he)));
});

test("analysis rejects empty, non-Hebrew, and oversized input", async () => {
  const { analyzeHebrewText, MAX_TEXT_CHARS } = await modulePromise;
  assert.equal(analyzeHebrewText("   ").error, "empty_text");
  assert.equal(analyzeHebrewText("English only").error, "no_hebrew_text");
  assert.equal(analyzeHebrewText("א".repeat(MAX_TEXT_CHARS + 1)).error, "text_too_long");
});

test("candidate output is bounded and duplicate occurrences do not duplicate words", async () => {
  const { analyzeHebrewText, MAX_CANDIDATES } = await modulePromise;
  const text = Array.from({ length: 100 }, (_, i) => "מילה" + "אבגדהוזחטיכלמנסעפצקרשת"[i % 22]).join(" ");
  const result = analyzeHebrewText(text);
  assert.ok(result.candidates.length <= MAX_CANDIDATES);
  assert.equal(result.uniqueTokens, result.candidates.length);
});

function makeRoot() {
  const listeners = {};
  const nodes = new Map();
  return {
    listeners, nodes,
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    querySelector(selector) { return nodes.get(selector) || null; },
    innerHTML: ""
  };
}

test("UI requires translations, imports selected words once, and can launch practice", async () => {
  const { createReadingLabUI } = await modulePromise;
  const root = makeRoot();
  const imported = [];
  let practiced = null;
  const toasts = [];
  const ui = createReadingLabUI({
    root,
    getWords: () => [],
    onImport: words => { imported.push(...words); return { ok: true, added: words.length, ids: ["id-1"], wordIds: [{ he: words[0].he, id: "id-1" }] }; },
    onPractice: ids => { practiced = ids; return true; },
    onToast: (message, kind) => toasts.push({ message, kind })
  });
  ui.handleInput({ dataset: { readingText: "" }, value: "המחקר חשוב והמחקר מורכב." });
  const analyzed = ui.handleAction("reading-lab-analyze");
  assert.equal(analyzed.ok, true);
  assert.match(root.innerHTML, /המחקר/);
  assert.match(root.innerHTML, /data-action="smart-ai-explain-context"/);
  assert.match(root.innerHTML, /data-context-sentence="המחקר חשוב והמחקר מורכב/);
  ui.handleChange({ dataset: { readingSelect: "המחקר" }, checked: true });
  assert.equal(ui.handleAction("reading-lab-import").error, "missing_meanings");
  assert.equal(imported.length, 0);
  ui.handleInput({ dataset: { readingMeaning: "המחקר" }, value: "البحث" });
  const saved = ui.handleAction("reading-lab-import");
  assert.equal(saved.ok, true);
  assert.equal(imported.length, 1);
  assert.equal(imported[0].context.includes("המחקר"), true);
  assert.equal(ui.handleAction("reading-lab-practice"), true);
  assert.deepEqual(practiced, ["id-1"]);
  assert.equal(toasts.length, 1);
});

test("partial imports never assign another word's returned ID by array position", async () => {
  const { createReadingLabUI } = await modulePromise;
  const root = makeRoot();
  let practiced = null;
  const ui = createReadingLabUI({
    root,
    getWords: () => [],
    onImport: words => ({
      ok: true, added: 1, ids: ["id-b"],
      wordIds: [{ he: "קוואזימטריצה", id: "id-b" }]
    }),
    onPractice: ids => { practiced = ids; return true; }
  });
  ui.handleInput({ dataset: { readingText: "" }, value: "אינטרפרטביליות. קוואזימטריצה." });
  ui.handleAction("reading-lab-analyze");
  for (const word of ["אינטרפרטביליות", "קוואזימטריצה"]) {
    ui.handleChange({ dataset: { readingSelect: word }, checked: true });
    ui.handleInput({ dataset: { readingMeaning: word }, value: "معنى اختباري" });
  }
  assert.equal(ui.handleAction("reading-lab-import").ok, true);
  ui.handleAction("reading-lab-practice");
  assert.deepEqual(practiced, ["id-b"]);
  assert.deepEqual(ui.getSnapshot().imported, ["קוואזימטריצה"]);
});

test("editing the source invalidates stale results before any import can happen", async () => {
  const { createReadingLabUI } = await modulePromise;
  const root = makeRoot();
  let replacedWith = null;
  const ownerDocument = {
    createElement(tagName) {
      return {
        tagName,
        className: "",
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        textContent: ""
      };
    }
  };
  root.nodes.set(".reading-lab-results", {
    ownerDocument,
    replaceWith(node) { replacedWith = node; }
  });

  const ui = createReadingLabUI({ root, getWords: () => [] });
  ui.handleInput({ dataset: { readingText: "" }, value: "המחקר המקורי חשוב." });
  assert.equal(ui.handleAction("reading-lab-analyze").ok, true);
  ui.handleInput({ dataset: { readingText: "" }, value: "המחקר המקורי חשוב." });
  assert.equal(ui.getSnapshot().analysis.ok, true, "unchanged text must keep its analysis");

  ui.handleChange({ dataset: { readingSelect: "המחקר" }, checked: true });
  ui.handleInput({ dataset: { readingMeaning: "המחקר" }, value: "البحث" });
  assert.deepEqual(ui.getSnapshot().selected, ["המחקר"]);

  ui.handleInput({ dataset: { readingText: "" }, value: "نص عبري مختلف: תוצאות אחרות." });
  assert.equal(ui.getSnapshot().analysis, null);
  assert.deepEqual(ui.getSnapshot().selected, []);
  assert.deepEqual(ui.getSnapshot().imported, []);
  assert.equal(ui.handleAction("reading-lab-import").error, "nothing_selected");
  assert.equal(replacedWith?.className, "reading-lab-stale");
  assert.equal(replacedWith?.attributes?.role, "status");
  assert.match(replacedWith?.textContent || "", /أعد تحليل النص/);
});

test("UI escapes pasted text and never renders it as markup", async () => {
  const { createReadingLabUI } = await modulePromise;
  const root = makeRoot();
  const ui = createReadingLabUI({ root, getWords: () => [] });
  ui.handleInput({ dataset: { readingText: "" }, value: "שלום <script>alert(1)</script> מחקר" });
  ui.handleAction("reading-lab-analyze");
  assert.equal(root.innerHTML.includes("<script>"), false);
  assert.ok(root.innerHTML.includes("&lt;script&gt;"));
});


test("reading lab exposes an explicit AI quiz action and sends only after user activation", async () => {
  const { createReadingLabUI } = await modulePromise;
  const root = makeRoot();
  let sentText = null;
  const ui = createReadingLabUI({ root, getWords: () => [], onAI: text => { sentText = text; return { ok: true }; } });
  const source = "המחקר מצא כי פעילות גופנית משפרת את איכות החיים.";
  ui.handleInput({ dataset: { readingText: "" }, value: source });
  ui.handleAction("reading-lab-analyze");
  assert.match(root.innerHTML, /أنشئ أسئلة فهم من النص/);
  assert.equal(sentText, null, "the passage must not be sent automatically during local analysis");
  assert.equal(ui.handleAction("reading-lab-ai-quiz").ok, true);
  assert.equal(sentText, source);
});
