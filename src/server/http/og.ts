import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { StoredJob } from "../../core/ports/job-store";

export const OG_DESCRIPTION = "ak\u0131c\u0131 ile haz\u0131rlanm\u0131\u015f bir anlat\u0131m";

const NOINDEX = '<meta name="robots" content="noindex">';

export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function isPublicItem(job: StoredJob): boolean {
  return (
    job.visibility === "public" && job.moderationStatus === "passed" && job.status === "ready" && job.deletedAt === null
  );
}

function injectHead(html: string, tags: string): string {
  const i = html.search(/<\/head>/i);
  return i === -1 ? tags + html : html.slice(0, i) + tags + "\n" + html.slice(i);
}

export function renderNoindex(template: string): string {
  return injectHead(template, NOINDEX);
}

export const SITE_NAME = "ak\u0131c\u0131";

export function renderOg(
  template: string,
  job: Pick<StoredJob, "slug" | "title">,
  baseUrl: string | undefined,
  imageUrl?: string,
): string {
  const title = escapeHtml(job.title && job.title.trim() !== "" ? job.title : "ak\u0131c\u0131");
  const desc = escapeHtml(OG_DESCRIPTION);
  const url = baseUrl ? `${baseUrl.replace(/\/+$/, "")}/a/${job.slug}` : undefined;
  const tags = [
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${desc}">`,
    '<meta property="og:type" content="video.other">',
    `<meta property="og:site_name" content="${escapeHtml(SITE_NAME)}">`,
    '<meta property="og:locale" content="tr_TR">',
    ...(imageUrl ? [`<meta property="og:image" content="${escapeHtml(imageUrl)}">`] : []),
    ...(url ? [`<meta property="og:url" content="${escapeHtml(url)}">`] : []),
    '<meta name="twitter:card" content="summary">',
    `<meta name="twitter:title" content="${title}">`,
    `<meta name="twitter:description" content="${desc}">`,
    `<title>${title}</title>`,
  ].join("\n");

  const stripped = template.replace(/<title>[\s\S]*?<\/title>/i, "");
  return injectHead(stripped, tags);
}

export function createIndexLoader(staticDir: string): () => Promise<string | undefined> {
  let cached: Promise<string | undefined> | undefined;
  return () => {
    if (!cached) {
      cached = readFile(join(staticDir, "index.html"), "utf8").catch(() => {
        cached = undefined;
        return undefined;
      });
    }
    return cached;
  };
}
