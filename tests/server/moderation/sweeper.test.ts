import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModerationResult, Moderator } from "../../../src/core/ports/abuse";
import type { JobStore, ModerationStatus, StoredJob, Visibility } from "../../../src/core/ports/job-store";
import type { ReportStore } from "../../../src/core/ports/reports";
import { FakeClock } from "../../../src/server/adapters/clock";
import { nullLogger } from "../../../src/server/adapters/log";
import { chunkText, createContentGate, MAX_SWEEP_TEXT_CHARS } from "../../../src/server/moderation/gate";
import { createModerationSweeper } from "../../../src/server/moderation/sweeper";
import type { ArtifactVisibility } from "../../../src/server/publish/visibility";

const XML = `<item anchor="intro" title="T" text="d"></item>
<say lang="en-US" title="T" text="[Hello world](#intro) is the narration."/>`;

interface Row {
  id: string;
  status: ModerationStatus;
  visibility: Visibility;
  checkedAt?: Date;
}

function setup(opts: {
  ids: string[];
  files?: Record<string, string>;

  results: Record<string, ModerationResult | ModerationResult[] | Error>;

  onCheck?: (id: string, rows: Map<string, Row>) => void;
  exposeFailures?: number;
  onExpose?: (id: string, rows: Map<string, Row>) => void;
  duplicateReports?: boolean;
  reconcileBatch?: number;
}) {
  const rows = new Map<string, Row>(opts.ids.map((id) => [id, { id, status: "pending", visibility: "public" }]));
  const seen: string[] = [];
  const reportCalls: unknown[][] = [];
  const copyCalls: string[] = [];
  const withdrawn: string[] = [];
  const calls = new Map<string, number>();
  let lastId = "";
  const store = {
    listForReconcile: async (o: { after?: string; limit: number }) =>
      [...rows.values()]
        .filter((r) => (o.after === undefined ? true : r.id > o.after))
        .slice(0, o.limit)
        .map((r) => ({ id: r.id }) as StoredJob),
    listForModerationSweep: async () =>
      [...rows.values()].map(
        (r) =>
          ({
            id: r.id,
            title: `title-${r.id}`,
            artifactPrefix: `p/${r.id}`,
            moderationStatus: r.status,
            status: "ready",
          }) as StoredJob,
      ),
    setModeration: async (
      id: string,
      status: ModerationStatus,
      at: Date,
      o?: { onlyIf?: readonly ModerationStatus[]; onlyAt?: Date },
    ) => {
      const r = rows.get(id);
      if (!r || (o?.onlyIf && !o.onlyIf.includes(r.status))) return false;
      if (o?.onlyAt && r.checkedAt?.getTime() !== o.onlyAt.getTime()) return false;
      Object.assign(r, { status, checkedAt: at });
      return true;
    },
    unlistCopies: async (id: string) => {
      copyCalls.push(id);
      return 0;
    },
    setVisibility: async (id: string, v: Visibility) => {
      const r = rows.get(id);
      if (r) r.visibility = v;
      return true;
    },
  } as unknown as JobStore;
  const exposed: string[] = [];
  const reconciled: string[] = [];
  let exposeFailuresLeft = opts.exposeFailures ?? 0;
  const artifacts: ArtifactVisibility = {
    read: async (prefix, file) => {
      const f = opts.files ? opts.files[`${prefix}/${file}`] : XML;
      return f === undefined ? null : new TextEncoder().encode(f);
    },
    exposeIfPublic: async (id) => {
      exposed.push(id);
      opts.onExpose?.(id, rows);
      if (exposeFailuresLeft > 0) {
        exposeFailuresLeft--;
        throw new Error("storage down");
      }
      return true;
    },
    withdraw: async (id) => {
      withdrawn.push(id);
    },
    hasPublicCopy: async () => true,
    reconcile: async (id) => {
      reconciled.push(id);
      return "ok";
    },
  };
  const moderator: Moderator = {
    check: async (text) => {
      seen.push(text);

      const id = /title-(\w+)/.exec(text)?.[1] ?? lastId;
      lastId = id;
      opts.onCheck?.(id, rows);
      const n = calls.get(id) ?? 0;
      calls.set(id, n + 1);
      const r = opts.results[id] ?? { status: "passed" };
      if (r instanceof Error) throw r;
      return Array.isArray(r) ? (r[n] ?? { status: "passed" }) : r;
    },
  };
  const reports = {
    create: async (...a: unknown[]) => {
      reportCalls.push(a);
      return opts.duplicateReports && reportCalls.length > 1 ? ("duplicate" as const) : ("created" as const);
    },
  } as unknown as ReportStore;
  const clock = new FakeClock(5000);
  const gate = createContentGate({ store, artifacts, moderator, reports, logger: nullLogger, clock });
  const sweeper = createModerationSweeper({
    store,
    gate,
    artifacts,
    logger: nullLogger,
    intervalMs: 1000,
    reconcileBatch: opts.reconcileBatch ?? 100,
  });
  return { rows, seen, reportCalls, copyCalls, withdrawn, exposed, reconciled, sweeper };
}

afterEach(() => vi.useRealTimers());

describe("moderation sweeper", () => {
  it("passes a clean job and sends title plus plain narration", async () => {
    const t = setup({ ids: ["a"], results: {} });
    expect(await t.sweeper.runOnce()).toEqual({
      checked: 1,
      passed: 1,
      flagged: 0,
      stillPending: 0,
      missing: 0,
      reconciled: 0,
    });
    expect(t.rows.get("a")?.status).toBe("passed");
    expect(t.rows.get("a")?.checkedAt?.getTime()).toBe(5000);
    expect(t.seen[0]).toContain("title-a");
    expect(t.seen[0]).toContain("Hello world is the narration.");
    expect(t.exposed).toEqual(["a"]);
  });

  it("moderates the full text in chunks of at most MAX_SWEEP_TEXT_CHARS", async () => {
    const big = `<say lang="en-US" title="T" text="${"word ".repeat(5000)}"/>`;
    const t = setup({
      ids: ["a"],
      files: { "p/a/explainer.xml": `<item anchor="intro" title="T" text="d"></item>${big}` },
      results: {},
    });
    await t.sweeper.runOnce();
    expect(t.seen.length).toBeGreaterThan(1);
    for (const chunk of t.seen) expect(chunk.length).toBeLessThanOrEqual(MAX_SWEEP_TEXT_CHARS);

    expect(
      t.seen
        .join(" ")
        .split(/\s+/)
        .filter((w) => w === "word"),
    ).toHaveLength(5000);
    expect(t.rows.get("a")?.status).toBe("passed");
  });

  it("chunkText never loses text and splits an over-long line", () => {
    const text = `${"x".repeat(25)}\nshort\n${"y".repeat(5)}`;
    const chunks = chunkText(text, 10);
    expect(chunks.every((c) => c.length <= 10)).toBe(true);
    expect(chunks.join("").replace(/\n/g, "")).toBe(`${"x".repeat(25)}short${"y".repeat(5)}`);
    expect(chunkText("", 10)).toEqual([""]);
  });

  it("a flag in a later chunk flags the job", async () => {
    const big = `<say lang="en-US" title="T" text="${"word ".repeat(5000)}"/>`;
    const t = setup({
      ids: ["a"],
      files: { "p/a/explainer.xml": `<item anchor="intro" title="T" text="d"></item>${big}` },
      results: { a: [{ status: "passed" }, { status: "flagged", categories: ["Violent"] }] },
    });
    const r = await t.sweeper.runOnce();
    expect(r.flagged).toBe(1);
    expect(t.rows.get("a")).toMatchObject({ status: "flagged", visibility: "unlisted" });
    expect(t.seen).toHaveLength(2);
  });

  it("an unavailable chunk without a flag leaves the job unavailable-pending, a flag wins over it", async () => {
    const big = `<say lang="en-US" title="T" text="${"word ".repeat(5000)}"/>`;
    const files = { "p/a/explainer.xml": `<item anchor="intro" title="T" text="d"></item>${big}` };
    const u = setup({ ids: ["a"], files, results: { a: [{ status: "passed" }, { status: "unavailable" }] } });
    expect(await u.sweeper.runOnce()).toMatchObject({ passed: 0, flagged: 0, stillPending: 1 });
    expect(u.rows.get("a")?.status).toBe("pending");
    const f = setup({ ids: ["a"], files, results: { a: [{ status: "unavailable" }, { status: "flagged" }] } });
    expect((await f.sweeper.runOnce()).flagged).toBe(1);
  });

  it("keeps a controversial job pending but refreshes checked_at", async () => {
    const t = setup({ ids: ["a"], results: { a: { status: "passed", controversial: true } } });
    const r = await t.sweeper.runOnce();
    expect(r.stillPending).toBe(1);
    expect(t.rows.get("a")?.status).toBe("pending");
    expect(t.rows.get("a")?.checkedAt).toBeDefined();

    expect(t.reportCalls).toEqual([["a", "system:controversial", "other", "auto: moderation controversial"]]);
  });

  it("flags, unlists and files a system report", async () => {
    const t = setup({ ids: ["a"], results: { a: { status: "flagged", categories: ["Violent", "PII"] } } });
    const r = await t.sweeper.runOnce();
    expect(r.flagged).toBe(1);
    expect(t.rows.get("a")).toMatchObject({ status: "flagged", visibility: "unlisted" });
    expect(t.reportCalls).toEqual([["a", "system", "offensive", "auto: moderation flagged Violent,PII"]]);
    expect(t.copyCalls).toEqual(["a"]);
    expect(t.withdrawn).toEqual(["a"]);
    expect(t.exposed).toEqual([]);
  });

  it("marks a job with PII flagged and non-public without calling the moderator", async () => {
    const files = { "p/a/explainer.xml": '<item anchor="intro" title="T" text="mail me at ali@firma.com.tr"></item>' };
    const t = setup({ ids: ["a"], files, results: {} });
    const r = await t.sweeper.runOnce();
    expect(r.flagged).toBe(1);
    expect(t.rows.get("a")).toMatchObject({ status: "flagged", visibility: "unlisted" });
    expect(t.seen).toEqual([]);
    expect(t.withdrawn).toEqual(["a"]);
    expect(t.reportCalls[0]?.[2]).toBe("privacy");
  });

  it("never overwrites a row an admin settled while the check ran", async () => {
    const settle = (id: string, rows: Map<string, Row>): void => {
      const r = rows.get(id);
      if (r) r.status = "passed";
    };
    const outcomes: ModerationResult[] = [
      { status: "flagged", categories: ["Violent"] },
      { status: "passed" },
      { status: "passed", controversial: true },
      { status: "unavailable" },
    ];
    for (const result of outcomes) {
      const t = setup({ ids: ["a"], results: { a: result }, onCheck: settle });
      await t.sweeper.runOnce();

      expect(t.rows.get("a"), result.status).toMatchObject({ status: "passed", visibility: "public" });
      expect(t.reportCalls, result.status).toEqual([]);
      expect(t.copyCalls, result.status).toEqual([]);
    }
  });

  it("leaves status on unavailable, updating checked_at only", async () => {
    const t = setup({ ids: ["a"], results: { a: { status: "unavailable" } } });
    const r = await t.sweeper.runOnce();
    expect(r).toEqual({ checked: 0, passed: 0, flagged: 0, stillPending: 1, missing: 0, reconciled: 0 });
    expect(t.rows.get("a")?.status).toBe("pending");
    expect(t.rows.get("a")?.checkedAt).toBeDefined();
  });

  it("backs off a missing explainer by refreshing checked_at and counts it", async () => {
    const t = setup({ ids: ["a"], files: {}, results: {} });
    const r = await t.sweeper.runOnce();
    expect(r).toMatchObject({ stillPending: 1, missing: 1 });
    expect(t.seen).toEqual([]);
    expect(t.rows.get("a")?.status).toBe("pending");
    expect(t.rows.get("a")?.checkedAt?.getTime()).toBe(5000);
  });

  it("rolls the pass back to the prior status when exposing fails, then retries", async () => {
    const t = setup({ ids: ["a"], results: {}, exposeFailures: 1 });
    const first = await t.sweeper.runOnce();
    expect(first.passed).toBe(0);
    expect(t.rows.get("a")?.status).toBe("pending");
    expect(t.withdrawn).toEqual(["a"]);
    const second = await t.sweeper.runOnce();
    expect(second.passed).toBe(1);
    expect(t.rows.get("a")?.status).toBe("passed");
    expect(t.exposed).toEqual(["a", "a"]);
  });

  it("does not revert or withdraw when a concurrent admin restore changed the row after the pass", async () => {
    const t = setup({
      ids: ["a"],
      results: {},
      exposeFailures: 1,
      onExpose: (id, rows) => {
        Object.assign(rows.get(id)!, { status: "passed", checkedAt: new Date(9999) });
      },
    });
    const first = await t.sweeper.runOnce();
    expect(first.passed).toBe(0);
    expect(t.rows.get("a")).toMatchObject({ status: "passed" });
    expect(t.rows.get("a")?.checkedAt?.getTime()).toBe(9999);
    expect(t.withdrawn).toEqual([]);
  });

  it("files the controversial system report once per sweep without duplicating state", async () => {
    const t = setup({ ids: ["a"], results: { a: { status: "passed", controversial: true } }, duplicateReports: true });
    await t.sweeper.runOnce();
    await t.sweeper.runOnce();
    expect(t.reportCalls.every((c) => c[1] === "system:controversial")).toBe(true);
    expect(t.rows.get("a")?.status).toBe("pending");
  });

  it("reconciles storage each pass with a rotating cursor", async () => {
    const t = setup({ ids: ["a", "b", "c"], results: {}, reconcileBatch: 2 });
    await t.sweeper.runOnce();
    await t.sweeper.runOnce();
    await t.sweeper.runOnce();
    expect(t.reconciled).toEqual(["a", "b", "c", "a", "b"]);
    expect((await t.sweeper.runOnce()).reconciled).toBe(0);
  });

  it("continues after one job throws", async () => {
    const t = setup({ ids: ["a", "b"], results: { a: new Error("boom") } });
    const r = await t.sweeper.runOnce();
    expect(r).toMatchObject({ passed: 1, stillPending: 1 });
    expect(t.rows.get("b")?.status).toBe("passed");
  });

  it("stops between jobs when the signal aborts", async () => {
    const t = setup({ ids: ["a", "b"], results: {} });
    const ctl = new AbortController();
    ctl.abort();
    expect((await t.sweeper.runOnce(ctl.signal)).checked).toBe(0);
  });

  it("never runs two passes concurrently", async () => {
    const t = setup({ ids: ["a"], results: {} });
    const [x, y] = await Promise.all([t.sweeper.runOnce(), t.sweeper.runOnce()]);
    expect(x).toBe(y);
    expect(t.seen).toHaveLength(1);
  });

  it("start runs immediately and on the interval; stop ends the timer", async () => {
    vi.useFakeTimers();
    const t = setup({ ids: ["a"], results: { a: { status: "unavailable" } } });
    t.sweeper.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.seen).toHaveLength(2);
    await t.sweeper.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.seen).toHaveLength(2);
  });
});
