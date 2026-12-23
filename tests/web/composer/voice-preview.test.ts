import { describe, expect, it, vi } from "vitest";
import { isAbortError, nextToken, runPreview } from "../../../src/web/features/composer/preview-play";
import { buildCreateJobBody } from "../../../src/web/features/composer/request";

function abort(): Error {
  const e = new Error("The play() request was interrupted");
  e.name = "AbortError";
  return e;
}

describe("isAbortError", () => {
  it("matches only AbortError", () => {
    expect(isAbortError(abort())).toBe(true);
    expect(isAbortError(new Error("x"))).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError("AbortError")).toBe(false);
  });
});

describe("runPreview", () => {
  it("ignores an AbortError", async () => {
    const onFail = vi.fn();
    const token = { current: 0 };
    await runPreview(() => Promise.reject(abort()), token, nextToken(token), onFail);
    expect(onFail).not.toHaveBeenCalled();
  });

  it("ignores a rejection from a stale request", async () => {
    const onFail = vi.fn();
    const token = { current: 0 };
    const mine = nextToken(token);
    let reject: (e: unknown) => void = () => undefined;
    const pending = runPreview(() => new Promise<void>((_, r) => (reject = r)), token, mine, onFail);
    nextToken(token);
    reject(new Error("NotSupportedError"));
    await pending;
    expect(onFail).not.toHaveBeenCalled();
  });

  it("reports a real failure of the current request", async () => {
    const onFail = vi.fn();
    const token = { current: 0 };
    await runPreview(() => Promise.reject(new Error("NotAllowedError")), token, nextToken(token), onFail);
    expect(onFail).toHaveBeenCalledTimes(1);
  });

  it("does nothing when playback succeeds", async () => {
    const onFail = vi.fn();
    const token = { current: 0 };
    await runPreview(() => Promise.resolve(), token, nextToken(token), onFail);
    expect(onFail).not.toHaveBeenCalled();
  });
});

describe("buildCreateJobBody", () => {
  it("carries the chosen voice", () => {
    expect(buildCreateJobBody("hello", "kaan")).toEqual({ prompt: "hello", language: "auto", voice: "kaan" });
    expect(JSON.parse(JSON.stringify(buildCreateJobBody("x", "ece"))).voice).toBe("ece");
  });
});
