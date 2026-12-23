import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SynthesisJob, SynthesisResult, TtsEngine } from "../../../src/server/tts/engine";
import { silentWav } from "../../../src/server/tts/wav";
import { LlmUnavailableError } from "../../../src/core/errors";
import type { Job, JobProgress } from "../../../src/core/ports";
import { lintExplainer } from "../../../src/markup/lint";
import { parseExplainer } from "../../../src/markup/parse";
import { FakeLlmClient, loadFixtureXml } from "../../../src/server/fakes/fake-llm";
import { QueueFullError } from "../../../src/server/pipeline/errors";
import { describeError, publicMessage } from "../../../src/server/pipeline/orchestrator";
import { VerifyStage } from "../../../src/server/pipeline/stages/verify";
import { FsArtifactStore } from "../../../src/server/adapters/fs/artifact-store";
import { fakeContainer, GatedLlm, sandbox, settled, type Sandbox } from "./helpers";

const input = { prompt: "Güneş Sistemi", language: "tr" } as const;
let sb: Sandbox;
beforeEach(() => {
  sb = sandbox();
});
afterEach(() => sb.cleanup());

describe("fixture explainer", () => {
  it("is lint-clean", () => {
    expect(lintExplainer(parseExplainer(loadFixtureXml()))).toEqual([]);
  });
});

describe("orchestrator with fakes", () => {
  it("runs the happy path to ready with a result and all files", async () => {
    const c = await fakeContainer(sb);
    const seen: Job[] = [];
    const job = c.orchestrator.submit(input);
    c.repository.subscribe(job.id, (j) => seen.push(j));
    const done = await settled(c, job.id);

    expect(done.status).toBe("ready");
    expect(done.error).toBeUndefined();
    expect(done.result).toEqual({
      explainerPath: join(sb.outDir, job.id, "explainer.xml"),
      name: "Güneş Sistemi Nasıl Çalışır?",
    });
    expect(existsSync(done.result!.explainerPath)).toBe(true);
    expect(await c.artifacts.readExplainer(job.id)).toContain("data-composition-id");
    const files = readdirSync(sb.voiceDir);
    expect(files).toContain("manifest.json");
    expect(files.filter((f) => f.endsWith(".wav"))).toHaveLength(3);

    const statuses = [...new Set(seen.map((j) => j.status))];
    expect(statuses).toEqual(["llm", "validating", "tts", "assembling", "verifying", "ready"]);
    expect(seen.slice(0, -1).every((j) => j.result === undefined)).toBe(true);
    const tts = seen.filter((j) => j.progress?.stage === "tts" && j.progress.total !== undefined);
    expect(tts.at(-1)?.progress).toMatchObject({ done: 3, total: 3 });
    const llm = seen.map((j) => j.progress).filter((p): p is JobProgress => p?.stage === "llm" && !!p.detail);
    expect(llm.at(-1)!.detail).toMatch(/^writing:\d+$/);
  });

  it("fails at the llm stage", async () => {
    const c = await fakeContainer(sb, { FAKE_FAIL_STAGE: "llm" });
    const done = await settled(c, c.orchestrator.submit(input).id);
    expect(done.status).toBe("failed");
    expect(done.error).toMatchObject({ stage: "llm", code: "PROVIDER_UNAVAILABLE" });
    expect(done.result).toBeUndefined();
    expect(existsSync(join(sb.outDir, done.id, "explainer.xml"))).toBe(false);
    expect(existsSync(join(sb.outDir, done.id, "meta.json"))).toBe(false);
  });

  it("fails validation when the markup cannot be repaired", async () => {
    const c = await fakeContainer(sb, { FAKE_FAIL_STAGE: "validating" });
    const done = await settled(c, c.orchestrator.submit(input).id);
    expect(done.error).toMatchObject({ stage: "validating", code: "SCHEMA_INVALID" });
    expect(done.result).toBeUndefined();
    expect(existsSync(sb.voiceDir)).toBe(false);
  });

  it("repairs invalid markup when the second answer is valid", async () => {
    let calls = 0;
    const good = new FakeLlmClient({ sleeper: { sleep: async () => {} } });
    const llm = {
      async complete(...a: Parameters<FakeLlmClient["complete"]>) {
        return calls++ === 0 ? { content: "<item anchor='x'>", finishReason: "stop" as const } : good.complete(...a);
      },
    };
    const c = await fakeContainer(sb, {}, { llm });
    const done = await settled(c, c.orchestrator.submit(input).id);
    expect(done.status).toBe("ready");
    expect(calls).toBe(2);
  });

  it("fails at tts", async () => {
    const c = await fakeContainer(sb, { FAKE_FAIL_STAGE: "tts" });
    const done = await settled(c, c.orchestrator.submit(input).id);
    expect(done.error).toMatchObject({ stage: "tts", code: "TTS_UNAVAILABLE" });
    expect(done.result).toBeUndefined();
  });

  it("fails on a timing mismatch", async () => {
    const engine: TtsEngine = {
      name: "bad",
      extension: "wav",
      voiceFor: async () => "v",
      async synthesize(jobs: SynthesisJob[]): Promise<SynthesisResult[]> {
        return jobs.map((job) => {
          writeFileSync(job.outFile, silentWav(1));
          const words = job.text.split(" ");
          let pos = 0;

          const events = words.map((w, i) => {
            const e = { charStart: pos, charEnd: pos + w.length, start: i * 10, end: i * 10 + 10 };
            pos += w.length + 1;
            return e;
          });
          return { voice: "v", duration: 1, events };
        });
      },
    };
    const c = await fakeContainer(sb, {}, { engine });
    const done = await settled(c, c.orchestrator.submit(input).id);
    expect(done.status).toBe("failed");
    expect(done.error).toMatchObject({ stage: "tts", code: "TIMING_MISALIGNED" });
    expect(done.result).toBeUndefined();
  });

  it("fails the readiness gate and never sets a result", async () => {
    const c = await fakeContainer(sb, { FAKE_FAIL_STAGE: "verifying" });
    const done = await settled(c, c.orchestrator.submit(input).id);
    expect(done.error).toMatchObject({ stage: "verifying", code: "NOT_READY" });
    expect(done.result).toBeUndefined();
  });

  it("maps unknown errors to internal_error without leaking the message", async () => {
    const llm = {
      async complete(): Promise<never> {
        throw new Error("secret stack detail");
      },
    };
    const c = await fakeContainer(sb, {}, { llm });
    const done = await settled(c, c.orchestrator.submit(input).id);
    expect(done.error).toMatchObject({ stage: "llm", code: "internal_error" });
    expect(done.error!.message).not.toContain("secret");
  });

  it("reports app errors from the llm with their own message", async () => {
    const llm = {
      async complete(): Promise<never> {
        throw new LlmUnavailableError("Down for maintenance. Authorization: Bearer abc123\nstack...");
      },
    };
    const c = await fakeContainer(sb, {}, { llm });
    const done = await settled(c, c.orchestrator.submit(input).id);
    expect(done.error!.message).toBe("Down for maintenance. Authorization: Bearer [redacted]");
  });

  it("cancels a running job", async () => {
    const gated = new GatedLlm(new FakeLlmClient({ sleeper: { sleep: async () => {} } }));
    const c = await fakeContainer(sb, {}, { llm: gated });
    const job = c.orchestrator.submit(input);
    while (gated.waiting === 0) await new Promise((r) => setTimeout(r, 1));
    expect(c.orchestrator.cancel(job.id)).toBe(true);
    gated.release();
    const done = await settled(c, job.id);
    expect(done.error).toMatchObject({ code: "cancelled" });
    expect(done.result).toBeUndefined();
  });
});

describe("queue", () => {
  it("runs one job at a time and rejects submissions beyond maxQueued", async () => {
    const gated = new GatedLlm(new FakeLlmClient({ sleeper: { sleep: async () => {} } }));
    const c = await fakeContainer(sb, {}, { llm: gated, maxQueued: 2, maxConcurrent: 1 });
    const jobs = [1, 2, 3].map((n) => c.orchestrator.submit({ prompt: `p${n}`, language: "tr" }));
    expect(() => c.orchestrator.submit(input)).toThrow(QueueFullError);
    try {
      c.orchestrator.submit(input);
    } catch (e) {
      expect(e).toMatchObject({ code: "QUEUE_FULL" });
    }
    expect(c.repository.list()).toHaveLength(3);

    const gate = async () => {
      while (gated.waiting === 0) await new Promise((r) => setTimeout(r, 1));
      gated.release();
    };
    await gate();
    expect(c.repository.get(jobs[1]!.id)?.status).toBe("queued");
    expect(c.repository.get(jobs[2]!.id)?.status).toBe("queued");
    expect((await settled(c, jobs[0]!.id)).status).toBe("ready");
    await gate();
    expect((await settled(c, jobs[1]!.id)).status).toBe("ready");
    await gate();
    expect((await settled(c, jobs[2]!.id)).status).toBe("ready");
    expect(gated.maxActive).toBe(1);
    expect(gated.started.map((s) => /p(\d)/.exec(s)![1])).toEqual(["1", "2", "3"]);

    const again = c.orchestrator.submit(input);
    await gate();
    expect((await settled(c, again.id)).status).toBe("ready");
  });

  it("reports the 1-based position of a waiting job and notifies when the queue moves", async () => {
    const gated = new GatedLlm(new FakeLlmClient({ sleeper: { sleep: async () => {} } }));
    const c = await fakeContainer(sb, {}, { llm: gated, maxQueued: 3, maxConcurrent: 1 });
    let changes = 0;
    const off = c.orchestrator.onQueueChange(() => changes++);
    const jobs = [1, 2, 3].map((n) => c.orchestrator.submit({ prompt: `p${n}`, language: "tr" }));
    const ids = jobs.map((j) => j.id);
    expect(ids.map((id) => c.orchestrator.queuePosition(id))).toEqual([undefined, 1, 2]);
    expect(changes).toBe(3);

    expect(c.orchestrator.cancel(ids[1]!)).toBe(true);
    expect(c.orchestrator.queuePosition(ids[2]!)).toBe(1);
    expect(changes).toBe(4);

    while (gated.waiting === 0) await new Promise((r) => setTimeout(r, 1));
    gated.release();
    expect((await settled(c, ids[0]!)).status).toBe("ready");
    while (gated.waiting === 0) await new Promise((r) => setTimeout(r, 1));
    expect(c.orchestrator.queuePosition(ids[2]!)).toBeUndefined();
    expect(changes).toBe(5);
    off();
    gated.release();
    expect((await settled(c, ids[2]!)).status).toBe("ready");
    expect(changes).toBe(5);
  });
});

describe("VerifyStage", () => {
  it("collects every failure instead of stopping at the first", async () => {
    const c = await fakeContainer(sb);
    const job = c.orchestrator.submit(input);
    const done = await settled(c, job.id);
    expect(done.status).toBe("ready");

    for (const f of readdirSync(sb.voiceDir).filter((f) => f.endsWith(".wav"))) rmSync(join(sb.voiceDir, f));
    const stage = new VerifyStage({ artifacts: new FsArtifactStore(sb.outDir), voiceDir: sb.voiceDir });
    const xml = readFileSync(done.result!.explainerPath, "utf8");
    const ctx = { jobId: job.id, signal: new AbortController().signal, report() {}, log: c.logger };
    const err = await stage
      .run({ xml, explainerPath: done.result!.explainerPath, entries: {}, name: "x", duration: 1 }, ctx)
      .catch((e) => e);
    expect(err).toMatchObject({ code: "NOT_READY" });
    expect(err.failures).toHaveLength(3);
    expect(err.failures.every((m: string) => /missing or unreadable/.test(m))).toBe(true);
  });

  it("flags a manifest entry whose word count is wrong", async () => {
    const c = await fakeContainer(sb);
    const job = c.orchestrator.submit(input);
    const done = await settled(c, job.id);
    const mpath = join(sb.voiceDir, "manifest.json");
    const m = JSON.parse(readFileSync(mpath, "utf8"));
    for (const e of Object.values(m.entries) as Array<{ words: unknown[] }>) e.words.pop();
    writeFileSync(mpath, JSON.stringify(m));
    const stage = new VerifyStage({ artifacts: new FsArtifactStore(sb.outDir), voiceDir: sb.voiceDir });
    const ctx = { jobId: job.id, signal: new AbortController().signal, report() {}, log: c.logger };
    const err = await stage
      .run({ xml: "", explainerPath: done.result!.explainerPath, entries: {}, name: "x", duration: 1 }, ctx)
      .catch((e) => e);
    expect(err.failures.some((f: string) => /word timings for/.test(f))).toBe(true);
  });
});

describe("VerifyStage lint severity", () => {
  async function verifyWith(edit: (xml: string) => string): Promise<unknown> {
    const c = await fakeContainer(sb);
    const job = c.orchestrator.submit(input);
    const done = await settled(c, job.id);
    expect(done.status).toBe("ready");
    const path = done.result!.explainerPath;
    const xml = edit(readFileSync(path, "utf8"));
    writeFileSync(path, xml);
    const stage = new VerifyStage({ artifacts: new FsArtifactStore(sb.outDir), voiceDir: sb.voiceDir });
    const ctx = { jobId: job.id, signal: new AbortController().signal, report() {}, log: c.logger };
    return stage.run({ xml, explainerPath: path, entries: {}, name: "x", duration: 1 }, ctx).catch((e) => e);
  }

  it("treats literal scene colours as a warning, not a readiness failure", async () => {
    const result = await verifyWith((xml) => {
      const out = xml.replace('<div class="gunes"></div>', '<div class="gunes" style="background:#ff00aa"></div>');
      expect(out).not.toBe(xml);
      expect(
        lintExplainer(parseExplainer(out)).some((i) => i.level === "error" && /hardcodes colours/.test(i.message)),
      ).toBe(true);
      return out;
    });
    expect(result).toMatchObject({ name: "x" });
  });

  it("still fails readiness on an unknown icon", async () => {
    const result = await verifyWith((xml) => {
      const out = xml.replace(
        'window.__timelines["yorunge"]',
        'akici.icon("nope-icon");\nwindow.__timelines["yorunge"]',
      );
      expect(out).not.toBe(xml);
      return out;
    });
    expect(result).toMatchObject({ code: "NOT_READY" });
    const failures = (result as { failures: string[] }).failures;
    expect(failures.some((f) => /^Lint error \[yorunge\]: Scene uses unknown icon "nope-icon"/.test(f))).toBe(true);
  });
});

describe("VerifyStage word timings", () => {
  async function failuresWith(shift: (words: Array<{ start: number; end: number }>) => void): Promise<string[]> {
    const c = await fakeContainer(sb);
    const job = c.orchestrator.submit(input);
    const done = await settled(c, job.id);
    const mpath = join(sb.voiceDir, "manifest.json");
    const m = JSON.parse(readFileSync(mpath, "utf8"));
    for (const e of Object.values(m.entries) as Array<{ words: Array<{ start: number; end: number }> }>) shift(e.words);
    writeFileSync(mpath, JSON.stringify(m));
    const stage = new VerifyStage({ artifacts: new FsArtifactStore(sb.outDir), voiceDir: sb.voiceDir });
    const ctx = { jobId: job.id, signal: new AbortController().signal, report() {}, log: c.logger };
    const err = await stage
      .run({ xml: "", explainerPath: done.result!.explainerPath, entries: {}, name: "x", duration: 1 }, ctx)
      .catch((e) => e);
    return err.failures ?? [];
  }

  it("rejects a word that starts before the previous one ended", async () => {
    const f = await failuresWith((w) => {
      w[1]!.start = w[0]!.end - 0.1;
    });
    expect(f.some((m) => /not monotonic/.test(m))).toBe(true);
  });

  it("accepts overlap within the epsilon", async () => {
    const f = await failuresWith((w) => {
      w[1]!.start = Math.max(0, w[0]!.end - 0.01);
    });
    expect(f.some((m) => /not monotonic/.test(m))).toBe(false);
  });
});

describe("publicMessage", () => {
  it("keeps one line and masks secrets", () => {
    expect(publicMessage("bad api_key=sk-123\nat foo (bar.ts:1)")).toBe("bad api_key=[redacted]");
    expect(publicMessage("")).toBe("The job failed.");
  });
});

describe("describeError", () => {
  it("appends the first three masked items", () => {
    const msg = describeError({ message: "3 problem(s) found", failures: ["a api_key=zzz", "b", "c", "d"] });
    expect(msg).toBe("3 problem(s) found: a api_key=[redacted]; b; c");
  });
  it("caps the total length and handles plain errors", () => {
    expect(describeError({ message: "x", problems: ["y".repeat(900)] }).length).toBe(500);
    expect(describeError({ message: "plain" })).toBe("plain");
  });
});

it("surfaces readiness failures in the job error message", async () => {
  const c = await fakeContainer(sb, { FAKE_FAIL_STAGE: "verifying" });
  const done = await settled(c, c.orchestrator.submit(input).id);
  expect(done.error?.message).toMatch(/: .+/);
});
