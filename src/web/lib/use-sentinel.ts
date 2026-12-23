import { useEffect, useRef } from "react";

export function useSentinel<E extends HTMLElement>(onVisible: () => void, enabled: boolean, tick: number | string = 0) {
  const ref = useRef<E>(null);
  const cb = useRef(onVisible);
  cb.current = onVisible;
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) cb.current();
      },
      { rootMargin: "400px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [enabled, tick]);
  return ref;
}
