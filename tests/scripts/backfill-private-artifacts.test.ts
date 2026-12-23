import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Options } from "tsup";
import config from "../../tsup.config";
import { loadDbConfig } from "../../src/server/config";
import { createDb } from "../../src/server/db/client";
import { runMigrations } from "../../src/server/db/migrate";
import { tempDir } from "../support/tmp";

const ROOT = resolve(__dirname, "../..");
const SCRIPT = join(ROOT, "scripts/backfill-private-artifacts.ts");
const TSX = join(ROOT, "node_modules/.bin/tsx");

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

let tmp: { dir: string; cleanup(): void };

beforeEach(() => {
  tmp = tempDir("akici-backfill");
});

afterEach(() => {
  tmp.cleanup();
});

function baseEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "",
    HOME: tmp.dir,
    SKIP_DOTENV: "1",
    DATA_DIR: join(tmp.dir, "data"),
    ...extra,
  };
}

function run(args: string[], env: NodeJS.ProcessEnv): Promise<RunResult> {
  return new Promise((done, fail) => {
    const child = spawn(TSX, [SCRIPT, ...args], { cwd: tmp.dir, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b: Buffer) => (stdout += b.toString()));
    child.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    child.on("error", fail);
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

describe("backfill-private-artifacts CLI", () => {
  it("prints usage and exits 0 for --help", async () => {
    const r = await run(["--help"], baseEnv());
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Usage: backfill-private-artifacts [--dry-run] [--pglite]");
    expect(r.stdout).toContain("--dry-run");
    expect(r.stdout).toContain("--pglite");
  });

  it("prints usage and exits 0 for -h", async () => {
    const r = await run(["-h"], baseEnv());
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Usage: backfill-private-artifacts");
  });

  it("exits 1 with a DATABASE_URL hint when no database is configured", async () => {
    const r = await run([], baseEnv());
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("backfill-private-artifacts: DATABASE_URL is not set");
    expect(r.stderr).toContain("--pglite");
    expect(r.stdout).toBe("");
    expect(existsSync(join(tmp.dir, "data"))).toBe(false);
  });

  it("exits 1 with an Unknown option message for an unrecognised flag", async () => {
    const r = await run(["--bogus"], baseEnv());
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("backfill-private-artifacts:");
    expect(r.stderr).toContain("Unknown option");
    expect(r.stderr).toContain("--bogus");
  });

  it("exits 1 with the root cause and no credentials when DATABASE_URL is unreachable", async () => {
    const r = await run(
      ["--dry-run"],
      baseEnv({ DATABASE_URL: "postgres://u:fakepw@127.0.0.1:1/x", DATABASE_SSL: "false" }),
    );
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("backfill-private-artifacts:");
    expect(r.stderr).toMatch(/ECONNREFUSED/);
    expect(r.stdout + r.stderr).not.toContain("fakepw");
  });

  it("exits 1 with the root cause when --pglite points at an unmigrated data dir", async () => {
    const r = await run(["--pglite", "--dry-run"], baseEnv());
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('backfill-private-artifacts: relation "jobs" does not exist');
  });

  async function migrated(env: NodeJS.ProcessEnv): Promise<void> {
    const handle = await createDb(loadDbConfig({ DATA_DIR: env.DATA_DIR }));
    try {
      await runMigrations(handle);
    } finally {
      await handle.close();
    }
  }

  it("ignores DATABASE_URL with --pglite and says so without echoing the value", async () => {
    const env = baseEnv({ DATABASE_URL: "postgres://u:fakepw@127.0.0.1:1/x", DATABASE_SSL: "false" });
    await migrated(env);
    const r = await run(["--pglite", "--dry-run"], env);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("backfill-private-artifacts: --pglite set; DATABASE_URL is ignored.");
    expect(r.stdout + r.stderr).not.toContain("fakepw");
    expect(r.stdout + r.stderr).not.toContain("127.0.0.1:1");
    const line = r.stdout.trim().split("\n").pop() ?? "";
    expect(JSON.parse(line)).toMatchObject({ dryRun: true, jobs: 0 });
  });

  it("refuses --pglite when storage points at a remote bucket", async () => {
    const env = baseEnv({
      STORAGE_DRIVER: "r2",
      R2_ACCOUNT_ID: "acct",
      R2_ACCESS_KEY_ID: "key",
      R2_SECRET_ACCESS_KEY: "fakesecret",
      R2_PUBLIC_BUCKET: "pub",
      R2_PRIVATE_BUCKET: "priv",
      CDN_BASE_URL: "https://cdn.example.test",
    });
    const r = await run(["--pglite", "--dry-run"], env);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("backfill-private-artifacts: --pglite only works with local storage");
    expect(r.stdout).toBe("");
    expect(r.stdout + r.stderr).not.toContain("fakesecret");
    expect(existsSync(join(tmp.dir, "data"))).toBe(false);
  });

  it("reports an empty dry run against a migrated temp PGlite database", async () => {
    const env = baseEnv();
    await migrated(env);
    const r = await run(["--pglite", "--dry-run"], env);
    expect(r.code).toBe(0);
    const line = r.stdout.trim().split("\n").pop() ?? "";
    expect(JSON.parse(line)).toEqual({
      dryRun: true,
      jobs: 0,
      copiedToPrivate: 0,
      alreadyPrivate: 0,
      missing: 0,
      publicRemoved: 0,
      restoredSkipped: 0,
    });
  });
});

describe("tsup config", () => {
  it("bundles the backfill script as a server entry", () => {
    const entry = (config as Options).entry as Record<string, string>;
    expect(entry["backfill-private-artifacts"]).toBe("scripts/backfill-private-artifacts.ts");
  });
});
