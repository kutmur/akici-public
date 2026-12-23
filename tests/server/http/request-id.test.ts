import { describe, expect, it } from "vitest";
import { createLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import { createApp } from "../../../src/server/http/app";
import { requestIdFrom } from "../../../src/server/http/request-id";
import { stubAuth } from "../../support/stub-auth";

function build() {
  const lines: string[] = [];
  const logger = createLogger({ sink: (l) => lines.push(l) });
  const c = { dbHealthy: async () => true, abuse: {}, ...stubAuth({ signedIn: false }) } as unknown as Container;
  const app = createApp({ getContainer: () => c, logger, publicBaseUrl: "https://own.example" });
  const logs = (): Record<string, unknown>[] => lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  return { app, logs };
}

describe("requestIdFrom", () => {
  it("keeps a valid incoming id and replaces invalid ones", () => {
    expect(requestIdFrom("abc-12345678")).toBe("abc-12345678");
    for (const bad of [undefined, "", "short", "has space in it", "a".repeat(65), "bad_chars!!"]) {
      const id = requestIdFrom(bad);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});

describe("request id middleware", () => {
  it("echoes a valid incoming x-request-id", async () => {
    const { app } = build();
    const res = await app.request("/api/config", { headers: { "x-request-id": "req-abcdef12" } });
    expect(res.headers.get("x-request-id")).toBe("req-abcdef12");
  });

  it("generates one for missing or invalid ids, including on non-API paths", async () => {
    const { app } = build();
    const a = await app.request("/healthz");
    const b = await app.request("/api/config", { headers: { "x-request-id": "bad id!" } });
    expect(a.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(b.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.headers.get("x-request-id")).not.toBe(b.headers.get("x-request-id"));
  });

  it("writes one access line per API request without query, headers or body", async () => {
    const { app, logs } = build();
    await app.request("/api/config?secret=hunter2", {
      headers: {
        "x-request-id": "req-abcdef12",
        cookie: "__session=abc",
        authorization: "Bearer zzz",
        "x-forwarded-for": "203.0.113.77",
      },
    });
    await app.request("/healthz");
    const access = logs().filter((l) => l.msg === "http.request");
    expect(access).toHaveLength(1);
    expect(access[0]).toMatchObject({ method: "GET", path: "/api/config", status: 200, requestId: "req-abcdef12" });
    expect(typeof access[0]?.durationMs).toBe("number");
    const raw = JSON.stringify(logs());
    expect(raw).not.toContain("hunter2");
    expect(raw).not.toContain("__session");
    expect(raw).not.toContain("zzz");
    expect(raw).not.toContain("203.0.113.77");
  });

  it("logs unhandled errors with the request id and sets it on the 500", async () => {
    const lines: string[] = [];
    const logger = createLogger({ sink: (l) => lines.push(l) });
    const boom = {
      dbHealthy: async () => true,
      ...stubAuth({ signedIn: false }),
      jobStore: {
        listPublic: async () => {
          throw new Error("kaboom");
        },
      },
    } as unknown as Container;
    const app = createApp({ getContainer: () => boom, logger });
    const res = await app.request("/api/anlatimlar", { headers: { "x-request-id": "req-boom1234" } });
    expect(res.status).toBe(500);
    expect(res.headers.get("x-request-id")).toBe("req-boom1234");
    const err = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.msg === "Unhandled API error");
    expect(err).toMatchObject({ requestId: "req-boom1234", level: "error" });
  });
});
