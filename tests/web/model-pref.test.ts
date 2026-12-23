import { describe, expect, it } from "vitest";
import type { LlmModelsInfo } from "../../src/shared/contracts";
import {
  applyModelLock,
  createModelLock,
  loadModel,
  lockModel,
  needsModelChoice,
  resolveModel,
  saveModel,
} from "../../src/web/lib/model-pref";

const info = (geminiAvailable: boolean): LlmModelsInfo => ({
  geminiAvailable,
  defaultModel: geminiAvailable ? "g" : "d",
  models: [
    { id: "g", provider: "gemini", label: "G", lab: "Google", logo: "gemini-color", available: geminiAvailable },
    { id: "d", provider: "evren", label: "D", lab: "Alibaba Qwen", logo: "qwen-color", available: true },
  ],
});

describe("model preference", () => {
  it("round-trips through storage", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    expect(loadModel(storage)).toBeNull();
    saveModel("d", storage);
    expect(loadModel(storage)).toBe("d");
  });
  it("uses the default when nothing is stored", () => {
    expect(resolveModel(null, info(true))).toBe("g");
  });
  it("honors a stored available choice", () => {
    expect(resolveModel("d", info(true))).toBe("d");
  });
  it("clears the selection instead of picking EVREN when the stored Gemini is capped", () => {
    expect(resolveModel("g", info(false))).toBeUndefined();
    expect(needsModelChoice(info(false), resolveModel("g", info(false)))).toBe(true);
  });
  it("clears the selection when Gemini is the default and capped, without auto-selecting EVREN", () => {
    expect(resolveModel(null, info(false))).toBeUndefined();
    expect(resolveModel("gone", info(false))).toBeUndefined();
  });
  it("keeps an explicit EVREN pick while Gemini is capped", () => {
    expect(resolveModel("d", info(false))).toBe("d");
    expect(needsModelChoice(info(false), "d")).toBe(false);
  });
  it("needs no choice without a catalog", () => {
    expect(needsModelChoice(undefined, undefined)).toBe(false);
    expect(needsModelChoice({ models: [], defaultModel: null, geminiAvailable: false }, undefined)).toBe(false);
  });
  it("lockModel marks the refused Gemini unavailable so the selection clears", () => {
    const locked = lockModel(info(true), "g");
    expect(locked.models.find((m) => m.id === "g")?.available).toBe(false);
    expect(locked.geminiAvailable).toBe(false);
    expect(locked.defaultModel).toBe("d");
    expect(resolveModel("g", locked)).toBeUndefined();
    expect(resolveModel(null, locked)).toBeUndefined();
    expect(lockModel(info(false), "g")).toEqual(info(false));
    expect(lockModel(info(true), "zzz")).toEqual(info(true));
  });
  it("falls back to the default when the stored model disappeared from the catalog", () => {
    const shrunk: LlmModelsInfo = {
      geminiAvailable: true,
      defaultModel: "g",
      models: [{ id: "g", provider: "gemini", label: "G", lab: "Google", logo: "gemini-color", available: true }],
    };
    expect(resolveModel("d", shrunk)).toBe("g");
    expect(resolveModel("gone", info(true))).toBe("g");
  });
  it("ignores unknown stored ids and an empty list", () => {
    expect(resolveModel("zzz", info(true))).toBe("g");
    expect(resolveModel("g", { models: [], defaultModel: null, geminiAvailable: false })).toBeUndefined();
  });
  it("a Gemini lock lasts until the next Istanbul midnight, whatever /api/me says", () => {
    const now = Date.parse("2026-12-22T20:30:00Z");
    const lock = createModelLock("g", now);
    expect(lock).toEqual({ id: "g", until: Date.parse("2026-12-22T21:00:00Z") });
    expect(resolveModel("g", applyModelLock(info(true), lock, now))).toBeUndefined();
    expect(resolveModel("g", applyModelLock(info(true), lock, lock.until - 1))).toBeUndefined();
    expect(resolveModel("g", applyModelLock(info(true), lock, lock.until))).toBe("g");
    expect(applyModelLock(info(true), null, now)).toEqual(info(true));
    expect(applyModelLock(undefined, lock, now)).toBeUndefined();
  });
});
