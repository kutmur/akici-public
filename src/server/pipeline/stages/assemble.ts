import { TimingAlignmentError } from "../../../core/errors";
import type { PipelineContext, PipelineStage } from "../../../core/ports";
import { parseExplainer } from "../../../markup/parse";
import { compileTimeline } from "../../../timeline/compile";
import type { SayAudio } from "../../../timeline/voice";
import { cleanTitle } from "../title";
import { entryForSay } from "../voice-lookup";
import type { AssembledArtifact, SynthesizedArtifact } from "../types";

export class AssembleStage implements PipelineStage<SynthesizedArtifact, AssembledArtifact> {
  readonly name = "assembling" as const;

  async run(input: SynthesizedArtifact, ctx: PipelineContext): Promise<AssembledArtifact> {
    ctx.report({ stage: "assembling", detail: "compiling timeline" });
    const explainer = parseExplainer(input.xml);
    const audio: SayAudio[] = explainer.slides
      .flatMap((s) => s.says)
      .map((say) => {
        const entry = entryForSay(input.entries, say);
        if (!entry) throw new TimingAlignmentError(`No synthesized audio for say "${say.title}".`);
        return { words: entry.words, duration: entry.duration, audioUrl: entry.audio };
      });
    try {
      const timeline = compileTimeline(explainer, audio);
      return { ...input, name: cleanTitle(explainer.title), duration: timeline.duration };
    } catch (e) {
      if (e instanceof TimingAlignmentError) throw e;
      throw new TimingAlignmentError(e instanceof Error ? e.message : "The timeline could not be compiled.", {
        cause: e,
      });
    }
  }
}
