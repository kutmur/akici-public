import { afterEach, describe, expect, it, vi } from "vitest";
import { CapacityExhaustedError } from "../../../src/core/errors";
import type { JobRuntime, SpendLedger } from "../../../src/core/ports";
import { QueueFullError } from "../../../src/server/pipeline/errors";
import type { MeResponse } from "../../../src/shared/contracts";
import { TEST_USER, testHeaders } from "../pipeline/helpers";
import { costOf, Gate, PROMPT, startHarness, until, type Harness } from "./harness";

const KEY = "zz-SENTINEL-KEY-0123456789abcdefghij";
const RESERVE = 0.05;

let h: Harness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await h?.close();
  h = undefined;
});

const balance = async (hh: Harness) => {
  const { quota } = JSON.parse((await hh.get("/api/me")).text) as MeResponse;
  return quota ? quota.balance : Number.NaN;
};

function spied(base: SpendLedger) {
  const calls = { reserve: 0, release: 0, commit: [] as number[] };
  const spend: SpendLedger = {
    reserve: (id, usd) => {
      calls.reserve++;
      return base.reserve(id, usd);
    },
    release: (id) => {
      calls.release++;
      return base.release(id);
    },
    commit: (id, a) => {
      calls.commit.push(a.usd);
      return base.commit(id, a);
    },
    remaining: () => base.remaining(),
  };
  return { spend, calls };
}

describe("POST /api/jobs ignores X-Gemini-Key", () => {
  it.each([
    ["an empty", ""],
    ["a whitespace-only", "   "],
    ["a malformed", KEY + ",other"],
    ["a well-formed", KEY],
  ])("treats %s header like a normal system job and never uses or logs it", async (_n, value) => {
    const runtimes: JobRuntime[] = [];
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: String(RESERVE) }, (base) => ({
      llmFactory: (rt, cost) => {
        runtimes.push(rt);
        return base.llmFactory(rt, cost);
      },
    }));
    const before = await balance(h);
    const res = await h.post(PROMPT, { "x-gemini-key": value });
    expect(res.status).toBe(202);
    const job = await h.finish(res.json.job!.id);
    expect(job.status).toBe("ready");
    expect(runtimes.map((r) => r.quotaKind)).toEqual(["system"]);
    expect(Object.keys(runtimes[0]!)).not.toContain("byokKey");
    expect(JSON.stringify(runtimes[0])).not.toContain(KEY);
    expect(await balance(h)).toBe(before - 1);
    expect(h.logs.join("\n")).not.toContain(KEY);
    expect(h.bodies.join("\n")).not.toContain(KEY);
  });

  it("treats a repeated header like a normal system job", async () => {
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1" });
    const headers = new Headers({ "content-type": "application/json", ...testHeaders() });
    headers.append("x-gemini-key", KEY);
    headers.append("x-gemini-key", KEY);
    const res = await fetch(`${h.base}/api/jobs`, { method: "POST", headers, body: JSON.stringify(PROMPT) });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { job: { id: string } };
    expect((await h.finish(body.job.id)).status).toBe("ready");
    expect(h.logs.join("\n")).not.toContain(KEY);
  });
});

describe("POST /api/jobs without a system LLM", () => {
  it("answers 503 CONFIG_ERROR for a system job before reserving or debiting", async () => {
    let probe: ReturnType<typeof spied> | undefined;
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1" }, (base) => {
      probe = spied(base.spend);
      return { spend: probe.spend };
    });
    h.c.systemLlmConfigured = false;
    const before = await balance(h);
    const res = await h.post(PROMPT);
    expect(res.status).toBe(503);
    expect(res.json.error?.code).toBe("CONFIG_ERROR");
    expect(probe!.calls.reserve).toBe(0);
    expect(h.c.repository.list()).toHaveLength(0);
    expect(await balance(h)).toBe(before);
  });
});

describe("POST /api/jobs failure cleanup", () => {
  it("serves the job from EVREN without a reservation when the reserve itself fails on capacity", async () => {
    const reserved: string[] = [];
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1" }, (base) => ({
      spend: {
        ...base.spend,
        remaining: () => base.spend.remaining(),
        reserve: async (id) => {
          reserved.push(id);
          throw new CapacityExhaustedError();
        },
        commit: (id, a) => base.spend.commit(id, a),
        release: (id) => base.spend.release(id),
      },
    }));
    const before = await balance(h);
    const res = await h.post(PROMPT);
    expect(res.status).toBe(202);
    expect(reserved).toHaveLength(1);
    expect((await h.finish(res.json.job!.id)).status).toBe("ready");
    expect(costOf(h, res.json.job!.id).attempts.map((a) => a.provider)).toEqual(["evren"]);
    expect(h.logs.some((l) => l.includes("llm.gemini_capped"))).toBe(true);
    expect(await balance(h)).toBe(before - 1);
    expect((await h.c.spend.remaining()).usd).toBeLessThanOrEqual(1);
  });

  it("answers 429 QUEUE_FULL and releases the reservation when submit throws QueueFull", async () => {
    let probe: ReturnType<typeof spied> | undefined;
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: String(RESERVE) }, (base) => {
      probe = spied(base.spend);
      return { spend: probe.spend };
    });
    vi.spyOn(h.c.orchestrator, "submit").mockImplementation(() => {
      throw new QueueFullError();
    });
    const before = await balance(h);
    const res = await h.post(PROMPT);
    expect(res.status).toBe(429);
    expect(res.json.error?.code).toBe("QUEUE_FULL");
    expect(probe!.calls.reserve).toBe(1);
    expect(probe!.calls.release).toBe(1);
    expect((await h.c.spend.remaining()).usd).toBe(1);
    expect(await balance(h)).toBe(before);
  });

  it("leaves no queued ghost, keeps the credit and releases the reservation when submit setup fails", async () => {
    let probe: ReturnType<typeof spied> | undefined;
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: String(RESERVE) }, (base) => {
      probe = spied(base.spend);
      return { spend: probe.spend };
    });

    vi.spyOn(h.c.artifacts, "jobDir").mockImplementation(() => {
      throw new Error("disk gone");
    });
    const before = await balance(h);
    const res = await h.post(PROMPT);
    expect(res.status).toBe(500);
    const jobs = h.c.repository.list();
    expect(jobs.filter((j) => j.status === "queued")).toHaveLength(0);
    expect(jobs.every((j) => j.status === "failed")).toBe(true);
    expect(probe!.calls.release).toBe(1);
    expect((await h.c.spend.remaining()).usd).toBe(1);
    expect(await balance(h)).toBe(before);
  });

  it("answers 429 for a real full queue and leaves only the accepted jobs reserved", async () => {
    const gates: Gate[] = [];
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: String(RESERVE) }, (base) => ({
      maxConcurrent: 1,
      maxQueued: 0,
      llmFactory: (rt, cost) => {
        const g = new Gate(base.llmFactory(rt, cost));
        gates.push(g);
        return g;
      },
    }));
    const first = await h.post(PROMPT);
    expect(first.status).toBe(202);
    await until(() => gates[0]?.waiters.length === 1, "the first LLM call");
    const second = await h.post(PROMPT);
    expect(second.status).toBe(429);
    expect(h.c.repository.list()).toHaveLength(1);
    expect((await h.c.spend.remaining()).usd).toBeCloseTo(1 - RESERVE, 10);
    gates[0]!.releaseAll();
    await h.finish(first.json.job!.id);
  });
});

describe("POST /api/jobs concurrency", () => {
  it("reserves for at most two of five simultaneous jobs and sends the rest to EVREN", async () => {
    const gates: Gate[] = [];
    h = await startHarness(
      { SPEND_CAP_USD_DAILY: String(2 * RESERVE), JOB_COST_RESERVE_USD: String(RESERVE), ADMIN_USER_IDS: TEST_USER },
      (base) => ({
        maxConcurrent: 5,
        llmFactory: (rt, cost) => {
          const g = new Gate(base.llmFactory(rt, cost));
          gates.push(g);
          return g;
        },
      }),
    );
    const results = await Promise.all(Array.from({ length: 5 }, () => h!.post(PROMPT)));
    const accepted = results.filter((r) => r.status === 202);
    const refused = results.filter((r) => r.status !== 202);
    expect(accepted).toHaveLength(5);
    expect(refused).toHaveLength(0);
    expect(h.c.repository.list()).toHaveLength(5);
    const rem = await h.c.spend.remaining();
    expect(rem.usd).toBeGreaterThanOrEqual(0);
    expect(rem.usd).toBeCloseTo(0, 10);
    await until(() => gates.length === 5 && gates.every((g) => g.waiters.length === 1), "all LLM calls");
    gates.forEach((g) => g.releaseAll());
    for (const r of accepted) expect((await h.finish(r.json.job!.id)).status).toBe("ready");
    const firsts = accepted.map((r) => costOf(h!, r.json.job!.id).attempts[0]?.provider).sort();
    expect(firsts).toEqual(["evren", "evren", "evren", "gemini", "gemini"]);
    expect((await h.c.spend.remaining()).usd).toBeGreaterThanOrEqual(0);
  });
});
