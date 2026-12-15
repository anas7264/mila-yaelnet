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
