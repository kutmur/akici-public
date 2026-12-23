import { describe, expect, it } from "vitest";
import { dictionaries } from "../../src/web/i18n";

describe("i18n key parity", () => {
  const tr = Object.keys(dictionaries.tr).sort();
  const en = Object.keys(dictionaries.en).sort();
  it("tr and en define exactly the same keys", () => {
    expect(en.filter((k) => !tr.includes(k))).toEqual([]);
    expect(tr.filter((k) => !en.includes(k))).toEqual([]);
  });
  it("no value is empty", () => {
    for (const lang of ["tr", "en"] as const) {
      for (const [k, v] of Object.entries(dictionaries[lang])) expect(v.trim(), `${lang}:${k}`).not.toBe("");
    }
  });
});
