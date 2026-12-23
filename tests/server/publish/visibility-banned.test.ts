import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StoredJob } from "../../../src/core/ports/job-store";
import type { UserStore } from "../../../src/core/ports/users";
import { nullLogger } from "../../../src/server/adapters/log";
import { createArtifactVisibility } from "../../../src/server/publish/visibility";
import { LocalStorage } from "../../../src/server/storage/local";
import { tempDir } from "../../support/tmp";

describe("artifact visibility and banned owners", () => {
  let tmp: ReturnType<typeof tempDir>;
  let storage: LocalStorage;
  let banned: boolean;
  let job: StoredJob;

  beforeEach(async () => {
    tmp = tempDir("vis-banned");
    storage = new LocalStorage({ dir: join(tmp.dir, "st"), publicPrefix: "/files", signingSecret: "s" });
    banned = false;
    job = {
      id: "j1",
      ownerId: "u1",
      artifactPrefix: "jobs/j1",
      visibility: "public",
      moderationStatus: "passed",
      status: "ready",
      deletedAt: null,
    } as unknown as StoredJob;
    for (const f of ["explainer.xml", "voice-manifest.json"]) {
      await storage.put(`jobs/j1/${f}`, new Uint8Array([1]), { contentType: "text/plain", visibility: "private" });
    }
  });
  afterEach(() => tmp.cleanup());

  const make = () =>
    createArtifactVisibility({
      storage,
      store: { get: async () => job, listCopyIds: async () => [], markStoragePurged: async () => true },
      users: { get: async () => ({ bannedAt: banned ? "2026-01-01T00:00:00Z" : null }) as never } as Pick<
        UserStore,
        "get"
      >,
      logger: nullLogger,
    });

  it("exposes a public passed item of an active owner", async () => {
    expect(await make().exposeIfPublic("j1")).toBe(true);
    expect(await storage.exists("jobs/j1/explainer.xml", "public")).toBe(true);
  });

  it("never exposes an item whose owner is banned, even after the gate passes it", async () => {
    banned = true;
    expect(await make().exposeIfPublic("j1")).toBe(false);
    expect(await storage.exists("jobs/j1/explainer.xml", "public")).toBe(false);
  });

  it("reconcile withdraws a banned owner's leftover public copy and keeps the private one", async () => {
    const vis = make();
    await vis.exposeIfPublic("j1");
    banned = true;
    expect(await vis.reconcile("j1")).toBe("withdrawn");
    expect(await storage.exists("jobs/j1/explainer.xml", "public")).toBe(false);
    expect(await storage.exists("jobs/j1/explainer.xml", "private")).toBe(true);
  });

  it("reconcile does not re-expose a banned owner's item", async () => {
    banned = true;
    expect(await make().reconcile("j1")).toBe("ok");
    expect(await storage.exists("jobs/j1/explainer.xml", "public")).toBe(false);
  });
});
