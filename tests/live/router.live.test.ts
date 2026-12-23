import { describe, expect, it } from "vitest";
import type { LlmAttempt } from "../../src/core/ports";
import { systemClock } from "../../src/server/adapters/clock";
import { createEvrenClient } from "../../src/server/adapters/evren/client";
import { createLogger } from "../../src/server/adapters/log";
import { loadLlmConfig, loadRouterConfig } from "../../src/server/config";
import { CircuitBreaker } from "../../src/server/llm/circuit-breaker";
import { createCostRecorder } from "../../src/server/llm/cost-recorder";
import { LlmRouter } from "../../src/server/llm/router";
import { report, requireEnv } from "./support";

describe("LlmRouter live", () => {
  it("EVREN as the only candidate finishes without a slow or first-token abort", async () => {
    requireEnv("EVREN_API_KEY");
    const evren = loadLlmConfig();
    const logger = createLogger({ sink: () => undefined });
    const cost = createCostRecorder();
    const router = new LlmRouter({
      providers: [
        { id: "evren", model: evren.model, client: createEvrenClient({ config: evren, logger, clock: systemClock }) },
      ],
      config: loadRouterConfig(),
      clock: systemClock,
      cost,
      logger,
      breaker: new CircuitBreaker(),
    });
    let firstOutputAt: number | undefined;
    const t0 = Date.now();
    const res = await router.complete(
      {
        messages: [
          { role: "system", content: "You write short, clear explainers." },
          { role: "user", content: "Fotosentezi 6 cumleyle Turkce acikla." },
        ],
        temperature: 0.7,
        maxTokens: 2000,
      },
      {
        onProgress: (p) => {
          if (firstOutputAt === undefined && p.contentChars > 0) firstOutputAt = Date.now();
        },
      },
    );
    const total = Date.now() - t0;
    const writeMs = Math.max(1, Date.now() - (firstOutputAt ?? t0));
    const attempts: LlmAttempt[] = cost.snapshot().attempts;
    report("router.evren", {
      model: evren.model,
      ms: total,
      firstOutputMs: firstOutputAt === undefined ? undefined : firstOutputAt - t0,
      chars: res.content.length,
      charsPerSec: Math.round((res.content.length / writeMs) * 1000),
      attempts: attempts.map((a) => `${a.ok ? "ok" : (a.reason ?? "error")}@${a.ms}ms`).join(","),
    });
    expect(res.content.length).toBeGreaterThan(0);
    expect(attempts.length).toBeGreaterThan(0);
    const last = attempts[attempts.length - 1]!;
    expect(last.ok).toBe(true);
    expect(attempts.map((a) => a.reason)).not.toContain("slow");
    expect(attempts.map((a) => a.reason)).not.toContain("first_token_timeout");
  }, 300_000);
});
