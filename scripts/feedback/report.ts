import { istanbulDay } from "../../src/core/day";
import type { FeedbackReportRow } from "../../src/core/ports/feedback";
import { istanbulDayRange } from "../../src/server/db/adapters/job-store";
import { markdownTable, mean, median } from "../eval/report";

const DAY_MS = 86_400_000;
const WORST_COUNT = 10;
const COMMENT_MAX = 200;
const TITLE_MAX = 120;

export interface FeedbackReportOptions {
  generatedAt: Date;
  since?: Date;
}

function fmt(x: number): string {
  return x.toFixed(2);
}

function cellText(s: string): string {
  const flat = s.replace(/\|/g, "/").replace(/\s+/g, " ").trim();
  const escaped = flat.replace(/[\\`[\]<>]/g, (c) => `\\${c}`);
  return escaped.startsWith("#") ? `\\${escaped}` : escaped;
}

export function truncateTitle(title: string, max: number = TITLE_MAX): string {
  const chars = Array.from(title);
  return cellText(chars.length > max ? `${chars.slice(0, max).join("")}...` : title);
}

export function truncateComment(comment: string, max: number = COMMENT_MAX): string {
  const chars = Array.from(comment);
  const cut = chars.length > max ? `${chars.slice(0, max).join("")}...` : comment;
  return cellText(cut);
}

function ratings(rows: FeedbackReportRow[]): number[] {
  return rows.map((r) => r.rating);
}

function breakdown(title: string, rows: FeedbackReportRow[], keyOf: (r: FeedbackReportRow) => string): string {
  const groups = new Map<string, FeedbackReportRow[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  const keys = [...groups.keys()].sort((a, b) => {
    const diff = (groups.get(b)?.length ?? 0) - (groups.get(a)?.length ?? 0);
    return diff !== 0 ? diff : a < b ? -1 : a > b ? 1 : 0;
  });
  const body = keys.map((k) => {
    const rs = ratings(groups.get(k) ?? []);
    return [k, String(rs.length), fmt(mean(rs)), fmt(median(rs))];
  });
  return [`### ${title}`, "", markdownTable(["Value", "Count", "Mean", "Median"], body), ""].join("\n");
}

function tagTable(rows: FeedbackReportRow[]): string {
  const counts = new Map<string, number>();
  for (const r of rows) for (const t of new Set(r.tags)) counts.set(t, (counts.get(t) ?? 0) + 1);
  if (counts.size === 0) return "No tags were selected.\n";
  const keys = [...counts.keys()].sort((a, b) => {
    const diff = (counts.get(b) ?? 0) - (counts.get(a) ?? 0);
    return diff !== 0 ? diff : a < b ? -1 : a > b ? 1 : 0;
  });
  return `${markdownTable(
    ["Tag", "Count"],
    keys.map((k) => [k, String(counts.get(k) ?? 0)]),
  )}\n`;
}

function lowestRated(rows: FeedbackReportRow[]): FeedbackReportRow[] {
  return [...rows]
    .sort((a, b) => {
      if (a.rating !== b.rating) return a.rating - b.rating;
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
      return a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0;
    })
    .slice(0, WORST_COUNT);
}

function period(opts: FeedbackReportOptions): string {
  const to = istanbulDay(opts.generatedAt);
  return opts.since ? `${istanbulDay(opts.since)} to ${to}` : `all time up to ${to}`;
}

function stats(rows: FeedbackReportRow[], title: string): string[] {
  if (rows.length === 0) return [`## ${title}`, "", "No feedback.", ""];
  const rs = ratings(rows);
  const detractors = rs.filter((x) => x <= 6).length;
  const passives = rs.filter((x) => x === 7 || x === 8).length;
  const promoters = rs.filter((x) => x >= 9).length;
  const share = (n: number): string => `${((n / rs.length) * 100).toFixed(0)}%`;
  return [
    `## ${title}`,
    "",
    `Total feedback: ${rows.length}`,
    `Mean rating: ${fmt(mean(rs))}`,
    `Median rating: ${fmt(median(rs))}`,
    `NPS-style split: 0-6 ${detractors} (${share(detractors)}), 7-8 ${passives} (${share(passives)}), 9-10 ${promoters} (${share(promoters)})`,
    `NPS-style score: ${(((promoters - detractors) / rs.length) * 100).toFixed(0)}`,
    "",
  ];
}

export function renderFeedbackReport(rows: FeedbackReportRow[], opts: FeedbackReportOptions): string {
  const head = ["# Feedback report", "", `Generated: ${opts.generatedAt.toISOString()}`, `Period: ${period(opts)}`, ""];
  if (rows.length === 0) {
    return [...head, "No feedback yet for this period.", ""].join("\n");
  }
  const worst = lowestRated(rows);
  const others = rows.filter((r) => !r.raterIsOwner);
  const lines = [
    ...head,
    ...stats(rows, "Overall"),
    ...stats(others, "Excluding owner self-ratings"),
    "## Breakdowns",
    "",
    breakdown("By prompt version", rows, (r) => r.promptVersion ?? "unknown"),
    breakdown("By LLM model", rows, (r) => r.llmModel ?? "unknown"),
    breakdown("By voice", rows, (r) => r.voice),
    "Fallback covers both the LLM fallback and the TTS fallback. The Azure fallback maps deniz, emre and kaan to a single voice.",
    "",
    breakdown("By fallback use", rows, (r) => (r.usedFallback ? "yes" : "no")),
    breakdown("By quota kind", rows, (r) => r.quotaKind),
    breakdown("By rater", rows, (r) => (r.raterIsOwner ? "owner" : "other")),
    "## Tags",
    "",
    tagTable(rows),
    `## Lowest rated (${worst.length})`,
    "",
    markdownTable(
      ["Rating", "Slug", "Title", "Model", "Voice", "Comment"],
      worst.map((r) => [
        String(r.rating),
        cellText(r.slug),
        truncateTitle(r.title ?? ""),
        cellText(r.llmModel ?? "unknown"),
        r.voice,
        r.comment ? truncateComment(r.comment) : "",
      ]),
    ),
    "",
  ];
  return lines.join("\n");
}

export function resolveSince(args: { since?: string; days?: string }, now: Date): Date | undefined {
  if (args.since !== undefined && args.days !== undefined) throw new Error("use either --since or --days, not both");
  if (args.since !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(args.since)) throw new Error("--since must be YYYY-MM-DD");
    const d = new Date(`${args.since}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== args.since) {
      throw new Error("--since must be a valid date");
    }
    return istanbulDayRange(args.since).start;
  }
  if (args.days !== undefined) {
    const n = Number(args.days);
    if (!Number.isInteger(n) || n < 1 || n > 3650) throw new Error("--days must be an integer from 1 to 3650");
    return new Date(now.getTime() - n * DAY_MS);
  }
  return undefined;
}
