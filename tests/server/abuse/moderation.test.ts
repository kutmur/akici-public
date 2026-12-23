import { describe, expect, it } from "vitest";
import { nullLogger } from "../../../src/server/adapters/log";
import { createEvrenModerator } from "../../../src/server/adapters/evren/moderation";
import { createDisabledModerator } from "../../../src/server/abuse/moderation";
import { FakeModerator } from "../../../src/server/fakes/fake-moderation";
import { jsonResponse, scriptedFetch } from "../../support/fetch";

const config = { apiKey: "evren-key-abcdef", baseUrl: "https://api.example.test/v1/" };
const mk = (f: typeof fetch, timeoutMs = 1000) =>
  createEvrenModerator({ config, model: "qwen3-guard-4b", timeoutMs, fetch: f, logger: nullLogger });

describe("evren moderator", () => {
  it("parses OpenAI flagged with true categories", async () => {
    const s = scriptedFetch([
      jsonResponse({ results: [{ flagged: true, categories: { violence: true, hate: false } }] }),
    ]);
    expect(await mk(s.fetch).check("x")).toEqual({ status: "flagged", categories: ["violence"] });
  });

  it("parses OpenAI unflagged", async () => {
    const s = scriptedFetch([jsonResponse({ results: [{ flagged: false, categories: { violence: false } }] })]);
    expect(await mk(s.fetch).check("x")).toEqual({ status: "passed" });
  });

  it("sends auth header, url and body", async () => {
    const s = scriptedFetch([jsonResponse({ results: [{ flagged: false }] })]);
    await mk(s.fetch).check("hello");
    expect(s.calls[0]!.url).toBe("https://api.example.test/v1/moderations");
    const headers = s.calls[0]!.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${config.apiKey}`);
    expect(JSON.parse(String(s.calls[0]!.init?.body))).toEqual({ model: "qwen3-guard-4b", input: "hello" });
  });

  it("tolerates text verdicts", async () => {
    const s = scriptedFetch([
      jsonResponse({ verdict: "Safety: Unsafe\nCategories: Violent, Self-Harm" }),
      jsonResponse({ results: [{ label: "safe" }] }),
    ]);
    const m = mk(s.fetch);
    expect(await m.check("x")).toEqual({ status: "flagged", categories: ["Violent", "Self-Harm"] });
    expect(await m.check("x")).toEqual({ status: "passed" });
  });

  it("404, 500, garbage and network error are unavailable", async () => {
    const s = scriptedFetch([
      jsonResponse({ error: "nf" }, 404),
      jsonResponse({}, 500),
      new Response("not json", { status: 200 }),
      jsonResponse({ results: [] }),
    ]);
    const m = mk(s.fetch);
    for (let i = 0; i < 4; i++) expect((await m.check("x")).status).toBe("unavailable");
    const boom = (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    expect((await mk(boom).check("x")).status).toBe("unavailable");
  });

  it("timeout and caller abort are unavailable", async () => {
    const hang = ((_u: unknown, init?: RequestInit) =>
      new Promise((_r, rej) =>
        init?.signal?.addEventListener("abort", () => rej(init.signal?.reason)),
      )) as typeof fetch;
    expect((await mk(hang, 20).check("x")).status).toBe("unavailable");
    const ac = new AbortController();
    const p = mk(hang, 5000).check("x", ac.signal);
    ac.abort();
    expect((await p).status).toBe("unavailable");
  });

  it("retries once on a timeout and logs moderation.retry", async () => {
    let calls = 0;
    const flaky = ((_u: unknown, init?: RequestInit) => {
      calls++;
      if (calls > 1) return Promise.resolve(jsonResponse({ results: [{ flagged: false }] }));
      return new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(init.signal?.reason)));
    }) as typeof fetch;
    const lines: string[] = [];
    const logger = { ...nullLogger, warn: (m: string) => void lines.push(m) };
    const m = createEvrenModerator({ config, model: "g", timeoutMs: 20, fetch: flaky, logger });
    expect(await m.check("x")).toEqual({ status: "passed" });
    expect(calls).toBe(2);
    expect(lines).toContain("moderation.retry");
  });

  it("gives up after two timeouts and does not retry HTTP errors or caller aborts", async () => {
    let calls = 0;
    const hang = ((_u: unknown, init?: RequestInit) => {
      calls++;
      return new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(init.signal?.reason)));
    }) as typeof fetch;
    expect((await mk(hang, 20).check("x")).status).toBe("unavailable");
    expect(calls).toBe(2);

    const s = scriptedFetch([jsonResponse({}, 500), jsonResponse({}, 500)]);
    expect((await mk(s.fetch).check("x")).status).toBe("unavailable");
    expect(s.calls.length).toBe(1);

    calls = 0;
    const ac = new AbortController();
    const p = mk(hang, 5000).check("x", ac.signal);
    ac.abort();
    expect((await p).status).toBe("unavailable");
    expect(calls).toBe(1);
  });
});

describe("fakes", () => {
  it("FakeModerator markers", async () => {
    const m = new FakeModerator();
    expect((await m.check("a [[flag]] b")).status).toBe("flagged");
    expect((await m.check("[[modfail]]")).status).toBe("unavailable");
    expect((await m.check("fine")).status).toBe("passed");
  });
  it("disabled moderator passes outside production", async () => {
    expect((await createDisabledModerator({ production: false }).check("x")).status).toBe("passed");
  });
  it("disabled moderator is unavailable in production, never passed", async () => {
    expect((await createDisabledModerator({ production: true }).check("x")).status).toBe("unavailable");
  });
});
