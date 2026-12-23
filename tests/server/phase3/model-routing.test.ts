import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Job } from "../../../src/core/ports";
import { PROMPT_VERSION, promptHash } from "../../../src/core/prompt-hash";
import { DEFAULT_VOICE } from "../../../src/shared/voices";
import { createFakeAuthenticator } from "../../../src/server/auth/fake";
import { createApp } from "../../../src/server/http/app";
import { createContainer } from "../../../src/server/container";
import { createLogger } from "../../../src/server/adapters/log";
import { createTestDb } from "../../../src/server/db/testing";
import { closingWith, sandbox, seedTestUser, TEST_USER, testHeaders, withTestAuth } from "../pipeline/helpers";
import { Hold, holdLlm, INPUT, makeRig, newJobId, until, type Rig } from "./support";

const ENV = { SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: "0.05", RECOVERY_STALE_MS: "0" };
const GEMINI = "gemini-3.6-flash";
const DEEPSEEK = "qwen3.8-flash-next";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const ready = async (b: Awaited<ReturnType<Rig["boot"]>>, id: string): Promise<Job> => {
  const job = await b.finish(id);
  await b.c.orchestrator.drain();
  return job;
};

describe("explicit EVREN pick with Gemini available", () => {
  it("makes no Gemini reservation and never calls Gemini", async () => {
    const hold = new Hold();
    const base = await rig.boot(ENV);
    const b = await rig.boot(ENV, { llmFactory: holdLlm(base.c, hold) });
    const res = await b.post({ prompt: INPUT.prompt, language: "tr", model: "glm-5.3" });
    expect(res.status).toBe(202);
    const id = res.json.job!.id;
    await until(() => hold.waiting === 1, "the LLM call");
    expect(await rig.reservations()).toBe(0);
    expect((await b.c.spend.remaining()).usd).toBe(1);
    hold.open();
    expect((await ready(b, id)).status).toBe("ready");
    const row = await b.c.jobStore.get(id);
    expect(row?.cost?.llmProvider).toBe("evren");
    expect(row?.requestedModel).toBe("glm-5.3");
    expect(row?.promptVersion).toBe(`${PROMPT_VERSION}:glm-5.3`);
  });

  it("does not need Gemini capacity at all", async () => {
    const b = await rig.boot({ ...ENV, SPEND_CAP_USD_DAILY: "0" });
    const res = await b.post({ prompt: INPUT.prompt, language: "tr", model: "qwen3.8-flash-next" });
    expect(res.status).toBe(202);
    expect((await ready(b, res.json.job!.id)).status).toBe("ready");
    expect(await rig.reservations()).toBe(0);
  });
});

describe("an explicit Gemini pick while the Gemini cap is reached", () => {
  it("is refused with 409 GEMINI_CAPACITY_REACHED before any debit, reservation or job", async () => {
    const b = await rig.boot({ ...ENV, SPEND_CAP_USD_DAILY: "0" });
    const before = await b.c.ledger.get("system", TEST_USER);
    const res = await b.post({ prompt: INPUT.prompt, language: "tr", model: GEMINI });
    expect(res.status).toBe(409);
    expect((res.json.error as { code: string }).code).toBe("GEMINI_CAPACITY_REACHED");
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
    expect(await rig.reservations()).toBe(0);
    expect(b.c.repository.list()).toHaveLength(0);
    expect((await b.c.jobStore.listMine(TEST_USER, { limit: 10 })).items).toHaveLength(0);
  });

  it("an EVREN pick right after the refusal is accepted and charged once", async () => {
    const b = await rig.boot({ ...ENV, SPEND_CAP_USD_DAILY: "0" });
    const before = await b.c.ledger.get("system", TEST_USER);
    expect((await b.post({ prompt: INPUT.prompt, language: "tr", model: GEMINI })).status).toBe(409);
    const ok = await b.post({ prompt: INPUT.prompt, language: "tr", model: DEEPSEEK });
    expect(ok.status).toBe(202);
    expect((await ready(b, ok.json.job!.id)).status).toBe("ready");
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before - 1);
  });
});

describe("cache key follows the model that actually runs", () => {
  it("stores a capped request without a model under the EVREN model key", async () => {
    const b = await rig.boot({ ...ENV, SPEND_CAP_USD_DAILY: "0" });
    const res = await b.post({ prompt: INPUT.prompt, language: "tr" });
    expect(res.status).toBe(202);
    const id = res.json.job!.id;
    await ready(b, id);
    const row = await b.c.jobStore.get(id);
    expect(row?.requestedModel ?? null).toBeNull();
    expect(row?.promptVersion).toBe(`${PROMPT_VERSION}:${DEFAULT_EVREN_FIRST}`);
    const hash = promptHash(INPUT.prompt);
    expect(await b.c.jobStore.findReadyByPromptHash(hash, PROMPT_VERSION, DEFAULT_VOICE)).toBeNull();
    expect(
      (await b.c.jobStore.findReadyByPromptHash(hash, `${PROMPT_VERSION}:${DEFAULT_EVREN_FIRST}`, DEFAULT_VOICE))?.id,
    ).toBe(id);
  });

  it("stores an uncapped Gemini request under the plain key", async () => {
    const b = await rig.boot(ENV);
    const res = await b.post({ prompt: INPUT.prompt, language: "tr", model: GEMINI });
    const id = res.json.job!.id;
    await ready(b, id);
    const row = await b.c.jobStore.get(id);
    expect(row?.promptVersion).toBe(PROMPT_VERSION);
    expect(row?.requestedModel).toBe(GEMINI);
  });
});

const DEFAULT_EVREN_FIRST = DEEPSEEK;

describe("recovery keeps the requested model", () => {
  it("re-runs a queued explicit EVREN job on EVREN without reserving Gemini", async () => {
    const before = await rig.boot(ENV);
    const id = newJobId();
    await before.c.jobStore.insert(
      { id, input: INPUT, status: "queued", createdAt: Date.now(), updatedAt: Date.now() },
      { quotaKind: "system", ownerId: null, promptVersion: `${PROMPT_VERSION}:glm-5.3`, requestedModel: "glm-5.3" },
    );
    const after = await rig.boot(ENV);
    expect(await after.c.recover()).toEqual({ interrupted: 0, requeued: 1, failedQueued: 0 });
    expect(await rig.reservations()).toBe(0);
    expect((await ready(after, id)).status).toBe("ready");
    const row = await after.c.jobStore.get(id);
    expect(row?.requestedModel).toBe("glm-5.3");
    expect(row?.cost?.llmProvider).toBe("evren");
    expect(row?.promptVersion).toBe(`${PROMPT_VERSION}:glm-5.3`);
  });

  it("fails a queued explicit Gemini job capped after restart with GEMINI_CAPACITY_REACHED and refunds it", async () => {
    const before = await rig.boot(ENV);
    const id = newJobId();
    await before.c.jobStore.insert(
      { id, input: INPUT, status: "queued", createdAt: Date.now(), updatedAt: Date.now() },
      { quotaKind: "system", ownerId: TEST_USER, requestedModel: GEMINI },
    );
    const start = await before.c.ledger.get("system", TEST_USER);
    await before.c.ledger.debit(id, "system", TEST_USER);
    expect(await before.c.ledger.get("system", TEST_USER)).toBe(start - 1);
    const after = await rig.boot({ ...ENV, SPEND_CAP_USD_DAILY: "0" });
    expect(await after.c.recover()).toEqual({ interrupted: 0, requeued: 0, failedQueued: 1 });
    const row = await after.c.jobStore.get(id);
    expect(row?.status).toBe("failed");
    expect(row?.error?.code).toBe("GEMINI_CAPACITY_REACHED");
    expect(row?.cost?.llmProvider).toBeUndefined();
    expect(await after.c.ledger.get("system", TEST_USER)).toBe(start);
    expect(await rig.reservations()).toBe(0);
  });

  it("re-runs a queued job without a model capped after restart on EVREN", async () => {
    const before = await rig.boot(ENV);
    const id = newJobId();
    await before.c.jobStore.insert(
      { id, input: INPUT, status: "queued", createdAt: Date.now(), updatedAt: Date.now() },
      { quotaKind: "system", ownerId: null },
    );
    const after = await rig.boot({ ...ENV, SPEND_CAP_USD_DAILY: "0" });
    expect((await after.c.recover()).requeued).toBe(1);
    await ready(after, id);
    const row = await after.c.jobStore.get(id);
    expect(row?.cost?.llmProvider).toBe("evren");
    expect(await rig.reservations()).toBe(0);
  });
});

describe("two concurrent submits near the Gemini cap", () => {
  it("reserve once; the other explicit Gemini request is refused without a debit", async () => {
    const hold = new Hold();
    const base = await rig.boot(ENV);
    const b = await rig.boot({ ...ENV, SPEND_CAP_USD_DAILY: "0.06" }, { llmFactory: holdLlm(base.c, hold) });
    await b.c.users.upsertFromAuth({ id: "tester2", email: "tester2@fake.local" });
    await b.c.users.acceptTerms("tester2", b.c.auth.termsVersion);
    const body = { prompt: INPUT.prompt, language: "tr", model: GEMINI };
    const balances = async () =>
      (await Promise.all([TEST_USER, "tester2"].map((u) => b.c.ledger.get("system", u)))).reduce((x, y) => x + y, 0);
    const before = await balances();
    const [r1, r2] = await Promise.all([b.post(body), b.post(body, testHeaders("tester2"))]);
    expect([r1.status, r2.status].sort()).toEqual([202, 409]);
    const refused = r1.status === 409 ? r1 : r2;
    const accepted = r1.status === 202 ? r1 : r2;
    expect((refused.json.error as { code: string }).code).toBe("GEMINI_CAPACITY_REACHED");
    expect(await rig.reservations()).toBe(1);
    expect(await balances()).toBe(before - 1);
    hold.open();
    const id = accepted.json.job!.id;
    await ready(b, id);
    expect((await b.c.jobStore.get(id))?.cost?.llmProvider).toBe("gemini");
    expect(await rig.reservations()).toBe(0);
  });
});

describe("spend cap never fails open", () => {
  it("refuses with 503 CAPACITY_EXHAUSTED when EVREN config is invalid and the Gemini cap is zero", async () => {
    const sb = sandbox();
    const db = await createTestDb();
    const logs: string[] = [];
    try {
      const c = await createContainer(
        {
          PGLITE_MEMORY: "1",
          DATA_DIR: sb.dir,
          CLERK_SECRET_KEY: "zz-clerk-secret",
          ALLOW_FAKE_AUTH: "1",
          GEMINI_API_KEY: "zz-gemini-key-0123456789abcdef",
          EVREN_API_KEY: "zz-evren-key-0123456789abcdefg",
          EVREN_MODELS: " , ",
          SPEND_CAP_USD_DAILY: "0",
          QUOTA_DAILY: "10",
        },
        {
          logger: createLogger({ sink: (l) => logs.push(l) }),
          outDir: sb.outDir,
          voiceDir: sb.voiceDir,
          db,
          authenticator: createFakeAuthenticator(),
          moderator: { check: async () => ({ status: "passed" }) },
        },
      );
      sb.containers.push(closingWith(c, db));
      await seedTestUser(c.users, c.auth.termsVersion);
      expect(c.llmCatalog.evrenAvailable).toBe(false);
      expect(logs.some((l) => l.includes("llm.evren_config_invalid"))).toBe(true);
      const app = createApp({ getContainer: () => c, logger: createLogger({ sink: () => {} }) });
      const res = await app.request(
        "/api/jobs",
        withTestAuth({
          method: "POST",
          headers: { "content-type": "application/json", ...testHeaders() },
          body: JSON.stringify({ prompt: INPUT.prompt, language: "tr", model: GEMINI }),
        }),
      );
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("CAPACITY_EXHAUSTED");
      expect(c.repository.list()).toHaveLength(0);
    } finally {
      await sb.cleanup();
    }
  });
});
