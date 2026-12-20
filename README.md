# Mila — YAELNET Learning Workspace

Mila is a browser-based Hebrew learning workspace with an Arabic right-to-left interface. It combines an official YAEL vocabulary catalogue, adaptive practice, contextual reading analysis, an expression-memorization library, and optional server-side AI assistance.

## Current product state

- The official Hebrew catalogue contains **1,400 validated entries in 18 stages**. `static/catalog.js` rejects a malformed catalogue or an unexpected record count at startup.
- Learner vocabulary, review history, adaptive state, mistakes, and study sessions are maintained separately from the read-only catalogue.
- The adaptive engine uses FSRS scheduling and supports Hebrew-to-Arabic and Arabic-to-Hebrew practice.
- The app is a PWA. Its current service-worker cache namespace is `mila-yaelnet-v88`.

## Learning modules

- `static/reading-lab.mjs`: local Hebrew passage analysis, context extraction, and exact dictionary matching after removing Hebrew vowel/cantillation marks. It is not a Hebrew morphological analyser; pasted source text stays in browser memory and is not uploaded or persisted by this module.
- `static/expression-library.js`, `static/expression-storage.js`, and `static/expression-ui.js`: a separate expression library with paragraph-level practice, word-by-word feedback, progress tracking, review scheduling, backup import/export, and cross-tab write coordination.
- **Expression-library sync status:** the current UI stores expressions locally in the browser. It does not yet sync this library between devices/accounts. The SQL migration under `supabase/migrations/20261210160000_expression_templates_sync_schema.sql` is a proposed independent database foundation and is not present in the production database yet. Do not describe the expression library as cloud-synced until a client sync adapter and its production migration are both deployed and verified.
- `static/ai-client.mjs` and `api/ai.js` / `server/gemini-core.js`: optional Gemini-backed learning tasks. The API key is server-side only. AI requests require an authenticated online session; configuration, quota, network, or response-validation failures fall back to the local learning engine.

## Persistence and account safety

- `static/storage.js` owns the vocabulary-learning state and local backup behavior.
- `sync.js`, `sync-core.mjs`, and `sync-merge-core.mjs` implement authenticated Supabase synchronization for the v4 learning-state snapshot. Account identity checks prevent one account's queued state from being uploaded to another account.
- Expression-library storage is deliberately separate from the vocabulary-learning snapshot. Changes to the expression module must not alter the existing `learning_state` schema or the vocabulary storage keys.
- Supabase migrations live in `supabase/migrations/`; database security and sync behavior are also covered by PostgreSQL integration tests.

## Server configuration

The deployed API reads private configuration from Vercel environment variables. `GEMINI_API_KEY` must contain a valid Gemini API key in the Production environment for Gemini features to respond; the browser never receives this secret. Supabase configuration is required for authenticated sync. Without the necessary AI configuration or when the AI service is unavailable, the client uses its local fallback engine.

Never place Gemini, Supabase service-role, JWT signing, or database credentials in browser code, static files, test fixtures, or Git history.

## Validation

The project uses Node's built-in test runner and Playwright browser tests.

```sh
npm test
node scripts/verify-fsrs-runtime.mjs
node scripts/verify-fsrs-browser.mjs
node scripts/verify-pwa-offline.mjs
PLAYWRIGHT_BROWSER=chromium node scripts/verify-platform-browser.mjs
PLAYWRIGHT_BROWSER=firefox node scripts/verify-platform-browser.mjs
PLAYWRIGHT_BROWSER=webkit node scripts/verify-platform-browser.mjs
```

The PostgreSQL integration script `scripts/verify-supabase-sync-postgres.mjs` expects an isolated PostgreSQL database supplied through `DATABASE_URL`; it should not be pointed at production because it creates and checks test fixtures.

A production release is not complete until the deployed Vercel deployment is confirmed to reference the intended `main` commit and its served application and service-worker assets match that commit.
