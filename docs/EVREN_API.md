# EVREN API reference

EVREN is the hosted API used for the fallback LLM chain, speech, moderation and the intent decision model. One key
(`EVREN_API_KEY`) covers all of them. Calls are made server-side only; the browser never sees the key. Base URL
default: `https://evren-llmapi.ssyz.org.tr/v1` (`EVREN_BASE_URL`). Auth is `Authorization: Bearer <key>`.

Code: `src/server/adapters/evren/` (`client.ts`, `speech.ts`, `moderation.ts`, `decision.ts`, `diagnostics.ts`,
`capabilities.ts`, `capacity-retry.ts`, `errors.ts`, `quota.ts`). Configuration: [CONFIGURATION.md](CONFIGURATION.md).

## Terms

The account owner must accept the EVREN terms in the EVREN portal. Until then every call fails with 403
`terms_not_accepted`. The code never calls the accept endpoint. `npm run evren:check` runs read-only checks.

## Endpoints used

| Endpoint | Use | Code |
|---|---|---|
| `POST /chat/completions` | Streaming chat for explainer authoring (OpenAI-compatible, via the `openai` SDK). | `client.ts` |
| `POST /audio/speech` | Text to speech, `response_format: "wav"`. | `speech.ts` |
| `POST /moderations` | Guard model for prompt and output moderation. | `moderation.ts` |
| `POST /systemone` | Decision model for the narration mode (intent router). | `decision.ts` |
| `GET /models`, `GET /models/{model}` | Model list and model card (context length, supported parameters). | `diagnostics.ts`, `capabilities.ts` |
| `GET /terms/status`, `GET /quota?model=` | Read-only diagnostics. | `diagnostics.ts` |
| `GET /quota` | Account quota for the admin panel (cached 60 s). | `quota.ts` |

## Models

| Role | Setting | Default |
|---|---|---|
| Chat fallback chain, tried in order after Gemini | `EVREN_MODELS` | `qwen3.8-flash-next,deepseek-v4.1-flash,glm-5.3,gemma-4-31b` |
| Speech | `EVREN_TTS_MODEL`, `EVREN_TTS_VOICE` | `voxcpm2`, voice `ece` (`deniz`, `ece`, `emre`, `kaan`) |
| Moderation | `EVREN_MODERATION_MODEL` | `qwen3-guard-4b` |
| Intent decision | `INTENT_MODEL` | `clef` (or `laya`) |

`EVREN_MODEL` (singular) is ignored. Every model in the chain needs an entry in `config/pricing.json`; the server logs
`pricing.missing` at startup otherwise. The code never switches models by itself, and an explicit EVREN model choice
from the picker is never rerouted to Gemini.

### Chat model catalog (December 2026)

Prices are CR per 1M tokens, off-peak. All of them can think; `thinking: false` turns it off (the default here).

| Model | Notes | Input | Cached input | Output |
|---|---|---|---|---|
| `qwen3.8-flash-next` | Alibaba Qwen, 256K context, text and image. | 0.567 | 0.06 | 1.776 |
| `deepseek-v4.1-flash` | DeepSeek, 1M context. Now version 1214 under the same name. It may return several `tool_calls`; the app sends no tools and reads only `delta.content`, so they are ignored. | 0.567 | 0.011 | 2.268 |
| `glm-5.3` | Z.ai, 512K context, text only. | 5.293 | 0.982 | 16.635 |
| `gemma-4-31b` | Google Gemma, 31.3B dense, 256K context, text and image. Supports `thinking`, not `reasoning_effort`. | 0.378 | 0.045 | 1.285 |

`gemma-4-31b` is last in the default chain and selectable in the picker. In an 8-topic eval on prompt v6 (December
2026) every explainer ended valid, 6 of 8 on the first pass, with fewer scenes than the other models and about 3 minutes
per explainer. It is not promoted until it matches the others on first-pass validity and scene errors.

Deprecation: the old name `deepseek-v4-flash` is redirected to `deepseek-v4.1-flash` only until 2027-01-01. After that it
fails. No code, test or default uses it; make sure no deployed `EVREN_MODELS` value contains it.

## Chat

- Streaming only. Reasoning arrives in `delta.reasoning` or `delta.reasoning_content` and is kept out of the markup.
  `: keep-alive` lines are ignored.
- Optional parameters (`thinking`, `reasoning_effort`, `seed`, `stop`, `response_format`, usage in stream) are sent only
  when the model card advertises them; unsupported parameters are a 400. If the card cannot be read none are sent.
  `EVREN_THINKING` defaults to `false` and is sent as `thinking: false`; thinking mode is much slower.
- No `tools` are sent, so `tool_calls` deltas (DeepSeek may send several) are never expected and are ignored.
- EVREN requires `max_tokens` of at least 2048. The client sends at least 4096, defaults to `EVREN_MAX_TOKENS` (16384), and is capped by the model's context length
  minus a prompt estimate and by its maximum output tokens. `finish_reason: "length"` with empty content fails with a
  budget error instead of producing an empty explainer. Thinking counts against the same budget.
- Literal `<think>` and `</think>` in prompts are escaped.
- `EVREN_TIMEOUT_MS` (default 300000) bounds the wait for response headers only. After the first byte the stall
  timeout (`LLM_EVREN_STALL_TIMEOUT_MS`) and the per-job budget (`LLM_JOB_BUDGET_MS`) bound a generation. EVREN models
  are slow (minutes per explainer), so the EVREN-specific timeouts are much longer than the Gemini ones.

## Speech

`POST /audio/speech` with `{ model, voice, input, response_format: "wav" }`. At most 4096 characters per request
(`TTS_MAX_CHARS` caps it lower, default 800). The response is WAV audio with no timestamps and the ASR model cannot
recover them, so word times are derived: the line is split into sentences, each sentence is synthesized separately
(`EVREN_TTS_CONCURRENCY` at a time per job), silence is trimmed, sentences are joined with `EVREN_TTS_SENTENCE_GAP_S`
of silence, pauses at commas are detected and words are weighted by letter count. Sentence boundaries are exact;
word times inside a sentence are estimates (`src/server/tts/evren-engine.ts`, `src/timeline/word-timing.ts`).
If EVREN speech fails and Azure TTS is configured, the whole explainer is re-synthesized with Azure so the voice never
changes mid-way.

## Moderation

`POST /moderations` with `{ model, input }`. The adapter reads the guard verdict: `unsafe` flags the text even if the
OpenAI-style `flagged` field is false; `controversial` is allowed to run but keeps the job `pending` (never public or
cached until reviewed); `safe` passes. Timeout is `MODERATION_TIMEOUT_MS` (default 15000). An unavailable check refuses
the job when `MODERATION_FAIL_CLOSED` is on (the default in production) and allows it otherwise. See [ARCHITECTURE.md](ARCHITECTURE.md).

## Intent decision

`POST /systemone` runs one forward pass of a decision model (`clef` or `laya`) over the user's prompt and answers one
`choice` question with probabilities over the narration modes. The server forces `lang: "tr"`. Timeout
`INTENT_TIMEOUT_MS` (4000), minimum top probability `INTENT_MIN_CONFIDENCE` (0.35); otherwise the mode is
`educational`. `INTENT_ROUTER=off` skips the call.

## Quota and limits

- Account quota: 25M tokens per day, shared by every API key on the account. More keys do not add quota. The daily
  counter resets at `daily_reset_at` (midnight UTC).
- Sliding token window: on top of the daily cap there is a short sliding window (`window_minutes`, currently 5) with
  its own token cap (`cap`). Going over it returns `token_rate_limit_exceeded` until the window slides.
- Concurrency: 8 requests in flight per account, with a lower per-model limit. Additional keys do not raise it.
- Every response carries `x-evren-daily-remaining-tokens`. The chat client logs it with each response and logs
  `evren.daily_quota_low` (warn, at most every 10 minutes per process) when it drops below 10% of the daily limit (25M, or `daily_limit_tokens` from the last `GET /quota` read)
  (`src/server/adapters/evren/quota.ts`).
- `GET /quota` returns `used_tokens`, `cap`, `window_minutes`, `reset_at`, `level`, `daily_used_tokens`,
  `daily_limit_tokens`, `daily_remaining_tokens`, `daily_reset_at`, `concurrent_requests` and `concurrency_limit`.
  The admin-only `GET /api/admin/evren-quota` reads it server-side, caches it for 60 seconds and returns only those
  fields (no key, no credit balance); the admin panel shows it. With `FAKE_VENDORS=1` a fake quota is returned.
- Moderation calls (`POST /moderations`) are free.

## Error codes and retry

Errors are decided on `error.code`, not the HTTP status. `error.evren.resets_at` (ISO time or epoch seconds) tells
when a limit lifts.

| Status | Code | Meaning | Handling |
|---|---|---|---|
| 429 | `concurrency_limit_exceeded` | Too many requests in flight. | Capacity retry. |
| 429 | `fair_share_limit_exceeded` | Fair-share throttling. | Capacity retry. |
| 429 | `rate_limit_exceeded` | Request rate limit. | Retryable, honoring `Retry-After`. |
| 429 | `token_rate_limit_exceeded` | Sliding token window full; `resets_at` is about 60 s away at most. | Capacity retry, waiting until `resets_at` (or `Retry-After`) capped at 60 s, within the retry budget. |
| 429 | `daily_token_limit_exceeded` | Daily account quota spent. | Not retried until `resets_at`. The job fails with `CAPACITY_EXHAUSTED` (the "capacity full" message), its credit is refunded, and `evren.daily_token_limit` is logged. The remaining EVREN models are skipped; Gemini is tried only if it is still in the chain (no explicit EVREN pick, Gemini not capped). |
| 402 | `insufficient_credits` | The account is out of credits. | Not retried. The job fails with `SERVICE_CAPACITY_EXHAUSTED` (a neutral "service capacity is full, try later" message, since it does not reset daily), its credit is refunded, the remaining EVREN models are skipped as for the daily limit, and an error-level `evren.insufficient_credits` ops log is written (code, endpoint, model, request id only). |
| 503 | `model_capacity_exhausted` | The model has no free capacity. | Capacity retry. |
| 503 | `auto_pool_exhausted` | The shared pool is full. | Capacity retry, like `model_capacity_exhausted`. |
| 503 | `service_busy` | The service is busy. | Capacity retry. |
| 503 | `query_canceled` | The request was cancelled server-side. | Retryable unavailable error. |
| 503 | `execution_unknown` | EVREN cannot tell whether the request ran. | Never retried blindly; `GET /requests/{id}` can tell. |
| 403 | `terms_not_accepted` | Terms not accepted. | Never retried. |

## Concurrency limit

The EVREN account allows 8 concurrent requests. Additional API keys on the same account do not raise this limit.
Requests over the limit get an immediate 429 `concurrency_limit_exceeded`. To stay under it, every EVREN call (chat
stream, speech, submit-time moderation, intent decision, post-job moderation and the moderation sweeper) takes a permit
from one process-wide limiter (`EVREN_CONCURRENCY`, default 8, `src/core/priority-limiter.ts`, built in
`src/server/container.ts`). Gemini and Azure calls do not take a permit.

- Lanes: submit-time calls (moderation and intent on `POST /api/jobs`) use the interactive lane. Pipeline work (chat,
  speech, post-job moderation, the moderation sweeper) uses the pipeline lane.
- Reserve: `EVREN_INTERACTIVE_RESERVE` permits (default 1, must be below `EVREN_CONCURRENCY`) are kept for the
  interactive lane. Pipeline calls are granted only while fewer than `EVREN_CONCURRENCY - EVREN_INTERACTIVE_RESERVE`
  calls are in flight, so a submit never waits behind a full pipeline.
- Order: when both lanes can be served, the interactive lane goes first; each lane is FIFO. After 4 interactive grants
  in a row while a pipeline call could run, one pipeline call is served, so pipeline work is never starved.
- Wait cap: an interactive call waits at most 10 seconds for a permit. When the wait runs out, submit-time moderation
  counts as unavailable with reason `busy`: with `MODERATION_FAIL_CLOSED=1` the submit answers 503 `SERVICE_BUSY`
  ("The service is busy right now. Try again in a moment.") and no credit is taken; fail-open lets it through. The
  intent decision falls back to `educational`.
- Timeouts start after the grant: the per-request moderation and intent timeouts are created once the permit is held.
  For chat, the router pauses its first-token, content-start and stall timers while the call waits for a permit and
  re-arms them from the grant on every attempt. The job budget (`LLM_JOB_BUDGET_MS`) keeps counting.
- A permit covers one HTTP attempt: the full chat stream, the full speech body, or the moderation/decision response
  body. It is released before any capacity backoff sleep or retry delay and taken again for the next attempt. If the
  shared cooldown is active when a permit is granted, the permit is given back for the cooldown and taken again after
  it. A caller waiting for a permit stops when its abort signal fires (job cancel, request abort).
- `EVREN_TTS_CONCURRENCY` still caps parallel sentence requests per job. `TTS_CONCURRENCY` only caps the Azure fallback
  speech calls.
- Startup logs `config.concurrency` when `JOB_CONCURRENCY` is at or above `EVREN_CONCURRENCY`.

Every EVREN call also goes through the capacity retry in `capacity-retry.ts`:

- Wait: the server-provided reset time (`error.evren.resets_at`) or `Retry-After` when present (at least 500 ms),
  otherwise a jittered 0.5 to 3 seconds. A shared cooldown gate (capped at 60 seconds) makes concurrent callers wait
  together instead of hammering the API. Each retry logs `evren.retry` with endpoint, code, attempt and wait.
- Budget: the total time one call may spend waiting is `EVREN_CAPACITY_RETRY_BUDGET_MS` (default 120000), at most 12
  attempts, still bounded by the job abort signal and `LLM_JOB_BUDGET_MS`. When the budget is spent the original error
  surfaces.
- Other 4xx (400, 401, 403) are never retried. A 429 without a code is treated as a rate limit; 5xx without a code as
  unavailable.

Every response logs the request id and the daily remaining-tokens header; never the key.

## Cost

Prices live in `config/pricing.json` (LLM per 1M tokens, TTS per minute, each with an `effectiveFrom` day). EVREN usage
is counted in credits (CR) from the usage the API reports, plus the decision call. EVREN prices double at peak: weekdays
09:00 to 18:00 Europe/Istanbul (`peak` in each entry), except on the dates in `peak.exceptDays` (2027-01-01). `SPEND_CAP_CR_DAILY` optionally caps
daily CR spend. If an EVREN attempt fails after being billed, its reported credits are added to the job cost; if it was
aborted mid-stream with no usage report, `llm.attempt_cost_unknown` is logged.

## Tests

`npm test` needs no keys: `tests/server/evren/` drives the adapters with a fake `fetch` returning real SSE bytes.
`npm run test:live` (`LIVE=1`) makes real calls and spends quota; it is opt-in and never run in CI.
