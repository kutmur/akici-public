import { describe, expect, it } from "vitest";
import { Semaphore } from "../../src/core/semaphore";

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe("Semaphore", () => {
  it("limits concurrency and keeps FIFO order", async () => {
    const sem = new Semaphore(1);
    const order: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const p0 = sem.run(async () => {
      order.push(0);
      await gate;
    });
    const p1 = sem.run(async () => void order.push(1));
    const p2 = sem.run(async () => void order.push(2));
    await tick();
    expect(order).toEqual([0]);
    release();
    await Promise.all([p0, p1, p2]);
    expect(order).toEqual([0, 1, 2]);
  });
  it("releases the slot when fn throws", async () => {
    const sem = new Semaphore(1);
    await expect(sem.run(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await expect(sem.run(async () => 7)).resolves.toBe(7);
  });
  it("rejects with signal.reason when aborted while waiting and leaves the queue", async () => {
    const sem = new Semaphore(1);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const p0 = sem.run(() => gate);
    const ac = new AbortController();
    let ran = false;
    const waiting = sem.run(async () => void (ran = true), ac.signal);
    const reason = new Error("stop");
    ac.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    const p2 = sem.run(async () => "next");
    release();
    await p0;
    await expect(p2).resolves.toBe("next");
    expect(ran).toBe(false);
  });
  it("rejects immediately when already aborted", async () => {
    const sem = new Semaphore(2);
    const ac = new AbortController();
    ac.abort(new Error("pre"));
    await expect(sem.run(async () => 1, ac.signal)).rejects.toThrow("pre");
  });
});
