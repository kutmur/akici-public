import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAzureSpeechClient } from "../../../src/server/adapters/azure/speech";
import { FakeClock } from "../../../src/server/adapters/clock";
import { nullLogger } from "../../../src/server/adapters/log";
import { createAzureTtsEngine } from "../../../src/server/tts/azure-engine";
import { decodeWav, encodeWav } from "../../../src/server/tts/wav";
import { join as cat, silence, tone } from "../../support/audio";
import { scriptedFetch } from "../../support/fetch";
import { tempDir } from "../../support/tmp";

const R = 24000;
const temps: Array<ReturnType<typeof tempDir>> = [];
afterEach(() => temps.splice(0).forEach((t) => t.cleanup()));

describe("Azure sentence engine", () => {
  it("writes a WAV and one event per word through the Azure client", async () => {
    const t = tempDir("azure-engine");
    temps.push(t);
    const clip = () => new Response(encodeWav(cat(silence(0.2, R), tone(0.8, R), silence(0.2, R)), R), { status: 200 });
    const f = scriptedFetch([clip(), clip()]);
    const voiceMap = { ece: "tr-TR-EmelNeural" };
    const client = createAzureSpeechClient({
      apiKey: "k",
      region: "r",
      voiceMap,
      fetch: f.fetch,
      clock: new FakeClock(0, true),
      logger: nullLogger,
    });
    const engine = createAzureTtsEngine(client, { voiceMap });
    expect(engine.name).toBe("azure");
    expect(engine.extension).toBe("wav");
    expect(await engine.voiceFor()).toBe("tr-TR-EmelNeural");
    expect(await engine.voiceFor("tr-TR", "kaan")).toBe("tr-TR-EmelNeural");
    const outFile = join(t.dir, "a.wav");
    const [r] = await engine.synthesize([{ text: "Merhaba dunya. Nasilsin bugun?", lang: "tr-TR", outFile }]);
    expect(r.voice).toBe("tr-TR-EmelNeural");
    expect(r.events).toHaveLength(4);
    expect(f.calls.length).toBeGreaterThanOrEqual(1);
    expect(String(f.calls[0].init?.body)).toContain("name='tr-TR-EmelNeural'");
    const { readFileSync } = await import("node:fs");
    const wav = decodeWav(new Uint8Array(readFileSync(outFile)));
    expect(wav.samples.length / wav.sampleRate).toBeCloseTo(r.duration, 2);
  });
});
