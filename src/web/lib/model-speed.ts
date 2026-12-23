import type { LlmModelOption } from "../../shared/contracts";
import type { MessageKey } from "../i18n/tr";

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

export function speedHint(m: Pick<LlmModelOption, "speed" | "etaSeconds">, t: Translate): string | undefined {
  if (!m.speed || !m.etaSeconds) return undefined;
  const [lo, hi] = m.etaSeconds;
  let eta: string;
  if (hi < 60) {
    eta = t("model.eta.sec", { n: hi });
  } else {
    const a = Math.round(lo / 60);
    const b = Math.round(hi / 60);
    eta = a === b ? t("model.eta.min", { n: a }) : t("model.eta.minRange", { lo: a, hi: b });
  }
  return t(`model.speed.${m.speed}`, { eta });
}
