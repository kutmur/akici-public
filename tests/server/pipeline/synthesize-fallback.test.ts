import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TtsUnavailableError } from "../../../src/core/errors";
import type { CostRecorder, PipelineContext } from "../../../src/core/ports";
import { nullLogger } from "../../../src/server/adapters/log";
import { SynthesizeStage } from "../../../src/server/pipeline/stages/synthesize";
import type { SynthesisJob, SynthesisResult, TtsEngine } from "../../../src/server/tts/engine";
import { silentWav } from "../../../src/server/tts/wav";
import type { VoiceManifest } from "../../../src/timeline/voice";
import { tempDir } from "../../support/tmp";

const temps: Array<ReturnType<typeof tempDir>> = [];
afterEach(() => temps.splice(0).forEach((t) => t.cleanup()));

const WORDS = ["alfa", "beta", "gama", "delta", "epsilon", "zeta", "eta", "teta", "iota", "kappa"];
const XML = `<item anchor="intro" title="T" text="x"></item>\n${WORDS.map(
  (w) => `<say lang="tr-TR" title="${w}" text="Merhaba ${w}."/>`,
).join("\n")}`;

function engine(
  name: string,
  failOnCall?: number,
  err: unknown = new TtsUnavailableError("down"),
): TtsEngine & { calls: number } {
  const e = {
    name,
    extension: "wav",
    calls: 0,
    async voiceFor() {
      return `${name}-voice`;
    },
    async synthesize(jobs: SynthesisJob[]): Promise<SynthesisResult[]> {
      e.calls++;
      if (e.calls === failOnCall) throw err;
      return jobs.map((job) => {
        writeFileSync(job.outFile, silentWav(1));
        const words = job.text.split(" ");
        let pos = 0;
        const events = words.map((w, i) => {
          const ev = { charStart: pos, charEnd: pos + w.length, start: i / words.length, end: (i + 1) / words.length };
          pos += w.length + 1;
          return ev;
        });
        return { voice: `${name}-voice`, duration: 1, events };
      });
    },
  };
  return e;
}

function setup(opts: { primary: TtsEngine; fallback?: TtsEngine; signal?: AbortSignal }) {
  const t = tempDir("synth-fb");
  temps.push(t);
  const cost = {
    recordTts: vi.fn(),
    markFallback: vi.fn(),
    recordLlm: vi.fn(),
    recordAttempt: vi.fn(),
    snapshot: vi.fn(),
  } satisfies CostRecorder;
  const ctx: PipelineContext = {
    jobId: "j1",
    signal: opts.signal ?? new AbortController().signal,
    report() {},
    log: nullLogger,
    cost,
  };
  const artifacts = { writeExplainer: async () => join(t.dir, "e.xml") } as never;
  const stage = new SynthesizeStage({
    artifacts,
    engine: opts.primary,
    fallbackEngine: opts.fallback,
    logger: nullLogger,
    voiceDir: t.dir,
  });
  const manifest = () => JSON.parse(readFileSync(join(t.dir, "manifest.json"), "utf8")) as VoiceManifest;
  return { stage, ctx, cost, manifest };
}

describe("SynthesizeStage fallback", () => {
  it("uses the fallback for the whole job when the primary fails at once", async () => {
    const s = setup({ primary: engine("evren", 1), fallback: engine("azure") });
    const out = await s.stage.run(XML, s.ctx);
    const engines = Object.values(out.entries).map((e) => e.engine);
    expect(engines).toHaveLength(10);
    expect(new Set(engines)).toEqual(new Set(["azure"]));
    expect(s.cost.markFallback).toHaveBeenCalledTimes(1);
    expect(s.cost.recordTts).toHaveBeenCalledWith({ provider: "azure", seconds: 10 });
  });

  it("re-synthesizes everything on the fallback when the primary fails midway", async () => {
    const primary = engine("evren", 2);
    const s = setup({ primary, fallback: engine("azure") });
    const out = await s.stage.run(XML, s.ctx);
    expect(primary.calls).toBe(2);
    expect(new Set(Object.values(out.entries).map((e) => e.engine))).toEqual(new Set(["azure"]));
    const m = s.manifest();
    expect(Object.values(m.entries).filter((e) => e.engine === "evren")).toHaveLength(0);
  });

  it("propagates the error without a fallback", async () => {
    const s = setup({ primary: engine("evren", 1) });
    await expect(s.stage.run(XML, s.ctx)).rejects.toMatchObject({ code: "TTS_UNAVAILABLE" });
    expect(s.cost.markFallback).not.toHaveBeenCalled();
    expect(s.cost.recordTts).not.toHaveBeenCalled();
  });

  it("does not fall back after a caller abort", async () => {
    const ac = new AbortController();
    const fallback = engine("azure");
    const primary = engine("evren", 1, new Error("aborted"));
    const s = setup({ primary, fallback, signal: ac.signal });
    ac.abort(new Error("aborted"));
    await expect(s.stage.run(XML, s.ctx)).rejects.toThrow();
    expect(fallback.calls).toBe(0);
    expect(s.cost.markFallback).not.toHaveBeenCalled();
  });

  it("records primary cost without marking a fallback on success", async () => {
    const s = setup({ primary: engine("evren"), fallback: engine("azure") });
    await s.stage.run(XML, s.ctx);
    expect(s.cost.markFallback).not.toHaveBeenCalled();
    expect(s.cost.recordTts).toHaveBeenCalledWith({ provider: "evren", seconds: 10 });
  });
});
