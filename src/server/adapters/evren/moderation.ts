import type { Clock, LogFields, Logger } from "../../../core/ports";
import type { ModerationResult, Moderator } from "../../../core/ports/abuse";
import { isPermitWaitTimeout, type PermitSource } from "../../../core/priority-limiter";
import type { LlmConfig } from "../../config";
import { redact } from "../../redact";
import { fetchWithCapacityRetry } from "./capacity-retry";
import { bufferedResponse } from "./buffered-response";

export interface EvrenModeratorDeps {
  config: Pick<LlmConfig, "apiKey" | "baseUrl">;
  model: string;
  timeoutMs: number;
  fetch?: typeof fetch;
  logger: Logger;
  clock?: Clock;
  random?: () => number;
  permits?: PermitSource;
}

export type GuardSafety = "safe" | "unsafe" | "controversial";

export interface ModerationVerdict {
  result: ModerationResult;
  safety?: GuardSafety;
  guardCategories: string[];
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function trueKeys(v: unknown): string[] {
  const r = rec(v);
  return r
    ? Object.entries(r)
        .filter(([, x]) => x === true)
        .map(([k]) => k)
    : [];
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
}

const GUARD_TO_OPENAI: Record<string, string> = {
  violent: "violence",
  "non-violent illegal acts": "illicit",
  "sexual content or sexual acts": "sexual",
  "suicide & self-harm": "self-harm",
};

function mapGuardCategories(cats: string[]): string[] {
  return [...new Set(cats.map((c) => GUARD_TO_OPENAI[c.trim().toLowerCase()] ?? c.trim()))];
}

function safetyOf(v: unknown): GuardSafety | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim().toLowerCase();
  return s === "safe" || s === "unsafe" || s === "controversial" ? s : undefined;
}

const VERDICT_FIELDS = ["verdict", "label", "safety", "result", "output", "text", "content"];

function textVerdict(r: Record<string, unknown>): ModerationVerdict | undefined {
  for (const f of VERDICT_FIELDS) {
    const v = r[f];
    if (typeof v !== "string") continue;
    const s = v.toLowerCase();
    const m = /categories?\s*:\s*([^\n]+)/i.exec(v);
    const listed = (m?.[1] ?? "")
      .split(/[,;]/)
      .map((c) => c.trim())
      .filter((c) => c !== "" && c.toLowerCase() !== "none");
    if (/\bunsafe\b/.test(s)) {
      const categories = listed.length ? listed : trueKeys(r.categories);
      return { result: { status: "flagged", categories }, safety: "unsafe", guardCategories: listed };
    }
    if (/\bcontroversial\b/.test(s)) {
      return { result: { status: "passed", controversial: true }, safety: "controversial", guardCategories: listed };
    }
    if (/\bsafe\b/.test(s)) return { result: { status: "passed" }, safety: "safe", guardCategories: [] };
  }
  return undefined;
}

export function interpretModeration(body: unknown): ModerationVerdict | undefined {
  const root = rec(body);
  if (!root) return undefined;
  const first = Array.isArray(root.results) ? rec(root.results[0]) : undefined;
  const choice = Array.isArray(root.choices) ? rec(root.choices[0]) : undefined;
  for (const r of [first, root]) {
    if (!r) continue;
    const evren = rec(r.evren);
    const safety = safetyOf(evren?.safety);
    const guardCategories = strings(evren?.guard_categories);
    if (typeof r.flagged === "boolean") {
      if (!r.flagged && safety !== "unsafe") {
        const result: ModerationResult =
          safety === "controversial" ? { status: "passed", controversial: true } : { status: "passed" };
        return { result, safety, guardCategories };
      }
      const categories = trueKeys(r.categories);
      return {
        result: { status: "flagged", categories: categories.length ? categories : mapGuardCategories(guardCategories) },
        safety,
        guardCategories,
      };
    }
    if (safety === "unsafe") {
      const categories = trueKeys(r.categories);
      return {
        result: { status: "flagged", categories: categories.length ? categories : mapGuardCategories(guardCategories) },
        safety,
        guardCategories,
      };
    }
    if (safety) {
      const result: ModerationResult =
        safety === "controversial" ? { status: "passed", controversial: true } : { status: "passed" };
      return { result, safety, guardCategories };
    }
    const t = textVerdict(r);
    if (t) return t;
  }
  const message = rec(choice?.message);
  return message ? textVerdict(message) : undefined;
}

export function parseModeration(body: unknown): ModerationResult | undefined {
  return interpretModeration(body)?.result;
}

const MAX_ERROR_MESSAGE = 200;

function safeMessage(msg: string, apiKey: string): string {
  const masked = apiKey ? msg.split(apiKey).join("[redacted]") : msg;
  const clean = redact(masked).replace(/\s+/g, " ").trim();
  return clean.length > MAX_ERROR_MESSAGE ? `${clean.slice(0, MAX_ERROR_MESSAGE - 3)}...` : clean;
}

async function errorFields(res: Response, apiKey: string): Promise<LogFields> {
  const body = rec(await res.json().catch(() => undefined));
  const err = rec(body?.error);
  const rawMsg = typeof err?.message === "string" ? err.message : typeof body?.error === "string" ? body.error : "";
  const fields: LogFields = { status: res.status };
  if (typeof err?.code === "string" || typeof err?.code === "number") fields.code = String(err.code);
  if (rawMsg) fields.message = safeMessage(rawMsg, apiKey);
  const requestId = res.headers.get("x-request-id");
  if (requestId) fields.requestId = requestId.slice(0, 100);
  return fields;
}

function baseUrlOf(config: Pick<LlmConfig, "baseUrl">): string {
  return config.baseUrl.replace(/\/+$/, "");
}

function isTimeout(err: unknown): boolean {
  return err instanceof Error && err.name === "TimeoutError";
}

export function createEvrenModerator(deps: EvrenModeratorDeps): Moderator {
  const doFetch = deps.fetch ?? fetch;
  const url = `${baseUrlOf(deps.config)}/moderations`;
  const MAX_ATTEMPTS = 2;
  return {
    async check(text, signal) {
      const overall = AbortSignal.timeout(deps.timeoutMs * MAX_ATTEMPTS);
      const deadline = signal ? AbortSignal.any([signal, overall]) : overall;
      for (let attempt = 1; ; attempt++) {
        const attemptTimeout = AbortSignal.timeout(deps.timeoutMs);
        const attemptSignal = AbortSignal.any([deadline, attemptTimeout]);
        let fetching = false;
        try {
          const res = await fetchWithCapacityRetry(
            async () => {
              const timeout = AbortSignal.timeout(deps.timeoutMs);
              return bufferedResponse(
                await doFetch(url, {
                  method: "POST",
                  headers: { "Content-Type": "application/json", Authorization: `Bearer ${deps.config.apiKey}` },
                  body: JSON.stringify({ model: deps.model, input: text }),
                  signal: AbortSignal.any([attemptSignal, timeout]),
                }),
              );
            },
            {
              endpoint: "moderation",
              logger: deps.logger,
              clock: deps.clock,
              random: deps.random,
              signal: attemptSignal,
              maxTotalWaitMs: Math.floor(deps.timeoutMs / 2),
              permits: deps.permits,
              onPermitWait: () => {
                fetching = false;
              },
              onStart: () => {
                fetching = true;
              },
            },
          );
          if (!res.ok) {
            deps.logger.warn("moderation.unavailable", await errorFields(res, deps.config.apiKey));
            return { status: "unavailable" };
          }
          const verdict = interpretModeration(await res.json().catch(() => undefined));
          if (!verdict) {
            deps.logger.warn("moderation.unparseable", { status: res.status });
            return { status: "unavailable" };
          }
          if (verdict.safety === "controversial" && verdict.result.status === "passed") {
            deps.logger.warn("moderation.controversial", { categories: verdict.guardCategories.join(",") });
          }
          return verdict.result;
        } catch (err) {
          if (isPermitWaitTimeout(err)) {
            deps.logger.warn("moderation.busy", { waitedMs: err.waitedMs });
            return { status: "unavailable", reason: "busy" };
          }
          if (isTimeout(err) && !fetching && !signal?.aborted) {
            deps.logger.warn("moderation.busy", { reason: "deadline" });
            return { status: "unavailable", reason: "busy" };
          }
          if (isTimeout(err) && !deadline.aborted && attempt < MAX_ATTEMPTS) {
            deps.logger.warn("moderation.retry", { attempt, timeoutMs: deps.timeoutMs });
            continue;
          }
          deps.logger.warn("moderation.unavailable", { reason: err instanceof Error ? err.name : "error" });
          return { status: "unavailable" };
        }
      }
    },
  };
}

export interface CheckModerationModelDeps {
  config: Pick<LlmConfig, "apiKey" | "baseUrl">;
  model: string;
  fetch?: typeof fetch;
  logger: Logger;
  timeoutMs?: number;
}

function modelEntries(body: unknown): unknown[] | undefined {
  const root = rec(body);
  const list: unknown = Array.isArray(body) ? body : Array.isArray(root?.data) ? root.data : root?.models;
  return Array.isArray(list) ? list : undefined;
}

const entryId = (m: unknown): string | undefined => (typeof m === "string" ? m : strings([rec(m)?.id])[0]);

export async function checkModerationModel(deps: CheckModerationModelDeps): Promise<"ok" | "missing" | "unreachable"> {
  try {
    const doFetch = deps.fetch ?? fetch;
    const res = await doFetch(`${baseUrlOf(deps.config)}/models`, {
      method: "GET",
      headers: { Authorization: `Bearer ${deps.config.apiKey}` },
      signal: AbortSignal.timeout(deps.timeoutMs ?? 5000),
    });
    if (!res.ok) {
      deps.logger.warn("moderation.models_unreachable", await errorFields(res, deps.config.apiKey));
      return "unreachable";
    }
    const entries = modelEntries(await res.json().catch(() => undefined));
    if (!entries) {
      deps.logger.warn("moderation.models_unreachable", { status: res.status, reason: "unparseable" });
      return "unreachable";
    }
    if (entries.some((m) => entryId(m) === deps.model)) return "ok";
    const guards = entries
      .filter((m) => rec(m)?.task === "guard" || rec(m)?.task === "moderation")
      .map(entryId)
      .filter((id): id is string => id !== undefined);
    deps.logger.warn("moderation.model_missing", { model: deps.model, available: guards.join(",") });
    return "missing";
  } catch (err) {
    deps.logger.warn("moderation.models_unreachable", { reason: err instanceof Error ? err.name : "error" });
    return "unreachable";
  }
}
