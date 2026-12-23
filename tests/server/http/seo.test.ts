import { describe, expect, it } from "vitest";
import { nullLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import type { StoredJob } from "../../../src/core/ports/job-store";
import { createApp } from "../../../src/server/http/app";
import { renderOg } from "../../../src/server/http/og";
import {
  createSeoRoutes,
  renderRobots,
  renderSitemap,
  SITEMAP_MAX_ITEMS,
  SITEMAP_TTL_MS,
} from "../../../src/server/http/seo";
import { stubAuth } from "../../support/stub-auth";

const BASE = "https://akici.example";

function item(i: number, slug = `slug-${i}`): StoredJob {
  return {
    slug,
    updatedAt: Date.UTC(2026, 0, 1) + i * 1000,
    visibility: "public",
    moderationStatus: "passed",
    status: "ready",
    deletedAt: null,
  } as unknown as StoredJob;
}

describe("robots.txt", () => {
  it("allows the site, disallows private paths and points at the sitemap", () => {
    const txt = renderRobots(BASE + "/");
    for (const line of [
      "User-agent: *",
      "Allow: /",
      "Disallow: /api/",
      "Disallow: /files/",
      "Disallow: /scene-frame",
      "Disallow: /admin",
      "Disallow: /anlatimlarim",
      `Sitemap: ${BASE}/sitemap.xml`,
    ]) {
      expect(txt.split("\n")).toContain(line);
    }
  });

  it("omits the Sitemap line without a base url", () => {
    expect(renderRobots(undefined)).not.toContain("Sitemap");
  });

  it("is served as text by the app", async () => {
    const c = { dbHealthy: async () => true, ...stubAuth({ signedIn: false }) } as unknown as Container;
    const app = createApp({ getContainer: () => c, logger: nullLogger, publicBaseUrl: BASE });
    const res = await app.request("/robots.txt");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(await res.text()).toContain("Disallow: /api/");
  });
});

describe("sitemap.xml", () => {
  it("lists the static pages and escapes item urls", () => {
    const xml = renderSitemap(BASE, [item(1, "a&b")]);
    for (const p of ["/", "/galeri", "/gizlilik", "/kullanim-sartlari", "/kvkk"]) {
      expect(xml).toContain(`<loc>${BASE}${p}</loc>`);
    }
    expect(xml).toContain(`<loc>${BASE}/a/a&amp;b</loc>`);
    expect(xml).toContain("<lastmod>2026-01-01T00:00:01.000Z</lastmod>");
  });

  it("caps at 1000 items by paging and caches for ten minutes", async () => {
    let calls = 0;
    let now = 1_000;
    const all = Array.from({ length: 1200 }, (_, i) => item(i));
    const app = createSeoRoutes({
      baseUrl: BASE,
      now: () => now,
      listPublic: async ({ cursor, limit }) => {
        calls++;
        const start = cursor ? Number(cursor) : 0;
        const items = all.slice(start, start + limit);
        return { items, nextCursor: start + limit < all.length ? String(start + limit) : null };
      },
    });
    const first = await app.request("/sitemap.xml");
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("application/xml");
    const xml = await first.text();
    expect(xml.match(/<loc>[^<]*\/a\//g)).toHaveLength(SITEMAP_MAX_ITEMS);
    const used = calls;
    await app.request("/sitemap.xml");
    expect(calls).toBe(used);
    now += 10 * 60 * 1000 + 1;
    await app.request("/sitemap.xml");
    expect(calls).toBeGreaterThan(used);
  });

  it("shares one in-flight build between concurrent requests", async () => {
    let calls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const app = createSeoRoutes({
      baseUrl: BASE,
      listPublic: async () => {
        calls++;
        await gate;
        return { items: [item(1)], nextCursor: null };
      },
    });
    const pending = Promise.all(Array.from({ length: 8 }, () => app.request("/sitemap.xml")));
    await new Promise((r) => setTimeout(r, 20));
    release();
    const responses = await pending;
    expect(calls).toBe(1);
    expect(responses.every((r) => r.status === 200)).toBe(true);
  });

  it("serves the last good sitemap when a rebuild fails, and 500 only if it never built", async () => {
    let now = 1_000;
    let fail = false;
    const app = createSeoRoutes({
      baseUrl: BASE,
      now: () => now,
      listPublic: async () => {
        if (fail) throw new Error("db down");
        return { items: [item(1)], nextCursor: null };
      },
    });
    const good = await (await app.request("/sitemap.xml")).text();
    fail = true;
    now += SITEMAP_TTL_MS + 1;
    const stale = await app.request("/sitemap.xml");
    expect(stale.status).toBe(200);
    expect(await stale.text()).toBe(good);

    const never = createSeoRoutes({
      baseUrl: BASE,
      listPublic: async () => {
        throw new Error("db down");
      },
    });
    expect((await never.request("/sitemap.xml")).status).toBe(500);
  });

  it("skips items that are not public", async () => {
    const hidden = { ...item(2, "hidden"), visibility: "private" } as unknown as StoredJob;
    const app = createSeoRoutes({
      baseUrl: BASE,
      listPublic: async () => ({ items: [item(1), hidden], nextCursor: null }),
    });
    const xml = await (await app.request("/sitemap.xml")).text();
    expect(xml).toContain("/a/slug-1");
    expect(xml).not.toContain("/a/hidden");
  });

  it("is a 404 without a base url", async () => {
    const app = createSeoRoutes({ baseUrl: undefined, listPublic: async () => ({ items: [], nextCursor: null }) });
    expect((await app.request("/sitemap.xml")).status).toBe(404);
  });
});

describe("og tags", () => {
  const tpl = "<html><head><title>x</title></head><body></body></html>";

  it("adds site name and locale, and the image only when configured", () => {
    const without = renderOg(tpl, { slug: "s", title: "T" }, BASE);
    expect(without).toContain('<meta property="og:site_name" content="akıcı">');
    expect(without).toContain('<meta property="og:locale" content="tr_TR">');
    expect(without).not.toContain("og:image");
    const withImage = renderOg(tpl, { slug: "s", title: "T" }, BASE, "https://cdn.example/og.png");
    expect(withImage).toContain('<meta property="og:image" content="https://cdn.example/og.png">');
  });
});

describe("public config over the app", () => {
  it("returns sentry and analytics from the app configuration", async () => {
    const auth = { ...stubAuth({ signedIn: false }) };
    const c = { dbHealthy: async () => true, abuse: {}, ...auth } as unknown as Container;
    const publicConfig = {
      sentry: { dsn: "https://pub@o1.ingest.sentry.io/5", environment: "production", release: "r1" },
      analytics: true,
    };
    const app = createApp({ getContainer: () => c, logger: nullLogger, publicBaseUrl: BASE, publicConfig });
    const body = (await (await app.request("/api/config")).json()) as Record<string, unknown>;
    expect(body.sentry).toEqual(publicConfig.sentry);
    expect(body.analytics).toBe(true);
    const plain = createApp({ getContainer: () => c, logger: nullLogger, publicBaseUrl: BASE });
    const base = (await (await plain.request("/api/config")).json()) as Record<string, unknown>;
    expect(base.sentry).toBeNull();
    expect(base.analytics).toBe(false);
  });
});
