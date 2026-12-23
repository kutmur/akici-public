import { describe, expect, it } from "vitest";
import { LEGACY_BYOK_KEY, clearLegacyByok } from "../../../src/web/lib/legacy-storage";

function store(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return { removeItem: (k: string) => void m.delete(k), m };
}
const denied = {
  removeItem: (): void => {
    throw new Error("denied");
  },
};

describe("clearLegacyByok", () => {
  it("removes the legacy key from both storages and keeps other keys", () => {
    const local = store({ [LEGACY_BYOK_KEY]: "k", other: "1" });
    const session = store({ [LEGACY_BYOK_KEY]: "k" });
    clearLegacyByok(local, session);
    expect(local.m.has(LEGACY_BYOK_KEY)).toBe(false);
    expect(local.m.get("other")).toBe("1");
    expect(session.m.has(LEGACY_BYOK_KEY)).toBe(false);
  });
  it("survives a storage that denies access and still clears the other one", () => {
    const session = store({ [LEGACY_BYOK_KEY]: "k" });
    expect(() => clearLegacyByok(denied, session)).not.toThrow();
    expect(session.m.has(LEGACY_BYOK_KEY)).toBe(false);
    expect(() => clearLegacyByok(undefined, undefined)).not.toThrow();
  });
  it("runs without browser storage globals", () => {
    expect(() => clearLegacyByok()).not.toThrow();
  });
});
