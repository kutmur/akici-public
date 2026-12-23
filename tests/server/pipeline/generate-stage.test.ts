import { describe, expect, it } from "vitest";
import type { JobProgress, LlmClient, LlmProgress, LlmResult, PipelineContext } from "../../../src/core/ports";
import { FakeClock } from "../../../src/server/adapters/clock";
import { nullLogger } from "../../../src/server/adapters/log";
import { GenerateStage } from "../../../src/server/pipeline/stages/generate";

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const clock = new FakeClock(0);
  const reports: Array<string | undefined> = [];
  const ctx: PipelineContext = {
    jobId: "j",
    signal: new AbortController().signal,
    report: (p: JobProgress) => reports.push(p.detail),
    log: nullLogger,
  };
  let emit!: (p: LlmProgress) => void;
  let finish!: (content: string) => void;
  const llm: LlmClient = {
    complete: (_req, opts) =>
      new Promise((resolve) => {
        emit = (p) => opts?.onProgress?.(p);
        finish = (content) => resolve({ content, finishReason: "stop" });
      }),
  };
  const run = new GenerateStage(llm, clock).run({ prompt: "konu", language: "tr" }, ctx);
  return { clock, reports, run, emit: (p: LlmProgress) => emit(p), finish: (c: string) => finish(c) };
}

describe("GenerateStage progress", () => {
  it("reports waiting, then reasoning, then writing, with a heartbeat while silent", async () => {
    const t = setup();
    await tick();
    expect(t.reports).toEqual(["waiting"]);

    t.clock.advance(2000);
    await tick();
    expect(t.reports).toEqual(["waiting", "waiting"]);

    t.clock.advance(300);
    t.emit({ contentChars: 0, reasoningChars: 40 });
    expect(t.reports.at(-1)).toBe("reasoning:40");

    t.clock.advance(2000);
    await tick();
    expect(t.reports.at(-1)).toBe("reasoning:40");

    t.clock.advance(300);
    t.emit({ contentChars: 10, reasoningChars: 40 });
    expect(t.reports.at(-1)).toBe("writing:10");

    t.finish("<explainer/>");
    await t.run;
    expect(t.reports.at(-1)).toBe("writing:12");
  });

  it("stops the heartbeat after completion", async () => {
    const t = setup();
    await tick();
    t.finish("<a/>");
    await t.run;
    const n = t.reports.length;
    t.clock.advance(10_000);
    await tick();
    expect(t.reports).toHaveLength(n);
  });
});

describe("GenerateStage truncation", () => {
  function run(finishReason: "stop" | "length", extra: Partial<LlmResult> = {}) {
    const warns: Array<{ msg: string; fields: unknown }> = [];
    const log = { ...nullLogger, warn: (msg: string, fields?: unknown) => warns.push({ msg, fields }) };
    const ctx: PipelineContext = {
      jobId: "j",
      signal: new AbortController().signal,
      report: () => {},
      log,
    };
    const llm: LlmClient = { complete: async () => ({ content: "<item/>", finishReason, ...extra }) };
    const done = new GenerateStage(llm, new FakeClock(0)).run({ prompt: "konu", language: "tr" }, ctx);
    return { warns, done };
  }

  it("logs llm.truncated with the output size when the model hit the length cap", async () => {
    const t = run("length");
    await t.done;
    expect(t.warns).toEqual([{ msg: "llm.truncated", fields: expect.objectContaining({ chars: 7 }) }]);
  });

  it("logs the model and the output token count of a truncated reply", async () => {
    const t = run("length", {
      model: "gemini-3.6-flash",
      usage: { promptTokens: 11_000, completionTokens: 32_768 },
    });
    await t.done;
    expect(t.warns).toEqual([
      {
        msg: "llm.truncated",
        fields: { chars: 7, model: "gemini-3.6-flash", outputTokens: 32_768 },
      },
    ]);
  });

  it("stays silent for a normal finish", async () => {
    const t = run("stop");
    await t.done;
    expect(t.warns).toEqual([]);
  });
});
