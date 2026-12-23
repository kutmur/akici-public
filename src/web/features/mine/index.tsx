import { useState } from "react";
import { toast } from "sonner";
import type { MineItem } from "../../../shared/contracts";
import { BTN_GHOST, GHOST_STYLE } from "../../components/ui";
import { deleteJob, getMine, isApiError } from "../../api/client";
import { isoToMs } from "../../lib/paging";
import { usePaged } from "../../lib/use-paged";
import { PagedRetry } from "../../components/PagedRetry";
import { useSentinel } from "../../lib/use-sentinel";
import { navigate } from "../../state/nav";
import { useI18n } from "../../state/prefs";
import { relativeDate } from "../library/format";
import { isTerminal, moderationKey, moderationReasonKey, statusKey, visibilityKey } from "./status";

const loadMine = (p: { cursor: string | null }) => getMine(p);

const BADGE = "rounded-full border px-2.5 py-0.5 font-mono text-[11px]";

function Row({ item, onDeleted }: { item: MineItem; onDeleted(id: string): void }) {
  const { lang, t } = useI18n();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const mod = moderationKey(item.moderationStatus);
  const reason = moderationReasonKey(item);
  const href = `/a/${item.slug}`;

  const del = async () => {
    setBusy(true);
    try {
      await deleteJob(item.id);
      toast.success(t("mine.deleted"));
      onDeleted(item.id);
    } catch (e) {
      if (isApiError(e) && e.status === 404) {
        toast.success(t("mine.deleted"));
        onDeleted(item.id);
        return;
      }
      toast.error(t("mine.deleteFailed"));
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };

  return (
    <li
      data-testid="mine-item"
      className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border px-5 py-4"
      style={{ borderColor: "var(--hairline)", background: "var(--ink-0)" }}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-[18px]" style={{ fontFamily: '"Instrument Serif", serif' }}>
          {item.title ?? t("mine.placeholder")}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2" style={{ color: "var(--muted)" }}>
          <span data-testid="mine-status" className={BADGE} style={GHOST_STYLE}>
            {t(statusKey(item.status))}
          </span>
          <span data-testid="mine-visibility" className={BADGE} style={GHOST_STYLE}>
            {t(visibilityKey(item.visibility))}
          </span>
          {mod && (
            <span data-testid="mine-moderation" className={BADGE} style={{ borderColor: "var(--ember)" }}>
              {t(mod)}
            </span>
          )}
          <span data-testid="mine-voice" className={BADGE} style={GHOST_STYLE}>
            {t(`voice.${item.voice}`)}
          </span>
          <span className="font-mono text-[12px]">
            {relativeDate(isoToMs(item.createdAt), Date.now(), lang, t("library.justNow"))}
          </span>
        </div>
        {reason && (
          <p data-testid="mine-moderation-reason" className="mt-2 text-[13px]" style={{ color: "var(--muted)" }}>
            {t(reason)}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2">
        {item.status === "ready" && (
          <a
            data-testid="mine-open"
            href={href}
            onClick={(e) => {
              e.preventDefault();
              navigate(href);
            }}
            className={BTN_GHOST}
            style={GHOST_STYLE}
          >
            {t("mine.open")}
          </a>
        )}
        {isTerminal(item.status) &&
          (confirm ? (
            <>
              <span role="alert" className="text-[13px]">
                {t("mine.deleteConfirm")}
              </span>
              <button
                type="button"
                data-testid="mine-delete-confirm"
                disabled={busy}
                onClick={() => void del()}
                className={BTN_GHOST}
                style={{ borderColor: "var(--ember)" }}
              >
                {t("mine.deleteYes")}
              </button>
              <button type="button" onClick={() => setConfirm(false)} className={BTN_GHOST} style={GHOST_STYLE}>
                {t("mine.deleteNo")}
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="mine-delete"
              onClick={() => setConfirm(true)}
              className={BTN_GHOST}
              style={GHOST_STYLE}
            >
              {t("mine.delete")}
            </button>
          ))}
      </div>
    </li>
  );
}

export function Mine() {
  const { t } = useI18n();
  const list = usePaged<MineItem>(loadMine, "", (i) => i.id);
  const sentinel = useSentinel<HTMLDivElement>(
    list.loadMore,
    list.hasMore && !list.loading && !list.error,
    list.rearmKey,
  );
  const empty = list.items !== null && list.items.length === 0 && !list.loading && !list.error;
  return (
    <section data-testid="mine" className="mx-auto w-full max-w-[900px] px-6 py-10">
      <h1 style={{ fontFamily: '"Instrument Serif", serif', fontSize: 44, fontWeight: 400 }}>{t("mine.title")}</h1>
      {list.error && (
        <div>
          <p role="alert" className="mt-6" style={{ color: "var(--muted)" }}>
            {t("mine.error")}
          </p>
          <PagedRetry onRetry={list.retry} />
        </div>
      )}
      {empty && (
        <p data-testid="mine-empty" className="mt-8" style={{ color: "var(--muted)" }}>
          {t("mine.empty")}
        </p>
      )}
      <ul className="mt-8 flex flex-col gap-3">
        {(list.items ?? []).map((item) => (
          <Row key={item.id} item={item} onDeleted={(id) => list.remove((i) => i.id === id)} />
        ))}
      </ul>
      <div ref={sentinel} className="h-10" aria-hidden="true" />
    </section>
  );
}
