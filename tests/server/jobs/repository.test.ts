import { describe, expect, it, vi } from "vitest";
import type { Job } from "../../../src/core/ports";
import { FakeClock } from "../../../src/server/adapters/clock";
import { InMemoryJobRepository } from "../../../src/server/jobs/repository";

const input = { prompt: "p", language: "tr" } as const;

describe("InMemoryJobRepository", () => {
  it("creates queued jobs with unique ids and the clock's time", () => {
    const clock = new FakeClock(1000);
    const repo = new InMemoryJobRepository(clock);
    const a = repo.create(input);
    const b = repo.create(input);
    expect(a.id).not.toBe(b.id);
    expect(a).toMatchObject({ status: "queued", createdAt: 1000, updatedAt: 1000, input });
    expect(repo.get(a.id)).toEqual(a);
    expect(repo.get("missing")).toBeUndefined();
  });

  it("lists newest first", () => {
    const clock = new FakeClock(1);
    const repo = new InMemoryJobRepository(clock);
    const a = repo.create(input);
    clock.advance(10);
    const b = repo.create(input);
    clock.advance(10);
    const c = repo.create(input);
    expect(repo.list().map((j) => j.id)).toEqual([c.id, b.id, a.id]);
  });

  it("validates status changes and stamps updatedAt", () => {
    const clock = new FakeClock(5);
    const repo = new InMemoryJobRepository(clock);
    const job = repo.create(input);
    clock.advance(5);
    expect(repo.update(job.id, { status: "llm" })).toMatchObject({ status: "llm", updatedAt: 10, createdAt: 5 });
    expect(() => repo.update(job.id, { status: "ready" })).toThrow(/Illegal job transition/);
    expect(repo.get(job.id)?.status).toBe("llm");
    expect(() => repo.update("missing", { status: "llm" })).toThrow(/Unknown job/);
  });

  it("allows progress updates without a status change", () => {
    const repo = new InMemoryJobRepository();
    const job = repo.create(input);
    repo.update(job.id, { status: "llm" });
    expect(repo.update(job.id, { progress: { stage: "llm", detail: "10 chars" } }).progress?.detail).toBe("10 chars");
  });

  it("notifies subscribers on every update until they unsubscribe", () => {
    const repo = new InMemoryJobRepository();
    const job = repo.create(input);
    const other = repo.create(input);
    const seen: Job[] = [];
    const off = repo.subscribe(job.id, (j) => seen.push(j));
    repo.update(job.id, { status: "llm" });
    repo.update(job.id, { progress: { stage: "llm", done: 1, total: 2 } });
    repo.update(other.id, { status: "llm" });
    expect(seen.map((j) => j.status)).toEqual(["llm", "llm"]);
    expect(seen[1]!.progress?.done).toBe(1);
    off();
    repo.update(job.id, { status: "validating" });
    expect(seen).toHaveLength(2);
  });

  it("isolates callers from internal state and from throwing subscribers", () => {
    const repo = new InMemoryJobRepository();
    const job = repo.create(input);
    const bad = vi.fn(() => {
      throw new Error("boom");
    });
    repo.subscribe(job.id, bad);
    job.status = "ready";
    expect(() => repo.update(job.id, { status: "llm" })).not.toThrow();
    expect(bad).toHaveBeenCalled();
    expect(repo.get(job.id)?.status).toBe("llm");
  });
});
