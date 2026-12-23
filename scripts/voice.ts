import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseExplainer } from "../src/markup/parse";
import { systemClock } from "../src/server/adapters/clock";
import { createLogger } from "../src/server/adapters/log";
import { createEvrenSpeechClient } from "../src/server/adapters/evren/speech";
import { loadTtsConfig } from "../src/server/config";
import { loadDotenvFiles } from "../src/server/env";
import { EvrenTtsEngine } from "../src/server/tts/evren-engine";
import { VOICE_STAGING_DIR } from "../src/server/voice/paths";
import { synthesizeExplainer } from "../src/server/voice/synthesize";
import { explainerNames, resolveExplainer, ROOT } from "./explainers";

function option(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

loadDotenvFiles();

const logger = createLogger();

async function main() {
  const valueFlags = new Set(["--file", "--out"]);
  const positional = process.argv.slice(2).find((a, i, all) => !a.startsWith("--") && !valueFlags.has(all[i - 1]));
  const fileOption = option("file") ?? positional;
  const files = fileOption
    ? [resolveExplainer(fileOption).path]
    : explainerNames().map((n) => resolveExplainer(n).path);
  if (!files.length) throw new Error("No explainers found in explainers/");
  const voiceDir = resolve(option("out") ?? join(ROOT, VOICE_STAGING_DIR));
  const config = loadTtsConfig();
  const engine = new EvrenTtsEngine(createEvrenSpeechClient({ config, logger, clock: systemClock }), {
    voice: config.voice,
    concurrency: config.concurrency,
    sentenceGapS: config.sentenceGapS,
    logger,
  });
  const force = process.argv.includes("--force");

  for (const file of files) {
    console.log(relative(ROOT, file));
    await synthesizeExplainer(parseExplainer(readFileSync(file, "utf8")), {
      engine,
      voiceDir,
      logger,
      force,
      timingToleranceS: config.timingToleranceS,
    });
  }
  console.log(`Wrote ${join(voiceDir, "manifest.json")}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
