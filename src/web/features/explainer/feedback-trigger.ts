import { FEEDBACK_MIN_PLAYED_S, feedbackThresholdS } from "../../../shared/feedback";

export const PLAYER_MESSAGE_TYPE = "akici:player";

export type PlayerEvent = "progress" | "paused" | "ended";

export interface PlayerMessage {
  type: typeof PLAYER_MESSAGE_TYPE;
  event: PlayerEvent;
  playedS: number;
  durationS: number;
}

const EVENTS: readonly string[] = ["progress", "paused", "ended"];

export function parsePlayerMessage(data: unknown): PlayerMessage | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const rec = data as Record<string, unknown>;
  if (rec.type !== PLAYER_MESSAGE_TYPE) return null;
  const { event, playedS, durationS } = rec;
  if (typeof event !== "string" || !EVENTS.includes(event)) return null;
  if (typeof playedS !== "number" || !Number.isFinite(playedS) || playedS < 0) return null;
  if (typeof durationS !== "number" || !Number.isFinite(durationS) || durationS <= 0) return null;
  return { type: PLAYER_MESSAGE_TYPE, event: event as PlayerEvent, playedS, durationS };
}

export interface RawMessage {
  origin: string;
  source: unknown;
  data: unknown;
}

export function acceptPlayerMessage(e: RawMessage, origin: string, source: unknown): PlayerMessage | null {
  if (e.origin !== origin) return null;
  if (e.source === null || e.source === undefined || e.source !== source) return null;
  return parsePlayerMessage(e.data);
}

export interface TriggerState {
  playedS: number;
  durationS: number | null;
  paused: boolean;
  shown: boolean;
  suppressed: boolean;
}

export type TriggerAction =
  { kind: "message"; message: PlayerMessage } | { kind: "leave" } | { kind: "existing" } | { kind: "dismissed" };

export function initialTrigger(suppressed: boolean): TriggerState {
  return { playedS: 0, durationS: null, paused: false, shown: false, suppressed };
}

function reveal(s: TriggerState): TriggerState {
  return s.suppressed || s.shown ? s : { ...s, shown: true };
}

function enough(s: TriggerState): boolean {
  const need = s.durationS === null ? FEEDBACK_MIN_PLAYED_S : feedbackThresholdS(s.durationS);
  return s.playedS >= need;
}

export function triggerReducer(s: TriggerState, a: TriggerAction): TriggerState {
  switch (a.kind) {
    case "message": {
      const { event, playedS, durationS } = a.message;
      const next: TriggerState = {
        ...s,
        playedS: Math.max(s.playedS, playedS),
        durationS,
        paused: event !== "progress",
      };
      return event !== "progress" && enough(next) ? reveal(next) : next;
    }
    case "leave":
      return enough(s) ? reveal(s) : s;
    case "existing":
      return reveal(s);
    case "dismissed":
      return { ...s, suppressed: true, shown: false };
  }
}

export interface SessionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function key(slug: string): string {
  return `akici:feedback:${slug}`;
}

export function readSuppressed(store: SessionStore | null, slug: string): boolean {
  if (!store) return false;
  try {
    return store.getItem(key(slug)) === "1";
  } catch {
    return false;
  }
}

export function writeSuppressed(store: SessionStore | null, slug: string): void {
  if (!store) return;
  try {
    store.setItem(key(slug), "1");
  } catch {
    return;
  }
}

export function sessionStore(): SessionStore | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}
