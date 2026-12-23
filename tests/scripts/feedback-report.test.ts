import { describe, expect, it } from "vitest";
import type { FeedbackReportRow } from "../../src/core/ports/feedback";
import { renderFeedbackReport, resolveSince, truncateComment, truncateTitle } from "../../scripts/feedback/report";

const GENERATED = new Date("2026-12-10T12:00:00.000Z");

function row(over: Partial<FeedbackReportRow> = {}): FeedbackReportRow {
  return {
    jobId: "job-1",
    slug: "slug-1",
    title: "Title",
    rating: 8,
    tags: [],
    comment: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    promptVersion: "v1",
    llmModel: "gemini",
    voice: "deniz",
    usedFallback: false,
    quotaKind: "system",
    raterIsOwner: false,
    ...over,
  };
}

function section(md: string, heading: string): string {
  const start = md.indexOf(heading);
  expect(start).toBeGreaterThanOrEqual(0);
  const next = md.indexOf("\n#", start + heading.length);
  return md.slice(start, next === -1 ? undefined : next);
}

describe("renderFeedbackReport", () => {
  it("renders an empty report", () => {
    const md = renderFeedbackReport([], { generatedAt: GENERATED });
    expect(md).toContain("No feedback yet");
    expect(md).toContain("all time up to 2026-12-10");
    expect(md).not.toContain("Breakdowns");
  });

  it("renders header stats and NPS split", () => {
    const rows = [0, 6, 7, 8, 9, 10].map((rating, i) => row({ jobId: `j${i}`, slug: `s${i}`, rating }));
    const md = renderFeedbackReport(rows, { generatedAt: GENERATED, since: new Date("2026-12-01T00:00:00.000Z") });
    expect(md).toContain("Generated: 2026-12-10T12:00:00.000Z");
    expect(md).toContain("Period: 2026-12-01 to 2026-12-10");
    expect(md).toContain("Total feedback: 6");
    expect(md).toContain("Mean rating: 6.67");
    expect(md).toContain("Median rating: 7.50");
    expect(md).toContain("0-6 2 (33%), 7-8 2 (33%), 9-10 2 (33%)");
  });

  it("computes median for odd and even counts", () => {
    const odd = renderFeedbackReport(
      [2, 9, 5].map((rating, i) => row({ jobId: `j${i}`, rating })),
      {
        generatedAt: GENERATED,
      },
    );
    expect(odd).toContain("Median rating: 5.00");
    const even = renderFeedbackReport(
      [2, 9, 5, 4].map((rating, i) => row({ jobId: `j${i}`, rating })),
      {
        generatedAt: GENERATED,
      },
    );
    expect(even).toContain("Median rating: 4.50");
  });

  it("breaks down by every dimension with unknown models", () => {
    const rows = [
      row({ jobId: "a", rating: 10, llmModel: null, promptVersion: null, voice: "deniz", usedFallback: true }),
      row({ jobId: "b", rating: 6, llmModel: "gemini", voice: "emre", quotaKind: "cache" }),
      row({ jobId: "c", rating: 8, llmModel: "gemini", voice: "emre" }),
    ];
    const md = renderFeedbackReport(rows, { generatedAt: GENERATED });
    expect(section(md, "### By prompt version")).toContain("| unknown | 1 | 10.00 | 10.00 |");
    expect(section(md, "### By prompt version")).toContain("| v1 | 2 | 7.00 | 7.00 |");
    expect(section(md, "### By LLM model")).toContain("| unknown | 1 | 10.00 | 10.00 |");
    expect(section(md, "### By LLM model")).toContain("| gemini | 2 | 7.00 | 7.00 |");
    expect(section(md, "### By voice")).toContain("| emre | 2 | 7.00 | 7.00 |");
    expect(section(md, "### By voice")).toContain("| deniz | 1 | 10.00 | 10.00 |");
    expect(section(md, "### By fallback use")).toContain("| yes | 1 | 10.00 | 10.00 |");
    expect(section(md, "### By fallback use")).toContain("| no | 2 | 7.00 | 7.00 |");
    expect(section(md, "### By quota kind")).toContain("| cache | 1 | 6.00 | 6.00 |");
    expect(md).toContain("both the LLM fallback and the TTS fallback");
    expect(md).toContain("deniz, emre and kaan");
  });

  it("counts tags by frequency", () => {
    const rows = [
      row({ jobId: "a", tags: ["clarity", "voice"] }),
      row({ jobId: "b", tags: ["clarity"] }),
      row({ jobId: "c", tags: [] }),
    ];
    const tags = section(renderFeedbackReport(rows, { generatedAt: GENERATED }), "## Tags");
    expect(tags.indexOf("| clarity | 2 |")).toBeGreaterThan(-1);
    expect(tags.indexOf("| clarity | 2 |")).toBeLessThan(tags.indexOf("| voice | 1 |"));
  });

  it("states when no tags exist", () => {
    expect(renderFeedbackReport([row()], { generatedAt: GENERATED })).toContain("No tags were selected.");
  });

  it("lists the lowest 10 ordered by rating then creation time", () => {
    const rows = Array.from({ length: 15 }, (_, i) =>
      row({
        jobId: `j${i}`,
        slug: `slug-${String(i).padStart(2, "0")}`,
        rating: i % 5,
        createdAt: `2026-12-${String(15 - i).padStart(2, "0")}T00:00:00.000Z`,
      }),
    );
    const md = renderFeedbackReport(rows, { generatedAt: GENERATED });
    const worst = section(md, "## Lowest rated");
    expect(worst).toContain("## Lowest rated (10)");
    const slugs = [...worst.matchAll(/\| (slug-\d\d) \|/g)].map((m) => m[1]);
    expect(slugs).toHaveLength(10);
    expect(slugs.slice(0, 3)).toEqual(["slug-10", "slug-05", "slug-00"]);
    expect(worst).not.toContain("| 4 | slug-");
  });

  it("escapes and truncates comments and titles", () => {
    const long = "x".repeat(300);
    const md = renderFeedbackReport(
      [
        row({ jobId: "a", rating: 1, comment: "a|b\nc", title: "T|1" }),
        row({ jobId: "b", rating: 2, slug: "long", comment: long }),
      ],
      { generatedAt: GENERATED },
    );
    const worst = section(md, "## Lowest rated");
    expect(worst).toContain("a/b c");
    expect(worst).toContain("T/1");
    expect(worst).toContain(`${"x".repeat(200)}...`);
    expect(worst).not.toContain("x".repeat(201));
  });

  it("escapes markdown-significant characters in cells", () => {
    const md = renderFeedbackReport(
      [
        row({
          jobId: "a",
          rating: 1,
          title: "# Head [x](http://e) `c` <b> back\\slash",
          comment: "see [l](u) <i> `k` \\",
          slug: "s<1>",
        }),
      ],
      { generatedAt: GENERATED },
    );
    const worst = section(md, "## Lowest rated");
    expect(worst).toContain("\\# Head \\[x\\](http://e) \\`c\\` \\<b\\> back\\\\slash");
    expect(worst).toContain("see \\[l\\](u) \\<i\\> \\`k\\` \\\\");
    expect(worst).toContain("s\\<1\\>");
    expect(worst).not.toContain("| # Head");
  });

  it("truncates titles to 120 characters", () => {
    const title = "t".repeat(150);
    const md = renderFeedbackReport([row({ title })], { generatedAt: GENERATED });
    expect(md).toContain(`${"t".repeat(120)}...`);
    expect(md).not.toContain("t".repeat(121));
    expect(truncateTitle("short")).toBe("short");
    expect(truncateTitle("#x")).toBe("\\#x");
  });

  it("reports stats overall and excluding owner self-ratings", () => {
    const rows = [
      row({ jobId: "a", rating: 10, raterIsOwner: true }),
      row({ jobId: "b", rating: 4, raterIsOwner: false }),
      row({ jobId: "c", rating: 6, raterIsOwner: false }),
    ];
    const md = renderFeedbackReport(rows, { generatedAt: GENERATED });
    const overall = section(md, "## Overall");
    expect(overall).toContain("Total feedback: 3");
    expect(overall).toContain("Mean rating: 6.67");
    const others = section(md, "## Excluding owner self-ratings");
    expect(others).toContain("Total feedback: 2");
    expect(others).toContain("Mean rating: 5.00");
    expect(section(md, "### By rater")).toContain("| owner | 1 | 10.00 | 10.00 |");
    expect(section(md, "### By rater")).toContain("| other | 2 | 5.00 | 5.00 |");
  });

  it("handles only owner self-ratings", () => {
    const md = renderFeedbackReport([row({ raterIsOwner: true })], { generatedAt: GENERATED });
    expect(section(md, "## Excluding owner self-ratings")).toContain("No feedback.");
  });

  it("uses Istanbul days in the period header", () => {
    const since = new Date("2026-11-30T21:00:00.000Z");
    const late = new Date("2026-12-10T22:30:00.000Z");
    const md = renderFeedbackReport([row()], { generatedAt: late, since });
    expect(md).toContain("Period: 2026-12-01 to 2026-12-11");
  });

  it("is deterministic", () => {
    const rows = [row({ jobId: "a", rating: 3 }), row({ jobId: "b", rating: 3, slug: "other" })];
    expect(renderFeedbackReport(rows, { generatedAt: GENERATED })).toBe(
      renderFeedbackReport([...rows].reverse(), { generatedAt: GENERATED }),
    );
  });

  it("truncateComment keeps short text", () => {
    expect(truncateComment("ok")).toBe("ok");
  });
});

describe("resolveSince", () => {
  const now = new Date("2026-12-10T00:00:00.000Z");

  it("returns undefined without flags", () => {
    expect(resolveSince({}, now)).toBeUndefined();
  });

  it("parses --since as the start of an Istanbul day", () => {
    expect(resolveSince({ since: "2026-11-01" }, now)?.toISOString()).toBe("2026-10-31T21:00:00.000Z");
  });

  it("parses --days", () => {
    expect(resolveSince({ days: "7" }, now)?.toISOString()).toBe("2026-12-03T00:00:00.000Z");
  });

  it("rejects bad input", () => {
    expect(() => resolveSince({ since: "2026-13-01" }, now)).toThrow();
    expect(() => resolveSince({ since: "nope" }, now)).toThrow();
    expect(() => resolveSince({ days: "0" }, now)).toThrow();
    expect(() => resolveSince({ since: "2026-11-01", days: "3" }, now)).toThrow();
  });
});
