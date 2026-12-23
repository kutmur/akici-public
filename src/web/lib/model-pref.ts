import { nextIstanbulMidnight } from "../../core/day";
import type { LlmModelsInfo } from "../../shared/contracts";

export const MODEL_KEY = "akici.model";

type ModelStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): ModelStorage | undefined {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}

export function loadModel(storage: ModelStorage | undefined = defaultStorage()): string | null {
  try {
    const v = storage?.getItem(MODEL_KEY);
    return v ? v : null;
  } catch {
    return null;
  }
}

export function saveModel(id: string, storage: ModelStorage | undefined = defaultStorage()): void {
  try {
    storage?.setItem(MODEL_KEY, id);
  } catch {}
}

export function resolveModel(stored: string | null, llm: LlmModelsInfo | undefined): string | undefined {
  if (!llm || llm.models.length === 0) return undefined;
  const hit = llm.models.find((m) => m.id === stored);
  if (hit) return hit.available ? hit.id : undefined;
  if (llm.models.some((m) => m.provider === "gemini" && !m.available)) return undefined;
  return llm.defaultModel ?? undefined;
}

export function needsModelChoice(llm: LlmModelsInfo | undefined, model: string | undefined): boolean {
  return llm !== undefined && llm.models.length > 0 && model === undefined;
}

export function lockModel(llm: LlmModelsInfo, id: string): LlmModelsInfo {
  const target = llm.models.find((m) => m.id === id);
  if (!target?.available) return llm;
  const models = llm.models.map((m) => (m.id === id ? { ...m, available: false } : m));
  const first = models.find((m) => m.available);
  return {
    models,
    defaultModel: first?.id ?? null,
    geminiAvailable: target.provider === "gemini" ? false : llm.geminiAvailable,
  };
}

export interface ModelLock {
  id: string;
  until: number;
}

export function createModelLock(id: string, now: number): ModelLock {
  return { id, until: nextIstanbulMidnight(new Date(now)).getTime() };
}

export function applyModelLock(
  llm: LlmModelsInfo | undefined,
  lock: ModelLock | null,
  now: number,
): LlmModelsInfo | undefined {
  return llm && lock && now < lock.until ? lockModel(llm, lock.id) : llm;
}
