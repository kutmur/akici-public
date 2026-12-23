import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { systemClock } from "../src/server/adapters/clock";
import { createLogger } from "../src/server/adapters/log";
import { createEvrenSpeechClient } from "../src/server/adapters/evren/speech";
import { createTranscoder, ffmpegAvailable } from "../src/server/audio/transcode";
import { loadTtsConfig } from "../src/server/config";
import { loadDotenvFiles } from "../src/server/env";
import { ROOT } from "./explainers";
import { PREVIEW_BITRATE_KBPS, displayName, parsePreviewArgs, previewPath, previewText } from "./voices/preview";

loadDotenvFiles();

async function main() {
  const args = parsePreviewArgs(process.argv.slice(2));
  if (!(await ffmpegAvailable())) throw new Error("ffmpeg is not available (ffmpeg-static).");
  const config = loadTtsConfig();
  const client = createEvrenSpeechClient({ config, logger: createLogger(), clock: systemClock });
  const transcoder = createTranscoder({ format: "mp3", bitrateKbps: PREVIEW_BITRATE_KBPS, concurrency: 1 });

  for (const id of args.voices) {
    const out = resolve(previewPath(ROOT, id));
    if (existsSync(out) && !args.force) {
      console.log(`${id}: exists, skipped (use --force)`);
      continue;
    }
    const wav = await client.synthesize({ text: previewText(displayName(id)), voice: id });
    const mp3 = await transcoder.transcode(wav.audio);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, mp3.bytes);
    console.log(`${id}: ${mp3.bytes.length} bytes -> ${out}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
