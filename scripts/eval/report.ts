export interface EvalRecord {
  model: string;

  promptIndex: number;
  prompt: string;

  ok: boolean;

  passed: boolean;

  errorCode?: string;
  firstProgressMs?: number;
  totalMs: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd: number;
  costCr: number;
  repairRounds: number;
}

export interface ModelSummary {
  model: string;
  runs: number;
  passRate: number;
  errors: number;
  avgLatencyMs: number;
  medianLatencyMs: number;
  p90LatencyMs: number;
  avgFirstProgressMs: number;
  avgInputTokens: number;
  avgOutputTokens: number;
  avgCostUsd: number;
  avgCostCr: number;
  avgRepairRounds: number;
}

export function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function percentile(xs: number[], p: number): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0;
}

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function defined(xs: Array<number | undefined>): number[] {
  return xs.filter((x): x is number => x !== undefined);
}

export function summarizeModel(model: string, records: EvalRecord[]): ModelSummary {
  const rs = records.filter((r) => r.model === model);
  const answered = rs.filter((r) => r.ok);
  const latencies = answered.map((r) => r.totalMs);
  return {
    model,
    runs: rs.length,
    passRate: rs.length === 0 ? 0 : rs.filter((r) => r.passed).length / rs.length,
    errors: rs.length - answered.length,
    avgLatencyMs: mean(latencies),
    medianLatencyMs: median(latencies),
    p90LatencyMs: percentile(latencies, 90),
    avgFirstProgressMs: mean(defined(answered.map((r) => r.firstProgressMs))),
    avgInputTokens: mean(defined(answered.map((r) => r.inputTokens))),
    avgOutputTokens: mean(defined(answered.map((r) => r.outputTokens))),
    avgCostUsd: mean(answered.map((r) => r.costUsd)),
    avgCostCr: mean(answered.map((r) => r.costCr)),
    avgRepairRounds: mean(answered.map((r) => r.repairRounds)),
  };
}

export function summarizeAll(records: EvalRecord[]): ModelSummary[] {
  const models: string[] = [];
  for (const r of records) if (!models.includes(r.model)) models.push(r.model);
  return models.map((m) => summarizeModel(m, records));
}

const sec = (ms: number): string => (ms / 1000).toFixed(1);
const pct = (x: number): string => `${(x * 100).toFixed(0)}%`;
const cell = (s: string): string => s.replace(/\|/g, "/").replace(/\r?\n/g, " ");

export function markdownTable(headers: string[], rows: string[][]): string {
  const head = `| ${headers.map(cell).join(" | ")} |`;
  const sep = `|${headers.map(() => "---").join("|")}|`;
  return [head, sep, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
}

function costCell(s: ModelSummary): string {
  if (s.avgCostUsd > 0) return `$${s.avgCostUsd.toFixed(5)}`;
  if (s.avgCostCr > 0) return `${s.avgCostCr.toFixed(3)} CR`;
  return "0";
}

export function renderSummaryTable(summaries: ModelSummary[]): string {
  return markdownTable(
    [
      "Model",
      "Runs",
      "Pass rate",
      "Errors",
      "Avg s",
      "Median s",
      "P90 s",
      "Avg first output s",
      "Avg in tok",
      "Avg out tok",
      "Avg cost",
      "Avg repairs",
    ],
    summaries.map((s) => [
      s.model,
      String(s.runs),
      pct(s.passRate),
      String(s.errors),
      sec(s.avgLatencyMs),
      sec(s.medianLatencyMs),
      sec(s.p90LatencyMs),
      sec(s.avgFirstProgressMs),
      s.avgInputTokens.toFixed(0),
      s.avgOutputTokens.toFixed(0),
      costCell(s),
      s.avgRepairRounds.toFixed(2),
    ]),
  );
}

export function renderPromptTable(records: EvalRecord[], models: string[]): string {
  const indexes = [...new Set(records.map((r) => r.promptIndex))].sort((a, b) => a - b);
  const rows = indexes.map((i) => {
    const first = records.find((r) => r.promptIndex === i);
    const cells = models.map((m) => {
      const r = records.find((x) => x.model === m && x.promptIndex === i);
      if (!r) return "-";
      if (!r.ok) return `error ${r.errorCode ?? "unknown"}`;
      return `${r.passed ? "pass" : "FAIL"} ${sec(r.totalMs)}s r${r.repairRounds}`;
    });
    return [String(i + 1).padStart(2, "0"), first?.prompt ?? "", ...cells];
  });
  return markdownTable(["#", "Prompt", ...models], rows);
}

export function renderReport(opts: {
  date: string;
  records: EvalRecord[];
  partial: boolean;
  skipped: string[];
}): string {
  const summaries = summarizeAll(opts.records);
  const models = summaries.map((s) => s.model);
  const lines = [`# LLM eval ${opts.date}`, ""];
  if (opts.partial) lines.push("Partial run (interrupted).", "");
  for (const s of opts.skipped) lines.push(`Skipped: ${s}`, "");
  lines.push(
    "## Per-model summary",
    "",
    renderSummaryTable(summaries),
    "",
    "## Per-prompt results",
    "",
    "Cell format: final check, total time, r = repair rounds.",
    "",
    renderPromptTable(opts.records, models),
    "",
  );
  return lines.join("\n");
}
