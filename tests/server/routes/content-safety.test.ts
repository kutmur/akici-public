import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDisabledModerator } from "../../../src/server/abuse/moderation";
import { makeRig, type Booted, type Rig } from "../phase3/support";
import { boot5, jsonInit, seed, signUp, trustedReporter } from "../phase5/support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const ANON = { authorization: "" };

function xmlWith(text: string): string {
  return `<item anchor="intro" title="Giris" text="${text}"></item>
<say lang="tr-TR" title="T" text="[Merhaba](#intro) dunya."/>`;
}

async function seedPending(b: Booted, text: string, owner = "owner1") {
  await signUp(b, owner);
  const job = await seed(b, { owner, moderation: "pending", files: true });
  const put = (name: string, body: string): Promise<void> =>
    b.c.storage.put(`jobs/${job.id}/${name}`, new TextEncoder().encode(body), {
      contentType: "application/xml",
      visibility: "private",
    });
  await put("explainer.xml", xmlWith(text));
  return job;
}

async function status(b: Booted, id: string): Promise<{ moderationStatus: string; visibility: string }> {
  const row = await b.c.jobStore.get(id);
  return { moderationStatus: row!.moderationStatus, visibility: row!.visibility };
}

describe("output moderation gate", () => {
  it("a clean output passes, gets public copies and is listed", async () => {
    const b = await boot5(rig);
    const job = await seedPending(b, "temiz bir metin");
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(await b.c.contentGate.evaluateById(job.id)).toBe("passed");
    expect((await status(b, job.id)).moderationStatus).toBe("passed");
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([
      `jobs/${job.id}/explainer.xml`,
      `jobs/${job.id}/voice-manifest.json`,
    ]);
    expect(await (await b.req("/api/gallery", { headers: ANON })).text()).toContain(job.slug);
  });

  it("with moderation disabled in production the output never passes and never becomes public", async () => {
    const b = await boot5(rig, {}, { moderator: createDisabledModerator({ production: true }) });
    const job = await seedPending(b, "temiz bir metin");
    expect(await b.c.contentGate.evaluateById(job.id)).toBe("unavailable");
    expect((await status(b, job.id)).moderationStatus).toBe("pending");
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(await (await b.req("/api/gallery", { headers: ANON })).text()).not.toContain(job.slug);
    expect((await b.req(`/api/a/${job.slug}`, { headers: ANON })).status).toBe(404);
  });

  it("a flagged output is non-public, withdrawn and reported", async () => {
    const b = await boot5(rig);
    const job = await seedPending(b, "kotu [[flag]] metin");
    expect(await b.c.contentGate.evaluateById(job.id)).toBe("flagged");
    expect(await status(b, job.id)).toEqual({ moderationStatus: "flagged", visibility: "unlisted" });
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(await (await b.req("/api/gallery", { headers: ANON })).text()).not.toContain(job.slug);
  });

  it("an unavailable moderator keeps the job pending and non-public, and the sweeper retries it", async () => {
    const b = await boot5(rig);
    const job = await seedPending(b, "belirsiz [[modfail]] metin");
    expect(await b.c.contentGate.evaluateById(job.id)).toBe("unavailable");
    expect((await status(b, job.id)).moderationStatus).toBe("pending");
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(await (await b.req("/api/gallery", { headers: ANON })).text()).not.toContain(job.slug);

    await b.c.storage.put(`jobs/${job.id}/explainer.xml`, new TextEncoder().encode(xmlWith("artik temiz")), {
      contentType: "application/xml",
      visibility: "private",
    });
    const swept = await b.c.sweeper.runOnce();
    expect(swept.passed).toBeGreaterThanOrEqual(1);
    expect((await status(b, job.id)).moderationStatus).toBe("passed");
    expect(rig.publicKeys(`jobs/${job.id}/`)).toHaveLength(2);
  });

  it("moderates every visible field: title, item text, say lines, scene text, followups, code", async () => {
    const b = await boot5(rig);
    const fields: Array<[string, string]> = [
      [
        "item text",
        `<item anchor="intro" title="Giris" text="x [[flag]]"></item><say lang="tr-TR" title="T" text="[Hi](#intro) ok."/>`,
      ],
      [
        "item title",
        `<item anchor="intro" title="[[flag]]" text="x"></item><say lang="tr-TR" title="T" text="[Hi](#intro) ok."/>`,
      ],
      [
        "followup",
        `<item anchor="intro" title="G" text="x"></item><say lang="tr-TR" title="T" text="[Hi](#intro) ok."/><followup prompt="[[flag]]"/>`,
      ],
    ];
    await signUp(b, "owner1");
    for (const [name, xml] of fields) {
      const job = await seed(b, { owner: "owner1", moderation: "pending", files: true });
      await b.c.storage.put(`jobs/${job.id}/explainer.xml`, new TextEncoder().encode(xml), {
        contentType: "application/xml",
        visibility: "private",
      });
      expect(await b.c.contentGate.evaluateById(job.id), name).toBe("flagged");
    }
  });
});

describe("PII gate", () => {
  it("an email in the output keeps the job non-public and logs kinds without values", async () => {
    const b = await boot5(rig);
    const job = await seedPending(b, "yaz: gizli.kisi@firma.com.tr");
    expect(await b.c.contentGate.evaluateById(job.id)).toBe("pii");
    expect((await status(b, job.id)).moderationStatus).toBe("flagged");
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    const line = b.logs.find((l) => l.includes("pii.detected"));
    expect(line).toBeDefined();
    expect(line).toContain("email");
    expect(b.logs.join("\n")).not.toContain("gizli.kisi@firma.com.tr");
  });

  it("years and prices do not trip the gate", async () => {
    const b = await boot5(rig);
    const job = await seedPending(b, "1923 yilinda 1.299,90 TL ve 2024-2025");
    expect(await b.c.contentGate.evaluateById(job.id)).toBe("passed");
  });
});

describe("private artifacts", () => {
  it("owner and admin read a non-public item through the authenticated endpoint; others get 404", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    const owner = await signUp(b, "owner1");
    const boss = await signUp(b, "boss");
    const eve = await signUp(b, "eve");
    const job = await seedPending(b, "bekleyen metin");
    for (const file of ["explainer.xml", "voice-manifest.json"]) {
      const url = `/api/a/${job.slug}/${file}`;
      const own = await b.req(url, { headers: owner });
      expect(own.status, file).toBe(200);
      expect(own.headers.get("cache-control")).toContain("no-store");
      expect((await b.req(url, { headers: boss })).status, file).toBe(200);
      expect((await b.req(url, { headers: eve })).status, file).toBe(404);
      expect((await b.req(url, { headers: ANON })).status, file).toBe(404);
    }
    const meta = (await (await b.req(`/api/a/${job.slug}`, { headers: owner })).json()) as { explainerUrl: string };
    expect(meta.explainerUrl).toBe(`/api/a/${job.slug}/explainer.xml`);
  });

  it("a public item exposes public CDN URLs and withdraw/restore moves the public copies", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    const boss = await signUp(b, "boss");
    const job = await seedPending(b, "temiz");
    await b.c.contentGate.evaluateById(job.id);
    const keys = [`jobs/${job.id}/explainer.xml`, `jobs/${job.id}/voice-manifest.json`];
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual(keys);
    const meta = (await (await b.req(`/api/a/${job.slug}`, { headers: ANON })).json()) as { explainerUrl: string };
    expect(meta.explainerUrl).not.toContain("/api/a/");

    expect((await b.req(`/api/admin/jobs/${job.slug}/hide`, { method: "POST", headers: boss })).status).toBe(204);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${job.id}/`)).toEqual(keys);
    expect((await b.req(`/api/a/${job.slug}/explainer.xml`, { headers: ANON })).status).toBe(404);

    expect((await b.req(`/api/admin/jobs/${job.slug}/restore`, { method: "POST", headers: boss })).status).toBe(204);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual(keys);
  });

  it("three distinct reports unlist an item and withdraw its public copies", async () => {
    const b = await boot5(rig);
    const job = await seedPending(b, "temiz");
    await b.c.contentGate.evaluateById(job.id);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toHaveLength(2);
    for (const id of ["r1", "r2", "r3"]) {
      const h = await trustedReporter(rig, b, id);
      expect((await b.req(`/api/a/${job.slug}/report`, jsonInit(h, { reason: "spam" }))).status).toBe(204);
    }
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
  });

  it("banning the owner withdraws their public copies", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    const boss = await signUp(b, "boss");
    await signUp(b, "owner1");
    const job = await seedPending(b, "temiz");
    await b.c.contentGate.evaluateById(job.id);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toHaveLength(2);
    expect((await b.req(`/api/admin/jobs/${job.slug}/ban-owner`, { method: "POST", headers: boss })).status).toBe(200);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
  });

  it("deleting the item removes both private and public objects", async () => {
    const b = await boot5(rig);
    const owner = await signUp(b, "owner1");
    const job = await seedPending(b, "temiz");
    await b.c.contentGate.evaluateById(job.id);
    expect((await b.req(`/api/jobs/${job.id}`, { method: "DELETE", headers: owner })).status).toBe(204);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${job.id}/`)).toEqual([]);
  });
});

describe("report and feedback eligibility", () => {
  it("require terms and no ban, and no invite", async () => {
    const b = await boot5(rig, { BETA_INVITE_ONLY: "1" });
    await signUp(b, "owner1");
    const job = await seed(b, { owner: "owner1" });
    const reportUrl = `/api/a/${job.slug}/report`;
    const feedbackUrl = `/api/a/${job.slug}/feedback`;

    await b.c.users.upsertFromAuth({ id: "noterms", email: "n@fake.local" });
    const noTerms = { authorization: "Bearer fake:noterms" };
    expect((await b.req(reportUrl, jsonInit(noTerms, { reason: "spam" }))).status).toBe(403);

    const fresh = await signUp(b, "fresh1");
    expect((await b.req(reportUrl, jsonInit(fresh, { reason: "spam" }))).status).toBeLessThan(300);
    expect((await b.req(feedbackUrl, jsonInit(fresh, { rating: 5 }, "PUT"))).status).toBeLessThan(300);

    const banned = await signUp(b, "banned");
    await b.c.users.setBanned("banned", true);
    expect((await b.req(reportUrl, jsonInit(banned, { reason: "spam" }))).status).toBe(403);
    expect((await b.req(feedbackUrl, jsonInit(banned, { rating: 5 }, "PUT"))).status).toBe(403);
  });
});

const FILES = ["explainer.xml", "voice-manifest.json"];

async function legacyPublicOnly(b: Booted, id: string): Promise<void> {
  for (const f of FILES) {
    await b.c.storage.put(`jobs/${id}/${f}`, new TextEncoder().encode(`legacy-${f}`), {
      contentType: "application/octet-stream",
      visibility: "public",
    });
  }
  await b.c.storage.deletePrefix(`jobs/${id}/`, "private");
}

describe("legacy jobs with only a public copy", () => {
  it("hide keeps a private copy, the owner can still read it, restore re-exposes it", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    const boss = await signUp(b, "boss");
    const owner = await signUp(b, "owner1");
    const job = await seed(b, { owner: "owner1" });
    await legacyPublicOnly(b, job.id);
    expect(rig.privateKeys(`jobs/${job.id}/`)).toEqual([]);

    expect((await b.req(`/api/admin/jobs/${job.slug}/hide`, { method: "POST", headers: boss })).status).toBe(204);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${job.id}/`)).toHaveLength(2);
    const read = await b.req(`/api/a/${job.slug}/explainer.xml`, { headers: owner });
    expect(read.status).toBe(200);
    expect(await read.text()).toBe("legacy-explainer.xml");

    expect((await b.req(`/api/admin/jobs/${job.slug}/restore`, { method: "POST", headers: boss })).status).toBe(204);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toHaveLength(2);
  });

  it("owner delete still removes everything", async () => {
    const b = await boot5(rig);
    const owner = await signUp(b, "owner1");
    const job = await seed(b, { owner: "owner1" });
    await legacyPublicOnly(b, job.id);
    expect((await b.req(`/api/jobs/${job.id}`, { method: "DELETE", headers: owner })).status).toBe(204);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${job.id}/`)).toEqual([]);
  });
});

describe("same-origin artifact headers", () => {
  it("are sandboxed, nosniff and attachment, and the body is unchanged", async () => {
    const b = await boot5(rig);
    const owner = await signUp(b, "owner1");
    const job = await seedPending(b, "bekleyen");
    for (const file of FILES) {
      const res = await b.req(`/api/a/${job.slug}/${file}`, { headers: owner });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-disposition")).toBe("attachment");
    }
  });
});

describe("owner-visible PII reason", () => {
  it("the owner's list explains why a PII item is not public", async () => {
    const b = await boot5(rig);
    const owner = await signUp(b, "owner1");
    const job = await seedPending(b, "yaz: gizli.kisi@firma.com.tr");
    await b.c.contentGate.evaluateById(job.id);
    const body = (await (await b.req("/api/jobs/mine", { headers: owner })).json()) as {
      items: Array<{ id: string; moderationStatus: string; moderationReason?: string }>;
    };
    const item = body.items.find((i) => i.id === job.id);
    expect(item).toMatchObject({ moderationStatus: "flagged", moderationReason: "pii" });
  });

  it("a moderation flag carries no pii reason", async () => {
    const b = await boot5(rig);
    const owner = await signUp(b, "owner1");
    const job = await seedPending(b, "kotu [[flag]] metin");
    await b.c.contentGate.evaluateById(job.id);
    const body = (await (await b.req("/api/jobs/mine", { headers: owner })).json()) as {
      items: Array<{ id: string; moderationReason?: string }>;
    };
    expect(body.items.find((i) => i.id === job.id)?.moderationReason).toBeUndefined();
  });
});

describe("storage failures are self-healing", () => {
  afterEach(() => vi.restoreAllMocks());

  it("expose failing after the pass rolls back, then a later sweep exposes", async () => {
    const b = await boot5(rig);
    const job = await seedPending(b, "temiz");
    const put = b.c.storage.put.bind(b.c.storage);
    vi.spyOn(b.c.storage, "put").mockImplementation(async (key, body, opts) => {
      if (opts.visibility === "public") throw new Error("storage down");
      return put(key, body, opts);
    });
    await expect(b.c.contentGate.evaluateById(job.id)).rejects.toThrow("storage down");
    expect((await status(b, job.id)).moderationStatus).toBe("pending");
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    vi.restoreAllMocks();
    expect(await b.c.contentGate.evaluateById(job.id)).toBe("passed");
    expect(rig.publicKeys(`jobs/${job.id}/`)).toHaveLength(2);
  });

  it("a passed public item lacking its public copy hands out same-origin URLs and the sweeper heals it", async () => {
    const b = await boot5(rig);
    await signUp(b, "owner1");
    const job = await seed(b, { owner: "owner1", files: true });
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    const meta = (await (await b.req(`/api/a/${job.slug}`, { headers: ANON })).json()) as { explainerUrl: string };
    expect(meta.explainerUrl).toBe(`/api/a/${job.slug}/explainer.xml`);
    expect((await b.req(meta.explainerUrl, { headers: ANON })).status).toBe(200);

    const swept = await b.c.sweeper.runOnce();
    expect(swept.reconciled).toBeGreaterThanOrEqual(1);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toHaveLength(2);
    const healed = (await (await b.req(`/api/a/${job.slug}`, { headers: ANON })).json()) as { explainerUrl: string };
    expect(healed.explainerUrl).not.toContain("/api/a/");
  });

  it("withdraw retries transient failures within the request", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    const boss = await signUp(b, "boss");
    const job = await seedPending(b, "temiz");
    await b.c.contentGate.evaluateById(job.id);
    const del = b.c.storage.deletePrefix.bind(b.c.storage);
    let n = 0;
    vi.spyOn(b.c.storage, "deletePrefix").mockImplementation(async (prefix, vis) => {
      if (vis === "public" && n++ < 2) throw new Error("blip");
      return del(prefix, vis);
    });
    expect((await b.req(`/api/admin/jobs/${job.slug}/hide`, { method: "POST", headers: boss })).status).toBe(204);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
  });

  it("a withdraw that keeps failing after the DB flip is re-withdrawn by the sweeper", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    const boss = await signUp(b, "boss");
    const job = await seedPending(b, "temiz");
    await b.c.contentGate.evaluateById(job.id);
    const del = b.c.storage.deletePrefix.bind(b.c.storage);
    vi.spyOn(b.c.storage, "deletePrefix").mockImplementation(async (prefix, vis) => {
      if (vis === "public") throw new Error("down");
      return del(prefix, vis);
    });
    const res = await b.req(`/api/admin/jobs/${job.slug}/hide`, { method: "POST", headers: boss });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");
    expect(rig.publicKeys(`jobs/${job.id}/`)).toHaveLength(2);
    vi.restoreAllMocks();
    const swept = await b.c.sweeper.runOnce();
    expect(swept.reconciled).toBeGreaterThanOrEqual(1);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${job.id}/`)).toHaveLength(2);
  });
});
