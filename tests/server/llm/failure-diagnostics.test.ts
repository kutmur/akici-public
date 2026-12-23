import { describe, expect, it } from "vitest";
import { LlmUnavailableError, type AppError } from "../../../src/core/errors";
import type { LlmClient, LlmRequest, Logger } from "../../../src/core/ports";
import { FakeClock } from "../../../src/server/adapters/clock";
import { toGeminiError } from "../../../src/server/adapters/gemini";
import { loadRouterConfig } from "../../../src/server/config";
import { CircuitBreaker } from "../../../src/server/llm/circuit-breaker";
import { createCostRecorder } from "../../../src/server/llm/cost-recorder";
import { failureInfoOf } from "../../../src/server/llm/failure-info";
import { LlmRouter } from "../../../src/server/llm/router";

class ApiErr extends Error {
  constructor(
    readonly status: number,
    body: unknown,
  ) {
    super(typeof body === "string" ? body : JSON.stringify(body));
  }
}

const body = (status: string, message: string, extra: object = {}) => ({ error: { message, status, ...extra } });

describe("toGeminiError mapping", () => {
  const cases: Array<[number, string, string, string]> = [
    [400, "INVALID_ARGUMENT", "bad", "LLM_REQUEST_INVALID"],
    [401, "UNAUTHENTICATED", "no", "LLM_AUTH"],
    [403, "PERMISSION_DENIED", "no", "LLM_AUTH"],
    [404, "NOT_FOUND", "models/x is not found", "LLM_MODEL_NOT_FOUND"],
    [429, "RESOURCE_EXHAUSTED", "quota", "LLM_RATE_LIMITED"],
    [500, "INTERNAL", "boom", "LLM_UNAVAILABLE"],
    [503, "UNAVAILABLE", "overloaded", "LLM_UNAVAILABLE"],
  ];
  it.each(cases)("maps HTTP %i %s to %s", (status, providerStatus, message, code) => {
    const e = toGeminiError(new ApiErr(status, body(providerStatus, message)));
    expect(e.code).toBe(code);
    expect(failureInfoOf(e)).toMatchObject({ httpStatus: status, providerStatus, detail: message });
  });

  it("maps network failures without a status to LLM_UNAVAILABLE", () => {
    const e = toGeminiError(new Error("fetch failed"));
    expect(e.code).toBe("LLM_UNAVAILABLE");
    expect(failureInfoOf(e)?.httpStatus).toBeUndefined();
  });
});

describe("router llm.attempt_failed", () => {
  const KEY = "AIza" + "B".repeat(35);
  const PROMPT = "Explain the secret migration plan of project Nightingale in detail";

  function run(error: AppError, prompt = PROMPT) {
    const lines: Array<{ msg: string; fields: Record<string, unknown> }> = [];
    const logger: Logger = {
      info: () => {},
      warn: (msg, fields) => lines.push({ msg, fields: { ...fields } }),
      error: () => {},
      child: () => logger,
    };
    const failing: LlmClient = {
      complete: async () => {
        throw error;
      },
    };
    const okClient: LlmClient = { complete: async () => ({ content: "ok", finishReason: "stop" }) };
    const cost = createCostRecorder();
    const router = new LlmRouter({
      providers: [
        { id: "gemini", model: "gemini-x", client: failing },
        { id: "evren", model: "evren-x", client: okClient },
      ],
      config: loadRouterConfig({}),
      clock: new FakeClock(0),
      cost,
      logger,
      breaker: new CircuitBreaker(),
    });
    const req: LlmRequest = { messages: [{ role: "user", content: prompt }] };
    return { lines, cost, done: router.complete(req) };
  }

  it("logs provider, status, reason and elapsed time, and still falls back", async () => {
    const sdk = new ApiErr(503, body("UNAVAILABLE", "The model is overloaded"));
    const { lines, cost, done } = run(toGeminiError(sdk));
    const res = await done;
    expect(res.provider).toBe("evren");
    const line = lines.find((l) => l.msg === "llm.attempt_failed");
    expect(line?.fields).toMatchObject({
      provider: "gemini",
      model: "gemini-x",
      errorCode: "LLM_UNAVAILABLE",
      httpStatus: 503,
      providerStatus: "UNAVAILABLE",
      message: "The model is overloaded",
      elapsedMs: 0,
    });
    expect(cost.snapshot().attempts[0]).toMatchObject({ httpStatus: 503, providerStatus: "UNAVAILABLE" });
  });

  it("keeps the key, the prompt and long messages out of the log", async () => {
    const leaky = `key=${KEY} ${PROMPT} ${"x".repeat(1000)}`;
    const sdk = new ApiErr(500, body("INTERNAL", leaky));
    const { lines, cost, done } = run(toGeminiError(sdk));
    await done;
    const line = lines.find((l) => l.msg === "llm.attempt_failed");
    const text = JSON.stringify(line) + JSON.stringify(cost.snapshot().attempts);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("Nightingale");
    expect(text).not.toContain("migration plan");
    expect(String(line?.fields.message).length).toBeLessThanOrEqual(300);
  });

  it("redacts a key that straddles the old 2000 character boundary", async () => {
    const detail = `${"a ".repeat(995)}key=${KEY} tail`;
    expect(detail.indexOf(KEY)).toBeLessThan(2000);
    expect(detail.indexOf(KEY) + KEY.length).toBeGreaterThan(2000);
    const sdk = new ApiErr(500, body("INTERNAL", detail));
    const { lines, cost, done } = run(toGeminiError(sdk));
    await done;
    const text = JSON.stringify(lines) + JSON.stringify(cost.snapshot().attempts);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(KEY.slice(0, 12));
  });

  it("redacts a key that sits beyond the old caps when the message is cut at 300", async () => {
    const detail = `${"b".repeat(1990)}${KEY}`;
    const sdk = new ApiErr(502, body("INTERNAL", detail));
    const { lines, done } = run(toGeminiError(sdk));
    await done;
    expect(JSON.stringify(lines)).not.toContain("AIza");
  });

  it("scrubs a prompt shorter than 16 characters", async () => {
    const sdk = new ApiErr(500, body("INTERNAL", 'bad request for "buy milk" now'));
    const { lines, cost, done } = run(toGeminiError(sdk), "buy milk");
    await done;
    const text = JSON.stringify(lines) + JSON.stringify(cost.snapshot().attempts);
    expect(text).not.toContain("buy milk");
    expect(text).toContain("[prompt]");
  });

  it("scrubs a prompt echoed with JSON escapes", async () => {
    const real = 'line one of the secret plan\nline two says "launch" on friday';
    const sdk = new ApiErr(500, JSON.stringify({ error: { message: JSON.stringify(real), status: "INTERNAL" } }));
    const { lines, done } = run(toGeminiError(sdk), real);
    await done;
    const text = JSON.stringify(lines);
    expect(text).not.toContain("secret plan");
    expect(text).not.toContain("launch");
  });

  it("drops the provider message for 4xx responses and keeps status and reason", async () => {
    const sdk = new ApiErr(400, body("INVALID_ARGUMENT", `bad input ${PROMPT}`));
    const { lines, cost, done } = run(toGeminiError(sdk));
    await done;
    const line = lines.find((l) => l.msg === "llm.attempt_failed");
    expect(line?.fields).toMatchObject({ httpStatus: 400, providerStatus: "INVALID_ARGUMENT", reason: "error" });
    expect(line?.fields).not.toHaveProperty("message");
    const attempt = cost.snapshot().attempts[0];
    expect(attempt).toMatchObject({ httpStatus: 400, providerStatus: "INVALID_ARGUMENT" });
    expect(attempt).not.toHaveProperty("message");
  });

  it("derives details for non-Gemini errors from the error itself", async () => {
    const { lines, done } = run(new LlmUnavailableError("EVREN upstream said 502"));
    await done;
    const line = lines.find((l) => l.msg === "llm.attempt_failed");
    expect(line?.fields).toMatchObject({ errorCode: "LLM_UNAVAILABLE", message: "EVREN upstream said 502" });
  });
});

describe("toGeminiError nested SDK bodies", () => {
  it("unwraps a JSON error embedded in the outer error message", () => {
    const inner = JSON.stringify(body("UNAVAILABLE", "This model is currently experiencing high demand."));
    const outer = { error: { message: inner, code: 503, status: "Service Unavailable" } };
    const e = toGeminiError(new ApiErr(503, outer));
    expect(e.code).toBe("LLM_UNAVAILABLE");
    expect(failureInfoOf(e)).toMatchObject({
      httpStatus: 503,
      providerStatus: "UNAVAILABLE",
      detail: "This model is currently experiencing high demand.",
    });
  });
});
