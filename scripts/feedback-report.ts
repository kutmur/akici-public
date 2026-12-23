import { parseArgs } from "node:util";
import { loadDbConfig } from "../src/server/config";
import { createDb } from "../src/server/db/client";
import { loadDotenvFiles } from "../src/server/env";
import { resolveSince } from "./feedback/report";
import { runFeedbackReport } from "./feedback/run";

loadDotenvFiles();

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== "--"),
    options: {
      since: { type: "string" },
      days: { type: "string" },
    },
  });
  const now = new Date();
  const since = resolveSince(values, now);

  const handle = await createDb(loadDbConfig());
  try {
    console.log(await runFeedbackReport({ db: handle.db, since, outDir: "out/reports", now }));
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
