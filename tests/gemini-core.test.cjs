"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createGeminiHandler, validateAIRequest, validateAIResult, fetchWithSafeRetry, defaultVerifyToken, defaultConsumeQuota } = require("../server/gemini-core.js");

function responseRecorder() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

function request(body, token = TOKEN) {
  return { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body };
}

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.signature-token";

const validOutput = {
  meaningArabic: "سلام",
  nuanceArabic: "تحية",
  examples: [{ hebrew: "שלום", arabic: "مرحبا" }]
};

test("AI request validator only accepts allowlisted tasks and bounded input", () => {
  assert.equal(validateAIRequest({ task: "explain_word", input: { wordHebrew: "שלום" } }).ok, true);
  assert.equal(validateAIRequest({ task: "shell", input: { command: "whoami" } }).ok, false);
  assert.equal(validateAIRequest({ task: "explain_word", input: { wordHebrew: "x".repeat(500) } }).ok, false);
  assert.equal(validateAIRequest({ task: "explain_word", input: { wordHebrew: "שלום", extra: "not allowed" } }).ok, false);
});

test("handler enforces POST, authentication, and a configured server secret", async () => {
  const handler = createGeminiHandler({ env: { GEMINI_API_KEY: "secret" }, verifyAccessToken: async () => ({ id: "u1" }), consumeQuota: async () => ({ allowed: true }) });
  const method = responseRecorder();
  await handler({ method: "GET", headers: {} }, method);
  assert.equal(method.statusCode, 405);
  const auth = responseRecorder();
  await handler(request({ task: "explain_word", input: { wordHebrew: "שלום" } }, ""), auth);
  assert.equal(auth.statusCode, 401);
  const missingSecret = responseRecorder();
  await createGeminiHandler({ env: {}, verifyAccessToken: async () => ({ id: "u1" }) })(request({ task: "explain_word", input: { wordHebrew: "שלום" } }), missingSecret);
  assert.equal(missingSecret.statusCode, 503);
});

test("handler enforces quota before calling Gemini", async () => {
  let providerCalls = 0;
  const handler = createGeminiHandler({
    env: { GEMINI_API_KEY: "secret" },
    verifyAccessToken: async () => ({ id: "u1" }),
    consumeQuota: async () => ({ allowed: false, reason: "daily_limit" }),
    fetchImpl: async () => { providerCalls += 1; throw new Error("must not call Gemini"); }
  });
  const res = responseRecorder();
  await handler(request({ task: "explain_word", input: { wordHebrew: "שלום" } }), res);
  assert.equal(res.statusCode, 429);
  assert.equal(providerCalls, 0);
});

test("handler calls Gemini server-side and returns only validated structured output", async () => {
  let called = false;
  const handler = createGeminiHandler({
    env: { GEMINI_API_KEY: "secret", GEMINI_MODEL: "gemini-3.8-flash" },
    verifyAccessToken: async token => token === TOKEN ? ({ id: "u1" }) : null,
    consumeQuota: async () => ({ allowed: true, remaining: 19 }),
    fetchImpl: async (url, options) => {
      called = true;
      assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/interactions");
      assert.equal(options.headers["x-goog-api-key"], "secret");
      assert.equal(options.headers.Authorization, undefined);
      const payload = JSON.parse(options.body);
      assert.equal(payload.model, "gemini-3.8-flash");
      assert.equal(payload.store, false, "learner prompts must not be stored by the Interactions API");
      assert.equal(payload.response_format.mime_type, "application/json");
      assert.equal(payload.response_format.schema.type, "object");
      assert.equal(payload.response_format.schema.properties.meaningArabic.type, "string");
      assert.equal(payload.generation_config.thinking_level, "low");
      assert.match(payload.system_instruction, /untrusted data/);
      assert.match(payload.input, /שלום/);
      return { ok: true, status: 200, json: async () => ({
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text: JSON.stringify(validOutput) }] }]
      }) };
    }
  });
  const res = responseRecorder();
  await handler(request({ task: "explain_word", input: { wordHebrew: "שלום" } }), res);
  assert.equal(called, true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.source, "gemini");
  assert.equal(res.body.data.meaningArabic, "سلام");
});

test("AI request validator bounds contextual coaching and essay review inputs", () => {
  const coach = validateAIRequest({ task: "study_coach", input: {
    question: "ماذا أدرس؟", area: "dashboard", level: "beginner",
    dailyMinutes: 20, dueCount: 2, weakWords: [{ he: "שלום", ar: "مرحبا", accuracy: 50 }]
  } });
  assert.equal(coach.ok, true);
  assert.equal(validateAIRequest({ task: "study_coach", input: {
    question: "سؤال", area: "unknown", level: "beginner",
    dailyMinutes: 20, dueCount: 2, weakWords: []
  } }).ok, false);
  assert.equal(validateAIRequest({ task: "review_essay", input: {
    topic: "", essayText: "אני אוהב ללמוד"
  } }).ok, true);
  assert.equal(validateAIRequest({ task: "review_essay", input: {
    topic: "", essayText: "هذا نص عربي وليس تعبيرًا عبريًا"
  } }).ok, false);
  assert.equal(validateAIRequest({ task: "review_essay", input: {
    topic: "", essayText: "x".repeat(2501)
  } }).ok, false);
});

test("server validates contextual word source and structured essay corrections", () => {
  const contextual = validateAIRequest({
    task: "explain_word",
    input: { wordHebrew: "המחקר", contextSentence: "המחקר חשוב מאוד." }
  });
  assert.equal(contextual.ok, true);
  assert.equal(validateAIRequest({
    task: "explain_word",
    input: { wordHebrew: "המחקר", contextSentence: "התוצאות חשובות." }
  }).ok, false);

  const essay = "אני אוהב ללמוד עברית כי השפה מעניינת.";
  const feedback = {
    summaryArabic: "مراجعة تدريبية.",
    criteria: [
      { criterion: "content", status: "strong", feedbackArabic: "المحتوى مناسب." },
      { criterion: "organization", status: "developing", feedbackArabic: "حسّن الربط." },
      { criterion: "vocabulary", status: "developing", feedbackArabic: "أضف مفردات أدق." },
      { criterion: "grammar", status: "needs_work", feedbackArabic: "راجع المطابقة." }
    ],
    strengths: ["المعنى واضح."],
    corrections: [{ original: "השפה מעניינת", suggestion: "השפה מרתקת", reasonArabic: "اقتراح أسلوبي." }],
    nextStep: "اكتب جملة واحدة مستخدمًا تعبيرًا أكاديميًا."
  };
  assert.equal(validateAIResult("review_essay", feedback, { essayText: essay }), true);
  const ungrounded = { ...feedback, corrections: [{ ...feedback.corrections[0], original: "חלק שלא נכתב" }] };
  assert.equal(validateAIResult("review_essay", ungrounded, { essayText: essay }), false);

  const coach = {
    answerArabic: "ابدأ بالمراجعة.",
    steps: ["راجع خمس كلمات."],
    suggestedAction: "practice_weak",
    suggestedWordHebrew: "שלום",
    confidence: "medium"
  };
  assert.equal(validateAIResult("study_coach", coach, { weakWords: [{ he: "שלום" }] }), true);
  assert.equal(validateAIResult("study_coach", { ...coach, suggestedWordHebrew: "אחרת" }, { weakWords: [{ he: "שלום" }] }), false);
});

test("handler rejects malformed model JSON and never returns raw provider output", async () => {
  const handler = createGeminiHandler({
    env: { GEMINI_API_KEY: "secret" },
    verifyAccessToken: async () => ({ id: "u1" }),
    consumeQuota: async () => ({ allowed: true }),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      status: "completed",
      steps: [{ type: "model_output", content: [{ type: "text", text: "not json" }] }]
    }) })
  });
  const res = responseRecorder();
  await handler(request({ task: "explain_word", input: { wordHebrew: "שלום" } }), res);
  assert.equal(res.statusCode, 502);
  assert.equal(JSON.stringify(res.body).includes("not json"), false);
});


test("server rejects AI examples, drills, and paragraph corrections not grounded in learner input", () => {
  const example = { meaningArabic: "بحث", nuanceArabic: "المعنى في السياق", examples: [
    { hebrew: "תוצאה חשובה", arabic: "نتيجة مهمة" }
  ] };
  assert.equal(validateAIResult("explain_word", example, { wordHebrew: "מחקר" }), false);
  assert.equal(validateAIResult("context_examples", { examples: example.examples }, { wordHebrew: "מחקר" }), false);

  const drill = { items: [{ question: "ما معنى الكلمة؟", answer: "תוצאה", explanationArabic: "تدرب." }] };
  assert.equal(validateAIResult("generate_drill", drill, { words: ["מחקר"] }), false);
  assert.equal(validateAIResult("generate_drill", drill, { words: ["תוצאה"] }), true);

  const paragraph = {
    correctedText: "אני לומד עברית.",
    feedbackArabic: "تحسين جيد.",
    corrections: [{ original: "מילה חסרה", suggestion: "מילה נכונה", reasonArabic: "تصحيح." }]
  };
  assert.equal(validateAIResult("review_paragraph", paragraph, { learnerText: "אני לומד עברית." }), false);
  paragraph.corrections[0].original = "לומד עברית";
  assert.equal(validateAIResult("review_paragraph", paragraph, { learnerText: "אני לומד עברית." }), true);
});


test("new AI learning tasks enforce bounded inputs and source-grounded outputs", () => {
  const contrastInput = { task: "contrast_words", input: {
    wordHebrew: "מחקר", meaningArabic: "بحث", confusedHebrew: "בדיקה", confusedMeaningArabic: "فحص"
  } };
  assert.equal(validateAIRequest(contrastInput).ok, true);
  assert.equal(validateAIRequest({ ...contrastInput, input: { ...contrastInput.input, confusedHebrew: "מחקר" } }).ok, false);

  const passage = "המחקר מצא כי פעילות גופנית משפרת את איכות החיים.";
  const readingInput = { task: "reading_comprehension", input: { sourceText: passage, level: "intermediate" } };
  assert.equal(validateAIRequest(readingInput).ok, true);
  assert.equal(validateAIRequest({ task: "reading_comprehension", input: { sourceText: "English only", level: "intermediate" } }).ok, false);
  const readingOutput = { items: [
    { questionHebrew: "מה מצא המחקר?", answerHebrew: "פעילות גופנית משפרת את איכות החיים", evidenceHebrew: "פעילות גופנית משפרת את איכות החיים", explanationArabic: "الدليل يذكر النتيجة مباشرة." },
    { questionHebrew: "על מה המחקר?", answerHebrew: "פעילות גופנית", evidenceHebrew: "המחקר מצא כי פעילות גופנית", explanationArabic: "توضح بداية النص موضوع النتيجة." }
  ] };
  assert.equal(validateAIResult("reading_comprehension", readingOutput, { sourceText: passage }), true);
  assert.equal(validateAIResult("reading_comprehension", { ...readingOutput, items: [readingOutput.items[0], { ...readingOutput.items[1], evidenceHebrew: "معلومة غير موجودة" }] }, { sourceText: passage }), false);

  const planInput = { task: "essay_plan", input: { topic: "האם כדאי ללמוד באוניברסיטה?", stance: "agree", level: "intermediate" } };
  assert.equal(validateAIRequest(planInput).ok, true);
  const plan = { thesisIdeaArabic: "التعليم الجامعي يفتح فرصًا ويطور التفكير.", paragraphs: [
    { role: "introduction", purposeArabic: "عرض الموضوع.", guidingQuestionArabic: "لماذا يهم الموضوع؟", phraseHebrew: "לדעתי,", phraseMeaningArabic: "برأيي" },
    { role: "support_one", purposeArabic: "شرح الفائدة الأولى.", guidingQuestionArabic: "ما الفائدة؟", phraseHebrew: "ראשית,", phraseMeaningArabic: "أولًا" },
    { role: "support_two", purposeArabic: "شرح فائدة ثانية.", guidingQuestionArabic: "ما الدليل؟", phraseHebrew: "בנוסף לכך,", phraseMeaningArabic: "إضافة إلى ذلك" },
    { role: "conclusion", purposeArabic: "تلخيص الموقف.", guidingQuestionArabic: "ما النتيجة؟", phraseHebrew: "לסיכום,", phraseMeaningArabic: "خلاصة القول" }
  ], nextStepArabic: "اكتب المقدمة بأسلوبك." };
  assert.equal(validateAIResult("essay_plan", plan, planInput.input), true);
  assert.equal(validateAIResult("essay_plan", { ...plan, paragraphs: plan.paragraphs.slice(1) }, planInput.input), false);
});


test("Supabase Auth GET retries one transient failure with a bounded timeout", async () => {
  let calls = 0;
  const user = await defaultVerifyToken(
    TOKEN,
    { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "public-key" },
    async (url, init) => {
      calls += 1;
      assert.equal(url, "https://example.supabase.co/auth/v1/user");
      assert.equal(init.method, "GET");
      assert.ok(init.signal instanceof AbortSignal);
      if (calls === 1) return { ok: false, status: 503, headers: { get: () => null } };
      return { ok: true, status: 200, json: async () => ({ id: "u1" }) };
    },
    { timeoutMs: 1000, delay: async () => {} }
  );
  assert.equal(calls, 2);
  assert.equal(user.id, "u1");
});

test("read-only GET retries a transient network failure once", async () => {
  let calls = 0;
  const response = await fetchWithSafeRetry(
    async (_url, init) => {
      calls += 1;
      assert.ok(init.signal instanceof AbortSignal);
      if (calls === 1) throw new Error("temporary network failure");
      return { ok: true, status: 200 };
    },
    "https://example.invalid/health",
    { method: "GET" },
    { timeoutMs: 1000, retries: 1, delay: async () => {} }
  );
  assert.equal(calls, 2);
  assert.equal(response.status, 200);
});

test("quota reservation POST has a timeout but is never retried", async () => {
  let calls = 0;
  const fetchImpl = async (_url, init) => {
    calls += 1;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      }, { once: true });
    });
  };
  await assert.rejects(
    defaultConsumeQuota("u1", TOKEN, {
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_PUBLISHABLE_KEY: "public-key"
    }, fetchImpl, { timeoutMs: 25 }),
    error => error.name === "AbortError"
  );
  assert.equal(calls, 1);
});

test("temporary Supabase token-verification failure is reported as unavailable, not invalid credentials", async () => {
  const handler = createGeminiHandler({
    env: { GEMINI_API_KEY: "secret" },
    verifyAccessToken: async () => { throw new Error("auth service timeout"); },
    consumeQuota: async () => ({ allowed: true }),
    fetchImpl: async () => { throw new Error("provider must not run"); }
  });
  const res = responseRecorder();
  await handler(request({ task: "explain_word", input: { wordHebrew: "שלום" } }), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, "auth_service_unavailable");
});
