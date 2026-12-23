import { describe, expect, it, vi } from "vitest";
import {
  LlmAuthError,
  LlmBudgetExhaustedError,
  LlmRateLimitedError,
  LlmRequestError,
  LlmSafetyBlockedError,
  LlmUnavailableError,
} from "../../../src/core/errors";
import type { Clock, LogFields, Logger } from "../../../src/core/ports";
import {
  createGeminiClient,
  thinkingConfigFor,
  toGeminiError,
  type GeminiChunk,
  type GeminiSdkLike,
  type GeminiStreamParams,
} from "../../../src/server/adapters/gemini";
import type { GeminiThinkingLevelName } from "../../../src/server/adapters/gemini/client";

const KEY = "SENTINEL_KEY_abcdefghijklmnopqrstuvwxyz0123";

class ApiErr extends Error {
  constructor(
    readonly status: number,
    body: unknown,
  ) {
    super(typeof body === "string" ? body : JSON.stringify(body));
  }
}
const body = (code: number, status: string, reason?: string, extra: object[] = []) => ({
  error: {
    code,
    message: `secret ${KEY} echoed`,
    status,
    details: [...(reason ? [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason }] : []), ...extra],
  },
});

function memLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const mk = (level: string) => (m: string, f?: LogFields) => void lines.push(JSON.stringify({ level, m, ...f }));
  const logger: Logger = { info: mk("info"), warn: mk("warn"), error: mk("error"), child: () => logger };
  return { logger, lines };
}

const clock: Clock = { now: () => Date.now(), sleep: async () => {} };

type Script = Array<GeminiChunk[] | Error>;
function fakeSdk(script: Script): { sdk: GeminiSdkLike; params: GeminiStreamParams[] } {
  const params: GeminiStreamParams[] = [];
  let i = 0;
  const sdk: GeminiSdkLike = {
    async generateContentStream(p) {
      params.push(p);
      const step = script[Math.min(i++, script.length - 1)];
      if (step === undefined) throw new Error("empty script");
      if (step instanceof Error) throw step;
      return (async function* () {
        for (const c of step) yield c;
      })();
    },
  };
  return { sdk, params };
}

function make(
  script: Script,
  o: {
    model?: string;
    maxAttempts?: number;
    timeoutMs?: number;
    thinkingLevel?: GeminiThinkingLevelName;
  } = {},
) {
  const { sdk, params } = fakeSdk(script);
  const log = memLogger();
  const client = createGeminiClient({
    apiKey: KEY,
    model: o.model ?? "gemini-2.5-flash-lite",
    timeoutMs: o.timeoutMs ?? 5000,
    maxOutputTokens: 8000,
    logger: log.logger,
    clock,
    maxAttempts: o.maxAttempts,
    thinkingLevel: o.thinkingLevel,
    sdkFactory: () => sdk,
  });
  return { client, params, ...log };
}

const req = {
  messages: [
    { role: "system" as const, content: "sys A" },
    { role: "user" as const, content: "hello" },
    { role: "assistant" as const, content: "prev" },
    { role: "system" as const, content: "sys B" },
    { role: "user" as const, content: "again" },
  ],
};
const ok: GeminiChunk[] = [{ text: "hi", candidates: [{ finishReason: "STOP" }] }];

describe("gemini client success path", () => {
  it("assembles content, takes usage from the last chunk, reports progress", async () => {
    const { client, lines } = make([
      [
        { text: "ab", usageMetadata: { promptTokenCount: 5 } },
        { text: "cde", usageMetadata: {} },
        {
          text: "",
          candidates: [{ finishReason: "STOP" }],
          usageMetadata: {
            promptTokenCount: 10,
            candidatesTokenCount: 20,
            thoughtsTokenCount: 3,
            cachedContentTokenCount: 4,
          },
        },
      ],
    ]);
    const progress: number[] = [];
    const r = await client.complete(req, { onProgress: (p) => progress.push(p.contentChars) });
    expect(r.content).toBe("abcde");
    expect(r.finishReason).toBe("stop");
    expect(r.provider).toBe("gemini");
    expect(r.model).toBe("gemini-2.5-flash-lite");
    expect(r.usageDetail).toEqual({ inputTokens: 10, outputTokens: 20, cachedInputTokens: 4, thoughtTokens: 3 });
    expect(r.usage).toEqual({ promptTokens: 10, completionTokens: 23 });
    expect(progress).toEqual([2, 5]);
    expect(lines.some((l) => l.includes("gemini.response") && l.includes('"outputTok":20'))).toBe(true);
  });

  it("treats thought parts as progress only and never as content", async () => {
    const part = (text: string, thought?: boolean) => ({ text, ...(thought ? { thought: true } : {}) });
    const { client } = make(
      [
        [
          { text: "", candidates: [{ content: { parts: [part("planning the slides", true)] } }] },
          { text: "ab", candidates: [{ content: { parts: [part("more thinking", true), part("ab")] } }] },
          { text: "c", candidates: [{ content: { parts: [part("c")] }, finishReason: "STOP" }] },
        ],
      ],
      { model: "gemini-3.6-flash" },
    );
    const progress: Array<[number, number]> = [];
    const r = await client.complete(req, { onProgress: (p) => progress.push([p.contentChars, p.reasoningChars]) });
    expect(r.content).toBe("abc");
    expect(progress).toEqual([
      [0, 19],
      [0, 32],
      [2, 32],
      [3, 32],
    ]);
  });

  it("requests thought summaries for gemini-3 models only", async () => {
    const a = make([ok], { model: "gemini-3.6-flash" });
    await a.client.complete(req);
    expect(a.params[0]?.config.thinkingConfig).toMatchObject({ includeThoughts: true });
    const b = make([ok], { model: "gemini-2.5-flash-lite" });
    await b.client.complete(req);
    expect(b.params[0]?.config.thinkingConfig).toEqual({ thinkingBudget: 0 });
  });

  it("maps finish reasons", async () => {
    const len = await make([[{ text: "x", candidates: [{ finishReason: "MAX_TOKENS" }] }]]).client.complete(req);
    expect(len.finishReason).toBe("length");
    const other = await make([[{ text: "x", candidates: [{ finishReason: "OTHER" }] }]]).client.complete(req);
    expect(other.finishReason).toBe("other");
  });

  it("empty content with MAX_TOKENS is budget exhausted", async () => {
    const { client } = make([[{ text: "", candidates: [{ finishReason: "MAX_TOKENS" }] }]]);
    await expect(client.complete(req)).rejects.toBeInstanceOf(LlmBudgetExhaustedError);
  });

  it("maps system messages to systemInstruction and roles to user/model", async () => {
    const { client, params } = make([ok]);
    await client.complete({ ...req, temperature: 0.3, maxTokens: 123 });
    const p = params[0];
    expect(p?.config.systemInstruction).toBe("sys A\n\nsys B");
    expect(p?.contents.map((c) => c.role)).toEqual(["user", "model", "user"]);
    expect(p?.config.temperature).toBe(0.3);
    expect(p?.config.maxOutputTokens).toBe(123);
  });

  it("omits systemInstruction without system messages and uses the default max tokens", async () => {
    const { client, params } = make([ok]);
    await client.complete({ messages: [{ role: "user", content: "x" }] });
    expect(params[0]?.config.systemInstruction).toBeUndefined();
    expect(params[0]?.config.maxOutputTokens).toBe(8000);
  });

  it("rejects a request without user content", async () => {
    const { client } = make([ok]);
    await expect(client.complete({ messages: [{ role: "system", content: "s" }] })).rejects.toBeInstanceOf(
      LlmRequestError,
    );
  });
});

describe("thinking config", () => {
  it("uses a zero budget for gemini-2.5", () => {
    expect(thinkingConfigFor("gemini-2.5-flash-lite")).toEqual({ thinkingBudget: 0 });
  });
  it("uses MINIMAL level for gemini-3 and later, never both", () => {
    for (const m of ["gemini-3.5-flash-lite", "gemini-4-pro"]) {
      const c = thinkingConfigFor(m);
      expect(c).toEqual({ thinkingLevel: "MINIMAL", includeThoughts: true });
      expect(c && "thinkingBudget" in c).toBe(false);
    }
  });
  it("uses LOW for gemini-3.8-flash, gemini-3.6-flash and gemini-3.1-flash-lite (no MINIMAL), MINIMAL for other flash-lite", () => {
    expect(thinkingConfigFor("gemini-3.8-flash")).toEqual({ thinkingLevel: "LOW", includeThoughts: true });
    expect(thinkingConfigFor("gemini-3.6-flash")).toEqual({ thinkingLevel: "LOW", includeThoughts: true });
    expect(thinkingConfigFor("gemini-3.1-flash-lite")).toEqual({ thinkingLevel: "LOW", includeThoughts: true });
    expect(thinkingConfigFor("gemini-3.8-flash-lite")).toEqual({ thinkingLevel: "MINIMAL", includeThoughts: true });
    expect(thinkingConfigFor("gemini-3.6-flash-lite")).toEqual({ thinkingLevel: "MINIMAL", includeThoughts: true });
  });
  it("applies a level override to level-based models only", () => {
    expect(thinkingConfigFor("gemini-3.8-flash", "high")).toEqual({ thinkingLevel: "HIGH", includeThoughts: true });
    expect(thinkingConfigFor("gemini-3.1-flash-lite", "low")).toEqual({ thinkingLevel: "LOW", includeThoughts: true });
    expect(thinkingConfigFor("gemini-3.6-flash", "medium")).toEqual({ thinkingLevel: "MEDIUM", includeThoughts: true });
    expect(thinkingConfigFor("gemini-2.5-flash-lite", "high")).toEqual({ thinkingBudget: 0 });
    expect(thinkingConfigFor("other-model", "high")).toBeUndefined();
  });
  it("passes the client thinkingLevel option through to the SDK", async () => {
    const a = make([ok], { model: "gemini-3.8-flash" });
    await a.client.complete(req);
    expect(a.params[0]?.config.thinkingConfig).toEqual({ thinkingLevel: "LOW", includeThoughts: true });
    const b = make([ok], { model: "gemini-3.8-flash", thinkingLevel: "medium" });
    await b.client.complete(req);
    expect(b.params[0]?.config.thinkingConfig).toEqual({ thinkingLevel: "MEDIUM", includeThoughts: true });
  });
  it("sends none for unknown families and passes it through to the SDK", async () => {
    expect(thinkingConfigFor("other-model")).toBeUndefined();
    const a = make([ok], { model: "gemini-3.1-flash-lite" });
    await a.client.complete(req);
    expect(a.params[0]?.config.thinkingConfig).toEqual({ thinkingLevel: "LOW", includeThoughts: true });
    expect(a.params[0]?.model).toBe("gemini-3.1-flash-lite");
  });
});

describe("toGeminiError", () => {
  const keyInvalid = new ApiErr(400, body(400, "INVALID_ARGUMENT", "API_KEY_INVALID"));
  it("auth", () => {
    expect(toGeminiError(keyInvalid)).toBeInstanceOf(LlmAuthError);
    for (const s of [401, 403]) {
      expect(toGeminiError(new ApiErr(s, "x"))).toBeInstanceOf(LlmAuthError);
    }
  });
  it("429", () => {
    const e = new ApiErr(
      429,
      body(429, "RESOURCE_EXHAUSTED", undefined, [
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "34s" },
      ]),
    );
    const sys = toGeminiError(e);
    expect(sys).toBeInstanceOf(LlmRateLimitedError);
    expect(sys.retryable).toBe(true);
    expect(sys.retryAfterMs).toBe(34000);
  });
  it("429 honors a Retry-After header when no RetryInfo", () => {
    const e = Object.assign(new ApiErr(429, "not json"), { headers: { "retry-after": "7" } });
    expect(toGeminiError(e).retryAfterMs).toBe(7000);
  });
  it("5xx, 504 and network errors are unavailable", () => {
    for (const s of [500, 503, 504]) {
      const e = toGeminiError(new ApiErr(s, body(s, "UNAVAILABLE")));
      expect(e).toBeInstanceOf(LlmUnavailableError);
      expect(e.retryable).toBe(true);
    }
    expect(toGeminiError(new TypeError("fetch failed"))).toBeInstanceOf(LlmUnavailableError);
  });
  it("other 4xx is a request error", () => {
    expect(toGeminiError(new ApiErr(400, body(400, "INVALID_ARGUMENT")))).toBeInstanceOf(LlmRequestError);
    expect(toGeminiError(new ApiErr(404, "nope"))).toBeInstanceOf(LlmRequestError);
  });
  it("messages carry only the status code", () => {
    const m = toGeminiError(keyInvalid).message;
    expect(m).toContain("400");
    expect(m).not.toContain(KEY);
    expect(m).not.toContain("echoed");
  });
});

describe("safety", () => {
  it("promptFeedback.blockReason", async () => {
    const { client } = make([[{ promptFeedback: { blockReason: "SAFETY" } }]]);
    await expect(client.complete(req)).rejects.toBeInstanceOf(LlmSafetyBlockedError);
  });
  it.each(["SAFETY", "RECITATION", "PROHIBITED_CONTENT", "BLOCKLIST"])("finishReason %s", async (fr) => {
    const { client } = make([[{ text: "partial", candidates: [{ finishReason: fr }] }]]);
    await expect(client.complete(req)).rejects.toBeInstanceOf(LlmSafetyBlockedError);
  });
});

describe("retry, abort, timeout", () => {
  it("retries once on 503 then succeeds", async () => {
    const { client, params } = make([new ApiErr(503, body(503, "UNAVAILABLE")), ok]);
    const r = await client.complete(req);
    expect(r.content).toBe("hi");
    expect(params).toHaveLength(2);
  });
  it("gives up after maxAttempts", async () => {
    const { client, params } = make([new ApiErr(503, body(503, "UNAVAILABLE"))]);
    await expect(client.complete(req)).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(params).toHaveLength(2);
  });
  it("does not retry a 400", async () => {
    const { client, params } = make([new ApiErr(400, body(400, "INVALID_ARGUMENT")), ok]);
    await expect(client.complete(req)).rejects.toBeInstanceOf(LlmRequestError);
    expect(params).toHaveLength(1);
  });
  it("does not retry when the server asks for a very long wait", async () => {
    const e = new ApiErr(429, body(429, "RESOURCE_EXHAUSTED", undefined, [{ retryDelay: "3600s" }]));
    const { client, params } = make([e, ok]);
    await expect(client.complete(req)).rejects.toBeInstanceOf(LlmRateLimitedError);
    expect(params).toHaveLength(1);
  });

  const hanging = (): GeminiSdkLike => ({
    async generateContentStream(p) {
      return (async function* (): AsyncGenerator<GeminiChunk> {
        await new Promise<void>((_res, rej) =>
          p.config.abortSignal.addEventListener("abort", () => rej(new Error("aborted"))),
        );
        yield {};
      })();
    },
  });
  const hangingClient = (timeoutMs: number) =>
    createGeminiClient({
      apiKey: KEY,
      model: "gemini-2.5-flash-lite",
      timeoutMs,
      maxOutputTokens: 100,
      logger: memLogger().logger,
      clock,
      maxAttempts: 1,
      sdkFactory: hanging,
    });

  it("propagates the caller's abort reason", async () => {
    const ctrl = new AbortController();
    const reason = new Error("user cancelled");
    const p = hangingClient(5000).complete(req, { signal: ctrl.signal });
    setTimeout(() => ctrl.abort(reason), 10);
    await expect(p).rejects.toBe(reason);
  });
  it("rejects immediately with an already-aborted signal", async () => {
    const reason = new Error("pre");
    await expect(hangingClient(5000).complete(req, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });
  it("times out as LlmUnavailableError", async () => {
    await expect(hangingClient(20).complete(req)).rejects.toBeInstanceOf(LlmUnavailableError);
  });
});

describe("stall timer and retry log", () => {
  function manualTimers() {
    let now = 0;
    let next = 1;
    let list: Array<{ id: number; at: number; fn: () => void }> = [];
    return {
      timers: {
        setTimeout(fn: () => void, ms: number) {
          list.push({ id: next, at: now + ms, fn });
          return next++;
        },
        clearTimeout(h: unknown) {
          list = list.filter((t) => t.id !== h);
        },
      },
      tick(ms: number) {
        now += ms;
        const due = list.filter((t) => t.at <= now);
        list = list.filter((t) => t.at > now);
        for (const t of due) t.fn();
      },
    };
  }
  const flush = () => new Promise<void>((r) => setImmediate(r));

  function gatedSdk() {
    const queue: GeminiChunk[] = [];
    let wake: (() => void) | undefined;
    const sdk: GeminiSdkLike = {
      async generateContentStream(p) {
        const signal = p.config.abortSignal;
        return (async function* (): AsyncGenerator<GeminiChunk> {
          for (;;) {
            if (signal.aborted) throw new Error("aborted");
            const c = queue.shift();
            if (c) {
              yield c;
              if (c.candidates?.[0]?.finishReason) return;
              continue;
            }
            await new Promise<void>((res) => {
              wake = res;
              signal.addEventListener("abort", () => res(), { once: true });
            });
          }
        })();
      },
    };
    return {
      sdk,
      push(c: GeminiChunk) {
        queue.push(c);
        wake?.();
      },
    };
  }

  function stallClient(stallTimeoutMs: number, timeoutMs: number) {
    const t = manualTimers();
    const g = gatedSdk();
    const client = createGeminiClient({
      apiKey: KEY,
      model: "gemini-2.5-flash-lite",
      timeoutMs,
      stallTimeoutMs,
      maxOutputTokens: 100,
      logger: memLogger().logger,
      clock,
      maxAttempts: 1,
      sdkFactory: () => g.sdk,
      timers: t.timers,
    });
    return { client, ...t, push: g.push };
  }

  it("aborts only after no chunk arrived for stallTimeoutMs", async () => {
    const s = stallClient(1000, 100_000);
    const p = s.client.complete(req);
    const settled = vi.fn();
    p.then(settled, settled);
    await flush();
    for (let i = 0; i < 5; i++) {
      s.tick(900);
      s.push({ text: "x" });
      await flush();
    }
    expect(settled).not.toHaveBeenCalled();
    s.tick(999);
    await flush();
    expect(settled).not.toHaveBeenCalled();
    s.tick(1);
    await expect(p).rejects.toThrow(/stalled/);
    expect(await p.catch((e: unknown) => e)).toBeInstanceOf(LlmUnavailableError);
  });

  it("keeps the absolute timeout as a safety cap", async () => {
    const s = stallClient(1000, 3000);
    const p = s.client.complete(req);
    const settled = vi.fn();
    p.then(settled, settled);
    await flush();
    for (let i = 0; i < 2; i++) {
      s.tick(900);
      s.push({ text: "x" });
      await flush();
    }
    expect(settled).not.toHaveBeenCalled();
    s.tick(900);
    s.push({ text: "x" });
    await flush();
    s.tick(300);
    await expect(p).rejects.toThrow(/timed out/);
  });

  it("completes a stream that keeps moving past the stall timeout", async () => {
    const s = stallClient(1000, 100_000);
    const p = s.client.complete(req);
    await flush();
    for (let i = 0; i < 10; i++) {
      s.tick(800);
      s.push({ text: "ab" });
      await flush();
    }
    s.push({ text: "!", candidates: [{ finishReason: "STOP" }] });
    await expect(p).resolves.toMatchObject({ content: `${"ab".repeat(10)}!` });
  });

  it("logs each retry with the upstream status and error code", async () => {
    const { client, lines } = make([new ApiErr(503, body(503, "UNAVAILABLE")), ok]);
    await client.complete(req);
    const retry = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.m === "gemini.retry");
    expect(retry).toMatchObject({ level: "warn", attempt: 1, status: 503, code: "LLM_UNAVAILABLE" });
  });
});

describe("secret hygiene", () => {
  it("never leaks the key in errors or logs", async () => {
    const cases: Script[] = [
      [new ApiErr(400, body(400, "INVALID_ARGUMENT", "API_KEY_INVALID"))],
      [new ApiErr(429, body(429, "RESOURCE_EXHAUSTED"))],
      [new ApiErr(503, body(503, "UNAVAILABLE"))],
      [new Error(`boom ${KEY}`)],
    ];
    for (const script of cases) {
      const { client, lines } = make(script);
      const err = await client.complete(req).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect(String((err as Error).message)).not.toContain(KEY);
      expect(lines.join("\n")).not.toContain(KEY);
      expect(lines.some((l) => l.includes("gemini.error"))).toBe(true);
    }
  });
});
