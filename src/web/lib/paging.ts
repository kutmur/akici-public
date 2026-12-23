export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export function mergePage<T>(prev: readonly T[], next: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set(prev.map(key));
  const out = [...prev];
  for (const item of next) {
    const k = key(item);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(item);
    }
  }
  return out;
}

export function pagedUrl(base: string, params: { cursor?: string | null; q?: string }): string {
  const sp = new URLSearchParams();
  const q = params.q?.trim();
  if (q) sp.set("q", q);
  if (params.cursor) sp.set("cursor", params.cursor);
  const s = sp.toString();
  return s ? `${base}?${s}` : base;
}

export function canLoadMore(nextCursor: string | null, loading: boolean): boolean {
  return nextCursor !== null && !loading;
}

export function isoToMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export interface PagedModel<T> {
  items: T[] | null;
  cursor: string | null;
  loading: boolean;
  error: boolean;
}

export type PagedAction<T> =
  | { type: "start"; fresh: boolean }
  | { type: "success"; after: string | null; page: Page<T>; key: (item: T) => string }
  | { type: "failure"; fresh: boolean }
  | { type: "remove"; pred: (item: T) => boolean };

export function initialPaged<T>(): PagedModel<T> {
  return { items: null, cursor: null, loading: true, error: false };
}

export function pagedReducer<T>(s: PagedModel<T>, a: PagedAction<T>): PagedModel<T> {
  switch (a.type) {
    case "start":
      return { ...s, cursor: a.fresh ? null : s.cursor, loading: true, error: false };
    case "success":
      return {
        items: a.after && s.items ? mergePage(s.items, a.page.items, a.key) : a.page.items,
        cursor: a.page.nextCursor,
        loading: false,
        error: false,
      };
    case "failure":
      return { items: s.items ?? [], cursor: a.fresh ? null : s.cursor, loading: false, error: true };
    case "remove":
      return s.items ? { ...s, items: s.items.filter((i) => !a.pred(i)) } : s;
  }
}

export function sentinelKey(itemCount: number, cursor: string | null): string {
  return `${itemCount}:${cursor ?? ""}`;
}
