import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../../../src/core/ports";
import type { StoredJob } from "../../../src/core/ports/job-store";
import { nullLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import { createApp } from "../../../src/server/http/app";
import { DEFAULT_EVICT_AFTER_MS, InMemoryJobRepository } from "../../../src/server/jobs/repository";
import { stubAuth } from "../../support/stub-auth";

const MIN = 60_000;
const INPUT = { prompt: "Hello there", language: "en" } as const;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function finish(repo: InMemoryJobRepository, id: string, end: "ready" | "failed" = "ready"): void {
  if (end === "failed") {
    repo.update(id, { status: "failed" });
    return;
  }
  for (const status of ["llm", "validating", "tts", "assembling", "verifying", "ready"] as const) {
    repo.update(id, { status });
  }
}

describe("InMemoryJobRepository eviction", () => {
  it("evicts a ready job after 10 minutes and not before", async () => {
    expect(DEFAULT_EVICT_AFTER_MS).toBe(10 * MIN);
    const repo = new InMemoryJobRepository();
    const job = repo.create(INPUT);
    finish(repo, job.id);
    await vi.advanceTimersByTimeAsync(10 * MIN - 1);
    expect(repo.get(job.id)?.status).toBe("ready");
    await vi.advanceTimersByTimeAsync(1);
    expect(repo.get(job.id)).toBeUndefined();
    expect(repo.list()).toEqual([]);
  });

  it("evicts a failed job the same way", async () => {
    const repo = new InMemoryJobRepository();
    const job = repo.create(INPUT);
    finish(repo, job.id, "failed");
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(repo.get(job.id)).toBeUndefined();
  });

  it("never evicts a job that is still running", async () => {
    const repo = new InMemoryJobRepository();
    const job = repo.create(INPUT);
    repo.update(job.id, { status: "llm" });
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(repo.get(job.id)?.status).toBe("llm");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("honours a custom evictAfterMs", async () => {
    const repo = new InMemoryJobRepository(undefined, { evictAfterMs: 5_000 });
    const job = repo.create(INPUT);
    finish(repo, job.id);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(repo.get(job.id)).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(repo.get(job.id)).toBeUndefined();
  });

  it("keeps the job while a subscriber is attached and retries until it leaves", async () => {
    const repo = new InMemoryJobRepository();
    const job = repo.create(INPUT);
    const off = repo.subscribe(job.id, () => {});
    finish(repo, job.id);

    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(repo.get(job.id)?.status).toBe("ready");
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(repo.get(job.id)?.status).toBe("ready");

    off();
    await vi.advanceTimersByTimeAsync(30_000 - 1);
    expect(repo.get(job.id)).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(repo.get(job.id)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retries at the shorter of evictAfterMs and 30 seconds", async () => {
    const repo = new InMemoryJobRepository(undefined, { evictAfterMs: 1_000 });
    const job = repo.create(INPUT);
    const off = repo.subscribe(job.id, () => {});
    finish(repo, job.id);
    await vi.advanceTimersByTimeAsync(1_000);
    off();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(repo.get(job.id)).toBeUndefined();
  });

  it("schedules one eviction per job even when it is updated again", async () => {
    const repo = new InMemoryJobRepository();
    const job = repo.create(INPUT);
    finish(repo, job.id);
    repo.update(job.id, { title: "x" } as Partial<Job>);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("dispose() clears pending timers and keeps the jobs", async () => {
    const repo = new InMemoryJobRepository();
    const a = repo.create(INPUT);
    const b = repo.create(INPUT);
    finish(repo, a.id);
    finish(repo, b.id, "failed");
    expect(vi.getTimerCount()).toBe(2);
    repo.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(repo.get(a.id)?.status).toBe("ready");
    expect(repo.get(b.id)?.status).toBe("failed");
    repo.dispose();
  });

  it("dispose() also clears a retry timer", async () => {
    const repo = new InMemoryJobRepository();
    const job = repo.create(INPUT);
    repo.subscribe(job.id, () => {});
    finish(repo, job.id);
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(vi.getTimerCount()).toBe(1);
    repo.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("HTTP after eviction", () => {
  const row = (id: string): StoredJob => ({
    id,
    slug: "s",
    visibility: "public",
    voice: "ece",
    moderationStatus: "pending",
    deletedAt: null,
    cacheSourceJobId: null,
    hasUploads: false,
    promptVersion: "v1",
    input: INPUT,
    status: "ready",
    createdAt: 1,
    updatedAt: 2,
    quotaKind: "system",
    ownerId: null,
    title: "Stored title",
    artifactPrefix: "jobs/x",
  });

  it("serves GET /api/jobs/:id from the database once memory dropped the job", async () => {
    const repo = new InMemoryJobRepository();
    const job = repo.create(INPUT);
    finish(repo, job.id);
    const jobStore = { get: vi.fn(async (id: string) => (id === job.id ? row(id) : null)) };
    const c = {
      repository: repo,
      jobStore,
      orchestrator: {},
      dbHealthy: async () => true,
      ...stubAuth(),
    } as unknown as Container;
    const app = createApp({ getContainer: () => c, logger: nullLogger });

    const live = await app.request(`/api/jobs/${job.id}`);
    expect(live.status).toBe(200);
    jobStore.get.mockClear();

    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(repo.get(job.id)).toBeUndefined();

    const res = await app.request(`/api/jobs/${job.id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { job: Record<string, unknown> };
    expect(body.job).toMatchObject({ id: job.id, status: "ready", result: { name: "Stored title" } });
    expect(body.job).not.toHaveProperty("ownerId");
    expect(body.job).not.toHaveProperty("quotaKind");
    expect(jobStore.get).toHaveBeenCalled();
  });

  it("answers 404 when neither memory nor the database has the job", async () => {
    const repo = new InMemoryJobRepository();
    const c = {
      repository: repo,
      jobStore: { get: async () => null },
      orchestrator: {},
      dbHealthy: async () => true,
      ...stubAuth(),
    } as unknown as Container;
    const app = createApp({ getContainer: () => c, logger: nullLogger });
    expect((await app.request("/api/jobs/00000000-0000-4000-8000-000000000000")).status).toBe(404);
  });

  it("answers 409 to a cancel of an evicted finished job", async () => {
    const repo = new InMemoryJobRepository();
    const job = repo.create(INPUT);
    finish(repo, job.id);
    await vi.advanceTimersByTimeAsync(10 * MIN);
    const c = {
      repository: repo,
      jobStore: { get: async (id: string) => ({ ...row(id), ownerId: "tester" }) },
      orchestrator: { cancel: () => true },
      dbHealthy: async () => true,
      ...stubAuth({ signedIn: true }),
    } as unknown as Container;
    const app = createApp({ getContainer: () => c, logger: nullLogger });
    const res = await app.request(`/api/jobs/${job.id}/cancel`, {
      method: "POST",
      headers: { authorization: "Bearer fake:tester" },
    });
    expect(res.status).toBe(409);
  });
});
