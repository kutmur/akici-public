import { useSyncExternalStore } from "react";

export const COMPACT_MAX_WIDTH = 640;
export const TOUCH_MAX_WIDTH = 1024;

const COARSE_QUERY = "(pointer: coarse)";
const NARROW_QUERY = `(max-width: ${COMPACT_MAX_WIDTH - 1}px)`;
const MEDIUM_QUERY = `(max-width: ${TOUCH_MAX_WIDTH - 1}px)`;

export interface MediaEnv {
  matchMedia(query: string): {
    matches: boolean;
    addEventListener(type: "change", cb: () => void): void;
    removeEventListener(type: "change", cb: () => void): void;
  };
}

export function isCompactPicker(env: Pick<MediaEnv, "matchMedia"> | undefined): boolean {
  if (!env || typeof env.matchMedia !== "function") return false;
  if (env.matchMedia(NARROW_QUERY).matches) return true;
  return env.matchMedia(COARSE_QUERY).matches && env.matchMedia(MEDIUM_QUERY).matches;
}

export function subscribeCompactPicker(env: MediaEnv | undefined, onChange: () => void): () => void {
  if (!env || typeof env.matchMedia !== "function") return () => undefined;
  const lists = [env.matchMedia(COARSE_QUERY), env.matchMedia(NARROW_QUERY), env.matchMedia(MEDIUM_QUERY)];
  for (const l of lists) l.addEventListener("change", onChange);
  return () => {
    for (const l of lists) l.removeEventListener("change", onChange);
  };
}

const browser = (): MediaEnv | undefined => (typeof window === "undefined" ? undefined : window);

function subscribe(cb: () => void): () => void {
  return subscribeCompactPicker(browser(), cb);
}

function getSnapshot(): boolean {
  return isCompactPicker(browser());
}

function getServerSnapshot(): boolean {
  return false;
}

export function useCompactPicker(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
