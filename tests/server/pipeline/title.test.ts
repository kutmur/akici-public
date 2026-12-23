import { describe, expect, it } from "vitest";
import { cleanTitle, DEFAULT_TITLE, MAX_TITLE_CHARS } from "../../../src/server/pipeline/title";

describe("cleanTitle", () => {
  it("trims and collapses whitespace", () => {
    expect(cleanTitle("  Gunes \n  Sistemi\t ")).toBe("Gunes Sistemi");
  });

  it("strips markup", () => {
    expect(cleanTitle("<b>Gunes</b> [Sistemi](#intro) **nasil** `calisir`")).toBe("Gunes Sistemi nasil calisir");
  });

  it("falls back to the default when nothing is left", () => {
    expect(DEFAULT_TITLE).toBe("Anlatim");
    expect(cleanTitle("")).toBe(DEFAULT_TITLE);
    expect(cleanTitle("  <br/> ")).toBe(DEFAULT_TITLE);
    expect(cleanTitle(undefined)).toBe(DEFAULT_TITLE);
  });

  it("keeps a title of exactly the cap", () => {
    const t = "a".repeat(MAX_TITLE_CHARS);
    expect(cleanTitle(t)).toBe(t);
  });

  it("caps at a word boundary with an ellipsis", () => {
    const out = cleanTitle("kelime ".repeat(30));
    expect(out.length).toBeLessThanOrEqual(MAX_TITLE_CHARS);
    expect(out.endsWith("kelime...")).toBe(true);
  });

  it("cuts a single huge word hard", () => {
    const out = cleanTitle("x".repeat(200));
    expect(out).toBe(`${"x".repeat(MAX_TITLE_CHARS - 3)}...`);
  });
});
