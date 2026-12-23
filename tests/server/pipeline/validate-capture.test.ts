import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmClient, PipelineContext } from "../../../src/core/ports";
import { SchemaValidationError } from "../../../src/core/errors";
import type { Logger } from "../../../src/core/ports";
import { ValidateStage } from "../../../src/server/pipeline/stages/validate";

const GOOD = readFileSync(join(__dirname, "../../fixtures/llm/pass/demo-code-turkish-anchor.xml"), "utf8").replace(
  /^<!--[\s\S]*?-->\s*/,
  "",
);
const BAD = "not markup at all";

function llmReplying(...replies: string[]): LlmClient {
  let i = 0;
  return {
    async complete() {
      return { content: replies[Math.min(i++, replies.length - 1)] ?? "" } as never;
    },
  };
}

describe("ValidateStage raw output capture", () => {
  let dir: string;
  let warn: ReturnType<typeof vi.fn>;
  const ctxFor = (workDir: string): PipelineContext => {
    const log = { info() {}, error() {}, debug() {}, warn, child: () => log } as unknown as Logger;
    return { jobId: "j", workDir, signal: new AbortController().signal, report() {}, log };
  };
  const files = () => readdirSync(dir).sort();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "capture-"));
    warn = vi.fn();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("AKICI_CAPTURE_LLM", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps raw and every repair output when validation fails", async () => {
    const stage = new ValidateStage(llmReplying('<item anchor="x" title="Broken"></item>', "bad repair two"));
    await expect(stage.run(BAD, ctxFor(dir))).rejects.toBeInstanceOf(SchemaValidationError);
    expect(files()).toEqual(["llm-raw.xml", "llm-repair-1.xml", "llm-repair-2.xml"]);
    expect(readFileSync(join(dir, "llm-raw.xml"), "utf8")).toBe(BAD);
    expect(readFileSync(join(dir, "llm-repair-1.xml"), "utf8")).toBe('<item anchor="x" title="Broken"></item>');
    expect(readFileSync(join(dir, "llm-repair-2.xml"), "utf8")).toBe("bad repair two");
  });

  it("keeps the files when a repair succeeds outside production", async () => {
    await new ValidateStage(llmReplying(GOOD)).run(BAD, ctxFor(dir));
    expect(files()).toEqual(["llm-raw.xml", "llm-repair-1.xml"]);
  });

  it("writes nothing when the first output is valid", async () => {
    await new ValidateStage(llmReplying(BAD)).run(GOOD, ctxFor(dir));
    expect(files()).toEqual([]);
  });

  it("writes nothing in production without the flag, even on failure", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(new ValidateStage(llmReplying(BAD)).run(BAD, ctxFor(dir))).rejects.toBeInstanceOf(
      SchemaValidationError,
    );
    expect(files()).toEqual([]);
  });

  it("writes files in production with AKICI_CAPTURE_LLM=1", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AKICI_CAPTURE_LLM", "1");
    await expect(new ValidateStage(llmReplying(BAD)).run(BAD, ctxFor(dir))).rejects.toBeInstanceOf(
      SchemaValidationError,
    );
    expect(existsSync(join(dir, "llm-raw.xml"))).toBe(true);
  });

  it("logs llm.capture_failed and still completes when the write fails", async () => {
    const blocker = join(dir, "file");
    await import("node:fs").then((fs) => fs.writeFileSync(blocker, "x"));

    const out = await new ValidateStage(llmReplying(GOOD)).run(BAD, ctxFor(join(blocker, "sub")));
    expect(out).toContain("<");
    expect(warn).toHaveBeenCalledWith("llm.capture_failed", expect.any(Object));
  });
});
