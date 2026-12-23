import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AdminReportsResponse } from "../../../src/shared/contracts";
import { Hold, holdLlm, makeRig, until, type Rig } from "../phase3/support";
import { PROMPT_VERSION, boot5, jsonInit, promptHash, seed, signUp } from "./support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const ADMIN = { authorization: "Bearer fake:boss" };
const ANON = { authorization: "" };
const ENV = { ADMIN_USER_IDS: "boss" };

type B = { req: (p: string, i?: RequestInit) => Promise<Response> };
const adminDel = (b: B, ref: string, h: Record<string, string> = ADMIN) =>
  b.req(`/api/admin/jobs/${ref}`, { method: "DELETE", headers: h });

describe("DELETE /api/admin/jobs/:id", () => {
  it("non-admins get 403, anonymous callers 401 and nothing is deleted", async () => {
    const b = await boot5(rig, ENV);
    const job = await seed(b, { files: true });
    const eve = await signUp(b, "eve");
    expect((await adminDel(b, job.slug, eve)).status).toBe(403);
    expect((await adminDel(b, job.slug, ANON)).status).toBe(401);
    expect((await b.c.jobStore.get(job.id))?.deletedAt).toBeNull();
    expect(rig.privateKeys(`jobs/${job.id}/`).length).toBe(2);
  });

  it("rejects a cross-site request with 403 CSRF_REJECTED", async () => {
    const b = await boot5(rig, ENV);
    await signUp(b, "boss");
    const job = await seed(b, { files: true });
    for (const headers of [
      { ...ADMIN, "sec-fetch-site": "cross-site" },
      { ...ADMIN, origin: "https://evil.example" },
    ]) {
      const res = await adminDel(b, job.slug, headers);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("CSRF_REJECTED");
    }
    expect((await b.c.jobStore.get(job.id))?.deletedAt).toBeNull();
  });

  it("deletes another user's explainer, purges its files, resolves reports and audits once", async () => {
    const b = await boot5(rig, ENV);
    await signUp(b, "boss");
    await signUp(b, "alice");
    const job = await seed(b, { owner: "alice", files: true });
    await b.c.storage.put(`jobs/${job.id}/explainer.xml`, new TextEncoder().encode("<x/>"), {
      contentType: "application/xml",
      visibility: "public",
    });
    const eve = await signUp(b, "eve");
    expect((await b.req(`/api/a/${job.slug}/report`, jsonInit(eve, { reason: "spam" }))).status).toBe(204);

    expect((await adminDel(b, job.slug)).status).toBe(204);
    expect((await b.c.jobStore.get(job.id))?.deletedAt).not.toBeNull();
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${job.id}/`)).toEqual([]);
    for (const path of [`/api/a/${job.slug}`, `/api/jobs/${job.id}/result`, `/files/jobs/${job.id}/explainer.xml`]) {
      expect((await b.req(path)).status, path).toBe(404);
    }
    const gallery = (await (await b.req("/api/gallery")).json()) as { items: Array<{ slug: string }> };
    expect(gallery.items.map((i) => i.slug)).not.toContain(job.slug);
    const mine = await (await b.req("/api/jobs/mine", { headers: { authorization: "Bearer fake:alice" } })).text();
    expect(mine).not.toContain(job.slug);
    const reports = (await (await b.req("/api/admin/reports", { headers: ADMIN })).json()) as AdminReportsResponse;
    expect(reports.items).toEqual([]);

    expect((await adminDel(b, job.slug)).status).toBe(204);
    expect((await adminDel(b, job.id)).status).toBe(204);
    const audit = (await b.c.audit.list({ limit: 10 })).items.filter((e) => e.action === "job.delete");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorId: "boss",
      targetType: "job",
      targetId: job.id,
      meta: { slug: job.slug, ownerId: "alice" },
    });
  });

  it("accepts the job id and returns 404 for unknown or malformed references", async () => {
    const b = await boot5(rig, ENV);
    await signUp(b, "boss");
    const job = await seed(b, {});
    expect((await adminDel(b, job.id)).status).toBe(204);
    expect((await b.c.jobStore.get(job.id))?.deletedAt).not.toBeNull();
    for (const ref of ["ZZZZZZZZZZZZ", "00000000-0000-4000-8000-000000000000", "not-a-ref!"]) {
      expect((await adminDel(b, encodeURIComponent(ref))).status, ref).toBe(404);
    }
  });

  it("soft-deletes and purges cache voice copies so the prompt cache cannot serve them", async () => {
    const b = await boot5(rig, ENV);
    await signUp(b, "boss");
    await signUp(b, "carol");
    const prompt = "shared cached prompt";
    const source = await seed(b, { prompt, files: true });
    const copy = await seed(b, { prompt, owner: "carol", voice: "kaan", cacheSourceJobId: source.id, files: true });
    const hash = promptHash(prompt);
    expect((await b.c.jobStore.findReadyByPromptHash(hash, PROMPT_VERSION, "kaan"))?.id).toBe(copy.id);

    expect((await adminDel(b, source.slug)).status).toBe(204);
    expect((await b.c.jobStore.get(copy.id))?.deletedAt).not.toBeNull();
    expect(rig.privateKeys(`jobs/${copy.id}/`)).toEqual([]);
    expect(await b.c.jobStore.findReadyByPromptHash(hash, PROMPT_VERSION, "kaan")).toBeNull();
    expect(await b.c.jobStore.findReadyByPromptHash(hash, PROMPT_VERSION, "ece")).toBeNull();
    expect(await b.c.jobStore.findCacheSource(hash, PROMPT_VERSION)).toBeNull();
    expect((await b.req(`/api/a/${copy.slug}`)).status).toBe(404);
  });

  it("cancels a running job first and then deletes it", async () => {
    const hold = new Hold();
    const base = await boot5(rig, ENV);
    const b = await boot5(rig, ENV, { llmFactory: holdLlm(base.c, hold) });
    await signUp(b, "boss");
    const id = (await b.post()).json.job?.id as string;
    await until(() => b.c.repository.get(id)?.status === "llm", "the job to reach the LLM");
    expect((await adminDel(b, id)).status).toBe(204);
    expect((await b.finish(id)).error?.code).toBe("cancelled");
    expect((await b.c.jobStore.get(id))?.deletedAt).not.toBeNull();
    expect(rig.privateKeys(`jobs/${id}/`)).toEqual([]);
    hold.open();
  });

  it("is rate limited per admin", async () => {
    const b = await boot5(rig, ENV);
    await signUp(b, "boss");
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await adminDel(b, "ZZZZZZZZZZZZ")).status);
    expect(statuses.slice(0, 30).every((s) => s === 404)).toBe(true);
    expect(statuses[30]).toBe(429);
  });
});

describe("owner delete audit", () => {
  it("writes a job.delete.owner entry and also removes cache copies", async () => {
    const b = await boot5(rig);
    await signUp(b, "carol");
    const source = await seed(b, { files: true });
    const copy = await seed(b, { owner: "carol", cacheSourceJobId: source.id, files: true });
    expect((await b.req(`/api/jobs/${source.id}`, { method: "DELETE" })).status).toBe(204);
    const audit = (await b.c.audit.list({ limit: 10 })).items;
    expect(audit.map((e) => `${e.action}:${e.targetId}`)).toEqual([`job.delete.owner:${source.id}`]);
    expect((await b.c.jobStore.get(copy.id))?.deletedAt).not.toBeNull();
    expect(rig.privateKeys(`jobs/${copy.id}/`)).toEqual([]);
  });
});
