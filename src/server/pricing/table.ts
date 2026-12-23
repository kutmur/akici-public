import { readFileSync } from "node:fs";
import { z } from "zod";
import { istanbulDay } from "../../core/day";
import type { LlmProviderId, LlmUsage, Logger, PricingTable, TtsProviderId } from "../../core/ports";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const currency = z.enum(["USD", "CR"]);

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const peakSchema = z.object({
  multiplier: z.number().positive(),
  timezone: z.literal("Europe/Istanbul"),

  days: z.array(z.number().int().min(1).max(7)),
  start: hhmm,
  end: hhmm,
  exceptDays: z.array(day).optional(),
});
export type PeakWindow = z.infer<typeof peakSchema>;

const llmEntry = z.object({
  provider: z.enum(["gemini", "evren", "fake"]),
  model: z.string().min(1),
  currency,
  inputPer1M: z.number().nonnegative(),
  outputPer1M: z.number().nonnegative(),
  cachedInputPer1M: z.number().nonnegative().optional(),
  effectiveFrom: day,
  peak: peakSchema.optional(),
});
const ttsEntry = z.object({
  provider: z.enum(["evren", "azure", "fake"]),
  model: z.string().min(1),
  currency,
  perMinute: z.number().nonnegative(),
  effectiveFrom: day,
  peak: peakSchema.optional(),
});
export const pricingFileSchema = z.object({ llm: z.array(llmEntry), tts: z.array(ttsEntry) });
export type PricingFile = z.infer<typeof pricingFileSchema>;

type Cost = { usd: number; cr: number };
const ZERO: Cost = { usd: 0, cr: 0 };

function toCost(currencyCode: "USD" | "CR", amount: number): Cost {
  return currencyCode === "USD" ? { usd: amount, cr: 0 } : { usd: 0, cr: amount };
}

const ISO_DAY: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = zoneFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    zoneFormatters.set(timeZone, f);
  }
  return f;
}

export function isPeak(at: Date, peak: PeakWindow): boolean {
  if (peak.exceptDays?.includes(istanbulDay(at))) return false;
  const parts = zoneFormatter(peak.timezone).formatToParts(at);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  const weekday = ISO_DAY[get("weekday")];
  if (weekday === undefined || !peak.days.includes(weekday)) return false;
  const now = `${get("hour")}:${get("minute")}`;
  return now >= peak.start && now < peak.end;
}

function peakFactor(e: { peak?: PeakWindow }, at: Date): number {
  return e.peak && isPeak(at, e.peak) ? e.peak.multiplier : 1;
}

function pick<T extends { provider: string; model: string; effectiveFrom: string }>(
  entries: T[],
  provider: string,
  model: string,
  at: Date,
): T | undefined {
  const today = istanbulDay(at);
  let best: T | undefined;
  for (const e of entries) {
    if (e.provider !== provider || e.model !== model || e.effectiveFrom > today) continue;
    if (!best || e.effectiveFrom > best.effectiveFrom) best = e;
  }
  return best;
}

export function createPricingTable(file: PricingFile, logger?: Logger): PricingTable {
  const warned = new Set<string>();
  const warnOnce = (kind: string, provider: string, model: string): void => {
    const key = `${kind}:${provider}:${model}`;
    if (warned.has(key)) return;
    warned.add(key);
    logger?.warn("pricing.unknown_model", { kind, provider, model });
  };
  return {
    hasLlmPrice: (provider, model) => file.llm.some((e) => e.provider === provider && e.model === model),
    hasTtsPrice: (provider, model) => file.tts.some((e) => e.provider === provider && e.model === model),
    llmCost(provider: LlmProviderId, model: string, usage: LlmUsage, at: Date): Cost {
      const e = pick(file.llm, provider, model, at);
      if (!e) {
        warnOnce("llm", provider, model);
        return ZERO;
      }
      const cached = usage.cachedInputTokens ?? 0;
      const fresh = Math.max(0, usage.inputTokens - cached);
      const input = fresh * e.inputPer1M + cached * (e.cachedInputPer1M ?? e.inputPer1M);
      const output = (usage.outputTokens + (usage.thoughtTokens ?? 0)) * e.outputPer1M;
      return toCost(e.currency, ((input + output) / 1e6) * peakFactor(e, at));
    },
    ttsCost(provider: TtsProviderId, model: string, seconds: number, at: Date, quotaWeight?: number): Cost {
      const e = pick(file.tts, provider, model, at);
      if (!e) {
        warnOnce("tts", provider, model);
        return ZERO;
      }
      return toCost(e.currency, (seconds / 60) * e.perMinute * (quotaWeight ?? peakFactor(e, at)));
    },
  };
}

export function loadPricingTable(filePath: string, logger?: Logger): PricingTable {
  const raw: unknown = JSON.parse(readFileSync(filePath, "utf8"));
  return createPricingTable(pricingFileSchema.parse(raw), logger);
}
