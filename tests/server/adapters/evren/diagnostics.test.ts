import { describe, expect, it } from "vitest";
import {
  evrenGet,
  getModelCard,
  getQuota,
  getTermsStatus,
  listModels,
  type EvrenTarget,
} from "../../../../src/server/adapters/evren/diagnostics";

function target(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): EvrenTarget {
  return {
    baseUrl: "https://evren.test/v1/",
    apiKey: "evren_secret",
    fetch: (async (input: unknown, init?: RequestInit) => handler(String(input), init)) as typeof fetch,
  };
}

const json = (v: unknown, status = 200): Response =>
  new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

describe("evren diagnostics", () => {
  it("sends an authorized GET and parses the body", async () => {
    let seen: { url: string; init?: RequestInit } | undefined;
    const r = await evrenGet(
      target((url, init) => {
        seen = { url, init };
        return json({ a: 1 });
      }),
      "/x",
    );
    expect(seen?.url).toBe("https://evren.test/v1/x");
    expect(seen?.init?.method).toBe("GET");
    expect(new Headers(seen?.init?.headers).get("authorization")).toBe("Bearer evren_secret");
    expect(r).toMatchObject({ status: 200, ok: true, body: { a: 1 } });
  });

  it("keeps non-JSON text and never throws on network errors", async () => {
    const text = await evrenGet(
      target(() => new Response("nope", { status: 502 })),
      "/x",
    );
    expect(text).toMatchObject({ status: 502, ok: false, body: "nope" });
    const down = await evrenGet(
      target(() => {
        throw new Error("boom");
      }),
      "/x",
    );
    expect(down).toMatchObject({ status: 0, ok: false, error: "boom" });
  });

  it("extracts terms, quota and model card subsets", async () => {
    const t = target((url) => {
      if (url.endsWith("/terms/status")) return json({ accepted: true, current_version: 3 });
      if (url.includes("/quota?model=a%2Fb")) return json({ level: "ok", usage_ratio: 0.5, daily_remaining_tokens: 9 });
      if (url.endsWith("/models/missing")) return json({ error: "no" }, 404);
      if (url.endsWith("/models/m1")) return json({ id: "m1", task: "chat", context_length: 1000 });
      if (url.endsWith("/models")) return json({ data: [{ id: "m1" }, { id: "m2" }, { nope: 1 }] });
      return json({}, 500);
    });
    expect(await getTermsStatus(t)).toMatchObject({ accepted: true, currentVersion: 3 });
    expect(await getQuota(t, "a/b")).toMatchObject({ level: "ok", usageRatio: 0.5, dailyRemainingTokens: 9 });
    const card = await getModelCard(t, "m1");
    expect(card).toMatchObject({ exists: true, task: "chat" });
    expect(card.card?.contextLength).toBe(1000);
    expect(await getModelCard(t, "missing")).toMatchObject({ exists: false, status: 404 });
    expect((await listModels(t)).ids).toEqual(["m1", "m2"]);
  });
});
