import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "../../core/ports";
import type { StoragePort } from "../../core/ports/storage";
import type { VoiceEntry, VoiceManifest } from "../../timeline/voice";
import type { Transcoder } from "../audio/transcode";

export interface PublishJobOptions {
  jobId: string;
  storage: StoragePort;
  transcoder: Transcoder;
  explainerXml: string;

  manifest: VoiceManifest;
  voiceDir: string;
  signal?: AbortSignal;
  logger: Logger;

  durationS?: number;
}

export interface PublishJobResult {
  artifactPrefix: string;
  explainerKey: string;
  manifestKey: string;
  audioKeys: string[];
  durationS: number;
}

const NO_CACHE = "no-cache";
const IMMUTABLE = "public, max-age=31536000, immutable";

export function readJobVoiceManifest(voiceDir: string, keys: Iterable<string>): VoiceManifest {
  const path = join(voiceDir, "manifest.json");
  const entries: Record<string, VoiceEntry> = {};
  if (!existsSync(path)) return { version: 1, entries };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { version: 1, entries };
  }
  const all =
    typeof raw === "object" && raw !== null ? (raw as { entries?: Record<string, VoiceEntry> }).entries : undefined;
  if (!all) return { version: 1, entries };
  for (const k of keys) if (Object.hasOwn(all, k)) entries[k] = all[k];
  return { version: 1, entries };
}

export async function publishJob(opts: PublishJobOptions): Promise<PublishJobResult> {
  const { storage, signal, logger } = opts;
  const artifactPrefix = `jobs/${opts.jobId}`;
  const explainerKey = `${artifactPrefix}/explainer.xml`;
  const manifestKey = `${artifactPrefix}/voice-manifest.json`;
  const check = (): void => {
    if (signal?.aborted) throw signal.reason;
  };

  check();
  await storage.put(explainerKey, new TextEncoder().encode(opts.explainerXml), {
    contentType: "application/xml",
    visibility: "private",
    cacheControl: NO_CACHE,
  });

  const audioKeys: string[] = [];
  const outEntries: Record<string, VoiceEntry> = {};
  let durationS = 0;
  let transcoded = 0;
  let reused = 0;
  for (const [key, entry] of Object.entries(opts.manifest.entries)) {
    check();
    const objectKey = audioKey(key, opts.transcoder.ext, opts.transcoder.bitrateKbps);
    if (await storage.exists(objectKey, "public")) {
      reused++;
    } else {
      const res = await opts.transcoder.transcode(join(opts.voiceDir, entry.audio), signal);
      check();
      await storage.put(objectKey, res.bytes, {
        contentType: res.contentType,
        visibility: "public",
        cacheControl: IMMUTABLE,
      });
      transcoded++;
    }
    audioKeys.push(objectKey);
    outEntries[key] = { ...entry, audio: storage.publicUrl(objectKey) };
    durationS += entry.duration;
  }

  check();
  const manifest: VoiceManifest = { version: 1, entries: outEntries };
  await storage.put(manifestKey, new TextEncoder().encode(JSON.stringify(manifest)), {
    contentType: "application/json",
    visibility: "private",
    cacheControl: NO_CACHE,
  });
  logger.info("Job published", { jobId: opts.jobId, lines: audioKeys.length, transcoded, reused });
  return {
    artifactPrefix,
    explainerKey,
    manifestKey,
    audioKeys,
    durationS: opts.durationS ?? Math.round(durationS * 1000) / 1000,
  };
}

export function audioKey(key: string, ext: string, bitrateKbps?: number): string {
  return bitrateKbps === undefined ? `voice/${key}.${ext}` : `voice/${key}-${bitrateKbps}.${ext}`;
}
