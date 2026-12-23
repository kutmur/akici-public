import { useLayoutEffect, useRef, type CSSProperties, type FocusEvent } from "react";
import type { MessageKey } from "../../i18n";
import { playHref } from "./cache";

export interface PlayLinkProps {
  slug: string | null;
  failed: boolean;
  onRetry: () => void;
  t: (key: MessageKey) => string;
  className: string;
  style: CSSProperties;
}

export function PlayLink({ slug, failed, onRetry, t, className, style }: PlayLinkProps) {
  const href = playHref(slug);
  const state = href ? "ready" : failed ? "failed" : "pending";
  const host = useRef<HTMLSpanElement>(null);
  const focused = useRef(false);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el || !focused.current || el.contains(document.activeElement)) return;
    el.querySelector<HTMLElement>("a, button")?.focus();
  }, [state]);

  const track = {
    onFocus: () => {
      focused.current = true;
    },
    onBlur: (e: FocusEvent<HTMLElement>) => {
      const next = e.relatedTarget;
      if (next !== null) {
        focused.current = !!host.current?.contains(next);
        return;
      }
      const left = e.target;
      setTimeout(() => {
        if (left.isConnected && document.activeElement !== left) focused.current = false;
      }, 0);
    },
  };

  return (
    <span ref={host} aria-live="polite" className="inline-flex" {...track}>
      {state === "failed" ? (
        <button type="button" data-testid="gen-play-retry" onClick={onRetry} className={className} style={style}>
          {t("gen.playRetry")}
        </button>
      ) : href ? (
        <a key="play" data-testid="gen-play" href={href} className={className} style={style}>
          {t("gen.play")}
        </a>
      ) : (
        <a
          key="play"
          data-testid="gen-play"
          role="link"
          tabIndex={0}
          aria-disabled="true"
          data-state="pending"
          className={`${className} cursor-wait opacity-60`}
          style={style}
        >
          {t("gen.playPending")}
        </a>
      )}
    </span>
  );
}
