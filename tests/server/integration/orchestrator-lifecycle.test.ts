import { existsSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError } from "../../../src/core/errors";
import type { JobInput, SpendLedger } from "../../../src/core/ports";
import { createPricingTable } from "../../../src/server/pricing/table";
import { redact, registerSecret } from "../../../src/server/redact";
import { costOf, PROMPT, startHarness, type Harness } from "./harness";

const KEY = "zz-SENTINEL-KEY-0123456789abcdefghij";
const MASKED = "[redacted]";
const RESERVE = 0.05;
const INPUT: JobInput = { prompt: PROMPT.prompt, language: "tr" };

let h: Harness | undefined;
let release: (() => void) | undefined;
afterEach(async () => {
  release?.();
  release = undefined;
  await h?.close();
  h = undefined;
});

const holdKey = () => {
  release = registerSecret(KEY);
};

const dropHold = () => {
  release?.();
  release = undefined;
};

describe("orchestrator.submit", () => {
  it("throws on an invalid job id and creates nothing", async () => {
    h = await startHarness();
    expect(() => h!.c.orchestrator.submit(INPUT, { quotaKind: "system" }, { id: "../etc/passwd" })).toThrow(
      /Invalid job id/,
    );
    expect(h.c.repository.list()).toHaveLength(0);
    expect(existsSync(h.sb.outDir)).toBe(false);
  });
});

describe("a throwing llmFactory", () => {
  it("fails the job with PROVIDER_UNAVAILABLE, settles the reservation and leaves no unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    try {
      h = await startHarness({ SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: String(RESERVE) }, () => ({
        llmFactory: () => {
          throw new Error(`setup exploded with ${KEY}`);
        },
      }));
      holdKey();
      const res = await h.post(PROMPT);
      expect(res.status).toBe(202);
      const job = await h.finish(res.json.job!.id);
      expect(job.status).toBe("failed");
      expect(job.error?.code).toBe("PROVIDER_UNAVAILABLE");
      expect(JSON.stringify(job)).not.toContain(KEY);
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
      expect(costOf(h, job.id).costUsd).toBe(0);
      expect(redact(KEY)).toBe(MASKED);
      dropHold();
      expect(redact(KEY)).toBe(KEY);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("returns a system reservation in full when the factory throws", async () => {
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: String(RESERVE) }, () => ({
      llmFactory: () => {
        throw new Error("no provider");
      },
    }));
    const job = await h.finish((await h.post(PROMPT)).json.job!.id);
    expect(job.error?.code).toBe("PROVIDER_UNAVAILABLE");
    expect((await h.c.spend.remaining()).usd).toBe(1);
  });

  it("keeps the code of an AppError thrown by the factory", async () => {
    h = await startHarness({}, () => ({
      llmFactory: () => {
        throw new ConfigError("bad llm config");
      },
    }));
    const job = await h.finish((await h.post(PROMPT)).json.job!.id);
    expect(job.error?.code).toBe("CONFIG_INVALID");
  });
});

describe("spend commit", () => {
  it("commits the full cost for a system job", async () => {
    const commits: Array<{ id: string; usd: number }> = [];

    const pricing = createPricingTable({
      llm: [
        {
          provider: "gemini",
          model: "fake-gemini",
          currency: "USD",
          inputPer1M: 1,
          outputPer1M: 10,
          effectiveFrom: "2000-01-01",
        },
      ],
      tts: [{ provider: "fake", model: "fake", currency: "USD", perMinute: 6, effectiveFrom: "2000-01-01" }],
    });
    h = await startHarness({ SPEND_CAP_USD_DAILY: "5" }, (base) => {
      const spend: SpendLedger = {
        reserve: (id, usd) => base.spend.reserve(id, usd),
        release: (id) => base.spend.release(id),
        remaining: () => base.spend.remaining(),
        commit: (id, a) => {
          commits.push({ id, usd: a.usd });
          return base.spend.commit(id, a);
        },
      };
      return { pricing, spend };
    });

    const sys = await h.finish((await h.post(PROMPT)).json.job!.id);
    const sc = costOf(h, sys.id);
    expect(commits.find((c) => c.id === sys.id)?.usd).toBeCloseTo(sc.costUsd, 10);
    expect(sc.costUsd).toBeCloseTo(sc.llmCostUsd! + sc.ttsCostUsd!, 12);
  });
});
