import type { Clock, Logger } from "../../core/ports";
import type { Moderator } from "../../core/ports/abuse";
import type { JobStore, ModerationStatus, StoredJob } from "../../core/ports/job-store";
import type { ReportStore } from "../../core/ports/reports";
import { collectExplainerText, moderationText } from "./content";
import { detectPii } from "./pii";
import type { ArtifactVisibility } from "../publish/visibility";

export const MAX_SWEEP_TEXT_CHARS = 6000;

export type GateOutcome = "passed" | "flagged" | "pii" | "unavailable" | "controversial" | "missing" | "skipped";

export interface ContentGate {
  evaluate(job: StoredJob, signal?: AbortSignal): Promise<GateOutcome>;
  evaluateById(jobId: string, signal?: AbortSignal): Promise<GateOutcome>;
}

export interface ContentGateDeps {
  store: Pick<JobStore, "get" | "setModeration" | "setVisibility" | "unlistCopies">;
  artifacts: ArtifactVisibility;
  moderator: Moderator;
  reports: Pick<ReportStore, "create">;
  logger: Logger;
  clock: Pick<Clock, "now">;
}

export function chunkText(text: string, max: number = MAX_SWEEP_TEXT_CHARS): string[] {
  const chunks: string[] = [];
  let cur = "";
  const push = (): void => {
    if (cur !== "") chunks.push(cur);
    cur = "";
  };
  for (const line of text.split("\n")) {
    let rest = line;
    while (rest.length > max) {
      push();
      chunks.push(rest.slice(0, max));
      rest = rest.slice(max);
    }
    if (cur !== "" && cur.length + 1 + rest.length > max) push();
    cur = cur === "" ? rest : `${cur}\n${rest}`;
  }
  push();
  return chunks.length > 0 ? chunks : [""];
}

export const PII_REPORTER = "system:pii";
export const CONTROVERSIAL_REPORTER = "system:controversial";

export const GATEABLE: readonly ModerationStatus[] = ["pending", "unavailable"];

export function createContentGate(deps: ContentGateDeps): ContentGate {
  const { store, artifacts, moderator, reports, logger, clock } = deps;
  const guard = { onlyIf: GATEABLE };

  async function withdrawAll(job: StoredJob): Promise<void> {
    await store.setVisibility(job.id, "unlisted");
    await artifacts.withdraw(job.id, { copies: true }).catch((e: unknown) => {
      logger.error("moderation.withdraw_failed", { jobId: job.id, error: e instanceof Error ? e.name : "unknown" });
    });
    await store.unlistCopies(job.id);
  }

  async function evaluate(job: StoredJob, signal?: AbortSignal): Promise<GateOutcome> {
    if (!GATEABLE.includes(job.moderationStatus) || !job.artifactPrefix || job.status !== "ready") return "skipped";
    const bytes = await artifacts.read(job.artifactPrefix, "explainer.xml");
    if (!bytes) {
      logger.warn("moderation.gate_explainer_missing", { jobId: job.id });
      await store.setModeration(job.id, job.moderationStatus, new Date(clock.now()), guard);
      return "missing";
    }
    const content = collectExplainerText(new TextDecoder().decode(bytes), job.title);
    const at = new Date(clock.now());

    const kinds = detectPii(content.visible);
    if (kinds.length > 0) {
      if (!(await store.setModeration(job.id, "flagged", at, guard))) return "skipped";
      logger.warn("pii.detected", { jobId: job.id, kinds: kinds.join(",") });
      await withdrawAll(job);
      await reports.create(job.id, PII_REPORTER, "privacy", `auto: pii detected ${kinds.join(",")}`);
      return "pii";
    }

    let flagged: string[] | undefined;
    let unavailable = false;
    let controversial = false;
    for (const chunk of chunkText(moderationText(content))) {
      const result = await moderator.check(chunk, signal);
      if (result.status === "flagged") {
        flagged = result.categories ?? [];
        break;
      }
      if (result.status === "unavailable") unavailable = true;
      else if (result.controversial) controversial = true;
    }

    if (flagged !== undefined) {
      if (!(await store.setModeration(job.id, "flagged", at, guard))) return "skipped";
      logger.info("moderation.output_flagged", { jobId: job.id, categories: flagged.join(",") });
      await withdrawAll(job);
      await reports.create(job.id, "system", "offensive", `auto: moderation flagged ${flagged.join(",")}`.trim());
      return "flagged";
    }
    if (unavailable) {
      await store.setModeration(job.id, job.moderationStatus, at, guard);
      logger.warn("moderation.output_unavailable", { jobId: job.id });
      return "unavailable";
    }
    if (controversial) {
      if (await store.setModeration(job.id, "pending", at, guard)) {
        await reports.create(job.id, CONTROVERSIAL_REPORTER, "other", "auto: moderation controversial");
      }
      return "controversial";
    }
    if (!(await store.setModeration(job.id, "passed", at, guard))) return "skipped";
    try {
      await artifacts.exposeIfPublic(job.id);
    } catch (e) {
      logger.error("moderation.expose_failed", { jobId: job.id, error: e instanceof Error ? e.name : "unknown" });
      const reverted = await store
        .setModeration(job.id, job.moderationStatus, at, { onlyIf: ["passed"], onlyAt: at })
        .catch(() => false);
      if (reverted) await artifacts.withdraw(job.id, { copies: false }).catch(() => undefined);
      throw e;
    }
    return "passed";
  }

  return {
    evaluate,
    async evaluateById(jobId, signal) {
      const job = await store.get(jobId);
      return job ? evaluate(job, signal) : "skipped";
    },
  };
}
