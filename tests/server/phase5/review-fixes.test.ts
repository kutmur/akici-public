import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminReportsResponse, ExplainerListResponse, ExplainerResponse } from "../../../src/shared/contracts";
import { jobs, reports } from "../../../src/server/db/schema";
import { makeRig, TEST_USER, type Booted, type Rig } from "../phase3/support";
import { boot5, jsonInit, seed, setLimiter, signUp, trustedReporter } from "./support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const ANON = { authorization: "" };
const ADMIN = { authorization: "Bearer fake:boss" };
const post = (b: Booted, path: string, headers: Record<string, string>) => b.req(path, { method: "POST", headers });
const patchRow = (id: string, set: Partial<typeof jobs.$inferInsert>) =>
  rig.db.db.update(jobs).set(set).where(eq(jobs.id, id));
const errCode = async (res: Response): Promise<string> =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe("legacy 9-character slugs", () => {
  it("work on GET /api/a/:slug, report and admin hide; junk lengths still 404", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    const job = await seed(b, { files: true });
    const legacy = "Ab3dEf9Xy";
    await rig.db.db.update(jobs).set({ slug: legacy }).where(eq(jobs.id, job.id));
    const got = await b.req(`/api/a/${legacy}`, { headers: ANON });
    expect(got.status).toBe(200);
    expect(((await got.json()) as ExplainerResponse).slug).toBe(legacy);
    const eve = await signUp(b, "eve");
    expect((await b.req(`/api/a/${legacy}/report`, jsonInit(eve, { reason: "spam" }))).status).toBe(204);
    expect((await post(b, `/api/admin/jobs/${legacy}/hide`, ADMIN)).status).toBe(204);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");
    for (const bad of ["Ab3dEf9X", "Ab3dEf9XyZ1234"]) {
      expect((await b.req(`/api/a/${bad}`, { headers: ANON })).status, bad).toBe(404);
    }
  });
});

describe("admin restore and uploads", () => {
  it("refuses a job with uploads (409 JOB_PRIVATE) and leaves it untouched", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    const job = await seed(b, { visibility: "unlisted", moderation: "pending" });
    await patchRow(job.id, { hasUploads: true });
    const res = await post(b, `/api/admin/jobs/${job.slug}/restore`, ADMIN);
    expect(res.status).toBe(409);
    expect(await errCode(res)).toBe("JOB_PRIVATE");
    const row = await b.c.jobStore.get(job.id);
    expect(row).toMatchObject({ visibility: "unlisted", moderationStatus: "pending" });
  });
});

describe("hidden content is not reachable by id", () => {
  it("result and artifacts: 404 for others when unlisted or private, 200 for the owner, public for everyone", async () => {
    const b = await boot5(rig);
    const eve = await signUp(b, "eve");
    for (const visibility of ["unlisted", "private"] as const) {
      const job = await seed(b, { visibility, files: true });
      for (const suffix of ["result", "artifacts"]) {
        const path = `/api/jobs/${job.id}/${suffix}`;
        expect((await b.req(path)).status, `${visibility} ${suffix} owner`).toBe(200);
        expect((await b.req(path, { headers: eve })).status, `${visibility} ${suffix} other`).toBe(404);
        expect((await b.req(path, { headers: ANON })).status, `${visibility} ${suffix} anon`).toBe(404);
      }
    }
    const pub = await seed(b, { files: true });
    for (const suffix of ["result", "artifacts"]) {
      expect((await b.req(`/api/jobs/${pub.id}/${suffix}`, { headers: ANON })).status, suffix).toBe(200);
    }
  });

  it("an unreviewed (pending) or flagged item is owner-only too", async () => {
    const b = await boot5(rig);
    const eve = await signUp(b, "eve");
    for (const moderation of ["pending", "flagged"] as const) {
      const job = await seed(b, { moderation, files: true });
      expect((await b.req(`/api/jobs/${job.id}/result`, { headers: eve })).status, moderation).toBe(404);
      expect((await b.req(`/api/jobs/${job.id}/result`)).status, moderation).toBe(200);
    }
  });

  it("a legacy job without an owner stays readable as before", async () => {
    const b = await boot5(rig);
    const job = await seed(b, { visibility: "private", files: true });
    await patchRow(job.id, { ownerId: null });
    expect((await b.req(`/api/jobs/${job.id}/result`, { headers: ANON })).status).toBe(200);
  });

  it("a deleted job is 404 on /:id and /events, also while it is still held in memory", async () => {
    const b = await boot5(rig);
    const id = (await b.post()).json.job?.id as string;
    await b.finish(id);
    await b.c.orchestrator.drain();
    expect(b.c.repository.get(id)?.status).toBe("ready");
    expect((await b.req(`/api/jobs/${id}`)).status).toBe(200);
    expect((await b.req(`/api/jobs/${id}`, { method: "DELETE" })).status).toBe(204);
    expect(b.c.repository.get(id)).toBeDefined();
    for (const suffix of ["", "/events", "/result", "/artifacts"]) {
      expect((await b.req(`/api/jobs/${id}${suffix}`)).status, suffix || "/:id").toBe(404);
    }

    const after = await boot5(rig);
    for (const suffix of ["", "/events"]) {
      expect((await after.req(`/api/jobs/${id}${suffix}`)).status, `restart ${suffix}`).toBe(404);
    }
  });

  it("/api/anlatimlar lists slugs, never job ids", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const text = await (await b.req("/api/anlatimlar", { headers: ANON })).text();
    const body = JSON.parse(text) as ExplainerListResponse;
    expect(body.anlatimlar).toHaveLength(1);
    expect(Object.keys(body.anlatimlar[0] ?? {}).sort()).toEqual(["createdAt", "durationS", "slug", "title"]);
    expect(body.anlatimlar[0]?.slug).toBe(job.slug);
    expect(text).not.toContain(job.id);
  });
});

describe("voice copies follow their source", () => {
  async function withCopy(b: Booted) {
    const source = await seed(b, { files: true });
    const copy = await seed(b, { voice: "kaan", files: true });
    await patchRow(copy.id, { cacheSourceJobId: source.id });
    return { source, copy };
  }
  const visibilityOf = async (b: Booted, id: string) => (await b.c.jobStore.get(id))?.visibility;

  it("admin hide unlists the copies; restoring the source does not republish them", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    const { source, copy } = await withCopy(b);
    expect((await post(b, `/api/admin/jobs/${source.slug}/hide`, ADMIN)).status).toBe(204);
    expect(await visibilityOf(b, copy.id)).toBe("unlisted");
    expect((await post(b, `/api/admin/jobs/${source.slug}/restore`, ADMIN)).status).toBe(204);
    expect(await visibilityOf(b, source.id)).toBe("public");
    expect(await visibilityOf(b, copy.id)).toBe("unlisted");
  });

  it("the third report unlists the copies", async () => {
    const b = await boot5(rig);
    const { source, copy } = await withCopy(b);
    for (const id of ["r1", "r2"]) {
      await b.req(`/api/a/${source.slug}/report`, jsonInit(await trustedReporter(rig, b, id), { reason: "spam" }));
      expect(await visibilityOf(b, copy.id)).toBe("public");
    }
    await b.req(`/api/a/${source.slug}/report`, jsonInit(await trustedReporter(rig, b, "r3"), { reason: "spam" }));
    expect(await visibilityOf(b, source.id)).toBe("unlisted");
    expect(await visibilityOf(b, copy.id)).toBe("unlisted");
  });

  it("an owner delete unlists the copies", async () => {
    const b = await boot5(rig);
    const { source, copy } = await withCopy(b);
    expect((await b.req(`/api/jobs/${source.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await visibilityOf(b, copy.id)).toBe("unlisted");
  });

  it("the sweeper flagging the source unlists the copies", async () => {
    const b = await boot5(
      rig,
      {},
      { moderator: { check: async () => ({ status: "flagged", categories: ["Violent"] }) } },
    );
    const source = await seed(b, { moderation: "pending", files: true });
    await b.c.storage.put(
      `jobs/${source.id}/explainer.xml`,
      new TextEncoder().encode(
        '<item anchor="a" title="T" text="d"></item><say lang="en-US" title="T" text="[Hi](#a) there."/>',
      ),
      { contentType: "application/xml", visibility: "public" },
    );
    const copy = await seed(b, { voice: "kaan", moderation: "passed" });
    await patchRow(copy.id, { cacheSourceJobId: source.id });
    await b.c.sweeper.runOnce();
    expect((await b.c.jobStore.get(source.id))?.moderationStatus).toBe("flagged");
    expect(await visibilityOf(b, copy.id)).toBe("unlisted");
  });
});

describe("delete removes the private trace too", () => {
  it("deletes jobs/<id>/ in both the public and the private area", async () => {
    const b = await boot5(rig);
    const job = await seed(b, { files: true });
    const body = new TextEncoder().encode("{}");
    await b.c.storage.put(`jobs/${job.id}/trace.jsonl`, body, {
      contentType: "application/json",
      visibility: "private",
    });
    expect(await b.c.storage.getBytes(`jobs/${job.id}/trace.jsonl`, "private")).not.toBeNull();
    expect((await b.req(`/api/jobs/${job.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await b.c.storage.getBytes(`jobs/${job.id}/trace.jsonl`, "private")).toBeNull();
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
  });

  it("answers 409 JOB_NOT_DELETABLE for a running job this process does not hold", async () => {
    const b = await boot5(rig);
    const job = await seed(b, { status: "queued" });
    await rig.db.db.update(jobs).set({ status: "tts" }).where(eq(jobs.id, job.id));
    const res = await b.req(`/api/jobs/${job.id}`, { method: "DELETE" });
    expect(res.status).toBe(409);
    expect(await errCode(res)).toBe("JOB_NOT_DELETABLE");
    expect((await b.c.jobStore.get(job.id))?.deletedAt).toBeNull();
  });
});

describe("gallery input hardening", () => {
  it("strips NUL and control characters from q and ignores out-of-range cursors", async () => {
    const b = await boot5(rig);
    await seed(b, { title: "Konu" });
    const q = await b.req(`/api/gallery?q=${encodeURIComponent("Ko\u0000nu\u0007")}`, { headers: ANON });
    expect(q.status).toBe(200);
    expect(((await q.json()) as { items: unknown[] }).items).toHaveLength(1);
    const nul = await b.req(`/api/gallery?q=${encodeURIComponent("\u0000")}`, { headers: ANON });
    expect(nul.status).toBe(200);
    const cursor = Buffer.from("0000-01-01T00:00:00.000000Z|2f0c4b0e-7d6e-4f0a-9c3b-1a2b3c4d5e6f").toString(
      "base64url",
    );
    const c = await b.req(`/api/gallery?cursor=${cursor}`, { headers: ANON });
    expect(c.status).toBe(200);
    expect(((await c.json()) as { items: unknown[] }).items).toHaveLength(1);
  });

  it("rate limits GET /api/gallery and GET /api/a/:slug per IP; reports are not affected", async () => {
    const b = await boot5(rig);
    setLimiter(b.c, "gallery", 3);
    const job = await seed(b, {});
    const statuses: number[] = [];
    statuses.push((await b.req("/api/gallery", { headers: ANON })).status);
    statuses.push((await b.req(`/api/a/${job.slug}`, { headers: ANON })).status);
    statuses.push((await b.req("/api/gallery", { headers: ANON })).status);
    statuses.push((await b.req("/api/gallery", { headers: ANON })).status);
    statuses.push((await b.req(`/api/a/${job.slug}`, { headers: ANON })).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    const limited = await b.req("/api/gallery", { headers: ANON });
    expect(await errCode(limited)).toBe("RATE_LIMITED");
    expect(limited.headers.get("retry-after")).not.toBeNull();
    const eve = await signUp(b, "eve");
    expect((await b.req(`/api/a/${job.slug}/report`, jsonInit(eve, { reason: "spam" }))).status).toBe(204);
  });
});

describe("admin report queue", () => {
  it("reads the job columns from the join (no per-row job lookups) and skips deleted jobs with full pages", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    const eve = await signUp(b, "eve");
    const live: string[] = [];
    for (let i = 0; i < 3; i++) {
      const job = await seed(b, { title: `Konu ${i}`, createdAt: Date.parse("2026-12-06T10:00:00Z") + i });
      live.push(job.slug);
      await b.req(`/api/a/${job.slug}/report`, jsonInit(eve, { reason: "spam" }));
    }
    const gone = await seed(b, {});
    await b.req(`/api/a/${gone.slug}/report`, jsonInit(eve, { reason: "spam" }));
    await b.c.jobStore.softDelete(gone.id, TEST_USER);
    const spy = vi.spyOn(b.c.jobStore, "get");
    const res = await b.req("/api/admin/reports", { headers: ADMIN });
    expect(spy).not.toHaveBeenCalled();
    const body = (await res.json()) as AdminReportsResponse;
    expect(body.items.map((i) => i.jobSlug).sort()).toEqual([...live].sort());
    expect(body.items.every((i) => i.visibility === "public" && i.ownerId === TEST_USER)).toBe(true);
    expect(body.nextCursor).toBeNull();
  });
});

describe("admin moderation routes (statuses)", () => {
  const reportStatus = async (jobId: string): Promise<string[]> =>
    (await rig.db.db.select({ status: reports.status }).from(reports).where(eq(reports.jobId, jobId))).map(
      (r) => r.status,
    );

  it("hide resolves the reports, restore dismisses them; unknown or deleted slugs are 404", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    const eve = await signUp(b, "eve");
    const a = await seed(b, {});
    const c = await seed(b, {});
    for (const j of [a, c]) await b.req(`/api/a/${j.slug}/report`, jsonInit(eve, { reason: "spam" }));
    expect((await post(b, `/api/admin/jobs/${a.slug}/hide`, ADMIN)).status).toBe(204);
    expect(await reportStatus(a.id)).toEqual(["resolved"]);
    expect((await post(b, `/api/admin/jobs/${c.slug}/restore`, ADMIN)).status).toBe(204);
    expect(await reportStatus(c.id)).toEqual(["dismissed"]);
    await b.c.jobStore.softDelete(a.id, TEST_USER);
    expect((await post(b, `/api/admin/jobs/${a.slug}/hide`, ADMIN)).status).toBe(404);
    expect((await post(b, `/api/admin/jobs/${"Z".repeat(12)}/restore`, ADMIN)).status).toBe(404);
  });

  it("ban-owner: yourself is 400, an ownerless job is 400, anonymous is 401, non-admin is 403", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    const eve = await signUp(b, "eve");
    const own = await seed(b, { owner: "boss" });
    const mine = await post(b, `/api/admin/jobs/${own.slug}/ban-owner`, ADMIN);
    expect(mine.status).toBe(400);
    expect((await b.c.users.get("boss"))?.bannedAt ?? null).toBeNull();
    expect((await b.c.jobStore.get(own.id))?.visibility).toBe("public");
    const orphan = await seed(b, {});
    await patchRow(orphan.id, { ownerId: null });
    expect((await post(b, `/api/admin/jobs/${orphan.slug}/ban-owner`, ADMIN)).status).toBe(400);
    expect((await post(b, `/api/admin/jobs/${orphan.slug}/ban-owner`, ANON)).status).toBe(401);
    expect((await post(b, `/api/admin/jobs/${orphan.slug}/ban-owner`, eve)).status).toBe(403);
    expect((await post(b, "/api/admin/users/boss/ban", ADMIN)).status).toBe(400);
  });
});

describe("report edge cases", () => {
  it("own explainer is 400, a non-public one of someone else is 404, and three concurrent reporters unlist exactly once", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const hidden = await seed(b, { visibility: "unlisted" });
    const eve = await signUp(b, "eve");
    const own = await b.req(`/api/a/${job.slug}/report`, jsonInit({}, { reason: "spam" }));
    expect(own.status).toBe(400);
    expect(await errCode(own)).toBe("INVALID_INPUT");
    expect((await b.req(`/api/a/${hidden.slug}/report`, jsonInit(eve, { reason: "spam" }))).status).toBe(404);
    const reporters = await Promise.all(["c1", "c2", "c3"].map((id) => trustedReporter(rig, b, id)));
    const results = await Promise.all(
      reporters.map((h) => b.req(`/api/a/${job.slug}/report`, jsonInit(h, { reason: "offensive" }))),
    );
    expect(results.map((r) => r.status)).toEqual([204, 204, 204]);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");
    expect(b.logs.filter((l) => l.includes("report.auto_unlisted"))).toHaveLength(1);
  });
});

describe("cache job whose source explainer is gone", () => {
  it("fails cleanly: no publish, no quota debit, no new public row", async () => {
    const b = await boot5(rig);

    const src = await seed(b, { prompt: "Fotosentez nasil calisir?", voice: "ece" });
    const before = await b.c.ledger.get("system", TEST_USER);
    const r = await b.post({ prompt: "Fotosentez nasil calisir?", language: "tr", voice: "kaan" });
    expect(r.status).toBe(202);
    expect(r.json.cacheMode).toBe("voice");
    const id = r.json.job?.id as string;
    const done = await b.finish(id);
    await b.c.orchestrator.drain();
    expect(done.status).toBe("failed");
    expect(done.error?.code).toBe("internal_error");
    expect(JSON.stringify(done.error)).not.toContain("explainer.xml");
    const row = await b.c.jobStore.get(id);
    expect(row).toMatchObject({ status: "failed", quotaKind: "cache", cacheSourceJobId: src.id });
    expect(row?.artifactPrefix).toBeUndefined();
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
    expect(rig.publicKeys(`jobs/${id}/`)).toEqual([]);
    expect(await rig.reservations()).toBe(0);
  });
});
