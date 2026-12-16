/**
 * Browser-side Gemini client and local fallback dispatcher.
 *
 * Responsibility: call the same-origin AI endpoint only for authenticated,
 * online users and validate the returned task result before displaying it.
 * Any transport, quota, configuration, timeout, or output error is converted
 * into a local fallback result. This module never holds or receives the
 * Gemini API key and never persists prompts or model responses.
 */
const TASKS = new Set(["explain_word", "context_examples", "diagnose_answer", "generate_drill", "review_paragraph"]);
const isRecord = value => value && typeof value === "object" && !Array.isArray(value);
const text = (value, max = 1500) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
function validateAIResult(task, data) {
  if (!isRecord(data)) return false;
  if (task === "explain_word") return text(data.meaningArabic, 500) && text(data.nuanceArabic, 500) &&
    Array.isArray(data.examples) && data.examples.length <= 4 &&
    data.examples.every(item => isRecord(item) && text(item.hebrew, 300) && text(item.arabic, 400));
  if (task === "context_examples") return Array.isArray(data.examples) && data.examples.length > 0 &&
    data.examples.length <= 4 && data.examples.every(item => isRecord(item) && text(item.hebrew, 300) && text(item.arabic, 400));
  if (task === "diagnose_answer") return text(data.summaryArabic, 800) && Array.isArray(data.errors) &&
    data.errors.length <= 20 && text(data.correctedText, 2000) &&
    data.errors.every(item => isRecord(item) && ["missing", "extra", "substitution", "order", "grammar", "spelling"].includes(item.type) &&
      text(item.explanationArabic, 500));
  if (task === "generate_drill") return Array.isArray(data.items) && data.items.length > 0 && data.items.length <= 8 &&
    data.items.every(item => isRecord(item) && text(item.question, 500) && text(item.answer, 300) && text(item.explanationArabic, 500));
  if (task === "review_paragraph") return text(data.correctedText, 2500) && text(data.feedbackArabic, 1000) &&
    Array.isArray(data.corrections) && data.corrections.length <= 30 &&
    data.corrections.every(item => isRecord(item) && text(item.original, 300) && text(item.suggestion, 300) && text(item.reasonArabic, 500));
  return false;
}

function createAIClient(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
  const getAccessToken = options.getAccessToken || (async () => null);
  const localFallback = options.localFallback || (async () => null);
  const endpoint = options.endpoint || "/api/ai";
  const timeoutMs = Math.max(1000, Math.min(30000, Number(options.timeoutMs) || 12000));
  const isOnline = options.isOnline || (() => globalThis.navigator?.onLine !== false);

  async function fallback(task, input, reason) {
    try {
      const data = await localFallback(task, input, reason);
      return data === null || data === undefined
        ? { ok: false, source: "local", error: "local_fallback_unavailable", fallbackReason: reason }
        : { ok: true, source: "local", data, fallbackReason: reason };
    } catch {
      return { ok: false, source: "local", error: "local_fallback_failed", fallbackReason: reason };
    }
  }

  /**
   * Run one fixed educational task. No free-form system prompt is accepted.
   * Returns a source label so the UI can distinguish Gemini from local output.
   */
  async function run(task, input) {
    if (!TASKS.has(task)) return { ok: false, source: "local", error: "unsupported_task" };
    if (!isOnline()) return fallback(task, input, "offline");
    let token = null;
    try { token = await getAccessToken(); } catch { /* unauthenticated state falls back locally */ }
    if (typeof token !== "string" || !token.trim()) return fallback(task, input, "guest_or_unauthenticated");
    if (typeof fetchImpl !== "function") return fallback(task, input, "fetch_unavailable");

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timeout = null;
    try {
      const request = fetchImpl(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ task, input }),
        ...(controller ? { signal: controller.signal } : {})
      });
      const response = controller
        ? await Promise.race([
            request,
            new Promise((_, reject) => {
              timeout = setTimeout(() => {
                controller.abort();
                reject(new Error("AI request timed out"));
              }, timeoutMs);
            })
          ])
        : await request;
      if (!response?.ok) {
        const reason = response?.status === 429 ? "quota_exceeded"
          : response?.status === 503 ? "ai_unavailable"
            : response?.status === 401 ? "session_expired" : "provider_http_error";
        return await fallback(task, input, reason);
      }
      let payload;
      try { payload = await response.json(); } catch { return await fallback(task, input, "invalid_json"); }
      if (!isRecord(payload) || payload.ok !== true || payload.source !== "gemini" ||
          !validateAIResult(task, payload.data)) return await fallback(task, input, "invalid_ai_output");
      return { ok: true, source: "gemini", data: payload.data };
    } catch (error) {
      const reason = error?.name === "AbortError" || /timed out|aborted/i.test(error?.message || "")
        ? "timeout" : "network_or_provider_error";
      return await fallback(task, input, reason);
    } finally {
      if (timeout !== null) clearTimeout(timeout);
    }
  }

  return Object.freeze({ run, validateAIResult });
}

export { createAIClient, validateAIResult };
