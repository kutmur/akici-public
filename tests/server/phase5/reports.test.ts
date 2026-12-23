import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AdminReportsResponse } from "../../../src/shared/contracts";
import { makeRig, type Rig } from "../phase3/support";
import { REPORTER_MIN_ACCOUNT_AGE_MS } from "../../../src/server/http/routes/gallery";
import type { ConfiguredTurnstileVerifier } from "../../../src/server/abuse/turnstile";
import { backdateUser, boot5, jsonInit, seed, setLimiter, signUp, trustedReporter } from "./support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const ANON = { authorization: "" };

describe("POST /api/a/:slug/report", () => {
  it("own item is 400, duplicate is 409, anonymous is 401, bad reason is 400", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const url = `/api/a/${job.slug}/report`;
    expect((await b.req(url, jsonInit({}, { reason: "spam" }))).status).toBe(400);
    const eve = await signUp(b, "eve");
    expect((await b.req(url, jsonInit(ANON, { reason: "spam" }))).status).toBe(401);
    expect((await b.req(url, jsonInit(eve, { reason: "nope" }))).status).toBe(400);
    expect((await b.req(url, jsonInit(eve, { reason: "spam", detail: "x".repeat(1001) }))).status).toBe(400);
    expect((await b.req(url, jsonInit(eve, { reason: "spam", detail: "ok" }))).status).toBe(204);
    const dup = await b.req(url, jsonInit(eve, { reason: "other" }));
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as { error: { code: string } }).error.code).toBe("ALREADY_REPORTED");
  });

  it("the third distinct reporter unlists a public item", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const url = `/api/a/${job.slug}/report`;
    for (const id of ["r1", "r2"]) {
      expect((await b.req(url, jsonInit(await trustedReporter(rig, b, id), { reason: "spam" }))).status).toBe(204);
      expect((await b.c.jobStore.get(job.id))?.visibility).toBe("public");
    }
    expect((await b.req(url, jsonInit(await trustedReporter(rig, b, "r3"), { reason: "offensive" }))).status).toBe(204);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");
    expect(b.logs.some((l) => l.includes("report.auto_unlisted"))).toBe(true);
    const gallery = await (await b.req("/api/gallery", { headers: ANON })).text();
    expect(gallery).not.toContain(job.slug);
  });

  it("only eligible reporters count toward the threshold; the rest still reach the admin queue", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    const job = await seed(b, {});
    const url = `/api/a/${job.slug}/report`;
    const fresh = await signUp(b, "fresh");
    await seed(b, { owner: "fresh", visibility: "unlisted" });
    const idle = await signUp(b, "idle");
    await backdateUser(rig, "idle");
    await seed(b, { owner: "idle", visibility: "unlisted", status: "failed" });
    const banned = await trustedReporter(rig, b, "banned");
    const gone = await trustedReporter(rig, b, "gone");
    for (const h of [fresh, idle, banned, gone]) {
      expect((await b.req(url, jsonInit(h, { reason: "spam" }))).status).toBe(204);
    }
    await b.c.users.setBanned("banned", true);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("public");
    const createdBefore = new Date(Date.now() - REPORTER_MIN_ACCOUNT_AGE_MS);
    expect(await b.c.reports.listEligibleOpenReporters(job.id, { createdBefore })).toEqual(["gone"]);

    const ok = await trustedReporter(rig, b, "ok");
    expect((await b.req(url, jsonInit(ok, { reason: "spam" }))).status).toBe(204);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("public");
    expect(b.logs.some((l) => l.includes("report.auto_unlisted"))).toBe(false);

    const list = (await (
      await b.req("/api/admin/reports", { headers: { authorization: "Bearer fake:boss" } })
    ).json()) as AdminReportsResponse;
    expect(list.items.find((i) => i.jobSlug === job.slug)?.reportCount).toBe(5);

    expect((await b.req(url, jsonInit(await trustedReporter(rig, b, "ok2"), { reason: "spam" }))).status).toBe(204);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");
  });

  it("every auto-unlist writes a job.auto_unlist audit row with the reporter ids", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    for (const id of ["a1", "a2", "a3"]) {
      await b.req(`/api/a/${job.slug}/report`, jsonInit(await trustedReporter(rig, b, id), { reason: "spam" }));
    }
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");
    const rows = (await b.c.audit.list({ limit: 50 })).items.filter((r) => r.action === "job.auto_unlist");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: "system",
      targetType: "job",
      targetId: job.slug,
      meta: { reporterIds: ["a1", "a2", "a3"] },
    });
  });

  it("an item an admin restored is never auto-unlisted again, only queued", async () => {
    const ADMIN = { authorization: "Bearer fake:boss" };
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    const job = await seed(b, {});
    const url = `/api/a/${job.slug}/report`;
    for (const id of ["s1", "s2", "s3"]) {
      await b.req(url, jsonInit(await trustedReporter(rig, b, id), { reason: "spam" }));
    }
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");
    expect((await b.req(`/api/admin/jobs/${job.slug}/restore`, { method: "POST", headers: ADMIN })).status).toBe(204);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("public");

    for (const id of ["s4", "s5", "s6", "s7"]) {
      expect((await b.req(url, jsonInit(await trustedReporter(rig, b, id), { reason: "offensive" }))).status).toBe(204);
    }
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("public");
    expect(b.logs.filter((l) => l.includes("report.auto_unlisted"))).toHaveLength(1);
    const list = (await (await b.req("/api/admin/reports", { headers: ADMIN })).json()) as AdminReportsResponse;
    expect(list.items.find((i) => i.jobSlug === job.slug)?.reportCount).toBe(4);
    const audit = (await b.c.audit.list({ limit: 50 })).items.filter((r) => r.action === "job.auto_unlist");
    expect(audit).toHaveLength(1);
  });

  it("requires a Turnstile token: missing or invalid is 403, an outage is 503 when failing closed", async () => {
    const turnstile: ConfiguredTurnstileVerifier = {
      failOpen: false,
      verify: async (token) => (token === "good" ? "ok" : token === "down" ? "unavailable" : "invalid"),
    };
    const b = await boot5(rig, {}, { turnstile });
    const job = await seed(b, {});
    const url = `/api/a/${job.slug}/report`;
    const eve = await signUp(b, "eve");
    const codeOf = async (r: Response): Promise<string> => ((await r.json()) as { error: { code: string } }).error.code;
    const missing = await b.req(url, jsonInit(eve, { reason: "spam" }));
    expect(missing.status).toBe(403);
    expect(await codeOf(missing)).toBe("TURNSTILE_FAILED");
    const bad = await b.req(url, jsonInit({ ...eve, "x-turnstile-token": "nope" }, { reason: "spam" }));
    expect(bad.status).toBe(403);
    const down = await b.req(url, jsonInit({ ...eve, "x-turnstile-token": "down" }, { reason: "spam" }));
    expect(down.status).toBe(503);
    expect(await codeOf(down)).toBe("TURNSTILE_UNAVAILABLE");
    expect((await b.c.reports.listOpen({ limit: 50 })).items).toEqual([]);
    const good = await b.req(url, jsonInit({ ...eve, "x-turnstile-token": "good" }, { reason: "spam" }));
    expect(good.status).toBe(204);
  });

  it("reports are rate limited per user", async () => {
    const b = await boot5(rig);
    setLimiter(b.c, "report", 2);
    const eve = await signUp(b, "eve");
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      const job = await seed(b, {});
      statuses.push((await b.req(`/api/a/${job.slug}/report`, jsonInit(eve, { reason: "spam" }))).status);
    }
    expect(statuses).toEqual([204, 204, 429]);
  });

  it("unlisted items of others cannot be reported (404)", async () => {
    const b = await boot5(rig);
    const job = await seed(b, { visibility: "unlisted" });
    const eve = await signUp(b, "eve");
    expect((await b.req(`/api/a/${job.slug}/report`, jsonInit(eve, { reason: "spam" }))).status).toBe(404);
  });
});

describe("admin moderation routes", () => {
  const ADMIN = { authorization: "Bearer fake:boss" };

  it("non-admins get 403 and anonymous 401", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    const job = await seed(b, {});
    const eve = await signUp(b, "eve");
    for (const [method, path] of [
      ["GET", "/api/admin/reports"],
      ["POST", `/api/admin/jobs/${job.slug}/hide`],
      ["POST", `/api/admin/jobs/${job.slug}/restore`],
      ["POST", `/api/admin/jobs/${job.slug}/ban-owner`],
    ] as const) {
      expect((await b.req(path, { method, headers: eve })).status, path).toBe(403);
      expect((await b.req(path, { method, headers: ANON })).status, path).toBe(401);
    }
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("public");
  });

  it("rejects a cross-site POST to the credit grant route with 403 CSRF_REJECTED and grants nothing", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    await signUp(b, "target");
    const url = "/api/admin/users/target/credits";
    const res = await b.req(url, {
      method: "POST",
      headers: { ...ADMIN, "content-type": "application/json", "sec-fetch-site": "cross-site" },
      body: JSON.stringify({ add: 5 }),
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("CSRF_REJECTED");
    const ok = await b.req(url, jsonInit(ADMIN, { add: 5 }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ before: 1000, after: 1005 });
  });

  it("lists open reports, hides, restores and bans the owner", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    await signUp(b, "badguy");
    const job = await seed(b, { owner: "badguy", title: "Sorunlu" });
    const eve = await signUp(b, "eve");
    await b.req(`/api/a/${job.slug}/report`, jsonInit(eve, { reason: "spam" }));

    const list = (await (await b.req("/api/admin/reports", { headers: ADMIN })).json()) as AdminReportsResponse;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ jobSlug: job.slug, jobTitle: "Sorunlu", reportCount: 1, ownerId: "badguy" });

    expect((await b.req(`/api/admin/jobs/${job.slug}/hide`, { method: "POST", headers: ADMIN })).status).toBe(204);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");
    expect(
      ((await (await b.req("/api/admin/reports", { headers: ADMIN })).json()) as AdminReportsResponse).items,
    ).toEqual([]);

    expect((await b.req(`/api/admin/jobs/${job.slug}/restore`, { method: "POST", headers: ADMIN })).status).toBe(204);
    const restored = await b.c.jobStore.get(job.id);
    expect(restored?.visibility).toBe("public");
    expect(restored?.moderationStatus).toBe("passed");

    expect((await b.req(`/api/admin/jobs/${job.slug}/ban-owner`, { method: "POST", headers: ADMIN })).status).toBe(200);
    expect((await b.c.users.get("badguy"))?.bannedAt).not.toBeNull();
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");
    expect((await b.req("/api/admin/jobs/nope/hide", { method: "POST", headers: ADMIN })).status).toBe(404);
  });
});
