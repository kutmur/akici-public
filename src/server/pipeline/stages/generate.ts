import { cleanXml } from "../../../author/stream";
import { createAuthorPrompt } from "../../../author/prompt";
import { formatLlmDetail, type LlmDetail } from "../../../core/llm-detail";
import { ProviderUnavailableError } from "../../../core/errors";
import type { Clock, JobInput, LlmClient, PipelineContext, PipelineStage } from "../../../core/ports";

const PROGRESS_INTERVAL_MS = 250;

const HEARTBEAT_MS = 2000;

export class GenerateStage implements PipelineStage<JobInput, string> {
  readonly name = "llm" as const;

  constructor(
    private readonly llm: LlmClient | undefined,
    private readonly clock: Pick<Clock, "now" | "sleep">,

    private readonly forceLanguage: "tr" | "en" | null = null,
  ) {}

  async run(input: JobInput, ctx: PipelineContext): Promise<string> {
    let last = -Infinity;
    let current: LlmDetail = { phase: "waiting" };
    const report = () => ctx.report({ stage: "llm", detail: formatLlmDetail(current) });
    report();

    const beat = new AbortController();
    const stopBeat = () => beat.abort();
    ctx.signal.addEventListener("abort", stopBeat, { once: true });
    const heartbeat = (async () => {
      while (!beat.signal.aborted) {
        try {
          await this.clock.sleep(HEARTBEAT_MS, beat.signal);
        } catch {
          return;
        }
        if (beat.signal.aborted) return;
        last = this.clock.now();
        report();
      }
    })();

    const language = this.forceLanguage ?? (input.language === "auto" ? undefined : input.language);
    const llm = ctx.llm ?? this.llm;
    if (!llm) throw new ProviderUnavailableError();
    const messages = createAuthorPrompt(input.prompt, language, ctx.runtime?.intent?.mode);
    try {
      const res = await llm.complete(
        { messages, temperature: 0.7 },
        {
          signal: ctx.signal,
          onProgress: (p) => {
            current =
              p.contentChars > 0
                ? { phase: "writing", chars: p.contentChars }
                : { phase: "reasoning", chars: p.reasoningChars };
            const now = this.clock.now();
            if (now - last < PROGRESS_INTERVAL_MS) return;
            last = now;
            report();
          },
        },
      );
      current = { phase: "writing", chars: res.content.length };
      report();
      if (res.finishReason === "length") {
        ctx.log.warn("llm.truncated", {
          chars: res.content.length,
          model: res.model,
          outputTokens: res.usage?.completionTokens,
        });
      }
      return cleanXml(res.content);
    } finally {
      stopBeat();
      ctx.signal.removeEventListener("abort", stopBeat);
      await heartbeat;
    }
  }
}
