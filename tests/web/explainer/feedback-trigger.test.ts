import { describe, expect, it } from "vitest";
import {
  acceptPlayerMessage,
  initialTrigger,
  parsePlayerMessage,
  readSuppressed,
  triggerReducer,
  writeSuppressed,
  type PlayerEvent,
  type SessionStore,
  type TriggerState,
} from "../../../src/web/features/explainer/feedback-trigger";

function msg(event: PlayerEvent, playedS: number, durationS = 120) {
  return { kind: "message" as const, message: { type: "akici:player" as const, event, playedS, durationS } };
}

function memory(): SessionStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

describe("parsePlayerMessage", () => {
  it("accepts valid messages", () => {
    expect(parsePlayerMessage({ type: "akici:player", event: "ended", playedS: 12.5, durationS: 20 })).toEqual({
      type: "akici:player",
      event: "ended",
      playedS: 12.5,
      durationS: 20,
    });
    expect(parsePlayerMessage({ type: "akici:player", event: "paused", playedS: 0, durationS: 5 })).not.toBeNull();
  });
  it("rejects malformed input", () => {
    expect(parsePlayerMessage(null)).toBeNull();
    expect(parsePlayerMessage("x")).toBeNull();
    expect(parsePlayerMessage([])).toBeNull();
    expect(parsePlayerMessage({ type: "other", event: "ended", playedS: 1 })).toBeNull();
    expect(parsePlayerMessage({ type: "akici:player", event: "boom", playedS: 1 })).toBeNull();
    expect(parsePlayerMessage({ type: "akici:player", event: "ended", playedS: -1 })).toBeNull();
    expect(parsePlayerMessage({ type: "akici:player", event: "ended", playedS: Number.NaN })).toBeNull();
    expect(parsePlayerMessage({ type: "akici:player", event: "ended", playedS: "3", durationS: 5 })).toBeNull();
    expect(parsePlayerMessage({ type: "akici:player", event: "ended", playedS: 3 })).toBeNull();
    expect(parsePlayerMessage({ type: "akici:player", event: "ended", playedS: 3, durationS: 0 })).toBeNull();
    expect(parsePlayerMessage({ type: "akici:player", event: "ended", playedS: 3, durationS: "9" })).toBeNull();
    expect(parsePlayerMessage({ type: "akici:player", event: "ended", playedS: 3, durationS: Infinity })).toBeNull();
  });
});

describe("triggerReducer", () => {
  const fresh = (): TriggerState => initialTrigger(false);

  it("shows on ended only after enough playback", () => {
    expect(triggerReducer(fresh(), msg("ended", 3)).shown).toBe(false);
    expect(triggerReducer(fresh(), msg("ended", 29.9)).shown).toBe(false);
    expect(triggerReducer(fresh(), msg("ended", 30)).shown).toBe(true);
  });
  it("uses half the duration as the threshold for short explainers", () => {
    expect(triggerReducer(fresh(), msg("ended", 9.9, 20)).shown).toBe(false);
    expect(triggerReducer(fresh(), msg("ended", 10, 20)).shown).toBe(true);
    expect(triggerReducer(fresh(), msg("paused", 9.9, 20)).shown).toBe(false);
    expect(triggerReducer(fresh(), msg("paused", 10, 20)).shown).toBe(true);
    const played = triggerReducer(fresh(), msg("progress", 11, 20));
    expect(triggerReducer(played, { kind: "leave" }).shown).toBe(true);
  });
  it("does not show on short progress", () => {
    const s = triggerReducer(fresh(), msg("progress", 29));
    expect(s.shown).toBe(false);
    expect(s.paused).toBe(false);
    expect(s.playedS).toBe(29);
  });
  it("does not show on progress even past the threshold while playing", () => {
    expect(triggerReducer(fresh(), msg("progress", 90)).shown).toBe(false);
  });
  it("shows when paused at or past the threshold", () => {
    expect(triggerReducer(fresh(), msg("paused", 29.9)).shown).toBe(false);
    const s = triggerReducer(fresh(), msg("paused", 30));
    expect(s.shown).toBe(true);
    expect(s.paused).toBe(true);
  });
  it("progress after pause clears the paused flag and keeps shown", () => {
    const shown = triggerReducer(fresh(), msg("paused", 40));
    const s = triggerReducer(shown, msg("progress", 45));
    expect(s.paused).toBe(false);
    expect(s.shown).toBe(true);
  });
  it("never lowers playedS", () => {
    const s = triggerReducer(triggerReducer(fresh(), msg("progress", 20)), msg("progress", 10));
    expect(s.playedS).toBe(20);
  });
  it("leave shows only past the threshold", () => {
    expect(triggerReducer(fresh(), { kind: "leave" }).shown).toBe(false);
    const played = triggerReducer(fresh(), msg("progress", 31));
    expect(triggerReducer(played, { kind: "leave" }).shown).toBe(true);
  });
  it("an existing rating shows the card without playback", () => {
    const s = triggerReducer(fresh(), { kind: "existing" });
    expect(s.shown).toBe(true);
    expect(s.suppressed).toBe(false);
  });
  it("an existing rating stays hidden once dismissed or suppressed", () => {
    expect(triggerReducer(initialTrigger(true), { kind: "existing" }).shown).toBe(false);
    const dismissed = triggerReducer(triggerReducer(fresh(), { kind: "existing" }), { kind: "dismissed" });
    expect(triggerReducer(dismissed, { kind: "existing" }).shown).toBe(false);
  });
  it("keeps the card visible after more playback once shown", () => {
    const shown = triggerReducer(fresh(), msg("ended", 50));
    expect(triggerReducer(shown, msg("progress", 60)).shown).toBe(true);
  });
  it("dismissed hides and never shows again", () => {
    const shown = triggerReducer(fresh(), msg("ended", 50));
    const s = triggerReducer(shown, { kind: "dismissed" });
    expect(s.shown).toBe(false);
    expect(triggerReducer(s, msg("ended", 60)).shown).toBe(false);
    expect(triggerReducer(s, { kind: "leave" }).shown).toBe(false);
  });
  it("a suppressed initial state never shows", () => {
    const s = initialTrigger(true);
    expect(triggerReducer(s, msg("ended", 99)).shown).toBe(false);
    expect(triggerReducer(s, msg("paused", 99)).shown).toBe(false);
  });
});

describe("session suppression", () => {
  it("round-trips per slug", () => {
    const store = memory();
    expect(readSuppressed(store, "a")).toBe(false);
    writeSuppressed(store, "a");
    expect(readSuppressed(store, "a")).toBe(true);
    expect(readSuppressed(store, "b")).toBe(false);
  });
  it("tolerates a missing or throwing store", () => {
    const boom: SessionStore = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readSuppressed(null, "a")).toBe(false);
    expect(() => writeSuppressed(null, "a")).not.toThrow();
    expect(readSuppressed(boom, "a")).toBe(false);
    expect(() => writeSuppressed(boom, "a")).not.toThrow();
  });
});

describe("acceptPlayerMessage", () => {
  const origin = "https://akici.test";
  const source = {};
  const data = { type: "akici:player", event: "ended", playedS: 40, durationS: 60 };

  it("accepts a matching origin and source", () => {
    expect(acceptPlayerMessage({ origin, source, data }, origin, source)?.event).toBe("ended");
  });
  it("ignores a wrong origin", () => {
    expect(acceptPlayerMessage({ origin: "https://evil.test", source, data }, origin, source)).toBeNull();
  });
  it("ignores a wrong, null or missing source", () => {
    expect(acceptPlayerMessage({ origin, source: {}, data }, origin, source)).toBeNull();
    expect(acceptPlayerMessage({ origin, source: null, data }, origin, source)).toBeNull();
    expect(acceptPlayerMessage({ origin, source, data }, origin, undefined)).toBeNull();
    expect(acceptPlayerMessage({ origin, source: null, data }, origin, null)).toBeNull();
  });
  it("ignores malformed data", () => {
    expect(acceptPlayerMessage({ origin, source, data: "ended" }, origin, source)).toBeNull();
    expect(acceptPlayerMessage({ origin, source, data: { ...data, durationS: undefined } }, origin, source)).toBeNull();
    expect(acceptPlayerMessage({ origin, source, data: { ...data, event: "x" } }, origin, source)).toBeNull();
  });
});
