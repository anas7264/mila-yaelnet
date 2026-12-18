# Gemini API setup

Mila's Gemini integration is intentionally disabled until the owner supplies a key. The site remains fully usable through local vocabulary, review, diagnostics, planning, and search features in the meantime. The server uses Google's Interactions API (`/v1beta/interactions`) with structured JSON output; it does not use the legacy GenerateContent API.

## Vercel environment

In the Mila Vercel project, add these variables to the required environments (Preview and Production):

| Variable | Type | Purpose |
|---|---|---|
| \`GEMINI_API_KEY\` | Secret | Google AI Studio / Gemini Developer API key. Server only. |
| \`GEMINI_MODEL\` | Environment variable (optional) | Defaults to \`gemini-3.8-flash\`; use only a model available to the key/project. |
| \`SUPABASE_URL\` | Environment variable | Existing Supabase project URL. |
| \`SUPABASE_PUBLISHABLE_KEY\` | Environment variable | Existing publishable client key, used server-side for Auth REST and RPC authorization. It is not a service-role key. |

Create the Gemini key in Google AI Studio. Paste it only into Vercel's Environment Variables interface, with the Secret type. Do not paste it into chat, source code, HTML, localStorage, a browser console, or GitHub. Do not create a \`NEXT_PUBLIC_\` or other browser-exposed variable for the key.

After changing environment variables, trigger a new Vercel deployment; existing deployments do not automatically receive updated environment values.

## Behavior before the key is configured

- The server responds with \`ai_not_configured\`.
- The browser client does not retry repeatedly.
- The study coach uses a small deterministic local recommendation based on due reviews and recorded weak words.
- Essay review requires Gemini; when unavailable, Mila states this clearly instead of fabricating grammar feedback. Other supported tools use their deterministic local fallback when available.
- Guest and offline learning functionality remains available.
- Requests set `store: false`; no prompts or model responses are saved to Mila's learner progress or synced state. Google still processes the submitted text under the Google API terms and policies; the UI discloses this before use.

## Quota

The database migration enforces up to 20 Gemini reservations per authenticated user per UTC day, a project-wide ceiling of 100 reservations per UTC day, and a one-second per-user cooldown. Provider/transport failures may consume a reservation because the server must reserve quota before sending a paid request. No prompts, completions, email addresses, or tokens are stored in the quota table.

## Security response

If a key is ever accidentally exposed in a public place, revoke it in Google AI Studio immediately and create a replacement. Do not attempt to hide an exposed key by merely deleting it from the latest commit.
