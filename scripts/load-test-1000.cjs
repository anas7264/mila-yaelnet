#!/usr/bin/env node
"use strict";

const { performance } = require("node:perf_hooks");

function option(name, fallback) {
  const prefix = "--" + name + "=";
  const value = process.argv.find(arg => arg.startsWith(prefix));
  return value ? value.slice(prefix.length) : fallback;
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const index = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[index].toFixed(1));
}

async function main() {
  const baseUrl = option("base-url", process.env.BASE_URL || "https://mila-yaelnet-vocabulary.vercel.app");
  const endpoint = option("endpoint", "/health");
  const vus = Number(option("vus", "1000"));
  const timeoutMs = Number(option("timeout-ms", "10000"));
  const allowProduction = process.argv.includes("--allow-production");
  const url = new URL(endpoint, baseUrl);

  if (!/^https?:$/.test(url.protocol)) throw new Error("base-url must use HTTP or HTTPS.");
  if (url.origin !== new URL(baseUrl).origin) throw new Error("endpoint must remain on the selected origin.");
  if (!Number.isSafeInteger(vus) || vus < 1 || vus > 1000) throw new Error("--vus must be between 1 and 1000.");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 60000) throw new Error("--timeout-ms must be between 500 and 60000.");
  if (url.hostname.endsWith(".vercel.app") && !allowProduction) {
    throw new Error("Vercel load tests require the explicit --allow-production flag.");
  }
  if (typeof fetch !== "function" || typeof AbortController !== "function") {
    throw new Error("Node.js with global fetch and AbortController is required.");
  }

  const results = new Array(vus);
  const start = performance.now();
  await Promise.all(Array.from({ length: vus }, async (_, index) => {
    const controller = new AbortController();
    const requestStart = performance.now();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method: "GET",
        cache: "no-store",
        redirect: "manual",
        headers: {
          Accept: "application/json",
          "Cache-Control": "no-cache",
          "User-Agent": "Mila-Load-Test/1.0"
        },
        signal: controller.signal
      });
      await response.arrayBuffer();
      results[index] = {
        status: response.status,
        durationMs: performance.now() - requestStart,
        error: response.status >= 400 ? "http_" + response.status : null
      };
    } catch (error) {
      results[index] = {
        status: 0,
        durationMs: performance.now() - requestStart,
        error: error?.name === "AbortError" ? "timeout" : "network_error"
      };
    } finally {
      clearTimeout(timeout);
    }
  }));
  const elapsedMs = performance.now() - start;
  const durations = results.map(item => item.durationMs);
  const statusCounts = {};
  const errorCounts = {};
  for (const item of results) {
    const key = String(item.status);
    statusCounts[key] = (statusCounts[key] || 0) + 1;
    if (item.error) errorCounts[item.error] = (errorCounts[item.error] || 0) + 1;
  }
  const failures = results.filter(item => item.status === 0 || item.status >= 400).length;
  const report = {
    test: "single read-only HTTP request per virtual user",
    target: url.origin + url.pathname,
    virtualUsers: vus,
    requests: results.length,
    elapsedMs: Number(elapsedMs.toFixed(1)),
    requestsPerSecond: Number((results.length / (elapsedMs / 1000)).toFixed(1)),
    latencyMs: {
      p50: percentile(durations, 50),
      p95: percentile(durations, 95),
      p99: percentile(durations, 99),
      max: Number(Math.max(...durations).toFixed(1))
    },
    statusCounts,
    errorCounts,
    failures,
    scope: "No login, database writes, realtime subscriptions, AI calls or learner data."
  };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (failures > 0) process.exitCode = 1;
}

main().catch(error => {
  process.stderr.write(String(error?.message || error) + "\n");
  process.exitCode = 1;
});
