# Architecture

akıcı is a Hono server plus a React web app and a vanilla player. The server turns a prompt into a verified,
narrated explainer; the browser plays it. This page maps the pipeline, the modules and the data model.

## Pipeline

```
prompt
  -> intent (narration mode)            src/server/intent, src/author/modes.ts
  -> author (system prompt + LLM)       src/author/prompt.ts, src/server/llm/router.ts
  -> markup parse, lint, normalize,     src/markup, src/author/normalize.ts, src/author/stream.ts
     repair loop
  -> narration and TTS                  src/timeline, src/server/tts, src/server/voice
  -> timeline compile                   src/timeline/compile.ts
  -> verify and publish                 src/server/pipeline/stages, src/server/publish
  -> player                             src/player, src/app
```

A job moves through the statuses `queued`, `llm`, `validating`, `tts`, `assembling`, `verifying`, then `ready` or
`failed` (`src/core/ports.ts`). The orchestrator (`src/server/pipeline/orchestrator.ts`) runs the stages in order
and writes an append-only trace for each job. A result is served only when the job is `ready`. While a job waits in
the queue, its job events (`GET /api/jobs/:id` and the SSE stream) carry a 1-based `queuePosition`, which the
progress panel shows.

### Intent

`POST /api/jobs` first asks a small EVREN decision model which narration mode fits the prompt (eleven modes in
`src/author/modes.ts`, default `educational`). The mode only changes tone and structure. On timeout, error or low
confidence the mode is `educational`; the job never fails because of it. See `INTENT_*` in
[CONFIGURATION.md](CONFIGURATION.md).

### Author

`src/author/prompt.ts` holds the system prompt (markup spec, rules the lint enforces, one example per slide
type) plus the mode block. `src/server/llm/router.ts` calls the model chain: Gemini first when configured, then
the `EVREN_MODELS` chain, with first-token, content-start, stall and speed timeouts, a circuit breaker for Gemini
and a per-job time budget (`LLM_JOB_BUDGET_MS`). An explicit EVREN pick never falls back to Gemini. When the
daily Gemini spend cap is reached, Gemini is skipped and EVREN serves the job.

### Markup parse, lint and repair

`src/markup/parse.ts` is a tolerant parser (it accepts a stream prefix). `src/markup/lint.ts` checks what the player
relies on: anchors, links, code line references, scene labels, no timers, no network, scene colour lint
(`colour-lint.ts`), icon allowlist and navigation blocks. `src/author/normalize.ts` fixes mistakes models repeat;
`src/author/stream.ts` sends the exact error list back to the model for up to two repair rounds and keeps the best
attempt. The format is documented in [SCENES.md](SCENES.md).

### Narration, TTS and timeline

`src/timeline/narration.ts` splits each `<say>` into spoken words and links. `src/server/tts/evren-engine.ts`
synthesizes each sentence separately, trims silence, joins sentences with a gap and derives word times
(`src/timeline/sentences.ts`, `word-timing.ts`, `align.ts`), because the speech API returns no timestamps. Azure
TTS is an optional whole-explainer fallback. Audio is transcoded with ffmpeg (`src/server/audio`), and the
configured bitrate is part of the audio object key. `src/timeline/compile.ts` lays the says end to end and turns
each link into a cue at its first word.

### Verify and publish

`src/server/pipeline/stages/verify.ts` is the readiness gate: lint passes, audio and word timings agree with the
narration within `TIMING_TOLERANCE_S`, and with `SCENE_CHECK=1` every scene frame renders in headless Chrome.
`src/server/publish` writes `explainer.xml` and `voice-manifest.json` to the private bucket first
(`jobs/<id>/...`) and the audio under `voice/<hash>-<kbps>.<ext>`.

### Player

`src/player/player.ts` renders a frame as a function of time `t`. Views: intro, layout, code and scene
(`src/player/views`). `narration-clock.ts` follows the audio while a line speaks and a wall clock between lines.
Scenes run in an iframe with `sandbox="allow-scripts"` (see [SCENES.md](SCENES.md)). `scripts/export.ts` drives the
same player frame by frame for MP4 export.

## Modules

| Module | Role |
|---|---|
| `src/core` | Ports, errors, retry, semaphore, themes and tokens, day helpers (Europe/Istanbul). No app-specific imports. |
| `src/author` | Prompt, modes, normalizer, repair loop, saver. |
| `src/markup` | Parser, lint, colour lint, entities. |
| `src/timeline` | Narration, sentences, word timing, alignment, compile. Pure, shared with the browser. |
| `src/player` | Stage, views, clock, scene runtime, toolkit (`akici.*`). |
| `src/app` | Player page boot, library, fullscreen, played tracker. |
| `src/web` | React app: features (composer, gallery, mine, admin, explainer, library), `i18n`, `legal`, typed API client. |
| `src/server` | Node only: `http`, `pipeline`, `adapters`, `jobs`, `llm`, `intent`, `moderation`, `abuse`, `auth`, `db`, `storage`, `tts`, `voice`, `publish`, `observability`. Never imported by browser code. |
| `src/shared` | API contracts, voices, dev proxy paths, feedback types. |

`src/server/container.ts` is the composition root. It wires real or fake vendors (`FAKE_VENDORS=1`) behind the
ports in `src/core/ports`. `src/server/startup.ts` validates the production configuration at boot.

## Data model

Drizzle schema in `src/server/db/schema.ts`, migrations in `drizzle/` (release phase) and `drizzle-contract/` (destructive steps applied after a release is live, see [DEPLOYMENT.md](DEPLOYMENT.md#contract-migrations)). PostgreSQL in production, PGlite
(embedded) locally and in tests.

| Table | Purpose |
|---|---|
| `users` | Clerk user id, email, `role` (`user` or `admin`), `banned_at`, terms acceptance. |
| `jobs` | One row per generation: `slug`, owner, `status`, `visibility` (`public`, `unlisted`, `private`), `moderation_status` (`pending`, `passed`, `flagged`, `unavailable`), prompt and its normalized hash, `prompt_version`, `voice`, models used, token counts, `cost_usd`, `cost_cr`, `artifact_prefix`, `deleted_at`, `admin_reviewed_at`, `storage_purged_at`, heartbeat timestamps. Partial indexes serve the prompt cache, the gallery and the moderation sweep. |
| `spend_daily`, `spend_reservations` | Daily USD and CR spend per provider and per-job USD reservations. |
| `reports` | User and system reports, unique per job and reporter. |
| `feedback` | Rating 0 to 10, tags and comment per job and owner. |
| `audit_log` | Admin actions (`credits.grant`, `job.hide`, `job.restore`, `user.ban`, `job.delete`), the owner action `job.delete.owner` and the system action `job.auto_unlist`. |
| `credit_balances` | Per-user credit balance and the last top-up day. |
| `quota_debits` | One debit per job id, so refunds are idempotent. |
| `quota_usage` | Per-owner, per-kind, per-day usage counters. |

## Moderation and the PII gate

1. Prompt moderation: `POST /api/jobs` checks the prompt with the EVREN guard model before any spend. A flagged
   prompt is rejected. If the check is unavailable and `MODERATION_FAIL_CLOSED` is on (the default in production and
   when hosted) the job is refused with 503 `MODERATION_UNAVAILABLE` before any debit; with it off the job is allowed
   and kept unlisted. Output that has not passed moderation is never public.
2. Output moderation: after a job is `ready`, the content gate (`src/server/moderation/gate.ts`) extracts the visible
   text of the explainer (titles, slide text, narration, scene text and long script strings) and runs the PII
   detector (`pii.ts`: email, Turkish phone numbers, TCKN with context, IBAN) and then the guard model in chunks.
   PII or a flagged verdict sets the job to `flagged`, withdraws every public copy and files a system report.
   `controversial` verdicts stay `pending` and are reported for review. A clean result sets `passed` and exposes the
   artifacts if the item is public.
3. A sweeper (`sweeper.ts`) re-evaluates `pending` and `unavailable` jobs every 10 minutes and reconciles storage.
4. Reports: `POST /api/a/:slug/report` needs a Turnstile token (`x-turnstile-token`). Three distinct open reports from
   eligible reporters auto-unlist a public item (`REPORT_UNLIST_THRESHOLD`) and write a `job.auto_unlist` audit row
   with the reporter ids. A reporter is eligible when not banned, the account is at least 24 hours old and it owns at
   least one ready explainer; other reports only reach the admin queue. Auto-unlist is evaluated only when a report
   arrives, never retroactively. An admin restore sets `admin_reviewed_at` and dismisses the open reports before the
   item is made public again, so a report racing the restore cannot unlist it. `admin_reviewed_at` is permanent: a
   restored item is never auto-unlisted again, new reports only put it back in the admin queue. Admins can hide,
   restore, ban the owner and review reports under `/api/admin`.

## Visibility and private artifacts

An item is public only when `visibility = public`, `moderation_status = passed`, `status = ready` and it is not
deleted (`isPublicItem` in `src/server/http/og.ts`). Generated files are written to the private bucket first and
copied to the public bucket only while the item is public (`src/server/publish/visibility.ts`). Hiding, flagging,
auto-unlisting, deleting or banning the owner withdraws the public copies; withdrawing first secures a private copy so
the owner never loses it. Owners and admins read non-public files through `GET /api/a/:slug/explainer.xml` and
`/voice-manifest.json` (`cache-control: private, no-store`). Jobs and their event streams are visible only to their
owner. The ops step that migrates older items is in [DEPLOYMENT.md](DEPLOYMENT.md).

## Deleting explainers

`DELETE /api/jobs/:id` lets an owner delete a finished job (a running one is cancelled instead).
`DELETE /api/admin/jobs/:id` takes an id or slug, is rate limited per admin and also resolves the open reports. Both
go through `src/server/jobs/delete.ts`: running work is cancelled and given a short settle window, the row is
soft-deleted with an audit row (`job.delete` or `job.delete.owner`), cache voice copies are cancelled, soft-deleted
and withdrawn, and both buckets are purged under `jobs/<id>/`. A running or queued cache voice copy owned by someone
other than the deleter is cancelled with the error code `source_deleted` and always refunds its owner's credit, even if
it already spent provider money (TTS seconds). If the owner lookup fails during a delete, the copy is treated as
`source_deleted` and refunded, in the user's favour. A copy owned by the deleter is cancelled with `cancelled` and keeps
the credit only if it already spent provider money. A `ready` copy deleted with its source is not refunded: it already
delivered the explainer the credit paid for. A job that is still running after the settle window is purged when it reaches
a terminal state; that subscription is released after 15 minutes. `storage_purged_at` is set only after both buckets
were purged for that job. A failed purge is logged as `job.delete_purge_failed`; the sweeper's reconcile pass lists
soft-deleted `ready` or `failed` rows whose `storage_purged_at` is still null, purges both buckets and then sets it.

## Credits, grants and quotas

- Each user has a credit balance (`credit_balances`). A generation costs 1 credit, and a prompt-cache hit costs
  `AKICI_CACHE_CHARGE` (default 1). A debit happens when the job is submitted; failed jobs are refunded, except a
  cancelled job that already spent provider money (`src/server/refund-policy.ts`). A job failed with `source_deleted`
  is always refunded.
- Daily floor: on the first read or debit of a new Europe/Istanbul day, a balance at or below `QUOTA_DAILY` is topped
  up to it. A larger balance (an admin grant) is left unchanged; top-ups never stack.
- Admin grants: `POST /api/admin/users/:id/credits` with `{"add": 1..1000}`; the balance cannot exceed 100000;
  every grant is written to `audit_log`.
- Submission checks run per user under a keyed mutex so parallel requests cannot overspend. The order in
  `POST /api/jobs` is: sign-in (`requireUser`), ban, terms and verified-email gate, per-IP rate limits, Turnstile
  (`generate` action), per-user hourly limit, body validation, then under the per-user lock: the active-job check
  when no cache hit is possible, credit pre-check, Gemini lock, prompt moderation (fail-closed in production), intent,
  exact cache hit, the active-job check, and finally either the cache voice path (1-credit debit keyed by the voice
  job id, refunded if the enqueue fails or the source is gone) or the fresh path (capacity check, spend reservation,
  credit debit and submit). Moderation and intent share one submit deadline (`SUBMIT_DEADLINE_MS`, 20 seconds, in
  `src/server/http/app.ts`); it starts after the per-user lock is acquired, so waiting for the lock is not counted. When
  it expires the request answers 503 `SERVICE_BUSY` before any debit, like a fail-closed moderation outage. Each
  moderation and intent call also has its own overall deadline that covers permit waits and capacity retries. If the
  client disconnects, the handler stops before any debit and creates no job; a 499 `CLIENT_CLOSED` means no debit. An
  intent call cut off by the deadline or a disconnect is logged as `intent.cost_unknown`.
- Sign-up is open: any Google account signed in through Clerk that is not banned and has accepted the current
  `TERMS_VERSION` can generate, with `QUOTA_DAILY` (3) credits per Istanbul day. There are no invite codes.
- Each non-admin user may have one active job. An exact cache hit is served even while a job is active; a cache voice
  job or a fresh job answers 429 `JOB_IN_PROGRESS`. When no cache hit is possible (cache off or `forceNew`) the check
  runs before moderation and intent. The active-job check and the keyed mutex are per process: they hold only because
  production runs a single web dyno. Scaling to more dynos needs a shared lock and active-job lookup.
- Spend caps: `SPEND_CAP_USD_DAILY` limits Gemini only; `SPEND_CAP_CR_DAILY` limits EVREN credits and answers 503
  `CAPACITY_EXHAUSTED` when used up. Each Gemini job reserves `JOB_COST_RESERVE_USD`.
- Gemini lock: once the Gemini cap is reached (and an EVREN model exists), `/api/me` marks Gemini unavailable and
  `POST /api/jobs` with an explicit Gemini model answers 409 `GEMINI_CAPACITY_REACHED` before moderation, debit or
  reservation, including requests that would have been a prompt-cache hit. The lock runs before the cache lookup on
  purpose: an explicit Gemini choice gets the same answer whether or not a cached copy exists, so the lock state is
  predictable for the user. An explicit Gemini choice is never rerouted. A request without a model at the cap is
  served by EVREN: no user choice was made, so this is not a reroute of a chosen model. The web app clears only the
  model selection (prompt and voice stay) and keeps Gemini locked until the next Istanbul midnight. A queued Gemini job
  recovered after a restart while capped fails with `GEMINI_CAPACITY_REACHED` and is refunded; jobs already running
  continue.
- Rate limits (per IP, per user, SSE connections) live in process memory, so run a single dyno.

## Recovery and shutdown

Running jobs write a heartbeat every `HEARTBEAT_INTERVAL_MS`; recovery (`src/server/recovery.ts`) fails stale jobs with
`INTERRUPTED` and re-queues system jobs. On SIGTERM the server stops accepting jobs, drains for up to 15 seconds in
production and force-exits at 28 seconds (`src/server/main.ts`). `GET /healthz` reports database health and version.
