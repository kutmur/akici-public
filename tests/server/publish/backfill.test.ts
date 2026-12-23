import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nullLogger } from "../../../src/server/adapters/log";
import { backfillPrivateArtifacts, type BackfillJob } from "../../../src/server/publish/backfill";
import { LocalStorage } from "../../../src/server/storage/local";
import { tempDir } from "../../support/tmp";

async function* jobs(list: BackfillJob[]): AsyncGenerator<BackfillJob> {
  for (const j of list) yield j;
}

describe("backfillPrivateArtifacts", () => {
  let tmp: ReturnType<typeof tempDir>;
  let storage: LocalStorage;
  beforeEach(async () => {
    tmp = tempDir("backfill");
    storage = new LocalStorage({ dir: join(tmp.dir, "st"), publicPrefix: "/files", signingSecret: "s" });
    for (const id of ["pub", "hid"]) {
      for (const f of ["explainer.xml", "voice-manifest.json"]) {
        await storage.put(`jobs/${id}/${f}`, new TextEncoder().encode(`${id}-${f}`), {
          contentType: "application/octet-stream",
          visibility: "public",
        });
      }
    }
  });
  afterEach(() => tmp.cleanup());

  const list: BackfillJob[] = [
    { id: "pub", artifactPrefix: "jobs/pub", isPublic: true },
    { id: "hid", artifactPrefix: "jobs/hid", isPublic: false },
    { id: "gone", artifactPrefix: "jobs/gone", isPublic: true },
  ];

  it("dry run changes nothing but reports what it would do", async () => {
    const r = await backfillPrivateArtifacts({ storage, jobs: jobs(list), dryRun: true, logger: nullLogger });
    expect(r).toMatchObject({ jobs: 3, copiedToPrivate: 4, missing: 2, publicRemoved: 1 });
    expect(await storage.exists("jobs/pub/explainer.xml", "private")).toBe(false);
    expect(await storage.exists("jobs/hid/explainer.xml", "public")).toBe(true);
  });

  it("copies to private, removes public copies of non-public items, and is idempotent", async () => {
    const r = await backfillPrivateArtifacts({ storage, jobs: jobs(list), logger: nullLogger });
    expect(r).toMatchObject({ copiedToPrivate: 4, publicRemoved: 2 });
    for (const id of ["pub", "hid"]) {
      expect(new TextDecoder().decode((await storage.getBytes(`jobs/${id}/explainer.xml`, "private"))!)).toBe(
        `${id}-explainer.xml`,
      );
    }
    expect(await storage.exists("jobs/pub/explainer.xml", "public")).toBe(true);
    expect(await storage.exists("jobs/hid/explainer.xml", "public")).toBe(false);
    const again = await backfillPrivateArtifacts({ storage, jobs: jobs(list), logger: nullLogger });
    expect(again).toMatchObject({ copiedToPrivate: 0, alreadyPrivate: 4, publicRemoved: 0 });
  });

  it("skips deleting the public copy when the job was restored mid-run", async () => {
    const r = await backfillPrivateArtifacts({
      storage,
      jobs: jobs(list),
      isPublicNow: async (id) => id === "hid",
      logger: nullLogger,
    });
    expect(r.restoredSkipped).toBe(1);
    expect(await storage.exists("jobs/hid/explainer.xml", "public")).toBe(true);
    expect(await storage.exists("jobs/hid/explainer.xml", "private")).toBe(true);
  });
});
