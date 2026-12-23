import { NARRATION_MODES, isNarrationMode, type NarrationMode } from "../../../core/narration-mode";
import type { Clock, Logger } from "../../../core/ports";
import type { PermitSource } from "../../../core/priority-limiter";
import type { LlmConfig } from "../../config";
import { redact } from "../../redact";
import { fetchWithCapacityRetry } from "./capacity-retry";
import { bufferedResponse } from "./buffered-response";

export interface IntentDecision {
  mode: NarrationMode;
  prob: number;
  costCr: number;
  probabilities: Partial<Record<NarrationMode, number>>;
}

export interface IntentDecider {
  readonly model: string;
  decide(prompt: string, signal?: AbortSignal): Promise<IntentDecision>;
}

export interface EvrenDecisionDeps {
  config: Pick<LlmConfig, "apiKey" | "baseUrl">;
  model: string;
  timeoutMs: number;
  fetch?: typeof fetch;
  logger: Logger;
  clock?: Clock;
  random?: () => number;
  permits?: PermitSource;
}

export const MODE_CRITERIA: Record<NarrationMode, string> = {
  educational: "Konuyu adim adim ogretir, kavramlari aciklar, ornek ve benzetme kullanir",
  concise: "Dogrudan cevaba gider, kisa ve oz, gereksiz laf yok",
  deep_dive: "Teknik, akademik ve ayrintili; mekanizmalar, ince noktalar ve nuanslar",
  practical: "Teoriden cok uygulama; adimlar, somut ornekler ve gercek kullanim senaryolari",
  socratic: "Cevabi dogrudan vermek yerine sorular ve ipuclariyla dusundurur",
  critical: "Iddialari sorgular, varsayimlari inceler, karsi argumanlari ve zayif noktalari gosterir",
  storytelling: "Konuyu bir hikaye, olay ortusu veya gercek hayat senaryosu uzerinden anlatir",
  decisive: "Belirsiz secenekleri degerlendirir, net ve gerekceli bir karara varir",
  casual: "Espri, gunluk dil ve eglenceli benzetmelerle anlatir",
  executive: "Yonetici ozeti gibi: temel bulgular, sonuclar ve onemli noktalar",
  debate: "Bir tezi savunur, karsi argumanlari ele alir, ikna edici argumanlar kurar",
};

const INSTRUCTIONS =
  "Kullanici bir konuyu anlatan sesli bir sunum istiyor. Istegin dilinden, uslubundan ve verdigi ipuclarindan hangi anlatim tarzini istedigini sec. Belirgin bir ipucu yoksa konuyu ogreten tarzi sec.";

const RESPONSE_CAP = 100_000;

function rec(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

export function buildDecisionBody(model: string, prompt: string): Record<string, unknown> {
  return {
    model,
    lang: "tr",
    state: prompt,
    questions: {
      mode: { type: "choice", instructions: INSTRUCTIONS, criteria: MODE_CRITERIA },
    },
  };
}

export function parseDecision(body: unknown): IntentDecision {
  const answers = rec(rec(body)?.answers);
  const answer = rec(answers?.mode);
  const choice = answer?.choice;
  if (!isNarrationMode(choice)) throw new Error("decision response has no valid mode choice");
  const probs: Partial<Record<NarrationMode, number>> = {};
  const raw = rec(answer?.probabilities);
  for (const m of NARRATION_MODES) {
    const v = raw?.[m];
    if (typeof v === "number" && Number.isFinite(v)) probs[m] = v;
  }
  const prob = probs[choice];
  if (prob === undefined) throw new Error("decision response has no probability for the chosen mode");
  const charged = rec(rec(rec(body)?.usage)?.evren)?.credits_charged_cr;
  const costCr = typeof charged === "string" || typeof charged === "number" ? Number(charged) : 0;
  return { mode: choice, prob, probabilities: probs, costCr: Number.isFinite(costCr) ? costCr : 0 };
}

export function createEvrenDecider(deps: EvrenDecisionDeps): IntentDecider {
  const doFetch = deps.fetch ?? fetch;
  const url = `${deps.config.baseUrl.replace(/\/$/, "")}/systemone`;
  return {
    model: deps.model,
    async decide(prompt, signal) {
      const body = JSON.stringify(buildDecisionBody(deps.model, prompt));
      const overall = AbortSignal.timeout(deps.timeoutMs);
      const deadline = signal ? AbortSignal.any([signal, overall]) : overall;
      const res = await fetchWithCapacityRetry(
        async () => {
          const timeout = AbortSignal.timeout(deps.timeoutMs);
          const combined = AbortSignal.any([deadline, timeout]);
          return bufferedResponse(
            await doFetch(url, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${deps.config.apiKey}`,
                "Content-Type": "application/json",
                Accept: "application/json",
              },
              body,
              signal: combined,
            }),
          );
        },
        {
          endpoint: "decision",
          logger: deps.logger,
          clock: deps.clock,
          random: deps.random,
          signal: deadline,
          maxTotalWaitMs: Math.floor(deps.timeoutMs / 2),
          permits: deps.permits,
        },
      );
      const text = (await res.text()).slice(0, RESPONSE_CAP);
      if (!res.ok) throw new Error(`decision request failed with status ${res.status}: ${redact(text).slice(0, 200)}`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error("decision response is not JSON");
      }
      return parseDecision(parsed);
    },
  };
}
