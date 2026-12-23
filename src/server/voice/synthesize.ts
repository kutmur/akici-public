import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TimingAlignmentError } from "../../core/errors";
import type { Logger } from "../../core/ports";
import type { Explainer } from "../../markup/types";
import type { SynthesisJob, TtsEngine } from "../tts/engine";
import { alignWords } from "../../timeline/align";
import { spokenText } from "../../timeline/tts-text";
import type { VoiceEntry, VoiceManifest } from "../../timeline/voice";
import { voiceKey } from "../../timeline/voice-key";

export interface SynthesizeDeps {
  engine: TtsEngine;
  voiceDir: string;
  signal?: AbortSignal;
  logger: Logger;

  voice?: string;

  force?: boolean;
  onProgress?(done: number, total: number): void;

  timingToleranceS?: number;
}

export interface SynthesizeResult {
  manifest: VoiceManifest;

  entries: Record<string, VoiceEntry>;

  quotaWeight?: number;
}

interface Pending {
  job: SynthesisJob;
  words: string[];
}

const BATCH = 8;

export async function synthesizeExplainer(explainer: Explainer, deps: SynthesizeDeps): Promise<SynthesizeResult> {
  const { voiceDir, logger } = deps;
  const engine = deps.engine;
  const tolerance = deps.timingToleranceS ?? 0.5;
  mkdirSync(voiceDir, { recursive: true });
  const manifestPath = join(voiceDir, "manifest.json");
  const manifest = readManifest(manifestPath, logger);

  const keys = new Map<string, string>();
  const pending = new Map<string, Pending>();
  for (const say of explainer.slides.flatMap((s) => s.says)) {
    const spoken = spokenText(say.text);
    const plainKey = voiceKey(say.lang, spoken);
    if (keys.has(plainKey)) continue;
    const voice = await engine.voiceFor(say.lang, deps.voice);
    const key = deps.voice ? voiceKey(`${say.lang}|${voice}`, spoken) : plainKey;
    keys.set(plainKey, key);
    const entry = manifest.entries[key];
    const fresh =
      entry && entry.engine === engine.name && entry.voice === voice && existsSync(join(voiceDir, entry.audio));
    if (fresh && !deps.force) continue;
    pending.set(key, {
      job: {
        text: spoken,
        lang: say.lang,
        outFile: join(voiceDir, `${key}.${engine.extension}`),
        ...(deps.voice ? { voice: deps.voice } : {}),
      },
      words: spoken.split(" "),
    });
  }
  logger.info("Voice cache checked", {
    lines: keys.size,
    cached: keys.size - pending.size,
    toSynthesize: pending.size,
  });

  let done = 0;
  let quotaWeight: number | undefined;
  deps.onProgress?.(0, pending.size);
  const mine = [...pending.keys()];
  for (let from = 0; from < mine.length; from += BATCH) {
    const batch = mine.slice(from, from + BATCH);
    const results = await engine.synthesize(
      batch.map((k) => pending.get(k)!.job),
      deps.signal,
    );
    results.forEach((r, i) => {
      const key = batch[i];
      const { job, words } = pending.get(key)!;
      if (r.quotaWeight !== undefined) quotaWeight = Math.max(quotaWeight ?? 0, r.quotaWeight);
      const entry: VoiceEntry = {
        audio: `${key}.${engine.extension}`,
        words: alignWords(words, r.events, r.duration),
        duration: Math.round(r.duration * 1000) / 1000,
        engine: engine.name,
        voice: r.voice,
        lang: job.lang,
        text: job.text,
      };
      try {
        validateEntry(key, entry, words.length, tolerance, logger);
      } catch (e) {
        writeManifest(manifestPath, manifest);
        throw e;
      }
      manifest.entries[key] = entry;
      logger.info("Line synthesized", { key, duration: entry.duration, words: words.length, engine: engine.name });
    });
    writeManifest(manifestPath, manifest);
    done += batch.length;
    deps.onProgress?.(done, pending.size);
  }
  writeManifest(manifestPath, manifest);

  const entries: Record<string, VoiceEntry> = {};
  for (const [plain, k] of keys) if (manifest.entries[k]) entries[plain] = manifest.entries[k];
  return quotaWeight === undefined ? { manifest, entries } : { manifest, entries, quotaWeight };
}

function readManifest(path: string, logger: Logger): VoiceManifest {
  const empty = (): VoiceManifest => ({ version: 1, entries: {} });
  if (!existsSync(path)) return empty();
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as VoiceManifest;
    if (!parsed || typeof parsed !== "object" || typeof parsed.entries !== "object" || !parsed.entries) {
      throw new Error("not a voice manifest");
    }
    return parsed;
  } catch (e) {
    logger.warn("Voice manifest is unreadable; starting from an empty one", {
      error: e instanceof Error ? e.message : String(e),
    });
    return empty();
  }
}

function validateEntry(key: string, entry: VoiceEntry, wordCount: number, tolerance: number, logger: Logger): void {
  const bad = (msg: string) => new TimingAlignmentError(`Line ${key}: ${msg}`, { code: "TIMING_MISALIGNED" });
  if (!(entry.duration > 0)) throw bad(`audio duration is ${entry.duration}s`);
  if (entry.words.length !== wordCount) throw bad(`${entry.words.length} timings for ${wordCount} words`);
  let prev = 0;
  for (const w of entry.words) {
    if (w.start < prev || w.end < w.start) throw bad("word timings are not in order");
    prev = w.start;
  }
  const last = entry.words[entry.words.length - 1];
  if (!last) return;
  if (last.end > entry.duration + tolerance)
    throw bad(`last word ends at ${last.end}s, after the audio (${entry.duration}s)`);
  if (Math.abs(last.end - entry.duration) > tolerance)
    logger.warn("Last word ends far from the end of the audio", { key, lastEnd: last.end, duration: entry.duration });
}

function writeManifest(path: string, manifest: VoiceManifest): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(manifest, null, 2));
  renameSync(tmp, path);
}
