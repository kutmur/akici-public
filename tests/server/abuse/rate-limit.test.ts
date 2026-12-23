import { describe, expect, it } from "vitest";
import { FakeClock } from "../../../src/server/adapters/clock";
import { createMemoryRateLimiter } from "../../../src/server/abuse/rate-limit";

const make = (o: { limit?: number; windowMs?: number; maxKeys?: number } = {}) => {
  const clock = new FakeClock(1_000_000);
  const rl = createMemoryRateLimiter({ limit: 3, windowMs: 60_000, clock, sweepMs: 0, ...o });
  return { clock, rl };
};

describe("memory rate limiter", () => {
  it("allows up to the limit then blocks with retryAfterSec", () => {
    const { rl, clock } = make();
    expect(rl.hit("a").allowed).toBe(true);
    clock.advance(10_000);
    expect(rl.hit("a").allowed).toBe(true);
    expect(rl.hit("a").allowed).toBe(true);
    const r = rl.hit("a");
    expect(r.allowed).toBe(false);
    expect(r.retryAfterSec).toBe(50);
  });

  it("slides: the oldest hit expiring frees one slot", () => {
    const { rl, clock } = make();
    rl.hit("a");
    clock.advance(30_000);
    rl.hit("a");
    rl.hit("a");
    expect(rl.hit("a").allowed).toBe(false);
    clock.advance(30_000);
    expect(rl.hit("a").allowed).toBe(true);
    expect(rl.hit("a")).toMatchObject({ allowed: false, retryAfterSec: 30 });
  });

  it("does not extend the block on denied hits", () => {
    const { rl, clock } = make({ limit: 1 });
    rl.hit("a");
    clock.advance(30_000);
    rl.hit("a");
    clock.advance(30_000);
    expect(rl.hit("a").allowed).toBe(true);
  });

  it("isolates keys", () => {
    const { rl } = make({ limit: 1 });
    expect(rl.hit("a").allowed).toBe(true);
    expect(rl.hit("a").allowed).toBe(false);
    expect(rl.hit("b").allowed).toBe(true);
  });

  it("evicts the least recently used key beyond maxKeys", () => {
    const { rl } = make({ limit: 1, maxKeys: 2 });
    rl.hit("a");
    rl.hit("b");
    rl.hit("c");
    expect(rl.hit("b").allowed).toBe(false);
    expect(rl.hit("a").allowed).toBe(true);
  });

  it("dispose is safe with a sweep timer", () => {
    const clock = new FakeClock(0);
    const rl = createMemoryRateLimiter({ limit: 1, windowMs: 1000, clock });
    rl.dispose();
    rl.dispose();
  });
});
