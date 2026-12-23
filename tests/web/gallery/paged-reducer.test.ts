import { describe, expect, it } from "vitest";
import { initialPaged, pagedReducer, sentinelKey, type PagedModel } from "../../../src/web/lib/paging";

interface Row {
  id: string;
}
const key = (r: Row) => r.id;
const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }));

describe("pagedReducer", () => {
  it("a page of only duplicates still advances the cursor and changes the sentinel key", () => {
    const first = pagedReducer<Row>(initialPaged<Row>(), {
      type: "success",
      after: null,
      page: { items: rows("a", "b"), nextCursor: "c1" },
      key,
    });
    const before = sentinelKey(first.items?.length ?? 0, first.cursor);
    const loading = pagedReducer(first, { type: "start", fresh: false });
    const second = pagedReducer(loading, {
      type: "success",
      after: "c1",
      page: { items: rows("a", "b"), nextCursor: "c2" },
      key,
    });
    expect(second.items).toHaveLength(2);
    expect(second.cursor).toBe("c2");
    expect(second.loading).toBe(false);
    expect(sentinelKey(second.items?.length ?? 0, second.cursor)).not.toBe(before);
  });

  it("a load error keeps the cursor and the items so a retry can ask for the same page", () => {
    const s: PagedModel<Row> = { items: rows("a"), cursor: "c1", loading: false, error: false };
    const loading = pagedReducer(s, { type: "start", fresh: false });
    const failed = pagedReducer(loading, { type: "failure", fresh: false });
    expect(failed).toEqual({ items: rows("a"), cursor: "c1", loading: false, error: true });
    const retry = pagedReducer(failed, { type: "start", fresh: false });
    expect(retry.error).toBe(false);
    expect(retry.cursor).toBe("c1");
    expect(retry.loading).toBe(true);
  });

  it("a failed first page ends with an empty list, no cursor and the error flag", () => {
    const failed = pagedReducer(pagedReducer(initialPaged<Row>(), { type: "start", fresh: true }), {
      type: "failure",
      fresh: true,
    });
    expect(failed).toEqual({ items: [], cursor: null, loading: false, error: true });
  });

  it("a fresh load drops the cursor of the previous query", () => {
    const s: PagedModel<Row> = { items: rows("a"), cursor: "old", loading: false, error: false };
    expect(pagedReducer(s, { type: "start", fresh: true }).cursor).toBeNull();
  });

  it("removes items", () => {
    const s: PagedModel<Row> = { items: rows("a", "b"), cursor: null, loading: false, error: false };
    expect(pagedReducer(s, { type: "remove", pred: (r) => r.id === "a" }).items).toEqual(rows("b"));
  });
});
