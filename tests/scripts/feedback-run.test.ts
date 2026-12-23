import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PgFeedbackStore } from "../../src/server/db/adapters/feedback-store";
import { PgJobStore } from "../../src/server/db/adapters/job-store";
import { jobs } from "../../src/server/db/schema";
import { runFeedbackReport } from "../../scripts/feedback/run";
import { seedUser, type TestDb } from "../server/db/pg-factory";
import { createTestDb } from "../../src/server/db/testing";
import { eq } from "drizzle-orm";

let handle: Awaited<ReturnType<typeof createTestDb>>;
let dir: string;
let t: TestDb | null = null;

beforeAll(async () => {
  handle = await createTestDb();
  t = { handle, close: () => handle.close() };
  dir = await mkdtemp(path.join(tmpdir(), "feedback-run-"));
  await seedUser(handle.db, "owner");
});

afterAll(async () => {
  await t?.close();
  await rm(dir, { recursive: true, force: true });
});

it("seeds jobs and feedback, writes the markdown report with breakdowns", async () => {
  const jobStore = new PgJobStore(handle.db);
  const store = new PgFeedbackStore(handle.db);
  const mk = async (voice: "ece" | "kaan", title: string, model: string): Promise<string> => {
    const id = randomUUID();
    const now = Date.now();
    await jobStore.insert(
      { id, input: { prompt: "p", language: "auto" }, status: "ready", createdAt: now, updatedAt: now },
      { quotaKind: "system", ownerId: "owner", voice },
    );
    await handle.db.update(jobs).set({ title, llmModel: model, promptVersion: "pv-test" }).where(eq(jobs.id, id));
    return id;
  };
  const a = await mk("ece", "Alpha topic", "model-a");
  const b = await mk("kaan", "Beta topic", "model-b");
  await store.upsert(a, "u1", { rating: 9, tags: ["clarity"], comment: "great" });
  await store.upsert(b, "u1", { rating: 2, tags: ["voice"], comment: "bad voice" });

  const now = new Date("2026-12-10T12:00:00.000Z");
  const file = await runFeedbackReport({ db: handle.db, outDir: dir, now });
  expect(file).toBe(path.join(dir, "feedback-2026-12-10.md"));
  const md = await readFile(file, "utf8");
  expect(md).toContain("Total feedback: 2");
  expect(md).toContain("## Breakdowns");
  expect(md).toContain("### By prompt version");
  expect(md).toContain("pv-test");
  expect(md).toContain("### By LLM model");
  expect(md).toContain("model-a");
  expect(md).toContain("model-b");
  expect(md).toContain("### By voice");
  expect(md).toContain("kaan");
  expect(md).toContain("## Tags");
  expect(md).toContain("clarity");
  expect(md).toContain("## Lowest rated");
  expect(md).toContain("Beta topic");
  expect(md).toContain("bad voice");

  const future = await runFeedbackReport({
    db: handle.db,
    since: new Date("2099-01-01T00:00:00.000Z"),
    outDir: dir,
    now,
  });
  expect(await readFile(future, "utf8")).toContain("No feedback yet");
});

it("names the file by the Istanbul day", async () => {
  const late = new Date("2026-12-10T22:30:00.000Z");
  const file = await runFeedbackReport({ db: handle.db, outDir: dir, now: late });
  expect(file).toBe(path.join(dir, "feedback-2026-12-11.md"));
});
