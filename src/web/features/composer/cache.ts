import type { CreateJobResponse } from "../../../shared/contracts";

const SLUG = /^[A-Za-z0-9_-]{1,80}$/;

export type CreateOutcome =
  { kind: "hit"; slug: string } | { kind: "job"; job: unknown; slug: string | null } | { kind: "invalid" };

export function interpretCreate(json: unknown): CreateOutcome {
  if (typeof json !== "object" || json === null) return { kind: "invalid" };
  const r = json as Partial<CreateJobResponse>;
  const slug = typeof r.slug === "string" && SLUG.test(r.slug) ? r.slug : null;
  if (r.cacheMode === "hit" && slug) return { kind: "hit", slug };
  if (r.job === undefined || r.job === null) return { kind: "invalid" };
  return { kind: "job", job: r.job, slug };
}

export function safeSlug(slug: string | null | undefined): string | null {
  return slug && SLUG.test(slug) ? slug : null;
}

export function playHref(slug: string | null | undefined): string | null {
  const ok = safeSlug(slug);
  return ok ? `/a/${ok}` : null;
}

export const SLUG_RETRY_MS: readonly number[] = [0, 400, 1000, 2000, 4000];
