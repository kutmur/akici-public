import { afterEach, describe, expect, it } from "vitest";
import type { StoredJob } from "../../../src/core/ports/job-store";
import type { UserStore } from "../../../src/core/ports/users";
import { nullLogger } from "../../../src/server/adapters/log";
import { createJobDeleter } from "../../../src/server/jobs/delete";
import { InMemoryJobRepository, newJobId } from "../../../src/server/jobs/repository";
import { createArtifactVisibility } from "../../../src/server/publish/visibility";
import { MemoryStorage } from "../../support/memory-storage";

function readyJob(id: string, over: Partial<StoredJob> = {}): StoredJob {
  return {
    id,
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
    artifactPrefix: `jobs/${id}`,
    ...over,
  };
}

const users: Pick<UserStore, "get"> = { get: async () => null };

describe("artifact visibility racing a delete", () => {
  const repos: InMemoryJobRepository[] = [];
  afterEach(() => {
    for (const r of repos.splice(0)) r.dispose();
  });

  function setup() {
    const id = newJobId();
    const storage = new MemoryStorage();
    for (const f of ["explainer.xml", "voice-manifest.json"]) storage.seed(`jobs/${id}/${f}`, "private");
    let row: StoredJob = readyJob(id);
    const artifacts = createArtifactVisibility({
      storage,
      store: { get: async () => row, listCopyIds: async () => [], markStoragePurged: async () => true },
      users,
      logger: nullLogger,
      retryDelayMs: 0,
    });
    const repository = new InMemoryJobRepository();
    repos.push(repository);
    const deleter = createJobDeleter({
      repository,
      cancel: () => false,
      jobStore: {
        softDelete: async () => false,
        softDeleteAny: async () => {
          row = { ...row, deletedAt: "2026-01-01T00:00:00.000Z" };
          return true;
        },
        softDeleteCopies: async () => [],
        listCopyIds: async () => [],
        unlistCopies: async () => 0,
        markStoragePurged: async () => true,
      },
      artifacts,
      storage,
      reports: { resolve: async () => 0 },
      logger: nullLogger,
    });
    return { id, storage, artifacts, deleter, current: () => row };
  }

  it("leaves no private or public files when the delete lands while the files are being exposed", async () => {
    const { id, storage, artifacts, deleter, current } = setup();
    let raced = false;
    storage.beforePut = async (key, visibility) => {
      if (raced || visibility !== "public" || !key.startsWith(`jobs/${id}/`)) return;
      raced = true;
      const out = await deleter.remove(current(), { kind: "admin", userId: "boss" });
      expect(out.deleted).toBe(true);
    };
    expect(await artifacts.exposeIfPublic(id)).toBe(false);
    expect(raced).toBe(true);
    expect(storage.jobKeys(id)).toEqual([]);
  });

  it("leaves no files when the delete lands while the last file is being exposed", async () => {
    const { id, storage, artifacts, deleter, current } = setup();
    let puts = 0;
    storage.beforePut = async (key, visibility) => {
      if (visibility !== "public" || !key.startsWith(`jobs/${id}/`)) return;
      puts += 1;
      if (puts === 2) await deleter.remove(current(), { kind: "admin", userId: "boss" });
    };
    expect(await artifacts.exposeIfPublic(id)).toBe(false);
    expect(current().deletedAt).not.toBeNull();
    expect(storage.jobKeys(id)).toEqual([]);
  });

  it("reconcile purges both buckets of a soft-deleted row even without a public explainer", async () => {
    const { id, storage, artifacts } = setup();
    const row = { ...readyJob(id), deletedAt: "2026-01-01T00:00:00.000Z" };
    const reconciler = createArtifactVisibility({
      storage,
      store: { get: async () => row, listCopyIds: async () => [], markStoragePurged: async () => true },
      users,
      logger: nullLogger,
    });
    expect(storage.keys(`jobs/${id}/`, "public")).toEqual([]);
    expect(await reconciler.reconcile(id)).toBe("withdrawn");
    expect(storage.jobKeys(id)).toEqual([]);
    expect(await reconciler.reconcile(id)).toBe("ok");
    expect(await artifacts.exposeIfPublic(id)).toBe(false);
  });

  it("reconcile purges a soft-deleted row that never got an artifact prefix", async () => {
    const { id, storage } = setup();
    const row = readyJob(id, { artifactPrefix: undefined, status: "failed", deletedAt: "2026-01-01T00:00:00.000Z" });
    storage.seedJob(id);
    const reconciler = createArtifactVisibility({
      storage,
      store: { get: async () => row, listCopyIds: async () => [], markStoragePurged: async () => true },
      users,
      logger: nullLogger,
    });
    expect(await reconciler.reconcile(id)).toBe("withdrawn");
    expect(storage.jobKeys(id)).toEqual([]);
  });
});
