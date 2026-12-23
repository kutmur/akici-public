import { describe, expect, it } from "vitest";
import { nullLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import { createApp } from "../../../src/server/http/app";

const SECRET = "origin-secret-0123456789";

const appWith = (originSecret: string | undefined) =>
  createApp({
    getContainer: () => ({ dbHealthy: async () => true }) as unknown as Container,
    logger: nullLogger,
    originSecret,
  });

describe("origin secret guard", () => {
  it("refuses a request without the header or with a wrong one", async () => {
    const app = appWith(SECRET);
    expect((await app.request("/api/config")).status).toBe(403);
    expect((await app.request("/robots.txt", { headers: { "x-origin-secret": "nope" } })).status).toBe(403);
    expect((await app.request("/", { headers: { "x-origin-secret": SECRET + "x" } })).status).toBe(403);
    expect((await app.request("/", { headers: { "x-origin-secret": SECRET.slice(1) } })).status).toBe(403);
    const res = await app.request("/robots.txt");
    expect(await res.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
  });

  it("lets a request with the right header through", async () => {
    const app = appWith(SECRET);
    const res = await app.request("/robots.txt", { headers: { "x-origin-secret": SECRET } });
    expect(res.status).toBe(200);
  });

  it("never guards /healthz", async () => {
    const res = await appWith(SECRET).request("/healthz");
    expect(res.status).toBe(200);
  });

  it("is off when no secret is configured", async () => {
    expect((await appWith(undefined).request("/robots.txt")).status).toBe(200);
    expect((await appWith("   ").request("/robots.txt")).status).toBe(200);
  });
});
