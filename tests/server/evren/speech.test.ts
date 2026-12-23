import { describe, expect, it } from "vitest";
import { TtsRateLimitedError, TtsRequestError, TtsUnavailableError } from "../../../src/core/errors";
import { FakeClock } from "../../../src/server/adapters/clock";
import {
  createEvrenSpeechClient,
  parseQuotaWeight,
  timeoutFor,
  type EvrenSpeechDeps,
  type EvrenTtsResult,
} from "../../../src/server/adapters/evren/speech";
import { encodeWav } from "../../../src/server/tts/wav";
import { tone } from "../../support/audio";
import { KEY, errorResponse, memoryLogger, type Call } from "./helpers";

const wav = () => encodeWav(tone(0.2, 48000), 48000);
const ok = () =>
  new Response(wav(), {
    status: 200,
    headers: { "content-type": "audio/wav", "x-evren-request-id": "evr-1", "x-request-id": "req-1" },
  });

type Reply = (init: RequestInit | undefined) => Response | Promise<Response>;

function setup(replies: Reply[], extra: Partial<EvrenSpeechDeps> = {}) {
  const calls: Call[] = [];
  const f: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    calls.push({
      method: req.method,
      path: new URL(req.url).pathname,
      headers: req.headers,
      body: (await req.json()) as Record<string, unknown>,
    });
    const next = replies.shift();
    if (!next) throw new Error("unexpected extra call");
    return next(init);
  };
  const clock = new FakeClock(1_000_000, true);
  const log = memoryLogger();
  const client = createEvrenSpeechClient({
    config: { apiKey: KEY, baseUrl: "https://evren.test/v1", timeoutMs: 60000, model: "voxcpm2" },
    logger: log.logger,
    clock,
    fetch: f,
    random: () => 1,
    ...extra,
  });
  return { client, calls, clock, ...log };
}

const hang: Reply = (init) =>
  new Promise<Response>((_, reject) => {
    const signal = init?.signal;
    if (!signal) return;
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

const stalled: Reply = () => {
  const bytes = wav();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes.slice(0, bytes.length >> 1));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "audio/wav" } });
};

describe("EVREN speech client", () => {
  it("posts the speech request with Bearer auth and returns WAV bytes", async () => {
    const s = setup([ok]);
    const r = await s.client.synthesize({ text: "Merhaba dünya.", voice: "ece" });
    expect(r.sampleRate).toBe(48000);
    expect(r.requestId).toBe("evr-1");
    expect(r.audio.length).toBeGreaterThan(44);
    const c = s.calls[0]!;
    expect(c.path).toBe("/v1/audio/speech");
    expect(c.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(c.body).toEqual({ model: "voxcpm2", voice: "ece", input: "Merhaba dünya.", response_format: "wav" });
  });

  it("honors Retry-After on 429 then succeeds", async () => {
    const s = setup([() => errorResponse(429, "rate_limit_exceeded", { "retry-after": "3" }), ok]);
    await s.client.synthesize({ text: "x", voice: "ece" });
    expect(s.clock.sleeps).toEqual([3000]);
    expect(s.calls).toHaveLength(2);
  });

  it("retries model_capacity_exhausted", async () => {
    const s = setup([() => errorResponse(503, "model_capacity_exhausted"), ok]);
    await s.client.synthesize({ text: "x", voice: "ece" });
    expect(s.calls).toHaveLength(2);
  });

  it("does not retry a 400 and maps it to TtsRequestError", async () => {
    const s = setup([() => errorResponse(400, "invalid_request_error")]);
    await expect(s.client.synthesize({ text: "x", voice: "ece" })).rejects.toBeInstanceOf(TtsRequestError);
    expect(s.calls).toHaveLength(1);
  });

  it("gives up after 3 attempts with a typed retryable error", async () => {
    const s = setup(Array.from({ length: 3 }, () => () => errorResponse(429, "rate_limit_exceeded")));
    await expect(s.client.synthesize({ text: "x", voice: "ece" })).rejects.toBeInstanceOf(TtsRateLimitedError);
    expect(s.calls).toHaveLength(3);
    const s2 = setup(
      Array.from({ length: 10 }, () => () => errorResponse(503, "service_busy")),
      { capacityBudgetMs: 3000 },
    );
    await expect(s2.client.synthesize({ text: "x", voice: "ece" })).rejects.toBeInstanceOf(TtsUnavailableError);
    expect(s2.calls).toHaveLength(2);
  });

  it("rejects a body that is not a WAV", async () => {
    const s = setup([() => new Response("<html>nope</html>", { status: 200 })]);
    await expect(s.client.synthesize({ text: "x", voice: "ece" })).rejects.toThrow(/not a WAV/);
    expect(s.calls).toHaveLength(1);
  });

  it("rejects over-long input without calling the network", async () => {
    const s = setup([]);
    await expect(s.client.synthesize({ text: "a".repeat(4097), voice: "ece" })).rejects.toBeInstanceOf(TtsRequestError);
    expect(s.calls).toHaveLength(0);
  });

  it("logs the request without leaking the key or the text", async () => {
    const s = setup([() => errorResponse(503, "model_capacity_exhausted"), ok]);
    await s.client.synthesize({ text: "gizli metin burada", voice: "ece" });
    const dump = JSON.stringify(s.lines);
    expect(dump).not.toContain(KEY);
    expect(dump).not.toContain("SECRETSECRET");
    expect(dump).not.toContain("gizli metin");
    const line = s.lines.find((l) => l.msg === "evren.tts")!;
    expect(line.f).toMatchObject({ model: "voxcpm2", voice: "ece", chars: 18, requestId: "evr-1" });
  });

  it("parses, logs and returns the quota weight with header and total timings", async () => {
    const s = setup([
      () =>
        new Response(wav(), {
          status: 200,
          headers: { "content-type": "audio/wav", "x-evren-request-id": "evr-9", "x-evren-quota-weight": "2" },
        }),
    ]);
    const r: EvrenTtsResult = await s.client.synthesize({ text: "Merhaba.", voice: "ece" });
    expect(r.quotaWeight).toBe(2);
    const line = s.lines.find((l) => l.msg === "evren.tts")!;
    expect(line.f).toMatchObject({ chars: 8, quotaWeight: 2, requestId: "evr-9" });
    expect(typeof line.f?.headersMs).toBe("number");
    expect(typeof line.f?.totalMs).toBe("number");
  });

  it("leaves the quota weight out when the header is missing", async () => {
    const s = setup([ok]);
    const r: EvrenTtsResult = await s.client.synthesize({ text: "x", voice: "ece" });
    expect(r.quotaWeight).toBeUndefined();
    expect(s.lines.find((l) => l.msg === "evren.tts")!.f?.quotaWeight).toBeUndefined();
  });

  it("retries a header timeout once, then fails with TtsUnavailableError", async () => {
    const asked: number[] = [];
    const s = setup([hang, hang, ok], {
      requestTimeoutMs: (chars) => {
        asked.push(chars);
        return 20;
      },
    });
    await expect(s.client.synthesize({ text: "zaman asimi", voice: "ece" })).rejects.toBeInstanceOf(
      TtsUnavailableError,
    );
    expect(s.calls).toHaveLength(2);
    expect(asked).toEqual([11, 11]);
    expect(s.lines.filter((l) => l.msg === "evren.tts.error").every((l) => l.f?.timeout === true)).toBe(true);
  });

  it("recovers when the retry after a timeout succeeds", async () => {
    const s = setup([hang, ok], { requestTimeoutMs: () => 20 });
    const r = await s.client.synthesize({ text: "x", voice: "ece" });
    expect(r.sampleRate).toBe(48000);
    expect(s.calls).toHaveLength(2);
  });

  it("times out a stalled body after the idle timeout, at most twice", async () => {
    const s = setup([stalled, stalled, ok], { bodyIdleTimeoutMs: 20 });
    const err = await s.client.synthesize({ text: "x", voice: "ece" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TtsUnavailableError);
    expect((err as Error).message).toMatch(/stalled for 20 ms/);
    expect(s.calls).toHaveLength(2);
  });

  it("never retries an aborted request", async () => {
    const ac = new AbortController();
    const s = setup([
      (init) => {
        setTimeout(() => ac.abort(new Error("cancelled")), 5);
        return hang(init);
      },
      ok,
    ]);
    await expect(s.client.synthesize({ text: "x", voice: "ece" }, ac.signal)).rejects.toThrow();
    expect(s.calls).toHaveLength(1);
    expect(s.lines.some((l) => l.msg === "evren.tts.retry")).toBe(false);
  });
});

describe("timeoutFor", () => {
  it("grows with the input at twice the worst measured speed, clamped to [20 s, 180 s]", () => {
    expect(timeoutFor(0)).toBe(20_000);
    expect(timeoutFor(10)).toBe(20_000);
    expect(timeoutFor(100)).toBe(38_000);
    expect(timeoutFor(318)).toBe(88_140);
    expect(timeoutFor(700)).toBe(176_000);
    expect(timeoutFor(800)).toBe(180_000);
    expect(timeoutFor(4096)).toBe(180_000);
  });
});

describe("parseQuotaWeight", () => {
  it.each([
    ["1", 1],
    ["2", 2],
    [" 1.5 ", 1.5],
    ["", undefined],
    ["0", undefined],
    ["-1", undefined],
    ["abc", undefined],
    [null, undefined],
  ])("parses %j", (v, want) => {
    expect(parseQuotaWeight(v)).toBe(want);
  });
});
