import { describe, expect, it } from "vitest";
import { en } from "../../src/web/i18n/en";
import { tr } from "../../src/web/i18n/tr";
import { speedHint } from "../../src/web/lib/model-speed";

const make = (m: Record<string, string>) => (key: keyof typeof tr, vars?: Record<string, string | number>) =>
  (m[key] ?? key).replace(/\{(\w+)\}/g, (_x, k: string) => String(vars?.[k] ?? ""));
const ttr = make(tr);
const ten = make(en as unknown as Record<string, string>);

describe("speedHint", () => {
  it("renders the Turkish hints for each model class", () => {
    expect(speedHint({ speed: "fast", etaSeconds: [20, 20] }, ttr)).toBe("hızlı, ~20 sn");
    expect(speedHint({ speed: "medium", etaSeconds: [120, 120] }, ttr)).toBe("~2 dk");
    expect(speedHint({ speed: "slow", etaSeconds: [300, 420] }, ttr)).toBe("yavaş, ~5-7 dk");
  });
  it("renders the English hints", () => {
    expect(speedHint({ speed: "fast", etaSeconds: [20, 20] }, ten)).toBe("fast, ~20 s");
    expect(speedHint({ speed: "slow", etaSeconds: [300, 420] }, ten)).toBe("slow, ~5-7 min");
  });
  it("returns nothing for models without a speed", () => {
    expect(speedHint({}, ttr)).toBeUndefined();
  });
});
