# Mila production operations

## Current architecture and scaling notes

- The browser uses Supabase's Data API / supabase-js client and does not open direct PostgreSQL connections. The POSTGRES_* variables are not consumed by application source code today.
- public.learning_state is one JSONB snapshot per account. Its primary key on user_id supports the current read/write path. Private idempotency and Gemini quota tables also have primary keys for their current filters.
- There are no database list endpoints to paginate today. The 1,400-word catalogue is a versioned static JSON asset searched locally. The expression library is browser-local and is not synced to Supabase.
- Static assets are served by Vercel's CDN and the PWA service worker. The app does not currently accept learner image/file uploads, so a WebP transform or user-file CDN pipeline is not applicable yet.
- Supabase Realtime is restricted to the signed-in user's single learning_state row, and pauses when the tab is hidden/offline. A 45-second revision poll is used as a fallback if the channel is unavailable.
- Gemini responses are cached in page memory for five minutes (bounded to 24 entries), and identical concurrent requests are coalesced. Cache is cleared on sign-out/account change. Learner prompts and AI output are not persisted by this cache.
- Email, report generation and long-running batch jobs are not currently server features. Interactive AI remains synchronous because the user is waiting for an answer; provider failures/timeouts return to the local learning engine.

## Daily encrypted database backup (Supabase Free)

Supabase Free does not include managed daily database backups. The workflow at .github/workflows/daily-encrypted-db-backup.yml prepares a daily encrypted PostgreSQL dump and stores only ciphertext as a GitHub Actions artifact for 14 days.

Before the first run, configure these repository Actions secrets:

1. SUPABASE_DB_URL: use the Supabase Session pooler connection string for the postgres database user (usually port 5432). This is suitable for a GitHub-hosted runner on IPv4. Do not use a transaction-pooler URL for pg_dump.
2. BACKUP_GPG_PUBLIC_KEY: the ASCII-armored public GPG key used to encrypt the dump.
3. BACKUP_GPG_RECIPIENT: the corresponding key fingerprint or recipient identifier.

Create an encryption key pair on a trusted offline machine:

```sh
gpg --full-generate-key
gpg --list-secret-keys --keyid-format LONG
gpg --armor --export YOUR_KEY_FINGERPRINT > mila-backup-public.asc
gpg --armor --export-secret-keys YOUR_KEY_FINGERPRINT > mila-backup-private.asc
```

Put the contents of mila-backup-public.asc in BACKUP_GPG_PUBLIC_KEY, and the fingerprint in BACKUP_GPG_RECIPIENT. Keep mila-backup-private.asc offline and never put it in GitHub, Vercel, the repository, or this chat. Save a second offline copy of the private key in a secure location. If it is lost, the encrypted backups cannot be decrypted.

Set SUPABASE_DB_URL in GitHub Actions secrets using the Session pooler connection string and the database password. Do not commit it or print it in workflow logs. The workflow writes the connection components into the runner's environment without printing the password. It removes the temporary plaintext dump after encryption, uploads only encrypted dump files and their checksums, and expires the artifact after 14 days. Because this repository is public, anyone may download the encrypted artifact; confidentiality depends on keeping the private key secret.

The workflow is intentionally not able to back up until all three secrets are configured. Run it once with Actions → Daily encrypted Supabase backup → Run workflow and confirm a non-empty encrypted artifact appears.

### Restore rehearsal (staging first)

1. Create or use a separate Supabase staging project. Never rehearse a destructive restore against production.
2. Download the encrypted dump artifact and its checksum from the workflow run.
3. Verify and decrypt it on the offline machine:

```sh
sha256sum -c mila-YYYY-MM-DDTHH-MM-SSZ.dump.gpg.sha256
gpg --output mila-restore.dump --decrypt mila-YYYY-MM-DDTHH-MM-SSZ.dump.gpg
pg_restore --list mila-restore.dump
```

4. Obtain the staging project's Session pooler URL and set it in a local shell as STAGING_DB_URL. Restore into the empty staging database:

```sh
pg_restore --no-password --exit-on-error --no-owner --no-acl \
  --dbname="$STAGING_DB_URL" mila-restore.dump
```

5. Verify restored row counts, RLS policies, RPC functions, Auth login flow, and a representative learning-state read/write using a test account. Also check Storage separately if it is introduced later: PostgreSQL dumps contain Storage metadata, not the actual Storage objects.
6. Do not restore to production unless there is a confirmed incident, a maintenance window, a verified backup, and an explicit approval. A restore can replace newer data and create downtime.

This workflow is a logical database dump, not Supabase Point-in-Time Recovery. The Supabase dashboard's managed daily backups and PITR are plan-dependent. The workflow does not export Vercel environment secrets, GlitchTip configuration, GitHub secrets, or browser-local learning data.

## Health and error monitoring

- GET /health is a liveness endpoint. It never returns environment values, DSNs, keys, connection strings, or learner data.
- GET /health?deep=1 makes a bounded read-only request to Supabase Auth settings and reports whether that optional dependency is reachable. A dependency failure returns HTTP 200 with status degraded to avoid turning a local-first app outage into a platform restart loop.
- Browser errors already use the GlitchTip/Sentry-compatible browser SDK. Server-side Gemini errors are sent as redacted events containing only route, phase, error type and release; request bodies, tokens, prompts, model output and stack contents are omitted.

## 1,000-virtual-user read-only load test

After the health route is deployed, run:

```sh
node scripts/load-test-1000.cjs --base-url=https://mila-yaelnet-vocabulary.vercel.app --endpoint=/health --vus=1000 --timeout-ms=10000 --allow-production
```

The script issues one read-only GET per virtual user, records response code distribution and p50/p95/p99 latency, and makes no authenticated, database-write, Realtime or AI requests. It tests the Vercel HTTP/function edge and liveness route; it is not a full authenticated database or WebSocket load test. Run a separate k6 test in a staging environment before simulating 1,000 concurrent authenticated learners.

## Budget and alert controls

The application calls the Gemini API directly using GEMINI_API_KEY; it does not route requests through Vercel AI Gateway. A Vercel AI Gateway budget would therefore not cap current Google Gemini spend. The app has a database quota of 20 requests per authenticated user per UTC day and 100 requests project-wide per UTC day. Configure Google Cloud budget alerts against the project that owns the Gemini API key; keep the hard quota as a second guard.

Vercel AI Gateway budgets are currently unset, and this project is on the Hobby plan. Monitor Vercel usage/limits in the project/team Usage and Billing screens. The Hobby daily deployment/build cap is separate from runtime usage and has already blocked pushes to main from deploying automatically. Do not set a paid plan, compute add-on, PITR or image transformation add-on without a reviewed budget.

Supabase Free does not provide managed daily backups or a billable-spend hard cap equivalent to a paid plan budget. Monitor the Supabase Usage and Billing pages and configure notifications available for the organization. If hard monthly spending limits and managed daily backups are required, review Pro plan pricing before upgrading.

## Data cleanup and retention

- Browser object URLs used for CSV/backup downloads are revoked after use; the app does not persist server-side temporary uploads or application log tables.
- Supabase's internal log retention is platform-managed and should not be deleted by application SQL. The private.learning_mutations table is an idempotency ledger, not a log; do not purge it until a retention period and offline-replay policy are agreed.
- Encrypted backup artifacts automatically expire after 14 days. Do not upload plaintext dumps or AI prompts as logs/artifacts.
