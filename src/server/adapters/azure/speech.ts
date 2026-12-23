import { TtsAuthError } from "./errors";
import { TtsRateLimitedError, TtsRequestError, TtsUnavailableError, type AppError } from "../../../core/errors";
import type { Clock, Logger, TtsClient, TtsRequest, TtsResult } from "../../../core/ports";
import { parseRetryAfter, withRetry } from "../../../core/retry";
import { registerSecret } from "../../redact";

export interface AzureSpeechOptions {
  apiKey: string;
  region: string;

  voiceMap: Record<string, string>;
  fetch?: typeof fetch;
  clock: Clock;
  logger: Logger;

  maxAttempts?: number;
  random?: () => number;

  timeoutMs?: number;
}

export const AZURE_DEFAULT_VOICE = "tr-TR-EmelNeural";
const OUTPUT_FORMAT = "riff-24khz-16bit-mono-pcm";
const SAMPLE_RATE = 24000;
const LANG = "tr-TR";

export function resolveAzureVoice(voiceMap: Record<string, string>, voice: string): string {
  const mapped = voiceMap[voice];
  if (mapped !== undefined) return mapped;
  if (Object.values(voiceMap).includes(voice)) return voice;
  return voiceMap.ece ?? AZURE_DEFAULT_VOICE;
}

function escapeXml(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) out += " ";
    else if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (ch === "'") out += "&apos;";
    else out += ch;
  }
  return out;
}

export function buildSsml(text: string, azureVoice: string): string {
  return (
    `<speak version='1.0' xml:lang='${LANG}'>` +
    `<voice xml:lang='${LANG}' name='${escapeXml(azureVoice)}'>${escapeXml(text)}</voice></speak>`
  );
}

function isRiff(b: Uint8Array): boolean {
  return b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === "RIFF";
}

export function createAzureSpeechClient(opts: AzureSpeechOptions): TtsClient {
  const { apiKey, region, clock, logger } = opts;
  const doFetch = opts.fetch ?? fetch;
  registerSecret(apiKey);
  const url = `https://${encodeURIComponent(region)}.tts.speech.microsoft.com/cognitiveservices/v1`;

  function fromStatus(res: Response): AppError {
    const afterMs = parseRetryAfter(res.headers.get("retry-after"), clock.now());
    const s = res.status;
    if (s === 401 || s === 403) {
      return new TtsAuthError(`Azure Speech rejected the key or region (HTTP ${s}).`);
    }
    if (s === 429) return new TtsRateLimitedError(`Azure Speech rate limit (HTTP 429).`, { retryAfterMs: afterMs });
    if (s >= 500) return new TtsUnavailableError(`Azure Speech error (HTTP ${s}).`, { retryAfterMs: afterMs });
    return new TtsRequestError(`Azure Speech rejected the request (HTTP ${s}).`);
  }

  async function attempt(req: TtsRequest, callerSignal: AbortSignal | undefined): Promise<TtsResult> {
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, opts.timeoutMs ?? 30_000);
    const onAbort = () => ctl.abort(callerSignal?.reason);
    if (callerSignal?.aborted) onAbort();
    else callerSignal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await attemptOnce(req, callerSignal, ctl.signal, () => timedOut);
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onAbort);
    }
  }

  async function attemptOnce(
    req: TtsRequest,
    signal: AbortSignal | undefined,
    fetchSignal: AbortSignal,
    timedOut: () => boolean,
  ): Promise<TtsResult> {
    const started = clock.now();
    const azureVoice = resolveAzureVoice(opts.voiceMap, req.voice);
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": apiKey,
          "Content-Type": "application/ssml+xml",
          "X-Microsoft-OutputFormat": OUTPUT_FORMAT,
          "User-Agent": "akici",
        },
        body: buildSsml(req.text, azureVoice),
        signal: fetchSignal,
      });
    } catch (e) {
      if (signal?.aborted) throw signal.reason ?? e;
      if (timedOut()) throw new TtsUnavailableError("Azure Speech timed out.", { cause: e });
      throw new TtsUnavailableError("Could not reach Azure Speech.", { cause: e });
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw fromStatus(res);
    }
    let audio: Uint8Array;
    try {
      audio = new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      if (signal?.aborted) throw signal.reason ?? e;
      if (timedOut()) throw new TtsUnavailableError("Azure Speech timed out.", { cause: e });
      throw new TtsUnavailableError("The Azure Speech response was cut off.", { cause: e });
    }
    if (!isRiff(audio)) {
      throw new TtsRequestError("Azure Speech returned audio that is not a WAV file.", { code: "TTS_BAD_AUDIO" });
    }
    logger.info("azure.tts", {
      voice: azureVoice,
      chars: req.text.length,
      durationMs: clock.now() - started,
    });
    return { audio, sampleRate: SAMPLE_RATE, requestId: res.headers.get("x-requestid") ?? undefined };
  }

  return {
    name: "azure",
    synthesize(req, signal) {
      return withRetry(
        async () => {
          try {
            return await attempt(req, signal);
          } catch (err) {
            if (!signal?.aborted && err instanceof Error && "code" in err) {
              const e = err as AppError;
              logger.warn("azure.tts.error", { code: e.code, retryable: e.retryable, message: e.message });
            }
            throw err;
          }
        },
        {
          classify: (e) => {
            const a = e as Partial<AppError>;
            return { retry: a.retryable === true, afterMs: a.retryAfterMs };
          },
          maxAttempts: opts.maxAttempts ?? 4,
          baseMs: 1000,
          capMs: 30_000,
          clock,
          signal,
          random: opts.random,
          onRetry: ({ attempt: n, delayMs }) => logger.warn("azure.tts.retry", { attempt: n, delayMs }),
        },
      );
    },
  };
}
