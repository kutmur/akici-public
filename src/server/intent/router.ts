import { DEFAULT_NARRATION_MODE, type IntentInfo } from "../../core/narration-mode";
import type { Clock, Logger } from "../../core/ports";
import type { IntentDecider } from "../adapters/evren/decision";

export interface IntentRouter {
  decide(prompt: string, signal?: AbortSignal): Promise<IntentInfo>;
}

export interface IntentRouterOptions {
  decider: IntentDecider;
  timeoutMs: number;
  minConfidence: number;
  logger: Logger;
  clock: Pick<Clock, "now">;
}

const fallbackInfo = (model: string, ms: number, fallback: NonNullable<IntentInfo["fallback"]>): IntentInfo => ({
  mode: DEFAULT_NARRATION_MODE,
  prob: 0,
  model,
  ms,
  costCr: 0,
  fallback,
});

export function createIntentRouter(o: IntentRouterOptions): IntentRouter {
  return {
    async decide(prompt, signal) {
      const started = o.clock.now();
      const model = o.decider.model;
      if (signal?.aborted) return fallbackInfo(model, 0, "error");
      const guard = new AbortController();
      const onCaller = () => guard.abort();
      signal?.addEventListener("abort", onCaller, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        guard.abort();
      }, o.timeoutMs);
      timer.unref?.();
      let info: IntentInfo;
      try {
        const d = await Promise.race([
          o.decider.decide(prompt, guard.signal),
          new Promise<never>((_, reject) => {
            guard.signal.addEventListener("abort", () => reject(new Error("intent timeout")), { once: true });
          }),
        ]);
        const ms = o.clock.now() - started;
        info =
          d.prob < o.minConfidence
            ? { ...fallbackInfo(model, ms, "low_confidence"), prob: d.prob, costCr: d.costCr }
            : { mode: d.mode, prob: d.prob, model, ms, costCr: d.costCr };
      } catch (e) {
        const ms = o.clock.now() - started;
        info = fallbackInfo(model, ms, timedOut ? "timeout" : "error");
        if (signal?.aborted) o.logger.warn("intent.cost_unknown", { ms });
        o.logger.warn("intent.failed", {
          reason: info.fallback,
          error: e instanceof Error ? e.message.slice(0, 200) : "unknown",
        });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onCaller);
      }
      o.logger.info("intent.decided", {
        mode: info.mode,
        prob: info.prob,
        model: info.model,
        ms: info.ms,
        ...(info.fallback ? { fallback: info.fallback } : {}),
      });
      return info;
    },
  };
}

export function createOffIntentRouter(): IntentRouter {
  return {
    async decide() {
      return fallbackInfo("off", 0, "off");
    },
  };
}
