import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkXml } from "../../src/author/stream";
import { normalizeMarkup } from "../../src/author/normalize";
import { parseExplainer } from "../../src/markup/parse";
import { anchorsOf } from "../../src/markup/lint";
import { parseNarration } from "../../src/timeline/narration";

const ROOT = join(__dirname, "..", "fixtures", "llm");

function files(sub: string, ext: string): string[] {
  return readdirSync(join(ROOT, sub))
    .filter((f) => f.endsWith(ext))
    .sort();
}

const read = (sub: string, name: string): string =>
  readFileSync(join(ROOT, sub, name), "utf8").replace(/^<!--[\s\S]*?-->\s*/, "");

describe("LLM output corpus: pass/", () => {
  const names = files("pass", ".xml");

  it("is not empty", () => {
    expect(names.length).toBeGreaterThan(0);
  });

  describe.each(names)("%s", (name) => {
    const raw = read("pass", name);
    const checked = checkXml(raw);

    it("passes the pipeline check after normalize", () => {
      expect(checked.error ?? "").toBe("");
      expect(checked.valid).toBe(true);
    });

    it("normalizes idempotently", () => {
      expect(normalizeMarkup(checked.xml)).toBe(checked.xml);
    });

    it("uses ASCII-only anchors", () => {
      const ex = parseExplainer(checked.xml);
      for (const s of ex.slides) for (const a of anchorsOf(s)) expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    });

    it("resolves every narration link to an existing anchor", () => {
      const ex = parseExplainer(checked.xml);
      const all = new Set(ex.slides.flatMap((s) => anchorsOf(s)));
      for (const s of ex.slides)
        for (const say of s.says)
          for (const l of parseNarration(say.text).links) expect(all.has(l.anchor), `#${l.anchor}`).toBe(true);
    });

    it("leaves no bracket in spoken text outside links", () => {
      const ex = parseExplainer(checked.xml);
      for (const s of ex.slides)
        for (const say of s.says) expect(parseNarration(say.text).words.join(" ")).not.toContain("[");
    });
  });
});

describe("LLM output corpus: known-bad/", () => {
  const names = files("known-bad", ".xml");

  it("is not empty", () => {
    expect(names.length).toBeGreaterThan(0);
  });

  describe.each(names)("%s", (name) => {
    const expected = JSON.parse(read("known-bad", name.replace(/\.xml$/, ".expected.json"))) as { errors: string[] };

    it("is rejected with the expected errors", () => {
      const checked = checkXml(read("known-bad", name));
      expect(checked.valid).toBe(false);
      for (const e of expected.errors) expect(checked.error ?? "").toContain(e);
    });
  });
});
