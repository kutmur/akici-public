import { afterEach, describe, expect, it } from "vitest";
import type { Job, JobCost } from "../../../src/core/ports";
import { costOf, PROMPT, startHarness, type Harness, type LlmFactory } from "./harness";

const SLOW = {
  LLM_FIRST_TOKEN_TIMEOUT_MS: "100",
  LLM_MIN_CHARS_PER_SEC: "0",
  LLM_SLOW_CHECK_AFTER_MS: "0",
};

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function run(
  env: Record<string, string>,
  opts: { scale?: number; factory?: (base: Harness["c"]) => LlmFactory } = {},
): Promise<{ job: Job; cost: JobCost }> {
  h = await startHarness(env, (base) => ({
    ...(opts.scale === undefined ? {} : { fakeDelayScale: opts.scale }),
    ...(opts.factory ? { llmFactory: opts.factory(base) } : {}),
  }));
  const res = await h.post(PROMPT);
  expect(res.status).toBe(202);
  const job = await h.finish(res.json.job!.id);
  return { job, cost: costOf(h, job.id) };
}

describe("LLM fallback through the pipeline", () => {
  it("falls back to evren when the system gemini errors", async () => {
    const { job, cost } = await run({ FAKE_GEMINI: "error" });
    expect(job.status).toBe("ready");
    expect(cost.usedFallback).toBe(true);
    expect(cost.llmProvider).toBe("evren");
    expect(cost.attempts.map((a) => [a.provider, a.ok])).toEqual([
      ["gemini", false],
      ["evren", true],
    ]);
    expect(cost.attempts[0]).toMatchObject({ reason: "error", errorCode: "LLM_UNAVAILABLE" });
    const meta = JSON.parse((await h!.get(`/api/jobs/${job.id}`)).text) as { job: Job };
    expect(meta.job.status).toBe("ready");
  });

  it("falls back to evren when the system gemini is too slow", async () => {
    const { job, cost } = await run({ FAKE_GEMINI: "slow", ...SLOW }, { scale: 0.01 });
    expect(job.status).toBe("ready");
    expect(cost.usedFallback).toBe(true);
    expect(cost.llmProvider).toBe("evren");
    expect(cost.attempts[0]).toMatchObject({ provider: "gemini", ok: false, reason: "first_token_timeout" });
    expect(cost.attempts.at(-1)).toMatchObject({ provider: "evren", ok: true });
  });

  it("does not fall back when the system gemini succeeds", async () => {
    const { job, cost } = await run({ FAKE_GEMINI: "ok" });
    expect(job.status).toBe("ready");
    expect(cost.usedFallback).toBe(false);
    expect(cost.llmProvider).toBe("gemini");
    expect(cost.attempts.map((a) => a.provider)).toEqual(["gemini"]);
  });

  it("fails a system job with PROMPT_REJECTED on a safety block and does not fall back", async () => {
    const { job, cost } = await run({ FAKE_GEMINI: "safety" });
    expect(job.error).toMatchObject({ stage: "llm", code: "PROMPT_REJECTED" });
    expect(cost.attempts).toHaveLength(1);
    expect(cost.attempts[0]).toMatchObject({ provider: "gemini", reason: "safety" });
  });

  it("falls back to evren when the system gemini key is rejected", async () => {
    const { job, cost } = await run({ FAKE_GEMINI: "invalid_key" });
    expect(job.status).toBe("ready");
    expect(cost.attempts[0]).toMatchObject({ provider: "gemini", ok: false, reason: "auth", errorCode: "LLM_AUTH" });
    expect(cost.llmProvider).toBe("evren");
  });

  it("fails at the llm stage with FAKE_FAIL_STAGE=llm", async () => {
    const { job, cost } = await run({ FAKE_FAIL_STAGE: "llm" });
    expect(job.status).toBe("failed");
    expect(job.error?.stage).toBe("llm");
    expect(cost.attempts.map((a) => [a.provider, a.ok])).toEqual([
      ["gemini", false],
      ["evren", false],
    ]);
  });

  it("fails at the validating stage with FAKE_FAIL_STAGE=validating after two repairs", async () => {
    const { job, cost } = await run({ FAKE_FAIL_STAGE: "validating" });
    expect(job.status).toBe("failed");
    expect(job.error).toMatchObject({ stage: "validating", code: "SCHEMA_INVALID" });

    expect(cost.attempts.map((a) => [a.provider, a.ok])).toEqual([
      ["gemini", true],
      ["gemini", true],
      ["gemini", true],
    ]);
  });

  it("repairs on the provider that answered last (sticky) after a fallback", async () => {
    const used: string[] = [];
    const { job, cost } = await run(
      { FAKE_FAIL_STAGE: "validating", FAKE_GEMINI: "error" },
      {
        factory: (base) => (rt, c) => {
          const inner = base.llmFactory(rt, c);
          return {
            complete: async (req, o) => {
              const r = await inner.complete(req, o);
              used.push(r.provider ?? "?");
              return r;
            },
          };
        },
      },
    );
    expect(job.error).toMatchObject({ stage: "validating", code: "SCHEMA_INVALID" });
    expect(used).toEqual(["evren", "evren", "evren"]);
    expect(cost.attempts.map((a) => [a.provider, a.ok])).toEqual([
      ["gemini", false],
      ["evren", true],
      ["evren", true],
      ["evren", true],
    ]);
    expect(cost.usedFallback).toBe(true);
  });

  it("hands the factory a system runtime", async () => {
    const kinds: string[] = [];
    const factory =
      (base: Harness["c"]): LlmFactory =>
      (rt, c) => (kinds.push(rt.quotaKind), base.llmFactory(rt, c));
    await run({}, { factory });
    expect(kinds).toEqual(["system"]);
  });
});
