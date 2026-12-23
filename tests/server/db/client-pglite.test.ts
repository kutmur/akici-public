import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError } from "../../../src/core/errors";
import type { Logger } from "../../../src/core/ports";
import { createDb, type DbHandle } from "../../../src/server/db/client";
import { runMigrations } from "../../../src/server/db/migrate";

const cfg = (dir: string) => ({ pgliteMemory: false, pgliteDir: dir, poolMax: 1, ssl: false });

let root: string;
let dir: string;
const handles: DbHandle[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "akici-pglite-"));
  dir = join(root, "pglite");
});
afterEach(async () => {
  for (const h of handles.splice(0)) await h.close().catch(() => undefined);
  rmSync(root, { recursive: true, force: true });
});

const open = async (d: string, nodeEnv = "development", logger?: Logger): Promise<DbHandle> => {
  const h = await createDb(cfg(d), { nodeEnv, logger });
  handles.push(h);
  return h;
};
const lockFile = (d: string): string => join(d, ".akici.lock");

const deadPid = (): number => {
  const r = spawnSync(process.execPath, ["-e", ""]);
  return r.pid ?? 0;
};

describe("createDb on-disk PGlite lock", () => {
  it("writes our pid to the lock file and removes it on close", async () => {
    const h = await open(dir);
    expect(readFileSync(lockFile(dir), "utf8")).toBe(String(process.pid));
    await h.close();
    expect(existsSync(lockFile(dir))).toBe(false);
    await expect(h.close()).resolves.toBeUndefined();
  });

  it("refuses a second open of the same directory in this process", async () => {
    await open(dir);
    const err = await createDb(cfg(dir), { nodeEnv: "development" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toContain(`in use by pid ${process.pid}`);
  });

  it("refuses a lock held by another live process", async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(lockFile(dir), String(process.ppid));
    const err = await createDb(cfg(dir), { nodeEnv: "development" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toContain(`in use by pid ${process.ppid}`);
    expect(readFileSync(lockFile(dir), "utf8")).toBe(String(process.ppid));
  });

  it("takes over a stale lock whose pid is gone", async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(lockFile(dir), String(deadPid()));
    const h = await open(dir);
    await h.db.execute(sql`select 1`);
    expect(readFileSync(lockFile(dir), "utf8")).toBe(String(process.pid));
  });

  it("takes over a lock naming our pid that this process does not hold (pid reuse)", async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(lockFile(dir), String(process.pid));
    const h = await open(dir);
    await h.db.execute(sql`select 1`);
  });

  it("can reopen the directory after close", async () => {
    const first = await open(dir);
    await first.close();
    const second = await open(dir);
    await second.db.execute(sql`select 1`);
  });
});

describe("createDb broken PGlite directory", () => {
  const breakDir = async (): Promise<void> => {
    const h = await createDb(cfg(dir), { nodeEnv: "development" });
    await h.close();
    writeFileSync(join(dir, "PG_VERSION"), "99\n");
  };

  it("outside production moves the directory aside, logs the path and starts fresh", async () => {
    await breakDir();
    const errors: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
    const logger: Logger = {
      info() {},
      warn() {},
      error: (msg, fields) => void errors.push({ msg, fields }),
      child: () => logger,
    };
    const h = await open(dir, "development", logger);
    await runMigrations(h);
    await h.db.execute(sql`select count(*) from jobs`);

    const moved = readdirSync(root).filter((n) => n.startsWith("pglite.corrupt-"));
    expect(moved).toHaveLength(1);
    expect(moved[0]).not.toContain(":");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.msg).toBe("db.pglite_corrupt");
    expect(errors[0]?.fields?.movedTo).toBe(join(root, moved[0]!));
    expect(readFileSync(lockFile(dir), "utf8")).toBe(String(process.pid));
  });

  it("in production throws and leaves the directory alone", async () => {
    await breakDir();
    await expect(createDb(cfg(dir), { nodeEnv: "production" })).rejects.toThrow(/failed to initialize/);
    expect(readdirSync(root)).toEqual(["pglite"]);
    expect(existsSync(lockFile(dir))).toBe(false);
  });
});
