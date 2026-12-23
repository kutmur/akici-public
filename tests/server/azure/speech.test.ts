import { describe, expect, it } from "vitest";
import { createAzureSpeechClient, resolveAzureVoice } from "../../../src/server/adapters/azure/speech";
import { FakeClock } from "../../../src/server/adapters/clock";
import { createLogger } from "../../../src/server/adapters/log";
import { encodeWav } from "../../../src/server/tts/wav";
import { scriptedFetch } from "../../support/fetch";
import { tone } from "../../support/audio";

const KEY = "azk-SENTINEL-0123456789abcdef";
const voiceMap = { ece: "tr-TR-EmelNeural", deniz: "tr-TR-AhmetNeural" };
const wav = () => encodeWav(tone(0.2, 24000), 24000);
const ok = () => new Response(wav(), { status: 200 });
const err = (status: number, headers: Record<string, string> = {}) => new Response(`bad ${KEY}`, { status, headers });

function setup(replies: Array<Response | (() => Response)>, maxAttempts?: number) {
  const f = scriptedFetch(replies);
  const lines: string[] = [];
  const clock = new FakeClock(0, true);
  const client = createAzureSpeechClient({
    apiKey: KEY,
    region: "westeurope",
    voiceMap,
    fetch: f.fetch,
    clock,
    logger: createLogger({ sink: (l) => lines.push(l) }),
    maxAttempts,
    random: () => 0.5,
  });
  return { client, calls: f.calls, lines, clock };
}

describe("createAzureSpeechClient", () => {
  it("posts SSML with the Azure headers and maps the voice", async () => {
    const { client, calls } = setup([ok()]);
    const r = await client.synthesize({ text: "Merhaba <dunya> & 'ben' \"sen\"", voice: "deniz" });
    expect(client.name).toBe("azure");
    expect(r.sampleRate).toBe(24000);
    expect(new TextDecoder().decode(r.audio.subarray(0, 4))).toBe("RIFF");
    expect(calls[0].url).toBe("https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1");
    const h = calls[0].init?.headers as Record<string, string>;
    expect(h["Ocp-Apim-Subscription-Key"]).toBe(KEY);
    expect(h["Content-Type"]).toBe("application/ssml+xml");
    expect(h["X-Microsoft-OutputFormat"]).toBe("riff-24khz-16bit-mono-pcm");
    expect(h["User-Agent"]).toBe("akici");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.body).toBe(
      "<speak version='1.0' xml:lang='tr-TR'><voice xml:lang='tr-TR' name='tr-TR-AhmetNeural'>" +
        "Merhaba &lt;dunya&gt; &amp; &apos;ben&apos; &quot;sen&quot;</voice></speak>",
    );
  });

  it("maps unknown voices to the ece entry and passes Azure names through", () => {
    expect(resolveAzureVoice(voiceMap, "zzz")).toBe("tr-TR-EmelNeural");
    expect(resolveAzureVoice({ deniz: "x" }, "zzz")).toBe("tr-TR-EmelNeural");
    expect(resolveAzureVoice(voiceMap, "tr-TR-AhmetNeural")).toBe("tr-TR-AhmetNeural");
  });

  it("retries 429 honoring Retry-After, then succeeds", async () => {
    const { client, calls, clock } = setup([err(429, { "Retry-After": "2" }), ok()]);
    await client.synthesize({ text: "a", voice: "ece" });
    expect(calls).toHaveLength(2);
    expect(clock.sleeps).toEqual([2000]);
  });

  it("retries 503 and gives up with a retryable TTS_UNAVAILABLE", async () => {
    const { client, calls } = setup([err(503), err(503), err(502)], 3);
    await expect(client.synthesize({ text: "a", voice: "ece" })).rejects.toMatchObject({
      code: "TTS_UNAVAILABLE",
      retryable: true,
    });
    expect(calls).toHaveLength(3);
  });

  it("exhausted 429 surfaces TTS_RATE_LIMITED", async () => {
    const { client } = setup([err(429), err(429)], 2);
    await expect(client.synthesize({ text: "a", voice: "ece" })).rejects.toMatchObject({ code: "TTS_RATE_LIMITED" });
  });

  it("does not retry 401 and never leaks the key", async () => {
    const { client, calls, lines } = setup([err(401), ok()]);
    const e = await client.synthesize({ text: "a", voice: "ece" }).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: "TTS_AUTH", retryable: false });
    expect(calls).toHaveLength(1);
    expect(String((e as Error).message)).not.toContain(KEY);
    expect(lines.join("\n")).not.toContain(KEY);
    expect(lines.join("\n")).toContain("TTS_AUTH");
  });

  it("does not retry 400 and treats network failures as unavailable", async () => {
    const a = setup([err(400)]);
    await expect(a.client.synthesize({ text: "a", voice: "ece" })).rejects.toMatchObject({
      code: "TTS_REQUEST_INVALID",
    });
    const b = setup([
      () => {
        throw new TypeError("fetch failed");
      },
      ok(),
    ]);
    await expect(b.client.synthesize({ text: "a", voice: "ece" })).resolves.toBeDefined();
    expect(b.calls).toHaveLength(2);
  });

  it("rejects a body that is not a WAV", async () => {
    const { client } = setup([new Response("nope", { status: 200 })]);
    await expect(client.synthesize({ text: "a", voice: "ece" })).rejects.toMatchObject({ code: "TTS_BAD_AUDIO" });
  });
});
