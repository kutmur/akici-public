import { describe, expect, it, vi } from "vitest";
import {
  COMPACT_MAX_WIDTH,
  isCompactPicker,
  subscribeCompactPicker,
  type MediaEnv,
} from "../../../src/web/lib/compact-picker";

function fakeEnv(state: { coarse: boolean; width: number }) {
  const listeners = new Map<string, Set<() => void>>();
  const env: MediaEnv = {
    matchMedia(query: string) {
      const set = listeners.get(query) ?? new Set<() => void>();
      listeners.set(query, set);
      return {
        get matches() {
          if (query.includes("pointer: coarse")) return state.coarse;
          const m = /max-width: (\d+)px/.exec(query);
          return m ? state.width <= Number(m[1]) : false;
        },
        addEventListener: (_t: "change", cb: () => void) => void set.add(cb),
        removeEventListener: (_t: "change", cb: () => void) => void set.delete(cb),
      };
    },
  };
  return { env, listeners };
}

describe("isCompactPicker", () => {
  it("is false for a fine pointer on a wide viewport", () => {
    expect(isCompactPicker(fakeEnv({ coarse: false, width: 1280 }).env)).toBe(false);
  });
  it("is false for a coarse pointer on a wide viewport", () => {
    expect(isCompactPicker(fakeEnv({ coarse: true, width: 1280 }).env)).toBe(false);
  });
  it("is true for a coarse pointer below 1024px and false at 1024px", () => {
    expect(isCompactPicker(fakeEnv({ coarse: true, width: 1023 }).env)).toBe(true);
    expect(isCompactPicker(fakeEnv({ coarse: true, width: 1024 }).env)).toBe(false);
  });
  it("is false for a fine pointer between 640px and 1023px", () => {
    expect(isCompactPicker(fakeEnv({ coarse: false, width: 800 }).env)).toBe(false);
  });
  it("is true for a fine pointer on a narrow viewport", () => {
    expect(isCompactPicker(fakeEnv({ coarse: false, width: 390 }).env)).toBe(true);
  });
  it("treats the 640px boundary as wide and 639px as narrow", () => {
    expect(isCompactPicker(fakeEnv({ coarse: false, width: COMPACT_MAX_WIDTH }).env)).toBe(false);
    expect(isCompactPicker(fakeEnv({ coarse: false, width: COMPACT_MAX_WIDTH - 1 }).env)).toBe(true);
  });
  it("is false without a window", () => {
    expect(isCompactPicker(undefined)).toBe(false);
  });
});

describe("subscribeCompactPicker", () => {
  it("registers on both queries and unsubscribes cleanly", () => {
    const { env, listeners } = fakeEnv({ coarse: false, width: 1280 });
    const cb = vi.fn();
    const off = subscribeCompactPicker(env, cb);
    expect([...listeners.values()].map((s) => s.size)).toEqual([1, 1, 1]);
    off();
    expect([...listeners.values()].map((s) => s.size)).toEqual([0, 0, 0]);
  });
  it("returns a no-op without a window", () => {
    expect(() => subscribeCompactPicker(undefined, () => undefined)()).not.toThrow();
  });
});
