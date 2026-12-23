#!/usr/bin/env node

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkXml, repairXml } from "../src/author/stream";
import { createAuthorPrompt } from "../src/author/prompt";
import { AppError } from "../src/core/errors";
import { istanbulDay } from "../src/core/day";
import type { LlmClient, LlmProgress, LlmProviderId, LlmRequest, LlmResult, LlmUsage } from "../src/core/ports";
import { createEvrenClient } from "../src/server/adapters/evren/client";
import { createGeminiClient, geminiStatusOf } from "../src/server/adapters/gemini";
import { systemClock } from "../src/server/adapters/clock";
import { nullLogger } from "../src/server/adapters/log";
import { loadGeminiConfig, loadLlmConfig, loadRouterConfig } from "../src/server/config";
import { loadPricingTable } from "../src/server/pricing/table";
import { loadDotenvFiles } from "../src/server/env";
import { redact } from "../src/server/redact";
import { renderReport, summarizeAll, renderSummaryTable, type EvalRecord } from "./eval/report";

loadDotenvFiles();

interface Target {
  name: string;
  provider: LlmProviderId;
  model: string;
  client: LlmClient;
}

interface Args {
  models: string[] | null;
  limit: number | null;
  promptsFile: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { models: null, limit: null, promptsFile: join("scripts", "eval", "prompts.json") };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") continue;
    const next = (): string => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`Missing value for ${a}`);
      return v;
    };
    if (a === "--models") {
      args.models = next()
        .split(",")
        .map((m) => m.trim())
        .filter((m) => m !== "");
    } else if (a === "--limit") {
      const n = Number(next());
      if (!Number.isInteger(n) || n < 1) throw new Error("--limit must be a positive integer");
      args.limit = n;
    } else if (a === "--prompts") {
      args.promptsFile = next();
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return args;
}

function loadPrompts(file: string): string[] {
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((p): p is string => typeof p === "string" && p !== "")) {
    throw new Error(`${file} must be a non-empty JSON array of strings`);
  }
  return raw;
}

function errorCode(err: unknown): string {
  if (err instanceof AppError) return err.code;
  const status = geminiStatusOf(err);
  if (status !== undefined) return String(status);
  if (typeof err === "object" && err !== null && "status" in err && typeof err.status === "number") {
    return String(err.status);
  }
  return "UNKNOWN";
}

function usageOf(res: LlmResult): LlmUsage | undefined {
  if (res.usageDetail) return res.usageDetail;
  if (res.usage) return { inputTokens: res.usage.promptTokens, outputTokens: res.usage.completionTokens };
  return undefined;
}

function buildTargets(args: Args, skipped: string[]): Target[] {
  const targets: Target[] = [];
  const gemini = loadGeminiConfig();
  const geminiModels = gemini.evalModels.filter((m) => args.models === null || args.models.includes(m));
  if (geminiModels.length > 0) {
    if (!gemini.apiKey) {
      skipped.push("Gemini (GEMINI_API_KEY is not set)");
    } else {
      for (const model of geminiModels) {
        targets.push({
          name: model,
          provider: "gemini",
          model,
          client: createGeminiClient({
            apiKey: gemini.apiKey,
            model,
            timeoutMs: gemini.timeoutMs,
            maxOutputTokens: gemini.maxOutputTokens,
            logger: nullLogger,
            clock: systemClock,
          }),
        });
      }
    }
  }

  if (process.env.EVREN_API_KEY && process.env.EVREN_MODEL) {
    const config = loadLlmConfig();
    if (args.models === null || args.models.includes(config.model) || args.models.includes("evren")) {
      targets.push({
        name: `evren-${config.model}`,
        provider: "evren",
        model: config.model,
        client: createEvrenClient({ config, logger: nullLogger, clock: systemClock }),
      });
    }
  } else if (args.models === null || args.models.includes("evren")) {
    skipped.push("EVREN (EVREN_API_KEY / EVREN_MODEL not set)");
  }
  return targets;
}

function counting(inner: LlmClient): { client: LlmClient; calls: () => number } {
  let n = 0;
  return {
    client: {
      complete(req: LlmRequest, opts?: { signal?: AbortSignal; onProgress?: (p: LlmProgress) => void }) {
        n++;
        return inner.complete(req, opts);
      },
    },
    calls: () => n,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  loadRouterConfig();
  const prompts = loadPrompts(args.promptsFile).slice(0, args.limit ?? undefined);
  const pricing = loadPricingTable(process.env.PRICING_FILE ?? join("config", "pricing.json"));
  const skipped: string[] = [];
  const targets = buildTargets(args, skipped);
  for (const s of skipped) console.warn(`Skipping ${s}`);
  if (targets.length === 0) {
    console.error("No models to evaluate. Set GEMINI_API_KEY and/or EVREN_API_KEY + EVREN_MODEL.");
    process.exitCode = 1;
    return;
  }

  const date = istanbulDay(new Date());
  const outDir = join("out", "eval", date);
  mkdirSync(outDir, { recursive: true });

  const stop = new AbortController();
  process.once("SIGINT", () => {
    console.warn("\nInterrupted; writing the partial report...");
    stop.abort();
  });

  const records: EvalRecord[] = [];
  const writeOutputs = (partial: boolean): void => {
    writeFileSync(join(outDir, "report.md"), renderReport({ date, records, partial, skipped }), "utf8");
    writeFileSync(join(outDir, "results.json"), JSON.stringify({ date, partial, skipped, records }, null, 2), "utf8");
  };

  const language = "tr" as const;
  outer: for (const target of targets) {
    const dir = join(outDir, target.name);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < prompts.length; i++) {
      if (stop.signal.aborted) break outer;
      const prompt = prompts[i] ?? "";
      const label = `${target.name} #${String(i + 1).padStart(2, "0")}`;
      const started = Date.now();
      let firstProgressMs: number | undefined;
      const record: EvalRecord = {
        model: target.name,
        promptIndex: i,
        prompt,
        ok: false,
        passed: false,
        totalMs: 0,
        costUsd: 0,
        costCr: 0,
        repairRounds: 0,
      };
      try {
        const res = await target.client.complete(
          { messages: createAuthorPrompt(prompt, language), temperature: 0.7 },
          {
            signal: stop.signal,
            onProgress: (p) => {
              if (firstProgressMs === undefined && p.contentChars + p.reasoningChars > 0) {
                firstProgressMs = Date.now() - started;
              }
            },
          },
        );
        record.totalMs = Date.now() - started;
        record.ok = true;
        record.firstProgressMs = firstProgressMs;
        const usage = usageOf(res);
        if (usage) {
          record.inputTokens = usage.inputTokens;
          record.outputTokens = usage.outputTokens + (usage.thoughtTokens ?? 0);
          const cost = pricing.llmCost(target.provider, target.model, usage, new Date());
          record.costUsd = cost.usd;
          record.costCr = cost.cr;
        }
        writeFileSync(join(dir, `${String(i + 1).padStart(2, "0")}.xml`), res.content, "utf8");

        const counter = counting(target.client);
        try {
          const final = await repairXml(counter.client, checkXml(res.content), 2, () => {}, stop.signal);
          record.passed = final.valid;
        } catch (err) {
          record.errorCode = errorCode(err);
        }
        record.repairRounds = counter.calls();
      } catch (err) {
        record.totalMs = Date.now() - started;
        record.errorCode = stop.signal.aborted ? "ABORTED" : errorCode(err);
      }
      if (record.errorCode === "ABORTED") break outer;
      records.push(record);
      const state = !record.ok ? `error ${record.errorCode}` : record.passed ? "pass" : "FAIL";
      console.log(`${label}: ${state} ${(record.totalMs / 1000).toFixed(1)}s repairs=${record.repairRounds}`);
      writeOutputs(true);
    }
  }

  const partial = stop.signal.aborted;
  writeOutputs(partial);
  console.log(`\n${renderSummaryTable(summarizeAll(records))}\n`);
  console.log(`Report: ${join(outDir, "report.md")}`);
  if (partial) process.exitCode = 130;
}

main().catch((err: unknown) => {
  console.error(`Eval failed: ${redact(err instanceof Error ? err.message : String(err))}`);
  process.exit(1);
});
