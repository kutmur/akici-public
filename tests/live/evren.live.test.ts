import { describe, expect, it } from "vitest";
import { systemClock } from "../../src/server/adapters/clock";
import { createEvrenClient } from "../../src/server/adapters/evren/client";
import { createLogger } from "../../src/server/adapters/log";
import { loadLlmConfig } from "../../src/server/config";
import { requireEnv } from "./support";

describe("EVREN live", () => {
  it("completes one tiny request", async () => {
    requireEnv("EVREN_API_KEY");
    const llm = createEvrenClient({
      config: loadLlmConfig(),
      logger: createLogger({ sink: () => undefined }),
      clock: systemClock,
    });
    const r = await llm.complete({
      messages: [{ role: "user", content: "Reply with the single word: pong" }],
      temperature: 0,
      maxTokens: 2048,
    });
    expect(r.content.length).toBeGreaterThan(0);
    expect(r.requestId).toBeTruthy();
    expect((r.usageDetail?.inputTokens ?? 0) > 0).toBe(true);
    expect((r.usageDetail?.outputTokens ?? 0) + (r.usageDetail?.thoughtTokens ?? 0) > 0).toBe(true);
  }, 180_000);
});
