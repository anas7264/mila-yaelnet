# Mila — YAELNET Learning Workspace

Mila is a browser-based Hebrew vocabulary workspace with Arabic RTL interface. The production workspace has been fully reset and currently ships with **no built-in vocabulary**.

## Current reset state

- The base catalog, expanded vocabulary, academic vocabulary, and generated learning stages are empty.
- The vocabulary library, favorites, mastered flags, review schedules, mistakes, study sessions, daily counters, adaptive recall queue, and custom-word entries were reset.
- The learning UI remains available. You can add new personal words or import a new word list from the library page.
- Adaptive recall is disabled until the learner adds words; it no longer displays sample vocabulary.
- The two existing Supabase login accounts were preserved. Account identities and authentication were not deleted.

## Data reset and sync safety

The production reset is recorded in `supabase/migrations/20261208124500_require_learning_sync_schema_v3.sql`.

- `public.learning_state` retains one row per existing account, but each row now contains the canonical empty localStorage snapshot, schema version `3`, and an incremented revision.
- `private.learning_mutations` was cleared.
- A validated database constraint accepts only schema version `3`, so both v1 and v2 browser builds are rejected and cannot restore pre-reset progress or vocabulary.
- The current sync client submits schema version `3`.
- On the first visit to the v3 full vocabulary purge, the browser removes the old `mila-yaelnet-*` learning keys and `__mila_sync_*` metadata/backups. Supabase authentication tokens and unrelated site storage are preserved.
- The service-worker cache was bumped to `mila-yaelnet-v53`, invalidating the previous cached app shell and vocabulary data.

## Application structure

- `index.html`: Arabic RTL shell, first-load reset, and application bootstrap.
- `static/catalog.js`: empty built-in stage catalog.
- `static/expanded-vocabulary.js`: empty expanded-vocabulary API.
- `static/academic-stage-data.js`: empty academic-vocabulary API.
- `static/stage-vocabulary.js`: zero-stage compatibility module.
- `static/storage.js`: browser learning state, personal vocabulary, and backup support.
- `sync.js`, `sync-core.mjs`, and `sync-merge-core.mjs`: authenticated Supabase sync and merge logic.
- `supabase/migrations/`: database migrations.

## Validation

The project uses Node's built-in test runner plus Playwright smoke checks for Chromium, Firefox, and WebKit. The reset smoke test verifies stale local progress/backups are removed, the authentication token is preserved, all bundled vocabulary sources remain empty, and adaptive recall cannot start until new words are added.

Run the repository test suite with:

```sh
npm test
```

The live app is deployed on Vercel; the Supabase project remains the existing production backend.
