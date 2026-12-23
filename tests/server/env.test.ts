import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadDotenvFiles } from "../../src/server/env";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "akici-env-"));
  writeFileSync(join(dir, ".env"), "A=from-env\nB=from-env\nC=from-env\n");
  writeFileSync(join(dir, ".env.local"), "A=from-local\nB=from-local\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("loadDotenvFiles", () => {
  it("keeps the shell value over both files", () => {
    const env: NodeJS.ProcessEnv = { A: "from-shell" };
    loadDotenvFiles({ cwd: dir, env });
    expect(env.A).toBe("from-shell");
  });

  it("lets .env.local beat .env and fills the rest from .env", () => {
    const env: NodeJS.ProcessEnv = {};
    loadDotenvFiles({ cwd: dir, env });
    expect(env).toMatchObject({ A: "from-local", B: "from-local", C: "from-env" });
  });

  it("keeps an empty shell value (set counts as set)", () => {
    const env: NodeJS.ProcessEnv = { B: "" };
    loadDotenvFiles({ cwd: dir, env });
    expect(env.B).toBe("");
  });

  it("loads nothing with SKIP_DOTENV=1", () => {
    const env: NodeJS.ProcessEnv = { SKIP_DOTENV: "1" };
    loadDotenvFiles({ cwd: dir, env });
    expect(env).toEqual({ SKIP_DOTENV: "1" });
  });

  it("does not fail when the files are missing", () => {
    const empty = mkdtempSync(join(tmpdir(), "akici-env-empty-"));
    try {
      const env: NodeJS.ProcessEnv = {};
      expect(() => loadDotenvFiles({ cwd: empty, env })).not.toThrow();
      expect(env).toEqual({});
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
