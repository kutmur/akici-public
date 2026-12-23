import { describe, expect, it } from "vitest";
import { nullLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import { createApp } from "../../../src/server/http/app";

const appFor = (c: Partial<Container>) => createApp({ getContainer: () => c as Container, logger: nullLogger });

describe("/healthz", () => {
  it("answers 200 with only ok, db and version when the database answers", async () => {
    const app = appFor({ dbHealthy: async () => true });
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["db", "ok", "version"]);
    expect(body).toMatchObject({ ok: true, db: true });
  });

  it("answers 503 when the database reports unhealthy", async () => {
    const app = appFor({ dbHealthy: async () => false });
    const res = await app.request("/healthz");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, db: false });
  });

  it("answers 503 when the database check throws", async () => {
    const app = appFor({
      dbHealthy: async () => {
        throw new Error("down");
      },
    });
    const res = await app.request("/healthz");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, db: false });
  });
});
