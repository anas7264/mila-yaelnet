# Mila — YAELNET Learning Studio

Mila is a browser-based Hebrew vocabulary and YAELNET learning workspace. The current release is served as a static Vercel application; learning progress and account synchronization remain client-side and use the existing Supabase project.

## Current release

- Main vocabulary workspace with stages, custom vocabulary, review, analytics, and settings.
- 377 former academic terms moved into five official learning stages (general academic vocabulary, mathematics and physics, electrical engineering, computing, and academic verbs/adjectives). 370 unique entries become stage words; entries already present in earlier stages or duplicated within the academic set are merged into their existing canonical word.
- 1,050 supplied vocabulary entries across 21 thematic groups, integrated into the main library, custom practice, typed answers, and adaptive recall. Repeated Hebrew headwords are consolidated into one trainable entry while their topic tags and distinct glosses are retained.
- 1,250 additional unique Hebrew headwords arranged in 10 progressive learning stages (from daily vocabulary to advanced reading and analytical expressions). The new stages are part of the official stage path, independent stage quizzes, progress, mistakes, review, and adaptive practice.
- Adaptive active recall in both directions: Hebrew → Arabic and Arabic → Hebrew.
- FSRS-7 long-term spaced repetition through the pinned `ts-fsrs@6.0.1` engine, with independent Hebrew → Arabic and Arabic → Hebrew cards.
- A separate adaptive short-term retry queue (2–4 intervening questions, at most 3 retries per word per cycle); it does not replace or overwrite FSRS scheduling.
- Resumable adaptive sessions with duplicate/stale answer protection.
- Adaptive answers update the canonical learning progress, daily goal, general review/mistakes, and session analytics across every stage, including the former academic vocabulary.
- The one-time academic-progress migration maps old academic IDs to canonical stage-word IDs, merges overlapping counters without double-counting shared adaptive answers, and records a migration marker in the main store. The original academic storage key is retained.

## Data and synchronization

The browser uses these local storage namespaces:

- `mila-yaelnet-studio-v3` — canonical progress, mistakes, daily goal, sessions, settings, and adaptive idempotency ledger.
- `mila-yaelnet-academic-v1` — retained as a read-only legacy source until its progress has been migrated into the main stage progress store. It is not deleted, so the original academic records remain recoverable.
- `mila-yaelnet-adaptive-v1` — direction-specific adaptive scheduling and resumable queue.

The existing Supabase snapshot synchronizer includes all keys beginning with `mila-yaelnet-`. It uses the existing `public.learning_state` table and `sync_learning_state` RPC. This PR hardens that existing RPC boundary, mutation idempotency, and private-schema default privileges; it does not introduce a competing sync client or a replacement learning-state table. SQL migrations must be reviewed and applied independently of a frontend deployment.

The Supabase publishable key in `sync-config.js` is a browser key; never put a service-role key or other secret in client files.

## Hosting

The current Vercel release is static:

- `index.html` is the application entry point.
- `vercel.json` maps `/manifest`, `/sw.js`, and `/health` to their static assets.
- Browser-side synchronization connects directly to Supabase.
- No Flask runtime or server-side API is required by the current client.

The earlier Flask deployment wrapper served the browser assets. The current release replaces that serving layer with Vercel static hosting; it does not modify the Supabase data model.

## Content and limitations

The 377 former academic terms are represented in five official stages. After normalized deduplication, 370 unique academic headwords are added as stage words; overlapping entries preserve their additional Arabic gloss and group metadata on the existing canonical word. The additional 1,050 entries remain organized into 21 thematic groups. Neither collection has undergone a complete independent linguistic/editorial review. The adaptive evaluator accepts normalized exact forms and explicitly listed aliases; it does not infer morphology, synonyms, or typo corrections.

Long-term review intervals are calculated by FSRS-7. The adaptive engine retains a separate bounded short-term retry queue for practice-session flow; it is not a second long-term scheduler. Contextual prompts, written production, validated morphology, and advanced analytics remain outside this release.

## Verification

Install the exact FSRS runtime used by the application, then run the Node test suite:

```bash
npm install --no-save --package-lock=false ts-fsrs@6.0.1
npm test
```

The suite uses Node's built-in test runner. It includes deterministic merge properties that replay through the real pinned FSRS engine, a 1,000-review two-device stress case, persistence and backup validation, migration checks, and application regressions. The CI workflow additionally runs browser compatibility, offline PWA, FSRS browser-runtime, and isolated PostgreSQL integration checks. Those local browser/database checks require their respective pinned test dependencies and browser/PostgreSQL runtimes.

## Browser error monitoring

The app includes an optional, privacy-filtered GlitchTip integration. It is disabled until a valid project DSN is configured.

1. Create a JavaScript project in your GlitchTip organization and copy its **project DSN** from Project Settings.
2. In Vercel, open the `mila-yaelnet-vocabulary` project's Environment Variables and add `GLITCHTIP_DSN` for Production. Add it for Preview only if preview errors should also be reported.
3. Redeploy the relevant environment. The browser loads the pinned Sentry-compatible SDK only when the server-side config endpoint confirms a valid HTTPS DSN.

The DSN is a public client key, not an admin token. The browser integration reports uncaught JavaScript errors, unhandled promise rejections, and selected caught application failures. It does not enable session replay, performance tracing, console/log collection, or automatic user tracking. Before sending, the integration removes request and user objects, breadcrumbs, extras, and redacts common email, password, bearer-token, JWT, and secret patterns. A missing DSN, blocked SDK, or offline connection does not block app startup or local learning.

GlitchTip hosted Free currently includes up to 1,000 events per month and 30 days of event retention. See the [pricing page](https://glitchtip.com/pricing/) and [JavaScript SDK setup](https://glitchtip.com/sdkdocs/javascript/).
