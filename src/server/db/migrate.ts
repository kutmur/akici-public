import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import type { DbHandle } from "./client";

export function assertMigrationTarget(env: Record<string, string | undefined> = process.env): void {
  const hosted = Boolean(env.DYNO?.trim() || env.HEROKU_APP_NAME?.trim()) || env.NODE_ENV === "production";
  if (hosted && !env.DATABASE_URL?.trim()) {
    throw new Error(
      "DATABASE_URL is not set. Refusing to run migrations against a local PGlite database in a hosted or production environment.",
    );
  }
}

function findMigrationsDir(folder: string, override: string | undefined, envName: string): string {
  if (override) return resolve(override);
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../../..", folder),
    resolve(here, "..", folder),
    resolve(here, folder),
    resolve(folder),
  ];
  const found = candidates.find((c) => existsSync(resolve(c, "meta", "_journal.json")));
  if (!found) throw new Error(`Migrations folder ${folder} not found. Set ${envName}.`);
  return found;
}

export function resolveMigrationsDir(env: Record<string, string | undefined> = process.env): string {
  return findMigrationsDir("drizzle", env.MIGRATIONS_DIR, "MIGRATIONS_DIR");
}

export function resolveContractMigrationsDir(env: Record<string, string | undefined> = process.env): string {
  return findMigrationsDir("drizzle-contract", env.CONTRACT_MIGRATIONS_DIR, "CONTRACT_MIGRATIONS_DIR");
}

export const CONTRACT_MIGRATIONS_TABLE = "__drizzle_contract_migrations";

export function assertContractTarget(env: Record<string, string | undefined> = process.env): void {
  if (env.DYNO?.trim().startsWith("release.")) {
    throw new Error(
      "Contract migrations drop objects the previous release still reads. Run them after the new release is live, not in the release phase.",
    );
  }
}

export async function runMigrations(
  handle: DbHandle,
  migrationsFolder: string = resolveMigrationsDir(),
): Promise<void> {
  if (handle.driver === "pg") await migratePg(handle.native, { migrationsFolder });
  else await migratePglite(handle.native, { migrationsFolder });
}

export async function runContractMigrations(
  handle: DbHandle,
  migrationsFolder: string = resolveContractMigrationsDir(),
): Promise<void> {
  const config = { migrationsFolder, migrationsTable: CONTRACT_MIGRATIONS_TABLE };
  if (handle.driver === "pg") await migratePg(handle.native, config);
  else await migratePglite(handle.native, config);
}

export async function runAllMigrations(handle: DbHandle): Promise<void> {
  await runMigrations(handle);
  await runContractMigrations(handle);
}
