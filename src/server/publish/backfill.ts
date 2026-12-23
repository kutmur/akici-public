import type { Logger } from "../../core/ports";
import type { StoragePort } from "../../core/ports/storage";
import { ARTIFACT_FILES, publicPrefixOf } from "./visibility";

export interface BackfillJob {
  id: string;
  artifactPrefix: string;
  isPublic: boolean;
}

export interface BackfillResult {
  jobs: number;
  copiedToPrivate: number;
  alreadyPrivate: number;
  missing: number;
  publicRemoved: number;
  restoredSkipped: number;
}

const CONTENT_TYPES: Record<string, string> = {
  "explainer.xml": "application/xml",
  "voice-manifest.json": "application/json",
};

export async function backfillPrivateArtifacts(opts: {
  storage: Pick<StoragePort, "getBytes" | "put" | "exists" | "deletePrefix">;
  jobs: AsyncIterable<BackfillJob>;
  dryRun?: boolean;
  isPublicNow?: (jobId: string) => Promise<boolean>;
  logger: Logger;
}): Promise<BackfillResult> {
  const { storage, dryRun, logger } = opts;
  const out: BackfillResult = {
    jobs: 0,
    copiedToPrivate: 0,
    alreadyPrivate: 0,
    missing: 0,
    publicRemoved: 0,
    restoredSkipped: 0,
  };
  for await (const job of opts.jobs) {
    out.jobs++;
    for (const file of ARTIFACT_FILES) {
      const key = `${job.artifactPrefix}/${file}`;
      if (await storage.exists(key, "private")) {
        out.alreadyPrivate++;
        continue;
      }
      const bytes = await storage.getBytes(key, "public");
      if (!bytes) {
        out.missing++;
        logger.warn("backfill.missing", { jobId: job.id, file });
        continue;
      }
      if (!dryRun) {
        await storage.put(key, bytes, {
          contentType: CONTENT_TYPES[file] ?? "application/octet-stream",
          visibility: "private",
        });
      }
      out.copiedToPrivate++;
    }
    if (!job.isPublic) {
      if (opts.isPublicNow && (await opts.isPublicNow(job.id))) {
        out.restoredSkipped++;
        logger.info("backfill.restored_meanwhile", { jobId: job.id });
        continue;
      }
      if (!dryRun) out.publicRemoved += await storage.deletePrefix(publicPrefixOf(job.id), "public");
      else if (await storage.exists(`${job.artifactPrefix}/explainer.xml`, "public")) out.publicRemoved++;
    }
  }
  return out;
}
