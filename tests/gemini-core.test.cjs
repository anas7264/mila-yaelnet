"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createGeminiHandler, validateAIRequest } = require("../server/gemini-core.js");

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
      assert.match(url, /generativelanguage\\.googleapis\\.com/);
      assert.equal(options.headers["x-goog-api-key"], "secret");
      assert.equal(options.headers.Authorization, undefined);
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(validOutput) }] } }] }) };
    }
  });
  const res = responseRecorder();
  await handler(request({ task: "explain_word", input: { wordHebrew: "שלום" } }), res);
  assert.equal(called, true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.source, "gemini");
  assert.equal(res.body.data.meaningArabic, "سلام");
});

test("handler rejects malformed model JSON and never returns raw provider output", async () => {
  const handler = createGeminiHandler({
    env: { GEMINI_API_KEY: "secret" },
    verifyAccessToken: async () => ({ id: "u1" }),
    consumeQuota: async () => ({ allowed: true }),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: "not json" }] } }] }) })
  });
  const res = responseRecorder();
  await handler(request({ task: "explain_word", input: { wordHebrew: "שלום" } }), res);
  assert.equal(res.statusCode, 502);
  assert.equal(JSON.stringify(res.body).includes("not json"), false);
});
