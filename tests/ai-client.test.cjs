"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

test("Gemini client exposes deterministic local fallback for guests", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  let networkCalls = 0;
  const client = createAIClient({
    fetchImpl: async () => { networkCalls += 1; throw new Error("must not call network"); },
    getAccessToken: async () => null,
    localFallback: async (task, input, reason) => ({ meaningArabic: "سلام", localReason: reason })
  });
  const result = await client.run("explain_word", { wordHebrew: "שלום" });
  assert.equal(result.source, "local");
  assert.equal(result.data.meaningArabic, "سلام");
  assert.equal(networkCalls, 0);
});

test("Gemini client falls back after provider failures and malformed responses", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  const localFallback = async () => ({ examples: [{ hebrew: "שלום", arabic: "مرحبا" }] });
  for (const fetchImpl of [
    async () => ({ ok: false, status: 503, json: async () => ({ error: "unavailable" }) }),
    async () => ({ ok: true, status: 200, json: async () => ({ unexpected: true }) })
  ]) {
    const client = createAIClient({ fetchImpl, getAccessToken: async () => "valid-token", localFallback });
    const result = await client.run("context_examples", { wordHebrew: "שלום", meaningArabic: "مرحبا" });
    assert.equal(result.source, "local");
    assert.equal(result.ok, true);
  }
});

test("Gemini client returns validated AI data when available", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  const payload = { meaningArabic: "سلام", nuanceArabic: "تحية", examples: [{ hebrew: "שלום", arabic: "مرحبا" }] };
  const client = createAIClient({
    fetchImpl: async (_url, options) => {
      assert.equal(options.headers.Authorization, "Bearer valid-token");
      return { ok: true, status: 200, json: async () => ({ ok: true, source: "gemini", data: payload }) };
    },
    getAccessToken: async () => "valid-token",
    localFallback: async () => { throw new Error("local fallback should not run"); }
  });
  const result = await client.run("explain_word", { wordHebrew: "שלום" });
  assert.equal(result.source, "gemini");
  assert.deepEqual(result.data, payload);
});

test("Gemini client never leaks request details or hangs on a timeout", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  const client = createAIClient({
    timeoutMs: 5,
    fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }),
    getAccessToken: async () => "valid-token",
    localFallback: async (_task, _input, reason) => ({ fallbackReason: reason })
  });
  const result = await client.run("explain_word", { wordHebrew: "שלום" });
  assert.equal(result.source, "local");
  assert.ok(result.fallbackReason);
});


test("Gemini client preserves provider throttling and configuration reasons for the UI", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  const cases = [
    { status: 429, error: "daily_ai_quota_exceeded", expected: "daily_ai_quota_exceeded" },
    { status: 429, error: "provider_rate_limited", expected: "provider_rate_limited" },
    { status: 503, error: "ai_not_configured", expected: "ai_not_configured" },
    { status: 502, error: "provider_timeout", expected: "provider_timeout" },
    { status: 502, error: "provider_network_error", expected: "provider_network_error" }
  ];
  for (const item of cases) {
    let observed = "";
    const client = createAIClient({
      fetchImpl: async () => ({ ok: false, status: item.status, json: async () => ({ error: item.error }) }),
      getAccessToken: async () => "valid-token",
      localFallback: async (_task, _input, reason) => { observed = reason; return null; }
    });
    const result = await client.run("review_essay", { topic: "", essayText: "אני לומד עברית." });
    assert.equal(result.ok, false);
    assert.equal(observed, item.expected);
    assert.equal(result.fallbackReason, item.expected);
  }
});

test("Gemini client validates study coach output and deduplicates concurrent requests", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  let providerCalls = 0;
  let release;
  const payload = {
    answerArabic: "ابدأ بالمراجعات المستحقة.",
    steps: ["راجع خمس كلمات."],
    suggestedAction: "practice_due",
    suggestedWordHebrew: "",
    confidence: "high"
  };
  const client = createAIClient({
    fetchImpl: async () => {
      providerCalls += 1;
      await new Promise(resolve => { release = resolve; });
      return { ok: true, status: 200, json: async () => ({ ok: true, source: "gemini", data: payload }) };
    },
    getAccessToken: async () => "valid-token"
  });
  const input = { question: "ماذا أدرس؟", area: "dashboard", level: "beginner", dailyMinutes: 15, dueCount: 2, weakWords: [] };
  const first = client.run("study_coach", input);
  const second = client.run("study_coach", input);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(providerCalls, 1, "identical in-flight requests must share one provider call");
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a.data, payload);
  assert.deepEqual(b.data, payload);
  await client.run("study_coach", input);
  assert.equal(providerCalls, 1, "successful Gemini response should be served from short-lived memory cache");
});

test("Gemini client rejects essay corrections that do not point into the learner's text", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  let fallbackReason = "";
  const data = {
    summaryArabic: "مراجعة تدريبية.",
    criteria: [
      { criterion: "content", status: "strong", feedbackArabic: "المحتوى واضح." },
      { criterion: "organization", status: "developing", feedbackArabic: "حسّن الربط." },
      { criterion: "vocabulary", status: "developing", feedbackArabic: "أضف مفردات دقيقة." },
      { criterion: "grammar", status: "needs_work", feedbackArabic: "راجع المطابقة." }
    ],
    strengths: ["الفكرة مفهومة."],
    corrections: [{ original: "كلمة غير موجودة", suggestion: "بديل", reasonArabic: "تصحيح." }],
    nextStep: "اكتب جملة واحدة جديدة."
  };
  const client = createAIClient({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, source: "gemini", data }) }),
    getAccessToken: async () => "valid-token",
    localFallback: async (_task, _input, reason) => { fallbackReason = reason; return null; }
  });
  const result = await client.run("review_essay", { topic: "", essayText: "אני אוהב ללמוד" });
  assert.equal(result.ok, false);
  assert.equal(fallbackReason, "invalid_ai_output");
});

test("Gemini client does not accept a coach-recommended word outside the supplied weak-word context", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  let fallbackReason = "";
  const client = createAIClient({
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => ({ ok: true, source: "gemini", data: {
        answerArabic: "راجع هذه الكلمة.",
        steps: ["راجع المعنى."],
        suggestedAction: "practice_weak",
        suggestedWordHebrew: "מילה-שלא-נמסרה",
        confidence: "high"
      } })
    }),
    getAccessToken: async () => "valid-token",
    localFallback: async (_task, _input, reason) => { fallbackReason = reason; return null; }
  });
  const result = await client.run("study_coach", {
    question: "ماذا أدرس؟", area: "dashboard", level: "beginner",
    dailyMinutes: 20, dueCount: 0, weakWords: [{ he: "שלום", ar: "مرحبا", accuracy: 50 }]
  });
  assert.equal(result.ok, false);
  assert.equal(fallbackReason, "invalid_ai_output");
});

test("Gemini client rejects malformed essay feedback before rendering", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  let fallbackReason = "";
  const client = createAIClient({
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => ({ ok: true, source: "gemini", data: { summaryArabic: "تقييم", criteria: [], strengths: [], corrections: [], nextStep: "تابع" } })
    }),
    getAccessToken: async () => "valid-token",
    localFallback: async (_task, _input, reason) => { fallbackReason = reason; return null; }
  });
  const result = await client.run("review_essay", { topic: "", essayText: "אני אוהב ללמוד" });
  assert.equal(result.ok, false);
  assert.equal(result.error, "local_fallback_unavailable");
  assert.equal(fallbackReason, "invalid_ai_output");
});


test("Gemini response cache is isolated across logout and account switches", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  let token = "user-one-token";
  let providerCalls = 0;
  let fallbackCalls = 0;
  const payload = {
    answerArabic: "إجابة المستخدم الأول.",
    steps: ["راجع كلمة واحدة."],
    suggestedAction: "none",
    suggestedWordHebrew: "",
    confidence: "high"
  };
  const client = createAIClient({
    getAccessToken: async () => token,
    fetchImpl: async () => {
      providerCalls += 1;
      return { ok: true, status: 200, json: async () => ({ ok: true, source: "gemini", data: payload }) };
    },
    localFallback: async () => {
      fallbackCalls += 1;
      return { answerArabic: "إرشاد محلي.", steps: [], suggestedAction: "none", suggestedWordHebrew: "", confidence: "low" };
    }
  });
  const input = { question: "ماذا أدرس؟", area: "dashboard", level: "beginner", dailyMinutes: 15, dueCount: 0, weakWords: [] };

  const first = await client.run("study_coach", input);
  assert.equal(first.source, "gemini");
  assert.equal(providerCalls, 1);

  token = null;
  const signedOut = await client.run("study_coach", input);
  assert.equal(signedOut.source, "local", "a signed-out user must never receive a previous session's cached Gemini reply");
  assert.equal(signedOut.data.answerArabic, "إرشاد محلي.");
  assert.equal(providerCalls, 1);

  token = "user-two-token";
  const second = await client.run("study_coach", input);
  assert.equal(second.source, "gemini");
  assert.equal(providerCalls, 2, "a different authenticated session must make its own request");
  assert.equal(fallbackCalls, 1);
});

test("an older in-flight Gemini request cannot populate a newer session cache", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  let token = "user-one-token";
  let releaseFirst;
  let calls = 0;
  const client = createAIClient({
    getAccessToken: async () => token,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) await new Promise(resolve => { releaseFirst = resolve; });
      return { ok: true, status: 200, json: async () => ({ ok: true, source: "gemini", data: {
        answerArabic: "رد خاص بالجلسة الحالية.",
        steps: [],
        suggestedAction: "none",
        suggestedWordHebrew: "",
        confidence: "high"
      } }) };
    },
    localFallback: async () => ({ answerArabic: "محلي.", steps: [], suggestedAction: "none", suggestedWordHebrew: "", confidence: "low" })
  });
  const input = { question: "ماذا أدرس؟", area: "dashboard", level: "beginner", dailyMinutes: 15, dueCount: 0, weakWords: [] };
  const firstRequest = client.run("study_coach", input);
  await new Promise(resolve => setImmediate(resolve));
  token = "user-two-token";
  const second = await client.run("study_coach", input);
  assert.equal(second.source, "gemini");
  releaseFirst();
  const first = await firstRequest;
  assert.equal(first.error, "session_changed");
  await client.run("study_coach", input);
  assert.equal(calls, 2, "the old session's result must not be cached for the new session");
});


test("browser client rejects examples, drills, and paragraph corrections not grounded in supplied text", async () => {
  const { validateAIResult } = await import("../static/ai-client.mjs");
  const example = { meaningArabic: "بحث", nuanceArabic: "المعنى في السياق", examples: [
    { hebrew: "תוצאה חשובה", arabic: "نتيجة مهمة" }
  ] };
  assert.equal(validateAIResult("explain_word", example, { wordHebrew: "מחקר" }), false);
  assert.equal(validateAIResult("context_examples", { examples: example.examples }, { wordHebrew: "מחקר" }), false);
  assert.equal(validateAIResult("generate_drill", {
    items: [{ question: "ما معنى الكلمة؟", answer: "תוצאה", explanationArabic: "تدرب." }]
  }, { words: ["מחקר"] }), false);
  assert.equal(validateAIResult("review_paragraph", {
    correctedText: "אני לומד עברית.",
    feedbackArabic: "تحسين.",
    corrections: [{ original: "טקסט לא קיים", suggestion: "מילים נכונות", reasonArabic: "تصحيح." }]
  }, { learnerText: "אני לומד עברית." }), false);
});


test("an in-flight Gemini response is discarded after logout even without another AI request", async () => {
  const { createAIClient } = await import("../static/ai-client.mjs");
  let token = "user-one-token";
  let release;
  const client = createAIClient({
    getAccessToken: async () => token,
    fetchImpl: async () => {
      await new Promise(resolve => { release = resolve; });
      return { ok: true, status: 200, json: async () => ({ ok: true, source: "gemini", data: {
        answerArabic: "رد قديم.",
        steps: [],
        suggestedAction: "none",
        suggestedWordHebrew: "",
        confidence: "high"
      } }) };
    },
    localFallback: async () => ({ answerArabic: "محلي.", steps: [], suggestedAction: "none", suggestedWordHebrew: "", confidence: "low" })
  });
  const pending = client.run("study_coach", {
    question: "ماذا أدرس؟", area: "dashboard", level: "beginner",
    dailyMinutes: 15, dueCount: 0, weakWords: []
  });
  await new Promise(resolve => setImmediate(resolve));
  token = null;
  release();
  const result = await pending;
  assert.equal(result.error, "session_changed");
  assert.equal(result.source, "local");
});


test("AI client validates evidence quotes and four-paragraph essay plans", async () => {
  const { validateAIResult } = await import("../static/ai-client.mjs");
  const sourceText = "המחקר מצא כי פעילות גופנית משפרת את איכות החיים.";
  const reading = { items: [
    { questionHebrew: "מה מצא המחקר?", answerHebrew: "פעילות גופנית", evidenceHebrew: "המחקר מצא כי פעילות גופנית", explanationArabic: "يوضح النص ذلك." },
    { questionHebrew: "מה משתפר?", answerHebrew: "איכות החיים", evidenceHebrew: "משפרת את איכות החיים", explanationArabic: "هذا هو الأثر المذكور." }
  ] };
  assert.equal(validateAIResult("reading_comprehension", reading, { sourceText }), true);
  assert.equal(validateAIResult("reading_comprehension", { items: [{ ...reading.items[0], evidenceHebrew: "دليل مخترع" }, reading.items[1]] }, { sourceText }), false);
  const roles = ["introduction", "support_one", "support_two", "conclusion"];
  const plan = { thesisIdeaArabic: "فكرة.", paragraphs: roles.map(role => ({
    role, purposeArabic: "هدف", guidingQuestionArabic: "سؤال", phraseHebrew: ({ introduction: "לדעתי,", support_one: "ראשית,", support_two: "בנוסף לכך,", conclusion: "לסיכום," })[role]
  })), nextStepArabic: "اكتب فقرتك." };
  assert.equal(validateAIResult("essay_plan", plan, {}), true);
  assert.equal(validateAIResult("essay_plan", { ...plan, paragraphs: plan.paragraphs.slice(1) }, {}), false);
});
