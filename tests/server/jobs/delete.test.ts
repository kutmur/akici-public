import { DeleteObjectsCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntryInput } from "../../../src/core/ports/audit";
import type { SoftDeleteOpts, StoredJob } from "../../../src/core/ports/job-store";
import type { StoragePort } from "../../../src/core/ports/storage";
import { createLogger } from "../../../src/server/adapters/log";
import { createJobDeleter, type JobDeleterDeps } from "../../../src/server/jobs/delete";
import { InMemoryJobRepository, newJobId } from "../../../src/server/jobs/repository";
import { LocalStorage } from "../../../src/server/storage/local";
import { R2Storage, type S3Command, type S3Like } from "../../../src/server/storage/r2";
import { tempDir } from "../../support/tmp";

const enc = (s: string) => new TextEncoder().encode(s);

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

class FakeS3 implements S3Like {
  sent: S3Command[] = [];
  async send(c: S3Command): Promise<unknown> {
    this.sent.push(c);
    if (c instanceof ListObjectsV2Command) {
      return { Contents: [{ Key: `${c.input.Prefix ?? ""}explainer.xml` }] };
    }
    return {};
  }
}

interface Rec {
  calls: string[];
  audits: AuditEntryInput[];
  resolved: string[];
}

function makeDeps(
  storage: Pick<StoragePort, "deletePrefix">,
  opts: {
    copies?: string[];
    softDelete?: boolean;
    withdrawFails?: boolean;
    repository?: InMemoryJobRepository;
    cancel?: (id: string) => boolean;
    settleMs?: number;
    logs?: string[];
  } = {},
): { deps: JobDeleterDeps; rec: Rec } {
  const rec: Rec = { calls: [], audits: [], resolved: [] };
  const copies = opts.copies ?? [];
  const mark = async (id: string, o: SoftDeleteOpts | undefined): Promise<boolean> => {
    if (opts.softDelete === false) return false;
    if (o?.audit) rec.audits.push(o.audit);
    rec.calls.push(`softDelete:${id}`);
    return true;
  };
  const deps: JobDeleterDeps = {
    repository: opts.repository ?? new InMemoryJobRepository(),
    cancel: opts.cancel ?? (() => false),
    jobStore: {
      softDelete: (id, _owner, o) => mark(id, o),
      softDeleteAny: (id, o) => mark(id, o),
      softDeleteCopies: async () => {
        rec.calls.push("softDeleteCopies");
        return copies;
      },
      listCopyIds: async () => copies,
      unlistCopies: async () => {
        rec.calls.push("unlist");
        return copies.length;
      },
      markStoragePurged: async () => true,
    },
    artifacts: {
      withdraw: async (id, o) => {
        rec.calls.push(`withdraw:${id}:${String(o?.copies)}`);
        if (opts.withdrawFails) throw new Error("boom");
      },
    },
    storage,
    reports: {
      resolve: async (target, status, by) => {
        const jobId = "jobId" in target ? target.jobId : "ids";
        rec.resolved.push(`${jobId}:${status}:${by}`);
        return 1;
      },
    },
    logger: createLogger({ sink: (l) => opts.logs?.push(l) }),
    settleMs: opts.settleMs,
  };
  return { deps, rec };
}

describe("createJobDeleter", () => {
  let tmp: ReturnType<typeof tempDir>;
  let local: LocalStorage;
  beforeEach(() => {
    tmp = tempDir("job-delete");
    local = new LocalStorage({ dir: tmp.dir, publicPrefix: "/files/" });
  });
  afterEach(() => tmp.cleanup());

  const seedFiles = async (id: string): Promise<void> => {
    for (const visibility of ["public", "private"] as const) {
      await local.put(`jobs/${id}/explainer.xml`, enc("<x/>"), { contentType: "application/xml", visibility });
    }
  };
  const has = (id: string, visibility: "public" | "private"): boolean =>
    existsSync(join(tmp.dir, visibility, "jobs", id, "explainer.xml"));

  it("an admin delete audits, purges both visibilities of the job and its cache copies and resolves reports", async () => {
    const job = stored();
    const copy = newJobId();
    await seedFiles(job.id);
    await seedFiles(copy);
    await local.put("voice/shared.mp3", enc("a"), { contentType: "audio/mpeg", visibility: "public" });
    const { deps, rec } = makeDeps(local, { copies: [copy] });
    const out = await createJobDeleter(deps).remove(job, { kind: "admin", userId: "boss" });
    expect(out).toEqual({
      deleted: true,
      alreadyDeleted: false,
      copiesDeleted: 1,
      reportsClosed: 2,
      purgeFailed: false,
    });
    expect(rec.audits).toEqual([
      {
        actorId: "boss",
        action: "job.delete",
        targetType: "job",
        targetId: job.id,
        meta: { slug: job.slug, ownerId: "alice" },
      },
    ]);
    expect(rec.calls).toEqual([`softDelete:${job.id}`, "softDeleteCopies", `withdraw:${job.id}:true`, "unlist"]);
    for (const id of [job.id, copy]) {
      expect(has(id, "public")).toBe(false);
      expect(has(id, "private")).toBe(false);
    }
    expect(existsSync(join(tmp.dir, "public", "voice", "shared.mp3"))).toBe(true);
    expect(rec.resolved).toEqual([`${job.id}:resolved:boss`, `${copy}:resolved:boss`]);
  });

  it("purges both R2 buckets for the job and every copy", async () => {
    const s3 = new FakeS3();
    const r2 = new R2Storage({
      accountId: "acct",
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "SECRETVALUE",
      publicBucket: "pub",
      privateBucket: "priv",
      cdnBaseUrl: "https://cdn.example.com/",
      client: s3,
    });
    const job = stored();
    const copy = newJobId();
    const { deps } = makeDeps(r2, { copies: [copy] });
    await createJobDeleter(deps).remove(job, { kind: "admin", userId: "boss" });
    const deletes = s3.sent
      .filter((c): c is DeleteObjectsCommand => c instanceof DeleteObjectsCommand)
      .map((c) => `${c.input.Bucket}:${c.input.Delete?.Objects?.map((o) => o.Key).join(",")}`);
    expect(deletes.sort()).toEqual(
      [
        `pub:jobs/${job.id}/explainer.xml`,
        `priv:jobs/${job.id}/explainer.xml`,
        `pub:jobs/${copy}/explainer.xml`,
        `priv:jobs/${copy}/explainer.xml`,
      ].sort(),
    );
  });

  it("an owner delete writes a job.delete.owner audit with the owner as actor", async () => {
    const job = stored();
    const { deps, rec } = makeDeps(local);
    await createJobDeleter(deps).remove(job, { kind: "owner", userId: "alice" });
    expect(rec.audits.map((a) => `${a.action}:${a.actorId}:${a.targetId}`)).toEqual([
      `job.delete.owner:alice:${job.id}`,
    ]);
  });

  it("an owner delete that the store refuses changes nothing", async () => {
    const job = stored();
    await seedFiles(job.id);
    const { deps, rec } = makeDeps(local, { softDelete: false });
    const out = await createJobDeleter(deps).remove(job, { kind: "owner", userId: "alice" });
    expect(out.deleted).toBe(false);
    expect(rec.calls).toEqual([]);
    expect(rec.resolved).toEqual([]);
    expect(has(job.id, "private")).toBe(true);
  });

  it("an already deleted job is purged again without a new audit entry or withdraw", async () => {
    const job = stored({ deletedAt: new Date().toISOString() });
    await seedFiles(job.id);
    const { deps, rec } = makeDeps(local);
    const out = await createJobDeleter(deps).remove(job, { kind: "admin", userId: "boss" });
    expect(out).toMatchObject({ deleted: true, alreadyDeleted: true });
    expect(rec.audits).toEqual([]);
    expect(rec.calls).toEqual(["softDeleteCopies"]);
    expect(has(job.id, "private")).toBe(false);
  });

  it("a failing withdraw is logged and the files are still purged", async () => {
    const job = stored();
    await seedFiles(job.id);
    const logs: string[] = [];
    const { deps } = makeDeps(local, { withdrawFails: true, logs });
    const out = await createJobDeleter(deps).remove(job, { kind: "admin", userId: "boss" });
    expect(out.deleted).toBe(true);
    expect(logs.some((l) => l.includes("job.withdraw_copies_failed"))).toBe(true);
    expect(has(job.id, "private")).toBe(false);
  });

  it("cancels a running job and waits for it to settle before deleting", async () => {
    const repository = new InMemoryJobRepository();
    const live = repository.create({ prompt: "p", language: "tr" });
    repository.update(live.id, { status: "llm" });
    const cancel = vi.fn((id: string) => {
      setTimeout(() => repository.update(id, { status: "failed" }), 10);
      return true;
    });
    const { deps, rec } = makeDeps(local, { repository, cancel });
    const job = stored({ id: live.id, status: "llm" });
    await createJobDeleter(deps).remove(job, { kind: "admin", userId: "boss" });
    expect(cancel).toHaveBeenCalledWith(live.id, "cancelled");
    expect(repository.get(live.id)?.status).toBe("failed");
    expect(rec.calls[0]).toBe(`softDelete:${live.id}`);
    repository.dispose();
  });

  it("cancels a running cache copy only after the source was marked deleted", async () => {
    const repository = new InMemoryJobRepository();
    const live = repository.create({ prompt: "p", language: "tr" });
    repository.update(live.id, { status: "tts" });
    const job = stored();
    const order: string[] = [];
    const cancel = vi.fn((id: string) => {
      order.push(`cancel:${id}`);
      setTimeout(() => repository.update(id, { status: "failed" }), 5);
      return true;
    });
    const { deps, rec } = makeDeps(local, { repository, cancel, copies: [live.id] });
    const softDeleteAny = deps.jobStore.softDeleteAny;
    deps.jobStore.softDeleteAny = async (id, o) => {
      order.push(`softDelete:${id}`);
      return softDeleteAny(id, o);
    };
    const out = await createJobDeleter(deps).remove(job, { kind: "admin", userId: "boss" });
    expect(order).toEqual([`softDelete:${job.id}`, `cancel:${live.id}`]);
    expect(repository.get(live.id)?.status).toBe("failed");
    expect(rec.calls).toContain("softDeleteCopies");
    expect(out.copiesDeleted).toBe(1);
    repository.dispose();
  });

  it("purges again once a job that did not settle in time finishes", async () => {
    const repository = new InMemoryJobRepository();
    const live = repository.create({ prompt: "p", language: "tr" });
    repository.update(live.id, { status: "llm" });
    const { deps } = makeDeps(local, { repository, settleMs: 10 });
    await createJobDeleter(deps).remove(stored({ id: live.id, status: "llm" }), { kind: "admin", userId: "boss" });
    await seedFiles(live.id);
    repository.update(live.id, { status: "failed" });
    await vi.waitFor(() => expect(has(live.id, "private")).toBe(false));
    expect(has(live.id, "public")).toBe(false);
    repository.dispose();
  });
});
