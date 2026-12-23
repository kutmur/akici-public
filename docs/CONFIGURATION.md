# Configuration

All configuration is environment variables. Locally they come from `.env` (git-ignored; copy `.env.example`); in
production they are set on the host (for example `heroku config:set`). `SKIP_DOTENV=1` stops `.env` loading
(`src/server/env.ts`). This page lists names, purpose and defaults only, never values.

Parsing lives in `src/server/config.ts`; production checks in `src/server/startup.ts`. An invalid value stops the
server at boot with a message naming the variable. "Prod" means `NODE_ENV=production`; "hosted" means `DYNO` or
`HEROKU_APP_NAME` is set (the server then refuses to start unless `NODE_ENV=production`).

Legend for the Prod column: **required** (boot fails without it), **hosted** (required only when hosted), no (optional).
Boolean flags accept `1`, `true`, `yes`, `on`.

## Core and server

| Variable | Default | Prod | Purpose |
|---|---|---|---|
| `NODE_ENV` | `development` | required | `development`, `production` or `test`. Production turns on durable-state, HSTS and config checks. |
| `PORT` | 3000 in prod, 8787 otherwise | no | HTTP port. |
| `API_PORT` | 8787 | no | Server port; wins over `PORT`. `npm run dev` proxies Vite to it. |
| `PUBLIC_BASE_URL` | none | required (https) | Public origin. Used for CSRF, Open Graph tags, sitemap, the scene check and the default `CLERK_AUTHORIZED_PARTIES`. |
| `DATA_DIR` | `out` | no | Local data: PGlite, local object storage, scratch files. |
| `STATIC_DIR` | `dist/client` | no | Built client served by `npm start`. |
| `APP_VERSION` | package version, then `HEROKU_SLUG_COMMIT` | no | Version reported by `/healthz` and Sentry. |
| `LOG_DEBUG` | off | no | `1` enables debug logs. |
| `TERMS_VERSION` | `2026-12-v2` | no | Bump to make every user accept the terms again. |
| `PRICING_FILE` | `config/pricing.json` | no | Price table. |
| `MIGRATIONS_DIR` | auto-detected | no | Override the migrations folder. |
| `SCENE_CHECK` | off | no | `1` renders scene frames in headless Chrome before a job is `ready` (needs `PUBLIC_BASE_URL`). |
| `AKICI_CAPTURE_LLM` | off in prod | no | `1` keeps raw model output of failed or repaired jobs in the local work dir (contains user text). Always on outside production. |
| `HEARTBEAT_INTERVAL_MS` | 10000 | no | How often a running instance stamps its jobs; `0` disables. |
| `RECOVERY_INTERVAL_MS` | 60000 | no | Periodic recovery pass; `0` = boot pass only. |
| `RECOVERY_STALE_MS` | 45000 | no | Only rows idle at least this long are recovered. Must be at least twice the heartbeat interval; required explicitly when the heartbeat is `0` and recovery is on. |

## Database and storage

| Variable | Default | Prod | Purpose |
|---|---|---|---|
| `DATABASE_URL` | none (embedded PGlite) | required | PostgreSQL URL (`postgres://` or `postgresql://`). |
| `DATABASE_SSL` | `auto` | no | `auto` (TLS except localhost, certificate not verified), `true` or `false`. `false` is refused when hosted. |
| `PG_POOL_MAX` | 5 | no | Postgres pool size. |
| `PGLITE_MEMORY` | off | no | `1` keeps PGlite in memory. |
| `RUN_MIGRATIONS_ON_BOOT` | off | no | `1` migrates at boot on Postgres. PGlite always migrates at boot; production uses the release phase. |
| `STORAGE_DRIVER` | `local` | hosted: `r2` | `local` (files under `$DATA_DIR/storage`, served at `/files`) or `r2`. |
| `STORAGE_SIGNING_SECRET` | random per boot | no | Local driver only: secret for signed URLs. |
| `R2_ACCOUNT_ID` | none | hosted | Cloudflare account id. |
| `R2_ACCESS_KEY_ID` | none | hosted | R2 access key id. |
| `R2_SECRET_ACCESS_KEY` | none | hosted | R2 secret key. |
| `R2_PUBLIC_BUCKET` | none | hosted | Public bucket name. |
| `R2_PRIVATE_BUCKET` | none | hosted | Private bucket name. |
| `CDN_BASE_URL` | none | hosted | Public URL of the public bucket. |
| `ALLOW_EPHEMERAL` | off | no | `1` lets production run on local storage or PGlite (data lost on restart). Refused when hosted. |

## Authentication, access and abuse

| Variable | Default | Prod | Purpose |
|---|---|---|---|
| `AUTH_MODE` | derived | no | `fake` or `clerk`. Unset: `FAKE_VENDORS=1` implies fake. `clerk` keeps real Clerk with fake LLM and TTS. |
| `ALLOW_FAKE_AUTH` | off | no | Lets fake auth run with `NODE_ENV=production` (CI smoke only). Refused when hosted. |
| `CLERK_SECRET_KEY` | none | required | Clerk backend key. |
| `CLERK_PUBLISHABLE_KEY` | none | required | Clerk publishable key. `VITE_CLERK_PUBLISHABLE_KEY` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` are accepted as fallbacks. |
| `CLERK_JWT_KEY` | none | no | Networkless token verification key. |
| `CLERK_FRONTEND_API` | derived from the publishable key | no | Custom Clerk domain for the CSP. |
| `CLERK_AUTHORIZED_PARTIES` | origin of `PUBLIC_BASE_URL` | required (or a valid base URL) | Comma list of allowed origins for session tokens. |
| `ADMIN_USER_IDS` | none | recommended | Comma list of Clerk user ids with the admin role. Empty: nobody can use `/api/admin`. |
| `BETA_INVITE_ONLY` | none | no | Removed. Invite codes no longer exist; a leftover value is ignored and can be unset. |
| `TURNSTILE_SITE_KEY` | none | required | Turnstile site key (`VITE_TURNSTILE_SITE_KEY` is a fallback). |
| `TURNSTILE_SECRET_KEY` | none | required | Turnstile secret key. Tokens are accepted for the `PUBLIC_BASE_URL` host and every `CORS_ALLOWED_ORIGINS` host (plus localhost outside production). |
| `TURNSTILE_FAIL_OPEN` | `0` in prod, `1` otherwise | no | `1` lets requests through during a Turnstile outage (logged). |
| `DISABLE_TURNSTILE` | off | refused | Skips the human check; refused in production, when hosted and with a live Clerk key. |
| `RATE_LIMIT_PER_IP_PER_MIN` | 10 | no | Job submissions per IP per minute. |
| `RATE_LIMIT_JOBS_PER_IP_PER_HOUR` | 20 | no | Job submissions per IP per hour. |
| `RATE_LIMIT_JOBS_PER_USER_PER_HOUR` | 10 | no | Job submissions per user per hour. |
| `REPORT_PER_USER_PER_HOUR` | 10 | no | Reports per user per hour. |
| `FEEDBACK_PER_USER_PER_HOUR` | 30 | no | Feedback writes per user per hour. |
| `CACHE_VOICE_PER_USER_PER_HOUR` | 10 | no | Voice re-synthesis cache hits per user per hour. |
| `GALLERY_PER_IP_PER_MINUTE` | 120 | no | Gallery and artifact reads per IP per minute. |
| `SSE_KEEPALIVE_MS` | 20000 | no | Keep-alive for job event streams. |
| `SSE_MAX_CONNECTIONS` | 200 | no | Open event streams per process. |
| `SSE_MAX_PER_IP` | 10 | no | Open event streams per client IP. |
| `QUOTA_DAILY` | 3 | no | Daily credit floor (Europe/Istanbul day). |
| `AKICI_PROMPT_CACHE` | on | no | `0` disables the exact-prompt cache. |
| `AKICI_CACHE_CHARGE` | 1 | no | Credits a cache hit costs; `0` is free. |
| `AKICI_FORCE_LANGUAGE` | `tr` | no | `tr`, `en` or `off` (follow the request). |

Generating, reporting and feedback require a verified, non-disposable email. The server reads the `email` and
`email_verified` claims from the session token when the Clerk session token template includes them; otherwise it
looks the user up with the Clerk backend API (needs `CLERK_SECRET_KEY`) on state-changing requests and caches the
answer for 5 minutes (30 seconds while unverified). Because of that cache, a change in Clerk (an email removed,
replaced or unverified) can take up to 5 minutes to reach the server. Concurrent lookups for the same user share one
request. Unverified accounts get 403 `EMAIL_UNVERIFIED`, disposable domains (`src/server/abuse/disposable-domains.ts`)
get 403 `EMAIL_DISPOSABLE`, and a failed lookup gets 503 `AUTH_UNAVAILABLE`; after a failure the server does not retry
that user for 5 seconds and keeps answering 503. Without `CLERK_SECRET_KEY` no lookup is possible, the server logs
`clerk.email_lookup_disabled` once at startup, and gated requests from tokens without the claims get 503
`AUTH_UNAVAILABLE`.

## Proxy and network

| Variable | Default | Prod | Purpose |
|---|---|---|---|
| `TRUST_PROXY` | off | hosted: `1` | `1` trusts `X-Forwarded-For` and `X-Forwarded-Proto`. |
| `TRUST_PROXY_HOPS` | 1 | hosted | Number of trusted proxies (Heroku alone 1, Cloudflare plus Heroku 2). Must be set explicitly when hosted. |
| `CLOUDFLARE_ONLY` | off | hosted when hops >= 2 | `1` honours the hop count only when the peer is a Cloudflare address. Only `1` or unset. |
| `ORIGIN_SECRET` | none | hosted | At least 16 characters. Every request except `/healthz` must carry it in `x-origin-secret`. |
| `CORS_ALLOWED_ORIGINS` | none | no | Comma list of separate-origin clients (https in prod, except localhost). Their hosts are also accepted as Turnstile token hostnames. |
| `API_PUBLIC_ORIGIN` | none | no | API origin added to the CSP `connect-src` and `media-src` (https in prod). |
| `VITE_API_BASE_URL` | empty (relative URLs) | no | Client build only: API origin for a separate-origin client. |

## LLM providers

| Variable | Default | Prod | Purpose |
|---|---|---|---|
| `EVREN_API_KEY` | none | required | EVREN key for chat, speech, moderation and intent. |
| `EVREN_BASE_URL` | `https://evren-llmapi.ssyz.org.tr/v1` | no | OpenAI-compatible endpoint. |
| `EVREN_MODELS` | `qwen3.8-flash-next,deepseek-v4.1-flash,glm-5.3,gemma-4-31b` | no | Fallback chain, tried in order. |
| `EVREN_MODEL` | ignored | no | Legacy single model; ignored with a warning. |
| `EVREN_MAX_TOKENS` | 16384 | no | Output budget (thinking counts). |
| `EVREN_TIMEOUT_MS` | 300000 | no | Wait for response headers (at least 120000). |
| `EVREN_THINKING` | `false` | no | Send `thinking` when the model supports it. |
| `EVREN_REASONING_EFFORT` | `medium` | no | `low`, `medium` or `high`. |
| `EVREN_CAPACITY_RETRY_BUDGET_MS` | 120000 | no | Total wait for EVREN capacity errors per call. |
| `GEMINI_API_KEY` | none | recommended | Gemini key; without it system jobs use EVREN only. |
| `GEMINI_MODEL` | `gemini-3.6-flash` | no | Default Gemini model. |
| `GEMINI_EVAL_MODELS` | four Gemini models | no | Models compared by `npm run eval:llm`. |
| `GEMINI_TIMEOUT_MS` | 300000 | no | Gemini request timeout. |
| `GEMINI_STALL_TIMEOUT_MS` | 60000 | no | Gemini client stall timeout. |
| `GEMINI_MAX_OUTPUT_TOKENS` | 32768 | no | Output cap. |
| `GEMINI_THINKING_LEVEL` | per model | no | `minimal`, `low`, `medium` or `high`. |
| `GEMINI_BREAKER_COOLDOWN_MS` | 60000 | no | Circuit breaker cooldown after Gemini failures. |
| `LLM_FIRST_TOKEN_TIMEOUT_MS` | 60000 | no | Fail over from Gemini if no first output arrives. |
| `LLM_CONTENT_START_TIMEOUT_MS` | 90000 | no | Fail over if no answer text arrives (0 disables). |
| `LLM_MIN_CHARS_PER_SEC` | 8 | no | Fail over below this output speed. `LLM_MIN_TOKENS_PER_SEC` is deprecated (x4). |
| `LLM_SLOW_CHECK_AFTER_MS` | 15000 | no | Start the speed check after this long. |
| `LLM_STALL_TIMEOUT_MS` | 120000 | no | Abort when no output arrives for this long (0 disables). |
| `LLM_EVREN_FIRST_TOKEN_TIMEOUT_MS` | 120000 | no | Same, for EVREN models other than the last. |
| `LLM_EVREN_CONTENT_START_TIMEOUT_MS` | 240000 | no | Same, for answer text. |
| `LLM_EVREN_STALL_TIMEOUT_MS` | 180000 | no | EVREN stall timeout (0 disables). |
| `LLM_EVREN_MIN_CHARS_PER_SEC` | 0 (off) | no | EVREN speed check. |
| `LLM_EVREN_SLOW_CHECK_AFTER_MS` | 15000 | no | EVREN speed check start. |
| `LLM_JOB_BUDGET_MS` | 900000 | no | Total model-call time per job (0 disables). |
| `INTENT_ROUTER` | `evren` | no | `off` always uses the educational mode. |
| `INTENT_MODEL` | `clef` | no | `clef` or `laya`. |
| `INTENT_TIMEOUT_MS` | 4000 | no | Hard limit for the decision call. |
| `INTENT_MIN_CONFIDENCE` | 0.35 | no | Below this the mode is educational. |

## Speech, audio and moderation

| Variable | Default | Prod | Purpose |
|---|---|---|---|
| `EVREN_TTS_MODEL` | `voxcpm2` | no | EVREN speech model. |
| `EVREN_TTS_VOICE` | `ece` | no | `deniz`, `ece`, `emre` or `kaan`. Changing it re-synthesizes cached lines. |
| `EVREN_TTS_CONCURRENCY` | 2 | no | Parallel sentence requests per job. |
| `EVREN_TTS_SENTENCE_GAP_S` | 0.25 | no | Silence between sentences. |
| `TIMING_TOLERANCE_S` | 0.5 | no | Allowed gap between narration timing and audio. |
| `TTS_MAX_CHARS` | 800 | no | Largest speech request (1 to 4096). |
| `TTS_CONCURRENCY` | 8 | no | Global parallel Azure fallback speech calls. EVREN speech uses `EVREN_CONCURRENCY`. |
| `AZURE_TTS_KEY`, `AZURE_TTS_REGION` | none | no | Both enable the Azure voice fallback. |
| `AZURE_TTS_VOICE_MAP` | built-in Turkish voices | no | JSON map from EVREN voice name to Azure voice. |
| `AUDIO_FORMAT` | `mp3` | no | `mp3` or `opus`. |
| `AUDIO_BITRATE_KBPS` | 64 | no | Published audio bitrate; part of the audio key. |
| `TRANSCODE_CONCURRENCY` | 1 | no | Parallel ffmpeg transcodes. |
| `MODERATION_ENABLED` | on | refused off when hosted | Set false to disable moderation (local development only). With moderation off, production treats every check as unavailable. |
| `MODERATION_FAIL_CLOSED` | on in production or when hosted, off otherwise | no | On: a job is refused with 503 `MODERATION_UNAVAILABLE` before any debit when the prompt check is unavailable. Set `0` to override and allow the job (kept unlisted). |
| `EVREN_MODERATION_MODEL` | `qwen3-guard-4b` | no | Guard model. |
| `MODERATION_TIMEOUT_MS` | 15000 | no | Moderation call timeout; overall budget 2x per check, capped by the 20 s submit deadline on `POST /api/jobs`. |

## Spend and queue

| Variable | Default | Prod | Purpose |
|---|---|---|---|
| `SPEND_CAP_USD_DAILY` | 2 | no | Daily Gemini spend cap; beyond it EVREN serves jobs. |
| `SPEND_CAP_CR_DAILY` | none | no | Optional daily EVREN credit cap. |
| `JOB_COST_RESERVE_USD` | 0.10 | no | USD reserved per Gemini job. |
| `JOB_CONCURRENCY` | 4 | no | Jobs running at once. |
| `JOB_QUEUE_MAX` | 20 | no | Waiting jobs before submissions are refused. Jobs recovered after a restart count too; over the cap they fail with the restart message and are refunded. |
| `EVREN_CONCURRENCY` | 8 | no | In-flight EVREN calls across all models (chat, speech, moderation, intent). EVREN allows 8 per account. Submit-time moderation and intent are served before pipeline calls. |
| `EVREN_INTERACTIVE_RESERVE` | 1 | no | Permits of `EVREN_CONCURRENCY` kept for submit-time moderation and intent; pipeline calls never use them. Must be below `EVREN_CONCURRENCY`. |

## Observability and public settings

| Variable | Default | Prod | Purpose |
|---|---|---|---|
| `SENTRY_DSN` | none | no | Server error reporting; read by `instrument.js` before `.env` loads, so export it as a real env var. |
| `SENTRY_BROWSER_DSN` | none | no | Browser error reporting. |
| `SENTRY_ENVIRONMENT` | `NODE_ENV` | no | Environment tag. |
| `SENTRY_TRACES_SAMPLE_RATE` | 0 | no | 0 to 1. |
| `VITE_SIMPLE_ANALYTICS` | off | no | `1` loads Simple Analytics (runtime, no rebuild). |
| `VITE_REPO_URL` | none | build time | Source link in the footer (AGPL). Read at build time. |
| `OG_IMAGE_URL` | none | no | Absolute https URL of the default share image. |

## Fakes, tests and tooling

| Variable | Default | Purpose |
|---|---|---|
| `FAKE_VENDORS` | off | Fake LLM, TTS, moderation, Turnstile and auth; no keys, no network. Refused when hosted. |
| `FAKE_GEMINI` | `ok` | Fake Gemini behaviour (`ok`, `error`, `slow`, `invalid_key`, `quota`, `safety`); needs `FAKE_VENDORS=1`. |
| `FAKE_FAIL_STAGE` | none | Fail one stage in fake mode: `llm`, `validating`, `tts` or `verifying`. |
| `TEST_DATABASE_URL` | none | Enables the Postgres-gated tests. |
| `E2E_DATABASE_URL` | none | Runs the main Playwright server on Postgres instead of PGlite. |
| `E2E_PORT_BASE` | 5178 | First port used by the Playwright servers. |
| `LIVE` | off | `1` enables `tests/live` (real EVREN calls). |
| `MEMORY_BUDGET_MB` | 400 | Budget for `scripts/ci/memory-check.mjs`. |
| `FFMPEG` | `ffmpeg` | ffmpeg binary for `npm run export`. |
| `CLERK_TEST_PUBLISHABLE_KEY`, `CLERK_TEST_SECRET_KEY` | none | Clerk development instance for `npm run test:e2e:clerk`. |
| `E2E_CLERK_USER_EMAIL`, `E2E_CLERK_ADMIN_EMAIL`, `E2E_CLERK_ADMIN_USER_ID` | none | Test accounts for the Clerk e2e run. |

`DYNO`, `HEROKU_APP_NAME` and `HEROKU_SLUG_COMMIT` are set by Heroku and only read.
