import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../support/tmp";
import { nullLogger } from "../../../src/server/adapters/log";
import type { CreditLedger } from "../../../src/core/ports/credit-ledger";
import { FileCreditLedger } from "../../../src/server/adapters/fs/credit-ledger";
import { createTestDb } from "../../../src/server/db/testing";
import { closingWith, seedTestUser, settled, withDefaultTestHeaders } from "../pipeline/helpers";
import { createContainer } from "../../../src/server/container";
import { createApiHandler } from "../../../src/server/http/router";

let server: Server;
let base = "";
let tmp: ReturnType<typeof tempDir>;

type Container = Awaited<ReturnType<typeof createContainer>>;
let owned: Array<{ close(): Promise<unknown> }> = [];

const ID = {
  old: "00000000-0000-4000-8000-00000000000a",
  new: "00000000-0000-4000-8000-00000000000b",
  a: "00000000-0000-4000-8000-00000000000c",
  q: "00000000-0000-4000-8000-00000000000d",
  f: "00000000-0000-4000-8000-00000000000e",
};

async function seed(
  c: Container,
  id: string,
  prompt: string,
  language: "auto" | "tr" | "en" = "tr",
  createdAt = 1000,
  status: "ready" | "failed" | "queued" = "ready",
) {
  await c.jobStore.insert(
    { id, input: { prompt, language }, status: "queued", createdAt, updatedAt: createdAt },
    { quotaKind: "system", moderationStatus: "passed" },
  );
  if (status === "queued") return;
  await c.jobStore.update(id, {
    status,
    title: "T " + id,
    durationS: 5,
    artifactPrefix: `jobs/${id}`,
    updatedAt: createdAt + 1,
  });
}

async function start(env: Record<string, string> = {}, ledger?: CreditLedger) {
  const db = await createTestDb();
  const c = await createContainer(
    {
      FAKE_VENDORS: "1",
      EVREN_API_KEY: "sk-test-1",
      PGLITE_MEMORY: "1",
      DATA_DIR: tmp.dir,
      ...env,
    },
    { outDir: tmp.dir, voiceDir: tmp.dir, fakeDelayScale: 0, logger: nullLogger, db, ledger },
  );
  owned.push(closingWith(c, db));
  await seedTestUser(c.users, c.auth.termsVersion);
  const handler = withDefaultTestHeaders(createApiHandler({ getContainer: () => c, logger: nullLogger }));
  server = createServer((req, res) => handler(req, res, () => res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return c;
}

const jobDirs = () =>
  readdirSync(tmp.dir)
    .filter((n) => !n.startsWith("fake-"))
    .sort();

const post = (prompt: string, language = "auto") =>
  fetch(`${base}/api/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt, language }),
  });

beforeEach(() => {
  tmp = tempDir("cache");
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await Promise.all(owned.map((c) => c.close()));
  owned = [];
  tmp.cleanup();
});

describe("exact-prompt cache", () => {
  it("hit returns the newest existing ready job without a new job dir", async () => {
    const c = await start();
    await seed(c, ID.old, "Fotosentez nasil calisir?", "tr", 1000);
    await seed(c, ID.new, "Fotosentez nasil calisir?", "tr", 2000);
    const before = jobDirs();
    const res = await post("  Fotosentez nasil calisir?  ");
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.cached).toBe(true);
    expect(body.cacheMode).toBe("hit");
    expect(body.slug).toBe((await c.jobStore.get(ID.new))?.slug);
    expect(body.job).toBeUndefined();
    expect(c.repository.list()).toHaveLength(0);
    expect(jobDirs()).toEqual(before);
  });

  it("misses on any difference and starts a normal job", async () => {
    const c = await start();
    await seed(c, ID.a, "Fotosentez nasil calisir?");
    for (const p of ["Fotosentez nasil olur", "Fotosentez nasil calisiyor?"]) {
      const body = await (await post(p)).json();
      expect(body.cached).toBeUndefined();
      expect(body.job.id).not.toBe(ID.a);
      await settled(c, body.job.id);
      await c.orchestrator.drain();
    }
  });

  it("matches on the normalized prompt (case and whitespace folded)", async () => {
    const c = await start();
    await seed(c, ID.a, "Fotosentez nasil calisir?");
    const body = await (await post("  FOTOSENTEZ   nasil calisir.  ")).json();
    expect(body.cached).toBe(true);
    expect(body.slug).toBe((await c.jobStore.get(ID.a))?.slug);
  });

  it("language must match unless auto", async () => {
    const c = await start();
    await seed(c, ID.a, "Photosynthesis explained", "en");
    expect((await (await post("Photosynthesis explained", "en")).json()).cached).toBe(true);
    expect((await (await post("Photosynthesis explained", "tr")).json()).cached).toBeUndefined();
  });

  it("AKICI_PROMPT_CACHE=0 disables it", async () => {
    const c = await start({ AKICI_PROMPT_CACHE: "0" });
    await seed(c, ID.a, "Fotosentez nasil calisir?");
    const body = await (await post("Fotosentez nasil calisir?")).json();
    expect(body.cached).toBeUndefined();
    expect(body.job.id).not.toBe(ID.a);
  });

  it("debits 1 per hit by default, 0 with AKICI_CACHE_CHARGE=0", async () => {
    const c = await start({}, new FileCreditLedger(join(tmp.dir, "credits.json"), 5));
    await seed(c, ID.a, "Fotosentez nasil calisir?");
    const start0 = await c.ledger.get();
    expect((await (await post("Fotosentez nasil calisir?")).json()).balance).toBe(start0 - 1);
    expect((await (await post("Fotosentez nasil calisir?")).json()).balance).toBe(start0 - 2);
  });

  it("charge 0 does not debit", async () => {
    const c = await start({ AKICI_CACHE_CHARGE: "0" });
    await seed(c, ID.a, "Fotosentez nasil calisir?");
    const b0 = await c.ledger.get();
    const body = await (await post("Fotosentez nasil calisir?")).json();
    expect(body.cached).toBe(true);
    expect(body.balance).toBe(b0);
    expect(await c.ledger.get()).toBe(b0);
  });

  it("/api/me shows the charged credit after a hit with AKICI_CACHE_CHARGE=1 and none with 0", async () => {
    const me = async () => {
      const q = ((await (await fetch(`${base}/api/me`)).json()) as { quota: { balance: number; daily: number } }).quota;
      return q.daily - q.balance;
    };
    await start({ AKICI_CACHE_CHARGE: "1", QUOTA_DAILY: "5" }).then((c) => seed(c, ID.a, "Fotosentez nasil calisir?"));
    expect(await me()).toBe(0);
    expect((await (await post("Fotosentez nasil calisir?")).json()).balance).toBe(4);
    expect(await me()).toBe(1);
  });

  it("/api/me shows no usage after a hit with AKICI_CACHE_CHARGE=0", async () => {
    const me = async () => {
      const q = ((await (await fetch(`${base}/api/me`)).json()) as { quota: { balance: number; daily: number } }).quota;
      return q.daily - q.balance;
    };
    await start({ AKICI_CACHE_CHARGE: "0", QUOTA_DAILY: "5" }).then((c) => seed(c, ID.a, "Fotosentez nasil calisir?"));
    expect((await (await post("Fotosentez nasil calisir?")).json()).cached).toBe(true);
    expect(await me()).toBe(0);
  });

  it("rows that are not ready never hit", async () => {
    const c = await start();
    await seed(c, ID.q, "Konu bir", "tr", 1, "queued");
    await seed(c, ID.f, "Konu bir", "tr", 2, "failed");
    expect((await (await post("Konu bir")).json()).cached).toBeUndefined();
  });

  it("a cache hit costs nothing under the daily quota (no job row is created)", async () => {
    const c = await start({ QUOTA_DAILY: "2" });
    await seed(c, ID.a, "Fotosentez nasil calisir?");
    const before = await c.ledger.get();
    const body = await (await post("Fotosentez nasil calisir?")).json();
    expect(body.cached).toBe(true);
    expect(await c.ledger.get()).toBe(before);
  });
});
