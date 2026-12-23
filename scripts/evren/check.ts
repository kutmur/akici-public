#!/usr/bin/env node

import { loadLlmConfig, maskSecret } from "../../src/server/config.js";
import { ConfigError } from "../../src/core/errors.js";
import { loadDotenvFiles } from "../../src/server/env.js";
import {
  getModelCard,
  getQuota,
  getTermsStatus,
  type EvrenGetResult,
  type ModelCardResult,
} from "../../src/server/adapters/evren/diagnostics.js";

loadDotenvFiles();

async function main() {
  const cfg = loadLlmConfig();
  console.log(`Key:   ${maskSecret(cfg.apiKey)}`);
  console.log(`Model: ${cfg.model}`);
  console.log(`Base:  ${cfg.baseUrl}\n`);

  const target = { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey };
  const model = encodeURIComponent(cfg.model);
  const checks: [string, string, () => Promise<EvrenGetResult>][] = [
    ["Terms status", "/terms/status", () => getTermsStatus(target)],
    ["Quota", `/quota?model=${model}`, () => getQuota(target, cfg.model)],
    ["Model card", `/models/${model}`, () => getModelCard(target, cfg.model)],
  ];
  for (const [label, path, run] of checks) {
    const r = await run();
    if (r.error) {
      console.log(`${label} (GET ${path}) -> failed: ${r.error}\n`);
      continue;
    }
    console.log(`${label} (GET ${path}) -> HTTP ${r.status}`);
    console.log(JSON.stringify(r.body, null, 2), "\n");
    const card = "card" in r ? (r as ModelCardResult).card : undefined;
    if (label === "Model card" && r.status === 200) {
      console.log(
        `Parsed: context_length=${card?.contextLength ?? "unknown"}, supported=[${[...(card?.supported ?? [])].join(", ")}]\n`,
      );
    }
  }
  console.log("If terms are not accepted, accept them yourself in the EVREN portal; this script never does.");
}

main().catch((err) => {
  console.error(
    `\n✗ ${err instanceof ConfigError ? "Configuration problem: " : ""}${err instanceof Error ? err.message : err}`,
  );
  process.exit(1);
});
