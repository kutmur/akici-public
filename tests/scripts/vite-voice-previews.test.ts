import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { voicePreviews } from "../../scripts/vite-voice-previews";
import { VOICES } from "../../src/shared/voices";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "voice-previews-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Emitted {
  fileName: string;
  source: Uint8Array;
}

function run(from: string = dir): Emitted[] {
  const plugin = voicePreviews({ dir: from });
  const emitted: Emitted[] = [];
  const ctx = {
    emitFile(f: Emitted & { type: "asset" }): string {
      emitted.push({ fileName: f.fileName, source: f.source });
      return f.fileName;
    },
  };
  const hook = plugin.generateBundle;
  const fn = typeof hook === "function" ? hook : hook?.handler;
  if (!fn) throw new Error("no generateBundle");
  (fn as (this: typeof ctx) => void).call(ctx);
  return emitted;
}

describe("voicePreviews plugin", () => {
  it("is build-only", () => {
    expect(voicePreviews({ dir }).apply).toBe("build");
  });

  it("emits every voice mp3 with posix file names", () => {
    for (const id of VOICES) writeFileSync(path.join(dir, `${id}.mp3`), Buffer.from(id));
    writeFileSync(path.join(dir, "stray.mp3"), "x");
    const out = run();
    expect(out.map((e) => e.fileName)).toEqual(VOICES.map((id) => `voice-previews/${id}.mp3`));
    expect(Buffer.from(out[0]?.source ?? []).toString()).toBe(VOICES[0]);
    for (const e of out) expect(e.fileName).not.toContain("\\");
  });

  it("throws and names the missing files", () => {
    for (const id of VOICES.slice(1)) writeFileSync(path.join(dir, `${id}.mp3`), "x");
    expect(() => run()).toThrow(new RegExp(`${VOICES[0]}\\.mp3`));
  });

  it("throws when the directory does not exist", () => {
    expect(() => run(path.join(dir, "nope"))).toThrow(/Missing voice preview/);
  });
});
