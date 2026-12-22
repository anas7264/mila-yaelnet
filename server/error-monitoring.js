"use strict";

const { randomUUID } = require("node:crypto");

function parseDsn(value) {
  const raw = String(value || "").trim();
  if (!raw || raw.length > 512) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || !url.hostname || !url.username || url.password || url.search || url.hash) return null;
    const segments = url.pathname.split("/").filter(Boolean);
    const projectId = segments.pop();
    if (!projectId || !/^[A-Za-z0-9_-]{1,120}$/.test(projectId)) return null;
    const prefix = segments.length ? "/" + segments.join("/") : "";
    return {
      dsn: url.toString(),
      publicKey: url.username,
      envelopeUrl: url.origin + prefix + "/api/" + encodeURIComponent(projectId) + "/envelope/"
    };
  } catch {
    return null;
  }
}

function safeTag(value, fallback) {
  const text = String(value || fallback || "").trim().toLowerCase();
  return /^[a-z0-9._:-]{1,64}$/.test(text) ? text : fallback;
}

async function captureServerException(error, tags = {}, options = {}) {
  try {
    const env = options.env || process.env;
    const target = parseDsn(env.GLITCHTIP_DSN);
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    if (!target || typeof fetchImpl !== "function") return false;

    const eventId = randomUUID().replace(/-/g, "");
    const now = Date.now();
    const errorName = error && typeof error.name === "string" && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(error.name)
      ? error.name
      : "Error";
    const route = safeTag(tags.route, "server");
    const phase = safeTag(tags.phase, "unhandled");
    const release = /^[a-f0-9]{40}$/i.test(env.VERCEL_GIT_COMMIT_SHA || "")
      ? env.VERCEL_GIT_COMMIT_SHA
      : undefined;
    const event = {
      event_id: eventId,
      timestamp: now / 1000,
      platform: "node",
      level: "error",
      environment: ["production", "preview", "development"].includes(env.VERCEL_ENV) ? env.VERCEL_ENV : "production",
      ...(release ? { release } : {}),
      tags: { route, phase, error_type: errorName },
      exception: {
        values: [{
          type: errorName,
          value: "Server-side exception (message, request data and stack redacted)",
          mechanism: { type: "generic", handled: true }
        }]
      }
    };
    const envelope = [
      JSON.stringify({ event_id: eventId, sent_at: new Date(now).toISOString(), dsn: target.dsn }),
      JSON.stringify({ type: "event" }),
      JSON.stringify(event)
    ].join("\n") + "\n";
    const Controller = options.AbortControllerImpl || globalThis.AbortController;
    if (typeof Controller !== "function") return false;
    const controller = new Controller();
    const setTimeoutImpl = options.setTimeoutImpl || setTimeout;
    const clearTimeoutImpl = options.clearTimeoutImpl || clearTimeout;
    const timeout = setTimeoutImpl(() => controller.abort(), Math.max(250, Math.min(2500, Number(options.timeoutMs) || 1200)));
    try {
      const response = await fetchImpl(target.envelopeUrl, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/x-sentry-envelope",
          "X-Sentry-Auth": "Sentry sentry_version=7, sentry_client=mila-server/1.0, sentry_key=" + target.publicKey
        },
        body: envelope
      });
      return Boolean(response && response.ok);
    } finally {
      clearTimeoutImpl(timeout);
    }
  } catch {
    // Error reporting must never block a response or create a second failure.
    return false;
  }
}

module.exports = { captureServerException, parseDsn };
