import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LlmUsage } from "../../src/core/ports";
import { createLogger } from "../../src/server/adapters/log";
import { loadPricingTable } from "../../src/server/pricing/table";

export function requireEnv(...names: string[]): void {
  const missing = names.filter((n) => !process.env[n]?.trim());
  if (missing.length) {
    throw new Error(`Live tests need ${missing.join(", ")} (set in the shell, .env.local or .env); it is not set.`);
  }
}

const DAY = new Date().toISOString().slice(0, 10);

export function liveOutDir(): string {
  const dir = resolve(process.cwd(), "out", "live", DAY);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function saveOutput(name: string, content: string): string {
  const file = join(liveOutDir(), name);
  writeFileSync(file, content, "utf8");
  return file;
}

export function report(label: string, fields: Record<string, string | number | boolean | undefined>): void {
  const parts = Object.entries(fields).map(([k, v]) => `${k}=${String(v)}`);
  process.stdout.write(`[live] ${label} ${parts.join(" ")}\n`);
}

export function estimateCost(provider: "gemini" | "evren", model: string, usage: LlmUsage | undefined): string {
  if (!usage) return "n/a";
  try {
    const silent = createLogger({ sink: () => undefined });
    const table = loadPricingTable(resolve(process.cwd(), "config/pricing.json"), silent);
    if (!table.hasLlmPrice(provider, model)) return "n/a";
    const c = table.llmCost(provider, model, usage, new Date());
    return `${c.usd.toFixed(5)} USD / ${c.cr.toFixed(3)} CR`;
  } catch {
    return "n/a";
  }
}
