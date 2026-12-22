"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHealthHandler } = require("../server/health-core");

function recorder() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    ended: false,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    end() { this.ended = true; return this; }
  };
}

test("health endpoint exposes liveness and safe dependency configuration without secrets", async () => {
  const handler = createHealthHandler({
    env: {
      VERCEL_ENV: "production",
      VERCEL_GIT_COMMIT_SHA: "abcdef0123456789abcdef0123456789abcdef01",
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_PUBLISHABLE_KEY: "public-example-key",
      GEMINI_API_KEY: "server-secret",
      GLITCHTIP_DSN: "https://publickey@example.glitchtip.com/123"
    }
  });
  const res = recorder();
  await handler({ method: "GET", url: "/health" }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Cache-Control"], "no-store, max-age=0");
  assert.equal(res.body.status, "ok");
  assert.equal(res.body.checks.supabase_config, "configured");
  assert.equal(res.body.checks.gemini, "configured");
  assert.equal(res.body.checks.error_monitoring, "enabled");
  const serialized = JSON.stringify(res.body);
  assert.equal(serialized.includes("server-secret"), false);
  assert.equal(serialized.includes("public-example-key"), false);
  assert.equal(serialized.includes("example.glitchtip.com"), false);
});

test("deep health checks the Supabase Auth API with a bounded request", async () => {
  let call;
  const handler = createHealthHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "public-key" },
    fetchImpl: async (url, init) => {
      call = { url, init };
      return { ok: true, status: 200 };
    },
    timeoutMs: 1000
  });
  const res = recorder();
  await handler({ method: "GET", url: "/health?deep=1" }, res);
  assert.equal(res.body.status, "ok");
  assert.equal(res.body.checks.supabase_api, "reachable");
  assert.equal(call.url, "https://example.supabase.co/auth/v1/settings");
  assert.equal(call.init.method, "GET");
  assert.equal(call.init.headers.apikey, "public-key");
  assert.ok(call.init.signal instanceof AbortSignal);
});

test("deep health reports dependency failure as degraded without crashing liveness", async () => {
  const handler = createHealthHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "public-key" },
    fetchImpl: async () => { throw new Error("network unavailable"); },
    timeoutMs: 1000
  });
  const res = recorder();
  await handler({ method: "GET", url: "/health?deep=1" }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, "degraded");
  assert.equal(res.body.checks.supabase_api, "unavailable");
});

test("health endpoint supports HEAD and rejects other methods", async () => {
  const handler = createHealthHandler({ env: {} });
  const head = recorder();
  await handler({ method: "HEAD", url: "/health" }, head);
  assert.equal(head.statusCode, 200);
  assert.equal(head.ended, true);
  const post = recorder();
  await handler({ method: "POST", url: "/health" }, post);
  assert.equal(post.statusCode, 405);
  assert.equal(post.body.error || post.body.status, "method_not_allowed");
});
