import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StorageVisibility } from "../../../src/core/ports/storage";
import { jobs, reports } from "../../../src/server/db/schema";
import { FakeTtsEngine } from "../../../src/server/fakes/fake-tts";
import type { SynthesisJob, SynthesisResult, TtsEngine } from "../../../src/server/tts/engine";
import { Hold, makeRig, until, type Booted, type Rig } from "../phase3/support";
import { TEST_USER } from "../pipeline/helpers";
import { boot5, jsonInit, seed, signUp } from "./support";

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

function holdingEngine(h: Hold): TtsEngine {
  const inner = new FakeTtsEngine({ sleeper: { sleep: async () => {} } });
  return {
    name: inner.name,
    extension: inner.extension,
    voiceFor: () => inner.voiceFor(),
    async synthesize(jobs: SynthesisJob[], signal?: AbortSignal): Promise<SynthesisResult[]> {
      await h.wait(signal);
      return inner.synthesize(jobs);
    },
  };
}

const ADMIN = { authorization: "Bearer fake:boss" };
const ENV = { ADMIN_USER_IDS: "boss" };

const openReports = async (jobId: string): Promise<number> =>
  (
    await rig.db.db
      .select({ id: reports.id })
      .from(reports)
      .where(and(eq(reports.jobId, jobId), eq(reports.status, "open")))
  ).length;

const adminDel = (b: Booted, ref: string) => b.req(`/api/admin/jobs/${ref}`, { method: "DELETE", headers: ADMIN });

interface LogLine {
  level: string;
  msg: string;
  id?: string;
}
const parsed = (b: Booted): LogLine[] => b.logs.map((l) => JSON.parse(l) as LogLine);

async function report(b: Booted, slug: string, who: string): Promise<void> {
  const headers = await signUp(b, who);
  expect((await b.req(`/api/a/${slug}/report`, jsonInit(headers, { reason: "spam" }))).status).toBe(204);
}

async function exposePublic(b: Booted, id: string): Promise<void> {
  await b.c.storage.put(`jobs/${id}/explainer.xml`, new TextEncoder().encode("<x/>"), {
    contentType: "application/xml",
    visibility: "public",
  });
}

describe("DELETE /api/admin/jobs/:id failure handling", () => {
  it("answers 500 with the error envelope and writes no audit row when the delete throws", async () => {
    const b = await boot5(rig, ENV);
    await signUp(b, "boss");
    const job = await seed(b, { files: true });
    vi.spyOn(b.c.jobStore, "softDeleteAny").mockRejectedValue(new Error("db down"));
    const res = await adminDel(b, job.slug);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: { code: "internal_error", message: "An unexpected error occurred." },
    });
    expect((await b.c.audit.list({ limit: 10 })).items).toEqual([]);
    expect((await b.c.jobStore.get(job.id))?.deletedAt).toBeNull();
    expect(rig.privateKeys(`jobs/${job.id}/`)).toHaveLength(2);
    expect(parsed(b).some((l) => l.msg === "admin.job_deleted")).toBe(false);
  });

  it("logs job.delete_purge_failed when a bucket rejects, purges the rest and lets reconcile finish the job", async () => {
    const b = await boot5(rig, ENV);
    await signUp(b, "boss");
    await signUp(b, "carol");
    const source = await seed(b, { files: true });
    const copy = await seed(b, { owner: "carol", voice: "kaan", cacheSourceJobId: source.id, files: true });
    await exposePublic(b, source.id);
    await exposePublic(b, copy.id);
    const real = b.c.storage.deletePrefix.bind(b.c.storage);
    let failing = true;
    vi.spyOn(b.c.storage, "deletePrefix").mockImplementation(async (prefix: string, visibility: StorageVisibility) => {
      if (failing && prefix === `jobs/${source.id}/` && visibility === "private") throw new Error("r2 down");
      return real(prefix, visibility);
    });

    expect((await adminDel(b, source.slug)).status).toBe(204);
    const errors = parsed(b).filter((l) => l.level === "error" && l.msg === "job.delete_purge_failed");
    expect(errors.map((l) => l.id)).toEqual([source.id]);
    expect((await b.c.jobStore.get(source.id))?.deletedAt).not.toBeNull();
    expect(rig.publicKeys(`jobs/${source.id}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${source.id}/`)).not.toEqual([]);
    expect(rig.publicKeys(`jobs/${copy.id}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${copy.id}/`)).toEqual([]);
    expect((await b.c.jobStore.get(copy.id))?.deletedAt).not.toBeNull();

    failing = false;
    const candidates = (await b.c.jobStore.listForReconcile({ limit: 50 })).map((j) => j.id);
    expect(candidates).toContain(source.id);
    expect(candidates).not.toContain(copy.id);
    expect(await b.c.artifactVisibility.reconcile(source.id)).toBe("withdrawn");
    expect(rig.privateKeys(`jobs/${source.id}/`)).toEqual([]);
    expect(rig.publicKeys(`jobs/${source.id}/`)).toEqual([]);
    expect(await b.c.artifactVisibility.reconcile(source.id)).toBe("ok");
    const after = (await b.c.jobStore.listForReconcile({ limit: 50 })).map((j) => j.id);
    expect(after).not.toContain(source.id);
  });
});

describe("DELETE /api/jobs/:id purge failure", () => {
  it("logs job.delete_purge_failed at error level with only the id when a bucket rejects", async () => {
    const b = await boot5(rig, ENV);
    const job = await seed(b, { files: true });
    const real = b.c.storage.deletePrefix.bind(b.c.storage);
    vi.spyOn(b.c.storage, "deletePrefix").mockImplementation(async (prefix: string, visibility: StorageVisibility) => {
      if (prefix === `jobs/${job.id}/` && visibility === "private") throw new Error("r2 down");
      return real(prefix, visibility);
    });
    expect((await b.req(`/api/jobs/${job.id}`, { method: "DELETE" })).status).toBe(204);
    const lines = b.logs
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.msg === "job.delete_purge_failed");
    expect(lines).toHaveLength(1);
    const { ts, ...fields } = lines[0] ?? {};
    expect(typeof ts).toBe("string");
    expect(fields).toEqual({ level: "error", msg: "job.delete_purge_failed", id: job.id });
  });

  it("does not log job.delete_purge_failed when both buckets are purged", async () => {
    const b = await boot5(rig, ENV);
    const job = await seed(b, { files: true });
    expect((await b.req(`/api/jobs/${job.id}`, { method: "DELETE" })).status).toBe(204);
    expect(parsed(b).some((l) => l.msg === "job.delete_purge_failed")).toBe(false);
  });
});

describe("report handling on delete", () => {
  it("an owner delete leaves the reports open while an admin delete resolves them", async () => {
    const b = await boot5(rig, ENV);
    await signUp(b, "boss");
    const own = await seed(b, { files: true });
    const other = await seed(b, { files: true });
    await report(b, own.slug, "eve");
    await report(b, other.slug, "mallory");
    expect(await openReports(own.id)).toBe(1);
    expect(await openReports(other.id)).toBe(1);

    expect((await b.req(`/api/jobs/${own.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await b.c.jobStore.get(own.id))?.deletedAt).not.toBeNull();
    expect(rig.privateKeys(`jobs/${own.id}/`)).toEqual([]);
    expect(await openReports(own.id)).toBe(1);

    expect((await adminDel(b, other.slug)).status).toBe(204);
    expect(await openReports(other.id)).toBe(0);
  });
});

describe("cache voice copies of a deleted source", () => {
  it("never creates or publishes a copy when the source is deleted after the cache lookup", async () => {
    const b = await boot5(rig, ENV);
    await signUp(b, "boss");
    const prompt = "Fotosentez nasil calisir?";
    const source = await seed(b, { prompt, files: true });
    expect((await adminDel(b, source.slug)).status).toBe(204);
    vi.spyOn(b.c.jobStore, "findCacheSource").mockResolvedValue(source);
    const before = await b.c.ledger.get("system", TEST_USER);

    const r = await b.post({ prompt, language: "tr", voice: "kaan" });
    expect(r.status).toBe(202);
    expect(r.json.cacheMode).not.toBe("voice");
    expect(r.json.balance).toBe(before - 1);
    await b.c.orchestrator.drain();
    const copies = await rig.db.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.cacheSourceJobId, source.id));
    expect(copies).toEqual([]);
    expect(await b.c.jobStore.listCopyIds(source.id)).toEqual([]);
    expect(parsed(b).some((l) => l.msg === "job.cache_source_gone")).toBe(true);
    for (const j of b.c.repository.list()) {
      const row = await b.c.jobStore.get(j.id);
      expect(row?.cacheSourceJobId ?? null).toBeNull();
    }
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before - 1);
  });
});

describe("owner delete of a source with a running foreign cache voice copy", () => {
  it("cancels the copy, deletes it and refunds the copy owner's credit", async () => {
    const h = new Hold();
    holds.push(h);
    const b = await boot5(rig, ENV, { engine: holdingEngine(h) });
    const carol = await signUp(b, "carol");
    const prompt = "Fotosentez nasil calisir?";
    const source = await seed(b, { prompt, files: true });
    await b.c.storage.put(
      `jobs/${source.id}/explainer.xml`,
      new TextEncoder().encode(
        '<item anchor="a" title="T" text="d"></item><say lang="en-US" title="T" text="[Hi](#a) there."/>',
      ),
      { contentType: "application/xml", visibility: "private" },
    );
    const before = await b.c.ledger.get("system", "carol");

    const r = await b.post({ prompt, language: "tr", voice: "kaan" }, carol);
    expect(r.status).toBe(202);
    expect(r.json.cacheMode).toBe("voice");
    expect(r.json.balance).toBe(before - 1);
    expect(await b.c.ledger.get("system", "carol")).toBe(before - 1);
    const copyId = r.json.job?.id as string;
    await until(() => h.waiting > 0, "the cache voice copy to park in tts");
    expect(b.c.repository.get(copyId)?.status).toBe("tts");

    expect((await b.req(`/api/jobs/${source.id}`, { method: "DELETE" })).status).toBe(204);
    const copy = await b.finish(copyId);
    expect(copy.status).toBe("failed");
    expect(copy.error?.code).toBe("source_deleted");
    await b.c.orchestrator.drain();
    const row = await b.c.jobStore.get(copyId);
    expect(row?.deletedAt).not.toBeNull();
    expect(row?.cacheSourceJobId).toBe(source.id);
    await until(async () => (await b.c.ledger.get("system", "carol")) === before, "the copy owner's refund");
    expect(await b.c.ledger.get("system", "carol")).toBe(before);
    expect(parsed(b).some((l) => l.msg === "credit.refund_skipped")).toBe(false);
    expect(rig.publicKeys(`jobs/${copyId}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${copyId}/`).filter((k) => !k.endsWith("trace.jsonl"))).toEqual([]);
  });
});
