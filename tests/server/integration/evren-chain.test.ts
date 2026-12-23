import { afterEach, describe, expect, it } from "vitest";
import {
  LlmBudgetExhaustedError,
  LlmRateLimitedError,
  LlmRequestError,
  LlmUnavailableError,
} from "../../../src/core/errors";
import type { LlmClient } from "../../../src/core/ports";
import { FakeLlmClient } from "../../../src/server/fakes/fake-llm";
import { systemClock } from "../../../src/server/adapters/clock";
import { loadRouterConfig } from "../../../src/server/config";
import { CircuitBreaker } from "../../../src/server/llm/circuit-breaker";
import { LlmRouter, type RouterProvider } from "../../../src/server/llm/router";
import { costOf, PROMPT, startHarness, type Harness } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const CHAIN = ["qwen3.8-flash-next", "deepseek-v4.1-flash", "glm-5.3"] as const;

function failing(make: () => Error, calls: string[], name: string): LlmClient {
  return {
    complete: async () => {
      calls.push(name);
      throw make();
    },
  };
}

const unavailable = () => new LlmUnavailableError("EVREN is busy (model_capacity_exhausted)");
const rateLimited = () => new LlmRateLimitedError("EVREN rate limit (rate_limit_exceeded)");
const noCredits = () => new LlmRequestError("EVREN rejected the request (insufficient_credits)");

async function run(failures: Array<(() => Error) | undefined>, gemini: (() => Error) | null = unavailable) {
  const calls: string[] = [];
  const fake = new FakeLlmClient({ sleeper: { sleep: async () => {} } });
  h = await startHarness({}, (base) => ({
    llmFactory: (_rt, cost) => {
      const ok = (name: string): LlmClient => ({
        complete: (req, opts) => {
          calls.push(name);
          return fake.complete(req, opts);
        },
      });
      const providers: RouterProvider[] = [
        {
          id: "gemini",
          model: "fake-gemini",
          client: gemini ? failing(gemini, calls, "gemini") : ok("gemini"),
        },
        ...CHAIN.map((model, i) => {
          const fail = failures[i];
          return {
            id: "evren" as const,
            model,
            client: fail ? failing(fail, calls, model) : ok(model),
          };
        }),
      ];
      return new LlmRouter({
        providers,
        config: loadRouterConfig({}),
        clock: systemClock,
        cost,
        logger: base.logger,
        breaker: new CircuitBreaker(),
      });
    },
  }));
  const res = await h.post(PROMPT);
  expect(res.status).toBe(202);
  const job = await h.finish(res.json.job!.id);
  return { job, cost: costOf(h, job.id), calls };
}

describe("EVREN fallback chain through the pipeline", () => {
  it("tries gemini, then deepseek, qwen and glm in order and stops at the first success", async () => {
    const { job, cost, calls } = await run([unavailable, rateLimited, undefined]);
    expect(job.status).toBe("ready");
    expect(calls).toEqual(["gemini", CHAIN[0], CHAIN[1], CHAIN[2]]);
    expect(cost.attempts.map((a) => [a.provider, a.model, a.ok])).toEqual([
      ["gemini", "fake-gemini", false],
      ["evren", CHAIN[0], false],
      ["evren", CHAIN[1], false],
      ["evren", CHAIN[2], true],
    ]);
    expect(cost.llmProvider).toBe("evren");
    expect(cost.llmModel).toBe(CHAIN[2]);
    expect(cost.usedFallback).toBe(true);
  });

  it.each([
    ["503 busy", unavailable],
    ["429 rate limit", rateLimited],
    ["402 insufficient credits", noCredits],
    ["daily token budget", () => new LlmBudgetExhaustedError("The EVREN daily token limit is exhausted")],
  ])("fails over through every model on %s", async (_n, fail) => {
    const { job, cost, calls } = await run([fail, fail, undefined]);
    expect(job.status).toBe("ready");
    expect(calls).toEqual(["gemini", CHAIN[0], CHAIN[1], CHAIN[2]]);
    expect(cost.attempts.filter((a) => !a.ok).map((a) => a.model)).toEqual(["fake-gemini", CHAIN[0], CHAIN[1]]);
  });

  it("stops the chain at the first model that succeeds", async () => {
    const { job, cost, calls } = await run([undefined, unavailable, unavailable]);
    expect(job.status).toBe("ready");
    expect(calls).toEqual(["gemini", CHAIN[0]]);
    expect(cost.llmModel).toBe(CHAIN[0]);
  });

  it("does not touch the chain when gemini succeeds", async () => {
    const { job, calls, cost } = await run([unavailable, unavailable, unavailable], null);
    expect(job.status).toBe("ready");
    expect(calls).toEqual(["gemini"]);
    expect(cost.usedFallback).toBe(false);
  });

  it("fails the job when every provider in the chain fails", async () => {
    const { job, calls } = await run([unavailable, rateLimited, noCredits]);
    expect(job.status).toBe("failed");
    expect(calls).toEqual(["gemini", ...CHAIN]);
  });

  it("logs each attempt with provider and model", async () => {
    await run([unavailable, noCredits, undefined]);
    const lines = h!.logs.filter((l) => l.includes("router.attempt"));
    for (const model of ["fake-gemini", ...CHAIN]) expect(lines.some((l) => l.includes(model))).toBe(true);
  });
});
