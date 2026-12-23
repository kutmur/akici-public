import { describe, expect, it } from "vitest";
import { registerSecret } from "../../src/server/redact";
import { createLogger, nullLogger } from "../../src/server/adapters/log";

describe("createLogger", () => {
  it("writes JSON lines with base and child fields", () => {
    const lines: string[] = [];
    const log = createLogger({ sink: (l) => lines.push(l), base: { app: "x" } }).child({ jobId: "j1" });
    log.info("hello", { n: 1 });
    const o = JSON.parse(lines[0]);
    expect(o).toMatchObject({ level: "info", msg: "hello", app: "x", jobId: "j1", n: 1 });
    expect(typeof o.ts).toBe("string");
  });
  it("redacts secret-like fields", () => {
    const lines: string[] = [];
    const log = createLogger({ sink: (l) => lines.push(l) });
    log.warn("w", {
      apiKey: "abc",
      Authorization: "Bearer z",
      token: "t",
      password: "p",
      client_secret: "s",
      ok: "yes",
    });
    const o = JSON.parse(lines[0]);
    for (const k of ["apiKey", "Authorization", "token", "password", "client_secret"]) expect(o[k]).toBe("[redacted]");
    expect(o.ok).toBe("yes");
    expect(lines[0]).not.toContain("Bearer");
  });
  it("keeps numeric token-ish fields but redacts string ones", () => {
    const lines: string[] = [];
    createLogger({ sink: (l) => lines.push(l) }).info("m", { inputTokens: 5, accessToken: "abc" });
    const o = JSON.parse(lines[0]);
    expect(o.inputTokens).toBe(5);
    expect(o.accessToken).toBe("[redacted]");
  });
  it("scrubs registered secrets from msg and fields", () => {
    const off = registerSecret("sentinel-secret-value");
    const lines: string[] = [];
    createLogger({ sink: (l) => lines.push(l) }).error("failed sentinel-secret-value", {
      detail: "x sentinel-secret-value",
    });
    off();
    expect(lines[0]).not.toContain("sentinel-secret-value");
  });
  it("nullLogger is silent and chainable", () => {
    expect(nullLogger.child({ a: 1 })).toBe(nullLogger);
    nullLogger.error("x");
  });
});
