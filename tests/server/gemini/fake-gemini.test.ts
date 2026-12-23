import { afterEach, describe, expect, it } from "vitest";
import {
  LlmAuthError,
  LlmRateLimitedError,
  LlmSafetyBlockedError,
  LlmUnavailableError,
} from "../../../src/core/errors";
import {
  FakeGeminiClient,
  parseFakeGeminiBehavior,
  type FakeGeminiOptions,
} from "../../../src/server/fakes/fake-gemini";

const req = { messages: [{ role: "user" as const, content: "x" }] };
const slept: number[] = [];
const sleeper = {
  sleep: async (ms: number, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    slept.push(ms);
  },
};
const mk = (o: Partial<FakeGeminiOptions> = {}) => new FakeGeminiClient({ sleeper, ...o });

afterEach(() => {
  slept.length = 0;
  delete process.env.FAKE_GEMINI;
});

describe("FakeGeminiClient", () => {
  it("ok returns the fixture with deterministic usage and counts calls", async () => {
    const c = mk();
    const ticks: number[] = [];
    const r = await c.complete(req, { onProgress: (p) => ticks.push(p.contentChars) });
    expect(r.content).toContain("<");
    expect(r.provider).toBe("gemini");
    expect(r.model).toBe("fake-gemini");
    expect(r.usageDetail).toMatchObject({ inputTokens: 1200, outputTokens: 3400, thoughtTokens: 0 });
    expect(ticks).toHaveLength(6);
    expect(ticks.at(-1)).toBe(r.content.length);
    expect(c.calls).toBe(1);
  });
  it("error", async () => {
    const c = mk({ behavior: "error" });
    await expect(c.complete(req)).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(c.calls).toBe(1);
  });
  it("invalid_key", async () => {
    await expect(mk({ behavior: "invalid_key" }).complete(req)).rejects.toBeInstanceOf(LlmAuthError);
  });
  it("quota", async () => {
    await expect(mk({ behavior: "quota" }).complete(req)).rejects.toBeInstanceOf(LlmRateLimitedError);
  });
  it("safety", async () => {
    await expect(mk({ behavior: "safety" }).complete(req)).rejects.toBeInstanceOf(LlmSafetyBlockedError);
  });
  it("slow delays the first tick by firstChunkDelayMs", async () => {
    await mk({ behavior: "slow", firstChunkDelayMs: 777 }).complete(req);
    expect(slept[0]).toBe(777);
  });
  it("reads FAKE_GEMINI from env when no behavior option is given", async () => {
    process.env.FAKE_GEMINI = "safety";
    await expect(mk().complete(req)).rejects.toBeInstanceOf(LlmSafetyBlockedError);
    expect(parseFakeGeminiBehavior("bogus")).toBeUndefined();
  });
  it("honors an aborted signal", async () => {
    const reason = new Error("stop");
    await expect(mk().complete(req, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });
});
