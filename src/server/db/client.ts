import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import pg from "pg";
import { ConfigError } from "../../core/errors";
import type { Logger } from "../../core/ports";
import type { DbConfig } from "../config";
import { redact } from "../redact";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export type DbDriver = "pg" | "pglite";

export type DbHandle =
  | { driver: "pg"; db: Db; close(): Promise<void>; native: ReturnType<typeof drizzlePg<typeof schema>> }
  | { driver: "pglite"; db: Db; close(): Promise<void>; native: ReturnType<typeof drizzlePglite<typeof schema>> };

export interface CreateDbOptions {
  loadDataDir?: Blob;

  logger?: Logger;

  nodeEnv?: string;
}

const POOL_CONNECTION_TIMEOUT_MS = 10_000;
const POOL_IDLE_TIMEOUT_MS = 30_000;

export async function createDb(cfg: DbConfig, opts: CreateDbOptions = {}): Promise<DbHandle> {
  if (cfg.databaseUrl) {
    const pool = new pg.Pool({
      connectionString: cfg.databaseUrl,
      max: cfg.poolMax,
      ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
      idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
    });

    pool.on("error", (e: Error) => {
      opts.logger?.warn("db.pool_error", { error: redact(e.message).slice(0, 300) });
    });
    const native = drizzlePg({ client: pool, schema });
    return { driver: "pg", db: native, native, close: () => pool.end() };
  }
  if (cfg.pgliteMemory) {
    const client = new PGlite({ loadDataDir: opts.loadDataDir });
    await client.waitReady;
    const native = drizzlePglite({ client, schema });
    return { driver: "pglite", db: native, native, close: () => client.close() };
  }
  return openPgliteDir(resolve(cfg.pgliteDir), opts);
}

const PGLITE_INIT_FAILED = "PGlite failed to initialize properly";
const LOCK_FILE = ".akici.lock";

const heldLocks = new Set<string>();

function errnoCode(e: unknown): string | undefined {
  return e instanceof Error && "code" in e && typeof e.code === "string" ? e.code : undefined;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errnoCode(e) === "EPERM";
  }
}

export class PgliteLockedError extends ConfigError {
  readonly holderPid: number;

  constructor(dir: string, holderPid: number) {
    super(`PGlite database ${dir} is in use by pid ${holderPid}`);
    this.name = "PgliteLockedError";
    this.holderPid = holderPid;
  }
}

function acquireDirLock(dir: string): () => void {
  const file = join(dir, LOCK_FILE);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx" });
      heldLocks.add(file);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        heldLocks.delete(file);
        try {
          unlinkSync(file);
        } catch {}
      };
    } catch (e) {
      if (errnoCode(e) !== "EEXIST") throw e;
    }
    let holder: number;
    try {
      holder = Number.parseInt(readFileSync(file, "utf8").trim(), 10);
    } catch (e) {
      if (errnoCode(e) === "ENOENT") continue;
      throw e;
    }
    const stale =
      !Number.isInteger(holder) || holder <= 0 || (holder === process.pid ? !heldLocks.has(file) : !pidAlive(holder));
    if (!stale) throw new PgliteLockedError(dir, holder);
    try {
      unlinkSync(file);
    } catch (e) {
      if (errnoCode(e) !== "ENOENT") throw e;
    }
  }
  throw new ConfigError(`Could not lock the PGlite database ${dir}`);
}

async function startPglite(dir: string): Promise<{ client: PGlite; release: () => void }> {
  mkdirSync(dir, { recursive: true });
  const release = acquireDirLock(dir);
  try {
    const client = new PGlite(dir);
    await client.waitReady;
    return { client, release };
  } catch (e) {
    release();
    throw e;
  }
}

async function openPgliteDir(dir: string, opts: CreateDbOptions): Promise<DbHandle> {
  let started: { client: PGlite; release: () => void };
  try {
    started = await startPglite(dir);
  } catch (e) {
    const production = (opts.nodeEnv ?? process.env.NODE_ENV) === "production";
    if (production || !(e instanceof Error) || !e.message.includes(PGLITE_INIT_FAILED)) throw e;

    const movedTo = `${dir}.corrupt-${new Date().toISOString().replace(/:/g, "-")}`;
    renameSync(dir, movedTo);
    opts.logger?.error("db.pglite_corrupt", {
      dir,
      movedTo,
      hint: "The data directory could not be started; it was moved aside and a fresh database is created.",
    });
    started = await startPglite(dir);
  }
  const { client, release } = started;
  const native = drizzlePglite({ client, schema });
  let closing: Promise<void> | undefined;
  return {
    driver: "pglite",
    db: native,
    native,
    close: () => {
      closing ??= client.close().finally(release);
      return closing;
    },
  };
}
