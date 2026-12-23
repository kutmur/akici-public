import { afterEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../../../src/core/ports";
import type { StoredJob } from "../../../src/core/ports/job-store";
import { createLogger } from "../../../src/server/adapters/log";
import { createJobDeleter, type DeleteActor, type JobDeleterDeps } from "../../../src/server/jobs/delete";
import { InMemoryJobRepository, newJobId } from "../../../src/server/jobs/repository";
import { MemoryStorage } from "../../support/memory-storage";

const ADMIN: DeleteActor = { kind: "admin", userId: "boss" };
const OWNER: DeleteActor = { kind: "owner", userId: "alice" };

function stored(over: Partial<StoredJob> = {}): StoredJob {
  return {
    id: newJobId(),
    input: { prompt: "p", language: "tr" },
    status: "ready",
    createdAt: 1,
    updatedAt: 1,
    quotaKind: "system",
    ownerId: "alice",
    slug: "AbCdEfGhIjKl",
    visibility: "public",
    voice: "ece",
    moderationStatus: "passed",
    deletedAt: null,
    cacheSourceJobId: null,
    hasUploads: false,
    promptVersion: "v1",
    ...over,
  };
}

interface LogLine {
  level: string;
  msg: string;
  id?: string;
  visibility?: string;
}

interface Harness {
  deps: JobDeleterDeps;
  storage: MemoryStorage;
  repository: InMemoryJobRepository;
  copies: string[];
  deleted: Set<string>;
  marked: string[];
  resolved: string[];
  logs: LogLine[];
  subscribers(): number;
  listCalls: number;
}

function harness(
  opts: { settleMs?: number; deferredPurgeMaxMs?: number; cancel?: (id: string) => boolean } = {},
): Harness {
  const repository = new InMemoryJobRepository();
  const storage = new MemoryStorage();
  const logs: LogLine[] = [];
  let active = 0;
  const h: Harness = {
    storage,
    repository,
    copies: [],
    deleted: new Set<string>(),
    marked: [],
    resolved: [],
    logs,
    subscribers: () => active,
    listCalls: 0,
    deps: {
      repository: {
        get: (id) => repository.get(id),
        subscribe: (id, fn: (job: Job) => void) => {
          active += 1;
          const off = repository.subscribe(id, fn);
          let released = false;
          return () => {
            if (released) return;
            released = true;
            active -= 1;
            off();
          };
        },
      },
      cancel: opts.cancel ?? (() => true),
      jobStore: {
        softDelete: async (id) => {
          h.deleted.add(id);
          return true;
        },
        softDeleteAny: async (id) => {
          h.deleted.add(id);
          return true;
        },
        softDeleteCopies: async () => {
          const fresh = h.copies.filter((c) => !h.deleted.has(c));
          for (const c of fresh) h.deleted.add(c);
          return fresh;
        },
        listCopyIds: async () => {
          h.listCalls += 1;
          return [...h.copies];
        },
        unlistCopies: async () => 0,
        markStoragePurged: async (id) => {
          h.marked.push(id);
          return true;
        },
      },
      artifacts: { withdraw: async () => undefined },
      storage,
      reports: {
        resolve: async (target) => {
          h.resolved.push("jobId" in target ? target.jobId : "ids");
          return 1;
        },
      },
      logger: createLogger({ sink: (l) => logs.push(JSON.parse(l) as LogLine) }),
      settleMs: opts.settleMs,
      deferredPurgeMaxMs: opts.deferredPurgeMaxMs,
    },
  };
  return h;
}

const live = (h: Harness, status: Job["status"]): string => {
  const job = h.repository.create({ prompt: "p", language: "tr" });
  h.repository.update(job.id, { status });
  return job.id;
};

const disposers: Array<() => void> = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
  vi.useRealTimers();
});
const track = (h: Harness): Harness => {
  disposers.push(() => h.repository.dispose());
  return h;
};

describe("job deleter settle races", () => {
  it("purges the files and releases the subscriber when a job turns terminal after the settle timeout but before remove returns", async () => {
    const h = track(harness({ settleMs: 5 }));
    const id = live(h, "llm");
    let fired = false;
    h.storage.afterDelete = (prefix, visibility) => {
      if (fired || prefix !== `jobs/${id}/` || visibility !== "private") return;
      fired = true;
      h.storage.seedJob(id);
      h.repository.update(id, { status: "failed" });
    };
    const out = await createJobDeleter(h.deps).remove(stored({ id, status: "llm" }), ADMIN);
    expect(out.deleted).toBe(true);
    expect(fired).toBe(true);
    await vi.waitFor(() => expect(h.storage.jobKeys(id)).toEqual([]));
    expect(h.subscribers()).toBe(0);
  });

  it("purges the files once a job that is still running at the timeout finishes later", async () => {
    const h = track(harness({ settleMs: 5 }));
    const id = live(h, "tts");
    await createJobDeleter(h.deps).remove(stored({ id, status: "tts" }), ADMIN);
    expect(h.subscribers()).toBe(1);
    h.storage.seedJob(id);
    h.repository.update(id, { status: "failed" });
    await vi.waitFor(() => expect(h.storage.jobKeys(id)).toEqual([]));
    expect(h.subscribers()).toBe(0);
  });

  it("settles several non-settling copies in parallel within about one timeout", async () => {
    vi.useFakeTimers();
    const settleMs = 1_000;
    const h = track(harness({ settleMs }));
    h.copies.push(live(h, "tts"), live(h, "tts"), live(h, "llm"));
    for (const c of h.copies) h.storage.seedJob(c);
    let done = false;
    const pending = createJobDeleter(h.deps)
      .remove(stored(), ADMIN)
      .then((out) => {
        done = true;
        return out;
      });
    await vi.advanceTimersByTimeAsync(settleMs - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    expect(done).toBe(true);
    const out = await pending;
    expect(out.copiesDeleted).toBe(3);
    for (const c of h.copies) expect(h.storage.jobKeys(c)).toEqual([]);
    expect(h.subscribers()).toBe(3);
    for (const c of h.copies) h.repository.update(c, { status: "failed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.subscribers()).toBe(0);
  });
});

describe("job deleter deferred purge upper bound", () => {
  it("releases a deferred purge subscription after 15 minutes and leaves the row unmarked for reconcile", async () => {
    vi.useFakeTimers();
    const settleMs = 1_000;
    const h = track(harness({ settleMs }));
    const id = live(h, "tts");
    const pending = createJobDeleter(h.deps).remove(stored({ id, status: "tts" }), ADMIN);
    await vi.advanceTimersByTimeAsync(settleMs);
    const out = await pending;
    expect(out.deleted).toBe(true);
    expect(h.subscribers()).toBe(1);
    expect(h.marked).not.toContain(id);
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
    expect(h.subscribers()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.subscribers()).toBe(0);
    expect(h.logs.some((l) => l.msg === "job.delete_purge_deferred_expired" && l.id === id)).toBe(true);
    h.storage.seedJob(id);
    h.repository.update(id, { status: "failed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.storage.jobKeys(id)).not.toEqual([]);
    expect(h.marked).not.toContain(id);
  });

  it("marks a deferred job purged once it finishes inside the window", async () => {
    vi.useFakeTimers();
    const settleMs = 1_000;
    const h = track(harness({ settleMs }));
    const id = live(h, "tts");
    const pending = createJobDeleter(h.deps).remove(stored({ id, status: "tts" }), ADMIN);
    await vi.advanceTimersByTimeAsync(settleMs);
    await pending;
    expect(h.marked).not.toContain(id);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    h.storage.seedJob(id);
    h.repository.update(id, { status: "failed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.storage.jobKeys(id)).toEqual([]);
    expect(h.marked).toContain(id);
    expect(h.subscribers()).toBe(0);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(h.logs.some((l) => l.msg === "job.delete_purge_deferred_expired")).toBe(false);
  });
});

describe("job deleter purge marking", () => {
  it("marks the job and its copies purged only when both buckets were deleted", async () => {
    const h = track(harness());
    const job = stored();
    const good = newJobId();
    const bad = newJobId();
    h.copies.push(good, bad);
    for (const id of [job.id, good, bad]) h.storage.seedJob(id);
    h.storage.failDelete = (prefix, visibility) => prefix === `jobs/${bad}/` && visibility === "private";
    const out = await createJobDeleter(h.deps).remove(job, ADMIN);
    expect(out.purgeFailed).toBe(true);
    expect(h.marked).toEqual([job.id, good]);
  });

  it("does not mark anything when an owner delete matches no row", async () => {
    const h = track(harness());
    h.deps.jobStore.softDelete = async () => false;
    const out = await createJobDeleter(h.deps).remove(stored(), OWNER);
    expect(out.deleted).toBe(false);
    expect(h.marked).toEqual([]);
  });
});

describe("job deleter copy sweep", () => {
  it("sweeps a copy inserted between listing the copies and the end of the delete", async () => {
    const h = track(harness());
    const early = newJobId();
    const late = newJobId();
    h.copies.push(early);
    h.storage.seedJob(early);
    const list = h.deps.jobStore.listCopyIds;
    h.deps.jobStore.listCopyIds = async (id) => {
      const ids = await list(id);
      if (h.listCalls === 1) {
        h.copies.push(late);
        h.storage.seedJob(late);
      }
      return ids;
    };
    const out = await createJobDeleter(h.deps).remove(stored(), ADMIN);
    expect(out.copiesDeleted).toBe(2);
    expect(h.deleted.has(late)).toBe(true);
    expect(h.storage.jobKeys(early)).toEqual([]);
    expect(h.storage.jobKeys(late)).toEqual([]);
    expect(out.purgeFailed).toBe(false);
  });
});

describe("job deleter failure handling", () => {
  it.each(["public", "private"] as const)(
    "reports purgeFailed when the %s bucket rejects and still purges the other bucket and the copies",
    async (failing) => {
      const h = track(harness());
      const job = stored();
      const copy = newJobId();
      h.copies.push(copy);
      h.storage.seedJob(job.id);
      h.storage.seedJob(copy);
      h.storage.failDelete = (prefix, visibility) => prefix === `jobs/${job.id}/` && visibility === failing;
      const out = await createJobDeleter(h.deps).remove(job, ADMIN);
      expect(out).toMatchObject({ deleted: true, purgeFailed: true, copiesDeleted: 1 });
      const other = failing === "public" ? "private" : "public";
      expect(h.storage.keys(`jobs/${job.id}/`, other)).toEqual([]);
      expect(h.storage.keys(`jobs/${job.id}/`, failing)).not.toEqual([]);
      expect(h.storage.jobKeys(copy)).toEqual([]);
      expect(h.deleted.has(copy)).toBe(true);
      expect(
        h.logs.some((l) => l.msg === "job.delete_files_failed" && l.id === job.id && l.visibility === failing),
      ).toBe(true);
    },
  );

  it("reports purgeFailed when only a copy's purge rejects and still purges the source", async () => {
    const h = track(harness());
    const job = stored();
    const bad = newJobId();
    const good = newJobId();
    h.copies.push(bad, good);
    for (const id of [job.id, bad, good]) h.storage.seedJob(id);
    h.storage.failDelete = (prefix) => prefix === `jobs/${bad}/`;
    const out = await createJobDeleter(h.deps).remove(job, ADMIN);
    expect(out.purgeFailed).toBe(true);
    expect(h.storage.jobKeys(job.id)).toEqual([]);
    expect(h.storage.jobKeys(good)).toEqual([]);
  });

  it("still deletes and purges every listed copy when softDeleteCopies throws", async () => {
    const h = track(harness());
    const job = stored();
    const a = newJobId();
    const b = newJobId();
    h.copies.push(a, b);
    for (const id of [job.id, a, b]) h.storage.seedJob(id);
    h.deps.jobStore.softDeleteCopies = async () => {
      throw new Error("db down");
    };
    const out = await createJobDeleter(h.deps).remove(job, ADMIN);
    expect(out).toMatchObject({ deleted: true, copiesDeleted: 0, purgeFailed: false });
    expect(h.deleted.has(job.id)).toBe(true);
    for (const id of [job.id, a, b]) expect(h.storage.jobKeys(id)).toEqual([]);
    expect(h.logs.some((l) => l.msg === "job.delete_copies_failed" && l.level === "warn")).toBe(true);
  });

  it("still deletes and purges the other copies when resolving a report throws", async () => {
    const h = track(harness());
    const job = stored();
    const a = newJobId();
    const b = newJobId();
    h.copies.push(a, b);
    for (const id of [job.id, a, b]) h.storage.seedJob(id);
    h.deps.reports.resolve = async (target) => {
      const jobId = "jobId" in target ? target.jobId : "ids";
      if (jobId === a) throw new Error("reports down");
      h.resolved.push(jobId);
      return 1;
    };
    const out = await createJobDeleter(h.deps).remove(job, ADMIN);
    expect(out).toMatchObject({ deleted: true, copiesDeleted: 2, reportsClosed: 2, purgeFailed: false });
    for (const id of [job.id, a, b]) expect(h.storage.jobKeys(id)).toEqual([]);
    expect(h.resolved).toEqual([job.id, b]);
    expect(h.logs.some((l) => l.msg === "job.delete_reports_failed" && l.id === a)).toBe(true);
  });
});

describe("job deleter report handling", () => {
  it("an owner delete leaves the reports open", async () => {
    const h = track(harness());
    const job = stored();
    const copy = newJobId();
    h.copies.push(copy);
    const out = await createJobDeleter(h.deps).remove(job, OWNER);
    expect(out).toMatchObject({ deleted: true, reportsClosed: 0 });
    expect(h.resolved).toEqual([]);
  });

  it("an admin delete resolves the reports of the job and its copies", async () => {
    const h = track(harness());
    const job = stored();
    const copy = newJobId();
    h.copies.push(copy);
    const out = await createJobDeleter(h.deps).remove(job, ADMIN);
    expect(out.reportsClosed).toBe(2);
    expect(h.resolved).toEqual([job.id, copy]);
  });
});
