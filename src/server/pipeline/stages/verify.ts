import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { wavDuration } from "../../tts/wav";
import { ReadinessError } from "../../../core/errors";
import type { ArtifactStore, PipelineContext, PipelineStage } from "../../../core/ports";
import { lintExplainer, PIPELINE_LINT } from "../../../markup/lint";
import { parseExplainer } from "../../../markup/parse";
import { compileTimeline } from "../../../timeline/compile";
import { parseNarration } from "../../../timeline/narration";
import type { SayAudio, VoiceManifest } from "../../../timeline/voice";
import type { AssembledArtifact, PipelineResult, SceneChecker } from "../types";
import { noopSceneChecker } from "../types";
import { keyForSay } from "../voice-lookup";
import { VOICE_STAGING_DIR } from "../../voice/paths";

const EPSILON = 0.02;

export interface VerifyStageDeps {
  artifacts: ArtifactStore;
  voiceDir?: string;
  sceneChecker?: SceneChecker;

  timingToleranceS?: number;
}

export class VerifyStage implements PipelineStage<AssembledArtifact, PipelineResult> {
  readonly name = "verifying" as const;

  constructor(private readonly deps: VerifyStageDeps) {}

  async run(input: AssembledArtifact, ctx: PipelineContext): Promise<PipelineResult> {
    ctx.report({ stage: "verifying", detail: "checking readiness" });
    const failures: string[] = [];
    ctx.signal.throwIfAborted();
    const voiceDir = this.deps.voiceDir ?? join(process.cwd(), VOICE_STAGING_DIR);
    const tolerance = this.deps.timingToleranceS ?? 0.5;

    let xml: string | undefined;
    if (!existsSync(input.explainerPath)) failures.push("The explainer file does not exist.");
    try {
      xml = await this.deps.artifacts.readExplainer(ctx.jobId);
    } catch {
      failures.push("The explainer file could not be read.");
    }

    if (xml !== undefined) {
      try {
        const explainer = parseExplainer(xml);
        if (!explainer.slides.length) failures.push("The explainer has no slides.");
        for (const i of lintExplainer(explainer, PIPELINE_LINT).filter((i) => i.level === "error"))
          failures.push(`Lint error [${i.slide}]: ${i.message}`);

        const manifest = readManifest(voiceDir, failures);
        const audio: SayAudio[] = [];
        for (const say of explainer.slides.flatMap((s) => s.says)) {
          ctx.signal.throwIfAborted();

          const key = keyForSay(say);
          const entry = input.entries[key] ?? manifest?.entries[key];
          const label = `Say "${say.title}"`;
          if (!entry) {
            failures.push(`${label}: no voice entry.`);
            continue;
          }
          const wavPath = join(voiceDir, entry.audio);
          let duration = 0;
          try {
            duration = wavDuration(readFileSync(wavPath));
          } catch {
            failures.push(`${label}: audio file ${entry.audio} is missing or unreadable.`);
          }
          if (existsSync(wavPath) && !(duration > 0)) failures.push(`${label}: audio has no duration.`);
          const expected = parseNarration(say.text).words.length;
          if (entry.words.length !== expected)
            failures.push(`${label}: ${entry.words.length} word timings for ${expected} words.`);
          const limit = Math.max(duration, entry.duration) + tolerance;
          let prevEnd = 0;
          for (const w of entry.words) {
            if (w.start < prevEnd - EPSILON || w.end < w.start || w.start < 0) {
              failures.push(`${label}: word timings are not monotonic.`);
              break;
            }
            if (w.end > limit) {
              failures.push(`${label}: a word ends at ${w.end}s, after the audio (${duration}s).`);
              break;
            }
            prevEnd = w.end;
          }
          audio.push({ words: entry.words, duration: entry.duration, audioUrl: entry.audio });
        }

        if (!failures.length) {
          try {
            const timeline = compileTimeline(explainer, audio);
            if (!(timeline.duration > 0)) failures.push("The timeline has no duration.");
          } catch (e) {
            failures.push(`The timeline does not compile: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      } catch (e) {
        failures.push(`The explainer could not be parsed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    ctx.signal.throwIfAborted();
    failures.push(...(await (this.deps.sceneChecker ?? noopSceneChecker).check(ctx.jobId, ctx.signal)));
    ctx.signal.throwIfAborted();

    if (failures.length) {
      throw new ReadinessError(`The explainer is not ready: ${failures.length} problem(s) found.`, failures);
    }
    return { explainerPath: input.explainerPath, name: input.name };
  }
}

function readManifest(voiceDir: string, failures: string[]): VoiceManifest | undefined {
  try {
    const m = JSON.parse(readFileSync(join(voiceDir, "manifest.json"), "utf8")) as VoiceManifest;
    if (m?.version !== 1) throw new Error("bad version");
    return m;
  } catch {
    failures.push("The voice manifest is missing or unreadable.");
    return undefined;
  }
}
