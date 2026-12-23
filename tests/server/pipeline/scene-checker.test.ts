import { afterEach, describe, expect, it, vi } from "vitest";
import { withDeadline } from "../../../src/server/pipeline/stages/scene-checker";

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock("playwright-core");
  vi.resetModules();
});

describe("withDeadline", () => {
  it("passes the result through and rejects with the message when the work hangs", async () => {
    await expect(withDeadline(Promise.resolve(7), 50, "late")).resolves.toBe(7);
    vi.useFakeTimers();
    const pending = withDeadline(new Promise<never>(() => {}), 1000, "took too long");
    const assertion = expect(pending).rejects.toThrow("took too long");
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });
});

describe("PlaywrightSceneChecker", () => {
  it("fails a frame that never renders instead of hanging", async () => {
    const hook = { duration: 4, slides: [{ type: "scene", start: 0, end: 4 }], says: [] };
    const page = {
      addInitScript: async () => {},
      goto: async () => {},
      waitForFunction: async () => {},
      evaluate: vi.fn(async (fn: unknown) => {
        const src = String(fn);
        if (src.includes("renderFrame")) return new Promise<never>(() => {});
        if (src.includes("duration")) return hook;
        if (src.includes("__sceneMsgs")) return [];
        return undefined;
      }),
      $$eval: async () => [],
      locator: () => ({ count: async () => 1 }),
    };
    const browser = { newPage: async () => page, close: async () => {} };
    vi.doMock("playwright-core", () => ({ chromium: { launch: async () => browser } }));
    const { PlaywrightSceneChecker: Checker } = await import("../../../src/server/pipeline/stages/scene-checker");
    const checker = new Checker({ baseUrl: "http://localhost:1/", frameTimeoutMs: 50 });
    const failures = await checker.check("job-1");
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.some((f) => f.includes("the frame did not render within"))).toBe(true);
  });
});
