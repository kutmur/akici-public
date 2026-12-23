import { vi } from "vitest";

export function fakeAbortTimeouts(): void {
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
    return ac.signal;
  });
}

export async function advanceUntil(done: () => boolean, stepMs: number, maxMs: number): Promise<number> {
  let elapsed = 0;
  while (!done() && elapsed < maxMs) {
    await vi.advanceTimersByTimeAsync(stepMs);
    elapsed += stepMs;
  }
  return elapsed;
}

export function sleepOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
