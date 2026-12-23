import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPassthroughTranscoder } from "../../../src/server/audio/passthrough";
import type { Transcoder } from "../../../src/server/audio/transcode";
import { createLogger } from "../../../src/server/adapters/log";
import { quotaDebits } from "../../../src/server/db/schema";
import { createApp } from "../../../src/server/http/app";
import { withTestAuth } from "../pipeline/helpers";
import { Hold, makeRig, TEST_USER, until, type Booted, type Rig } from "../phase3/support";
import { boot5, seed } from "./support";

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
  msg: string;
  jobId?: string;
  reason?: string;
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

async function putExplainer(b: Booted, id: string): Promise<void> {
  await b.c.storage.put(`jobs/${id}/explainer.xml`, new TextEncoder().encode(EXPLAINER), {
    contentType: "application/xml",
    visibility: "private",
  });
}

const debitIds = async (): Promise<string[]> =>
  (await rig.db.db.select({ id: quotaDebits.jobId }).from(quotaDebits).where(eq(quotaDebits.ownerId, TEST_USER))).map(
    (r) => r.id,
  );

describe("cache voice source gone while the handler refund fails", () => {
  it("refunds the voice debit through settlement, once, and recovery does not refund again", async () => {
    const h = new Hold();
    holds.push(h);
    const b = await boot5(rig, {}, { transcoder: holdingTranscoder(h) });
    const source = await seed(b, { prompt: PROMPT, files: true });
    expect((await b.req(`/api/jobs/${source.id}`, { method: "DELETE" })).status).toBe(204);
    await putExplainer(b, source.id);
    vi.spyOn(b.c.jobStore, "findCacheSource").mockResolvedValue(source);
    const before = await b.c.ledger.get("system", TEST_USER);
    const real = b.c.ledger.refund.bind(b.c.ledger);
    const debit = vi.spyOn(b.c.ledger, "debit");
    const refund = vi
      .spyOn(b.c.ledger, "refund")
      .mockRejectedValueOnce(new Error("db down"))
      .mockRejectedValueOnce(new Error("db down"))
      .mockImplementation(real);

    const r = await b.post({ prompt: PROMPT, language: "tr", voice: "kaan" });
    expect(r.status).toBe(202);
    expect(r.json.cacheMode).not.toBe("voice");
    const voiceJobId = debit.mock.calls[0]![0];
    await until(async () => !(await debitIds()).includes(voiceJobId), "the settlement refund");

    h.open();
    await b.finish(r.json.job!.id as string);
    await b.c.orchestrator.drain();
    expect(refund.mock.calls.filter((c) => c[0] === voiceJobId)).toHaveLength(3);
    expect(await debitIds()).toEqual([r.json.job!.id]);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before - 1);
    const lines = parsed(b);
    expect(lines.some((l) => l.msg === "credit.settlement_skipped" && l.jobId === voiceJobId)).toBe(false);
    expect(lines.some((l) => l.msg === "credit.refund_undecided")).toBe(false);

    await b.c.recover();
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before - 1);
    expect(await debitIds()).toEqual([r.json.job!.id]);
  });
});

async function runningOwnCopy(): Promise<{ b: Booted; sourceId: string; copyId: string; before: number }> {
  const h = new Hold();
  holds.push(h);
  const b = await boot5(rig, {}, { transcoder: holdingTranscoder(h) });
  const source = await seed(b, { prompt: PROMPT, files: true });
  await putExplainer(b, source.id);
  const before = await b.c.ledger.get("system", TEST_USER);
  const r = await b.post({ prompt: PROMPT, language: "tr", voice: "kaan" });
  expect(r.json.cacheMode).toBe("voice");
  const copyId = r.json.job!.id as string;
  await until(() => h.waiting > 0, "the cache voice copy to park in publish after tts");
  return { b, sourceId: source.id, copyId, before };
}

describe("owner delete of a source with their own running copy that spent on TTS", () => {
  it("cancels the copy with cancelled and keeps the credit", async () => {
    const { b, sourceId, copyId, before } = await runningOwnCopy();

    expect((await b.req(`/api/jobs/${sourceId}`, { method: "DELETE" })).status).toBe(204);
    const copy = await b.finish(copyId);
    expect(copy.error?.code).toBe("cancelled");
    await b.c.orchestrator.drain();

    await until(
      () => parsed(b).some((l) => l.msg === "credit.refund_skipped" && l.jobId === copyId),
      "the settlement decision",
    );
    expect((await b.c.jobStore.get(copyId))?.cost?.ttsSeconds ?? 0).toBeGreaterThan(0);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before - 1);
    expect(await debitIds()).toEqual([copyId]);
  });

  it("fails the copy with source_deleted and refunds it when the owner lookup fails", async () => {
    const { b, sourceId, copyId, before } = await runningOwnCopy();
    const logs: string[] = [];
    const app = createApp({ getContainer: () => b.c, logger: createLogger({ sink: (l) => logs.push(l) }) });
    const real = b.c.jobStore.get.bind(b.c.jobStore);
    let failed = false;
    vi.spyOn(b.c.jobStore, "get").mockImplementation(async (id) => {
      if (id === copyId && !failed) {
        failed = true;
        throw new Error("lookup down");
      }
      return real(id);
    });

    const res = await app.request(`/api/jobs/${sourceId}`, withTestAuth({ method: "DELETE" }));
    expect(res.status).toBe(204);
    const copy = await b.finish(copyId);
    expect(copy.error?.code).toBe("source_deleted");
    await b.c.orchestrator.drain();

    expect(logs.some((l) => (JSON.parse(l) as LogLine).msg === "job.delete_owner_lookup_failed")).toBe(true);
    await until(async () => (await b.c.ledger.get("system", TEST_USER)) === before, "the refund");
    expect(await debitIds()).toEqual([]);
  });
});
