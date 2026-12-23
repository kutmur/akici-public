import { describe, expect, it } from "vitest";
import {
  LlmBudgetExhaustedError,
  LlmCapacityExhaustedError,
  LlmExecutionUnknownError,
  LlmRateLimitedError,
  LlmRequestError,
  LlmTermsNotAcceptedError,
  LlmUnavailableError,
} from "../../../src/core/errors";
import type { LlmProgress } from "../../../src/core/ports";
import { KEY, card, chunk, data, errorResponse, okStream, req, setup } from "./helpers";

describe("EVREN client", () => {
  it("streams content, keeps reasoning out, counts both, skips keep-alive lines", async () => {
    const s = setup([() => okStream()]);
    const progress: LlmProgress[] = [];
    const r = await s.client.complete(req, { onProgress: (p) => progress.push(p) });
    expect(r.content).toBe("Hello");
    expect(r.finishReason).toBe("stop");
    expect(r.usage).toEqual({ promptTokens: 5, completionTokens: 9 });
    expect(r.usageDetail).toEqual({ inputTokens: 5, outputTokens: 9 });
    expect(r.requestId).toBe("req-123");
    expect(r.dailyRemainingTokens).toBe(999000);
    expect(progress.at(-1)).toEqual({ contentChars: 5, reasoningChars: 6 });
    expect(progress.some((p) => p.reasoningChars > 0 && p.contentChars === 0)).toBe(true);
  });

  it("maps the final usage chunk: reasoning and cached tokens split out, EVREN credits as costCr", async () => {
    const usage = {
      prompt_tokens: 33,
      completion_tokens: 28,
      total_tokens: 61,
      prompt_tokens_details: { cached_tokens: 3 },
      completion_tokens_details: { reasoning_tokens: 24 },
      evren: { credits_charged_cr: "0.0001" },
    };
    const lines = [
      chunk({ content: "pong" }, "stop"),
      data({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [], usage }),
      "data: [DONE]\n",
    ];
    const s = setup([() => okStream({}, lines)]);
    const r = await s.client.complete(req);
    expect(r.usageDetail).toEqual({ inputTokens: 33, outputTokens: 4, cachedInputTokens: 3, thoughtTokens: 24 });
    expect(r.costCr).toBeCloseTo(0.0001);
  });

  it("uses Bearer auth only and sends stream:true with max_tokens", async () => {
    const s = setup([() => okStream()]);
    await s.client.complete(req);
    const call = s.chatCalls()[0]!;
    expect(call.path).toBe("/v1/chat/completions");
    expect(call.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(call.headers.get("x-api-key")).toBeNull();
    expect(call.body).toMatchObject({ model: "test-model", stream: true, max_tokens: 4096, temperature: 0.2 });
    expect(s.calls.every((c) => c.method === "GET" || c.path === "/v1/chat/completions")).toBe(true);
  });

  it("honors Retry-After on rate_limit_exceeded and then succeeds", async () => {
    const s = setup([() => errorResponse(429, "rate_limit_exceeded", { "retry-after": "7" }), () => okStream()]);
    const r = await s.client.complete(req);
    expect(r.content).toBe("Hello");
    expect(s.clock.sleeps).toEqual([7000]);
  });

  it("retries model_capacity_exhausted with backoff", async () => {
    const s = setup([() => errorResponse(503, "model_capacity_exhausted"), () => okStream()]);
    await s.client.complete(req);
    expect(s.chatCalls()).toHaveLength(2);
    expect(s.clock.sleeps).toEqual([3000]);
    expect(
      s.lines.some(
        (l) => l.msg === "evren.retry" && l.f?.code === "model_capacity_exhausted" && l.f.endpoint === "chat",
      ),
    ).toBe(true);
  });

  it("honors Retry-After on busy codes and on codeless 5xx", async () => {
    const busy = setup([() => errorResponse(503, "service_busy", { "retry-after": "5" }), () => okStream()]);
    await busy.client.complete(req);
    expect(busy.clock.sleeps).toEqual([5250]);
    const plain = setup([() => errorResponse(502, "", { "retry-after": "3" }), () => okStream()]);
    await plain.client.complete(req);
    expect(plain.clock.sleeps).toEqual([3000]);
  });

  it("gives up after max attempts with a retryable error", async () => {
    const s = setup(
      Array.from({ length: 10 }, () => () => errorResponse(503, "service_busy")),
      undefined,
      { capacityBudgetMs: 7000 },
    );
    await expect(s.client.complete(req)).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(s.chatCalls()).toHaveLength(3);
    expect(s.clock.sleeps).toEqual([3000, 3000]);
  });

  it("surfaces a retryable unavailable error once the default capacity budget is spent", async () => {
    const s = setup(Array.from({ length: 20 }, () => () => errorResponse(503, "service_busy")));
    await expect(s.client.complete(req)).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(s.chatCalls().length).toBeGreaterThan(3);
    expect(s.clock.sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(120_000);
  });

  it("does not retry execution_unknown and surfaces the request id", async () => {
    const s = setup([() => errorResponse(503, "execution_unknown")]);
    const err = await s.client.complete(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmExecutionUnknownError);
    expect((err as Error).message).toContain("req-err");
    expect(s.chatCalls()).toHaveLength(1);
  });

  it("maps terms_not_accepted without retry", async () => {
    const s = setup([() => errorResponse(403, "terms_not_accepted")]);
    await expect(s.client.complete(req)).rejects.toBeInstanceOf(LlmTermsNotAcceptedError);
    expect(s.chatCalls()).toHaveLength(1);
  });

  it("does not retry daily_token_limit_exceeded and maps it to the capacity error", async () => {
    const s = setup([() => errorResponse(429, "daily_token_limit_exceeded", { "retry-after": "60" })]);
    const err = await s.client.complete(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmCapacityExhaustedError);
    expect((err as LlmCapacityExhaustedError).code).toBe("CAPACITY_EXHAUSTED");
    expect(s.chatCalls()).toHaveLength(1);
    expect(s.clock.sleeps).toEqual([]);
    expect(s.lines.some((l) => l.level === "warn" && l.msg === "evren.daily_token_limit")).toBe(true);
  });

  it("does not retry insufficient_credits and raises an error-level ops log without the key", async () => {
    const s = setup([() => errorResponse(402, "insufficient_credits")]);
    const err = await s.client.complete(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmCapacityExhaustedError);
    expect(s.chatCalls()).toHaveLength(1);
    const alert = s.lines.find((l) => l.msg === "evren.insufficient_credits");
    expect(alert?.level).toBe("error");
    expect(alert?.f).toMatchObject({ endpoint: "chat", model: "test-model", code: "insufficient_credits" });
    expect(JSON.stringify(s.lines)).not.toContain(KEY);
  });

  it("waits until resets_at on token_rate_limit_exceeded, then succeeds", async () => {
    const resetsAt = new Date(1_000_000 + 15_000).toISOString();
    const s = setup([
      () => errorResponse(429, "token_rate_limit_exceeded", {}, { resets_at: resetsAt }),
      () => okStream(),
    ]);
    const r = await s.client.complete(req);
    expect(r.content).toBe("Hello");
    expect(s.chatCalls()).toHaveLength(2);
    expect(s.clock.sleeps[0]).toBeGreaterThanOrEqual(14_000);
    expect(s.clock.sleeps[0]).toBeLessThanOrEqual(15_250);
  });

  it("retries auto_pool_exhausted like model_capacity_exhausted", async () => {
    const s = setup([() => errorResponse(503, "auto_pool_exhausted"), () => okStream()]);
    await s.client.complete(req);
    expect(s.chatCalls()).toHaveLength(2);
  });

  it("warns once when the daily remaining tokens drop below 10 percent", async () => {
    const low = { "x-evren-daily-remaining-tokens": "1000000" };
    const s = setup([() => okStream(low), () => okStream(low)]);
    await s.client.complete(req);
    await s.client.complete(req);
    const warns = s.lines.filter((l) => l.msg === "evren.daily_quota_low");
    expect(warns).toHaveLength(1);
    expect(warns[0]?.level).toBe("warn");
    expect(warns[0]?.f).toMatchObject({ dailyRemainingTokens: 1_000_000, dailyCapTokens: 25_000_000 });
  });

  it("does not warn while the daily remaining tokens are healthy", async () => {
    const s = setup([() => okStream({ "x-evren-daily-remaining-tokens": "24000000" })]);
    await s.client.complete(req);
    expect(s.lines.some((l) => l.msg === "evren.daily_quota_low")).toBe(false);
  });

  it("does not retry other 4xx", async () => {
    const s = setup([() => errorResponse(400, "invalid_request")]);
    await expect(s.client.complete(req)).rejects.toBeInstanceOf(LlmRequestError);
    expect(s.chatCalls()).toHaveLength(1);
  });

  it("decides by code, not status: 429 with a busy code is unavailable", async () => {
    const s = setup([() => errorResponse(429, "service_busy"), () => okStream()]);
    await s.client.complete(req);
    expect(s.chatCalls()).toHaveLength(2);
  });

  it("treats finish_reason length with empty content as budget exhausted", async () => {
    const s = setup([() => okStream({}, [chunk({ reasoning: "thinking..." }), chunk({}, "length"), "data: [DONE]\n"])]);
    await expect(s.client.complete(req)).rejects.toBeInstanceOf(LlmBudgetExhaustedError);
    expect(s.chatCalls()).toHaveLength(1);
  });

  it("reports usage and credits of a failed attempt so the router can record the spend", async () => {
    const usage = {
      prompt_tokens: 40,
      completion_tokens: 4096,
      total_tokens: 4136,
      evren: { credits_charged_cr: "0.0042" },
    };
    const lines = [
      chunk({ reasoning: "thinking..." }),
      chunk({}, "length"),
      data({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [], usage }),
      "data: [DONE]\n",
    ];
    const s = setup([() => okStream({}, lines)]);
    const seen: unknown[] = [];
    await expect(s.client.complete(req, { onFailedUsage: (u) => seen.push(u) })).rejects.toBeInstanceOf(
      LlmBudgetExhaustedError,
    );
    expect(seen).toEqual([{ usage: { inputTokens: 40, outputTokens: 4096 }, costCr: 0.0042 }]);
  });

  it("does not report failed usage when the stream carried none", async () => {
    const s = setup([() => okStream({}, [chunk({ reasoning: "thinking..." }), chunk({}, "length"), "data: [DONE]\n"])]);
    const seen: unknown[] = [];
    await expect(s.client.complete(req, { onFailedUsage: (u) => seen.push(u) })).rejects.toBeInstanceOf(
      LlmBudgetExhaustedError,
    );
    expect(seen).toEqual([]);
  });

  it("returns finishReason length when some content exists", async () => {
    const s = setup([() => okStream({}, [chunk({ content: "partial" }, "length"), "data: [DONE]\n"])]);
    const r = await s.client.complete(req);
    expect(r).toMatchObject({ content: "partial", finishReason: "length" });
  });

  it("sends optional params only when the card advertises them", async () => {
    const withCard = setup([() => okStream()]);
    const rich = createRich(withCard);
    await rich.complete(req);
    expect(withCard.chatCalls()[0]!.body).toMatchObject({ thinking: false, seed: 7 });
    expect(withCard.chatCalls()[0]!.body).not.toHaveProperty("reasoning_effort");
    expect(withCard.chatCalls()[0]!.body).not.toHaveProperty("stream_options");

    const bare = setup([() => okStream()], () => card({ supported_parameters: [] }));
    await createRich(bare).complete(req);
    const body = bare.chatCalls()[0]!.body!;
    for (const k of ["thinking", "seed", "reasoning_effort", "stop", "response_format", "stream_options"]) {
      expect(body).not.toHaveProperty(k);
    }

    const noCard = setup([() => okStream()], () => errorResponse(404, "model_not_found"));
    await createRich(noCard).complete(req);
    expect(noCard.chatCalls()[0]!.body).not.toHaveProperty("thinking");
    expect(noCard.lines.some((l) => l.msg === "evren.model_card_unavailable")).toBe(true);
  });

  it("sends thinking and reasoning_effort from config when the card supports them, with the default token budget", async () => {
    const mk = (cfg: typeof config, params: string[]) => {
      const s = setup([() => okStream()], () => card({ supported_parameters: params }));
      const client = createEvrenClient({ config: cfg, logger: s.logger, clock: s.clock, fetch: s.fetch });
      return { s, client };
    };
    const on = mk({ ...config, maxTokens: 16384 }, ["thinking", "reasoning_effort"]);
    await on.client.complete({ messages: req.messages });
    expect(on.s.chatCalls()[0]!.body).toMatchObject({ thinking: true, reasoning_effort: "medium", max_tokens: 16384 });

    const off = mk({ ...config, thinking: false, reasoningEffort: "low" }, ["thinking", "reasoning_effort"]);
    await off.client.complete(req);
    expect(off.s.chatCalls()[0]!.body).toMatchObject({ thinking: false, reasoning_effort: "low" });

    const none = mk(config, ["seed"]);
    await none.client.complete(req);
    expect(none.s.chatCalls()[0]!.body).not.toHaveProperty("thinking");
    expect(none.s.chatCalls()[0]!.body).not.toHaveProperty("reasoning_effort");
  });

  it("caps max_tokens by context_length minus the prompt estimate", async () => {
    const s = setup([() => okStream()], () => card({ context_length: 6000 }));
    await s.client.complete({ messages: [{ role: "user", content: "x".repeat(3000) }], maxTokens: 8192 });
    expect(s.chatCalls()[0]!.body!.max_tokens).toBe(5000);
  });

  it("caps max_tokens by the model card default_max_output_tokens", async () => {
    const s = setup([() => okStream()], () => card({ default_max_output_tokens: 8192 }));
    await s.client.complete({ ...req, maxTokens: 16384 });
    expect(s.chatCalls()[0]!.body!.max_tokens).toBe(8192);
  });

  it("raises tiny budgets to the 4096 minimum", async () => {
    const s = setup([() => okStream()]);
    await s.client.complete({ ...req, maxTokens: 100 });
    expect(s.chatCalls()[0]!.body!.max_tokens).toBe(4096);
  });

  it("escapes think tags in everything it sends", async () => {
    const s = setup([() => okStream()]);
    await s.client.complete({ messages: [{ role: "user", content: "a <think>b</think> c < /THINK >" }] });
    const sent = JSON.stringify(s.chatCalls()[0]!.body);
    expect(sent).not.toMatch(/<\/?think>/i);
    expect(sent).toContain("&lt;think&gt;b&lt;/think&gt;");
  });

  it("logs request id, remaining tokens, model and duration but never the key", async () => {
    const s = setup([() => okStream()]);
    await s.client.complete(req);
    const line = s.lines.find((l) => l.msg === "evren.response")!;
    expect(line.f).toMatchObject({
      model: "test-model",
      requestId: "req-123",
      dailyRemaining: 999000,
      finishReason: "stop",
      inputTok: 5,
      outputTok: 9,
    });
    expect(JSON.stringify(s.lines)).not.toContain(KEY);
  });

  it("tolerates an in-stream error event as a non-retryable request error", async () => {
    const s = setup([
      () => okStream({}, [chunk({ content: "x" }), data({ error: { code: "bad_thing", message: "boom" } })]),
    ]);
    await expect(s.client.complete(req)).rejects.toBeInstanceOf(LlmRequestError);
  });

  it("rate limited error type is exposed after exhausting retries", async () => {
    const s = setup(
      Array.from({ length: 10 }, () => () => errorResponse(429, "concurrency_limit_exceeded", { "retry-after": "1" })),
      undefined,
      { capacityBudgetMs: 3000 },
    );
    await expect(s.client.complete(req)).rejects.toBeInstanceOf(LlmRateLimitedError);
    expect(s.clock.sleeps).toEqual([1250, 1250]);
    expect(s.chatCalls()).toHaveLength(3);
  });
});

import { createEvrenClient } from "../../../src/server/adapters/evren/client";
import { config } from "./helpers";
function createRich(s: ReturnType<typeof setup>) {
  return createEvrenClient({
    config,
    logger: s.logger,
    clock: s.clock,
    fetch: s.fetch,
    random: () => 1,
    desired: { thinking: false, seed: 7, reasoningEffort: "low", stop: ["x"], responseFormat: { type: "json_object" } },
  });
}
