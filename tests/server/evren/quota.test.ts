import { describe, expect, it } from "vitest";
import { FakeClock } from "../../../src/server/adapters/clock";
import {
  createEvrenQuotaReader,
  DailyQuotaWatch,
  EvrenQuotaUnavailableError,
  LOW_QUOTA_LOG_INTERVAL_MS,
  parseQuota,
  QUOTA_CACHE_TTL_MS,
  unconfiguredQuotaReader,
} from "../../../src/server/adapters/evren/quota";
import { createFakeQuotaReader } from "../../../src/server/fakes/fake-quota";
import { KEY, memoryLogger } from "./helpers";

const QUOTA_BODY = {
  used_tokens: 1200,
  cap: 2_500_000,
  window_minutes: 5,
  reset_at: "2026-12-22T17:14:00+00:00",
  usage_ratio: 0,
  level: "ok",
  held_cr: "1.5",
  remaining_cr: "100",
  daily_used_tokens: 90_126,
  daily_limit_tokens: 25_000_000,
  daily_remaining_tokens: 24_909_874,
  daily_reset_at: "2026-12-23T00:00:00Z",
  concurrent_requests: 1,
  concurrency_limit: 8,
};

describe("DailyQuotaWatch", () => {
  it("warns below 10 percent of 25M at most once per interval", () => {
    const log = memoryLogger();
    const w = new DailyQuotaWatch();
    w.observe(2_600_000, 0, log.logger);
    expect(log.lines).toEqual([]);
    w.observe(2_400_000, 0, log.logger);
    w.observe(2_000_000, 1000, log.logger);
    expect(log.lines).toHaveLength(1);
    expect(log.lines[0]).toEqual({
      level: "warn",
      msg: "evren.daily_quota_low",
      f: { dailyRemainingTokens: 2_400_000, dailyCapTokens: 25_000_000, ratio: 0.096 },
    });
    w.observe(1_000_000, LOW_QUOTA_LOG_INTERVAL_MS, log.logger);
    expect(log.lines).toHaveLength(2);
  });

  it("ignores a missing header", () => {
    const log = memoryLogger();
    new DailyQuotaWatch().observe(undefined, 0, log.logger);
    expect(log.lines).toEqual([]);
  });
});

describe("parseQuota", () => {
  it("maps the documented fields and drops credit balances", () => {
    const q = parseQuota(QUOTA_BODY, "2026-12-22T17:10:00.000Z");
    expect(q).toEqual({
      fetchedAt: "2026-12-22T17:10:00.000Z",
      level: "ok",
      windowCapTokens: 2_500_000,
      windowUsedTokens: 1200,
      windowMinutes: 5,
      windowResetAt: "2026-12-22T17:14:00+00:00",
      dailyLimitTokens: 25_000_000,
      dailyUsedTokens: 90_126,
      dailyRemainingTokens: 24_909_874,
      dailyResetAt: "2026-12-23T00:00:00Z",
      concurrentRequests: 1,
      concurrencyLimit: 8,
    });
    expect(JSON.stringify(q)).not.toContain("remaining_cr");
  });

  it("tolerates junk", () => {
    expect(parseQuota("nope", "t")).toEqual({ fetchedAt: "t" });
    expect(parseQuota({ cap: -1, level: 5, concurrency_limit: "8" }, "t")).toEqual({ fetchedAt: "t" });
  });
});

describe("createEvrenQuotaReader", () => {
  const setup = (replies: Array<() => Response>) => {
    const clock = new FakeClock(1_000_000, true);
    const log = memoryLogger();
    const calls: Array<{ url: string; auth: string | null }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const r = new Request(input, init);
      calls.push({ url: r.url, auth: r.headers.get("authorization") });
      const next = replies.shift();
      if (!next) throw new Error("unexpected extra call");
      return next();
    };
    const reader = createEvrenQuotaReader({
      target: { baseUrl: "https://evren.test/v1/", apiKey: KEY, fetch: fetchImpl },
      clock,
      logger: log.logger,
    });
    return { reader, clock, log, calls };
  };
  const ok = () => new Response(JSON.stringify(QUOTA_BODY), { status: 200 });

  it("reads GET /v1/quota server-side with the bearer key and caches it for 60 s", async () => {
    const s = setup([ok, ok]);
    const a = await s.reader.read();
    expect(a.dailyRemainingTokens).toBe(24_909_874);
    expect(s.calls).toEqual([{ url: "https://evren.test/v1/quota", auth: `Bearer ${KEY}` }]);
    s.clock.advance(QUOTA_CACHE_TTL_MS - 1);
    await s.reader.read();
    expect(s.calls).toHaveLength(1);
    s.clock.advance(1);
    await s.reader.read();
    expect(s.calls).toHaveLength(2);
  });

  it("feeds daily_limit_tokens into the low-quota watch", async () => {
    const clock = new FakeClock(0);
    const log = memoryLogger();
    const watch = new DailyQuotaWatch();
    const body = { ...QUOTA_BODY, daily_limit_tokens: 10_000_000 };
    const reader = createEvrenQuotaReader({
      target: { baseUrl: "https://evren.test/v1", apiKey: KEY, fetch: async () => new Response(JSON.stringify(body)) },
      clock,
      logger: log.logger,
      watch,
    });
    watch.observe(2_000_000, 0, log.logger);
    expect(log.lines).toHaveLength(1);
    await reader.read();
    const other = memoryLogger();
    const fresh = new DailyQuotaWatch();
    fresh.setCap(10_000_000);
    fresh.observe(2_000_000, 0, other.logger);
    expect(other.lines).toEqual([]);
    watch.observe(900_000, LOW_QUOTA_LOG_INTERVAL_MS, log.logger);
    expect(log.lines[1]?.f).toMatchObject({ dailyCapTokens: 10_000_000, ratio: 0.09 });
  });

  it("ignores an invalid cap", () => {
    const log = memoryLogger();
    const w = new DailyQuotaWatch();
    w.setCap(0);
    w.setCap(undefined);
    w.observe(2_400_000, 0, log.logger);
    expect(log.lines[0]?.f).toMatchObject({ dailyCapTokens: 25_000_000 });
  });

  it("shares one in-flight request", async () => {
    const s = setup([ok]);
    const [a, b] = await Promise.all([s.reader.read(), s.reader.read()]);
    expect(a).toBe(b);
    expect(s.calls).toHaveLength(1);
  });

  it("fails without caching and logs only the status", async () => {
    const s = setup([() => new Response(JSON.stringify({ error: { message: KEY } }), { status: 401 }), ok]);
    await expect(s.reader.read()).rejects.toBeInstanceOf(EvrenQuotaUnavailableError);
    expect(s.log.lines).toEqual([{ level: "warn", msg: "evren.quota_unavailable", f: { status: 401 } }]);
    expect((await s.reader.read()).concurrencyLimit).toBe(8);
  });

  it("reports a network failure as status 0", async () => {
    const s = setup([
      () => {
        throw new Error("down");
      },
    ]);
    const err = await s.reader.read().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EvrenQuotaUnavailableError);
    expect((err as EvrenQuotaUnavailableError).status).toBe(0);
  });
});

describe("fake and unconfigured readers", () => {
  it("the fake reader reports a full day", async () => {
    const q = await createFakeQuotaReader(new FakeClock(0)).read();
    expect(q.dailyRemainingTokens).toBe(25_000_000);
    expect(q.concurrencyLimit).toBe(8);
  });

  it("the unconfigured reader is not configured", async () => {
    expect(unconfiguredQuotaReader.configured).toBe(false);
    await expect(unconfiguredQuotaReader.read()).rejects.toBeInstanceOf(EvrenQuotaUnavailableError);
  });
});
