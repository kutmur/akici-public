#!/usr/bin/env node

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkXml, generateExplainerXml, repairXml } from "../src/author/stream.js";
import { saveExplainer } from "../src/author/saver.js";
import { ConfigError, LlmTermsNotAcceptedError } from "../src/core/errors.js";
import { loadLlmConfig } from "../src/server/config.js";
import { loadDotenvFiles } from "../src/server/env.js";
import { createEvrenClient } from "../src/server/adapters/evren/client.js";
import { createLogger } from "../src/server/adapters/log.js";
import { systemClock } from "../src/server/adapters/clock.js";

loadDotenvFiles();

async function main() {
  const prompt = process.argv
    .slice(2)
    .filter((a) => a !== "--")
    .join(" ")
    .trim();
  if (!prompt) {
    console.error("Usage: npm run author -- <prompt>");
    console.error('Example: npm run author -- "Explain JavaScript promises"');
    process.exit(1);
  }

  const llm = createEvrenClient({
    config: loadLlmConfig(),
    logger: createLogger(),
    clock: systemClock,
  });

  console.log(`\nGenerating explainer for: "${prompt}"\n`);
  let last = 0;
  const raw = await generateExplainerXml(llm, prompt, {
    onProgress: ({ contentChars, reasoningChars }) => {
      const now = Date.now();
      if (now - last < 1000) return;
      last = now;
      process.stdout.write(`\r  thinking ${reasoningChars} chars, answer ${contentChars} chars   `);
    },
  });
  console.log("\n\n✓ Generation complete");

  const result = await repairXml(llm, checkXml(raw), 2, (msg) => console.log(`↻ ${msg}`));

  if (!result.valid) {
    const failed = join(process.cwd(), "author-failed.xml");
    writeFileSync(failed, result.xml, "utf-8");
    console.error(`\n✗ The model's markup still has errors after repair:\n  ${result.error}`);
    console.error(`  Not saved to explainers/. Last attempt written to ${failed}. Try again or switch EVREN_MODEL.`);
    process.exit(1);
  }

  console.log(
    result.warnings.length
      ? `✓ Markup check passed with ${result.warnings.length} warning(s)`
      : "✓ Markup check passed",
  );
  for (const w of result.warnings) console.warn(`  warning ${w}`);

  const saved = await saveExplainer({ xml: result.xml });
  const name = saved.filename.replace(/\.xml$/, "");
  console.log(`✓ Saved to: ${saved.path}`);
  console.log("\nNext steps:");
  console.log(`  npm run voice -- --file ${name}`);
  console.log(`  npm run dev   →  http://localhost:5173/?file=${encodeURIComponent(name)}`);
}

main().catch((err) => {
  if (err instanceof ConfigError) {
    console.error(`\n✗ Configuration problem: ${err.message}`);
    process.exit(1);
  }
  if (err instanceof LlmTermsNotAcceptedError) {
    console.error(`\n✗ ${err.message}`);
    console.error("  Accept the terms yourself in the EVREN portal, check with `npm run evren:check`, then run again.");
    process.exit(1);
  }
  console.error(`\n✗ ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
