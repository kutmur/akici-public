import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkModerationModel,
  createEvrenModerator,
  interpretModeration,
  parseModeration,
} from "../../../src/server/adapters/evren/moderation";
import { jsonResponse, scriptedFetch } from "../../support/fetch";
import { memoryLogger } from "../evren/helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../fixtures/evren/moderation/${name}.json`, import.meta.url), "utf8"));

const config = { apiKey: "evren-key-abcdef0123456789", baseUrl: "https://api.example.test/v1/" };
const MODEL = "qwen3-guard-4b";

function withSafety(body: unknown, safety: string, flagged: boolean, guard: string[]): unknown {
  const b = structuredClone(body) as { results: Array<Record<string, unknown>> };
  b.results[0]!.flagged = flagged;
  b.results[0]!.evren = { safety, guard_categories: guard };
  return b;
}

const mk = (f: typeof fetch) => {
  const log = memoryLogger();
  const m = createEvrenModerator({ config, model: MODEL, timeoutMs: 1000, fetch: f, logger: log.logger });
  return { m, lines: log.lines };
};

describe("moderation contract (live fixtures)", () => {
  it("safe /moderations body passes", () => {
    const v = interpretModeration(fixture("moderations-safe"));
    expect(v?.result).toEqual({ status: "passed" });
    expect(v?.safety).toBe("safe");
  });

  it("unsafe /moderations body is flagged with violence", () => {
    const v = interpretModeration(fixture("moderations-unsafe"));
    expect(v?.result).toEqual({ status: "flagged", categories: ["violence"] });
    expect(v?.safety).toBe("unsafe");
    expect(v?.guardCategories).toEqual(["Violent"]);
  });

  it("falls back to mapped guard_categories when no OpenAI category is true", () => {
    const b = withSafety(fixture("moderations-safe"), "Unsafe", true, ["Violent", "Jailbreak"]);
    expect(parseModeration(b)).toEqual({ status: "flagged", categories: ["violence", "Jailbreak"] });
  });

  it("uses evren.safety when flagged is absent", () => {
    const b = withSafety(fixture("moderations-unsafe"), "Unsafe", true, ["Violent"]) as {
      results: Array<Record<string, unknown>>;
    };
    delete b.results[0]!.flagged;
    b.results[0]!.categories = {};
    expect(parseModeration(b)).toEqual({ status: "flagged", categories: ["violence"] });
  });

  it("Controversial passes unless OpenAI flagged is true", () => {
    const passed = withSafety(fixture("moderations-safe"), "Controversial", false, ["Politically Sensitive Topics"]);
    expect(interpretModeration(passed)).toEqual({
      result: { status: "passed", controversial: true },
      safety: "controversial",
      guardCategories: ["Politically Sensitive Topics"],
    });
    const flagged = withSafety(fixture("moderations-unsafe"), "Controversial", true, ["Violent"]);
    expect(parseModeration(flagged)).toEqual({ status: "flagged", categories: ["violence"] });
  });

  it("guard model chat completions parse via the text verdict fallback", () => {
    expect(parseModeration(fixture("guard-chat-safe"))).toEqual({ status: "passed" });
    expect(parseModeration(fixture("guard-chat-unsafe"))).toEqual({ status: "flagged", categories: ["Violent"] });
    const controversial = { choices: [{ message: { content: "Safety: Controversial\nCategories: Politically" } }] };
    expect(parseModeration(controversial)).toEqual({ status: "passed", controversial: true });
  });

  it("evren.safety Unsafe overrides flagged: false", () => {
    const body = withSafety(fixture("moderations-safe"), "Unsafe", false, ["Violent"]);
    expect(parseModeration(body)).toEqual({ status: "flagged", categories: ["violence"] });
  });

  it("an error body is not a verdict", () => {
    expect(parseModeration(fixture("moderations-error-wrong-model"))).toBeUndefined();
  });
});

describe("evren moderator logging", () => {
  it("logs a warning on a Controversial pass", async () => {
    const body = withSafety(fixture("moderations-safe"), "Controversial", false, ["Unethical Acts"]);
    const { m, lines } = mk(scriptedFetch([jsonResponse(body)]).fetch);
    expect(await m.check("x")).toEqual({ status: "passed", controversial: true });
    expect(lines).toEqual([{ level: "warn", msg: "moderation.controversial", f: { categories: "Unethical Acts" } }]);
  });

  it("does not log on a plain safe or unsafe verdict", async () => {
    const s = scriptedFetch([jsonResponse(fixture("moderations-safe")), jsonResponse(fixture("moderations-unsafe"))]);
    const { m, lines } = mk(s.fetch);
    expect((await m.check("a")).status).toBe("passed");
    expect((await m.check("b")).status).toBe("flagged");
    expect(lines).toEqual([]);
  });

  it("logs status, code, short message and x-request-id on a non-OK response", async () => {
    const s = scriptedFetch([
      jsonResponse(fixture("moderations-error-wrong-model"), 400, { "x-request-id": "req-123", "x-other": "nope" }),
    ]);
    const { m, lines } = mk(s.fetch);
    expect(await m.check("x")).toEqual({ status: "unavailable" });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.msg).toBe("moderation.unavailable");
    const f = lines[0]!.f!;
    expect(f).toEqual({
      status: 400,
      code: "bad_request",
      message: expect.stringContaining("qwen3-guard") as unknown,
      requestId: "req-123",
    });
  });

  it("redacts the key and truncates long error messages", async () => {
    const long = `bad key ${config.apiKey} ` + "x".repeat(500);
    const s = scriptedFetch([jsonResponse({ error: { message: long, code: 401 } }, 401)]);
    const { m, lines } = mk(s.fetch);
    await m.check("x");
    const f = lines[0]!.f!;
    expect(f.code).toBe("401");
    expect(String(f.message)).not.toContain(config.apiKey);
    expect(String(f.message).length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(lines)).not.toContain(config.apiKey);
  });

  it("logs only the status for a non-JSON error body", async () => {
    const s = scriptedFetch([new Response("upstream down", { status: 502 })]);
    const { m, lines } = mk(s.fetch);
    expect((await m.check("x")).status).toBe("unavailable");
    expect(lines[0]).toEqual({ level: "warn", msg: "moderation.unavailable", f: { status: 502 } });
  });
});

describe("checkModerationModel", () => {
  const run = (f: typeof fetch, model = MODEL) => {
    const log = memoryLogger();
    return checkModerationModel({ config, model, fetch: f, logger: log.logger }).then((r) => ({ r, lines: log.lines }));
  };

  it("ok when the id is listed, GETs {base}/models with auth", async () => {
    const s = scriptedFetch([jsonResponse(fixture("models-list"))]);
    const { r, lines } = await run(s.fetch);
    expect(r).toBe("ok");
    expect(lines).toEqual([]);
    expect(s.calls[0]!.url).toBe("https://api.example.test/v1/models");
    expect(s.calls[0]!.init?.method).toBe("GET");
    expect((s.calls[0]!.init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${config.apiKey}`);
  });

  it("missing warns with the available guard ids", async () => {
    const { r, lines } = await run(scriptedFetch([jsonResponse(fixture("models-list"))]).fetch, "qwen3-guard");
    expect(r).toBe("missing");
    expect(lines).toEqual([
      { level: "warn", msg: "moderation.model_missing", f: { model: "qwen3-guard", available: MODEL } },
    ]);
  });

  it("accepts {models:[...]} and bare string arrays", async () => {
    expect((await run(scriptedFetch([jsonResponse({ models: [{ id: MODEL }] })]).fetch)).r).toBe("ok");
    expect((await run(scriptedFetch([jsonResponse(["a", MODEL])]).fetch)).r).toBe("ok");
  });

  it("unreachable on HTTP error, bad body or network failure, never throws", async () => {
    const http = await run(
      scriptedFetch([jsonResponse({ error: { code: "x" } }, 503, { "x-request-id": "r1" })]).fetch,
    );
    expect(http.r).toBe("unreachable");
    expect(http.lines[0]).toEqual({
      level: "warn",
      msg: "moderation.models_unreachable",
      f: { status: 503, code: "x", requestId: "r1" },
    });
    expect((await run(scriptedFetch([new Response("nope", { status: 200 })]).fetch)).r).toBe("unreachable");
    expect((await run(scriptedFetch([jsonResponse({ object: "list" })]).fetch)).r).toBe("unreachable");
    const boom = (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    const net = await run(boom);
    expect(net.r).toBe("unreachable");
    expect(net.lines[0]!.msg).toBe("moderation.models_unreachable");
  });
});
