import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { istanbulDay } from "../../src/core/day";
import type { DbHandle } from "../../src/server/db/client";
import { PgFeedbackStore } from "../../src/server/db/adapters/feedback-store";
import { renderFeedbackReport } from "./report";

export interface RunFeedbackReportOptions {
  db: DbHandle["db"];
  since?: Date;
  outDir: string;
  now: Date;
}

export async function runFeedbackReport(opts: RunFeedbackReportOptions): Promise<string> {
  const { db, since, outDir, now } = opts;
  const store = new PgFeedbackStore(db);
  const rows = await store.reportRows(since ? { since } : undefined);
  const report = renderFeedbackReport(rows, since ? { generatedAt: now, since } : { generatedAt: now });
  await mkdir(outDir, { recursive: true });
  const file = path.join(outDir, `feedback-${istanbulDay(now)}.md`);
  await writeFile(file, report, "utf8");
  return file;
}
