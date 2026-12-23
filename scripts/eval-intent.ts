#!/usr/bin/env node

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isNarrationMode, NARRATION_MODES, type NarrationMode } from "../src/core/narration-mode";
import { createEvrenDecider } from "../src/server/adapters/evren/decision";
import { nullLogger } from "../src/server/adapters/log";
import { loadLlmConfig } from "../src/server/config";
import { loadDotenvFiles } from "../src/server/env";

loadDotenvFiles();

interface Labelled {
  prompt: string;
  label: NarrationMode;
}

interface Row {
  prompt: string;
  label: NarrationMode;
  predicted?: NarrationMode;
  prob?: number;
  ms: number;
  costCr: number;
  error?: string;
}

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2).filter((a) => a !== "--");
  const models = (argv[0] ?? "laya,clef").split(",");
  const dir = argv[1] ?? join("out", "eval", "intent");
  const data = (JSON.parse(readFileSync(join(dir, "prompts.json"), "utf8")) as Labelled[]).filter((x) =>
    isNarrationMode(x.label),
  );
  const config = loadLlmConfig();
  mkdirSync(dir, { recursive: true });
  const summary: string[] = ["model | n | accuracy | mean top prob | p50 ms | p95 ms | CR total | CR/call"];
  for (const model of models) {
    const decider = createEvrenDecider({ config, model, timeoutMs: 30_000, logger: nullLogger });
    const rows: Row[] = [];
    for (const item of data) {
      const t0 = Date.now();
      try {
        const d = await decider.decide(item.prompt);
        rows.push({ ...item, predicted: d.mode, prob: d.prob, ms: Date.now() - t0, costCr: d.costCr });
      } catch (e) {
        rows.push({ ...item, ms: Date.now() - t0, costCr: 0, error: e instanceof Error ? e.message : String(e) });
      }
    }
    const ok = rows.filter((r) => r.predicted !== undefined);
    const correct = rows.filter((r) => r.predicted === r.label).length;
    const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
    const cr = rows.reduce((s, r) => s + r.costCr, 0);
    const meanProb = ok.reduce((s, r) => s + (r.prob ?? 0), 0) / Math.max(1, ok.length);
    summary.push(
      [
        model,
        rows.length,
        `${((100 * correct) / rows.length).toFixed(1)}% (${correct}/${rows.length})`,
        meanProb.toFixed(3),
        pct(ms, 50),
        pct(ms, 95),
        cr.toFixed(4),
        (cr / rows.length).toFixed(5),
      ].join(" | "),
    );
    const perMode = NARRATION_MODES.map((m) => {
      const of = rows.filter((r) => r.label === m);
      return `${m}: ${of.filter((r) => r.predicted === m).length}/${of.length}`;
    });
    summary.push(`  per mode: ${perMode.join(", ")}`);
    writeFileSync(join(dir, `results-${model}.json`), JSON.stringify(rows, null, 1));
  }
  const text = summary.join("\n");
  writeFileSync(join(dir, "summary.txt"), text);
  console.log(text);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
