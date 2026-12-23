import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build, type Options } from "tsup";
import config from "../../tsup.config";

let outDir = "";

function importedChunks(source: string): string[] {
  const found = new Set<string>();
  for (const m of source.matchAll(/from\s*["']\.\/([^"']+\.js)["']/g)) found.add(m[1] ?? "");
  for (const m of source.matchAll(/import\s*["']\.\/([^"']+\.js)["']/g)) found.add(m[1] ?? "");
  return [...found].filter(Boolean);
}

beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), "akici-build-"));
  const base = config as Options;
  await build({
    ...base,
    config: false,
    outDir,
    clean: false,
    sourcemap: false,
    silent: true,
    onSuccess: undefined,
  });
}, 240_000);

afterAll(async () => {
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

describe("built server bundle", () => {
  it("builds main.js and instrument.js", async () => {
    const files = await readdir(outDir);
    expect(files).toContain("main.js");
    expect(files).toContain("instrument.js");
  });

  it("shares one chunk containing registerSecret between main.js and instrument.js", async () => {
    const main = await readFile(join(outDir, "main.js"), "utf8");
    const instrument = await readFile(join(outDir, "instrument.js"), "utf8");
    const shared = importedChunks(main).filter((c) => importedChunks(instrument).includes(c));
    expect(shared.length).toBeGreaterThan(0);
    const holders: string[] = [];
    for (const chunk of shared) {
      const body = await readFile(join(outDir, chunk), "utf8");
      if (/function registerSecret\s*\(/.test(body) && /function redactDeep\s*\(/.test(body)) holders.push(chunk);
    }
    expect(holders).toHaveLength(1);
    expect(main).not.toMatch(/function registerSecret\s*\(/);
    expect(instrument).not.toMatch(/function registerSecret\s*\(/);
  });
});
