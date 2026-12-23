import { LlmUnavailableError } from "../../core/errors";
import type { LlmClient, LlmProgress, LlmRequest, LlmResult } from "../../core/ports";
import { FIXTURE_EXPLAINER_XML } from "./fixture-explainer";
import type { Sleeper } from "./sleep";

export const FAKE_STAGES = ["llm", "validating", "tts", "verifying"] as const;
export type FakeFailStage = (typeof FAKE_STAGES)[number];

export function parseFailStage(value: string | undefined): FakeFailStage | undefined {
  return FAKE_STAGES.find((s) => s === value);
}

export function loadFixtureXml(): string {
  return FIXTURE_EXPLAINER_XML;
}

export interface FakeLlmOptions {
  sleeper: Sleeper;
  xml?: string;

  steps?: number;

  stepDelayMs?: number;
  failStage?: FakeFailStage;
}

let brokenSeq = 0;

export function brokenXml(): string {
  return `<item anchor="x${++brokenSeq}" title="Broken"></item>`;
}

export class FakeLlmClient implements LlmClient {
  calls = 0;

  constructor(private readonly opts: FakeLlmOptions) {}

  async complete(
    _req: LlmRequest,
    o: { signal?: AbortSignal; onProgress?: (p: LlmProgress) => void } = {},
  ): Promise<LlmResult> {
    this.calls++;
    const { failStage, sleeper } = this.opts;
    if (failStage === "llm") throw new LlmUnavailableError("The fake LLM is unavailable.");

    const content = failStage === "validating" ? brokenXml() : (this.opts.xml ?? loadFixtureXml());
    const steps = this.opts.steps ?? 6;
    for (let i = 1; i <= steps; i++) {
      await sleeper.sleep(this.opts.stepDelayMs ?? 120, o.signal);
      o.onProgress?.({ contentChars: Math.round((content.length * i) / steps), reasoningChars: 0 });
    }
    return { content, finishReason: "stop" };
  }
}
