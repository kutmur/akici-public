import { useCallback, useEffect, useRef } from "react";
import type { TurnstileAction } from "../../shared/turnstile";

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const FAKE_TOKEN = "fake-ok";

interface TurnstileApi {
  render(
    el: HTMLElement,
    opts: {
      sitekey: string;
      action?: string;
      appearance?: "always" | "execute" | "interaction-only";
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ): string;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | undefined;

function loadScript(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT_SRC;
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile missing")));
    s.onerror = () => {
      loading = undefined;
      reject(new Error("turnstile failed to load"));
    };
    document.head.appendChild(s);
  });
  return loading;
}

export interface TurnstileHandle {
  containerRef: (el: HTMLDivElement | null) => void;

  token(): string | null;

  refresh(): void;
}

export type { TurnstileAction };

export function useTurnstile(siteKey: string | null, action: TurnstileAction): TurnstileHandle {
  const tokenRef = useRef<string | null>(null);
  const widgetRef = useRef<string | undefined>(undefined);
  const elRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<TurnstileApi | undefined>(undefined);

  const mount = useCallback(() => {
    const el = elRef.current;
    if (!siteKey || !el) return;
    let cancelled = false;
    void loadScript()
      .then((api) => {
        if (cancelled || elRef.current !== el || widgetRef.current !== undefined) return;
        apiRef.current = api;
        widgetRef.current = api.render(el, {
          sitekey: siteKey,
          action,
          appearance: "interaction-only",
          callback: (t) => {
            tokenRef.current = t;
          },
          "expired-callback": () => {
            tokenRef.current = null;
          },
          "error-callback": () => {
            tokenRef.current = null;
          },
        });
      })
      .catch(() => {
        tokenRef.current = null;
      });
    return () => {
      cancelled = true;
    };
  }, [siteKey, action]);

  const containerRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el && widgetRef.current !== undefined) {
        apiRef.current?.remove(widgetRef.current);
        widgetRef.current = undefined;
        tokenRef.current = null;
      }
      elRef.current = el;
      if (el) mount();
    },
    [mount],
  );

  useEffect(
    () => () => {
      if (widgetRef.current !== undefined) apiRef.current?.remove(widgetRef.current);
      widgetRef.current = undefined;
    },
    [],
  );

  const token = useCallback(() => (siteKey ? tokenRef.current : FAKE_TOKEN), [siteKey]);
  const refresh = useCallback(() => {
    if (!siteKey) return;
    tokenRef.current = null;
    if (widgetRef.current !== undefined) apiRef.current?.reset(widgetRef.current);
  }, [siteKey]);

  return { containerRef, token, refresh };
}
