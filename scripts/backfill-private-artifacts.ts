import { parseArgs } from "node:util";
import { and, asc, eq, gt, isNotNull } from "drizzle-orm";
import { loadDbConfig, loadStorageConfig, type StorageConfig } from "../src/server/config";
import { createDb } from "../src/server/db/client";
import { jobs } from "../src/server/db/schema";
import { loadDotenvFiles } from "../src/server/env";
import { createLogger } from "../src/server/adapters/log";
import { backfillPrivateArtifacts, type BackfillJob } from "../src/server/publish/backfill";
import { redact } from "../src/server/redact";
import { createStorage } from "../src/server/storage";

loadDotenvFiles();

const PAGE = 200;

const USAGE = `Usage: backfill-private-artifacts [--dry-run] [--pglite]

Copies every job's explainer and voice manifest to the private bucket and removes the public
copies of items that are not public. Idempotent; run once per environment.

Options:
  --dry-run  report what would change without writing to storage
  --pglite   use local PGlite and local storage, ignoring DATABASE_URL (development only)
  --help     show this message`;

function rootCause(e: unknown): unknown {
  let cur = e;
  for (let depth = 0; depth < 8; depth++) {
    if (cur instanceof AggregateError && cur.errors.length > 0) cur = cur.errors[0];
    else if (cur instanceof Error && cur.cause !== undefined) cur = cur.cause;
    else break;
  }
  return cur;
}

function describeError(e: unknown): string {
  const root = rootCause(e);
  if (!(root instanceof Error)) return redact(String(root));
  if (root.message) return redact(root.message);
  return "code" in root && typeof root.code === "string" ? root.code : root.name;
}

const REMOTE_STORAGE_REFUSED =
  "--pglite only works with local storage, but STORAGE_DRIVER selects a remote bucket. Unset STORAGE_DRIVER or set it to local.";

function localStorageConfig(): StorageConfig {
  const driver = process.env.STORAGE_DRIVER;
  if (driver && driver !== "local") throw new Error(REMOTE_STORAGE_REFUSED);
  const config = loadStorageConfig();
  if (config.driver !== "local") throw new Error(REMOTE_STORAGE_REFUSED);
  return config;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== "--"),
    options: {
      "dry-run": { type: "boolean", default: false },
      pglite: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const pglite = values.pglite === true;
  if (pglite && process.env.DATABASE_URL) {
    console.error("backfill-private-artifacts: --pglite set; DATABASE_URL is ignored.");
  }
  const dbConfig = pglite ? loadDbConfig({ ...process.env, DATABASE_URL: undefined }) : loadDbConfig();
  if (!dbConfig.databaseUrl && !pglite) {
    throw new Error(
      "DATABASE_URL is not set. Point it at the Postgres database to backfill, or pass --pglite for local data.",
    );
  }
  const storageConfig = pglite ? localStorageConfig() : loadStorageConfig();
  const logger = createLogger({});
  const handle = await createDb(dbConfig);
  try {
    const storage = createStorage(storageConfig, { logger });
    async function* rows(): AsyncGenerator<BackfillJob> {
      let after: string | undefined;
      for (;;) {
        const page = await handle.db
          .select({
            id: jobs.id,
            artifactPrefix: jobs.artifactPrefix,
            status: jobs.status,
            visibility: jobs.visibility,
            moderationStatus: jobs.moderationStatus,
            deletedAt: jobs.deletedAt,
          })
          .from(jobs)
          .where(and(isNotNull(jobs.artifactPrefix), after ? gt(jobs.id, after) : undefined))
          .orderBy(asc(jobs.id))
          .limit(PAGE);
        if (page.length === 0) return;
        for (const r of page) {
          if (!r.artifactPrefix) continue;
          yield {
            id: r.id,
            artifactPrefix: r.artifactPrefix,
            isPublic:
              r.status === "ready" &&
              r.visibility === "public" &&
              r.moderationStatus === "passed" &&
              r.deletedAt === null,
          };
        }
        after = page[page.length - 1]?.id;
      }
    }
    const isPublicNow = async (id: string): Promise<boolean> => {
      const [r] = await handle.db
        .select({
          status: jobs.status,
          visibility: jobs.visibility,
          moderationStatus: jobs.moderationStatus,
          deletedAt: jobs.deletedAt,
        })
        .from(jobs)
        .where(eq(jobs.id, id))
        .limit(1);
      return (
        r !== undefined &&
        r.status === "ready" &&
        r.visibility === "public" &&
        r.moderationStatus === "passed" &&
        r.deletedAt === null
      );
    };
    const result = await backfillPrivateArtifacts({
      storage,
      jobs: rows(),
      dryRun: values["dry-run"],
      isPublicNow,
      logger,
    });
    console.log(JSON.stringify({ dryRun: values["dry-run"] === true, ...result }));
  } finally {
    await handle.close();
  }
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(`backfill-private-artifacts: ${describeError(e)}`);
    process.exit(1);
  },
);
