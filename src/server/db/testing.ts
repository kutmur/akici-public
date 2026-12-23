import type { PGlite } from "@electric-sql/pglite";
import { createDb, type DbHandle } from "./client";
import { runAllMigrations } from "./migrate";

const CONFIG = { pgliteMemory: true, pgliteDir: "unused", poolMax: 1, ssl: false } as const;

let template: Promise<Blob> | undefined;

async function buildTemplate(): Promise<Blob> {
  const handle = await createDb(CONFIG);
  try {
    await runAllMigrations(handle);
    const client = (handle.native as unknown as { $client: PGlite }).$client;
    return await client.dumpDataDir("none");
  } finally {
    await handle.close();
  }
}

export async function createTestDb(): Promise<DbHandle> {
  template ??= buildTemplate();
  return createDb(CONFIG, { loadDataDir: await template });
}
