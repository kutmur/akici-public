import { tempDir } from "../../support/tmp";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import type { SynthesisJob, SynthesisResult, TtsEngine } from "../../../src/server/tts/engine";
import { silentWav } from "../../../src/server/tts/wav";
import { TimingAlignmentError } from "../../../src/core/errors";
import { parseExplainer } from "../../../src/markup/parse";
import { nullLogger } from "../../../src/server/adapters/log";
import { synthesizeExplainer } from "../../../src/server/voice/synthesize";
import { spokenText } from "../../../src/timeline/tts-text";
import type { VoiceManifest } from "../../../src/timeline/voice";
import { voiceKey } from "../../../src/timeline/voice-key";

const XML = (say: string) => `
<item anchor="intro" title="T" text="x"></item>
<say lang="tr-TR" title="a" text="${say}"/>`;

class FakeEngine implements TtsEngine {
  readonly name = "fake";
  readonly extension = "wav";
  jobs: SynthesisJob[] = [];
  constructor(
    private readonly shape: (job: SynthesisJob) => { duration: number; endAt?: number } = () => ({ duration: 2 }),
  ) {}
  voice = "v";
  async voiceFor() {
    return this.voice;
  }
  async synthesize(jobs: SynthesisJob[]): Promise<SynthesisResult[]> {
    this.jobs.push(...jobs);
    return jobs.map((job) => {
      const { duration, endAt } = this.shape(job);
      writeFileSync(job.outFile, silentWav(Math.max(duration, 0.1)));
      const words = job.text.split(" ");
      let pos = 0;
      const step = (endAt ?? duration) / words.length;
      const events = words.map((w, i) => {
        const e = { charStart: pos, charEnd: pos + w.length, start: i * step, end: (i + 1) * step };
        pos += w.length + 1;
        return e;
      });
      return { voice: this.voice, duration, events };
    });
  }
}

let dir: string;
const temps: Array<ReturnType<typeof tempDir>> = [];
const newTemp = () => {
  const t = tempDir("synth");
  temps.push(t);
  return t.dir;
};
beforeEach(() => {
  dir = newTemp();
});
afterEach(() => temps.splice(0).forEach((t) => t.cleanup()));

const manifestOf = (d: string): VoiceManifest => JSON.parse(readFileSync(join(d, "manifest.json"), "utf8"));

describe("synthesizeExplainer", () => {
  it("synthesizes, keys by the spoken text and hands engines the spoken words", async () => {
    const engine = new FakeEngine();
    const ex = parseExplainer(XML("Merhaba dünya."));
    const progress: Array<[number, number]> = [];
    const { entries, manifest } = await synthesizeExplainer(ex, {
      engine,
      voiceDir: dir,
      logger: nullLogger,
      onProgress: (d, t) => progress.push([d, t]),
    });
    const key = voiceKey("tr-TR", spokenText("Merhaba dünya."));
    expect(Object.keys(entries)).toEqual([key]);
    expect(engine.jobs[0].text).toBe("Merhaba dünya.");
    expect(entries[key].words).toHaveLength(2);
    expect(manifest.entries[key]).toEqual(manifestOf(dir).entries[key]);
    expect(progress).toEqual([
      [0, 1],
      [1, 1],
    ]);
  });

  it("hits the cache on a second run, misses when the text or voice changes or with force", async () => {
    const engine = new FakeEngine();
    const run = (say: string, force = false) =>
      synthesizeExplainer(parseExplainer(XML(say)), { engine, voiceDir: dir, logger: nullLogger, force });
    await run("Merhaba dünya.");
    expect(engine.jobs).toHaveLength(1);
    await run("Merhaba dünya.");
    expect(engine.jobs).toHaveLength(1);
    await run("Merhaba herkes.");
    expect(engine.jobs).toHaveLength(2);
    engine.voice = "w";
    await run("Merhaba herkes.");
    expect(engine.jobs).toHaveLength(3);
    await run("Merhaba herkes.", true);
    expect(engine.jobs).toHaveLength(4);
    expect(Object.keys(manifestOf(dir).entries)).toHaveLength(2);
  });

  it("keeps tag-free lines on their historical key (spoken words joined by spaces)", async () => {
    const { entries } = await synthesizeExplainer(parseExplainer(XML("[Merhaba](#intro) dünya.")), {
      engine: new FakeEngine(),
      voiceDir: dir,
      logger: nullLogger,
    });
    expect(Object.keys(entries)).toEqual([voiceKey("tr-TR", "Merhaba dünya.")]);
  });

  it("writes the manifest atomically: no temp files remain", async () => {
    await synthesizeExplainer(parseExplainer(XML("Merhaba dünya.")), {
      engine: new FakeEngine(),
      voiceDir: dir,
      logger: nullLogger,
    });
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(existsSync(join(dir, "manifest.json"))).toBe(true);
  });

  it("warns when the last word ends far from the audio end, and throws when it overruns", async () => {
    const warnings: string[] = [];
    const logger = { ...nullLogger, warn: (m: string) => warnings.push(m) };
    await synthesizeExplainer(parseExplainer(XML("Merhaba dünya.")), {
      engine: new FakeEngine(() => ({ duration: 5, endAt: 2 })),
      voiceDir: dir,
      logger,
    });
    expect(warnings.some((m) => m.includes("far from the end"))).toBe(true);

    const bad = new FakeEngine();

    bad.synthesize = async (jobs) =>
      jobs.map((job) => {
        writeFileSync(job.outFile, silentWav(1));
        return {
          voice: "v",
          duration: 1,
          events: [
            { charStart: 0, charEnd: 7, start: 0, end: 0.5 },
            { charStart: 8, charEnd: 13, start: 3, end: 4 },
          ],
        };
      });
    await expect(
      synthesizeExplainer(parseExplainer(XML("Merhaba dünya.")), {
        engine: bad,
        voiceDir: newTemp(),
        logger: nullLogger,
      }),
    ).rejects.toBeInstanceOf(TimingAlignmentError);
  });

  it("rejects zero duration", async () => {
    await expect(
      synthesizeExplainer(parseExplainer(XML("Merhaba dünya.")), {
        engine: new FakeEngine(() => ({ duration: 0 })),
        voiceDir: dir,
        logger: nullLogger,
      }),
    ).rejects.toBeInstanceOf(TimingAlignmentError);
  });

  it("starts from an empty manifest with a warning when manifest.json is corrupt", async () => {
    writeFileSync(join(dir, "manifest.json"), "{not json");
    const warnings: string[] = [];
    const logger = { ...nullLogger, warn: (m: string) => warnings.push(m) };
    const engine = new FakeEngine();
    const { entries } = await synthesizeExplainer(parseExplainer(XML("Merhaba dünya.")), {
      engine,
      voiceDir: dir,
      logger,
    });
    expect(warnings.some((m) => m.includes("manifest"))).toBe(true);
    expect(engine.jobs).toHaveLength(1);
    expect(Object.keys(entries)).toHaveLength(1);
    expect(Object.keys(manifestOf(dir).entries)).toHaveLength(1);
  });

  it("persists lines that succeeded before a validation failure aborts the run", async () => {
    const engine = new FakeEngine((job) => (job.text.startsWith("Kötü") ? { duration: 1, endAt: 5 } : { duration: 2 }));
    const xml = `
<item anchor="intro" title="T" text="x"></item>
<say lang="tr-TR" title="a" text="İyi satır."/>
<say lang="tr-TR" title="b" text="Kötü satır."/>`;
    await expect(
      synthesizeExplainer(parseExplainer(xml), { engine, voiceDir: dir, logger: nullLogger }),
    ).rejects.toBeInstanceOf(TimingAlignmentError);
    const m = manifestOf(dir);
    expect(Object.keys(m.entries)).toEqual([voiceKey("tr-TR", "İyi satır.")]);
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});
