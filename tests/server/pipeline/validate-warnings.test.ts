import { describe, expect, it, vi } from "vitest";
import type { LlmClient } from "../../../src/core/ports";
import { nullLogger } from "../../../src/server/adapters/log";
import { ValidateStage } from "../../../src/server/pipeline/stages/validate";

vi.mock("../../../src/author/stream", async (orig) => ({
  ...(await orig<typeof import("../../../src/author/stream")>()),
  checkXml: (raw: string) => ({ xml: raw, valid: true, warnings: ["some lint warning"] }),
}));

describe("ValidateStage warnings", () => {
  it("logs warnings but does not spend an LLM round on them", async () => {
    let calls = 0;
    const llm: LlmClient = {
      async complete() {
        calls++;
        return { content: "" } as never;
      },
    };
    const ctx = { jobId: "j", signal: new AbortController().signal, report() {}, log: nullLogger };
    await expect(new ValidateStage(llm).run("<x/>", ctx)).resolves.toBe("<x/>");
    expect(calls).toBe(0);
  });
});
