import { useEffect, useState } from "react";

const NAV_EVENT = "akici:navigate";

export function navigate(path: string): void {
  if (location.pathname + location.search === path) return;
  history.pushState({}, "", path);
  window.scrollTo(0, 0);
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function usePath(): string {
  const [path, setPath] = useState(() => location.pathname);
  useEffect(() => {
    const sync = () => setPath(location.pathname);
    window.addEventListener("popstate", sync);
    window.addEventListener(NAV_EVENT, sync);
    sync();
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener(NAV_EVENT, sync);
    };
  }, []);
  return path;
}

export type LegalPageId = "gizlilik" | "kullanim-sartlari" | "kvkk";

export type AppRoute =
  | { kind: "home" }
  | { kind: "gallery" }
  | { kind: "mine" }
  | { kind: "admin" }
  | { kind: "explainer"; slug: string }
  | { kind: "legal"; page: LegalPageId };

const LEGAL_PATHS: Record<string, LegalPageId> = {
  "/gizlilik": "gizlilik",
  "/kullanim-sartlari": "kullanim-sartlari",
  "/kvkk": "kvkk",
};

const SLUG = /^[A-Za-z0-9_-]{1,80}$/;

export function matchPath(pathname: string): AppRoute {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (p === "/galeri") return { kind: "gallery" };
  if (p === "/anlatimlarim") return { kind: "mine" };
  if (p === "/admin") return { kind: "admin" };
  const legal = LEGAL_PATHS[p];
  if (legal) return { kind: "legal", page: legal };
  const m = /^\/a\/([^/]+)$/.exec(p);
  if (m) {
    let slug = m[1] ?? "";
    try {
      slug = decodeURIComponent(slug);
    } catch {}
    if (SLUG.test(slug)) return { kind: "explainer", slug };
  }
  return { kind: "home" };
}
