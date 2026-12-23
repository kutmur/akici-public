import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../../../src/server/adapters/log";
import { createApp } from "../../../src/server/http/app";
import { OG_DESCRIPTION } from "../../../src/server/http/og";
import { makeRig, type Booted, type Rig } from "../phase3/support";
import { boot5, jsonInit, SENTINEL, seed, signUp } from "./support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const INDEX = '<!doctype html><html><head><title>akici</title></head><body><div id="root"></div></body></html>';

function staticApp(b: Booted) {
  const dist = join(rig.sb.dir, "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "index.html"), INDEX);
  return createApp({
    getContainer: () => b.c,
    logger: createLogger({ sink: () => {} }),
    staticDir: dist,
    publicBaseUrl: "https://akici.example",
  });
}

describe("GET /a/:slug (Open Graph)", () => {
  it("injects escaped tags for a public item and never the prompt", async () => {
    const b = await boot5(rig);
    const job = await seed(b, { prompt: SENTINEL, title: `<script>alert("x")</script> & 'q'` });
    const html = await (await staticApp(b).request(`/a/${job.slug}`)).text();
    expect(html).toContain('<meta property="og:type" content="video.other">');
    expect(html).toContain(`<meta property="og:url" content="https://akici.example/a/${job.slug}">`);
    expect(html).toContain('<meta name="twitter:card" content="summary">');
    expect(html).toContain(OG_DESCRIPTION);
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;q&#39;");
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain(SENTINEL);
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html).not.toContain("noindex");
  });

  it("unlisted, private and pending items get the noindex shell with 200", async () => {
    const b = await boot5(rig);
    const app = staticApp(b);
    const slugs = [
      (await seed(b, { visibility: "unlisted" })).slug,
      (await seed(b, { visibility: "private" })).slug,
      (await seed(b, { moderation: "pending" })).slug,
    ];
    for (const slug of slugs) {
      const res = await app.request(`/a/${slug}`);
      expect(res.status, slug).toBe(200);
      const html = await res.text();
      expect(html, slug).toContain('<meta name="robots" content="noindex">');
      expect(html, slug).not.toContain("og:title");
    }
  });

  it("unknown, junk and deleted slugs get the noindex shell with 404", async () => {
    const b = await boot5(rig);
    const app = staticApp(b);
    const gone = await seed(b, {});
    expect(await b.c.jobStore.softDelete(gone.id, gone.ownerId as string)).toBe(true);
    for (const slug of ["zzzzzzzzzzzz", "junk", gone.slug]) {
      const res = await app.request(`/a/${slug}`);
      expect(res.status, slug).toBe(404);
      expect(res.headers.get("content-type")).toContain("text/html");
      const html = await res.text();
      expect(html, slug).toContain('<div id="root">');
      expect(html, slug).toContain('<meta name="robots" content="noindex">');
      expect(html, slug).not.toContain("og:title");
    }
  });

  it("other SPA paths are unchanged", async () => {
    const b = await boot5(rig);
    expect(await (await staticApp(b).request("/galeri")).text()).toBe(INDEX);
  });
});

describe("privacy: the prompt is in no public response", () => {
  it("a sentinel prompt never appears in gallery, a/:slug, legacy list, admin reports, OG html or artifacts", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    const r = await b.post({ prompt: `${SENTINEL} hakkinda anlat`, language: "tr" });
    expect(r.status).toBe(202);
    const id = r.json.job?.id as string;
    await b.finish(id);
    await b.c.orchestrator.drain();
    const row = await b.c.jobStore.get(id);
    expect(row?.visibility).toBe("public");
    const slug = row?.slug as string;
    const eve = await signUp(b, "eve");
    await b.req(`/api/a/${slug}/report`, jsonInit(eve, { reason: "spam", detail: "d" }));

    const app = staticApp(b);
    const ADMIN = { authorization: "Bearer fake:boss" };
    const bodies: Array<[string, string]> = [];
    for (const [path, headers] of [
      ["/api/gallery", { authorization: "" }],
      [`/api/gallery?q=${SENTINEL}`, { authorization: "" }],
      [`/api/a/${slug}`, { authorization: "" }],
      [`/api/a/${slug}`, {}],
      ["/api/anlatimlar", { authorization: "" }],
      ["/api/jobs/mine", {}],
      ["/api/admin/reports", ADMIN],
      [`/api/jobs/${id}/artifacts`, {}],
      [`/api/jobs/${id}/result`, {}],
    ] as const) {
      bodies.push([path, await (await b.req(path, { headers })).text()]);
    }
    bodies.push(["og", await (await app.request(`/a/${slug}`)).text()]);
    for (const [path, text] of bodies) {
      expect(text, path).not.toContain(SENTINEL);
      expect(text, path).not.toContain("hakkinda anlat");
    }

    expect(bodies[0]?.[1]).toContain(slug);
    expect(bodies.find(([p]) => p === "og")?.[1]).toContain("og:title");
  });
});
