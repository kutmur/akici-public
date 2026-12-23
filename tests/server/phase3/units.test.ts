import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogFields, Logger } from "../../../src/core/ports";
import { nullLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import { createApp } from "../../../src/server/http/app";
import { ConfigError } from "../../../src/core/errors";
import {
  assertTrustProxyOnHeroku,
  clientIp,
  resetClientIpWarning,
  trustProxyFromEnv,
  trustProxyHopsFromEnv,
} from "../../../src/server/http/util";
import { PublishError, QueueClosedError } from "../../../src/server/pipeline/errors";
import { tempDir } from "../../support/tmp";

describe("pipeline errors", () => {
  it("QueueClosedError is the retryable QUEUE_CLOSED error", () => {
    const e = new QueueClosedError();
    expect(e).toMatchObject({ code: "QUEUE_CLOSED", retryable: true, name: "QueueClosedError" });
    expect(e.message).toMatch(/shutting down/);
    expect(new QueueClosedError("custom").message).toBe("custom");
  });

  it("PublishError is the non-retryable PUBLISH_FAILED error and keeps its cause", () => {
    const cause = new Error("disk full");
    const e = new PublishError("Could not publish", { cause });
    expect(e).toMatchObject({ code: "PUBLISH_FAILED", retryable: false, name: "PublishError" });
    expect(e.cause).toBe(cause);
  });
});

describe("legacyVoiceDir /voice/*", () => {
  let tmp: ReturnType<typeof tempDir>;
  beforeEach(() => {
    tmp = tempDir("legacy-voice");
    mkdirSync(join(tmp.dir, "voice"));
    writeFileSync(join(tmp.dir, "voice", "manifest.json"), '{"version":1,"entries":{}}');
    writeFileSync(join(tmp.dir, "voice", "a.wav"), "0123456789");
    writeFileSync(join(tmp.dir, "secret.txt"), "top secret");
  });
  afterEach(() => tmp.cleanup());

  const appWith = (legacyVoiceDir?: string) =>
    createApp({ getContainer: () => ({}) as Container, logger: nullLogger, legacyVoiceDir });

  it("serves files with no-cache and honours ranges", async () => {
    const app = appWith(join(tmp.dir, "voice"));
    const res = await app.request("/voice/manifest.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(await res.json()).toEqual({ version: 1, entries: {} });

    const part = await app.request("/voice/a.wav", { headers: { range: "bytes=2-4" } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("234");
  });

  it("answers 404 for missing files, the bare directory, traversal and malformed paths", async () => {
    const app = appWith(join(tmp.dir, "voice"));
    for (const path of [
      "/voice/nope.wav",
      "/voice/",
      "/voice/..%2Fsecret.txt",
      "/voice/%2e%2e/secret.txt",
      "/voice/%E0%A4%A",
    ]) {
      expect((await app.request(path)).status, path).toBe(404);
    }
  });

  it("does not register the route without legacyVoiceDir", async () => {
    expect((await appWith().request("/voice/manifest.json")).status).toBe(404);
  });

  it("never serves the legacy voice dir in production even when it exists", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      const app = appWith(join(tmp.dir, "voice"));
      expect((await app.request("/voice/manifest.json")).status).toBe(404);
      expect((await app.request("/voice/a.wav")).status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("clientIp", () => {
  const probe = (trust: boolean | undefined, hops?: number) => {
    const app = new Hono();
    app.get("/", (c) => c.text(clientIp(c, trust, hops) ?? "none"));
    return async (headers: Record<string, string>, remote?: string): Promise<string> => {
      const env = remote ? { incoming: { socket: { remoteAddress: remote } } } : undefined;
      return (await app.request("/", { headers }, env)).text();
    };
  };

  it("uses the last X-Forwarded-For entry (the one our proxy appended) when the proxy is trusted", async () => {
    const ip = probe(true);
    expect(await ip({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" }, "9.9.9.9")).toBe("5.6.7.8");
    expect(await ip({ "x-forwarded-for": "  1.2.3.4  " })).toBe("1.2.3.4");
  });

  it("a spoofed leading X-Forwarded-For value does not change the key", async () => {
    const ip = probe(true, 1);
    const real = "203.0.113.7";
    const a = await ip({ "x-forwarded-for": real }, "10.0.0.1");
    const b = await ip({ "x-forwarded-for": `6.6.6.6, ${real}` }, "10.0.0.1");
    const c = await ip({ "x-forwarded-for": `7.7.7.7, 8.8.8.8, ${real}` }, "10.0.0.1");
    expect([a, b, c]).toEqual([real, real, real]);
  });

  it("hops=2 picks the entry two places from the end", async () => {
    const ip = probe(true, 2);
    expect(await ip({ "x-forwarded-for": "6.6.6.6, 203.0.113.7, 172.16.0.1" }, "10.0.0.1")).toBe("203.0.113.7");
    expect(await ip({ "x-forwarded-for": "203.0.113.7, 172.16.0.1" }, "10.0.0.1")).toBe("203.0.113.7");
  });

  it("falls back to the socket address when there are fewer entries than hops", async () => {
    const ip = probe(true, 2);
    expect(await ip({ "x-forwarded-for": "203.0.113.7" }, "10.0.0.1")).toBe("10.0.0.1");
    expect(await ip({}, "10.0.0.1")).toBe("10.0.0.1");
  });

  it("an empty trailing entry is not trusted and falls back to the socket address", async () => {
    const ip = probe(true, 1);
    expect(await ip({ "x-forwarded-for": "203.0.113.7," }, "10.0.0.1")).toBe("10.0.0.1");
    const ip2 = probe(true, 2);
    expect(await ip2({ "x-forwarded-for": "6.6.6.6, 203.0.113.7," }, "10.0.0.1")).toBe("203.0.113.7");
    expect(await ip2({ "x-forwarded-for": "203.0.113.7, ,172.16.0.1" }, "10.0.0.1")).toBe("10.0.0.1");
  });

  it("warns client_ip.fallback at most once per process when the header is short or missing", async () => {
    resetClientIpWarning();
    const warns: Array<{ msg: string; fields?: LogFields }> = [];
    const logger: Logger = {
      info: () => undefined,
      warn: (msg, fields) => void warns.push({ msg, fields }),
      error: () => undefined,
      child: () => logger,
    };
    const app = new Hono();
    app.get("/", (c) => c.text(clientIp(c, true, 2, logger) ?? "none"));
    const env = { incoming: { socket: { remoteAddress: "10.0.0.1" } } };
    await app.request("/", { headers: { "x-forwarded-for": "203.0.113.7" } }, env);
    await app.request("/", {}, env);
    await app.request("/", { headers: { "x-forwarded-for": "1.1.1.1, 2.2.2.2" } }, env);
    expect(warns).toEqual([{ msg: "client_ip.fallback", fields: { entries: 1, hops: 2 } }]);
    resetClientIpWarning();
  });

  it("requires TRUST_PROXY=1 on a Heroku dyno", () => {
    expect(() => assertTrustProxyOnHeroku({ DYNO: "web.1" })).toThrow(/TRUST_PROXY.*TRUST_PROXY_HOPS/);
    expect(() => assertTrustProxyOnHeroku({ DYNO: "web.1", TRUST_PROXY: "1" })).not.toThrow();
    expect(() => assertTrustProxyOnHeroku({})).not.toThrow();
  });

  it("reads TRUST_PROXY_HOPS (integer >= 1, default 1) and rejects anything else", () => {
    expect(trustProxyHopsFromEnv({})).toBe(1);
    expect(trustProxyHopsFromEnv({ TRUST_PROXY_HOPS: "" })).toBe(1);
    expect(trustProxyHopsFromEnv({ TRUST_PROXY_HOPS: "2" })).toBe(2);
    for (const v of ["0", "-1", "1.5", "two", "1e1"]) {
      expect(() => trustProxyHopsFromEnv({ TRUST_PROXY_HOPS: v }), v).toThrow(ConfigError);
    }
  });

  it("falls back to the socket address when trusted but the header is absent or blank", async () => {
    const ip = probe(true);
    expect(await ip({}, "9.9.9.9")).toBe("9.9.9.9");
    expect(await ip({ "x-forwarded-for": " " }, "9.9.9.9")).toBe("9.9.9.9");
    expect(await ip({})).toBe("none");
  });

  it("ignores X-Forwarded-For when the proxy is not trusted", async () => {
    const ip = probe(false);
    expect(await ip({ "x-forwarded-for": "1.2.3.4" }, "9.9.9.9")).toBe("9.9.9.9");
    expect(await ip({ "x-forwarded-for": "1.2.3.4" })).toBe("none");
  });

  it("reads the default from TRUST_PROXY=1 only", async () => {
    expect(trustProxyFromEnv({ TRUST_PROXY: "1" })).toBe(true);
    for (const v of ["", "0", "true", undefined]) expect(trustProxyFromEnv({ TRUST_PROXY: v })).toBe(false);
    const ip = probe(undefined);
    vi.stubEnv("TRUST_PROXY", "1");
    expect(await ip({ "x-forwarded-for": "1.2.3.4" }, "9.9.9.9")).toBe("1.2.3.4");
    vi.stubEnv("TRUST_PROXY", "0");
    expect(await ip({ "x-forwarded-for": "1.2.3.4" }, "9.9.9.9")).toBe("9.9.9.9");
    vi.unstubAllEnvs();
  });
});
