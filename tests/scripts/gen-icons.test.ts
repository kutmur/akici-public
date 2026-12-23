import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateIcons } from "../../scripts/gen-icons";
import { ICON_NAMES } from "../../src/player/toolkit/icon-names.generated";
import { ICON_MARKUP } from "../../src/player/toolkit/icons.generated";

const read = (f: string) => readFileSync(new URL(`../../src/player/toolkit/${f}`, import.meta.url), "utf8");

describe("gen:icons", () => {
  it("regenerates exactly the committed files", async () => {
    const out = await generateIcons();
    expect(out.namesTs).toBe(read("icon-names.generated.ts"));
    expect(out.iconsTs).toBe(read("icons.generated.ts"));
  });

  it("keeps names sorted, unique and in step with the markup table", () => {
    expect([...ICON_NAMES]).toEqual([...new Set(ICON_NAMES)].sort());
    expect(Object.keys(ICON_MARKUP)).toEqual([...ICON_NAMES]);
  });
});
