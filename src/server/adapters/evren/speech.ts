import { APIConnectionTimeoutError } from "openai";
import { TtsRequestError, TtsUnavailableError } from "../../../core/errors";
import type { Clock, Logger, TtsClient, TtsRequest, TtsResult } from "../../../core/ports";
import type { PermitSource } from "../../../core/priority-limiter";
import { withRetry } from "../../../core/retry";
import { withCapacityRetry, isCapacityFailure } from "./capacity-retry";
import { classifyTtsError, reportAccountExhausted, toLlmError, toTtsError } from "./errors";
import { createEvrenSdk } from "./sdk";

export interface EvrenSpeechConfig {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  model: string;
}

export interface EvrenSpeechDeps {
  config: EvrenSpeechConfig;
  logger: Logger;
  clock: Clock;
  fetch?: typeof fetch;
  random?: () => number;

  maxAttempts?: number;

  requestTimeoutMs?: (chars: number) => number;

  bodyIdleTimeoutMs?: number;

  capacityBudgetMs?: number;

  permits?: PermitSource;
}

export interface EvrenTtsResult extends TtsResult {
  quotaWeight?: number;
}

const MAX_ATTEMPTS = 3;

const MAX_TIMEOUT_ATTEMPTS = 2;

export const MAX_TTS_CHARS = 4096;

export const TTS_TIMEOUT_BASE_MS = 15_000;

export const TTS_MS_PER_CHAR = 115;
export const TTS_TIMEOUT_MIN_MS = 20_000;
export const TTS_TIMEOUT_MAX_MS = 180_000;

export const BODY_IDLE_TIMEOUT_MS = 30_000;

export function timeoutFor(chars: number): number {
  const ms = TTS_TIMEOUT_BASE_MS + 2 * TTS_MS_PER_CHAR * Math.max(0, chars);
  return Math.min(TTS_TIMEOUT_MAX_MS, Math.max(TTS_TIMEOUT_MIN_MS, Math.round(ms)));
}

export function parseQuotaWeight(header: string | null | undefined): number | undefined {
  if (header == null || header.trim() === "") return undefined;
  const n = Number(header.trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

class BodyIdleTimeout extends Error {}

function isTimeout(err: unknown): boolean {
  if (err instanceof APIConnectionTimeoutError) return true;
  return err instanceof Error && (err instanceof BodyIdleTimeout || err.cause instanceof BodyIdleTimeout);
}

async function readBody(response: Response, idleMs: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      let handle: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        handle = setTimeout(() => reject(new BodyIdleTimeout(`no audio bytes for ${idleMs} ms`)), idleMs);
      });
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await Promise.race([reader.read(), idle]);
      } finally {
        clearTimeout(handle);
      }
      if (chunk.done) break;
      parts.push(chunk.value);
      total += chunk.value.length;
    }
  } catch (e) {
    reader.cancel().catch(() => undefined);
    throw e;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function wavSampleRate(bytes: Uint8Array): number {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a RIFF/WAVE file");
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const size = dv.getUint32(pos + 4, true);
    if (tag(pos) === "fmt ") {
      if (pos + 8 + 8 > bytes.length) break;
      return dv.getUint32(pos + 12, true);
    }
    pos += 8 + size + (size % 2);
  }
  throw new Error("WAV has no fmt chunk");
}

export function createEvrenSpeechClient(deps: EvrenSpeechDeps): TtsClient {
  const { config, logger, clock } = deps;
  const sdk = createEvrenSdk(config, deps.fetch);
  const requestTimeoutMs = deps.requestTimeoutMs ?? timeoutFor;
  const idleMs = deps.bodyIdleTimeoutMs ?? BODY_IDLE_TIMEOUT_MS;

  async function attempt(req: TtsRequest, signal: AbortSignal | undefined): Promise<EvrenTtsResult> {
    const started = clock.now();
    const timeout = requestTimeoutMs(req.text.length);
    const { response } = await sdk.audio.speech
      .create({ model: config.model, voice: req.voice, input: req.text, response_format: "wav" }, { signal, timeout })
      .withResponse();
    const headersMs = clock.now() - started;
    let audio: Uint8Array;
    try {
      audio = await readBody(response, idleMs);
    } catch (e) {
      if (signal?.aborted) throw e;
      if (e instanceof BodyIdleTimeout) {
        throw new TtsUnavailableError(`The EVREN speech response stalled for ${idleMs} ms.`, { cause: e });
      }
      throw new TtsUnavailableError("The EVREN speech response was cut off.", { cause: e });
    }
    const requestId = response.headers.get("x-evren-request-id") ?? response.headers.get("x-request-id") ?? undefined;
    const quotaWeight = parseQuotaWeight(response.headers.get("x-evren-quota-weight"));
    let sampleRate: number;
    try {
      sampleRate = wavSampleRate(audio);
    } catch (e) {
      throw new TtsRequestError(
        `EVREN returned audio that is not a WAV file (${e instanceof Error ? e.message : String(e)}).`,
        { code: "TTS_BAD_AUDIO", cause: e },
      );
    }
    logger.info("evren.tts", {
      model: config.model,
      voice: req.voice,
      chars: req.text.length,
      headersMs,
      totalMs: clock.now() - started,
      quotaWeight,
      requestId,
    });
    const result: EvrenTtsResult = { audio, sampleRate, requestId };
    if (quotaWeight !== undefined) result.quotaWeight = quotaWeight;
    return result;
  }

  return {
    name: "evren",
    synthesize(req, signal) {
      if (req.text.length > MAX_TTS_CHARS) {
        return Promise.reject(
          new TtsRequestError(`TTS input is ${req.text.length} characters; the limit is ${MAX_TTS_CHARS}.`),
        );
      }

      let lastAttempt = 0;
      let lastTimedOut = false;
      return withRetry(
        async (n) => {
          lastAttempt = n;
          lastTimedOut = false;
          try {
            return await withCapacityRetry(() => attempt(req, signal), {
              endpoint: "tts",
              logger,
              clock,
              random: deps.random,
              signal,
              maxTotalWaitMs: deps.capacityBudgetMs,
              permits: deps.permits,
            });
          } catch (err) {
            if (signal?.aborted) throw err;
            lastTimedOut = isTimeout(err);
            const e = toTtsError(err, clock.now());
            logger.warn("evren.tts.error", {
              code: e.code,
              retryable: e.retryable,
              timeout: lastTimedOut,
              message: e.message,
            });
            reportAccountExhausted(toLlmError(err, clock.now()), logger, { endpoint: "tts", model: config.model });
            throw e;
          }
        },
        {
          classify: (e) => {
            if (lastTimedOut && lastAttempt >= MAX_TIMEOUT_ATTEMPTS) return { retry: false };
            if (isCapacityFailure(e)) return { retry: false };
            return classifyTtsError(e, clock.now());
          },
          maxAttempts: deps.maxAttempts ?? MAX_ATTEMPTS,
          baseMs: 1000,
          capMs: 30_000,
          clock,
          signal,
          random: deps.random,
          onRetry: ({ attempt: n, delayMs }) => logger.warn("evren.tts.retry", { attempt: n, delayMs }),
        },
      );
    },
  };
}
