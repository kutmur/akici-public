import { ArrowUp, CaretDown } from "@phosphor-icons/react";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { JOB_ID, cancelJob, getJob, listExplainers, parseJob, watchJob, type PublicJob } from "../../../app/home/api";
import { useConfig } from "../../auth/config";
import { useAuthApi } from "../../auth/context";
import { createJob, getMine, isApiFailure } from "../../api/client";
import { remainingFor } from "../../lib/quota";
import { useTurnstile } from "../../lib/turnstile";
import { useMe } from "../../state/me";
import { navigate } from "../../state/nav";
import { useI18n } from "../../state/prefs";
import { loadVoice, saveVoice } from "../../lib/voice-pref";
import { buildCreateJobBody } from "./request";
import type { VoiceId } from "../../../shared/voices";
import { SLUG_RETRY_MS, interpretCreate, safeSlug } from "./cache";
import { PlayLink } from "./PlayLink";
import { failedJobKey, noticeForCode, noticeForError, type ComposerNotice } from "./errors";
import { ProgressPanel } from "./Progress";
import { ModelSelect } from "./ModelSelect";
import { VoiceSelect } from "./VoiceSelect";
import {
  applyModelLock,
  createModelLock,
  loadModel,
  needsModelChoice,
  resolveModel,
  saveModel,
  type ModelLock,
} from "../../lib/model-pref";

const STORE = "akici:composer-job";

async function findSlug(id: string): Promise<string | null> {
  try {
    const own = safeSlug((await getJob(id)).slug);
    if (own) return own;
  } catch {}
  try {
    return safeSlug((await getMine()).items.find((i) => i.id === id)?.slug);
  } catch {
    return null;
  }
}

function store(v?: { id: string; prompt: string; at: number }) {
  try {
    if (v) sessionStorage.setItem(STORE, JSON.stringify(v));
    else sessionStorage.removeItem(STORE);
  } catch {}
}
function restore(): { id: string; prompt: string; at: number } | undefined {
  try {
    const o = JSON.parse(sessionStorage.getItem(STORE) ?? "null") as {
      id?: unknown;
      prompt?: unknown;
      at?: unknown;
    } | null;
    if (o && typeof o.id === "string" && JOB_ID.test(o.id) && typeof o.prompt === "string")
      return { id: o.id, prompt: o.prompt, at: typeof o.at === "number" ? o.at : Date.now() };
  } catch {}
  return undefined;
}

type Phase =
  | { kind: "idle" }
  | { kind: "run"; id: string; prompt: string; at: number; status: string; queuePosition?: number }
  | { kind: "ready"; id: string; prompt: string; slug: string | null; slugFailed: boolean }
  | { kind: "failed"; prompt: string; code?: string };

export function Composer() {
  const { t } = useI18n();
  const auth = useAuthApi();
  const { me, refresh: refreshMe } = useMe();
  const { turnstileSiteKey } = useConfig();
  const turnstile = useTurnstile(turnstileSiteKey, "generate");
  const refresh = refreshMe;
  const balance = remainingFor(me?.quota);
  const reduce = useReducedMotion();
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [notice, setNotice] = useState<ComposerNotice | null>(null);
  const [busy, setBusy] = useState(false);
  const [count, setCount] = useState(0);
  const [voice, setVoice] = useState<VoiceId>(() => loadVoice());
  const [modelPref, setModelPref] = useState<string | null>(() => loadModel());
  const [lock, setLock] = useState<ModelLock | null>(null);
  const llm = applyModelLock(me?.llm, lock, Date.now());
  const model = resolveModel(modelPref, llm);
  const mustPickModel = needsModelChoice(llm, model);
  const [cancelling, setCancelling] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const stop = useRef<(() => void) | undefined>(undefined);

  const loadCount = useCallback(() => void listExplainers().then((l) => setCount(l.length)), []);
  useEffect(() => {
    loadCount();
    window.addEventListener("akici:job-ready", loadCount);
    return () => window.removeEventListener("akici:job-ready", loadCount);
  }, [loadCount]);

  const [usedModel, setUsedModel] = useState<string | null>(null);
  const llmRef = useRef(me?.llm);
  llmRef.current = me?.llm;
  const noteModel = useCallback(async (id: string) => {
    try {
      const job = await getJob(id);
      const m = job.model;
      const llm = llmRef.current;
      if (!m || m.requested === m.actual) return;
      const asked = llm?.models.find((x) => x.id === m.requested);
      if (asked && asked.provider !== "gemini") return;
      setUsedModel(llm?.models.find((x) => x.id === m.actual)?.label ?? m.actual);
    } catch {}
  }, []);

  const lookups = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const cancelLookups = useCallback(() => {
    lookups.current++;
    for (const h of timers.current) clearTimeout(h);
    timers.current.clear();
  }, []);
  const resolveSlug = useCallback(
    async (id: string) => {
      cancelLookups();
      const token = lookups.current;
      const pause = (ms: number) =>
        new Promise<void>((resolve) => {
          const h = setTimeout(() => {
            timers.current.delete(h);
            resolve();
          }, ms);
          timers.current.add(h);
        });
      const patch = (next: { slug?: string; slugFailed: boolean }) =>
        setPhase((p) => (p.kind === "ready" && p.id === id ? { ...p, ...next } : p));
      patch({ slugFailed: false });
      for (const wait of SLUG_RETRY_MS) {
        if (wait > 0) await pause(wait);
        if (lookups.current !== token) return;
        const slug = await findSlug(id);
        if (lookups.current !== token) return;
        if (slug) {
          patch({ slug, slugFailed: false });
          return;
        }
      }
      patch({ slugFailed: true });
    },
    [cancelLookups],
  );

  const follow = useCallback(
    (id: string, prompt: string, at: number) => {
      stop.current?.();
      cancelLookups();
      setCancelling(false);
      setUsedModel(null);
      setPhase({ kind: "run", id, prompt, at, status: "queued" });
      stop.current = watchJob(id, (job: PublicJob) => {
        if (job.status === "ready") {
          store();
          const own = safeSlug(job.slug);
          setPhase({ kind: "ready", id, prompt, slug: own, slugFailed: false });
          toast.success(t("gen.ready"));
          window.dispatchEvent(new CustomEvent("akici:job-ready", { detail: { id } }));
          if (!own) void resolveSlug(id);
          void noteModel(id);
          void refresh();
        } else if (job.status === "failed") {
          store();
          setPhase({ kind: "failed", prompt, code: job.error?.code });
          void refresh();
        } else setPhase((p) => (p.kind === "run" ? { ...p, status: job.status, queuePosition: job.queuePosition } : p));
      });
    },
    [refresh, t, resolveSlug, noteModel, cancelLookups],
  );

  useEffect(() => {
    const r = restore();
    if (r) follow(r.id, r.prompt, r.at);
    return () => {
      cancelLookups();
      stop.current?.();
    };
  }, []);

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text, phase.kind]);

  const submit = async () => {
    const prompt = text.trim();
    if (!prompt || busy || mustPickModel) return;
    if (balance !== null && balance < 1) {
      setNotice(noticeForCode("INSUFFICIENT_CREDITS"));
      return;
    }
    const challenge = turnstile.token();
    if (!challenge) {
      setNotice({ key: "err.TURNSTILE_PENDING", needsSignIn: false });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const body = buildCreateJobBody(prompt, voice, model);
      let json: unknown;
      try {
        json = await createJob(body, { turnstileToken: challenge });
      } catch (e) {
        if (!isApiFailure(e)) throw e;
        if (e.code === "GEMINI_CAPACITY_REACHED" && model) setLock(createModelLock(model, Date.now()));
        setNotice(noticeForError(e));
        void refresh();
        return;
      }
      setLock(null);
      const outcome = interpretCreate(json);
      if (outcome.kind === "hit") {
        stop.current?.();
        store();
        toast.success(t("explainer.cacheHit"));
        void refresh();
        navigate(`/a/${outcome.slug}`);
        return;
      }
      const job = outcome.kind === "job" ? parseJob(outcome.job) : undefined;
      if (outcome.kind !== "job" || !job) {
        setPhase({ kind: "failed", prompt });
        return;
      }
      const at = Date.now();
      if (job.status === "ready") {
        stop.current?.();
        store();

        const own = safeSlug(job.slug);
        setPhase({ kind: "ready", id: job.id, prompt, slug: own, slugFailed: false });
        toast.success(t("gen.ready"));
        window.dispatchEvent(new CustomEvent("akici:job-ready", { detail: { id: job.id } }));
        if (!own) void resolveSlug(job.id);
        void refresh();
        return;
      }
      store({ id: job.id, prompt, at });
      follow(job.id, prompt, at);
      void refresh();
    } catch {
      setPhase({ kind: "failed", prompt });
    } finally {
      turnstile.refresh();
      setBusy(false);
    }
  };

  const cancel = () => {
    if (phase.kind !== "run" || cancelling) return;
    setCancelling(true);

    void cancelJob(phase.id).catch(() => setCancelling(false));
  };

  const reset = () => {
    stop.current?.();
    cancelLookups();
    store();
    setText("");
    setPhase({ kind: "idle" });
  };
  const retry = () => {
    const p = phase.kind === "failed" ? phase.prompt : "";
    stop.current?.();
    setText(p);
    setPhase({ kind: "idle" });
  };

  const spring = reduce ? { duration: 0 } : { type: "spring" as const, stiffness: 260, damping: 30 };
  const btn =
    "inline-flex h-10 items-center rounded-full px-5 text-[14px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-[var(--ember)]";

  return (
    <section
      className="relative flex h-[100svh] min-h-[640px] flex-col items-center px-4"
      style={{ color: "var(--bone)" }}
    >
      <div className="flex w-full flex-1 flex-col items-center" style={{ paddingTop: "calc(42svh - 150px)" }}>
        <h1
          className="mb-10 max-w-[900px] text-center text-[44px] leading-[1.02] tracking-[-0.035em] sm:text-[60px]"
          style={{ fontFamily: "'Instrument Serif', serif", fontWeight: 400 }}
        >
          {t("hero.title")}
        </h1>
        <LayoutGroup>
          <motion.div
            layout
            transition={spring}
            className="glass w-full max-w-[820px] p-5"
            style={{ borderRadius: 28 }}
          >
            {phase.kind === "idle" ? (
              <>
                <textarea
                  ref={ta}
                  data-testid="prompt-input"
                  rows={2}
                  value={text}
                  autoFocus
                  placeholder={t("composer.placeholder")}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                  style={{ outline: "none", boxShadow: "none" }}
                  className="block w-full resize-none bg-transparent px-1 text-[18px] leading-relaxed outline-none placeholder:opacity-40"
                />
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <kbd className="font-mono text-[11px] opacity-50">{t("composer.hint")}</kbd>
                  <div className="flex flex-wrap items-center gap-2">
                    {llm && llm.models.length > 1 && (
                      <ModelSelect
                        llm={llm}
                        showCappedNote={notice?.key !== "err.GEMINI_CAPACITY_REACHED"}
                        value={model ?? ""}
                        onChange={(id) => {
                          setModelPref(id);
                          saveModel(id);
                          setLock(null);
                          setNotice((n) => (n?.key === "err.GEMINI_CAPACITY_REACHED" ? null : n));
                        }}
                      />
                    )}
                    <VoiceSelect
                      value={voice}
                      onChange={(id) => {
                        setVoice(id);
                        saveVoice(id);
                      }}
                    />
                    <button
                      type="button"
                      data-testid="submit-button"
                      aria-label={t("composer.send")}
                      aria-describedby={mustPickModel ? "model-required-note" : undefined}
                      disabled={!text.trim() || busy || mustPickModel}
                      onClick={() => void submit()}
                      className="inline-flex h-10 w-10 items-center justify-center rounded-full outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-white disabled:cursor-not-allowed disabled:opacity-35"
                      style={{ background: "var(--ember)", color: "var(--ink-0)" }}
                    >
                      <ArrowUp size={18} weight="bold" aria-hidden />
                    </button>
                  </div>
                </div>
                {mustPickModel && (
                  <p
                    id="model-required-note"
                    data-testid="model-required"
                    className="mt-2 text-right text-[12px] opacity-70"
                  >
                    {t("model.required")}
                  </p>
                )}
                <div ref={turnstile.containerRef} data-testid="turnstile" className="mt-3 empty:hidden" />
                {notice && (
                  <div
                    role="alert"
                    data-testid="composer-notice"
                    className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-[14px]"
                    style={{ border: "1px solid var(--hairline-strong, rgba(255,255,255,0.14))" }}
                  >
                    <span>{t(notice.key, notice.vars)}</span>
                    {notice.needsSignIn && (
                      <button
                        type="button"
                        data-testid="notice-sign-in"
                        onClick={() => auth.signIn()}
                        className="underline"
                      >
                        {t("auth.signIn")}
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : phase.kind === "run" ? (
              <ProgressPanel
                topic={phase.prompt}
                status={phase.status}
                queuePosition={phase.queuePosition}
                startedAt={phase.at}
                running
                onCancel={cancel}
                cancelling={cancelling}
              />
            ) : phase.kind === "ready" ? (
              <div className="flex flex-col gap-6">
                <p
                  className="text-[34px] leading-[1.1] tracking-[-0.02em]"
                  style={{ fontFamily: "'Instrument Serif', serif" }}
                >
                  {phase.prompt}
                </p>
                <p className="font-mono text-[12px] opacity-70">{t("gen.ready")}</p>
                {usedModel && (
                  <p data-testid="model-used-note" className="text-[12px] opacity-70">
                    {t("model.usedFallback", { model: usedModel })}
                  </p>
                )}
                <div className="flex gap-3">
                  <PlayLink
                    slug={phase.slug}
                    failed={phase.slugFailed}
                    onRetry={() => void resolveSlug(phase.id)}
                    t={t}
                    className={btn}
                    style={{ background: "var(--ember)", color: "var(--ink-0)" }}
                  />
                  <button
                    type="button"
                    onClick={reset}
                    className={btn}
                    style={{ border: "1px solid var(--hairline-strong, rgba(255,255,255,0.18))" }}
                  >
                    {t("gen.new")}
                  </button>
                </div>
              </div>
            ) : phase.code === "cancelled" ? (
              <div className="flex flex-col gap-5">
                <p role="status" data-testid="job-cancelled" className="text-[16px]">
                  {t("gen.cancelled")}
                </p>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={reset}
                    className={btn}
                    style={{ background: "var(--ember)", color: "var(--ink-0)" }}
                  >
                    {t("gen.new")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-5">
                <p role="alert" data-testid="job-error" className="text-[16px]">
                  {t(failedJobKey(phase.code))}
                </p>
                <div className="flex gap-3">
                  <button
                    type="button"
                    data-testid="retry-button"
                    onClick={retry}
                    className={btn}
                    style={{ background: "var(--ember)", color: "var(--ink-0)" }}
                  >
                    {t("gen.retry")}
                  </button>
                  <button
                    type="button"
                    onClick={reset}
                    className={btn}
                    style={{ border: "1px solid var(--hairline-strong, rgba(255,255,255,0.18))" }}
                  >
                    {t("gen.new")}
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </LayoutGroup>
      </div>
      <button
        type="button"
        onClick={() => document.getElementById("library")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth" })}
        className="mb-6 flex flex-col items-center gap-1 font-mono text-[12px] opacity-60 outline-none transition-opacity hover:opacity-100 focus-visible:opacity-100"
      >
        {t("library.cue", { n: count })}
        <motion.span
          aria-hidden
          animate={reduce ? undefined : { y: [0, 4, 0] }}
          transition={{ duration: 2, repeat: Infinity, ease: "easeInOut" }}
        >
          <CaretDown size={14} />
        </motion.span>
      </button>
    </section>
  );
}
