export function formatClock(t: number): string {
  const s = Math.max(0, t);
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

export function formatDate(ms: number): string {
  if (!ms) return "";
  return new Date(ms).toLocaleString("tr-TR", { dateStyle: "long", timeStyle: "short" });
}

export type Route =
  | { kind: "home" }
  | { kind: "export"; job: string | null; file: string | null; poster?: true }
  | { kind: "slug"; slug: string; poster?: true; autoplay?: true }
  | { kind: "player"; job: string | null; file: string | null; autoplay?: true };

export function parseRoute(search: string): Route {
  const p = new URLSearchParams(search);
  const job = p.get("job");
  const file = p.get("file");
  const slug = p.get("a");
  if (slug && /^[A-Za-z0-9_-]{1,80}$/.test(slug) && !p.has("export")) {
    if (p.get("poster") === "1") return { kind: "slug", slug, poster: true };
    return p.get("autoplay") === "1" ? { kind: "slug", slug, autoplay: true } : { kind: "slug", slug };
  }
  if (p.has("export")) return { kind: "export", job, file };
  if (p.get("poster") === "1" && (job !== null || file !== null)) return { kind: "export", job, file, poster: true };
  if (job !== null || file !== null) {
    return p.get("autoplay") === "1" ? { kind: "player", job, file, autoplay: true } : { kind: "player", job, file };
  }
  return { kind: "home" };
}
