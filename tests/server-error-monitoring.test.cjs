"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { captureServerException, parseDsn } = require("../server/error-monitoring");

test("GlitchTip/Sentry DSN parsing validates HTTPS and project path", () => {
  assert.equal(parseDsn("http://key@example.com/1"), null);
  assert.equal(parseDsn("https://key:password@example.com/1"), null);
  assert.equal(parseDsn("https://key@example.com/1?token=secret"), null);
  assert.equal(parseDsn("https://key@example.com/1").publicKey, "key");
  assert.equal(parseDsn("https://key@example.com/1").envelopeUrl, "https://example.com/api/1/envelope/");
});

test("server exception envelope contains only safe tags and redacted generic error data", async () => {
  let request;
  const ok = await captureServerException(
    Object.assign(new Error("user@example.com Bearer sensitive-token"), { name: "FetchError" }),
    { route: "/api/ai", phase: "provider_timeout", userId: "must-not-be-sent" },
    {
      env: {
        GLITCHTIP_DSN: "https://publickey@app.glitchtip.com/30026",
        VERCEL_ENV: "production",
        VERCEL_GIT_COMMIT_SHA: "a".repeat(40),
        GEMINI_API_KEY: "do-not-send"
      },
      fetchImpl: async (url, init) => {
        request = { url, init };
        return { ok: true, status: 200 };
      },
      timeoutMs: 500
    }
  );

  assert.equal(ok, true);
  assert.equal(request.url, "https://app.glitchtip.com/api/30026/envelope/");
  assert.equal(request.init.method, "POST");
  assert.match(request.init.headers["X-Sentry-Auth"], /sentry_key=publickey/);
  const envelope = request.init.body;
  assert.equal(envelope.includes("user@example.com"), false);
  assert.equal(envelope.includes("sensitive-token"), false);
  assert.equal(envelope.includes("do-not-send"), false);
  assert.equal(envelope.includes("must-not-be-sent"), false);
  assert.match(envelope, /provider_timeout/);
  assert.match(envelope, /FetchError/);
});

test("monitoring is optional and never throws if its endpoint is unavailable", async () => {
  assert.equal(await captureServerException(new Error("x"), {}, { env: {} }), false);
  assert.equal(await captureServerException(new Error("x"), {}, {
    env: { GLITCHTIP_DSN: "https://key@example.com/1" },
    fetchImpl: async () => { throw new Error("network down"); },
    timeoutMs: 500
  }), false);
});
