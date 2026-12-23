import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkXml } from "../../src/author/stream";

const DIR = join(__dirname, "..", "fixtures", "llm", "pass");

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TURKISH: Record<string, string> = { u: "ü", o: "ö", s: "ş", c: "ç", g: "ğ", i: "ı" };

function turkify(anchor: string): string | null {
  const at = [...anchor].findIndex((ch) => ch in TURKISH);
  return at < 0 ? null : anchor.slice(0, at) + TURKISH[anchor[at]] + anchor.slice(at + 1);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SAY = /(<say\b[^>]*?\stext=")([^"]*)(")/;

interface Mutation {
  name: string;

  apply(raw: string, rand: () => number): string | null;
}

const MUTATIONS: Mutation[] = [
  {
    name: "turkish letters in an anchor and every use of it",
    apply(raw, rand) {
      const anchors = [...raw.matchAll(/(?<![\w-])anchor="([a-z0-9-]+)"/g)].map((m) => m[1]).filter((a) => turkify(a));
      if (!anchors.length) return null;
      const a = anchors[Math.floor(rand() * anchors.length)];
      const t = turkify(a) as string;
      return raw
        .replace(new RegExp(`(?<![\\w-])anchor="${escapeRe(a)}"`, "g"), `anchor="${t}"`)
        .replace(new RegExp(`\\]\\(#${escapeRe(a)}(?![\\w-])`, "g"), `](#${t}`)
        .replace(new RegExp(`addLabel\\("${escapeRe(a)}"`, "g"), `addLabel("${t}"`);
    },
  },
  {
    name: "turkish letters in one link target only",
    apply(raw, rand) {
      const links = [...raw.matchAll(/\]\(#([a-z0-9-]+)(?=[):\s])/g)].filter((m) => turkify(m[1]));
      if (!links.length) return null;
      const m = links[Math.floor(rand() * links.length)];
      const at = (m.index ?? 0) + 3;
      return raw.slice(0, at) + (turkify(m[1]) as string) + raw.slice(at + m[1].length);
    },
  },
  {
    name: "stray bracket phrase in narration",
    apply: (raw) => raw.replace(SAY, (_w, o: string, t: string, c: string) => `${o}${t} [Bu kisim ekranda]${c}`),
  },
  {
    name: "stage direction in the middle of narration",
    apply: (raw) =>
      raw.replace(
        SAY,
        (_w, o: string, t: string, c: string) => `${o}${t} [Ekranda grafik belirir] Devam ediyoruz.${c}`,
      ),
  },
  {
    name: "entity-encoded brackets around a link",
    apply: (raw) =>
      raw.replace(
        SAY,
        (_w, o: string, t: string, c: string) => o + t.replace(/\[/g, "&#91;").replace(/\]/g, "&#93;") + c,
      ),
  },
  {
    name: "wrong line range on a code link",
    apply: (raw) => (/\]\(#[\w-]+:L\d+/.test(raw) ? raw.replace(/(\]\(#[\w-]+):L\d+(?:-\d+)?/, "$1:L1-L3") : null),
  },
  { name: "code fence around the whole output", apply: (raw) => "```xml\n" + raw.trim() + "\n```\n" },
  { name: "prose before the markup", apply: (raw) => "Iste istediginiz anlatim:\n" + raw },
  { name: "an extra followup", apply: (raw) => raw.trimEnd() + '\n<followup prompt="Ekstra soru"/>\n' },
];

const names = readdirSync(DIR)
  .filter((f) => f.endsWith(".xml"))
  .sort();
const load = (f: string) => readFileSync(join(DIR, f), "utf8").replace(/^<!--[\s\S]*?-->\s*/, "");

describe("LLM output corpus: seeded mutations", () => {
  for (const mutation of MUTATIONS) {
    describe(mutation.name, () => {
      names.forEach((file, idx) => {
        it(`stays valid after normalize: ${file}`, () => {
          const mutated = mutation.apply(load(file), rng(1000 + idx));
          if (mutated === null) return;
          const checked = checkXml(mutated);
          expect(checked.error ?? "", `mutated ${file}`).toBe("");
          expect(checked.valid).toBe(true);

          for (const m of checked.xml.matchAll(/(?<![\w-])anchor="([^"]*)"|\]\(#([^\s:)']+)/g))
            expect(m[1] ?? m[2]).toMatch(/^[\w-]+$/);
        });
      });

      it("applies to at least one corpus file", () => {
        const any = names.some((f) => mutation.apply(load(f), rng(1)) !== null);
        expect(any).toBe(true);
      });
    });
  }
});
