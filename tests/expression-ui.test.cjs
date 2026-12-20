"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createExpressionStorage } = require("../static/expression-storage.js");
const { createExpressionLibrary } = require("../static/expression-library.js");
const { createExpressionUI, renderWordFeedback } = require("../static/expression-ui.js");

const ROOT = path.join(__dirname, "..");
const NOW = "2026-12-10T12:00:00.000Z";
const EXPRESSION_ID = "55000000-0000-4000-8000-000000000001";
const PARAGRAPH_IDS = [
  "55000000-0000-4000-8000-000000000002",
  "55000000-0000-4000-8000-000000000003",
  "55000000-0000-4000-8000-000000000004",
  "55000000-0000-4000-8000-000000000005",
  "55000000-0000-4000-8000-000000000006"
];

class MemoryStorage {
  constructor() { this.values = new Map(); }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(key, String(value)); }
}

function idSequence() {
  let index = 0;
  return () => PARAGRAPH_IDS[index++];
}

function makeLibrary({ storage: rawStorage = new MemoryStorage(), scope = "guest" } = {}) {
  const storage = createExpressionStorage({ storage: rawStorage, scope, now: () => NOW });
  return createExpressionLibrary({ storage, now: () => NOW });
}

async function waitForCondition(check) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  throw new Error("Expected asynchronous local progress persistence did not finish.");
}

function fakeContainer(paragraphIds = []) {
  const feedback = { innerHTML: "" };
  const feedbackPanels = paragraphIds.map(id => ({ dataset: { expressionFeedback: id }, innerHTML: "" }));
  const paragraphCounts = paragraphIds.map(id => ({ dataset: { expressionCount: id }, textContent: "0/0 صحيحة" }));
  const progress = { textContent: "" };
  const countdown = { textContent: "60" };
  const hintButtons = paragraphIds.map(id => ({
    dataset: { paragraphId: id },
    textContent: "",
    disabled: false
  }));
  let markup = "";
  let renderCount = 0;
  const container = {
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = String(value); renderCount += 1; },
    get renderCount() { return renderCount; },
    querySelector(selector) {
      if (selector === "[data-expression-feedback]") return feedbackPanels[0] || feedback;
      if (selector === "[data-expression-progress]") return progress;
      if (selector === "[data-expression-countdown]") return countdown;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "[data-expression-feedback]") return feedbackPanels;
      if (selector === "[data-expression-count]") return paragraphCounts;
      if (selector === '[data-action="expression-hint"]') return hintButtons;
      return [];
    },
    feedback,
    feedbackPanels,
    paragraphCounts,
    hintButtons,
    progress,
    countdown
  };
  return container;
}

async function buildExpression(texts, title = "Template") {
  const [{ createExpression }, { parsePastedText }] = await Promise.all([
    import("../static/expression-model.mjs"),
    import("../static/expression-parser.mjs")
  ]);
  const parsed = parsePastedText(texts.join("\n"), { createId: idSequence(), now: NOW });
  assert.equal(parsed.ok, true);
  return createExpression({ id: EXPRESSION_ID, title, paragraphs: parsed.paragraphs, now: NOW });
}

test("library refresh uses one consistent snapshot instead of racing separate list reads", async () => {
  const base = makeLibrary();
  const first = await buildExpression(["פתיחה ראשונה"], "First");
  const secondBase = await buildExpression(["פתיחה שנייה"], "Second");
  const second = { ...secondBase, id: "55000000-0000-4000-8000-000000000099" };
  assert.equal((await base.create(first)).ok, true);

  let splitListCalls = 0;
  const racingLibrary = {
    initialize: () => base.initialize(),
    getState: () => base.getState(),
    list: async () => {
      splitListCalls += 1;
      const stale = await base.list();
      await base.create(second);
      return stale;
    },
    listDeleted: () => base.listDeleted()
  };
  const ui = createExpressionUI({ library: racingLibrary, now: () => NOW });
  assert.equal((await ui.initialize()).ok, true);

  assert.equal(splitListCalls, 0, "the UI must not combine two independently timed reads");
  assert.deepEqual(ui.getSnapshot().expressions, [first.id]);
  assert.equal(ui.getSnapshot().revision, 1);
});

test("incorrect feedback renders user words without leaking target text", async () => {
  const { compareParagraph, tokenize } = await import("../static/expression-engine.mjs");
  const comparison = compareParagraph("SECRET_TARGET שלום", "wrong שלום");
  const html = renderWordFeedback(comparison, {}, tokenize("wrong שלום"));
  assert.match(html, /wrong/);
  assert.doesNotMatch(html, /SECRET_TARGET/);
  assert.match(html, /is-incorrect/);
  assert.match(html, /is-correct/);
  const injected = renderWordFeedback(compareParagraph("PRIVATE answer", "<img src=x onerror=alert(1)>"), {}, tokenize("<img src=x onerror=alert(1)>"));
  assert.doesNotMatch(injected, /<img\s+src=x/);
  assert.match(injected, /&lt;img/);
});

test("pasted text preview labels paragraphs and preserves source safely in RTL UI", async () => {
  const library = makeLibrary();
  const container = fakeContainer();
  const ui = createExpressionUI({ library, now: () => NOW, onRender() {} });
  await ui.initialize();
  ui.renderTo(container);
  ui.beginCreate();
  ui.handleInput({ target: { dataset: { expressionInput: "pasted-text" }, value: "  مقدمة  \r\nمتن\nخاتمة!" } });
  const parsed = await ui.handleAction("expression-parse-paste");
  assert.equal(parsed.ok, true);
  ui.renderTo(container);
  assert.match(container.innerHTML, /مقدمة/);
  assert.match(container.innerHTML, /الفقرة 1/);
  assert.match(container.innerHTML, /خاتمة/);
  assert.match(container.innerHTML, /dir="rtl"/);
  assert.match(container.innerHTML, /dir="auto"/);
  assert.match(container.innerHTML, /<textarea[^>]*>  مقدمة  <\/textarea>/);
});

test("create, edit, reorder, duplicate, and delete UI actions use library operations", async () => {
  const library = makeLibrary();
  const container = fakeContainer();
  const ui = createExpressionUI({ library, now: () => NOW, confirm: () => true, onRender() {} });
  await ui.initialize();
  ui.renderTo(container);
  ui.beginCreate();
  ui.handleInput({ target: { dataset: { expressionInput: "pasted-text" }, value: "Intro\nBody\nConclusion" } });
  assert.equal((await ui.handleAction("expression-parse-paste")).ok, true);
  const middleId = ui.getSnapshot().draft.paragraphs[1].id;
  await ui.handleAction("expression-paragraph-up", { dataset: { paragraphId: middleId } });
  ui.handleInput({ target: { dataset: { expressionInput: "paragraph", paragraphId: middleId }, value: "Body edited" } });
  ui.handleInput({ target: { dataset: { expressionInput: "title" }, value: "New expression" } });
  const saved = await ui.handleSubmit({
    target: { id: "expression-create-form", elements: { title: { value: "New expression" } } },
    preventDefault() {}
  });
  assert.equal(saved.ok, true);
  const created = saved.expression;
  assert.equal(created.title, "New expression");
  assert.equal(created.paragraphsById[middleId].sourceText, "Body edited");

  const duplicate = await ui.handleAction("expression-duplicate", { dataset: { expressionId: created.id } });
  assert.equal(duplicate.ok, true);
  assert.notEqual(duplicate.expression.id, created.id);
  assert.equal(duplicate.expression.paragraphOrder.some(id => created.paragraphsById[id]), false);

  const deleted = await ui.handleAction("expression-delete", { dataset: { expressionId: created.id } });
  assert.equal(deleted.ok, true);
  assert.equal((await library.listDeleted()).expressions.length, 1);
});

test("repeated submit events share one in-flight expression save", async () => {
  const library = makeLibrary();
  const ui = createExpressionUI({ library, now: () => NOW });
  await ui.initialize();
  await ui.beginCreate();
  ui.handleInput({
    target: { dataset: { expressionInput: "pasted-text" }, value: "مقدمة\nمتن\nخاتمة" }
  });
  assert.equal((await ui.handleAction("expression-parse-paste")).ok, true);

  const makeEvent = () => ({
    target: {
      id: "expression-create-form",
      elements: { title: { value: "Saved once" } }
    },
    preventDefault() {}
  });
  const [first, second] = await Promise.all([
    ui.handleSubmit(makeEvent()),
    ui.handleSubmit(makeEvent())
  ]);

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.expression.id, first.expression.id);
  const listed = await library.list();
  assert.equal(listed.expressions.length, 1);
  assert.equal(listed.expressions[0].title, "Saved once");
});

test("an in-flight save cannot replace the UI after switching account scope", async () => {
  const originalLibrary = makeLibrary({ scope: "guest" });
  const nextLibrary = makeLibrary({ scope: "account:user-next" });
  let markCreateStarted;
  let releaseCreate;
  const createStarted = new Promise(resolve => { markCreateStarted = resolve; });
  const holdCreate = new Promise(resolve => { releaseCreate = resolve; });
  const delayedLibrary = {
    initialize: () => originalLibrary.initialize(),
    getState: () => originalLibrary.getState(),
    create: async expression => {
      const saved = await originalLibrary.create(expression);
      markCreateStarted();
      await holdCreate;
      return saved;
    }
  };

  const ui = createExpressionUI({ library: delayedLibrary, now: () => NOW });
  const container = fakeContainer();
  await ui.initialize();
  ui.renderTo(container);
  await ui.beginCreate();
  ui.handleInput({
    target: { dataset: { expressionInput: "pasted-text" }, value: "مقدمة\nمتن\nخاتمة" }
  });
  assert.equal((await ui.handleAction("expression-parse-paste")).ok, true);

  const pendingSave = ui.handleSubmit({
    target: {
      id: "expression-create-form",
      elements: { title: { value: "Guest-only expression" } }
    },
    preventDefault() {}
  });
  await createStarted;

  assert.equal((await ui.setLibrary(nextLibrary, "محفوظ محليًا · مساحة حساب أخرى")).ok, true);
  releaseCreate();
  const completed = await pendingSave;

  assert.equal(completed.ok, true);
  assert.equal((await originalLibrary.list()).expressions.length, 1);
  assert.equal((await nextLibrary.list()).expressions.length, 0);
  assert.equal(ui.getSnapshot().scopeLabel, "محفوظ محليًا · مساحة حساب أخرى");
  assert.deepEqual(ui.getSnapshot().expressions, []);
  assert.equal(ui.getSnapshot().screen, "library");
  assert.equal(ui.getSnapshot().draft, null);
});

test("a pending save for an old draft cannot replace a newer editor result", async () => {
  const base = makeLibrary();
  let createCalls = 0;
  let markFirstStarted;
  let releaseFirst;
  const firstStarted = new Promise(resolve => { markFirstStarted = resolve; });
  const holdFirst = new Promise(resolve => { releaseFirst = resolve; });
  const delayedLibrary = {
    initialize: () => base.initialize(),
    getState: () => base.getState(),
    create: async expression => {
      const saved = await base.create(expression);
      createCalls += 1;
      if (createCalls === 1) {
        markFirstStarted();
        await holdFirst;
      }
      return saved;
    }
  };

  const ui = createExpressionUI({ library: delayedLibrary, now: () => NOW });
  await ui.initialize();
  ui.renderTo(fakeContainer());
  const prepareDraft = async title => {
    await ui.beginCreate();
    ui.handleInput({
      target: { dataset: { expressionInput: "pasted-text" }, value: `مقدمة ${title}\nمتن ${title}\nخاتمة ${title}` }
    });
    assert.equal((await ui.handleAction("expression-parse-paste")).ok, true);
  };

  await prepareDraft("أول");
  const firstPending = ui.handleSubmit({
    target: { id: "expression-create-form", elements: { title: { value: "First draft" } } },
    preventDefault() {}
  });
  await firstStarted;

  await prepareDraft("ثان");
  const secondSaved = await ui.handleSubmit({
    target: { id: "expression-create-form", elements: { title: { value: "Second draft" } } },
    preventDefault() {}
  });
  assert.equal(secondSaved.ok, true);
  const activeExpressionId = secondSaved.expression.id;
  assert.equal(ui.getSnapshot().expressionId, activeExpressionId);

  releaseFirst();
  const firstSaved = await firstPending;
  assert.equal(firstSaved.ok, true);
  assert.equal(ui.getSnapshot().expressionId, activeExpressionId);
  assert.equal((await base.list()).expressions.length, 2);
});

test("both memorization choices exist and active mode UI never includes target source", async () => {
  const library = makeLibrary();
  const expression = await buildExpression(["PRIVATE_INTRO hello", "PRIVATE_BODY words", "PRIVATE_END finish"]);
  await library.create(expression);
  const container = fakeContainer();
  const ui = createExpressionUI({ library, onRender() {} });
  await ui.initialize();
  ui.renderTo(container);
  await ui.handleAction("expression-open", { dataset: { expressionId: expression.id } });
  await ui.handleAction("expression-begin-memorize", { dataset: { expressionId: expression.id } });
  ui.renderTo(container);
  assert.equal((container.innerHTML.match(/data-action="expression-mode-(?:paragraph|whole)"/g) || []).length, 2);

  await ui.handleAction("expression-mode-paragraph");
  ui.renderTo(container);
  assert.doesNotMatch(container.innerHTML, /PRIVATE_INTRO|PRIVATE_BODY|PRIVATE_END/);
  const hinted = await ui.handleAction("expression-hint", { dataset: { paragraphId: expression.paragraphOrder[0] } });
  assert.equal(hinted.available, true);
  assert.equal(ui.getSnapshot().session.answer, "");
  ui.renderTo(container);
  assert.match(container.innerHTML, /<small class="mila-expression-hint">PRIVATEINTRO<\/small>/);
  assert.doesNotMatch(container.innerHTML, /PRIVATE_BODY|PRIVATE_END/);
  const result = ui.handleInput({ target: { dataset: { expressionInput: "answer" }, value: "wrong hello" } });
  assert.equal(result.comparison.results[0].status, "incorrect");
  assert.doesNotMatch(container.feedback.innerHTML, /PRIVATE_INTRO/);
  assert.match(container.feedback.innerHTML, /wrong/);

  await ui.handleAction("expression-mode-whole");
  ui.renderTo(container);
  assert.doesNotMatch(container.innerHTML, /PRIVATE_INTRO|PRIVATE_BODY|PRIVATE_END/);
});

test("whole-expression paragraph counts update live with their independent word results", async () => {
  const library = makeLibrary();
  const expression = await buildExpression(["Intro one", "Body two", "Conclusion three"]);
  await library.create(expression);
  const container = fakeContainer(expression.paragraphOrder);
  const ui = createExpressionUI({ library, onRender() {} });
  await ui.initialize();
  ui.renderTo(container);
  await ui.handleAction("expression-open", { dataset: { expressionId: expression.id } });
  await ui.handleAction("expression-begin-memorize");
  await ui.handleAction("expression-mode-whole");

  const result = ui.handleInput({
    target: {
      dataset: { expressionInput: "whole-answer" },
      value: "Intro wrong\nBody two\nConclusion three"
    }
  });

  assert.equal(result.comparison.paragraphResults[expression.paragraphOrder[0]].results[0].status, "correct");
  assert.equal(result.comparison.paragraphResults[expression.paragraphOrder[0]].results[1].status, "incorrect");
  assert.equal(container.paragraphCounts[0].textContent, "1/2 صحيحة");
  assert.equal(container.paragraphCounts[1].textContent, "اكتملت");
  assert.equal(container.paragraphCounts[2].textContent, "اكتملت");
  assert.equal(result.comparison.complete, false);
});

test("editing and reordering keep unchanged paragraph progress and reset only changed content", async () => {
  const library = makeLibrary();
  const expression = await buildExpression(["Introduction text", "Middle text", "Conclusion text"]);
  const created = await library.create(expression);
  const initial = await library.get(expression.id);
  const ids = initial.expression.paragraphOrder;
  const completed = await library.completeParagraphs(expression.id, [ids[0], ids[1]], { expectedRevision: initial.revision });
  assert.equal(completed.ok, true);

  const ui = createExpressionUI({ library, now: () => NOW, onRender() {} });
  await ui.initialize();
  await ui.handleAction("expression-edit", { dataset: { expressionId: expression.id } });
  await ui.handleAction("expression-paragraph-up", { dataset: { paragraphId: ids[1] } });
  ui.handleInput({ target: { dataset: { expressionInput: "paragraph", paragraphId: ids[0] }, value: "Introduction revised" } });
  const saved = await ui.handleSubmit({
    target: { id: "expression-edit-form", elements: { title: { value: "Template" } } },
    preventDefault() {}
  });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.expression.paragraphOrder, [ids[1], ids[0], ids[2]]);
  assert.equal(saved.expression.paragraphsById[ids[0]].contentRevision, expression.paragraphsById[ids[0]].contentRevision + 1);
  assert.notEqual(saved.expression.progressByParagraphId[ids[0]].status, "memorized");
  assert.equal(saved.expression.progressByParagraphId[ids[1]].status, "memorized");
  assert.equal(saved.expression.progressByParagraphId[ids[2]].status, "not_memorized");
  assert.equal(created.ok, true);
});

test("a completed paragraph survives a local reload while typing attempts stay in memory", async () => {
  const rawStorage = new MemoryStorage();
  const library = makeLibrary({ storage: rawStorage, scope: "guest" });
  const expression = await buildExpression(["שלום עולם"]);
  await library.create(expression);
  const ui = createExpressionUI({ library, onRender() {} });
  const container = fakeContainer();
  await ui.initialize();
  ui.renderTo(container);
  await ui.handleAction("expression-open", { dataset: { expressionId: expression.id } });
  await ui.handleAction("expression-begin-memorize");
  await ui.handleAction("expression-mode-paragraph");
  const typed = ui.handleInput({ target: { dataset: { expressionInput: "answer" }, value: "שלום עולם" } });
  assert.equal(typed.comparison.complete, true);
  assert.doesNotMatch(JSON.stringify(await library.getState()), /"answer"|"hintsByParagraph"/);
  const saved = await waitForCondition(async () => {
    const current = await library.get(expression.id);
    return current.expression.progressByParagraphId[expression.paragraphOrder[0]].status === "memorized" ? current : null;
  });

  const reloadedLibrary = makeLibrary({ storage: rawStorage, scope: "guest" });
  await reloadedLibrary.initialize();
  const reloaded = await reloadedLibrary.get(expression.id);
  assert.equal(reloaded.revision, saved.revision);
  assert.equal(reloaded.expression.progressByParagraphId[expression.paragraphOrder[0]].status, "memorized");
});

test("guest and account libraries remain isolated in the user-facing UI", async () => {
  const rawStorage = new MemoryStorage();
  const guestLibrary = makeLibrary({ storage: rawStorage, scope: "guest" });
  const accountLibrary = makeLibrary({ storage: rawStorage, scope: "account:user-123" });
  const guestExpression = await buildExpression(["Guest-only source"], "Guest private template");
  await guestLibrary.create(guestExpression);

  const ui = createExpressionUI({ library: guestLibrary, onRender() {} });
  const container = fakeContainer();
  await ui.initialize();
  ui.renderTo(container);
  assert.match(container.innerHTML, /Guest private template/);
  const switching = ui.setLibrary(accountLibrary, "محفوظ محليًا · مساحة الحساب");
  assert.doesNotMatch(container.innerHTML, /Guest private template|Guest-only source/);
  await switching;
  assert.doesNotMatch(container.innerHTML, /Guest private template|Guest-only source/);
  assert.equal((await accountLibrary.list()).expressions.length, 0);
  assert.equal((await guestLibrary.list()).expressions.length, 1);
  const { createSnapshot } = await import("../sync-core.mjs");
  const localEntries = [...rawStorage.values.entries()];
  assert.deepEqual(createSnapshot(localEntries).entries, []);
});

test("UI exports and imports only a validated expression backup", async () => {
  const sourceLibrary = makeLibrary();
  const expression = await buildExpression(["Backup introduction", "Backup conclusion"], "Backup template");
  await sourceLibrary.create(expression);
  let download = null;
  const sourceUI = createExpressionUI({
    library: sourceLibrary,
    now: () => NOW,
    download: (content, fileName) => { download = { content, fileName }; },
    onRender() {}
  });
  await sourceUI.initialize();
  const exported = await sourceUI.handleAction("expression-export-backup");
  assert.equal(exported.ok, true);
  assert.equal(download.fileName, "mila-expression-backup.json");
  assert.equal(JSON.parse(download.content).schemaVersion, 1);

  const destinationLibrary = makeLibrary();
  const destinationUI = createExpressionUI({ library: destinationLibrary, now: () => NOW, onRender() {} });
  await destinationUI.initialize();
  const restore = await destinationUI.handleChange({
    target: {
      dataset: { expressionInput: "backup-file" },
      files: [{ size: download.content.length, text: async () => download.content }],
      value: "selected.json"
    }
  });
  assert.equal(restore.ok, true);
  assert.equal((await destinationLibrary.get(expression.id)).expression.title, "Backup template");
});

test("revision conflicts remain visible and refresh reads the newer expression", async () => {
  const rawStorage = new MemoryStorage();
  const library = makeLibrary({ storage: rawStorage, scope: "guest" });
  const otherLibrary = makeLibrary({ storage: rawStorage, scope: "guest" });
  const expression = await buildExpression(["First paragraph", "Last paragraph"], "Original title");
  await library.create(expression);
  let confirmReapply = false;
  const ui = createExpressionUI({ library, confirm: () => confirmReapply, onRender() {} });
  const container = fakeContainer();
  await ui.initialize();
  ui.renderTo(container);
  await ui.handleAction("expression-edit", { dataset: { expressionId: expression.id } });
  const external = await otherLibrary.list();
  assert.equal((await otherLibrary.update(expression.id, { title: "Updated elsewhere" }, { expectedRevision: external.revision })).ok, true);

  const staleSave = await ui.handleSubmit({
    target: { id: "expression-edit-form", elements: { title: { value: "Stale edit" } } },
    preventDefault() {}
  });
  assert.equal(staleSave.ok, false);
  assert.equal(staleSave.error.code, "revision-conflict");
  assert.match(container.innerHTML, /تغيّرت المكتبة في مكان آخر/);
  const refreshedUI = await ui.handleAction("expression-refresh-conflict");
  assert.equal(refreshedUI.ok, true);
  assert.equal(refreshedUI.draftPreserved, true);
  assert.equal(ui.getSnapshot().screen, "editor");
  assert.equal(ui.getSnapshot().draft.title, "Stale edit");
  const refreshed = await library.get(expression.id);
  assert.equal(refreshed.expression.title, "Updated elsewhere");

  const blockedReapply = await ui.handleSubmit({
    target: { id: "expression-edit-form", elements: { title: { value: "Stale edit" } } },
    preventDefault() {}
  });
  assert.equal(blockedReapply.cancelled, true);
  assert.equal(ui.getSnapshot().draft.title, "Stale edit");
  assert.equal((await library.get(expression.id)).expression.title, "Updated elsewhere");

  confirmReapply = true;
  const savedAfterRefresh = await ui.handleSubmit({
    target: { id: "expression-edit-form", elements: { title: { value: "Stale edit" } } },
    preventDefault() {}
  });
  assert.equal(savedAfterRefresh.ok, true);
  assert.equal((await library.get(expression.id)).expression.title, "Stale edit");
});

test("refreshing a memorization session fails closed when confirmation is unavailable", async () => {
  const library = makeLibrary();
  const expression = await buildExpression(["مقدمة المحاولة", "فقرة المحتوى", "خاتمة المحاولة"]);
  assert.equal((await library.create(expression)).ok, true);
  const ui = createExpressionUI({ library, now: () => NOW });
  await ui.initialize();
  await ui.handleAction("expression-open", { dataset: { expressionId: expression.id } });
  await ui.handleAction("expression-begin-memorize", { dataset: { expressionId: expression.id } });
  assert.equal((await ui.handleAction("expression-mode-paragraph")).ok, true);
  const before = ui.getSnapshot();

  const refresh = await ui.handleAction("expression-refresh-conflict");
  const after = ui.getSnapshot();

  assert.equal(refresh.cancelled, true);
  assert.equal(after.screen, "session");
  assert.equal(after.session.selectedParagraphId, before.session.selectedParagraphId);
  assert.equal(after.session.answer, before.session.answer);
  assert.match(after.message, /دون تغيير/);
});

test("hint controls stop at available words in both memorisation modes", async () => {
  for (const mode of ["paragraph", "whole"]) {
    const library = makeLibrary();
    const expression = await buildExpression(["א ב ג ד", "ה ו"], `Short hints ${mode}`);
    await library.create(expression);
    const container = fakeContainer(expression.paragraphOrder);
    const ui = createExpressionUI({ library, onRender() {} });
    await ui.initialize();
    ui.renderTo(container);
    await ui.handleAction("expression-open", { dataset: { expressionId: expression.id } });
    await ui.handleAction("expression-begin-memorize");
    await ui.handleAction(mode === "paragraph" ? "expression-mode-paragraph" : "expression-mode-whole");
    ui.renderTo(container);

    for (let paragraphIndex = 0; paragraphIndex < expression.paragraphOrder.length; paragraphIndex += 1) {
      if (mode === "paragraph" && paragraphIndex > 0) {
        await ui.handleAction("expression-next-paragraph");
        ui.renderTo(container);
      }
      const paragraphId = expression.paragraphOrder[paragraphIndex];
      const expectedLimit = paragraphIndex === 0 ? 4 : 2;
      for (let used = 0; used < expectedLimit; used += 1) {
        const hint = await ui.handleAction("expression-hint", { dataset: { paragraphId } });
        assert.equal(hint.available, true, `${mode}: hint ${used + 1} should reveal a target word`);
        ui.renderTo(container);
      }
      const buttonMarkup = `data-action="expression-hint" data-paragraph-id="${paragraphId}" disabled`;
      assert.ok(container.innerHTML.includes(buttonMarkup), `${mode}: exhausted paragraph control must be disabled`);
      const counterLabel = mode === "paragraph" ? "تلميح (0 متبقٍ)" : "تلميح لهذه الفقرة (0 متبقٍ)";
      assert.ok(container.innerHTML.includes(counterLabel), `${mode}: the remaining counter must reach zero`);
      const exhausted = await ui.handleAction("expression-hint", { dataset: { paragraphId } });
      assert.equal(exhausted.available, false);
      assert.equal(exhausted.state.used, expectedLimit);
    }
  }
});
test("UI source is wired into delegated navigation, scoped auth identity, and responsive RTL styles", () => {
  const index = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(ROOT, "static/app.js"), "utf8");
  const auth = fs.readFileSync(path.join(ROOT, "sync.js"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "static/style.css"), "utf8");
  const worker = fs.readFileSync(path.join(ROOT, "static/sw.js"), "utf8");
  assert.match(index, /data-view="expressions"/);
  assert.match(app, /import\("\/static\/expression-session\.js\?v=1"\)/);
  assert.match(app, /import\("\/static\/expression-ui\.js\?v=11"\)/);
  assert.doesNotMatch(index, /import\("\/static\/expression-ui\.js/);
  assert.match(app, /expressionUI\.renderTo/);
  assert.match(app, /expressionUI\.handleAction/);
  assert.match(auth, /mila:auth-scope-change/);
  assert.match(css, /\.mila-expression-library/);
  assert.match(css, /direction:rtl/);
  assert.match(css, /@media\(max-width:680px\)/);
  assert.match(worker, /expression-ui\.js\?v=11/);
});

test("expression memory filters, personal hints, flashcards, and cloze reviews persist ratings", async () => {
  const library = makeLibrary();
  const expression = await buildExpression(["חשוב להציג את העמדה בצורה ברורה", "יש לבחון את הנושא מכמה جوانب"]);
  assert.equal((await library.create(expression)).ok, true);
  const ui = createExpressionUI({ library, now: () => NOW });
  assert.equal((await ui.setLibrary(library)).ok, true);
  await ui.handleAction("expression-open", { dataset: { expressionId: expression.id } });
  ui.handleInput({ target: { dataset: { expressionInput: "personal-hint" }, value: "أستخدمه عند عرض رأيي في موضوع" } });
  assert.equal((await ui.handleAction("expression-memory-hint-save")).ok, true);

  assert.equal((await ui.handleAction("expression-status-toggle", { dataset: { expressionId: expression.id, status: "learning" } })).ok, true);
  assert.equal((await library.get(expression.id)).expression.memory.status, "learning");
  assert.equal((await ui.handleAction("expression-filter", { dataset: { filter: "learning" } })).ok, true);
  assert.equal(ui.getSnapshot().filter, "learning");

  const container = fakeContainer();
  ui.renderTo(container);
  assert.equal((await ui.handleAction("expression-review-start", { dataset: { mode: "flashcard", expressionId: expression.id, dueOnly: "false" } })).ok, true);
  assert.match(container.innerHTML, /اقلب البطاقة واكشف الإجابة/);
  await ui.handleAction("expression-memory-reveal");
  assert.match(container.innerHTML, /חשוב להציג/);
  assert.equal((await ui.handleAction("expression-memory-rating", { dataset: { rating: "good" } })).ok, true);
  assert.equal((await library.get(expression.id)).expression.memory.repetitions, 1);
  await ui.handleAction("expression-memory-exit");

  assert.equal((await ui.handleAction("expression-review-start", { dataset: { mode: "cloze", expressionId: expression.id, dueOnly: "false" } })).ok, true);
  assert.match(container.innerHTML, /＿＿＿＿/);
  const memory = await import("../static/expression-memory.mjs");
  const cloze = memory.createCloze(expression.paragraphOrder.map(id => expression.paragraphsById[id].sourceText).join("\n"), 3);
  ui.handleInput({ target: { dataset: { expressionInput: "cloze-answer", index: "0" }, value: "wrong" } });
  const failed = await ui.handleAction("expression-memory-cloze-check");
  assert.equal(failed.correct, false);
  cloze.answers.forEach((answer, index) => ui.handleInput({ target: { dataset: { expressionInput: "cloze-answer", index: String(index) }, value: answer } }));
  const checked = await ui.handleAction("expression-memory-cloze-check");
  assert.equal(checked.correct, true);
  assert.match(container.innerHTML, /إجابات صحيحة/);
  await ui.handleAction("expression-memory-reveal");
  assert.match(container.innerHTML, /الكلمات المخفية/);
  assert.equal((await ui.handleAction("expression-memory-rating", { dataset: { rating: "hard" } })).ok, true);
  assert.equal((await library.get(expression.id)).expression.memory.lapses, 1);
  await ui.handleAction("expression-memory-exit");
});

test("timed scenario challenge uses personal hints and records a rating without losing the queue", async () => {
  const library = makeLibrary();
  const first = await buildExpression(["חשוב לבחון את הנושא"], "First");
  const second = { ...first, id: "55000000-0000-4000-8000-000000000099", title: "Second" };
  await library.create(first);
  let current = await library.get(first.id);
  await library.updateMemory(first.id, { personalHint: "عندما أريد تقديم رأي مدروس" }, { expectedRevision: current.revision });
  await library.create(second);
  current = await library.get(second.id);
  await library.updateMemory(second.id, { personalHint: "عندما أريد عرض سبب ونتيجة" }, { expectedRevision: current.revision });

  const ui = createExpressionUI({ library, now: () => NOW });
  await ui.setLibrary(library);
  const memory = await import("../static/expression-memory.mjs");
  const challenge = memory.selectChallenge((await library.list()).expressions, { now: NOW });
  assert.ok(challenge);
  assert.equal((await ui.handleAction("expression-review-start", { dataset: { mode: "challenge", dueOnly: "false" } })).ok, true);
  assert.equal(ui.getSnapshot().memorySession.mode, "challenge");
  const chosen = await ui.handleAction("expression-memory-choice", { dataset: { expressionId: challenge.answerId } });
  assert.equal(chosen.ok, true);
  assert.equal(chosen.correct, true);
  assert.equal((await ui.handleAction("expression-memory-rating", { dataset: { rating: "easy" } })).ok, true);
  await ui.handleAction("expression-memory-exit");
});

test("quick daily session selects no more than five expressions", async () => {
  const library = makeLibrary();
  const base = await buildExpression(["יש להציג את הטיעון בצורה ברורה"], "Quick session");
  for (let index = 0; index < 6; index += 1) {
    const expression = { ...base, id: "55000000-0000-4000-8000-" + String(index + 20).padStart(12, "0"), title: "Quick " + (index + 1) };
    assert.equal((await library.create(expression)).ok, true);
  }
  const ui = createExpressionUI({ library, now: () => NOW });
  await ui.setLibrary(library);
  const started = await ui.handleAction("expression-quick-session");
  assert.equal(started.ok, true);
  assert.equal(started.count, 5);
  assert.equal(ui.getSnapshot().memorySession.count, 5);
  await ui.handleAction("expression-memory-exit");
});


test("typing updates remaining hint counters and disabled states immediately in both memorization modes", async () => {
  const library = makeLibrary();
  const firstText = "אחד שתיים שלוש ארבע חמש שש";
  const secondText = "שבע שמונה תשע עשר אחת עשרה שתים עשרה";
  const expression = await buildExpression([firstText, secondText], "Live hint controls");
  await library.create(expression);

  const container = fakeContainer(expression.paragraphOrder);
  const ui = createExpressionUI({ library, onRender() {} });
  await ui.initialize();
  ui.renderTo(container);
  await ui.handleAction("expression-open", { dataset: { expressionId: expression.id } });
  await ui.handleAction("expression-begin-memorize");
  await ui.handleAction("expression-mode-paragraph");

  ui.handleInput({
    target: { dataset: { expressionInput: "answer" }, value: firstText }
  });
  assert.equal(container.hintButtons[0].textContent, "تلميح (0 متبقٍ)");
  assert.equal(container.hintButtons[0].disabled, true);

  await ui.handleAction("expression-back-to-modes");
  await ui.handleAction("expression-mode-whole");
  ui.handleInput({
    target: { dataset: { expressionInput: "whole-answer" }, value: firstText }
  });
  assert.equal(container.hintButtons[0].textContent, "تلميح لهذه الفقرة (0 متبقٍ)");
  assert.equal(container.hintButtons[0].disabled, true);
  assert.equal(container.hintButtons[1].textContent, "تلميح لهذه الفقرة (5 متبقٍ)");
  assert.equal(container.hintButtons[1].disabled, false);

  ui.handleInput({
    target: { dataset: { expressionInput: "whole-answer" }, value: firstText + " " + secondText }
  });
  assert.equal(container.hintButtons[0].textContent, "تلميح لهذه الفقرة (0 متبقٍ)");
  assert.equal(container.hintButtons[0].disabled, true);
  assert.equal(container.hintButtons[1].textContent, "تلميح لهذه الفقرة (0 متبقٍ)");
  assert.equal(container.hintButtons[1].disabled, true);
});


test("challenge countdown updates only the timer node and preserves choice controls until expiry", async () => {
  const library = makeLibrary();
  const base = await buildExpression(["חשוב أن نختار التعبير المناسب لهذا الموقف"], "Target");
  await library.create(base);
  const current = await library.get(base.id);
  await library.updateMemory(base.id, { personalHint: "عندما أريد تقديم رأي مدروس" }, { expectedRevision: current.revision });
  const alternative = {
    ...base,
    id: "55000000-0000-4000-8000-000000000099",
    title: "Alternative"
  };
  await library.create(alternative);

  let nowMs = 10_000;
  let timerCallback = null;
  let timerDelay = null;
  const clearedTimers = [];
  const timerHandle = { id: "challenge-clock" };
  const container = fakeContainer();
  const ui = createExpressionUI({
    library,
    now: () => NOW,
    nowMs: () => nowMs,
    setInterval(callback, delay) {
      timerCallback = callback;
      timerDelay = delay;
      return timerHandle;
    },
    clearInterval(handle) {
      clearedTimers.push(handle);
    }
  });
  await ui.setLibrary(library);
  ui.renderTo(container);

  const started = await ui.handleAction("expression-review-start", {
    dataset: { mode: "challenge", dueOnly: "false" }
  });
  assert.equal(started.ok, true);
  assert.equal(timerDelay, 1000);
  assert.equal(container.countdown.textContent, "60");
  assert.match(container.innerHTML, /data-action="expression-memory-choice"/);
  const initialRenderCount = container.renderCount;
  const initialMarkup = container.innerHTML;

  nowMs += 1_000;
  timerCallback();
  assert.equal(ui.getSnapshot().memorySession.remainingSeconds, 59);
  assert.equal(container.countdown.textContent, "59");
  assert.equal(container.renderCount, initialRenderCount, "a clock tick must not replace the challenge DOM");
  assert.equal(container.innerHTML, initialMarkup, "choice buttons must remain mounted while the clock ticks");

  nowMs += 1_000;
  timerCallback();
  assert.equal(ui.getSnapshot().memorySession.remainingSeconds, 58);
  assert.equal(container.countdown.textContent, "58");
  assert.equal(container.renderCount, initialRenderCount);

  nowMs = 70_000;
  timerCallback();
  assert.equal(ui.getSnapshot().memorySession.remainingSeconds, 0);
  assert.equal(clearedTimers.length, 1);
  assert.equal(clearedTimers[0], timerHandle);
  assert.equal(container.renderCount, initialRenderCount + 1, "only expiry may render the completed challenge state");
  assert.match(container.innerHTML, /انتهى الوقت/);
});


test("personal hint drafts never carry from one expression into a newly created record", async () => {
  const library = makeLibrary();
  const container = fakeContainer();
  const ui = createExpressionUI({ library, now: () => NOW, onRender() {} });
  await ui.initialize();
  ui.renderTo(container);

  async function createThroughEditor(title, text) {
    await ui.beginCreate();
    ui.handleInput({
      target: { dataset: { expressionInput: "pasted-text" }, value: text }
    });
    assert.equal((await ui.handleAction("expression-parse-paste")).ok, true);
    ui.handleInput({
      target: { dataset: { expressionInput: "title" }, value: title }
    });
    return ui.handleSubmit({
      target: {
        id: "expression-create-form",
        elements: { title: { value: title } }
      },
      preventDefault() {}
    });
  }

  const first = await createThroughEditor(
    "First expression",
    "פתיחה ראשונה\nפסקה אמצעית ראשונה\nסיום ראשון"
  );
  assert.equal(first.ok, true);
  const firstHint = "Hint that belongs only to the first expression.";
  ui.handleInput({
    target: { dataset: { expressionInput: "personal-hint" }, value: firstHint }
  });
  assert.equal((await ui.handleAction("expression-memory-hint-save")).ok, true);
  assert.equal(
    (await library.get(first.expression.id)).expression.memory.personalHint,
    firstHint
  );

  await ui.handleAction("expression-back-to-library");
  const second = await createThroughEditor(
    "Second expression",
    "פתיחה שנייה\nפסקה אמצעית שנייה\nסיום שני"
  );
  assert.equal(second.ok, true);
  assert.doesNotMatch(container.innerHTML, /Hint that belongs only to the first expression/);

  // Saving the new expression's empty hint must not copy the previous record's hint.
  assert.equal((await ui.handleAction("expression-memory-hint-save")).ok, true);
  const persistedSecond = await library.get(second.expression.id);
  assert.equal(persistedSecond.expression.memory?.personalHint || "", "");
  const persistedFirst = await library.get(first.expression.id);
  assert.equal(persistedFirst.expression.memory.personalHint, firstHint);
});
