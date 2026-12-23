import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Transcoder } from "../../../src/server/audio/transcode";
import { nullLogger } from "../../../src/server/adapters/log";
import { publishJob, readJobVoiceManifest } from "../../../src/server/publish/publish";
import { LocalStorage } from "../../../src/server/storage/local";
import type { VoiceEntry, VoiceManifest } from "../../../src/timeline/voice";
import { tempDir } from "../../support/tmp";

function entry(key: string, duration: number): VoiceEntry {
  return {
    audio: `${key}.wav`,
    words: [{ start: 0, end: duration }],
    duration,
    engine: "fake",
    voice: "v",
    lang: "tr-TR",
    text: `t ${key}`,
  };
}

class FakeTranscoder implements Transcoder {
  readonly ext = "mp3";
  readonly contentType = "audio/mpeg";
  paths: string[] = [];
  onCall?: () => void;
  async transcode(wav: Uint8Array | string) {
    this.paths.push(String(wav));
    this.onCall?.();
    return { bytes: new Uint8Array([9, 9]), contentType: this.contentType, ext: this.ext };
  }
}

describe("publishJob", () => {
  let tmp: ReturnType<typeof tempDir>;
  let storage: LocalStorage;
  let voiceDir: string;
  const manifest: VoiceManifest = { version: 1, entries: { aaa: entry("aaa", 1.5), bbb: entry("bbb", 2) } };
  beforeEach(() => {
    tmp = tempDir("publish");
    storage = new LocalStorage({ dir: join(tmp.dir, "st"), publicPrefix: "/files", signingSecret: "s" });
    voiceDir = join(tmp.dir, "voice");
    mkdirSync(voiceDir);
  });
  afterEach(() => tmp.cleanup());

  const base = () => ({ jobId: "j1", storage, voiceDir, explainerXml: "<explainer/>", logger: nullLogger });

  it("uploads the explainer, audio and a manifest with absolute public URLs", async () => {
    const tr = new FakeTranscoder();
    const r = await publishJob({ ...base(), transcoder: tr, manifest });
    expect(r).toEqual({
      artifactPrefix: "jobs/j1",
      explainerKey: "jobs/j1/explainer.xml",
      manifestKey: "jobs/j1/voice-manifest.json",
      audioKeys: ["voice/aaa.mp3", "voice/bbb.mp3"],
      durationS: 3.5,
    });
    expect(tr.paths).toEqual([join(voiceDir, "aaa.wav"), join(voiceDir, "bbb.wav")]);
    const xml = await storage.getBytes("jobs/j1/explainer.xml", "private");
    expect(new TextDecoder().decode(xml!)).toBe("<explainer/>");
    expect(await storage.exists("jobs/j1/explainer.xml", "public")).toBe(false);
    expect(await storage.exists("jobs/j1/voice-manifest.json", "public")).toBe(false);
    expect(await storage.exists("voice/aaa.mp3", "public")).toBe(true);
    const out = JSON.parse(
      new TextDecoder().decode((await storage.getBytes("jobs/j1/voice-manifest.json", "private"))!),
    );
    expect(out.version).toBe(1);
    expect(out.entries.aaa).toEqual({ ...manifest.entries.aaa, audio: "/files/voice/aaa.mp3" });
  });

  it("does not re-transcode audio that already exists", async () => {
    await storage.put("voice/aaa.mp3", new Uint8Array([1]), { contentType: "audio/mpeg", visibility: "public" });
    const tr = new FakeTranscoder();
    const r = await publishJob({ ...base(), transcoder: tr, manifest, durationS: 10 });
    expect(tr.paths).toEqual([join(voiceDir, "bbb.wav")]);
    expect(r.audioKeys).toEqual(["voice/aaa.mp3", "voice/bbb.mp3"]);
    expect(r.durationS).toBe(10);
    expect(Array.from((await storage.getBytes("voice/aaa.mp3", "public"))!)).toEqual([1]);
  });

  it("puts the bitrate in the audio key so a bitrate change never reuses old files", async () => {
    class Bitrate extends FakeTranscoder {
      constructor(readonly bitrateKbps: number) {
        super();
      }
    }
    await storage.put("voice/aaa-48.mp3", new Uint8Array([1]), { contentType: "audio/mpeg", visibility: "public" });
    const low = new Bitrate(48);
    const r48 = await publishJob({ ...base(), transcoder: low, manifest });
    expect(r48.audioKeys).toEqual(["voice/aaa-48.mp3", "voice/bbb-48.mp3"]);
    expect(low.paths).toEqual([join(voiceDir, "bbb.wav")]);
    const high = new Bitrate(96);
    const r96 = await publishJob({ ...base(), transcoder: high, manifest });
    expect(r96.audioKeys).toEqual(["voice/aaa-96.mp3", "voice/bbb-96.mp3"]);
    expect(high.paths).toEqual([join(voiceDir, "aaa.wav"), join(voiceDir, "bbb.wav")]);
    const out = JSON.parse(
      new TextDecoder().decode((await storage.getBytes("jobs/j1/voice-manifest.json", "private"))!),
    );
    expect(out.entries.aaa.audio).toBe("/files/voice/aaa-96.mp3");
  });

  it("stops between uploads when aborted", async () => {
    const tr = new FakeTranscoder();
    const ac = new AbortController();
    tr.onCall = () => ac.abort(new Error("cancelled"));
    await expect(publishJob({ ...base(), transcoder: tr, manifest, signal: ac.signal })).rejects.toThrow("cancelled");
    expect(tr.paths).toHaveLength(1);
    expect(await storage.exists("jobs/j1/voice-manifest.json", "public")).toBe(false);
    expect(await storage.exists("voice/bbb.mp3", "public")).toBe(false);
  });
});

describe("readJobVoiceManifest", () => {
  it("extracts only the requested keys and tolerates a missing manifest", () => {
    const tmp = tempDir("jobman");
    try {
      expect(readJobVoiceManifest(tmp.dir, ["a"])).toEqual({ version: 1, entries: {} });
      const all: VoiceManifest = { version: 1, entries: { a: entry("a", 1), b: entry("b", 2) } };
      writeFileSync(join(tmp.dir, "manifest.json"), JSON.stringify(all));
      expect(readJobVoiceManifest(tmp.dir, ["a", "zzz"])).toEqual({ version: 1, entries: { a: all.entries.a } });
      writeFileSync(join(tmp.dir, "manifest.json"), "{bad");
      expect(readJobVoiceManifest(tmp.dir, ["a"]).entries).toEqual({});
    } finally {
      tmp.cleanup();
    }
  });
});
