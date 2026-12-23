import { describe, expect, it } from "vitest";
import { Semaphore } from "../../../src/core/semaphore";
import type { TtsClient } from "../../../src/core/ports";
import { createLimitedTtsClient } from "../../../src/server/tts/limited-client";

function counting(name: string, stats: { cur: number; max: number }): TtsClient {
  return {
    name,
    async synthesize() {
      stats.cur++;
      stats.max = Math.max(stats.max, stats.cur);
      await new Promise((r) => setTimeout(r, 5));
      stats.cur--;
      return { audio: new Uint8Array(), sampleRate: 24000 };
    },
  };
}

describe("createLimitedTtsClient", () => {
  it("caps concurrent calls across clients sharing a semaphore", async () => {
    const stats = { cur: 0, max: 0 };
    const sem = new Semaphore(2);
    const a = createLimitedTtsClient(counting("evren", stats), sem);
    const b = createLimitedTtsClient(counting("azure", stats), sem);
    expect(a.name).toBe("evren");
    const calls = Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).synthesize({ text: "x", voice: "ece" }));
    await Promise.all(calls);
    expect(stats.max).toBe(2);
  });

  it("stops waiting for a slot when the signal aborts", async () => {
    const sem = new Semaphore(1);
    const stats = { cur: 0, max: 0 };
    const c = createLimitedTtsClient(counting("evren", stats), sem);
    const first = c.synthesize({ text: "x", voice: "ece" });
    const ac = new AbortController();
    const second = c.synthesize({ text: "y", voice: "ece" }, ac.signal);
    ac.abort(new Error("stop"));
    await expect(second).rejects.toThrow("stop");
    await first;
    expect(stats.max).toBe(1);
  });
});
