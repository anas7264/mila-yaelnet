# Gemini-Powered Smart Learning Suite — Design

**Date:** 2026-12-15  
**Status:** Approved by the product owner in conversation.  
**Project:** Mila YAELNet (Arabic RTL, Hebrew learning, vanilla JavaScript, Vercel, Supabase).

## Intent

Turn Mila from a collection of study pages into a guided learning workspace. The system should help a learner decide what to do next, understand why they are making mistakes, practice weak material efficiently, and judge progress without inventing an official YAELNet score.

The AI provider is **Google Gemini API**. Gemini is the preferred path for supported pedagogical tasks when the server has a valid secret and the authenticated learner is within quota. The existing deterministic Mila engines remain a first-class fallback, not a reduced or broken mode.

## Product scope: at least 20 useful capabilities

1. First-use setup wizard for current level, available study minutes, and target date.
2. Persistent learner profile with an editable daily target and study preferences.
3. "Best next action" recommendation with a human-readable reason.
4. Daily study plan that fits the available time.
5. Unified queue for due, weak, new, and recently-missed words.
6. Ranking of weak vocabulary using actual attempts, errors, FSRS due dates, and recency.
7. Confusable-word groups based on observed wrong-answer substitutions.
8. Error diagnosis for omissions, extra tokens, word-order changes, and lexical substitutions.
9. Skill/mastery heatmap by learning stage and practice direction.
10. Readiness estimate with coverage, accuracy, recent consistency, sample size, and explicit confidence caveats.
11. Short diagnostic assessment that samples across stages and directions.
12. Daily micro-quiz derived from due and weak words.
13. 60-second retrieval challenge.
14. Accuracy-first practice mode with no speed pressure.
15. Gemini Arabic explanation of Hebrew words and nuanced meanings.
16. Gemini contextual example generation with Arabic translations.
17. Gemini feedback on a learner's Hebrew answer, constrained to the supplied target.
18. Gemini generation of targeted practice questions, validated before display.
19. Weekly learning report based on actual stored events.
20. Adaptive goal suggestions based on recent completion, not arbitrary streak pressure.
21. Global search across Hebrew words, Arabic meanings, stages, and saved expressions.
22. Command palette for common actions and keyboard navigation.
23. Continue-learning shortcut that resumes the last valid study context.
24. Quiet in-app reminder for due reviews and unfinished daily goals.
25. Contextual help that explains the current tool without forcing a tutorial.

Existing features such as bidirectional practice, FSRS reviews, flashcards, matching, and expression memorization must be reused rather than duplicated.

## Architecture

### 1. Provider path

- Browser calls a same-origin endpoint: POST /api/ai.
- The server validates the request against an allowlist of educational tasks and per-task input contracts.
- The server validates the Supabase access token against Supabase Auth; client-supplied user IDs are never trusted.
- The server atomically consumes a per-user daily quota through a private Postgres table and a narrowly granted RPC.
- The server calls the Gemini Developer API with the x-goog-api-key header and a server-only GEMINI_API_KEY.
- The model is configurable through GEMINI_MODEL; the server default is gemini-3.8-flash as documented on 2026-12-15.
- Gemini output uses JSON mode and is parsed and validated before it reaches the client.
- No arbitrary browser prompt is forwarded to Gemini. The server owns task-specific instructions and output schemas.

### 2. Local fallback path

static/ai-client.mjs exposes one stable API. It tries the server only when the user has a valid session and AI is configured. Missing credentials, guest mode, offline state, timeouts, quota exhaustion, provider rejection, malformed JSON, or invalid output all result in a documented local fallback when one exists.

The local engine derives outputs only from Mila's existing catalog and learning state. It never fabricates a dictionary meaning, grammatical rule, or official score. It may state that a particular AI-only capability is unavailable offline and offer the nearest deterministic activity.

### 3. Learning intelligence

static/smart-learning-engine.mjs is a pure module. It receives normalized learner data and returns plans, priorities, diagnostics, reports, readiness estimates, and search results. It must not mutate the source learning state or store personal data itself.

static/smart-learning-ui.mjs owns the smart workspace widgets and interactions. The existing static/app.js remains the application shell and supplies controlled callbacks for navigation, session creation, persistence, and toast feedback.

### 4. Persistence

- Existing learner progress stays in the current state object and established Supabase sync pipeline.
- New preferences are stored in a versioned, bounded settings.smartLearning object so they follow existing backup and sync behavior.
- Search text, open overlays, and transient AI response text are not synced.
- No migration may reset or rewrite learner progress.

### 5. Gemini usage quota

- AI requests require an authenticated Supabase user. Guest accounts continue to use local learning features.
- A private private.gemini_ai_usage table stores only user ID, UTC date, request count, and last-request time; it stores no prompt or response.
- private.consume_gemini_ai_quota_internal performs an atomic per-user check/update under a transaction advisory lock.
- The public RPC is SECURITY INVOKER; it delegates to the private SECURITY DEFINER function. The private function has an empty search path, checks auth.uid(), and has EXECUTE revoked from API roles.
- The initial policy is 20 requests per UTC day per user, with a short per-user cooldown. The limit is enforced in SQL and cannot be raised by the browser.
- No service-role key is used by the browser or API route.

## Safety, integrity, and reliability rules

- Never put GEMINI_API_KEY in source files, HTML, client bundles, localStorage, logs, issue bodies, or test fixtures.
- Do not send email addresses, auth tokens, account IDs, full learning histories, or unrelated personal data to Gemini.
- Send only the minimum word/expression/answer context required for the requested action.
- Use request and response size caps, a bounded timeout, output-token limits, no unbounded retry loop, and no server-side prompt history.
- Validate every model response against an allowlisted schema. Ignore any model output that fails validation.
- AI suggestions do not automatically mark words as mastered, change FSRS scheduling, alter a learner's stored answers, or overwrite an expression. The learner remains in control.
- Display whether the result came from Gemini or the local engine, and explain fallback when useful.
- Readiness is a learning indicator, never a predicted official exam score. Display confidence and sample size.
- Search, command palette, timers, reminders, and local review continue to work without Gemini and without network access.
- Keep Arabic RTL layout, Hebrew directionality, keyboard access, reduced-motion behavior, and mobile usability.
- Preserve the vanilla JS architecture and existing browser/PWA compatibility.

## Code-comment and documentation contract

Every new module starts with a concise module header describing its responsibility, public contract, dependencies, and non-goals. Public functions document inputs, outputs, side effects, and failure behavior. Non-obvious security boundaries, fallback decisions, persistence choices, data migrations, and algorithms receive comments explaining why, not narrating the obvious line of code.

Avoid noisy comments, comments that merely restate code, stale TODOs, and unsupported promises. Keep docs/AI_AGENT_GUIDE.md current with the dependency map, test commands, data ownership, security boundaries, extension points, and rules for safe future changes.

## Non-goals

- Do not replace the existing vocabulary or expression engines.
- Do not make Gemini mandatory for core learning.
- Do not create a public anonymous Gemini proxy.
- Do not store prompts or model responses in learner history by default.
- Do not present AI-generated language feedback as an official YAELNet grade.
- Do not add a new framework or paid service beyond Gemini.
