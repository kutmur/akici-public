import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FsArtifactStore } from "../../../src/server/adapters/fs/artifact-store";

import { tempDir } from "../../support/tmp";

let tmp: ReturnType<typeof tempDir>;
let dir: string;
beforeEach(() => {
  tmp = tempDir("artifacts");
  dir = tmp.dir;
});
afterEach(() => tmp.cleanup());

describe("FsArtifactStore", () => {
  it("writes explainer.xml under the job directory and reads it back", async () => {
    const store = new FsArtifactStore(dir);
    const id = "3f6c1c1e-8f0e-4d0e-9d59-0a1b2c3d4e5f";
    const path = await store.writeExplainer(id, "<item/>");
    expect(path).toBe(join(dir, id, "explainer.xml"));
    expect(await store.readExplainer(id)).toBe("<item/>");
    await store.writeExplainer(id, "<item>2</item>");
    expect(await store.readExplainer(id)).toBe("<item>2</item>");
    expect(readdirSync(join(dir, id))).toEqual(["explainer.xml"]);
  });

  it.each(["../x", "..", "a/b", "a\\b", "", ".hidden", "/etc/passwd", "a".repeat(65), "a b", "x\0y"])(
    "rejects job id %j",
    async (id) => {
      const store = new FsArtifactStore(dir);
      await expect(store.writeExplainer(id, "x")).rejects.toThrow(/Invalid job id/);
      await expect(store.readExplainer(id)).rejects.toThrow(/Invalid job id/);
      expect(existsSync(join(dir, "..", "x"))).toBe(false);
    },
  );

  it("fails to read a job that was never written", async () => {
    await expect(new FsArtifactStore(dir).readExplainer("nope")).rejects.toThrow();
  });
});
