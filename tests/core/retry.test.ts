import { describe, expect, it } from "vitest";
import { parseRetryAfter, withRetry } from "../../src/core/retry";
import { FakeClock } from "../../src/server/adapters/clock";

const base = (clock: FakeClock, over = {}) => ({
  classify: () => ({ retry: true }),
  maxAttempts: 4,
  baseMs: 100,
  capMs: 1000,
  clock,
  random: () => 1,
  ...over,
});

describe("withRetry", () => {
  it("returns on success", async () => {
    const clock = new FakeClock(0, true);
    expect(await withRetry(async (a) => a, base(clock))).toBe(1);
  });

  it("applies exponential backoff with jitter bounds and cap", async () => {
    const clock = new FakeClock(0, true);
    let n = 0;
    await withRetry(
      async () => {
        if (++n < 4) throw new Error("x");
        return 1;
      },
      base(clock, { random: () => 0.5, capMs: 250 }),
    );
    expect(clock.sleeps).toEqual([50, 100, 125]);
    const c2 = new FakeClock(0, true);
    n = 0;
    await withRetry(
      async () => {
        if (++n < 3) throw new Error("x");
      },
      base(c2, { random: () => 0 }),
    );
    expect(c2.sleeps).toEqual([0, 0]);
  });

  it("honors afterMs exactly, never below 0", async () => {
    const clock = new FakeClock(0, true);
    const afters = [5000, -20];
    let n = 0;
    await withRetry(
      async () => {
        if (++n < 3) throw new Error("x");
      },
      base(clock, { classify: () => ({ retry: true, afterMs: afters.shift() }) }),
    );
    expect(clock.sleeps).toEqual([5000, 0]);
  });

  it("stops on non-retryable errors", async () => {
    const clock = new FakeClock(0, true);
    const err = new Error("fatal");
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw err;
        },
        base(clock, { classify: () => ({ retry: false }) }),
      ),
    ).rejects.toBe(err);
    expect(calls).toBe(1);
  });

  it("exhausts maxAttempts and rethrows the last error", async () => {
    const clock = new FakeClock(0, true);
    const seen: number[] = [];
    let n = 0;
    await expect(
      withRetry(
        async () => {
          throw new Error(`e${++n}`);
        },
        base(clock, { maxAttempts: 3, onRetry: (i: { attempt: number }) => seen.push(i.attempt) }),
      ),
    ).rejects.toThrow("e3");
    expect(n).toBe(3);
    expect(seen).toEqual([1, 2]);
  });

  it("rejects with the abort reason mid-sleep", async () => {
    const clock = new FakeClock();
    const ac = new AbortController();
    const p = withRetry(
      async () => {
        throw new Error("x");
      },
      base(clock, { signal: ac.signal }),
    );
    await Promise.resolve();
    await Promise.resolve();
    ac.abort(new Error("stop"));
    await expect(p).rejects.toThrow("stop");
  });

  it("does not start when already aborted", async () => {
    const ac = new AbortController();
    ac.abort(new Error("pre"));
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
        },
        base(new FakeClock(0, true), { signal: ac.signal }),
      ),
    ).rejects.toThrow("pre");
    expect(calls).toBe(0);
  });
});

describe("parseRetryAfter", () => {
  it("parses delta-seconds", () => {
    expect(parseRetryAfter("7", 0)).toBe(7000);
    expect(parseRetryAfter("1.5", 0)).toBe(1500);
  });
  it("parses HTTP-date", () => {
    const now = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
    expect(parseRetryAfter("Wed, 21 Oct 2015 07:28:10 GMT", now)).toBe(10000);
    expect(parseRetryAfter("Wed, 21 Oct 2015 07:27:00 GMT", now)).toBe(0);
  });
  it("returns undefined for garbage", () => {
    expect(parseRetryAfter("soon", 0)).toBeUndefined();
    expect(parseRetryAfter("", 0)).toBeUndefined();
    expect(parseRetryAfter(null, 0)).toBeUndefined();
    expect(parseRetryAfter(undefined, 0)).toBeUndefined();
  });
});
