import { randomBytes } from "node:crypto";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { describe } from "vitest";
import { createDb, type DbHandle } from "../../../src/server/db/client";
import {
  CONTRACT_MIGRATIONS_TABLE,
  resolveContractMigrationsDir,
  resolveMigrationsDir,
  runMigrations,
} from "../../../src/server/db/migrate";
import * as schema from "../../../src/server/db/schema";
import { createTestDb } from "../../../src/server/db/testing";

export const TEST_DATABASE_URL: string | undefined = process.env.TEST_DATABASE_URL?.trim() || undefined;

export interface TestDb {
  handle: DbHandle;

  close(): Promise<void>;
}

export interface DbDriverFactory {
  name: "pglite" | "pg";

  available: boolean;

  create(opts?: { poolMax?: number; expandOnly?: boolean }): Promise<TestDb>;
}

const pgliteDriver: DbDriverFactory = {
  name: "pglite",
  available: true,
  async create(opts = {}) {
    if (opts.expandOnly) {
      const fresh = await createDb({ pgliteMemory: true, pgliteDir: "unused", poolMax: 1, ssl: false });
      await runMigrations(fresh);
      return { handle: fresh, close: () => fresh.close() };
    }
    const handle = await createTestDb();
    return { handle, close: () => handle.close() };
  },
};

const pgDriver: DbDriverFactory = {
  name: "pg",
  available: TEST_DATABASE_URL !== undefined,
  async create(opts = {}) {
    const url = TEST_DATABASE_URL;
    if (!url) throw new Error("TEST_DATABASE_URL is not set");
    const name = `test_${randomBytes(8).toString("hex")}`;
    const testUrl = new URL(url);
    testUrl.pathname = `/${name}`;
    const admin = new pg.Pool({ connectionString: url, max: 1 });
    admin.on("error", () => {});
    await admin.query(`CREATE DATABASE ${name}`);
    const dropDb = () => admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    const pool = new pg.Pool({ connectionString: testUrl.toString(), max: opts.poolMax ?? 4 });

    pool.on("error", () => {});
    const native = drizzlePg({ client: pool, schema });
    try {
      await migratePg(native, { migrationsFolder: resolveMigrationsDir() });
      if (!opts.expandOnly) {
        await migratePg(native, {
          migrationsFolder: resolveContractMigrationsDir(),
          migrationsTable: CONTRACT_MIGRATIONS_TABLE,
        });
      }
    } catch (e) {
      await pool.end().catch(() => {});
      await dropDb().catch(() => {});
      await admin.end().catch(() => {});
      throw e;
    }
    const handle: DbHandle = { driver: "pg", db: native, native, close: () => pool.end() };
    return {
      handle,
      async close() {
        await pool.end().catch(() => {});
        await dropDb().catch(() => {});
        await admin.end().catch(() => {});
      },
    };
  },
};

export async function seedUser(db: DbHandle["db"], id: string): Promise<void> {
  await db.insert(schema.users).values({ id }).onConflictDoNothing();
}

export const DB_DRIVERS: readonly DbDriverFactory[] = [pgliteDriver, pgDriver];

export function describeDrivers(title: string, body: (driver: DbDriverFactory) => void): void {
  for (const d of DB_DRIVERS) {
    (d.available ? describe : describe.skip)(`${title} [${d.name}]`, () => body(d));
  }
}
