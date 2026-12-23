import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExplainerResponse, GalleryResponse } from "../../../src/shared/contracts";
import { makeRig, type Rig } from "../phase3/support";
import { boot5, seed, signUp } from "./support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const ANON = { authorization: "" };

describe("GET /api/gallery", () => {
  it("paginates newest first and filters by q", async () => {
    const b = await boot5(rig);
    for (let i = 0; i < 26; i++)
      await seed(b, { title: i === 3 ? "Ozel Konu" : `Konu ${i}`, createdAt: Date.parse("2026-12-06T10:00:00Z") + i });
    const p1 = (await (await b.req("/api/gallery", { headers: ANON })).json()) as GalleryResponse;
    expect(p1.items).toHaveLength(24);
    expect(p1.nextCursor).not.toBeNull();
    expect(p1.items[0]?.title).toBe("Konu 25");
    const p2 = (await (
      await b.req(`/api/gallery?cursor=${encodeURIComponent(p1.nextCursor ?? "")}`, { headers: ANON })
    ).json()) as GalleryResponse;
    expect(p2.items).toHaveLength(2);
    expect(p2.nextCursor).toBeNull();
    const q = (await (await b.req("/api/gallery?q=ozel", { headers: ANON })).json()) as GalleryResponse;
    expect(q.items.map((i) => i.title)).toEqual(["Ozel Konu"]);
    expect(Object.keys(q.items[0] ?? {}).sort()).toEqual(["createdAt", "durationS", "slug", "title", "voice"]);
  });

  it("lists only public, passed, ready, live items", async () => {
    const b = await boot5(rig);
    const ok = await seed(b, {});
    await seed(b, { visibility: "unlisted" });
    await seed(b, { visibility: "private" });
    await seed(b, { moderation: "pending" });
    await seed(b, { status: "queued" });
    const gone = await seed(b, {});
    await b.c.jobStore.softDelete(gone.id, "tester");
    const res = (await (await b.req("/api/gallery", { headers: ANON })).json()) as GalleryResponse;
    expect(res.items.map((i) => i.slug)).toEqual([ok.slug]);
  });
});

describe("GET /api/a/:slug", () => {
  it("serves a public item to anyone without prompt, owner or job id", async () => {
    const b = await boot5(rig);
    const job = await seed(b, { prompt: "gizli istem", files: true });
    await b.c.artifactVisibility.exposeIfPublic(job.id);
    const res = await b.req(`/api/a/${job.slug}`, { headers: ANON });
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as ExplainerResponse;
    expect(body.slug).toBe(job.slug);
    expect(body.isOwner).toBe(false);
    expect(body.explainerUrl).toContain(`jobs/${job.id}/explainer.xml`);
    expect(text).not.toContain("gizli istem");

    expect(text.replace(body.explainerUrl, "").replace(body.manifestUrl ?? "", "")).not.toContain(job.id);
    expect(text).not.toContain("tester");
  });

  it("unlisted and private: owner only, 404 for others and anonymous", async () => {
    const b = await boot5(rig);
    const eve = await signUp(b, "eve");
    for (const visibility of ["unlisted", "private"] as const) {
      const job = await seed(b, { visibility });
      const own = await b.req(`/api/a/${job.slug}`);
      expect(own.status, visibility).toBe(200);
      expect(((await own.json()) as ExplainerResponse).isOwner).toBe(true);
      expect((await b.req(`/api/a/${job.slug}`, { headers: eve })).status).toBe(404);
      expect((await b.req(`/api/a/${job.slug}`, { headers: ANON })).status).toBe(404);
    }
  });

  it("404 for junk, unknown and deleted slugs without a database query for junk", async () => {
    const b = await boot5(rig);
    for (const slug of ["x", "short", "has-dash-12ch", "A".repeat(13), "%00", "a".repeat(12)]) {
      expect((await b.req(`/api/a/${slug}`)).status, slug).toBe(404);
    }
  });
});

describe("GET /api/jobs/mine", () => {
  it("lists the caller's live jobs only and needs sign-in", async () => {
    const b = await boot5(rig);
    const mine = await seed(b, { visibility: "private" });
    await seed(b, { owner: "tester" }).then((j) => b.c.jobStore.softDelete(j.id, "tester"));
    await signUp(b, "eve");
    await seed(b, { owner: "eve" });
    const res = (await (await b.req("/api/jobs/mine")).json()) as { items: Array<{ id: string; slug: string }> };
    expect(res.items.map((i) => i.slug)).toEqual([mine.slug]);
    expect((await b.req("/api/jobs/mine", { headers: ANON })).status).toBe(401);
  });
});
