import { join } from "node:path";
import type { TtsEngine } from "../../tts/engine";
import { isAppError } from "../../../core/errors";
import type { ArtifactStore, Logger, PipelineContext, PipelineStage, TtsProviderId } from "../../../core/ports";
import { parseExplainer } from "../../../markup/parse";
import { VOICE_STAGING_DIR } from "../../voice/paths";
import { synthesizeExplainer } from "../../voice/synthesize";
import type { SynthesizedArtifact } from "../types";

export interface SynthesizeStageDeps {
  artifacts: ArtifactStore;
  engine: TtsEngine;

  fallbackEngine?: TtsEngine;
  logger: Logger;

  voiceDir?: string;
  timingToleranceS?: number;

  force?: boolean;
}

export class SynthesizeStage implements PipelineStage<string, SynthesizedArtifact> {
  readonly name = "tts" as const;

  constructor(private readonly deps: SynthesizeStageDeps) {}

  async run(xml: string, ctx: PipelineContext): Promise<SynthesizedArtifact> {
    const explainerPath = await this.deps.artifacts.writeExplainer(ctx.jobId, xml);
    ctx.signal.throwIfAborted();
    const explainer = parseExplainer(xml);
    const voiceDir = this.deps.voiceDir ?? join(process.cwd(), VOICE_STAGING_DIR);
    const synth = (engine: TtsEngine) =>
      synthesizeExplainer(explainer, {
        engine,
        voiceDir,
        logger: ctx.log,
        signal: ctx.signal,
        timingToleranceS: this.deps.timingToleranceS,
        force: this.deps.force,
        voice: ctx.runtime?.voice,
        onProgress: (done, total) => {
          ctx.signal.throwIfAborted();
          ctx.report({ stage: "tts", done, total });
        },
      });
    let used = this.deps.engine;
    let result;
    try {
      result = await synth(used);
    } catch (error) {
      const fallback = this.deps.fallbackEngine;
      if (!fallback || ctx.signal.aborted) throw error;
      ctx.log.warn("tts.fallback", {
        from: used.name,
        to: fallback.name,
        code: isAppError(error) ? error.code : "UNKNOWN",
      });
      ctx.cost?.markFallback();

      used = fallback;
      result = await synth(used);
    }
    const { entries, quotaWeight } = result;
    const seconds = Object.values(entries).reduce((sum, e) => sum + e.duration, 0);
    ctx.cost?.recordTts({ provider: providerOf(used), seconds, quotaWeight });
    return { xml, explainerPath, entries };
  }
}

function providerOf(engine: TtsEngine): TtsProviderId {
  return engine.name === "evren" || engine.name === "azure" ? engine.name : "fake";
}
