import type { Logger } from "../../core/ports";
import type { JobStore, StoredJob } from "../../core/ports/job-store";
import type { StoragePort } from "../../core/ports/storage";
import type { UserStore } from "../../core/ports/users";
import { isPublicItem } from "../http/og";

export const ARTIFACT_FILES = ["explainer.xml", "voice-manifest.json"] as const;
export type ArtifactFile = (typeof ARTIFACT_FILES)[number];

const CONTENT_TYPES: Record<ArtifactFile, string> = {
  "explainer.xml": "application/xml",
  "voice-manifest.json": "application/json",
};

export interface ArtifactVisibility {
  read(prefix: string, file: ArtifactFile): Promise<Uint8Array | null>;
  exposeIfPublic(jobId: string): Promise<boolean>;
  withdraw(jobId: string, opts?: { copies?: boolean }): Promise<void>;
  hasPublicCopy(prefix: string): Promise<boolean>;
  reconcile(jobId: string): Promise<"ok" | "exposed" | "withdrawn">;
}

export interface ArtifactVisibilityDeps {
  storage: Pick<StoragePort, "getBytes" | "put" | "deletePrefix" | "exists">;
  store: Pick<JobStore, "get" | "listCopyIds" | "markStoragePurged">;
  users: Pick<UserStore, "get">;
  logger: Logger;
  retryDelayMs?: number;
}

const WITHDRAW_ATTEMPTS = 3;

export function publicPrefixOf(jobId: string): string {
  return `jobs/${jobId}/`;
}

export function createArtifactVisibility(deps: ArtifactVisibilityDeps): ArtifactVisibility {
  const { storage, store, users, logger } = deps;

  async function exposable(job: StoredJob): Promise<boolean> {
    if (!isPublicItem(job)) return false;
    if (!job.ownerId) return true;
    const owner = await users.get(job.ownerId);
    return owner === null || owner.bannedAt === null;
  }

  async function read(prefix: string, file: ArtifactFile): Promise<Uint8Array | null> {
    const key = `${prefix}/${file}`;
    return (await storage.getBytes(key, "private")) ?? (await storage.getBytes(key, "public"));
  }

  async function secureAndDeletePublic(jobId: string): Promise<void> {
    for (const file of ARTIFACT_FILES) {
      const key = `${publicPrefixOf(jobId)}${file}`;
      const pub = await storage.getBytes(key, "public");
      if (!pub) {
        if (!(await storage.exists(key, "private"))) logger.warn("artifacts.withdraw_nothing_to_keep", { jobId, file });
        continue;
      }
      if (!(await storage.exists(key, "private"))) {
        await storage.put(key, pub, { contentType: CONTENT_TYPES[file], visibility: "private" });
      }
    }
    await storage.deletePrefix(publicPrefixOf(jobId), "public");
  }

  async function withdrawOne(jobId: string): Promise<void> {
    let last: unknown;
    for (let attempt = 1; attempt <= WITHDRAW_ATTEMPTS; attempt++) {
      try {
        await secureAndDeletePublic(jobId);
        return;
      } catch (e) {
        last = e;
        logger.warn("artifacts.withdraw_retry", {
          jobId,
          attempt,
          error: e instanceof Error ? e.name : "unknown",
        });
        if (attempt < WITHDRAW_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, (deps.retryDelayMs ?? 50) * attempt));
        }
      }
    }
    throw last;
  }

  async function withdraw(jobId: string, opts: { copies?: boolean } = {}): Promise<void> {
    const ids = [jobId];
    if (opts.copies !== false) ids.push(...(await store.listCopyIds(jobId)));
    let failure: unknown;
    for (const id of ids) {
      try {
        await withdrawOne(id);
      } catch (e) {
        logger.error("artifacts.withdraw_failed", { jobId: id, error: e instanceof Error ? e.name : "unknown" });
        failure ??= e;
      }
    }
    if (failure !== undefined) throw failure;
  }

  async function purgeDeleted(jobId: string): Promise<number> {
    const removed = await storage.deletePrefix(publicPrefixOf(jobId), "public");
    const total = removed + (await storage.deletePrefix(publicPrefixOf(jobId), "private"));
    await store.markStoragePurged(jobId);
    return total;
  }

  async function hasPublicCopy(prefix: string): Promise<boolean> {
    for (const file of ARTIFACT_FILES) if (!(await storage.exists(`${prefix}/${file}`, "public"))) return false;
    return true;
  }

  async function reconcile(jobId: string): Promise<"ok" | "exposed" | "withdrawn"> {
    const job = await store.get(jobId);
    if (!job) return "ok";
    if (job.deletedAt !== null) {
      if (job.status !== "ready" && job.status !== "failed") return "ok";
      return (await purgeDeleted(jobId)) > 0 ? "withdrawn" : "ok";
    }
    if (!job.artifactPrefix) return "ok";
    if (await exposable(job)) {
      if (await hasPublicCopy(job.artifactPrefix)) return "ok";
      return (await exposeIfPublic(jobId)) ? "exposed" : "ok";
    }
    for (const file of ARTIFACT_FILES) {
      if (await storage.exists(`${job.artifactPrefix}/${file}`, "public")) {
        await withdrawOne(jobId);
        return "withdrawn";
      }
    }
    return "ok";
  }

  async function exposeIfPublic(jobId: string): Promise<boolean> {
    const job = await store.get(jobId);
    if (!job || !job.artifactPrefix || !(await exposable(job))) return false;
    for (const file of ARTIFACT_FILES) {
      const bytes = await storage.getBytes(`${job.artifactPrefix}/${file}`, "private");
      if (!bytes) {
        if (await storage.getBytes(`${job.artifactPrefix}/${file}`, "public")) continue;
        logger.warn("artifacts.expose_missing", { jobId, file });
        const now = await store.get(jobId);
        if (now && now.deletedAt !== null) await purgeDeleted(jobId);
        else await withdrawOne(jobId);
        return false;
      }
      await storage.put(`${job.artifactPrefix}/${file}`, bytes, {
        contentType: CONTENT_TYPES[file],
        visibility: "public",
        cacheControl: "no-cache",
      });
    }
    const again = await store.get(jobId);
    if (again && again.deletedAt !== null) {
      await purgeDeleted(jobId);
      return false;
    }
    if (!again || !(await exposable(again))) {
      await withdrawOne(jobId);
      return false;
    }
    return true;
  }

  return { read, exposeIfPublic, withdraw, hasPublicCopy, reconcile };
}
