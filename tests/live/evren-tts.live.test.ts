import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TtsClient } from "../../src/core/ports";
import { systemClock } from "../../src/server/adapters/clock";
import { createEvrenSpeechClient, timeoutFor } from "../../src/server/adapters/evren/speech";
import { createLogger } from "../../src/server/adapters/log";
import { loadTtsConfig } from "../../src/server/config";
import { EvrenTtsEngine } from "../../src/server/tts/evren-engine";
import { tempDir } from "../support/tmp";
import { report, requireEnv } from "./support";

function makeEngine() {
  requireEnv("EVREN_API_KEY");
  const config = loadTtsConfig();
  const logger = createLogger({ sink: () => undefined });
  const real = createEvrenSpeechClient({ config, logger, clock: systemClock });

  const seen: Array<{ chars: number; ms: number; quotaWeight?: number }> = [];
  const client: TtsClient = {
    name: real.name,
    async synthesize(req, signal) {
      const t0 = Date.now();
      const r = await real.synthesize(req, signal);
      seen.push({ chars: req.text.length, ms: Date.now() - t0, quotaWeight: r.quotaWeight });
      return r;
    },
  };
  const engine = new EvrenTtsEngine(client, { voice: config.voice, maxChars: 800, logger });
  return { engine, seen, config };
}

describe("EVREN speech live", () => {
  it("speaks a two-sentence Turkish line with monotonic word timings", async () => {
    const { engine } = makeEngine();
    const t = tempDir("evren-live");
    try {
      const text = "Merhaba, bugün size kısa bir hikâye anlatacağım. Hikâye 2026 yılında geçiyor.";
      const [r] = await engine.synthesize([{ text, lang: "tr-TR", outFile: join(t.dir, "a.wav") }]);
      expect(r.events).toHaveLength(text.split(" ").length);
      r.events.forEach((e, i) => {
        if (i) expect(e.start).toBeGreaterThanOrEqual(r.events[i - 1].start);
      });
      expect(r.duration).toBeGreaterThan(1);
    } finally {
      t.cleanup();
    }
  }, 120_000);

  it("speaks a long (about 600 chars) Turkish sentence within the production timeout", async () => {
    const { engine, seen } = makeEngine();
    const t = tempDir("evren-live");
    try {
      const text =
        "Bitkiler güneşten gelen ışık enerjisini yakalar, kökleriyle topraktan çektikleri suyu ve yapraklarındaki " +
        "küçük gözeneklerden aldıkları karbondioksiti birleştirerek besin üretir, bu süreçte açığa çıkan oksijeni " +
        "ise havaya bırakırlar, böylece hem kendi büyümeleri için gereken şekeri elde ederler hem de bizim " +
        "soluduğumuz havayı sürekli yenilerler, üstelik bu işlemin tamamı yapraklardaki yeşil klorofil adı verilen " +
        "madde sayesinde gerçekleşir ve klorofil kırmızı ile mavi ışığı soğurup yeşil ışığı yansıttığı için " +
        "yapraklar bize yeşil görünür, gece olduğunda ise bitkiler ışık olmadan bu işlemi sürdüremez ve daha çok " +
        "depoladıkları besinleri kullanırlar";
      expect(text.length).toBeGreaterThan(550);
      expect(text.length).toBeLessThanOrEqual(800);
      const out = join(t.dir, "long.wav");
      const t0 = Date.now();
      const [r] = await engine.synthesize([{ text, lang: "tr-TR", outFile: out }]);
      const ms = Date.now() - t0;
      report("tts.long", {
        chars: text.length,
        ms,
        msPerChar: (ms / text.length).toFixed(1),
        timeoutBudgetMs: timeoutFor(text.length),
        quotaWeight: r.quotaWeight ?? seen[0]?.quotaWeight,
        requests: seen.length,
        durationS: r.duration.toFixed(1),
      });
      expect(seen).toHaveLength(1);
      expect(ms).toBeLessThan(timeoutFor(text.length));
      expect(r.duration).toBeGreaterThan(10);
      expect(readFileSync(out).subarray(0, 4).toString("ascii")).toBe("RIFF");
    } finally {
      t.cleanup();
    }
  }, 240_000);
});
