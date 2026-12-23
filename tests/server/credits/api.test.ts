import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../support/tmp";
import { nullLogger } from "../../../src/server/adapters/log";
import { createContainer, type Container } from "../../../src/server/container";
import { createTestDb } from "../../../src/server/db/testing";
import { closingWith, seedTestUser, withDefaultTestHeaders } from "../pipeline/helpers";
import type { MeResponse } from "../../../src/shared/contracts";
import { createApiHandler } from "../../../src/server/http/router";

let server: Server;
let base = "";
let tmp: ReturnType<typeof tempDir>;

let made: Pick<Container, "close"> | undefined;
async function make(env: Record<string, string> = {}, start = "2"): Promise<Container> {
  const db = await createTestDb();
  const c = await createContainer(
    { FAKE_VENDORS: "1", PGLITE_MEMORY: "1", DATA_DIR: tmp.dir, QUOTA_DAILY: start, ...env },
    { outDir: tmp.dir, voiceDir: tmp.dir, fakeDelayScale: 0, logger: nullLogger, db },
  );
  made = closingWith(c, db);
  await seedTestUser(c.users, c.auth.termsVersion);
  return c;
}

async function serve(c: Container): Promise<void> {
  const handler = withDefaultTestHeaders(createApiHandler({ getContainer: () => c, logger: nullLogger }));
  server = createServer((req, res) => handler(req, res, () => res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const credits = async () => {
  const me = (await (await fetch(`${base}/api/me`)).json()) as MeResponse;
  if (!me.quota) throw new Error("not signed in");
  return { balance: me.quota.balance };
};

beforeEach(() => {
  tmp = tempDir("credits");
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await made?.close();
  made = undefined;
  tmp.cleanup();
});

describe("credits and jobs", () => {
  it("debits on create and returns the balance", async () => {
    await serve(await make());
    const r = await post("/api/jobs", { prompt: "Photosynthesis", language: "en" });
    expect(r.status).toBe(202);
    expect((await r.json()).balance).toBe(1);
    expect((await credits()).balance).toBe(1);
  });

  it("403 INSUFFICIENT_CREDITS without creating a job", async () => {
    await serve(await make({}, "0"));
    const r = await post("/api/jobs", { prompt: "Photosynthesis", language: "en" });
    expect(r.status).toBe(403);
    expect((await r.json()).error.code).toBe("INSUFFICIENT_CREDITS");
    expect((await fetch(`${base}/api/jobs`)).status).toBe(405);
    expect((await credits()).balance).toBe(0);
  });

  it("refunds exactly once when a job fails", async () => {
    await serve(await make({ FAKE_FAIL_STAGE: "tts" }));
    const { job, balance } = await (await post("/api/jobs", { prompt: "Photosynthesis", language: "en" })).json();
    expect(balance).toBe(1);
    for (let i = 0; i < 100 && (await credits()).balance !== 2; i++) await new Promise((r) => setTimeout(r, 25));
    expect((await credits()).balance).toBe(2);
    await new Promise((r) => setTimeout(r, 100));
    expect((await credits()).balance).toBe(2);
    expect(job.id).toBeTruthy();
  });

  it("GET /api/me reports the quota and capacity", async () => {
    await serve(await make({}, "7"));
    const r = await fetch(`${base}/api/me`);
    expect(r.status).toBe(200);
    const me = (await r.json()) as MeResponse;
    expect(me.quota).toMatchObject({ balance: 7, daily: 7 });
    expect(me.capacityLeft).toBe(true);
  });

  it("/api/credits is gone", async () => {
    await serve(await make());
    expect((await fetch(`${base}/api/credits`)).status).toBe(404);
    expect((await post("/api/credits", {})).status).toBe(404);
    expect((await credits()).balance).toBe(2);
  });

  it.each(["/api/credits/card-demo", "/api/credits/x402/starter", "/api/demo/agent-pay"])(
    "POST to removed route %s is 404 and grants nothing",
    async (path) => {
      await serve(await make());
      const r = await post(path, { pack: "starter" });
      expect(r.status).toBe(404);
      expect((await r.json()).error.code).toBe("NOT_FOUND");
      expect((await credits()).balance).toBe(2);
    },
  );
});
