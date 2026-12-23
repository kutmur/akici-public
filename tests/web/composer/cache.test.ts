import { describe, expect, it } from "vitest";
import { interpretCreate, playHref } from "../../../src/web/features/composer/cache";

describe("composer cache outcomes", () => {
  it("hit: no job, navigates to the cached slug", () => {
    expect(interpretCreate({ cacheMode: "hit", slug: "src-slug", cached: true })).toEqual({
      kind: "hit",
      slug: "src-slug",
    });
    expect(interpretCreate({ cacheMode: "hit" })).toEqual({ kind: "invalid" });
  });

  it("voice: the response slug is the SOURCE's, so the play link must use the new job's own slug", () => {
    const out = interpretCreate({ cacheMode: "voice", cached: true, slug: "src-slug", job: { id: "new-job" } });
    expect(out).toEqual({ kind: "job", job: { id: "new-job" }, slug: "src-slug" });

    expect(playHref("own-slug")).toBe("/a/own-slug");
    expect(playHref("own-slug")).not.toContain("src-slug");

    expect(playHref(null)).toBeNull();
    expect(playHref(undefined)).toBeNull();
    expect(playHref("../x")).toBeNull();
  });

  it("normal: a job without a slug", () => {
    expect(interpretCreate({ job: { id: "j" } })).toEqual({ kind: "job", job: { id: "j" }, slug: null });
    expect(interpretCreate({ job: { id: "j" }, slug: "bad/slug" })).toEqual({
      kind: "job",
      job: { id: "j" },
      slug: null,
    });
    expect(interpretCreate("nope")).toEqual({ kind: "invalid" });
  });
});
