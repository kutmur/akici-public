import { motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getExplainerList } from "../../api/client";
import { navigate } from "../../state/nav";
import { useI18n } from "../../state/prefs";
import { formatDuration, posterTone, relativeDate, type LibraryItem } from "./format";

export function usableItems(list: unknown): LibraryItem[] {
  if (!Array.isArray(list)) return [];
  return list.filter(
    (a): a is LibraryItem => typeof a === "object" && a !== null && typeof (a as { slug?: unknown }).slug === "string",
  );
}

const DOT = String.fromCharCode(183);

function useList() {
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const load = useCallback(async (isNew = false) => {
    try {
      const j = await getExplainerList();
      const next = usableItems(j.anlatimlar);
      setItems((prev) => {
        if (isNew && prev) {
          const known = new Set(prev.map((p) => p.slug));
          setFresh(next.find((a) => !known.has(a.slug))?.slug ?? null);
        }
        return next;
      });
    } catch {
      setItems((p) => p ?? []);
    }
  }, []);
  useEffect(() => {
    void load();
    const onReady = () => void load(true);
    window.addEventListener("akici:job-ready", onReady);
    return () => window.removeEventListener("akici:job-ready", onReady);
  }, [load]);
  return { items, fresh };
}

function Poster({ item, active }: { item: LibraryItem; active: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);
  const [ready, setReady] = useState(false);
  const iframe = useRef<HTMLIFrameElement>(null);
  const [w, setW] = useState(480);
  const tone = posterTone(item.slug);

  useEffect(() => {
    if (active) setMounted(true);
  }, [active]);

  useEffect(() => {
    const el = box.current;
    if (el) setW(el.clientWidth || 480);
  }, [mounted]);

  useEffect(() => {
    if (!mounted || ready) return;
    const t = window.setInterval(() => {
      try {
        if (iframe.current?.contentDocument?.body?.dataset.ready === "1") setReady(true);
      } catch {}
    }, 300);
    return () => window.clearInterval(t);
  }, [mounted, ready]);

  const scale = w / 1280;
  return (
    <div
      ref={box}
      className="relative aspect-video w-full overflow-hidden"
      style={{ background: `linear-gradient(145deg, ${tone.from}, ${tone.to})` }}
    >
      <div
        className="absolute inset-0 flex items-end p-5 transition-opacity duration-500"
        style={{
          opacity: ready ? 0 : 1,
          fontFamily: '"Instrument Serif", serif',
          fontSize: 24,
          color: "color-mix(in srgb, var(--bone) 85%, transparent)",
        }}
      >
        <span className="line-clamp-3">{item.title}</span>
      </div>
      {mounted && (
        <iframe
          ref={iframe}
          src={`/?a=${encodeURIComponent(item.slug)}&poster=1`}
          title=""
          loading="lazy"
          tabIndex={-1}
          aria-hidden="true"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: 1280,
            height: 720,
            border: 0,
            pointerEvents: "none",
            transform: `scale(${scale})`,
            transformOrigin: "0 0",
            opacity: ready ? 1 : 0,
            transition: "opacity 500ms",
          }}
        />
      )}
    </div>
  );
}

function Card({ a, i, fresh, now }: { a: LibraryItem; i: number; fresh: string | null; now: number }) {
  const { lang, t } = useI18n();
  const [active, setActive] = useState(false);
  return (
    <motion.a
      data-testid="library-item"
      href={`/a/${encodeURIComponent(a.slug)}`}
      onClick={(e) => {
        e.preventDefault();
        navigate(`/a/${encodeURIComponent(a.slug)}`);
      }}
      onMouseEnter={() => setActive(true)}
      onFocus={() => setActive(true)}
      initial={a.slug === fresh ? { opacity: 0, y: -24, scale: 0.96 } : { opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.5, delay: a.slug === fresh ? 0 : Math.min(i, 8) * 0.06, ease: [0.22, 1, 0.36, 1] }}
      whileHover="hover"
      className="group block overflow-hidden rounded-2xl border border-[var(--hairline)] transition-colors hover:border-[color-mix(in srgb, var(--bone) 22%, transparent)]"
      style={{ background: "var(--ink-0)" }}
    >
      <div className="relative overflow-hidden">
        <motion.div variants={{ hover: { scale: 1.02 } }} transition={{ duration: 0.4 }}>
          <Poster item={a} active={active} />
        </motion.div>
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span
            aria-hidden="true"
            className="glass flex h-14 w-14 items-center justify-center rounded-full opacity-70 transition-opacity duration-300 group-hover:opacity-100"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" style={{ color: "var(--bone)" }}>
              <path d="M7 4.5v15l13-7.5z" />
            </svg>
          </span>
        </div>
      </div>
      <div className="p-5">
        <h3
          className="line-clamp-2"
          style={{
            fontFamily: '"Instrument Serif", serif',
            fontSize: 20,
            lineHeight: 1.2,
            color: "var(--bone)",
            fontWeight: 400,
          }}
        >
          {a.title}
        </h3>
        <p className="mt-3" style={{ fontFamily: '"Martian Mono", monospace', fontSize: 12, color: "var(--muted)" }}>
          {formatDuration(a.durationS)} {DOT} {relativeDate(a.createdAt, now, lang, t("library.justNow"))}
        </p>
      </div>
    </motion.a>
  );
}

export function Library() {
  const { t } = useI18n();
  const { items, fresh } = useList();
  const now = Date.now();

  return (
    <section id="library" className="mx-auto w-full max-w-[1760px] px-10 py-24">
      <h2 style={{ fontFamily: '"Instrument Serif", serif', fontSize: 44, color: "var(--bone)", fontWeight: 400 }}>
        {t("library.title")}
      </h2>
      {items && items.length === 0 && (
        <div className="mt-8">
          <p style={{ fontFamily: '"Instrument Serif", serif', fontSize: 26, color: "var(--bone)" }}>
            {t("library.empty")}
          </p>
          <p className="mt-2" style={{ color: "var(--muted)" }}>
            {t("library.emptySub")}
          </p>
        </div>
      )}
      <div className="mt-10 grid grid-cols-3 gap-6 min-[1800px]:grid-cols-4">
        {(items ?? []).map((a, i) => (
          <Card key={a.slug} a={a} i={i} fresh={fresh} now={now} />
        ))}
      </div>
    </section>
  );
}
