"use strict";

const { parsePublicDsn } = require("../api/monitoring-config");
const { fetchWithTimeout } = require("./gemini-core");

function queryDeep(req) {
  if (req?.query?.deep === "1" || req?.query?.deep === 1) return true;
  try {
    return new URL(String(req?.url || "/"), "https://mila.invalid").searchParams.get("deep") === "1";
  } catch {
    return false;
  }
}

function createHealthHandler(dependencies = {}) {
  return async function healthHandler(req, res) {
    res.setHeader?.("Cache-Control", "no-store, max-age=0");
    res.setHeader?.("X-Content-Type-Options", "nosniff");
    res.setHeader?.("Content-Type", "application/json; charset=utf-8");

    if (!["GET", "HEAD"].includes(req.method)) {
      res.setHeader?.("Allow", "GET, HEAD");
      return res.status(405).json({ status: "method_not_allowed" });
    }

    const env = dependencies.env || process.env;
    const supabaseUrl = String(env.SUPABASE_URL || "").replace(/\/+$/, "");
    const publishableKey = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || "";
    const checks = {
      supabase_config: supabaseUrl && publishableKey ? "configured" : "not_configured",
      gemini: env.GEMINI_API_KEY ? "configured" : "not_configured",
      error_monitoring: parsePublicDsn(env.GLITCHTIP_DSN) ? "enabled" : "disabled"
    };

    if (queryDeep(req) && checks.supabase_config === "configured") {
      try {
        const fetchImpl = dependencies.fetchImpl || globalThis.fetch;
        if (typeof fetchImpl !== "function") throw new Error("fetch_unavailable");
        const response = await fetchWithTimeout(
          fetchImpl,
          supabaseUrl + "/auth/v1/settings",
          { method: "GET", headers: { apikey: publishableKey, Accept: "application/json" } },
          Math.max(500, Math.min(3000, Number(dependencies.timeoutMs) || 2000))
        );
        checks.supabase_api = response.ok ? "reachable" : "unavailable";
      } catch {
        checks.supabase_api = "unavailable";
      }
    }

    const degraded = checks.supabase_config !== "configured" ||
      (Object.prototype.hasOwnProperty.call(checks, "supabase_api") && checks.supabase_api !== "reachable");
    const payload = {
      status: degraded ? "degraded" : "ok",
      app: "mila-yaelnet",
      mode: "serverless",
      environment: ["production", "preview", "development"].includes(env.VERCEL_ENV) ? env.VERCEL_ENV : "production",
      checks
    };
    if (req.method === "HEAD") return res.status(200).end();
    return res.status(200).json(payload);
  };
}

module.exports = { createHealthHandler };
