import { describe, expect, it } from "vitest";
import { createAuthorPrompt } from "../../src/author/prompt";
import { checkXml, repairXml } from "../../src/author/stream";
import { createGeminiClient, realGeminiSdk } from "../../src/server/adapters/gemini";
import { createLogger } from "../../src/server/adapters/log";
import { systemClock } from "../../src/server/adapters/clock";
import { loadGeminiConfig } from "../../src/server/config";
import { estimateCost, report, requireEnv, saveOutput } from "./support";

function makeClient() {
  requireEnv("GEMINI_API_KEY");
  const cfg = loadGeminiConfig();
  const client = createGeminiClient({
    apiKey: cfg.apiKey!,
    model: cfg.model,
    timeoutMs: cfg.timeoutMs,
    stallTimeoutMs: cfg.stallTimeoutMs,
    maxOutputTokens: cfg.maxOutputTokens,
    thinkingLevel: cfg.thinkingLevel,
    logger: createLogger({ sink: () => undefined }),
    clock: systemClock,
    sdkFactory: realGeminiSdk,
  });
  return { client, cfg };
}

describe("Gemini live", () => {
  it("completes one tiny request", async () => {
    const { client, cfg } = makeClient();
    const t0 = Date.now();
    const r = await client.complete({
      messages: [{ role: "user", content: "Reply with the single word: pong" }],
      temperature: 0,
      maxTokens: 256,
    });
    report("gemini.tiny", {
      model: cfg.model,
      ms: Date.now() - t0,
      in: r.usageDetail?.inputTokens,
      out: r.usageDetail?.outputTokens,
      thought: r.usageDetail?.thoughtTokens,
      cost: estimateCost("gemini", cfg.model, r.usageDetail),
    });
    expect(r.content.toLowerCase()).toContain("pong");
  }, 120_000);

  it("authors one full explainer that is valid after normalize", async () => {
    const { client, cfg } = makeClient();
    const t0 = Date.now();
    const r = await client.complete({
      messages: createAuthorPrompt("Fotosentez nedir?", "tr"),
      temperature: 0.7,
    });
    const file = saveOutput("gemini-1.xml", r.content);
    const checked = checkXml(r.content);
    if (!checked.valid) {
      saveOutput("gemini-1.errors.txt", `${checked.error ?? ""}\n${checked.warnings.join("\n")}\n`);
      const final = await repairXml(client, checked, 2, (m) => process.stdout.write(`[live] gemini.repair ${m}\n`));
      saveOutput("gemini-1.repaired.xml", final.xml);
    }
    report("gemini.author", {
      model: cfg.model,
      ms: Date.now() - t0,
      chars: r.content.length,
      finish: r.finishReason,
      in: r.usageDetail?.inputTokens,
      out: r.usageDetail?.outputTokens,
      thought: r.usageDetail?.thoughtTokens,
      cost: estimateCost("gemini", cfg.model, r.usageDetail),
      validFirstPass: checked.valid,
      warnings: checked.warnings.length,
      raw: file,
    });
    expect(r.finishReason).toBe("stop");
    expect(checked.error ?? "").toBe("");
    expect(checked.valid).toBe(true);
  }, 300_000);
});
