import { describe, expect, it } from "vitest";
import {
  LlmBudgetExhaustedError,
  LlmRateLimitedError,
  LlmSafetyBlockedError,
  LlmUnavailableError,
  type AppError,
} from "../../../src/core/errors";
import type { Logger } from "../../../src/core/ports";
import { FakeClock } from "../../../src/server/adapters/clock";
import {
  createGeminiClient,
  toGeminiError,
  type GeminiChunk,
  type GeminiSdkLike,
} from "../../../src/server/adapters/gemini";
import { createCostRecorder } from "../../../src/server/llm/cost-recorder";
import { createPricingTable } from "../../../src/server/pricing/table";

const KEY = "SENTINEL_KEY_abcdefghijklmnopqrstuvwxyz0123";
const MODEL = "gemini-2.5-flash-lite";
const nullLog: Logger = { info() {}, warn() {}, error() {}, child: () => nullLog };

class ApiErr extends Error {
  constructor(
    readonly status: number,
    body: unknown,
  ) {
    super(typeof body === "string" ? body : JSON.stringify(body));
  }
}
const err429 = (retryDelay?: string) =>
  new ApiErr(429, {
    error: {
      code: 429,
      message: "quota",
      status: "RESOURCE_EXHAUSTED",
      details: retryDelay ? [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }] : [],
    },
  });
const regionErr = () =>
  new ApiErr(403, {
    error: { code: 403, message: "User location is not supported for the API use.", status: "FAILED_PRECONDITION" },
  });

type Script = Array<GeminiChunk[] | Error>;
function setup(script: Script) {
  let calls = 0;
  const sdk: GeminiSdkLike = {
    async generateContentStream() {
      const step = script[Math.min(calls++, script.length - 1)]!;
      if (step instanceof Error) throw step;
      return (async function* () {
        for (const c of step) yield c;
      })();
    },
  };
  const clock = new FakeClock(0, true);
  const client = createGeminiClient({
    apiKey: KEY,
    model: MODEL,
    timeoutMs: 5000,
    maxOutputTokens: 100,
    logger: nullLog,
    clock,
    sdkFactory: () => sdk,
  });
  return { client, clock, calls: () => calls };
}
const req = { messages: [{ role: "user" as const, content: "hi" }] };
const ok: GeminiChunk[] = [{ text: "hi", candidates: [{ finishReason: "STOP" }] }];
const fail = async (p: Promise<unknown>): Promise<AppError> =>
  p.then(
    () => {
      throw new Error("expected a rejection");
    },
    (e: unknown) => e as AppError,
  );

describe("gemini 429 handling", () => {
  it("retries once after a 5s RetryInfo delay", async () => {
    const { client, clock, calls } = setup([err429("5s"), ok]);
    expect((await client.complete(req)).content).toBe("hi");
    expect(calls()).toBe(2);
    expect(clock.sleeps).toEqual([5000]);
  });

  it("keeps LlmRateLimitedError after the retry", async () => {
    const { client, calls } = setup([err429("5s")]);
    expect(await fail(client.complete(req))).toBeInstanceOf(LlmRateLimitedError);
    expect(calls()).toBe(2);
  });

  it.each([undefined, "60s"])("ends in LlmRateLimitedError for delay %s", async (delay) => {
    const { client } = setup([err429(delay)]);
    const e = await fail(client.complete(req));
    expect(e).toBeInstanceOf(LlmRateLimitedError);
  });
});

describe("gemini region errors", () => {
  it("maps an unsupported location 403 to LLM_REGION_UNSUPPORTED", async () => {
    const { client, calls } = setup([regionErr(), ok]);
    const e = await fail(client.complete(req));
    expect(e.code).toBe("LLM_REGION_UNSUPPORTED");
    expect(calls()).toBe(1);
  });

  it("recognises a location reason in the error details", () => {
    const e = new ApiErr(403, {
      error: {
        code: 403,
        message: "denied",
        status: "PERMISSION_DENIED",
        details: [{ reason: "LOCATION_UNSUPPORTED" }],
      },
    });
    expect(toGeminiError(e).code).toBe("LLM_REGION_UNSUPPORTED");
  });

  it("still treats a plain 403 as an auth problem", () => {
    expect(toGeminiError(new ApiErr(403, "forbidden")).code).not.toBe("LLM_REGION_UNSUPPORTED");
  });
});

describe("gemini empty responses", () => {
  it("rejects a stream without candidates as unavailable", async () => {
    const { client } = setup([[{ usageMetadata: { promptTokenCount: 3 } }]]);
    expect(await fail(client.complete(req))).toBeInstanceOf(LlmUnavailableError);
  });

  it("rejects an empty text with STOP as unavailable", async () => {
    const { client } = setup([[{ text: "", candidates: [{ finishReason: "STOP" }] }]]);
    expect(await fail(client.complete(req))).toBeInstanceOf(LlmUnavailableError);
  });

  it("still reports an empty MAX_TOKENS response as budget exhausted", async () => {
    const { client } = setup([[{ text: "", candidates: [{ finishReason: "MAX_TOKENS" }] }]]);
    expect(await fail(client.complete(req))).toBeInstanceOf(LlmBudgetExhaustedError);
  });

  it("checks safety before emptiness", async () => {
    const blocked = setup([[{ promptFeedback: { blockReason: "SAFETY" } }]]);
    expect(await fail(blocked.client.complete(req))).toBeInstanceOf(LlmSafetyBlockedError);
    const finish = setup([[{ text: "", candidates: [{ finishReason: "SAFETY" }] }]]);
    expect(await fail(finish.client.complete(req))).toBeInstanceOf(LlmSafetyBlockedError);
  });
});

describe("gemini usage and pricing", () => {
  const usageChunk: GeminiChunk[] = [
    {
      text: "hi",
      candidates: [{ finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 2000, thoughtsTokenCount: 500 },
    },
  ];

  it("keeps thought tokens out of outputTokens", async () => {
    const r = await setup([usageChunk]).client.complete(req);
    expect(r.usageDetail).toEqual({ inputTokens: 1000, outputTokens: 2000, thoughtTokens: 500 });
  });

  it("bills thought tokens exactly once through the pricing table", async () => {
    const r = await setup([usageChunk]).client.complete(req);
    const pricing = createPricingTable({
      llm: [
        {
          provider: "gemini",
          model: MODEL,
          currency: "USD",
          inputPer1M: 1,
          outputPer1M: 10,
          effectiveFrom: "2000-01-01",
        },
      ],
      tts: [],
    });
    const cost = createCostRecorder();
    cost.recordLlm({ provider: "gemini", model: MODEL, usage: r.usageDetail });
    const final = cost.finalize(pricing, new Date("2026-12-06T10:00:00Z"));

    expect(final.costUsd).toBeCloseTo(26000 / 1e6, 12);
    expect(final.outputTok).toBe(2000);
    expect(final.thoughtTok).toBe(500);
  });
});
