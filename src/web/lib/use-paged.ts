import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { canLoadMore, initialPaged, pagedReducer, sentinelKey, type Page, type PagedModel } from "./paging";

export interface PagedState<T> {
  items: T[] | null;
  loading: boolean;
  error: boolean;
  hasMore: boolean;

  rearmKey: string;
  loadMore(): void;

  retry(): void;
  remove(pred: (item: T) => boolean): void;
  reload(): void;
}

export type PageLoader<T> = (params: { cursor: string | null; q: string }) => Promise<Page<T>>;

export function usePaged<T>(load: PageLoader<T>, q: string, key: (item: T) => string): PagedState<T> {
  const [model, dispatch] = useReducer(pagedReducer<T>, undefined, (): PagedModel<T> => initialPaged<T>());
  const [nonce, setNonce] = useState(0);
  const gen = useRef(0);
  const keyRef = useRef(key);
  keyRef.current = key;

  const fetchPage = useCallback(
    async (after: string | null) => {
      const id = ++gen.current;
      const fresh = after === null;
      dispatch({ type: "start", fresh });
      try {
        const page = await load({ cursor: after, q });
        if (id !== gen.current) return;
        dispatch({ type: "success", after, page, key: keyRef.current });
      } catch {
        if (id !== gen.current) return;
        dispatch({ type: "failure", fresh });
      }
    },
    [load, q],
  );

  useEffect(() => {
    void fetchPage(null);
    return () => {
      gen.current++;
    };
  }, [fetchPage, nonce]);

  const { items, cursor, loading, error } = model;
  const loadMore = useCallback(() => {
    if (!error && canLoadMore(cursor, loading)) void fetchPage(cursor);
  }, [cursor, loading, error, fetchPage]);
  const retry = useCallback(() => {
    if (!loading) void fetchPage(cursor);
  }, [cursor, loading, fetchPage]);
  const remove = useCallback((pred: (item: T) => boolean) => dispatch({ type: "remove", pred }), []);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return {
    items,
    loading,
    error,
    hasMore: cursor !== null,
    rearmKey: sentinelKey(items?.length ?? 0, cursor),
    loadMore,
    retry,
    remove,
    reload,
  };
}
