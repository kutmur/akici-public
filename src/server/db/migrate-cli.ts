import { loadDbConfig } from "../config";
import { createDb } from "./client";
import { loadDotenvFiles } from "../env";
import { assertContractTarget, assertMigrationTarget, runContractMigrations, runMigrations } from "./migrate";

loadDotenvFiles();

async function main(): Promise<void> {
  const contract = process.argv.includes("--contract");
  assertMigrationTarget();
  if (contract) assertContractTarget();
  const handle = await createDb(loadDbConfig());
  try {
    await runMigrations(handle);
    if (contract) await runContractMigrations(handle);
    console.log(`${contract ? "contract migrations" : "migrations"} applied (${handle.driver})`);
  } finally {
    await handle.close();
  }
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  },
);
