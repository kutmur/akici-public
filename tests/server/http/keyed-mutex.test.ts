import { describe, expect, it } from "vitest";
import { createKeyedMutex } from "../../../src/server/http/keyed-mutex";

const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("keyed mutex", () => {
  it("runs one key's sections one at a time, in arrival order", async () => {
    const m = createKeyedMutex();
    const log: string[] = [];
    const section = (name: string, ms: number) =>
      m.run("k", async () => {
        log.push(`start ${name}`);
        await tick(ms);
        log.push(`end ${name}`);
        return name;
      });
    const out = await Promise.all([section("a", 20), section("b", 1), section("c", 1)]);
    expect(out).toEqual(["a", "b", "c"]);
    expect(log).toEqual(["start a", "end a", "start b", "end b", "start c", "end c"]);
  });

  it("does not block other keys, and a throwing section releases the lock", async () => {
    const m = createKeyedMutex();
    const log: string[] = [];
    const slow = m.run("a", async () => {
      await tick(30);
      log.push("a");
    });
    await m.run("b", async () => void log.push("b"));
    await slow;
    expect(log).toEqual(["b", "a"]);
    await expect(
      m.run("a", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await m.run("a", async () => "after")).toBe("after");
  });
});
