import { describe, expect, it } from "vitest";
import { transportTimeouts } from "../../../src/server/adapters/evren/sdk";

describe("EVREN transport timeouts", () => {
  const base = { apiKey: "k", baseUrl: "http://x", timeoutMs: 300_000 };
  it("keeps the library defaults when no stream idle timeout is given", () => {
    expect(transportTimeouts(base)).toBeUndefined();
  });
  it("sets headers timeout to the request timeout and body idle timeout above the stall timeout", () => {
    expect(transportTimeouts({ ...base, streamIdleTimeoutMs: 180_000 })).toEqual({
      headersTimeout: 300_000,
      bodyTimeout: 210_000,
    });
  });
  it("disables the body idle timeout when stall detection is off", () => {
    expect(transportTimeouts({ ...base, streamIdleTimeoutMs: 0 })).toEqual({ headersTimeout: 300_000, bodyTimeout: 0 });
  });
});

describe("EVREN SDK dispatcher", () => {
  it("talks to a real server through the custom undici dispatcher", async () => {
    const { createServer } = await import("node:http");
    const { createEvrenSdk } = await import("../../../src/server/adapters/evren/sdk");
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "x", object: "chat.completion", created: 1, model: "m", choices: [] }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const port = (server.address() as { port: number }).port;
      const sdk = createEvrenSdk({
        apiKey: "k",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        timeoutMs: 5000,
        streamIdleTimeoutMs: 1000,
      });
      const out = await sdk.chat.completions.create({ model: "m", messages: [{ role: "user", content: "hi" }] });
      expect(out.id).toBe("x");
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});
