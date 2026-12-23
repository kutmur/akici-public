import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkXml, repairXml, validateXml, type CheckedXml } from "../../../author/stream";
import { ProviderUnavailableError, SchemaValidationError } from "../../../core/errors";
import type { LlmClient, PipelineContext, PipelineStage } from "../../../core/ports";
import { PIPELINE_LINT } from "../../../markup/lint";

const REPAIR_ATTEMPTS = 2;

function captureEnabled(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.AKICI_CAPTURE_LLM === "1";
}

async function captureFiles(ctx: PipelineContext, files: Array<[string, string]>): Promise<void> {
  if (!ctx.workDir) return;
  try {
    await mkdir(ctx.workDir, { recursive: true });
    for (const [name, content] of files) await writeFile(join(ctx.workDir, name), content, "utf8");
  } catch (e) {
    ctx.log.warn("llm.capture_failed", { error: e instanceof Error ? e.message : "unknown" });
  }
}

function strictScore(c: CheckedXml): number {
  return c.errors.length * 1000 + c.warnings.length;
}

function bestRelaxed(candidates: CheckedXml[]): CheckedXml | undefined {
  for (const c of [...candidates].sort((a, b) => strictScore(a) - strictScore(b))) {
    const relaxed = validateXml(c.xml, PIPELINE_LINT);
    if (relaxed.valid) return { xml: c.xml, ...relaxed };
  }
  return undefined;
}

export class ValidateStage implements PipelineStage<string, string> {
  readonly name = "validating" as const;

  constructor(private readonly llm?: LlmClient) {}

  async run(raw: string, ctx: PipelineContext): Promise<string> {
    ctx.report({ stage: "validating", detail: "checking markup" });
    const capture = captureEnabled();
    const rounds: Array<[string, string]> = [];
    let repaired = false;
    let checked = checkXml(raw);
    const candidates: CheckedXml[] = [checked];

    if (!checked.valid) {
      const llm = ctx.llm ?? this.llm;
      if (llm) {
        ctx.report({ stage: "validating", detail: "repairing markup" });
        repaired = true;
        try {
          checked = await repairXml(
            llm,
            checked,
            REPAIR_ATTEMPTS,
            (m) => ctx.log.info(m),
            ctx.signal,
            (round, xml) => {
              if (round === 0) return;
              rounds.push([`llm-repair-${round}.xml`, xml]);
              candidates.push(checkXml(xml));
            },
            ctx.runtime?.intent?.mode,
          );
        } catch (e) {
          if (capture) await captureFiles(ctx, [["llm-raw.xml", raw], ...rounds]);
          throw e;
        }
      }
      if (!checked.valid) {
        const relaxed = bestRelaxed(candidates);
        if (relaxed) checked = relaxed;
        else if (!llm) throw new ProviderUnavailableError();
      }
    }

    if (capture && (!checked.valid || repaired)) await captureFiles(ctx, [["llm-raw.xml", raw], ...rounds]);
    if (!checked.valid) {
      throw new SchemaValidationError("The generated explainer did not pass validation.", checked.errors);
    }
    if (checked.warnings.length) ctx.log.warn("Markup warnings (not repaired)", { count: checked.warnings.length });
    for (const w of checked.warnings) ctx.log.warn(w);
    return checked.xml;
  }
}
