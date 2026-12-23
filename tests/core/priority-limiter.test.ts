import { describe, expect, it } from "vitest";
import {
  PermitWaitTimeoutError,
  PriorityLimiter,
  type LimiterLane,
  type ReleasePermit,
} from "../../src/core/priority-limiter";

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function track(limiter: PriorityLimiter, lane: LimiterLane, label: string, order: string[], signal?: AbortSignal) {
  return limiter.acquire(lane, signal).then((release) => {
    order.push(label);
    return release;
  });
}

describe("PriorityLimiter", () => {
  it("rejects a non-integer or zero size", () => {
    expect(() => new PriorityLimiter(0)).toThrow(RangeError);
    expect(() => new PriorityLimiter(2.5)).toThrow(RangeError);
    expect(() => new PriorityLimiter(2, { maxInteractiveStreak: 0 })).toThrow(RangeError);
    expect(() => new PriorityLimiter(2, { interactiveReserve: 2 })).toThrow(RangeError);
    expect(() => new PriorityLimiter(2, { interactiveReserve: -1 })).toThrow(RangeError);
  });

  it("never runs more than max tasks at once", async () => {
    const limiter = new PriorityLimiter(3);
    let active = 0;
    let peak = 0;
    const task = async () => {
      active++;
      peak = Math.max(peak, active);
      await flush();
      active--;
    };
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => limiter.run(i % 2 === 0 ? "interactive" : "pipeline", task)),
    );
    expect(peak).toBe(3);
    expect(limiter.inFlight).toBe(0);
    expect(limiter.waiting()).toBe(0);
  });

  it("grants waiting interactive calls before waiting pipeline calls, FIFO within a lane", async () => {
    const limiter = new PriorityLimiter(1);
    const order: string[] = [];
    const releases = new Map<string, Promise<ReleasePermit>>();
    let release = await limiter.acquire("pipeline");
    for (const [lane, label] of [
      ["pipeline", "p1"],
      ["pipeline", "p2"],
      ["interactive", "i1"],
      ["interactive", "i2"],
    ] as const) {
      releases.set(label, track(limiter, lane, label, order));
    }
    expect(limiter.waiting("pipeline")).toBe(2);
    expect(limiter.waiting("interactive")).toBe(2);
    for (let i = 0; i < 4; i++) {
      release();
      await flush();
      release = await releases.get(order[order.length - 1]!)!;
    }
    release();
    expect(order).toEqual(["i1", "i2", "p1", "p2"]);
  });

  it("serves one pipeline call after the maximum interactive streak so pipeline work is not starved", async () => {
    const limiter = new PriorityLimiter(1, { maxInteractiveStreak: 2 });
    const order: string[] = [];
    const releases = new Map<string, Promise<ReleasePermit>>();
    const held = await limiter.acquire("pipeline");
    releases.set("p1", track(limiter, "pipeline", "p1", order));
    for (const n of [1, 2, 3, 4]) releases.set(`i${n}`, track(limiter, "interactive", `i${n}`, order));
    let release = held;
    for (let i = 0; i < 5; i++) {
      release();
      await flush();
      release = await releases.get(order[order.length - 1]!)!;
    }
    release();
    expect(order).toEqual(["i1", "i2", "p1", "i3", "i4"]);
  });

  it("removes an aborted waiter from the queue without taking a permit", async () => {
    const limiter = new PriorityLimiter(1);
    const order: string[] = [];
    const held = await limiter.acquire("pipeline");
    const ctl = new AbortController();
    const aborted = track(limiter, "interactive", "aborted", order, ctl.signal);
    const next = track(limiter, "pipeline", "next", order);
    ctl.abort(new Error("gone"));
    await expect(aborted).rejects.toThrow("gone");
    expect(limiter.waiting()).toBe(1);
    held();
    const release = await next;
    expect(order).toEqual(["next"]);
    expect(limiter.inFlight).toBe(1);
    release();
    expect(limiter.inFlight).toBe(0);
  });

  it("rejects at once when the signal is already aborted", async () => {
    const limiter = new PriorityLimiter(1);
    const ctl = new AbortController();
    ctl.abort(new Error("early"));
    await expect(limiter.acquire("pipeline", ctl.signal)).rejects.toThrow("early");
    expect(limiter.inFlight).toBe(0);
  });

  it("ignores a second release of the same permit", async () => {
    const limiter = new PriorityLimiter(2);
    const a = await limiter.acquire("pipeline");
    await limiter.acquire("pipeline");
    a();
    a();
    expect(limiter.inFlight).toBe(1);
  });

  it("keeps the reserved permits for the interactive lane", async () => {
    const limiter = new PriorityLimiter(3, { interactiveReserve: 1 });
    const order: string[] = [];
    await limiter.acquire("pipeline");
    await limiter.acquire("pipeline");
    const blocked = track(limiter, "pipeline", "p3", order);
    await flush();
    expect(order).toEqual([]);
    expect(limiter.inFlight).toBe(2);
    const interactive = await limiter.acquire("interactive");
    expect(limiter.inFlight).toBe(3);
    interactive();
    await flush();
    expect(order).toEqual([]);
    expect(limiter.waiting("pipeline")).toBe(1);
    void blocked;
  });

  it("gives a pipeline waiter a permit once the in-flight count drops below the reserve line", async () => {
    const limiter = new PriorityLimiter(2, { interactiveReserve: 1 });
    const order: string[] = [];
    const first = await limiter.acquire("pipeline");
    const second = track(limiter, "pipeline", "p2", order);
    await flush();
    expect(order).toEqual([]);
    first();
    const release = await second;
    expect(order).toEqual(["p2"]);
    release();
    expect(limiter.inFlight).toBe(0);
  });

  it("rejects a lane wait past its cap with PermitWaitTimeoutError and leaves the queue clean", async () => {
    const limiter = new PriorityLimiter(1);
    const held = await limiter.acquire("pipeline");
    const err = await limiter
      .lane("interactive", { maxWaitMs: 20 })
      .acquire()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermitWaitTimeoutError);
    expect(err).toMatchObject({ lane: "interactive", waitedMs: 20 });
    expect(limiter.waiting()).toBe(0);
    held();
    expect(limiter.inFlight).toBe(0);
  });

  it("passes a caller abort through a capped lane unchanged", async () => {
    const limiter = new PriorityLimiter(1);
    const held = await limiter.acquire("pipeline");
    const ctl = new AbortController();
    const pending = limiter.lane("interactive", { maxWaitMs: 5000 }).acquire(ctl.signal);
    ctl.abort(new Error("caller gone"));
    await expect(pending).rejects.toThrow("caller gone");
    held();
  });
});
