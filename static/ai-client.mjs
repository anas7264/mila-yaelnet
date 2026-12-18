/**
 * Browser-side Gemini client and local fallback dispatcher.
 *
 * Responsibility: call the same-origin AI endpoint only for authenticated,
 * online users and validate the returned task result before displaying it.
 * Any transport, quota, configuration, timeout, or output error is converted
 * into a local fallback result. This module never holds or receives the
 * Gemini API key and never persists prompts or model responses.
 */
const TASKS = new Set(["explain_word", "context_examples", "diagnose_answer", "generate_drill", "review_paragraph", "study_coach", "review_essay", "contrast_words", "reading_comprehension", "essay_plan"]);
const isRecord = value => value && typeof value === "object" && !Array.isArray(value);
const text = (value, max = 1500) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
function validateAIResult(task, data, input = {}) {
  if (!isRecord(data)) return false;
  if (task === "explain_word") return text(data.meaningArabic, 500) && text(data.nuanceArabic, 500) &&
    Array.isArray(data.examples) && data.examples.length <= 4 &&
    data.examples.every(item => isRecord(item) && text(item.hebrew, 300) &&
      item.hebrew.includes(input.wordHebrew) && text(item.arabic, 400));
  if (task === "context_examples") return Array.isArray(data.examples) && data.examples.length > 0 &&
    data.examples.length <= 4 && data.examples.every(item => isRecord(item) && text(item.hebrew, 300) &&
      item.hebrew.includes(input.wordHebrew) && text(item.arabic, 400));
  if (task === "diagnose_answer") return text(data.summaryArabic, 800) && Array.isArray(data.errors) &&
    data.errors.length <= 20 && text(data.correctedText, 2000) &&
    data.errors.every(item => isRecord(item) && ["missing", "extra", "substitution", "order", "grammar", "spelling"].includes(item.type) &&
      text(item.explanationArabic, 500));
  if (task === "generate_drill") {
    const suppliedWords = Array.isArray(input.words) ? input.words.filter(word => typeof word === "string" && word.trim()) : [];
    return Array.isArray(data.items) && data.items.length > 0 && data.items.length <= 8 &&
      data.items.every(item => isRecord(item) && text(item.question, 500) && text(item.answer, 300) &&
        (!suppliedWords.length || suppliedWords.some(word => item.answer.includes(word))) && text(item.explanationArabic, 500));
  }
  if (task === "review_paragraph") {
    const learnerText = typeof input.learnerText === "string" ? input.learnerText : "";
    return text(data.correctedText, 2500) && text(data.feedbackArabic, 1000) &&
      Array.isArray(data.corrections) && data.corrections.length <= 30 &&
      data.corrections.every(item => isRecord(item) && text(item.original, 300) &&
        learnerText.includes(item.original) && text(item.suggestion, 300) && text(item.reasonArabic, 500));
  }
  if (task === "contrast_words") return ["differenceArabic", "wordAUsageArabic", "wordBUsageArabic", "memoryTipArabic"].every(key => text(data[key], 700));
  if (task === "reading_comprehension") {
    const items = Array.isArray(data.items) ? data.items : [];
    return items.length >= 1 && items.length <= 4 && items.every(item =>
      isRecord(item) && text(item.questionHebrew, 400) && /[א-ת]/u.test(item.questionHebrew) &&
      text(item.answerHebrew, 240) && /[א-ת]/u.test(item.answerHebrew) &&
      text(item.evidenceHebrew, 500) && typeof input.sourceText === "string" && input.sourceText.includes(item.evidenceHebrew) &&
      item.evidenceHebrew.includes(item.answerHebrew) && input.sourceText.includes(item.answerHebrew) &&
      text(item.explanationArabic, 600));
  }
  if (task === "essay_plan") {
    const paragraphs = Array.isArray(data.paragraphs) ? data.paragraphs : [];
    const roles = ["introduction", "support_one", "support_two", "conclusion"];
    return text(data.thesisIdeaArabic, 800) && paragraphs.length === 4 &&
      new Set(paragraphs.map(item => item?.role)).size === 4 && roles.every(role => paragraphs.some(item => item?.role === role)) &&
      paragraphs.every(item => isRecord(item) && text(item.purposeArabic, 400) &&
        text(item.guidingQuestionArabic, 300) &&
        item.phraseHebrew === ({ introduction: "לדעתי,", support_one: "ראשית,", support_two: "בנוסף לכך,", conclusion: "לסיכום," })[item.role]) &&
      text(data.nextStepArabic, 300);
  }
  if (task === "study_coach") {
    const allowedActions = ["practice_due", "practice_weak", "open_reading_lab", "open_library", "write_essay", "none"];
    const weakWords = new Set((Array.isArray(input.weakWords) ? input.weakWords : []).map(item => item?.he));
    return text(data.answerArabic, 1200) &&
      Array.isArray(data.steps) && data.steps.length <= 3 && data.steps.every(item => text(item, 180)) &&
      allowedActions.includes(data.suggestedAction) &&
      typeof data.suggestedWordHebrew === "string" && data.suggestedWordHebrew.length <= 120 &&
      (!data.suggestedWordHebrew || weakWords.has(data.suggestedWordHebrew)) &&
      ["low", "medium", "high"].includes(data.confidence);
  }
  if (task === "review_essay") {
    const essay = typeof input.essayText === "string" ? input.essayText : "";
    const allowed = ["content", "organization", "vocabulary", "grammar"];
    const criteria = Array.isArray(data.criteria) ? data.criteria : [];
    const names = criteria.map(item => item?.criterion);
    return text(data.summaryArabic, 1000) && criteria.length === 4 &&
      new Set(names).size === 4 && allowed.every(name => names.includes(name)) &&
      criteria.every(item => isRecord(item) && ["strong", "developing", "needs_work"].includes(item.status) && text(item.feedbackArabic, 400)) &&
      Array.isArray(data.strengths) && data.strengths.length <= 3 && data.strengths.every(item => text(item, 200)) &&
      Array.isArray(data.corrections) && data.corrections.length <= 6 &&
      data.corrections.every(item => isRecord(item) && text(item.original, 180) && essay.includes(item.original) &&
        text(item.suggestion, 180) && text(item.reasonArabic, 400)) &&
      text(data.nextStep, 220);
  }
  return false;
}

function createAIClient(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
  const getAccessToken = options.getAccessToken || (async () => null);
  const localFallback = options.localFallback || (async () => null);
  const endpoint = options.endpoint || "/api/ai";
  const timeoutMs = Math.max(1000, Math.min(30000, Number(options.timeoutMs) || 12000));
  const isOnline = options.isOnline || (() => globalThis.navigator?.onLine !== false);
  // Successful Gemini replies are cached only in this page's memory for a short
  // period. This avoids duplicate button presses and repeated paid calls without
  // storing learner prompts or results in localStorage, IndexedDB, or the cloud.
  const responseCache = new Map();
  const inFlight = new Map();
  // Cache entries and pending requests belong to one authenticated browser
  // session. A logout, account switch, or unavailable session invalidates both.
  let activeSessionToken = null;
  let sessionGeneration = 0;
  const CACHE_TTL_MS = Math.max(30_000, Math.min(10 * 60_000, Number(options.cacheTtlMs) || 5 * 60_000));
  const CACHE_LIMIT = 24;
  const cloneResult = result => {
    try { return JSON.parse(JSON.stringify(result)); }
    catch { return result; }
  };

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
  async function execute(task, input, token) {
    if (!isOnline()) return fallback(task, input, "offline");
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
      let payload = null;
      try { payload = await response?.json?.(); } catch { /* handled below */ }
      if (!response?.ok) {
        const providerReason = ["ai_not_configured", "quota_service_unavailable", "daily_ai_quota_exceeded",
          "provider_rate_limited", "provider_timeout", "provider_network_error", "provider_unavailable"].includes(payload?.error)
          ? payload.error : null;
        const reason = providerReason ||
          (response?.status === 429 ? "quota_exceeded"
            : response?.status === 503 ? "ai_unavailable"
              : response?.status === 401 ? "session_expired" : "provider_http_error");
        return fallback(task, input, reason);
      }
      if (!isRecord(payload) || payload.ok !== true || payload.source !== "gemini" ||
          !validateAIResult(task, payload.data, input)) return fallback(task, input, "invalid_ai_output");
      return {
        ok: true, source: "gemini", data: payload.data,
        ...(Number.isFinite(payload.quota?.remaining) ? { quota: { remaining: payload.quota.remaining } } : {})
      };
    } catch (error) {
      const reason = error?.name === "AbortError" || /timed out|aborted/i.test(error?.message || "")
        ? "timeout" : "network_or_provider_error";
      return fallback(task, input, reason);
    } finally {
      if (timeout !== null) clearTimeout(timeout);
    }
  }

  async function run(task, input) {
    if (!TASKS.has(task)) return { ok: false, source: "local", error: "unsupported_task" };
    if (!isRecord(input)) return { ok: false, source: "local", error: "invalid_input" };

    let token = null;
    try { token = await getAccessToken(); } catch { /* treat token lookup failure as signed out */ }
    token = typeof token === "string" && token.trim() ? token : null;

    if (token !== activeSessionToken) {
      activeSessionToken = token;
      sessionGeneration += 1;
      responseCache.clear();
      inFlight.clear();
    }
    if (!token) return fallback(task, input, isOnline() ? "guest_or_unauthenticated" : "offline");

    let key;
    try { key = task + ":" + JSON.stringify(input); }
    catch { return fallback(task, input, "invalid_input"); }
    const now = Date.now();
    const cached = responseCache.get(key);
    if (cached && cached.expiresAt > now) {
      responseCache.delete(key);
      responseCache.set(key, cached);
      return cloneResult(cached.result);
    }
    if (cached) responseCache.delete(key);
    if (inFlight.has(key)) return cloneResult(await inFlight.get(key));

    const generation = sessionGeneration;
    let promise;
    promise = execute(task, input, token).then(async result => {
      // Re-read the active session after the network round-trip. This catches a
      // logout/account switch even when no second AI request has started yet.
      let latestToken = null;
      try { latestToken = await getAccessToken(); } catch { /* fail closed below */ }
      latestToken = typeof latestToken === "string" && latestToken.trim() ? latestToken : null;
      if (generation !== sessionGeneration || latestToken !== token) {
        if (latestToken !== activeSessionToken) {
          activeSessionToken = latestToken;
          sessionGeneration += 1;
          responseCache.clear();
          inFlight.clear();
        }
        return { ok: false, source: "local", error: "session_changed", fallbackReason: "session_changed" };
      }
      if (result?.ok === true && result.source === "gemini") {
        responseCache.set(key, { result: cloneResult(result), expiresAt: Date.now() + CACHE_TTL_MS });
        while (responseCache.size > CACHE_LIMIT) responseCache.delete(responseCache.keys().next().value);
      }
      return result;
    }).finally(() => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    });
    inFlight.set(key, promise);
    return cloneResult(await promise);
  }

  return Object.freeze({ run, validateAIResult });
}

export { createAIClient, validateAIResult };
