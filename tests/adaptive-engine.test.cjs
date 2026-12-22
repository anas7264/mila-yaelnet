const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Engine = require("../static/adaptive-engine.js");
const Storage = require("../static/storage.js");

const words = [
  { id: "w1", he: "he-word-1", ar: "ar-word-1" },
  { id: "w2", he: "he-word-2", ar: "ar-word-2" },
  { id: "w3", he: "he-word-3", ar: "ar-word-3" },
  { id: "w4", he: "he-word-4", ar: "ar-word-4" },
  { id: "w5", he: "he-word-5", ar: "ar-word-5" },
  { id: "w6", he: "he-word-6", ar: "ar-word-6" }
];
const fixedRandom = () => 0;
function createFakeFSRS() {
  return {
    reviewCardState(previous, wordId, direction, rating, at = Date.now()) {
      if (previous && (previous.wordId !== wordId || previous.direction !== direction)) {
        throw new Error("FSRS state does not belong to this word and direction");
      }
      const time = Number(at) || Date.now();
      const prior = previous?.card || {};
      const reps = (Number(prior.reps) || 0) + 1;
      return {
        version: 1, wordId, direction,
        card: {
          cardId: wordId + "::" + direction,
          dueAt: new Date(time + (rating === "again" ? 60000 : 86400000)).toISOString(),
          lastReviewAt: new Date(time).toISOString(),
          stabilityFast: (Number(prior.stabilityFast) || 0) + 1,
          stability: (Number(prior.stability) || 0) + 1,
          difficulty: 5,
          reps,
          lapses: (Number(prior.lapses) || 0) + (rating === "again" ? 1 : 0),
          scheduledDays: rating === "again" ? 0 : reps * 3,
          state: rating === "again" ? 1 : 2,
          scheduleStatus: rating === "again" ? "learning" : "review"
        }
      };
    },
    getDueAt(progress, direction) {
      const dueAt = Date.parse(progress?.fsrs?.[direction]?.card?.dueAt);
      return Number.isFinite(dueAt) ? dueAt : 0;
    },
    isDue(progress, now = Date.now()) {
      return ["he-ar", "ar-he"].some(direction => {
        const dueAt = Date.parse(progress?.fsrs?.[direction]?.card?.dueAt);
        return Number.isFinite(dueAt) && dueAt <= Number(now);
      });
    },
    preferredDirection(progress, preferred = "he-ar", now = Date.now()) {
      const due = ["he-ar", "ar-he"].map(direction => ({
        direction, dueAt: Date.parse(progress?.fsrs?.[direction]?.card?.dueAt)
      })).filter(item => Number.isFinite(item.dueAt) && item.dueAt <= Number(now))
        .sort((a, b) => a.dueAt - b.dueAt);
      return due[0]?.direction || (preferred === "ar-he" ? "ar-he" : "he-ar");
    },
    directionForMode(mode, fallback = "he-ar") {
      if (mode === "ar-he" || mode === "typed-ar-he") return "ar-he";
      if (mode === "he-ar" || mode === "typed-he-ar") return "he-ar";
      return fallback === "ar-he" ? "ar-he" : "he-ar";
    }
  };
}

function start(direction = "he-ar", pool = words) {
  return Engine.startSession(Engine.createState(), pool, direction, fixedRandom);
}
function move(state, pool) {
  let ready = state;
  if (ready.session?.lastResult && !ready.session.lastResult.ratingSubmitted) {
    if (!ready.session.lastResult.retentionConfirmed) {
      ready = Engine.setRetentionBand(ready, null).state;
    }
    const rating = ready.session.lastResult.correct ? "good" : "again";
    ready = Engine.applySelfRating(ready, rating).state;
  }
  return Engine.advance(ready, pool, fixedRandom).state;
}

test("incorrect answer is reinserted after 2–4 intervening questions", () => {
  let state = Engine.startSession(Engine.createState(), words, "he-ar", () => 0.999999999);
  const first = Engine.currentQuestion(state, words);
  const result = Engine.submitAnswer(state, words, "إجابة خاطئة", {
    questionId: first.questionId, now: 1000, random: () => 0.999999999
  });
  assert.equal(result.accepted, true);
  assert.equal(result.correct, false);
  assert.ok(result.retryAfter >= 2 && result.retryAfter <= 4);
  assert.equal(result.retryAfter, 4);
  assert.equal(result.state.session.queue.indexOf(first.wordId, 1), 5);
  state = move(result.state, words);
  while (Engine.currentQuestion(state, words).wordId !== first.wordId) {
    const intervening = Engine.currentQuestion(state, words);
    assert.notEqual(intervening.wordId, first.wordId);
    state = Engine.submitAnswer(state, words, intervening.word.ar, { questionId: intervening.questionId, now: 1100 }).state;
    state = move(state, words);
  }
  assert.equal(Engine.currentQuestion(state, words).wordId, first.wordId);
});

test("repeated errors increase the directional priority score", () => {
  let state = start();
  const first = Engine.currentQuestion(state, words);
  state = Engine.submitAnswer(state, words, "wrong", { questionId: first.questionId, now: 1000, random: fixedRandom }).state;
  const afterFirst = Engine.getCard(state, first.wordId, "he-ar").priority;
  state = move(state, words);
  while (Engine.currentQuestion(state, words).wordId !== first.wordId) {
    const intervening = Engine.currentQuestion(state, words);
    state = Engine.submitAnswer(state, words, intervening.word.ar, { questionId: intervening.questionId, now: 1500 }).state;
    state = move(state, words);
  }
  const retry = Engine.currentQuestion(state, words);
  assert.equal(retry.wordId, first.wordId);
  state = Engine.submitAnswer(state, words, "wrong again", { questionId: retry.questionId, now: 2000, random: fixedRandom }).state;
  const afterSecond = Engine.getCard(state, first.wordId, "he-ar").priority;
  assert.ok(afterSecond > afterFirst);
});

test("correct answers wait for FSRS self-rating before lowering adaptive priority", () => {
  const pool = [words[0]];
  let state = Engine.createState();
  state.progress.w1 = { heToAr: { priority: 7 }, arToHe: {} };
  state = Engine.startSession(state, pool, "he-ar", fixedRandom);
  const q = Engine.currentQuestion(state, pool);
  const result = Engine.submitAnswer(state, pool, "ar-word-1", { questionId: q.questionId, now: 1000, random: fixedRandom });
  assert.equal(result.correct, true);
  assert.equal(result.state.session.queue.length, 1);
  assert.equal(Engine.getCard(result.state, "w1", "he-ar").priority, 7);
  const reported = Engine.setRetentionBand(result.state, null);
  const rated = Engine.applySelfRating(reported.state, "good");
  assert.equal(rated.accepted, true);
  assert.equal(Engine.getCard(rated.state, "w1", "he-ar").priority, 6);
});

test("Hebrew-to-Arabic and Arabic-to-Hebrew histories are independent", () => {
  const pool = [words[0]];
  let state = Engine.startSession(Engine.createState(), pool, "he-ar", fixedRandom);
  const q1 = Engine.currentQuestion(state, pool);
  state = Engine.submitAnswer(state, pool, "wrong", { questionId: q1.questionId, now: 1000, random: fixedRandom }).state;
  state = Engine.startSession(state, pool, "ar-he", fixedRandom);
  assert.equal(Engine.getCard(state, "w1", "he-ar").incorrect, 1);
  assert.equal(Engine.getCard(state, "w1", "ar-he").incorrect, 0);
  const q2 = Engine.currentQuestion(state, pool);
  const result = Engine.submitAnswer(state, pool, "he-word-1", { questionId: q2.questionId, now: 2000 });
  assert.equal(result.correct, true);
  assert.equal(Engine.getCard(result.state, "w1", "ar-he").correct, 1);
  assert.equal(Engine.getCard(result.state, "w1", "he-ar").incorrect, 1);
});

test("duplicate or stale submissions cannot update progress twice", () => {
  let state = start();
  const q = Engine.currentQuestion(state, words);
  const first = Engine.submitAnswer(state, words, "wrong", { questionId: q.questionId, now: 1000, random: fixedRandom });
  const second = Engine.submitAnswer(first.state, words, "wrong", { questionId: q.questionId, now: 1001, random: fixedRandom });
  assert.equal(first.accepted, true);
  assert.equal(second.accepted, false);
  assert.equal(Engine.getCard(second.state, q.wordId, "he-ar").attempts, 1);
});

test("serialized state restores the exact interrupted queue and current question", () => {
  let state = start();
  const q = Engine.currentQuestion(state, words);
  state = Engine.submitAnswer(state, words, "wrong", { questionId: q.questionId, now: 1000, random: fixedRandom }).state;
  state = move(state, words);
  const restored = Engine.normalizeState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(restored.session.queue, state.session.queue);
  assert.equal(Engine.currentQuestion(restored, words).wordId, Engine.currentQuestion(state, words).wordId);
  assert.equal(restored.session.cursor, state.session.cursor);
});

test("a completed queue starts another continuous cycle without a fixed question cap", () => {
  const pool = [words[0], words[1]];
  let state = Engine.startSession(Engine.createState(), pool, "he-ar", fixedRandom);
  for (let i = 0; i < 2; i += 1) {
    const q = Engine.currentQuestion(state, pool);
    state = Engine.submitAnswer(state, pool, q.word.ar, { questionId: q.questionId, now: 1000 + i }).state;
    state = move(state, pool);
  }
  assert.equal(state.session.cycle, 2);
  assert.equal(state.session.queue.length, pool.length);
  assert.equal(Engine.currentQuestion(state, pool).position, 1);
});

test("Arabic aliases and Unicode diacritics are normalized conservatively", () => {
  assert.equal(Engine.gradeAnswer({ he: "he-word-1", ar: "a\u064e1 / a2" }, "he-ar", "a1"), true);
  assert.equal(Engine.gradeAnswer({ he: "he-word-1", ar: "a\u064e1 / a2" }, "he-ar", "a2"), true);
  assert.equal(Engine.gradeAnswer({ he: "he-word-1", ar: "a1" }, "he-ar", "a3"), false);
});

test("consistently remembered words are skipped in short-term cycles", () => {
  const pool = [words[0], words[1]];
  let state = Engine.createState();
  state.progress.w1 = { heToAr: { consecutiveCorrect: 4 }, arToHe: {} };
  state = Engine.startSession(state, pool, "he-ar", fixedRandom);
  while (state.session.cycle === 1) {
    const q = Engine.currentQuestion(state, pool);
    state = Engine.submitAnswer(state, pool, q.word.ar, { questionId: q.questionId, now: 3000 }).state;
    state = move(state, pool);
  }
  assert.deepEqual(state.session.queue, ["w2"]);
  assert.equal(Engine.getCard(state, "w1", "he-ar").cooldownCycles, 0); // The one-cycle cooldown was consumed when the next cycle was built.
});

test("short-term retries are bounded and defer when there is not enough spacing left", () => {
  const pool = [...words, { id: "w7", he: "he-word-7", ar: "ar-word-7" }, { id: "w8", he: "he-word-8", ar: "ar-word-8" },
    { id: "w9", he: "he-word-9", ar: "ar-word-9" }, { id: "w10", he: "he-word-10", ar: "ar-word-10" }];
  const random = () => 0.999999999;
  let state = Engine.startSession(Engine.createState(), pool, "he-ar", random);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const q = Engine.currentQuestion(state, pool);
    assert.equal(q.wordId, "w1");
    state = Engine.submitAnswer(state, pool, "wrong", { questionId: q.questionId, now: 5000 + attempt, random }).state;
    if (attempt < 2) {
      state = move(state, pool);
      while (Engine.currentQuestion(state, pool).wordId !== "w1") {
        const other = Engine.currentQuestion(state, pool);
        state = Engine.submitAnswer(state, pool, other.word.ar, { questionId: other.questionId, now: 6000 + attempt }).state;
        state = move(state, pool);
      }
    }
  }
  assert.equal(state.session.retryCounts.w1, 2);
  assert.equal(state.session.queue.slice(state.session.cursor + 1).filter(id => id === "w1").length, 0);
});


test("matching wrong-then-correct answers use distinct idempotency events", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  assert.match(app, /recordAnswer\(id, true, id, null, createAnswerEventId\(session\.id, idx, id \+ ":matching-correct"\), \{ deferFSRS: true \}\)/);
  assert.match(app, /recordAnswer\(leftId, false, id, null, createAnswerEventId\(session\.id, idx, leftId \+ ":matching-wrong"\)\)/);
});

test("adaptive session persists start time and a deduplicatable answer history", () => {
  let state = Engine.startSession(Engine.createState(), [words[0]], "he-ar", fixedRandom);
  const startedAt = state.session.startedAt;
  const q = Engine.currentQuestion(state, [words[0]]);
  const result = Engine.submitAnswer(state, [words[0]], "ar-word-1", { questionId: q.questionId, now: 123456 });
  assert.equal(result.accepted, true);
  assert.equal(result.state.session.startedAt, startedAt);
  assert.deepEqual(result.state.session.results, [{
    questionId: q.questionId, wordId: "w1", correct: true, at: 123456, direction: "he-ar", retentionBand: null
  }]);
  const restored = Engine.normalizeState(JSON.parse(JSON.stringify(result.state)));
  assert.deepEqual(restored.session.results, result.state.session.results);
});

test("main storage preserves adaptive idempotency keys and long session totals", () => {
  const raw = Storage.createDefaultState();
  raw.adaptiveEventIds = { "answer:q-1": 100, "session:s-1": 200 };
  raw.sessions = [{
    id: "adaptive-s-1", title: "التدريب التكيفي", startedAt: 1, finishedAt: 2,
    total: 850, correct: 700, incorrect: 150, accuracy: 82,
    wrongWordIds: ["academic-001"], settings: { mode: "adaptive-he-ar", source: "adaptive" }
  }];
  raw.lastSessionSummary = raw.sessions[0];
  const clean = Storage.sanitizeState(raw);
  assert.equal(clean.adaptiveEventIds["answer:q-1"], 100);
  assert.equal(clean.adaptiveEventIds["session:s-1"], 200);
  assert.equal(clean.sessions[0].total, 850);
  assert.equal(clean.sessions[0].incorrect, 150);
  assert.equal(clean.lastSessionSummary.id, "adaptive-s-1");
});


test("the official catalogue loads and adaptive bridge rejects unknown word IDs", () => {
  const files = [
    "static/catalog.js", "static/word-index.js", "static/quiz-engine.js", "static/storage.js",
    "static/expanded-vocabulary.js", "static/academic-stage-data.js", "static/stage-vocabulary.js"
  ];
  const values = new Map();
  const storage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, value); },
    removeItem(key) { values.delete(key); }
  };
  const document = {
    getElementById() { return null; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener() {}
  };
  const context = {
    document, localStorage: storage, console,
    navigator: {}, crypto: { randomUUID: () => "reset-empty-catalog-test" },
    addEventListener() {}, scrollTo() {}, setTimeout, clearTimeout
  };
  context.YaelCatalog = require("../static/catalog.js");
  context.window = context;
  context.MilaFSRS = createFakeFSRS();
  vm.createContext(context);
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  assert.equal(context.YaelCatalog.officialWords().length, 1400);
  assert.equal(context.YaelCatalog.stages.length, 18);
  assert.equal(context.YaelAcademicTerms.length, 0);
  assert.equal(context.YaelExpandedVocabulary.terms.length, 0);

  const emptyCatalogState = context.YaelStorage.createDefaultState();
  emptyCatalogState.extras.push({
    id: "reset-test-personal-word",
    he: "he-personal-test",
    ar: "ar-personal-test",
    category: "كلمات شخصية",
    level: "مخصص",
    source: "extra",
    tags: []
  });
  storage.setItem("mila-yaelnet-studio-v3", JSON.stringify(emptyCatalogState));
  let appSource = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  appSource = appSource.replace("  initialize();\n})();", "  window.__MilaTestBridge = window.MilaLearningBridge;\n})();");
  vm.runInContext(appSource, context, { filename: "static/app.js" });
  const rejected = context.__MilaTestBridge.recordAdaptiveAnswer({
    eventId: "old-deleted-word-event", wordId: "academic-001", correct: false, at: 1000
  });
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.reason, "invalid-answer");
  assert.equal(values.has("mila-yaelnet-academic-v1"), false);
});

test("returnToPlatform renders newly saved adaptive answers and analytics in the existing view", () => {
  const files = ["static/catalog.js", "static/word-index.js", "static/quiz-engine.js", "static/storage.js"];
  const values = new Map();
  const listeners = new Map();
  const makeClassList = () => ({
    toggle() {}, add() {}, remove() {}, contains() { return false; }
  });
  const nodes = new Map();
  const getNode = (id) => {
    if (!nodes.has(id)) nodes.set(id, {
      id, innerHTML: "", textContent: "", hidden: false, className: "",
      dataset: {}, classList: makeClassList(), addEventListener() {},
      remove() {}, focus() {}, setAttribute() {}, appendChild() {}
    });
    return nodes.get(id);
  };
  class FakeElement {
    constructor(dataset = {}) { this.dataset = dataset; this.disabled = false; }
    closest() { return this; }
    getAttribute() { return null; }
  }
  const document = {
    body: { classList: makeClassList(), appendChild() {} },
    documentElement: { dataset: {} },
    getElementById: getNode,
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(callback);
    }
  };
  const storage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, value); },
    removeItem(key) { values.delete(key); }
  };
  const context = {
    document, localStorage: storage, console, Element: FakeElement,
    navigator: {}, crypto: { randomUUID: () => "live-return-test" },
    addEventListener() {}, scrollTo() {}, setTimeout, clearTimeout, setInterval, clearInterval
  };
  context.YaelCatalog = require("../static/catalog.js");
  context.window = context;
  context.MilaFSRS = createFakeFSRS();
  vm.createContext(context);
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  context.MilaAdaptiveEngine = Engine;
  const initialState = context.YaelStorage.createDefaultState();
  initialState.extras.push({
    id: "custom-adaptive-return-proof",
    he: "he-adaptive-test",
    ar: "ar-adaptive-test",
    source: "extra",
    tags: []
  });
  values.set("mila-yaelnet-studio-v3", JSON.stringify(initialState));
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8"), context, { filename: "static/app.js" });
  const word = initialState.extras[0];
  assert.ok(word?.id);

  const click = (listeners.get("click") || [])[0];
  assert.equal(typeof click, "function");
  click({ target: new FakeElement({ view: "analytics" }), preventDefault() {} });
  assert.ok(getNode("appView").innerHTML.includes("التحليلات والأداء"));

  const answer = context.MilaLearningBridge.recordAdaptiveAnswer({
    eventId: "live-answer-one", wordId: word.id, correct: false, rating: "again", at: 1000
  });
  assert.equal(answer.accepted, true);
  const duplicate = context.MilaLearningBridge.recordAdaptiveAnswer({
    eventId: "live-answer-one", wordId: word.id, correct: false, rating: "again", at: 1000
  });
  assert.equal(duplicate.duplicate, true);

  const adaptive = Engine.createState();
  adaptive.progress[word.id] = {
    heToAr: { attempts: 1, correct: 0, incorrect: 1, priority: 3, failures: 1 },
    arToHe: {}
  };
  values.set("mila-yaelnet-adaptive-v1", JSON.stringify(adaptive));
  const summary = context.MilaLearningBridge.recordAdaptiveSession({
    sessionId: "live-return-session", direction: "he-ar", startedAt: 500,
    finishedAt: 1500, total: 1, correct: 0, wrongWordIds: [word.id]
  });
  assert.equal(summary.accepted, true);

  assert.equal(context.MilaLearningBridge.returnToPlatform(), true);
  const html = getNode("appView").innerHTML;
  assert.ok(html.includes("أداء التدريب التكيفي"));
  assert.ok(html.includes("آخر جلسات التدريب التكيفي"));
  assert.ok(html.includes("التدريب التكيفي · عبري إلى عربي"));
  assert.ok(html.includes("<strong>1</strong>"));
  const saved = JSON.parse(values.get("mila-yaelnet-studio-v3"));
  assert.equal(saved.progress[word.id].attempts, 1);
  assert.equal(saved.progress[word.id].incorrect, 1);
  assert.equal(saved.sessions.filter((session) => session.id === "adaptive-live-return-session").length, 1);
});

test("adaptive exit restores the existing platform view without reloading the document", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  const adaptive = fs.readFileSync(path.join(__dirname, "../static/adaptive-ui.js"), "utf8");
  assert.match(app, /function returnToPlatform\(\)[\s\S]*?render\(\);[\s\S]*?return true/);
  assert.match(app, /function pausePlatformSessionForAdaptive\(\)[\s\S]*?pauseSession\(\)/);
  assert.match(app, /window\.MilaLearningBridge = Object\.freeze\([\s\S]*?pausePlatformSessionForAdaptive[\s\S]*?returnToPlatform/);
  assert.match(adaptive, /const adaptiveViewActive = Boolean\(\$\("appView"\)\?\.querySelector\?\.\("\.adaptive-study"\)\)/);
  assert.match(app, /\$\("adaptiveNavButton"\)\?\.classList\.remove\("active"\)/);
  assert.match(adaptive, /pausePlatformSessionForAdaptive\?\.\(\)[\s\S]*?openMode\(\)/);
  assert.match(adaptive, /window\.MilaLearningBridge\?\.returnToPlatform\?\.\(\)/);
  assert.doesNotMatch(adaptive, /window\.location\.reload\(\)/);
  assert.match(adaptive, /const previousState = state/);
  assert.match(adaptive, /if \(!save\(\)\)[\s\S]*?state = previousState;[\s\S]*?renderSession\(\);/);
  assert.match(adaptive, /if \(!restored\)[\s\S]*?if \(state\.session\) renderSession\(\)/);
});

test("adaptive integration uses the unified stage catalog and removes the standalone academic page", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  const adaptive = fs.readFileSync(path.join(__dirname, "../static/adaptive-ui.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const stageData = fs.readFileSync(path.join(__dirname, "../static/academic-stage-data.js"), "utf8");
  assert.match(app, /window\.MilaLearningBridge = Object\.freeze/);
  assert.match(app, /recordAdaptiveAnswer/);
  assert.match(app, /recordAdaptiveSession/);
  assert.doesNotMatch(app, /STORE\.migrateAcademicProgress/);
  assert.doesNotMatch(app, /MilaAcademicProgressBridge/);
  assert.doesNotMatch(app, /source: "academic"/);
  assert.match(adaptive, /const legacyAcademicTerms = window.YaelAcademicTerms \|\| \[\]/);
  assert.doesNotMatch(adaptive, /const academic = Array\.isArray\(window\.YaelAcademicTerms/);
  assert.doesNotMatch(adaptive, /MilaAcademicProgressBridge/);
  assert.match(stageData, /YaelAcademicGroups/);
  assert.match(stageData, /YaelAcademicTerms/);
  assert.doesNotMatch(adaptive, /adaptive-direction-example/);
  assert.match(adaptive, /words\.length \? "" : "disabled aria-disabled/);
  assert.ok(html.includes("static/academic-stage-data.js"));
  assert.ok(!html.includes("academic-terms.js"));
  assert.ok(!html.includes("academic-terms.css"));
});

// Keep this deterministic suite runnable with Node's built-in test runner.



test("static release includes every PWA icon and required Flask-free route rewrite", () => {
  const root = path.join(__dirname, "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "static/manifest.webmanifest"), "utf8"));
  assert.ok(manifest.icons.length > 0);
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(root, icon.src.replace(/^\//, ""))), "missing manifest icon: " + icon.src);
  }
  const sw = fs.readFileSync(path.join(root, "static/sw.js"), "utf8");
  assert.match(sw, /"\/static\/icon\.svg"/);
  assert.match(sw, /"\/static\/expanded-vocabulary\.js\?v=1"/);
  assert.doesNotMatch(sw, /icon-(192|512)\.png/);
  const config = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
  const rewrites = new Map(config.rewrites.map(item => [item.source, item.destination]));
  assert.equal(rewrites.get("/manifest"), "/static/manifest.webmanifest");
  assert.equal(rewrites.get("/sw.js"), "/static/sw.js");
  assert.equal(rewrites.get("/health"), "/api/health");
  assert.ok(fs.existsSync(path.join(root, "api/health.js")));
  assert.match(fs.readFileSync(path.join(root, "static/app.js"), "utf8"), /serviceWorker\.register\("\/sw\.js"/);
});

test("preview entry point keeps RTL and loads both adaptive modules", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.match(html, /html lang="ar" dir="rtl"/);
  assert.match(html, /MILA_ADAPTIVE_ENABLED = true/);
  assert.match(html, /static\/adaptive-engine\.js/);
  assert.match(html, /static\/adaptive-ui\.js/);
  const css = fs.readFileSync(path.join(__dirname, "../static/adaptive.css"), "utf8");
  assert.match(css, /@media\(max-width:760px\)/);
});

test("main application dispatches UI interactions in capture phase and reports handler failures", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  assert.match(app, /document\.addEventListener\("click",\s*\(event\)=>[\s\S]*?\},\s*true\);/);
  assert.match(app, /event\.target instanceof Element/);
  assert.match(app, /Mila action failed:/);
  assert.match(app, /document\.addEventListener\("submit",\s*\(event\)=>[\s\S]*?\},\s*true\);/);
});

test("studio form contains unique stage picker identifiers and valid container structure", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  assert.equal((app.match(/id="singleStagePicker"/g) || []).length, 1);
  assert.equal((app.match(/id="singleStageSelect"/g) || []).length, 1);
  assert.equal((app.match(/id="stagePicker"/g) || []).length, 1);
  assert.doesNotMatch(app, /stageOptions\}<\/div><\/div><\/div>/);
});

test("adaptive controls dispatch in capture phase and protect touch interactions", () => {
  const ui = fs.readFileSync(path.join(__dirname, "../static/adaptive-ui.js"), "utf8");
  assert.match(ui, /document\.addEventListener\("click",\s*event\s*=>[\s\S]*?\},\s*true\);/);
  assert.match(ui, /event\.target instanceof Element/);
  assert.match(ui, /Adaptive action failed:/);
  assert.match(ui, /document\.addEventListener\("submit",\s*event\s*=>[\s\S]*?\},\s*true\);/);
});

test("service worker cache is versioned so updated scripts replace stale cached assets", () => {
  const sw = fs.readFileSync(path.join(__dirname, "../static/sw.js"), "utf8");
  assert.match(sw, /const CACHE_NAME = "mila-yaelnet-v89"/);
  assert.ok(sw.includes('"/static/reading-lab.mjs?v=3"'), "reading lab must be precached");
  assert.match(sw, /cache\.add\(asset\)/);
  assert.match(sw, /key !== CACHE_NAME\)\.map\(\(key\) => caches\.delete\(key\)\)/);
  assert.match(sw, /await self\.skipWaiting\(\)/);
  assert.match(sw, /await self\.clients\.claim\(\)/);
});


test("an empty response used by the forgot action records one incorrect attempt and schedules a retry", () => {
  let state = start();
  const question = Engine.currentQuestion(state, words);
  const result = Engine.submitAnswer(state, words, "", {
    questionId: question.questionId, now: 9000, random: () => 0
  });
  assert.equal(result.accepted, true);
  assert.equal(result.correct, false);
  assert.equal(result.retryAfter, 2);
  assert.equal(result.state.session.attempts, 1);
  assert.equal(result.state.session.incorrect, 1);
  assert.equal(Engine.getCard(result.state, question.wordId, "he-ar").incorrect, 1);
});

test("adaptive forgot button exposes Alt+N and routes through the guarded forgot action", () => {
  const ui = fs.readFileSync(path.join(__dirname, "../static/adaptive-ui.js"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "../static/adaptive.css"), "utf8");
  assert.match(ui, /data-adaptive-action="forgot"/);
  assert.match(ui, /aria-keyshortcuts="Alt\+N"/);
  assert.ok(ui.includes("event.altKey"));
  assert.ok(ui.includes('event.code === "KeyN"'));
  assert.match(ui, /state\.session\.paused\s*\|\|\s*state\.session\.answered/);
  assert.ok(ui.includes('if (action === "forgot")'));
  assert.ok(ui.includes('submitAdaptiveAnswer("")'));
  assert.match(css, /\.adaptive-answer-actions/);
  assert.match(css, /@media\(max-width:400px\)/);
});

test("adaptive analytics aggregates both directions independently and ranks reinforcement words", () => {
  const raw = Engine.createState();
  raw.progress.w1 = {
    heToAr: { attempts: 4, correct: 1, incorrect: 3, priority: 8, failures: 3 },
    arToHe: { attempts: 2, correct: 2, incorrect: 0, priority: 0, consecutiveCorrect: 2 }
  };
  raw.progress.w2 = {
    heToAr: { attempts: 2, correct: 2, incorrect: 0, priority: 0 },
    arToHe: { attempts: 3, correct: 1, incorrect: 2, priority: 5, failures: 2 }
  };
  const result = Engine.getAnalytics(raw, words, []);
  const heAr = result.directions.find(item => item.direction === "he-ar");
  const arHe = result.directions.find(item => item.direction === "ar-he");
  assert.deepEqual([heAr.attempts, heAr.correct, heAr.incorrect, heAr.practiced, heAr.accuracy], [6, 3, 3, 2, 50]);
  assert.deepEqual([arHe.attempts, arHe.correct, arHe.incorrect, arHe.practiced, arHe.accuracy], [5, 3, 2, 2, 60]);
  assert.equal(heAr.priorityWords[0].wordId, "w1");
  assert.equal(arHe.priorityWords[0].wordId, "w2");
});

test("adaptive analytics includes only adaptive session summaries and resolves direction", () => {
  const sessions = [
    { id: "adaptive-one", title: "جلسة تكيفية", total: 10, correct: 7, incorrect: 3, finishedAt: 200,
      settings: { source: "adaptive", mode: "adaptive-he-ar" } },
    { id: "regular-one", title: "جلسة عادية", total: 5, correct: 5, accuracy: 100, finishedAt: 300,
      settings: { source: "studio", mode: "custom" } },
    { id: "adaptive-two", total: 4, correct: 4, finishedAt: 400,
      settings: { source: "adaptive", mode: "adaptive-ar-he" } }
  ];
  const result = Engine.getAnalytics(Engine.createState(), words, sessions);
  assert.equal(result.sessions.length, 2);
  assert.equal(result.sessions[0].direction, "he-ar");
  assert.equal(result.sessions[0].accuracy, 70);
  assert.equal(result.sessions[1].direction, "ar-he");
  assert.equal(result.sessions[1].accuracy, 100);
});

test("adaptive analytics safely handles malformed snapshots and empty sessions", () => {
  const result = Engine.getAnalytics({ version: 99, progress: [] }, words, null);
  assert.equal(result.directions.length, 2);
  assert.ok(result.directions.every(item => item.attempts === 0 && item.accuracy === 0));
  assert.deepEqual(result.sessions, []);
});


test("main session count is applied after shuffle and no-repeat-off cycles the shuffled pool", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  assert.doesNotMatch(app, /targets\s*=\s*targets\.slice\(/);

  const shortRun = require("../static/quiz-engine.js").buildSession(words, {
    count: 2, distractorPool: words, shuffle: true, noRepeat: true, random: fixedRandom
  });
  assert.deepEqual(shortRun.questions.map(question => question.targetWordId), ["w2", "w3"]);

  const repeatedRun = require("../static/quiz-engine.js").buildSession(words, {
    count: 8, distractorPool: words, shuffle: true, noRepeat: false, random: fixedRandom
  });
  assert.deepEqual(
    repeatedRun.questions.map(question => question.targetWordId),
    ["w2", "w3", "w4", "w5", "w6", "w1", "w2", "w3"]
  );
});


test("sidebar close helper clears the backdrop on navigation, Escape, backdrop click and desktop resize", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  assert.match(app, /function closeSidebar\(\)[\s\S]*?classList\.remove\("sidebar-open"\)[\s\S]*?backdrop\.hidden = true/);
  assert.match(app, /function navigate\([\s\S]*?closeSidebar\(\)/);
  assert.match(app, /if\(event\.key==="Escape"\)[\s\S]*?closeSidebar\(\)/);
  assert.match(app, /addEventListener\("click", closeSidebar\)/);
  assert.match(app, /let wasDesktopLayout = window\.innerWidth > 920/);
  assert.match(app, /if \(isDesktopLayout !== wasDesktopLayout\)[\s\S]*?if \(isDesktopLayout\) closeSidebar\(\)/);
  assert.match(app, /\}, \{ passive: true \}\)/);
});


test("stage workspace eyebrow interpolates the numeric stage and has no quoted placeholder", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  assert.match(app, /pageHead\(`STAGE WORKSPACE · \$\{stage\.number\}`/);
  assert.doesNotMatch(app, /pageHead\("STAGE WORKSPACE · \$\{stage\.number\}"/);
});


test("main learning progress uses directional FSRS and preserves spaced-success mastery", () => {
  const files = ["static/catalog.js", "static/word-index.js", "static/quiz-engine.js", "static/storage.js"];
  const values = new Map();
  const storage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, value); },
    removeItem(key) { values.delete(key); }
  };
  const document = {
    documentElement: { dataset: {} },
    getElementById() { return null; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener() {}
  };
  const context = {
    document, localStorage: storage, console, navigator: {},
    crypto: { randomUUID: () => "mastery-test-uuid" },
    addEventListener() {}, scrollTo() {}, setTimeout, clearTimeout
  };
  context.YaelCatalog = require("../static/catalog.js");
  context.window = context;
  context.MilaFSRS = createFakeFSRS();
  vm.createContext(context);
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  const emptyCatalogState = context.YaelStorage.createDefaultState();
  emptyCatalogState.extras.push({
    id: "reset-test-personal-word",
    he: "he-personal-test",
    ar: "ar-personal-test",
    category: "كلمات شخصية",
    level: "مخصص",
    source: "extra",
    tags: []
  });
  storage.setItem("mila-yaelnet-studio-v3", JSON.stringify(emptyCatalogState));
  let appSource = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  appSource = appSource.replace("  initialize();\n})();", "  window.__MilaTestBridge = window.MilaLearningBridge;\n})();");
  vm.runInContext(appSource, context, { filename: "static/app.js" });
  const bridge = context.__MilaTestBridge;
  const word = emptyCatalogState.extras[0];
  assert.ok(word?.id);

  for (let i = 0; i < 3; i += 1) {
    const result = bridge.recordAdaptiveAnswer({
      eventId: "fsrs-correct-" + i, wordId: word.id, correct: true, rating: "good",
      direction: "he-ar", at: 1000 + i * 1000
    });
    assert.equal(result.accepted, true);
  }
  let saved = JSON.parse(values.get("mila-yaelnet-studio-v3"));
  assert.equal(saved.progress[word.id].fsrs["he-ar"].card.reps, 3);
  assert.equal(saved.progress[word.id].fsrs["ar-he"], undefined);
  assert.equal(saved.progress[word.id].mastered, true);
  assert.equal(saved.progress[word.id].dueAt, undefined);
  assert.equal(saved.progress[word.id].intervalDays, undefined);
  assert.equal(saved.progress[word.id].repetitions, undefined);

  const restored = context.YaelStorage.loadState(storage, context.YaelCatalog.officialWords());
  assert.equal(restored.progress[word.id].fsrs["he-ar"].card.reps, 3);
  assert.equal(restored.progress[word.id].mastered, true);

  const laterMiss = bridge.recordAdaptiveAnswer({
    eventId: "fsrs-later-miss", wordId: word.id, correct: false, rating: "again",
    direction: "ar-he", at: 9000
  });
  assert.equal(laterMiss.accepted, true);
  saved = JSON.parse(values.get("mila-yaelnet-studio-v3"));
  assert.equal(saved.progress[word.id].fsrs["ar-he"].card.lapses, 1);
  assert.equal(saved.progress[word.id].mastered, true);
  const forgottenHeAr = bridge.recordAdaptiveAnswer({
    eventId: "fsrs-he-ar-lapse", wordId: word.id, correct: true, rating: "again",
    direction: "he-ar", at: 10000
  });
  assert.equal(forgottenHeAr.accepted, true);
  saved = JSON.parse(values.get("mila-yaelnet-studio-v3"));
  assert.equal(saved.progress[word.id].mastered, false);
});


test("beginSession creates the declared config, defers end feedback, and saves compatible history settings", () => {
  const values = new Map();
  const storage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, value); },
    removeItem(key) { values.delete(key); }
  };
  const document = {
    documentElement: { dataset: {} },
    body: { classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } } },
    getElementById() { return null; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener() {}
  };
  const context = {
    document, localStorage: storage, console, navigator: {},
    crypto: { randomUUID: () => "begin-session-test" },
    addEventListener() {}, scrollTo() {}, setTimeout, clearTimeout, setInterval, clearInterval
  };
  context.YaelCatalog = require("../static/catalog.js");
  context.window = context;
  context.MilaFSRS = createFakeFSRS();
  vm.createContext(context);
  for (const file of ["static/catalog.js", "static/word-index.js", "static/quiz-engine.js", "static/storage.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  let appSource = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  const originalAppSource = appSource;
  appSource = appSource.replace(
    /  initialize\(\);\r?\n\}\)\(\);/,
    "  render = () => {}; renderSession = () => {}; renderSessionSummary = () => {}; window.__MilaTestHooks = { beginSession, submitCurrent, setReviewRating, finishSession, ui };\n})();"
  );
  assert.notEqual(appSource, originalAppSource, "test hooks must replace app initialization");
  vm.runInContext(appSource, context, { filename: "static/app.js" });
  const hooks = context.__MilaTestHooks;
  hooks.beginSession(words, {
    source: "all", difficulty: "medium", feedback: "end", distractorScope: "library",
    shuffle: false, noRepeat: false, optionCount: 4, timerSeconds: 0,
    mode: "ar-he", count: 2, distractorPool: words
  }, "config-regression");
  const session = hooks.ui.session;
  assert.ok(session);
  assert.equal(session.config.source, "all");
  assert.equal(session.config.difficulty, "medium");
  assert.equal(session.config.feedback, "end");
  assert.equal(session.config.distractorScope, "library");
  assert.equal(session.config.shuffle, false);
  assert.equal(session.config.noRepeat, false);
  assert.equal(session.config.optionCount, 4);
  assert.equal(session.config.timerSeconds, 0);
  assert.equal(session.config.mode, "ar-he");
  assert.equal(session.config.targetCount, session.questions.length);
  assert.equal(session.questions.length, 2);

  const question = session.questions[0];
  hooks.submitCurrent(true, question.correctWordId);
  assert.equal(session.feedbackVisible, true);
  hooks.setReviewRating(question.targetWordId, "good");
  hooks.finishSession();

  const saved = JSON.parse(values.get("mila-yaelnet-studio-v3"));
  const record = saved.sessions.at(-1);
  assert.equal(record.settings.mode, "ar-he");
  assert.equal(record.settings.source, "all");
  assert.equal(Object.hasOwn(record.settings, "feedback"), false);
});


test("adaptive answer bridge bounds persisted idempotency history to prevent localStorage exhaustion", () => {
  const files = ["static/catalog.js", "static/word-index.js", "static/quiz-engine.js", "static/storage.js"];
  const values = new Map();
  const storage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, value); },
    removeItem(key) { values.delete(key); }
  };
  const document = {
    getElementById() { return null; }, querySelectorAll() { return []; },
    querySelector() { return null; }, addEventListener() {}
  };
  const context = {
    document, localStorage: storage, console, navigator: {},
    crypto: { randomUUID: () => "bounded-ledger-test" },
    addEventListener() {}, scrollTo() {}, setTimeout, clearTimeout
  };
  context.YaelCatalog = require("../static/catalog.js");
  context.window = context;
  context.MilaFSRS = createFakeFSRS();
  vm.createContext(context);
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  const emptyCatalogState = context.YaelStorage.createDefaultState();
  emptyCatalogState.extras.push({
    id: "reset-test-personal-word",
    he: "he-personal-test",
    ar: "ar-personal-test",
    category: "كلمات شخصية",
    level: "مخصص",
    source: "extra",
    tags: []
  });
  storage.setItem("mila-yaelnet-studio-v3", JSON.stringify(emptyCatalogState));
  let appSource = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  appSource = appSource.replace("  initialize();\n})();", "  window.__MilaTestBridge = window.MilaLearningBridge;\n})();");
  vm.runInContext(appSource, context, { filename: "static/app.js" });
  const bridge = context.__MilaTestBridge;
  const word = emptyCatalogState.extras[0];
  assert.ok(word?.id);
  for (let i = 0; i < 2100; i += 1) {
    const result = bridge.recordAdaptiveAnswer({ eventId: "bounded-event-" + i, wordId: word.id, correct: true, rating: "good", at: i + 1 });
    assert.equal(result.accepted, true);
  }
  const saved = JSON.parse(values.get("mila-yaelnet-studio-v3"));
  assert.ok(Object.keys(saved.adaptiveEventIds).length <= 2048);
  assert.equal(saved.progress[word.id].attempts, 2100);
});


test("adaptive answer UI distinguishes a missing platform bridge from a failed storage write", () => {
  const ui = fs.readFileSync(path.join(__dirname, "../static/adaptive-ui.js"), "utf8");
  assert.match(ui, /typeof bridge\.recordAdaptiveAnswer\s*!==\s*"function"/);
  assert.match(ui, /record-fsrs-rating/);
  assert.match(ui, /تعذر حفظ تقييم FSRS-7/);
});


test("optional retention report is validated, persisted through reload, and can be skipped", () => {
  const pool = [words[0]];
  const initial = Engine.startSession(Engine.createState(), pool, "he-ar", fixedRandom);
  const question = Engine.currentQuestion(initial, pool);
  const answered = Engine.submitAnswer(initial, pool, "ar-word-1", { questionId: question.questionId, now: 1000 });
  assert.equal(answered.accepted, true);
  assert.equal(answered.state.session.lastResult.retentionConfirmed, false);
  assert.equal(Engine.applySelfRating(answered.state, "good").accepted, false);
  assert.equal(Engine.setRetentionBand(answered.state, "4-7-days").accepted, true);
  const selected = Engine.setRetentionBand(answered.state, "4-7-days").state;
  assert.equal(selected.session.lastResult.retentionConfirmed, true);
  assert.equal(selected.session.lastResult.retentionBand, "4-7-days");
  assert.equal(selected.session.results[0].retentionBand, "4-7-days");
  const restored = Engine.normalizeState(JSON.parse(JSON.stringify(selected)));
  assert.equal(restored.session.lastResult.retentionBand, "4-7-days");
  assert.equal(restored.session.results[0].retentionBand, "4-7-days");
  const skipped = Engine.setRetentionBand(answered.state, null);
  assert.equal(skipped.accepted, true);
  assert.equal(skipped.state.session.lastResult.retentionBand, null);
  assert.equal(skipped.state.session.lastResult.retentionConfirmed, true);
  assert.equal(Engine.setRetentionBand(answered.state, "invalid").accepted, false);
});

test("a correct typed answer rated Again increases priority instead of being treated as mastery", () => {
  const pool = [words[0]];
  const initial = Engine.startSession(Engine.createState(), pool, "he-ar", fixedRandom);
  const question = Engine.currentQuestion(initial, pool);
  const answered = Engine.submitAnswer(initial, pool, "ar-word-1", { questionId: question.questionId, now: 1000 });
  assert.equal(answered.correct, true);
  const reported = Engine.setRetentionBand(answered.state, null);
  const rated = Engine.applySelfRating(reported.state, "again");
  assert.equal(rated.accepted, true);
  const card = Engine.getCard(rated.state, "w1", "he-ar");
  assert.equal(card.correct, 1);
  assert.equal(card.incorrect, 0);
  assert.equal(card.failures, 1);
  assert.equal(card.priority, 3);
  assert.equal(card.consecutiveCorrect, 0);
});


test("adaptive priority distinguishes Hard, Good and Easy self-ratings", () => {
  const pool = [words[0]];
  for (const [rating, expectedPriority] of [["hard", 8], ["good", 7], ["easy", 6]]) {
    let state = Engine.createState();
    state.progress.w1 = { heToAr: { priority: 8 }, arToHe: {} };
    state = Engine.startSession(state, pool, "he-ar", fixedRandom);
    const question = Engine.currentQuestion(state, pool);
    const answer = Engine.submitAnswer(state, pool, "ar-word-1", {
      questionId: question.questionId, now: 1000
    });
    const reported = Engine.setRetentionBand(answer.state, null);
    const rated = Engine.applySelfRating(reported.state, rating);
    assert.equal(rated.accepted, true);
    assert.equal(Engine.getCard(rated.state, "w1", "he-ar").priority, expectedPriority);
  }
});
