import { describe, expect, it } from "vitest";
import { createAuthorPrompt } from "../../src/author/prompt";
import { checkXml, repairXml } from "../../src/author/stream";
import { systemClock } from "../../src/server/adapters/clock";
import { createEvrenClient } from "../../src/server/adapters/evren/client";
import { createLogger } from "../../src/server/adapters/log";
import { loadLlmConfig } from "../../src/server/config";
import { estimateCost, report, requireEnv, saveOutput } from "./support";

describe("EVREN live authoring", () => {
  it("authors one explainer that is valid after normalize", async () => {
    requireEnv("EVREN_API_KEY");
    const config = loadLlmConfig();
    const client = createEvrenClient({ config, logger: createLogger({ sink: () => undefined }), clock: systemClock });
    const t0 = Date.now();
    const r = await client.complete({ messages: createAuthorPrompt("Fotosentez nedir?", "tr"), temperature: 0.7 });
    const file = saveOutput("evren-1.xml", r.content);
    const checked = checkXml(r.content);
    if (!checked.valid) {
      saveOutput("evren-1.errors.txt", `${checked.error ?? ""}\n${checked.warnings.join("\n")}\n`);
      const fixed = await repairXml(client, checked, 2, (m) => process.stdout.write(`[live] evren.repair ${m}\n`));
      saveOutput("evren-1.repaired.xml", fixed.xml);
    }
    report("evren.author", {
      model: config.model,
      ms: Date.now() - t0,
      chars: r.content.length,
      finish: r.finishReason,
      in: r.usageDetail?.inputTokens,
      out: r.usageDetail?.outputTokens,
      thought: r.usageDetail?.thoughtTokens,
      cost: estimateCost("evren", config.model, r.usageDetail),
      validFirstPass: checked.valid,
      warnings: checked.warnings.length,
      raw: file,
    });
    expect(checked.error ?? "").toBe("");
    expect(checked.valid).toBe(true);
  }, 600_000);
});
