import { motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import { useI18n } from "../../state/prefs";
import type { MessageKey } from "../../i18n";
import { STAGES, formatElapsed, stageOf, type Stage } from "./stages";

export function useElapsed(startedAt: number, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [running]);
  return now - startedAt;
}

export function ProgressPanel({
  topic,
  status,
  queuePosition,
  startedAt,
  running,
  onCancel,
  cancelling = false,
}: {
  topic: string;
  status: string;
  queuePosition?: number;
  startedAt: number;
  running: boolean;
  onCancel?: () => void;
  cancelling?: boolean;
}) {
  const { t } = useI18n();
  const reduce = useReducedMotion();
  const stage: Stage = stageOf(status);
  const elapsed = useElapsed(startedAt, running);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 6000);
    return () => clearInterval(id);
  }, []);

  const upto = STAGES.indexOf(stage);
  const msgStage = STAGES[tick % (upto + 1)] ?? stage;
  const msgKey = `gen.msg.${tick % 3 === 0 ? stage : msgStage}` as MessageKey;
  return (
    <div className="flex flex-col gap-6" aria-live="polite" data-testid="progress-status" data-status={status}>
      <p
        className="font-display text-[34px] leading-[1.1] tracking-[-0.02em]"
        style={{ fontFamily: "'Instrument Serif', serif" }}
      >
        {topic}
      </p>
      <div className="flex items-center justify-between font-mono text-[12px] opacity-80">
        <span>
          {t("gen.elapsed")} {formatElapsed(elapsed)}
        </span>
        <ol className="flex gap-4 uppercase tracking-[0.12em]">
          {STAGES.map((s) => (
            <li key={s} style={{ color: s === stage ? "var(--ember)" : undefined, opacity: s === stage ? 1 : 0.4 }}>
              {t(`gen.stage.${s}` as MessageKey)}
            </li>
          ))}
        </ol>
      </div>
      <div
        className="relative h-px w-full overflow-hidden"
        style={{ background: "var(--hairline-strong, rgba(255,255,255,0.14))" }}
      >
        <motion.div
          className="absolute inset-y-0 w-1/3"
          style={{ background: "var(--ember)" }}
          initial={{ left: "-33%" }}
          animate={reduce ? { left: "33%" } : { left: ["-33%", "100%"] }}
          transition={reduce ? { duration: 0 } : { duration: 2.8, ease: "easeInOut", repeat: Infinity }}
        />
      </div>
      {status === "queued" && queuePosition !== undefined ? (
        <p data-testid="queue-position" className="font-mono text-[12px] opacity-60">
          {t("gen.queue", { n: queuePosition })}
        </p>
      ) : (
        <p className="font-mono text-[12px] opacity-60">{t(msgKey)}</p>
      )}
      {onCancel && (
        <div>
          <button
            type="button"
            data-testid="cancel-button"
            disabled={cancelling}
            onClick={onCancel}
            className="inline-flex h-9 items-center rounded-full px-4 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ember)] disabled:cursor-not-allowed disabled:opacity-50"
            style={{ border: "1px solid var(--hairline-strong, rgba(255,255,255,0.18))" }}
          >
            {cancelling ? t("gen.cancelling") : t("gen.cancel")}
          </button>
        </div>
      )}
    </div>
  );
}
