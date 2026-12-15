# Mila YAELNet — AI Agent and Developer Guide

This guide is the maintenance entry point for future developers and coding agents. Read it before changing learning state, synchronization, review scheduling, or AI behavior.

## Runtime map

- \`index.html\`: document shell and ordered bootstrap. FSRS must be ready before \`static/app.js\` starts.
- \`static/app.js\`: application state, navigation, session lifecycle, local persistence, dashboard rendering, and event delegation. Keep this as the integration shell; avoid placing new domain algorithms here.
- \`static/catalog.js\` / \`static/word-index.js\`: canonical vocabulary catalogue and indexed lookup.
- \`static/storage.js\`: versioned local learning state, backup serialization, validation, and migration.
- \`static/fsrs-engine.mjs\`: canonical spaced-repetition adapter. Do not implement a second word scheduler.
- \`static/adaptive-engine.js\` / \`static/adaptive-ui.js\`: adaptive vocabulary practice and its isolated progress namespace.
- \`static/smart-learning-engine.mjs\`: pure local algorithms: plans, error analysis, weakness ranking, readiness estimate, heatmap, quizzes, report, search, and reminders.
- \`static/ai-client.mjs\`: fixed-task browser client, authentication-aware requests, output validation, and local fallback.
- \`server/gemini-core.js\`: server-only Gemini request validation, Supabase token verification, quota enforcement, prompt construction, and response validation.
- \`api/ai.js\`: Vercel server function entry point. Never import it into browser code.
- \`static/smart-learning-ui.mjs\`: user-facing smart-learning panels, onboarding, command palette, and AI-assisted study tools.
- \`sync.js\` / \`sync-core.mjs\` / \`sync-merge-core.mjs\`: account-scoped cloud synchronization and conflict-safe merge. New persistent preferences belong inside the existing settings object.
- \`static/sw.js\`: PWA cache. Bump the cache version whenever the offline shell or a versioned module changes.

## Data ownership

- The main learning state is owned by \`static/app.js\` and serialized by \`static/storage.js\`.
- Adaptive progress is separately owned by \`static/adaptive-ui.js\` / \`static/adaptive-engine.js\` under localStorage key \`mila-yaelnet-adaptive-v1\`.
- Expression-library records are separately owned by \`static/expression-storage.js\` and the expression library modules.
- Smart preferences are versioned under \`state.settings.smartLearning\`; do not create a second copy of word mastery, answer history, or FSRS state.
- Transient UI state, query text, prompts, and Gemini responses are not backup/sync data by default.
- Do not write directly to localStorage from a UI module. Pass persistence changes through the application callback and existing storage path.

## Gemini security boundary

1. Browser requests only \`POST /api/ai\` with a fixed task ID and bounded input.
2. The API validates the bearer token against Supabase Auth. A client-supplied user ID is not an identity.
3. The API calls \`public.consume_gemini_ai_quota()\`; quota is atomic and enforced in Postgres.
4. Gemini is called server-side with \`x-goog-api-key\` and the server-only \`GEMINI_API_KEY\`.
5. Only structured output that passes a task-specific validator is returned.
6. Guests, offline users, missing-key deployments, quota errors, timeouts, and malformed responses use the local fallback when one exists.
7. AI output must never mutate mastery, FSRS cards, saved answers, or expression text automatically.

Never put an API key, access token, service-role key, prompt history, or generated response in source control, browser storage, logs, analytics, or test fixtures. Do not expand the API into a generic chat/proxy endpoint.

## Coding and comment conventions

- Each new module begins with a short header describing responsibility, public contract, dependencies, and non-goals.
- Public functions document input/output shape and side effects where they are not self-evident.
- Comment security boundaries, fallback decisions, algorithm trade-offs, and persistence ownership. Explain *why*, not each line.
- Do not leave stale TODOs, comments promising unimplemented behavior, or comments that merely restate code.
- Validate any data crossing module, storage, network, or model boundaries.
- Prefer small pure functions and dependency injection over coupling UI logic to global browser state.
- Do not use AI-generated explanations as dictionary facts unless they are clearly labelled as AI suggestions.

## Verification

Run all of these through GitHub Actions before merging:

- \`npm test\`: Node syntax and full \`tests/*.test.cjs\` suite.
- \`node scripts/verify-supabase-sync-postgres.mjs\`: sync, RLS, and quota RPC tests against the isolated PostgreSQL 17 service.
- \`node scripts/verify-fsrs-runtime.mjs\`: pinned FSRS runtime compatibility.
- \`node scripts/verify-fsrs-browser.mjs\`: browser module loading and FSRS lifecycle.
- \`node scripts/verify-platform-browser.mjs\`: platform navigation, sessions, browser, and responsive smoke.
- \`node scripts/verify-pwa-offline.mjs\`: cached shell and offline startup.
- Chromium, Firefox, and WebKit matrix jobs must pass.

A test result from an earlier commit does not verify a later change. Review the latest workflow run for the current PR head SHA.

## Safe extension points

- Add new deterministic study calculations to \`smart-learning-engine.mjs\` and cover them with unit tests.
- Add an AI-assisted task only by extending the task allowlist, bounded input validator, fixed prompt, server output validator, browser output validator, and local fallback together.
- Add dashboard widgets to \`smart-learning-ui.mjs\`; use callbacks supplied by \`app.js\` to navigate or begin sessions.
- Add persistent user settings only through \`state.settings.smartLearning\` and the existing persistence/sync pipeline.
- Add service-worker cache entries only for same-origin assets required to boot or use the corresponding offline feature.
- If a feature cannot be demonstrated without Gemini, make the unavailability visible and provide a useful local alternative where the underlying data supports it.
