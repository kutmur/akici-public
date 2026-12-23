import { Hono } from "hono";
import type { StoredJob } from "../../core/ports/job-store";
import { isPublicItem, escapeHtml } from "./og";
import type { AppEnv } from "./env";

export const SITEMAP_MAX_ITEMS = 1000;
export const SITEMAP_TTL_MS = 10 * 60 * 1000;
const PAGE = 50;

const STATIC_PATHS = ["/", "/galeri", "/gizlilik", "/kullanim-sartlari", "/kvkk"] as const;

const DISALLOWED = ["/api/", "/files/", "/scene-frame", "/admin", "/anlatimlarim"] as const;

export interface SeoDeps {
  baseUrl: string | undefined;
  listPublic: (opts: { cursor?: string; limit: number }) => Promise<{ items: StoredJob[]; nextCursor: string | null }>;
  now?: () => number;
  ttlMs?: number;
}

function isoOrUndefined(v: number): string | undefined {
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

export function renderRobots(baseUrl: string | undefined): string {
  const lines = ["User-agent: *", "Allow: /", ...DISALLOWED.map((p) => `Disallow: ${p}`)];
  const base = baseUrl?.replace(/\/+$/, "");
  if (base) lines.push("", `Sitemap: ${base}/sitemap.xml`);
  return lines.join("\n") + "\n";
}

export function renderSitemap(baseUrl: string, items: readonly Pick<StoredJob, "slug" | "updatedAt">[]): string {
  const base = baseUrl.replace(/\/+$/, "");
  const url = (loc: string, lastmod?: string): string =>
    `  <url><loc>${escapeHtml(base + loc)}</loc>${lastmod ? `<lastmod>${escapeHtml(lastmod)}</lastmod>` : ""}</url>`;
  const entries = [
    ...STATIC_PATHS.map((p) => url(p === "/" ? "/" : p)),
    ...items.map((i) => url(`/a/${i.slug}`, isoOrUndefined(i.updatedAt))),
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n");
}

export function createSeoRoutes(deps: SeoDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const now = deps.now ?? Date.now;
  const ttl = deps.ttlMs ?? SITEMAP_TTL_MS;
  let cached: { at: number; xml: string } | undefined;
  let building: Promise<string> | undefined;

  const collect = async (): Promise<StoredJob[]> => {
    const out: StoredJob[] = [];
    let cursor: string | undefined;
    while (out.length < SITEMAP_MAX_ITEMS) {
      const page = await deps.listPublic({ cursor, limit: Math.min(PAGE, SITEMAP_MAX_ITEMS - out.length) });
      out.push(...page.items.filter((j) => isPublicItem(j) && j.slug));
      if (!page.nextCursor || page.items.length === 0) break;
      cursor = page.nextCursor;
    }
    return out.slice(0, SITEMAP_MAX_ITEMS);
  };

  app.get("/robots.txt", (c) =>
    c.body(renderRobots(deps.baseUrl), 200, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=3600",
    }),
  );

  app.get("/sitemap.xml", async (c) => {
    const base = deps.baseUrl;
    if (!base) return c.body("Not found.\n", 404, { "content-type": "text/plain; charset=utf-8" });
    let xml = cached && now() - cached.at < ttl ? cached.xml : undefined;
    if (xml === undefined) {
      building ??= collect()
        .then((items) => {
          const xml = renderSitemap(base, items);
          cached = { at: now(), xml };
          return xml;
        })
        .finally(() => {
          building = undefined;
        });
      try {
        xml = await building;
      } catch (e) {
        if (!cached) throw e;
        xml = cached.xml;
      }
    }
    return c.body(xml, 200, {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": "public, max-age=600",
    });
  });

  return app;
}
