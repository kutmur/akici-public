import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StoragePort } from "../../../src/core/ports/storage";
import { createPassthroughTranscoder } from "../../../src/server/audio/passthrough";
import type { Transcoder } from "../../../src/server/audio/transcode";
import { LocalStorage } from "../../../src/server/storage";
import { makeRig, type Rig, TEST_USER } from "./support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const localStorage = (): LocalStorage => new LocalStorage({ dir: rig.storageDir, publicPrefix: "/files" });

describe("publishing", () => {
  it("fails with PUBLISH_FAILED when the transcoder throws, refunds the quota and leaves no objects", async () => {
    const broken: Transcoder = {
      ext: "wav",
      contentType: "audio/wav",
      async transcode() {
        throw new Error("encoder crashed");
      },
    };
    const b = await rig.boot({ QUOTA_DAILY: "1" }, { transcoder: broken });
    const id = (await b.post()).json.job!.id;
    const job = await b.finish(id);

    expect(job.status).toBe("failed");
    expect(job.error).toMatchObject({ code: "PUBLISH_FAILED", stage: "verifying" });
    await b.c.orchestrator.drain();
    expect(rig.publicKeys(`jobs/${id}/`)).toEqual([]);
    const row = await b.c.jobStore.get(id);
    expect(row?.status).toBe("failed");
    expect(row?.artifactPrefix).toBeUndefined();
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(1);
    expect(await rig.reservations()).toBe(0);
    expect((await b.req(`/api/jobs/${id}/result`)).status).toBe(409);
  });

  it("uploads the trace best-effort to private storage", async () => {
    const b = await rig.boot();
    const id = (await b.post()).json.job!.id;
    expect((await b.finish(id)).status).toBe("ready");
    await b.c.orchestrator.drain();

    const bytes = await b.c.storage.getBytes(`jobs/${id}/trace.jsonl`, "private");
    expect(bytes).not.toBeNull();
    const lines = new TextDecoder()
      .decode(bytes!)
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { msg: string });
    expect(lines.map((l) => l.msg)).toContain("job.ready");

    expect(rig.publicKeys(`jobs/${id}/`)).not.toContain(`jobs/${id}/trace.jsonl`);
    expect((await b.req(`/files/jobs/${id}/trace.jsonl`)).status).toBe(404);
    expect(readFileSync(join(rig.sb.outDir, id, "trace.jsonl"), "utf8")).toBe(new TextDecoder().decode(bytes!));
  });

  it("still completes the job and logs trace.upload_failed when the private put fails", async () => {
    const real = localStorage();
    const storage: StoragePort = {
      put: async (key, body, opts) => {
        if (opts.visibility === "private" && key.endsWith("trace.jsonl")) throw new Error("private bucket down");
        return real.put(key, body, opts);
      },
      getBytes: (k, v) => real.getBytes(k, v),
      getStream: (k, v) => real.getStream(k, v),
      exists: (k, v) => real.exists(k, v),
      publicUrl: (k) => real.publicUrl(k),
      signedUrl: (k, v, t) => real.signedUrl(k, v, t),
      deletePrefix: (p, v) => real.deletePrefix(p, v),
    };
    const b = await rig.boot({}, { storage });
    const id = (await b.post()).json.job!.id;
    expect((await b.finish(id)).status).toBe("ready");
    await b.c.orchestrator.drain();
    expect(b.logs.some((l) => l.includes("trace.upload_failed") && l.includes("private bucket down"))).toBe(true);
    expect(await real.exists(`jobs/${id}/trace.jsonl`, "private")).toBe(false);
    expect((await b.c.jobStore.get(id))?.status).toBe("ready");
  });

  it("uses the passthrough transcoder in fake mode: audio objects are wav with audio/wav", async () => {
    const b = await rig.boot();
    const id = (await b.post()).json.job!.id;
    expect((await b.finish(id)).status).toBe("ready");
    await b.c.orchestrator.drain();

    const audio = rig.publicKeys("voice/");
    expect(audio.length).toBeGreaterThan(0);
    for (const key of audio) {
      expect(key).toMatch(/^voice\/.+\.wav$/);
      const obj = await b.c.storage.getStream(key, "public");
      expect(obj?.contentType).toBe("audio/wav");
      obj?.stream.resume();
    }
    const manifest = JSON.parse(
      new TextDecoder().decode((await b.c.storage.getBytes(`jobs/${id}/voice-manifest.json`, "public"))!),
    ) as { entries: Record<string, { audio: string }> };
    for (const e of Object.values(manifest.entries)) expect(e.audio).toMatch(/^\/files\/voice\/.+\.wav$/);
  });

  it("reuses content-addressed audio for a second job with the same narration", async () => {
    const inner = createPassthroughTranscoder();
    let transcodes = 0;
    const counting: Transcoder = {
      ext: inner.ext,
      contentType: inner.contentType,
      transcode(wav, signal) {
        transcodes++;
        return inner.transcode(wav, signal);
      },
    };
    const b = await rig.boot({}, { transcoder: counting });
    const first = (await b.post()).json.job!.id;
    expect((await b.finish(first)).status).toBe("ready");
    await b.c.orchestrator.drain();
    const afterFirst = transcodes;
    const keys = rig.publicKeys("voice/");
    expect(afterFirst).toBeGreaterThan(0);
    expect(keys).toHaveLength(afterFirst);

    const second = (await b.post()).json.job!.id;
    expect((await b.finish(second)).status).toBe("ready");
    await b.c.orchestrator.drain();
    expect(transcodes).toBe(afterFirst);
    expect(rig.publicKeys("voice/")).toEqual(keys);
    expect(rig.publicKeys(`jobs/${second}/`)).toEqual([
      `jobs/${second}/explainer.xml`,
      `jobs/${second}/voice-manifest.json`,
    ]);
  });
});
