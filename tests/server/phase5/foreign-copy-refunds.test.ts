import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPassthroughTranscoder } from "../../../src/server/audio/passthrough";
import type { Transcoder } from "../../../src/server/audio/transcode";
import { Hold, makeRig, until, type Booted, type Rig } from "../phase3/support";
import { TEST_USER } from "../pipeline/helpers";
import { boot5, seed, signUp } from "./support";

let rig: Rig;
const holds: Hold[] = [];
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  vi.restoreAllMocks();
  holds.splice(0).forEach((h) => h.open());
  await rig.cleanup();
});

const PROMPT = "Fotosentez nasil calisir?";
const EXPLAINER = '<item anchor="a" title="T" text="d"></item><say lang="en-US" title="T" text="[Hi](#a) there."/>';

interface LogLine {
  level: string;
  msg: string;
  jobId?: string;
}
const parsed = (b: Booted): LogLine[] => b.logs.map((l) => JSON.parse(l) as LogLine);

function holdingTranscoder(h: Hold): Transcoder {
  const inner = createPassthroughTranscoder();
  return {
    ext: inner.ext,
    contentType: inner.contentType,
    async transcode(wav, signal) {
      await h.wait(signal);
      return inner.transcode(wav, signal);
    },
  };
}

async function cacheSource(b: Booted): Promise<string> {
  const source = await seed(b, { prompt: PROMPT, files: true });
  await b.c.storage.put(`jobs/${source.id}/explainer.xml`, new TextEncoder().encode(EXPLAINER), {
    contentType: "application/xml",
    visibility: "private",
  });
  return source.id;
}

describe("owner delete of a source whose foreign copy already spent on TTS", () => {
  it("fails the copy with source_deleted, deletes it and refunds the copy owner in full", async () => {
    const h = new Hold();
    holds.push(h);
    const b = await boot5(rig, {}, { transcoder: holdingTranscoder(h) });
    const carol = await signUp(b, "carol");
    const sourceId = await cacheSource(b);
    const before = await b.c.ledger.get("system", "carol");

    const r = await b.post({ prompt: PROMPT, language: "tr", voice: "kaan" }, carol);
    expect(r.status).toBe(202);
    expect(r.json.cacheMode).toBe("voice");
    expect(await b.c.ledger.get("system", "carol")).toBe(before - 1);
    const copyId = r.json.job?.id as string;
    await until(() => h.waiting > 0, "the cache voice copy to park in publish after tts");

    expect((await b.req(`/api/jobs/${sourceId}`, { method: "DELETE" })).status).toBe(204);
    const copy = await b.finish(copyId);
    expect(copy.status).toBe("failed");
    expect(copy.error?.code).toBe("source_deleted");
    await b.c.orchestrator.drain();
    const row = await b.c.jobStore.get(copyId);
    expect(row?.cost?.ttsSeconds ?? 0).toBeGreaterThan(0);
    expect(row?.deletedAt).not.toBeNull();
    await until(async () => (await b.c.ledger.get("system", "carol")) === before, "the copy owner's refund");
    expect(await b.c.ledger.get("system", "carol")).toBe(before);
    const lines = parsed(b);
    expect(lines.some((l) => l.msg === "credit.refund_skipped" && l.jobId === copyId)).toBe(false);
    expect(lines.some((l) => l.msg === "credit.refund_undecided")).toBe(false);
    expect(rig.publicKeys(`jobs/${copyId}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${copyId}/`).filter((k) => !k.endsWith("trace.jsonl"))).toEqual([]);
  });
});

describe("owner delete of a source with a ready foreign copy", () => {
  it("soft-deletes and purges the copy without refunding its owner", async () => {
    const b = await boot5(rig);
    const carol = await signUp(b, "carol");
    const sourceId = await cacheSource(b);
    const before = await b.c.ledger.get("system", "carol");

    const r = await b.post({ prompt: PROMPT, language: "tr", voice: "kaan" }, carol);
    expect(r.status).toBe(202);
    expect(r.json.cacheMode).toBe("voice");
    const copyId = r.json.job?.id as string;
    const copy = await b.finish(copyId);
    expect(copy.status).toBe("ready");
    await b.c.orchestrator.drain();
    expect(await b.c.ledger.get("system", "carol")).toBe(before - 1);
    expect(rig.privateKeys(`jobs/${copyId}/`).filter((k) => !k.endsWith("trace.jsonl"))).not.toEqual([]);

    expect((await b.req(`/api/jobs/${sourceId}`, { method: "DELETE" })).status).toBe(204);
    await b.c.orchestrator.drain();
    const row = await b.c.jobStore.get(copyId);
    expect(row?.status).toBe("ready");
    expect(row?.deletedAt).not.toBeNull();
    expect(rig.publicKeys(`jobs/${copyId}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${copyId}/`)).toEqual([]);
    expect(await b.c.ledger.get("system", "carol")).toBe(before - 1);
    expect(parsed(b).some((l) => l.msg.startsWith("credit.refund"))).toBe(false);
    expect((await b.req(`/api/jobs/${copyId}`, { headers: carol })).status).toBe(404);
  });
});

describe("cache voice submit when the source disappears before the copy persists", () => {
  it("falls through to a normal job without logging credit.refund_undecided", async () => {
    const b = await boot5(rig);
    const prompt = PROMPT;
    const source = await seed(b, { prompt, files: true });
    expect((await b.req(`/api/jobs/${source.id}`, { method: "DELETE" })).status).toBe(204);
    vi.spyOn(b.c.jobStore, "findCacheSource").mockResolvedValue(source);
    const before = await b.c.ledger.get("system", TEST_USER);

    const r = await b.post({ prompt, language: "tr", voice: "kaan" });
    expect(r.status).toBe(202);
    expect(r.json.cacheMode).not.toBe("voice");
    expect(r.json.balance).toBe(before - 1);
    await b.c.orchestrator.drain();
    const lines = parsed(b);
    expect(lines.some((l) => l.msg === "job.cache_source_gone")).toBe(true);
    expect(lines.some((l) => l.msg === "credit.refund_undecided")).toBe(false);
    expect(lines.some((l) => l.msg === "credit.refund_failed")).toBe(false);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before - 1);
  });
});
