import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SceneSlide } from "../../src/markup/types";
import type { SlideTrack } from "../../src/timeline/compile";
import { SceneView } from "../../src/player/views/scene-view";

class FakeEl {
  className = "";
  textContent = "";
  title = "";
  hidden = false;
  src = "";
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: FakeEl[] = [];
  contentWindow: { postMessage: ReturnType<typeof vi.fn> } | null = { postMessage: vi.fn() };
  append(...c: FakeEl[]): void {
    this.children.push(...c);
  }
  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
  }
}

type Listener = (e: { source: unknown; data: unknown }) => void;

function setup(timeoutMs = 1000) {
  const listeners: Listener[] = [];
  vi.stubGlobal("document", {
    createElement: () => new FakeEl(),
    querySelector: () => null,
    documentElement: {},
  });
  vi.stubGlobal("getComputedStyle", () => ({ colorScheme: "normal", getPropertyValue: () => "" }));
  vi.stubGlobal("window", {
    addEventListener: (_: string, fn: Listener) => listeners.push(fn),
    removeEventListener: () => {},
  });
  const slide = { title: "t", text: "x", anchor: "a", source: "<div></div>" } as unknown as SceneSlide;
  const track = { index: 0, slide, start: 0, end: 5, says: [], cues: [] } as unknown as SlideTrack;
  const ctx = { track, scale: () => 1 };
  const view = new SceneView(slide, ctx, { gsap: "var g=1;", toolkit: "var k=1;" }, timeoutMs);
  const frame = (view as unknown as { frame: FakeEl }).frame;
  const error = (view as unknown as { error: FakeEl }).error;
  const emit = (source: unknown, data: unknown) => listeners.forEach((fn) => fn({ source, data }));
  return { view, frame, error, emit };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("SceneView", () => {
  it("loads the shared scene frame in a sandbox without same-origin access", () => {
    const { frame } = setup();
    expect(frame.src).toBe("/scene-frame");
    expect(frame.attrs.sandbox).toBe("allow-scripts");
  });

  it("answers hello from its own frame only, sending the scene markup", () => {
    const { frame, emit } = setup();
    emit({}, { __scene: true, type: "hello" });
    expect(frame.contentWindow?.postMessage).not.toHaveBeenCalled();
    emit(frame.contentWindow, { __scene: true, type: "hello" });
    expect(frame.contentWindow?.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        __scene: true,
        cmd: "load",
        html: "<div></div>",
        gsap: "var g=1;",
        toolkit: "var k=1;",
      }),
      "*",
    );
  });

  it("ignores events from other windows and malformed events", async () => {
    const { view, frame, error, emit } = setup();
    emit({}, { __scene: true, type: "error", message: "spoof" });
    emit(frame.contentWindow, { __scene: true, type: "error" });
    expect(error.hidden).toBe(true);
    const done = vi.fn();
    void view.settle().then(done);
    await vi.advanceTimersByTimeAsync(10);
    expect(done).not.toHaveBeenCalled();
    emit(frame.contentWindow, { __scene: true, type: "ready", labels: [], duration: 1 });
    await vi.advanceTimersByTimeAsync(10);
    expect(done).not.toHaveBeenCalled();
    emit(frame.contentWindow, { __scene: true, type: "ack", seq: 2 });
    await vi.advanceTimersByTimeAsync(10);
    expect(done).toHaveBeenCalled();
    expect(error.hidden).toBe(true);
  });

  it("settle gives up with an error when the scene never reports", async () => {
    const { view, error } = setup(1000);
    const done = vi.fn();
    void view.settle().then(done);
    await vi.advanceTimersByTimeAsync(999);
    expect(done).not.toHaveBeenCalled();
    expect(error.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalled();
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain("did not respond within 1s");
  });

  it("settle does not time out once the scene has reported", async () => {
    const { view, frame, error, emit } = setup(1000);
    emit(frame.contentWindow, { __scene: true, type: "ready", labels: [], duration: 1 });
    const done = vi.fn();
    void view.settle().then(done);
    await vi.advanceTimersByTimeAsync(1);
    emit(frame.contentWindow, { __scene: true, type: "ack", seq: 2 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(done).toHaveBeenCalled();
    expect(error.hidden).toBe(true);
  });

  it("settle asks the frame to run the contrast guard synchronously and waits for that ack", async () => {
    const { view, frame, emit } = setup(1000);
    emit(frame.contentWindow, { __scene: true, type: "ready", labels: [], duration: 1 });
    const done = vi.fn();
    void view.settle().then(done);
    await vi.advanceTimersByTimeAsync(1);
    expect(frame.contentWindow?.postMessage).toHaveBeenCalledWith({ __scene: true, cmd: "settle", seq: 2 }, "*");
    expect(done).not.toHaveBeenCalled();
    emit(frame.contentWindow, { __scene: true, type: "ack", seq: 2 });
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalled();
  });
});
