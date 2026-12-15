# Gemini Smart Learning Suite Implementation Plan

> **For agentic workers:** use this plan task-by-task. Steps require test-first implementation; each user-visible capability must remain usable without Gemini.

**Goal:** Add a Gemini-first, local-fallback smart learning layer with at least 20 practical learner capabilities while preserving Mila's current learning data and application architecture.

**Architecture:** A server-only Gemini endpoint performs task validation, Supabase authentication, database-enforced quotas, and structured Gemini requests. A browser provider client falls back to pure local algorithms. A smart-learning engine derives study plans, diagnostics, reports, weak-item rankings, and search data; a dedicated UI module integrates it into the existing dashboard.

**Tech Stack:** Vanilla JavaScript, ES modules, Node.js built-in test runner, Vercel Node Functions, Supabase Auth/Postgres RPC, Gemini Developer API generateContent, existing FSRS and adaptive engines, Playwright through GitHub Actions.

**Spec:** docs/superpowers/specs/2026-12-15-gemini-smart-learning-design.md

## Global Constraints

- Keep the existing vanilla JavaScript and Vercel/Supabase architecture.
- Keep learning data backward-compatible; no progress reset and no schema rewrite.
- Gemini key remains server-only in GEMINI_API_KEY.
- Gemini is preferred only for authenticated users; guests and failed AI calls use local behavior.
- Enforce a 20-request UTC daily quota in Postgres, never in client-only state.
- Only allow the defined educational tasks and validate every input/output.
- Never let AI change mastery, review scheduling, or saved learning answers without an explicit learner action.
- Preserve RTL Arabic, Hebrew directionality, accessibility, PWA caching, and offline startup.

## Review Focus

- Expired, malformed, or cross-user Supabase JWT: must reject AI without consuming quota or calling Gemini.
- Gemini 429/5xx/timeout/invalid JSON: must fall back locally when a local equivalent exists and never hang the UI.
- Prompt injection in Hebrew/Arabic user text: must remain data inside a fixed task prompt, not alter server policy or output contract.
- Empty, very small, or very large learning histories: local planning, readiness, heatmap, and reports must remain finite and honest.
- Guest mode and offline mode: all local capabilities must work without fetching /api/ai.

---

### Task 1: Gemini server boundary and safe client fallback

**Files:**
- Create: server/gemini-core.js
- Create: api/ai.js
- Create: static/ai-client.mjs
- Create: supabase/migrations/20261215170000_create_gemini_ai_quota.sql
- Create: tests/gemini-core.test.cjs
- Create: tests/ai-client.test.cjs
- Modify: scripts/verify-supabase-sync-postgres.mjs or add a focused PostgreSQL quota verifier and workflow step.

**Interfaces:**
- createGeminiHandler(dependencies) -> (req, res) => Promise<void>
- validateAIRequest(body) -> { ok, task, input } | { ok:false, code }
- createAIClient({ fetchImpl, getAccessToken, localFallback, timeoutMs }) with run(task, input) -> { ok, source, data, fallbackReason? }
- Public tasks: explain_word, context_examples, diagnose_answer, generate_drill, review_paragraph.
- Quota RPC: public.consume_gemini_ai_quota(); internal implementation in private.consume_gemini_ai_quota_internal().

- [ ] Write tests for method validation, allowed task validation, bounds, JWT verification, quota rejection, timeout, provider error, invalid JSON, secret redaction, and local fallback.
- [ ] Run the focused Node tests and verify the missing behavior fails for the expected reason.
- [ ] Implement the fixed task prompts and Gemini REST call using x-goog-api-key, a server-only secret, JSON output, deadline, and response validation.
- [ ] Implement the authenticated quota RPC using a private table, auth.uid(), empty search path, transaction lock, and least-privilege grants.
- [ ] Verify guest, offline, unauthenticated, over-quota, and invalid-output behavior.
- [ ] Run the full test suite and isolated PostgreSQL quota tests.

### Task 2: Pure smart-learning engine

**Files:**
- Create: static/smart-learning-engine.mjs
- Create: tests/smart-learning-engine.test.cjs

**Interfaces:**
- normalizeSmartPreferences(value, defaults?)
- classifyAnswerError(expected, actual)
- rankWeakWords(words, progress, adaptiveState, fsrsState, now)
- findConfusableWords(words, mistakes, limit?)
- buildStudyPlan(context, preferences, now)
- recommendNextAction(context, plan)
- estimateReadiness(context)
- buildSkillHeatmap(context)
- buildWeeklyReport(context, now)
- createDiagnosticQuiz(words, progress, options)
- createDailyQuiz(context, options)
- createTimedChallenge(context, options)
- searchLearningContent(query, context)
- buildCommandSuggestions(context)
- getResumeTarget(context)
- getReminderState(context, preferences, now)

- [ ] Write deterministic tests for every exported algorithm, including empty and corrupt state.
- [ ] Verify each new test fails before implementation.
- [ ] Implement pure functions with bounded loops, stable sorting, safe normalization, and no mutation.
- [ ] Verify numeric metrics are finite, sample-size aware, and labelled as estimates.
- [ ] Run the complete Node test suite.

### Task 3: Smart learning dashboard and learner onboarding

**Files:**
- Create: static/smart-learning-ui.mjs
- Create: tests/smart-learning-ui.test.cjs
- Modify: static/app.js
- Modify: index.html

**Features covered:** setup wizard, learner preferences, goal controls, next best action, daily plan, due/weak queue, resume last activity, global search, command palette, keyboard navigation, contextual help.

- [ ] Test accessible markup, action routing, safe escaping, preference validation, and keyboard behavior.
- [ ] Verify tests fail before UI integration.
- [ ] Add a smart workspace panel to the dashboard without replacing the existing dashboard content.
- [ ] Connect to existing session, persistence, navigation, and toast callbacks; never duplicate learning-state storage.
- [ ] Add keyboard-accessible global search and command palette with Escape handling and focus restoration.
- [ ] Verify the page remains usable at phone, tablet, and desktop widths.

### Task 4: Adaptive practice, diagnostics, mastery insight, and reports

**Files:**
- Modify: static/smart-learning-ui.mjs
- Modify: static/app.js
- Modify: static/style.css
- Create or modify: tests/smart-learning-ui.test.cjs
- Modify: scripts/verify-platform-browser.mjs

**Features covered:** error diagnosis, confusable-word groups, mastery heatmap, readiness estimate, diagnostic assessment, daily micro-quiz, 60-second challenge, accuracy-first mode, weekly report, adaptive goal recommendation, in-app reminders.

- [ ] Add regression tests for each mode and its completion summary.
- [ ] Connect generated/local questions only to existing known vocabulary and the existing session engine.
- [ ] Use real stored attempts, due dates, and learning events; do not infer facts not present in data.
- [ ] Make AI-only explanations optional; keep the local fallback explicit and useful.
- [ ] Verify the UI does not overwrite FSRS or adaptive scheduling from AI output.

### Task 5: Documentation, comments, offline cache, and final verification

**Files:**
- Create: docs/AI_AGENT_GUIDE.md
- Create: docs/GEMINI_SETUP.md
- Create: docs/superpowers/specs/2026-12-15-gemini-smart-learning-design.md
- Modify: static/sw.js
- Modify: .github/workflows/verify.yml
- Modify source-module headers and API comments as needed.

- [ ] Document module ownership, data contracts, test commands, quota model, Gemini secret configuration, and fallback behavior.
- [ ] Add focused inline comments around non-obvious algorithms, auth boundaries, quota checks, and persistence.
- [ ] Update the service-worker cache version and pre-cache only local modules required for offline startup.
- [ ] Run npm test, PostgreSQL quota tests, Chromium/Firefox/WebKit checks, and the PWA offline verifier in GitHub Actions.
- [ ] Inspect the PR diff for secrets, stale comments, duplicate code, direct writes to main, and accidental data migrations.
- [ ] Run a final browser smoke flow through the dashboard, search, command palette, local quiz modes, and AI fallback without a configured Gemini key.

## Acceptance Criteria

- At least 20 listed capabilities are implemented and reachable from the UI.
- Core study flows work without a Gemini key or network.
- Authenticated Gemini requests are server-side, task-allowlisted, output-validated, and quota-controlled in Postgres.
- No AI result silently changes persisted learner progress or SRS scheduling.
- Existing tests remain green; new tests cover all added modules and key failure cases.
- The docs enable a new engineer or AI coding agent to safely locate and extend each module.
