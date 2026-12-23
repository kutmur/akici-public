import { useState } from "react";
import type { GalleryItem } from "../../../shared/contracts";
import { getGallery } from "../../api/client";
import { isoToMs } from "../../lib/paging";
import { useDebounced } from "../../lib/use-debounced";
import { usePaged } from "../../lib/use-paged";
import { PagedRetry } from "../../components/PagedRetry";
import { useSentinel } from "../../lib/use-sentinel";
import { navigate } from "../../state/nav";
import { useI18n } from "../../state/prefs";
import { posterTone, relativeDate } from "../library/format";
import { durationLabel, SEARCH_DEBOUNCE_MS, voiceKey } from "./helpers";

const loadGallery = (p: { cursor: string | null; q: string }) => getGallery(p);

const DOT = String.fromCharCode(183);
const SERIF = '"Instrument Serif", serif';

function Card({ item, now }: { item: GalleryItem; now: number }) {
  const { lang, t } = useI18n();
  const tone = posterTone(item.slug);
  const dur = durationLabel(item.durationS);
  const href = `/a/${item.slug}`;
  return (
    <a
      data-testid="gallery-item"
      href={href}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(href);
      }}
      className="group block overflow-hidden rounded-2xl border border-[var(--hairline)] no-underline transition-colors hover:border-[color-mix(in_srgb,var(--bone)_22%,transparent)]"
      style={{ background: "var(--ink-0)", color: "var(--bone)" }}
    >
      <div
        className="relative aspect-video w-full overflow-hidden"
        style={{ background: `linear-gradient(145deg, ${tone.from}, ${tone.to})` }}
      >
        <div
          className="absolute inset-0 flex items-end p-5"
          style={{ fontFamily: SERIF, fontSize: 24, color: "color-mix(in srgb, var(--bone) 85%, transparent)" }}
        >
          <span className="line-clamp-3">{item.title}</span>
        </div>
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
        <h3 className="line-clamp-2" style={{ fontFamily: SERIF, fontSize: 20, lineHeight: 1.2, fontWeight: 400 }}>
          {item.title}
        </h3>
        <p className="mt-3" style={{ fontFamily: '"Martian Mono", monospace', fontSize: 12, color: "var(--muted)" }}>
          {[dur, t(voiceKey(item.voice)), relativeDate(isoToMs(item.createdAt), now, lang, t("library.justNow"))]
            .filter((p) => p !== "")
            .join(` ${DOT} `)}
        </p>
      </div>
    </a>
  );
}

export function Gallery() {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), SEARCH_DEBOUNCE_MS);
  const list = usePaged<GalleryItem>(loadGallery, q, (i) => i.slug);
  const sentinel = useSentinel<HTMLDivElement>(
    list.loadMore,
    list.hasMore && !list.loading && !list.error,
    list.rearmKey,
  );
  const now = Date.now();
  const empty = list.items !== null && list.items.length === 0 && !list.loading;

  return (
    <section data-testid="gallery" className="mx-auto w-full max-w-[1760px] px-6 py-10 sm:px-10">
      <h1 style={{ fontFamily: SERIF, fontSize: 44, color: "var(--bone)", fontWeight: 400 }}>{t("gallery.title")}</h1>
      <p className="mt-1" style={{ color: "var(--muted)" }}>
        {t("gallery.sub")}
      </p>
      <input
        data-testid="gallery-search"
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label={t("gallery.search")}
        placeholder={t("gallery.searchPlaceholder")}
        className="mt-6 h-11 w-full max-w-[460px] rounded-xl border bg-transparent px-4 text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ember)]"
        style={{ borderColor: "var(--hairline-strong, rgba(255,255,255,0.18))", color: "var(--bone)" }}
      />
      {list.error && (
        <div>
          <p role="alert" className="mt-6" style={{ color: "var(--muted)" }}>
            {t("gallery.error")}
          </p>
          <PagedRetry onRetry={list.retry} />
        </div>
      )}
      {empty && !list.error && (
        <p
          data-testid="gallery-empty"
          className="mt-10"
          style={{ fontFamily: SERIF, fontSize: 26, color: "var(--bone)" }}
        >
          {t(q ? "gallery.emptySearch" : "gallery.empty")}
        </p>
      )}
      <div className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 min-[1800px]:grid-cols-4">
        {(list.items ?? []).map((item) => (
          <Card key={item.slug} item={item} now={now} />
        ))}
      </div>
      <div ref={sentinel} data-testid="gallery-sentinel" className="h-10" aria-hidden="true" />
      {list.loading && list.items !== null && list.items.length > 0 && (
        <p className="text-center font-mono text-[12px] opacity-60">{t("gallery.loadingMore")}</p>
      )}
    </section>
  );
}
