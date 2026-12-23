import { parseModelCard, type ModelCard } from "./capabilities";

export interface EvrenTarget {
  baseUrl: string;
  apiKey: string;
  fetch?: typeof fetch;

  timeoutMs?: number;
}

export interface EvrenGetResult {
  status: number;

  ok: boolean;

  body: unknown;
  error?: string;
}

function record(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

export async function evrenGet(target: EvrenTarget, path: string): Promise<EvrenGetResult> {
  const doFetch = target.fetch ?? fetch;
  try {
    const res = await doFetch(target.baseUrl.replace(/\/$/, "") + path, {
      method: "GET",
      headers: { Authorization: `Bearer ${target.apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(target.timeoutMs ?? 15_000),
    });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {}
    return { status: res.status, ok: res.status >= 200 && res.status < 300, body };
  } catch (e) {
    return { status: 0, ok: false, body: undefined, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface TermsStatusResult extends EvrenGetResult {
  accepted?: boolean;
  currentVersion?: number;
}

export async function getTermsStatus(target: EvrenTarget): Promise<TermsStatusResult> {
  const r = await evrenGet(target, "/terms/status");
  const b = record(r.body);
  return {
    ...r,
    accepted: typeof b?.accepted === "boolean" ? b.accepted : undefined,
    currentVersion: typeof b?.current_version === "number" ? b.current_version : undefined,
  };
}

export interface QuotaResult extends EvrenGetResult {
  level?: string;
  usageRatio?: number;
  dailyRemainingTokens?: number;
}

export async function getQuota(target: EvrenTarget, model: string): Promise<QuotaResult> {
  const r = await evrenGet(target, `/quota?model=${encodeURIComponent(model)}`);
  const b = record(r.body);
  return {
    ...r,
    level: typeof b?.level === "string" ? b.level : undefined,
    usageRatio: typeof b?.usage_ratio === "number" ? b.usage_ratio : undefined,
    dailyRemainingTokens: typeof b?.daily_remaining_tokens === "number" ? b.daily_remaining_tokens : undefined,
  };
}

export interface ModelCardResult extends EvrenGetResult {
  card?: ModelCard;

  task?: string;

  exists: boolean;
}

export async function getModelCard(target: EvrenTarget, model: string): Promise<ModelCardResult> {
  const r = await evrenGet(target, `/models/${encodeURIComponent(model)}`);
  const b = record(r.body);
  return {
    ...r,
    exists: r.status === 200,
    card: r.status === 200 ? parseModelCard(r.body) : undefined,
    task: typeof b?.task === "string" ? b.task : undefined,
  };
}

export interface ModelListResult extends EvrenGetResult {
  ids: string[];
}

export async function listModels(target: EvrenTarget): Promise<ModelListResult> {
  const r = await evrenGet(target, "/models");
  const b = record(r.body);
  const data = Array.isArray(r.body) ? r.body : Array.isArray(b?.data) ? b.data : [];
  const ids: string[] = [];
  for (const item of data) {
    const id = record(item)?.id;
    if (typeof id === "string") ids.push(id);
  }
  return { ...r, ids };
}
