import { beforeEach, describe, expect, it, vi } from "vitest";

const captured = vi.hoisted(() => [] as unknown[]);

vi.mock("../../../src/server/observability/capture", () => ({
  captureServerError: (e: unknown) => {
    captured.push(e);
  },
  flushObservability: async () => undefined,
}));

import { nullLogger } from "../../../src/server/adapters/log";
import { createApp } from "../../../src/server/http/app";
import { HttpError } from "../../../src/server/http/util";

const failing = (error: Error) =>
  createApp({
    getContainer: () => {
      throw error;
    },
    logger: nullLogger,
  });

beforeEach(() => {
  captured.length = 0;
});

describe("HttpError capture", () => {
  it("captures a 5xx HttpError with an unexpected code", async () => {
    const e = new HttpError(503, "CONFIG_ERROR", "No LLM provider is configured.");
    const res = await failing(e).request("/api/config");
    expect(res.status).toBe(503);
    expect(captured).toEqual([e]);
    const other = new HttpError(500, "BOOM", "boom");
    await failing(other).request("/api/config");
    expect(captured).toContain(other);
  });

  it.each(["CAPACITY_EXHAUSTED", "QUEUE_FULL", "QUEUE_CLOSED", "TURNSTILE_UNAVAILABLE"])(
    "does not capture the operational code %s",
    async (code) => {
      const res = await failing(new HttpError(503, code, "busy")).request("/api/config");
      expect(res.status).toBe(503);
      expect(captured).toEqual([]);
    },
  );

  it("does not capture 4xx HttpErrors", async () => {
    const res = await failing(new HttpError(404, "NOT_FOUND", "x")).request("/api/config");
    expect(res.status).toBe(404);
    expect(captured).toEqual([]);
  });
});
