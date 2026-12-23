import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CostRecorder, JobRuntime, LlmClient, LlmRequest, LlmResult } from "../../../src/core/ports";
import { modeOfVersion } from "../../../src/core/model-key";
import { PROMPT_VERSION } from "../../../src/core/prompt-hash";
import type { ContainerOverrides } from "../../../src/server/container";
import { INPUT, makeRig, newJobId, type Booted, type Rig } from "./support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

function capturing(base: Booted, systems: string[]): NonNullable<ContainerOverrides["llmFactory"]> {
  return (runtime: JobRuntime, cost: CostRecorder): LlmClient => {
    const inner = base.c.llmFactory(runtime, cost);
    return {
      async complete(req: LlmRequest, opts?: Parameters<LlmClient["complete"]>[1]): Promise<LlmResult> {
        systems.push(req.messages[0]?.content ?? "");
        return inner.complete(req, opts);
      },
    };
  };
}

describe("modeOfVersion", () => {
  it("reads the mode suffix and ignores plain or unknown versions", () => {
    expect(modeOfVersion(`${PROMPT_VERSION}+socratic`)).toBe("socratic");
    expect(modeOfVersion(`${PROMPT_VERSION}:glm-5.3+deep_dive`)).toBe("deep_dive");
    expect(modeOfVersion(PROMPT_VERSION)).toBeUndefined();
    expect(modeOfVersion(`${PROMPT_VERSION}+bogus`)).toBeUndefined();
    expect(modeOfVersion(undefined)).toBeUndefined();
  });
});

describe("recovery keeps the narration mode of a requeued job", () => {
  it("rebuilds the mode block and keeps the mode in the stored prompt version after settle", async () => {
    const env = { QUOTA_DAILY: "5", SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: "0.05", RECOVERY_STALE_MS: "0" };
    const seedBoot = await rig.boot(env);
    const id = newJobId();
    const at = Date.now() - 60_000;
    const version = `${PROMPT_VERSION}+socratic`;
    await seedBoot.c.jobStore.insert(
      { id, input: INPUT, status: "queued", createdAt: at, updatedAt: at },
      { quotaKind: "system", promptVersion: version },
    );
    const systems: string[] = [];
    const b = await rig.boot(env, { llmFactory: capturing(seedBoot, systems) });
    const summary = await b.c.recover();
    expect(summary.requeued).toBe(1);
    const job = await b.finish(id);
    await b.c.orchestrator.drain();
    expect(job.status).toBe("ready");
    expect(systems[0]).toContain("## Narration mode: socratic");
    expect((await b.c.jobStore.get(id))?.promptVersion).toBe(version);
  });
});
