import { LlmAuthError, LlmRateLimitedError, LlmSafetyBlockedError, LlmUnavailableError } from "../../core/errors";
import type { LlmClient, LlmProgress, LlmRequest, LlmResult } from "../../core/ports";
import { loadFixtureXml } from "./fake-llm";
import type { Sleeper } from "./sleep";

export const FAKE_GEMINI_BEHAVIORS = ["ok", "error", "slow", "invalid_key", "quota", "safety"] as const;
export type FakeGeminiBehavior = (typeof FAKE_GEMINI_BEHAVIORS)[number];

export function parseFakeGeminiBehavior(value: string | undefined): FakeGeminiBehavior | undefined {
  return FAKE_GEMINI_BEHAVIORS.find((b) => b === value);
}

export interface FakeGeminiOptions {
  sleeper: Sleeper;

  behavior?: FakeGeminiBehavior;
  xml?: string | (() => string);
  steps?: number;
  stepDelayMs?: number;

  firstChunkDelayMs?: number;
}

export class FakeGeminiClient implements LlmClient {
  calls = 0;

  constructor(private readonly opts: FakeGeminiOptions) {}

  async complete(
    _req: LlmRequest,
    o: { signal?: AbortSignal; onProgress?: (p: LlmProgress) => void } = {},
  ): Promise<LlmResult> {
    this.calls++;
    o.signal?.throwIfAborted();
    const behavior = this.opts.behavior ?? parseFakeGeminiBehavior(process.env.FAKE_GEMINI) ?? "ok";
    switch (behavior) {
      case "error":
        throw new LlmUnavailableError("The fake Gemini is unavailable.");
      case "invalid_key":
        throw new LlmAuthError();
      case "quota":
        throw new LlmRateLimitedError();
      case "safety":
        throw new LlmSafetyBlockedError();
      default:
        break;
    }
    const xml = this.opts.xml;
    const content = typeof xml === "function" ? xml() : (xml ?? loadFixtureXml());
    if (behavior === "slow") await this.opts.sleeper.sleep(this.opts.firstChunkDelayMs ?? 60_000, o.signal);
    const steps = this.opts.steps ?? 6;
    for (let i = 1; i <= steps; i++) {
      await this.opts.sleeper.sleep(this.opts.stepDelayMs ?? 120, o.signal);
      o.signal?.throwIfAborted();
      o.onProgress?.({ contentChars: Math.round((content.length * i) / steps), reasoningChars: 0 });
    }
    return {
      content,
      finishReason: "stop",
      provider: "gemini",
      model: "fake-gemini",
      usageDetail: { inputTokens: 1200, outputTokens: 3400, cachedInputTokens: 0, thoughtTokens: 0 },
      usage: { promptTokens: 1200, completionTokens: 3400 },
    };
  }
}
