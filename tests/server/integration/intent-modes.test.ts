import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CostRecorder, Job, JobRuntime, LlmClient, LlmRequest, LlmResult } from "../../../src/core/ports";
import { PROMPT_VERSION } from "../../../src/core/prompt-hash";
import type { ContainerOverrides } from "../../../src/server/container";
import { makeRig, type Booted, type Rig } from "../phase3/support";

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

async function run(prompt: string, env: Record<string, string> = {}) {
  const systems: string[] = [];
  const base = await rig.boot(env);
  const b = await rig.boot(env, { llmFactory: capturing(base, systems) });
  const res = await b.post({ prompt, language: "tr" });
  expect(res.status).toBe(202);
  const id = res.json.job!.id;
  const job: Job = await b.finish(id);
  await b.c.orchestrator.drain();
  const trace = readFileSync(join(b.c.artifacts.jobDir(id), "trace.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  const decided = trace.find((t) => t.msg === "intent.decided");
  const cost = trace.find((t) => t.msg === "job.cost") as { intent?: unknown } | undefined;
  return { b, res, id, job, systems, row: await b.c.jobStore.get(id), decided, intent: cost?.intent };
}

describe("automatic narration modes", () => {
  it("adds the decided mode to the system prompt, stores it on the job and keys the cache by it", async () => {
    const r = await run("Yer cekimini sorularla anlat [[mode:socratic]]");
    expect(r.job.status).toBe("ready");
    expect(r.systems[0]).toContain("## Narration mode: socratic");
    expect(r.decided).toMatchObject({ mode: "socratic", model: "fake-intent" });
    expect(r.intent).toMatchObject({ mode: "socratic", model: "fake-intent" });
    expect(r.row?.promptVersion).toBe(`${PROMPT_VERSION}+socratic`);
  });

  it("falls back to educational and still completes when the decision fails", async () => {
    const r = await run("Fotosentez nedir [[intentfail]]");
    expect(r.job.status).toBe("ready");
    expect(r.systems[0]).toContain("## Narration mode: educational");
    expect(r.intent).toMatchObject({ mode: "educational", fallback: "error" });
    expect(r.row?.promptVersion).toBe(PROMPT_VERSION);
  });

  it("uses educational without a decision when the router is off", async () => {
    const r = await run("Fotosentez nedir [[mode:debate]]", { INTENT_ROUTER: "off" });
    expect(r.job.status).toBe("ready");
    expect(r.systems[0]).toContain("## Narration mode: educational");
    expect(r.intent).toMatchObject({ fallback: "off" });
  });

  it("never exposes the mode in the public job", async () => {
    const r = await run("Yer cekimini hikaye ile anlat [[mode:storytelling]]");
    const res = await r.b.req(`/api/jobs/${r.id}`);
    const text = await res.text();
    expect(res.status).toBe(200);
    const keys = (v: unknown): string[] =>
      typeof v === "object" && v !== null ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : [];
    for (const k of [...keys(JSON.parse(text)), ...keys(r.res.json)]) expect(k).not.toMatch(/intent|mode$|narration/i);
  });
});
