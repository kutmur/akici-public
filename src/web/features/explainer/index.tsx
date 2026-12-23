import { useEffect, useReducer, useRef, useState } from "react";
import { toast } from "sonner";
import type { ExplainerResponse, FeedbackResponse } from "../../../shared/contracts";
import { BTN_GHOST, GHOST_STYLE } from "../../components/ui";
import { useAuthApi } from "../../auth/context";
import { getExplainer, getFeedback, isApiFailure } from "../../api/client";
import { isoToMs } from "../../lib/paging";
import { navigate } from "../../state/nav";
import { useI18n } from "../../state/prefs";
import { useMe } from "../../state/me";
import { AdminDeleteDialog } from "../admin/DeleteDialog";
import { durationLabel, voiceKey } from "../gallery/helpers";
import { relativeDate } from "../library/format";
import { FeedbackCard } from "./FeedbackCard";
import {
  acceptPlayerMessage,
  initialTrigger,
  readSuppressed,
  sessionStore,
  triggerReducer,
  writeSuppressed,
} from "./feedback-trigger";
import { ReportDialog } from "./ReportDialog";
import { shareUrl } from "./share";

const DOT = String.fromCharCode(183);

type Load = { kind: "loading" } | { kind: "ok"; a: ExplainerResponse } | { kind: "notfound" } | { kind: "error" };

function useExplainer(slug: string): Load {
  const [state, setState] = useState<Load>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    setState({ kind: "loading" });
    getExplainer(slug)
      .then((a) => live && setState({ kind: "ok", a }))
      .catch((e: unknown) => live && setState({ kind: isApiFailure(e) && e.status === 404 ? "notfound" : "error" }));
    return () => {
      live = false;
    };
  }, [slug]);
  return state;
}

function NotFound() {
  const { t } = useI18n();
  return (
    <section data-testid="explainer-notfound" className="mx-auto max-w-[640px] px-6 py-24 text-center">
      <h1 style={{ fontFamily: '"Instrument Serif", serif', fontSize: 40, fontWeight: 400 }}>
        {t("explainer.notFound.title")}
      </h1>
      <p className="mt-3" style={{ color: "var(--muted)" }}>
        {t("explainer.notFound.body")}
      </p>
      <a
        href="/galeri"
        onClick={(e) => {
          e.preventDefault();
          navigate("/galeri");
        }}
        className="mt-6 inline-block underline"
      >
        {t("explainer.toGallery")}
      </a>
    </section>
  );
}

function PlayerFrame({ slug, title }: { slug: string; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const auth = useAuthApi();
  const [existing, setExisting] = useState<FeedbackResponse | null>(null);
  const [trigger, dispatch] = useReducer(triggerReducer, slug, (s) =>
    initialTrigger(readSuppressed(sessionStore(), s)),
  );

  useEffect(() => {
    if (!auth.isSignedIn) return;
    let live = true;
    getFeedback(slug)
      .then((r) => {
        if (!live || !r.feedback) return;
        setExisting(r.feedback);
        dispatch({ kind: "existing" });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [auth.isSignedIn, slug]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const message = acceptPlayerMessage(e, location.origin, ref.current?.contentWindow);
      if (message) dispatch({ kind: "message", message });
    };
    const onLeave = () => dispatch({ kind: "leave" });
    const onVisibility = () => {
      if (document.visibilityState === "hidden") onLeave();
    };
    window.addEventListener("message", onMessage);
    window.addEventListener("pagehide", onLeave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("pagehide", onLeave);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <>
      <iframe
        ref={ref}
        data-testid="explainer-player"
        title={title}
        src={`/?a=${encodeURIComponent(slug)}`}
        className="mt-6 block w-full rounded-2xl border-0"
        style={{ height: "min(1100px, 150vw)", minHeight: 720, background: "var(--ink-0)" }}
        allow="fullscreen; autoplay"
        allowFullScreen
      />
      {trigger.shown && (
        <FeedbackCard
          slug={slug}
          existing={existing}
          onDismiss={() => {
            writeSuppressed(sessionStore(), slug);
            dispatch({ kind: "dismissed" });
          }}
        />
      )}
    </>
  );
}

export function ExplainerPage({ slug }: { slug: string }) {
  const { lang, t } = useI18n();
  const auth = useAuthApi();
  const load = useExplainer(slug);
  const [reporting, setReporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { me } = useMe();
  const isAdmin = me?.user?.role === "admin";

  if (load.kind === "notfound") return <NotFound />;
  if (load.kind === "loading") {
    return (
      <p data-testid="explainer-loading" className="font-mono px-8 py-24 text-center text-[13px] opacity-60">
        {t("explainer.loading")}
      </p>
    );
  }
  if (load.kind === "error") return <NotFound />;
  const a = load.a;
  const meta = [
    durationLabel(a.durationS),
    t(voiceKey(a.voice)),
    relativeDate(isoToMs(a.createdAt), Date.now(), lang, t("library.justNow")),
  ].filter((p) => p !== "");

  return (
    <section data-testid="explainer-page" className="mx-auto w-full max-w-[1100px] px-6 py-10">
      <h1
        data-testid="explainer-title"
        style={{ fontFamily: '"Instrument Serif", serif', fontSize: 44, fontWeight: 400 }}
      >
        {a.title}
      </h1>
      <p className="mt-2 font-mono text-[12px]" style={{ color: "var(--muted)" }}>
        {meta.join(` ${DOT} `)}
        {a.visibility !== "public" && ` ${DOT} ${t("explainer.private")}`}
      </p>
      <PlayerFrame key={a.slug} slug={a.slug} title={t("explainer.playerTitle")} />
      <div className="mt-6 flex gap-3">
        <button
          type="button"
          data-testid="share-button"
          className={BTN_GHOST}
          style={GHOST_STYLE}
          onClick={() => {
            void shareUrl(`${location.origin}/a/${a.slug}`).then((ok) =>
              ok ? toast.success(t("explainer.linkCopied")) : toast.error(t("explainer.copyFailed")),
            );
          }}
        >
          {t("explainer.share")}
        </button>
        <button
          type="button"
          data-testid="report-button"
          className={BTN_GHOST}
          style={GHOST_STYLE}
          onClick={() => (auth.isSignedIn ? setReporting(true) : auth.signIn())}
        >
          {t("report.open")}
        </button>
        {isAdmin && (
          <button
            type="button"
            data-testid="admin-delete"
            className={BTN_GHOST}
            style={{ borderColor: "var(--ember)" }}
            onClick={() => setDeleting(true)}
          >
            {t("admin.delete")}
          </button>
        )}
      </div>
      <p data-testid="ai-disclaimer" className="mt-4 text-[12px]" style={{ color: "var(--muted)" }}>
        {t("explainer.aiDisclaimer")}
      </p>
      <ReportDialog slug={a.slug} open={reporting} onOpenChange={setReporting} />
      {isAdmin && (
        <AdminDeleteDialog
          slug={a.slug}
          open={deleting}
          onOpenChange={setDeleting}
          onDeleted={() => navigate("/galeri")}
        />
      )}
    </section>
  );
}
