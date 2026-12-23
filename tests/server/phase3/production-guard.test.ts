import { afterEach, describe, expect, it } from "vitest";
import { ConfigError } from "../../../src/core/errors";
import type { StoragePort } from "../../../src/core/ports/storage";
import { nullLogger } from "../../../src/server/adapters/log";
import { createContainer, type Container, type ContainerOverrides } from "../../../src/server/container";
import { createTestDb } from "../../../src/server/db/testing";
import { closingWith, sandbox, type Sandbox } from "../pipeline/helpers";

const SECRET_URL_PASSWORD = "zz-DBPASSWORD-SENTINEL-0123";
const GEMINI = "zz-GEMINI-SENTINEL-0123456789abcdef";
const EVREN = "zz-EVREN-SENTINEL-0123456789abcdefg";
const TAIL = ", or set ALLOW_EPHEMERAL=1 to run without them.";

let sb: Sandbox | undefined;
afterEach(async () => {
  await sb?.cleanup();
  sb = undefined;
});

const AUTH_ENV = {
  CLERK_SECRET_KEY: "zz-clerk-secret",
  CLERK_PUBLISHABLE_KEY: "pk_test_Y2xlcmsuZXhhbXBsZS5jb20k",
  TURNSTILE_SECRET_KEY: "zz-turnstile-secret",
  TURNSTILE_SITE_KEY: "zz-turnstile-site",
  CLERK_AUTHORIZED_PARTIES: "https://app.example.test",
  ALLOW_FAKE_AUTH: "1",
};

async function build(env: Record<string, string>, overrides: ContainerOverrides = {}): Promise<Container> {
  sb ??= sandbox();
  const c = await createContainer(
    { NODE_ENV: "production", PGLITE_MEMORY: "1", DATA_DIR: sb.dir, QUOTA_DAILY: "1000", ...AUTH_ENV, ...env },
    { logger: nullLogger, outDir: sb.outDir, voiceDir: sb.voiceDir, fakeDelayScale: 0, ...overrides },
  );
  sb.containers.push(c);
  return c;
}

async function rejection(p: Promise<unknown>): Promise<ConfigError> {
  const e = await p.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(ConfigError);
  return e as ConfigError;
}

const REAL_KEYS = { GEMINI_API_KEY: GEMINI, EVREN_API_KEY: EVREN };
const stubStorage = {} as StoragePort;

describe("production durability guard", () => {
  it("names STORAGE_DRIVER and DATABASE_URL when production runs on the embedded database and local files", async () => {
    const e = await rejection(build(REAL_KEYS));
    expect(e.message).toBe(`Production needs durable storage: set STORAGE_DRIVER=r2 and DATABASE_URL${TAIL}`);
  });

  it("names only STORAGE_DRIVER when the database is durable but storage is local", async () => {
    const db = await createTestDb();
    try {
      const e = await rejection(
        build({ ...REAL_KEYS, DATABASE_URL: `postgres://u:${SECRET_URL_PASSWORD}@db.example/x` }),
      );
      expect(e.message).toBe(`Production needs durable storage: set STORAGE_DRIVER=r2${TAIL}`);
      const viaOverride = await rejection(build(REAL_KEYS, { db }));
      expect(viaOverride.message).toContain("STORAGE_DRIVER");
      expect(viaOverride.message).not.toContain("DATABASE_URL");
    } finally {
      await db.close();
    }
  });

  it("names only DATABASE_URL when storage is durable but there is no database url", async () => {
    const e = await rejection(build(REAL_KEYS, { storage: stubStorage }));
    expect(e.message).toBe(`Production needs durable storage: set DATABASE_URL${TAIL}`);
  });

  it("never puts an env value into the message", async () => {
    const e = await rejection(
      build({
        ...REAL_KEYS,
        DATABASE_URL: `postgres://u:${SECRET_URL_PASSWORD}@db.example/x`,
        CDN_BASE_URL: "https://cdn.example",
      }),
    );
    for (const value of [SECRET_URL_PASSWORD, GEMINI, EVREN, "db.example", "cdn.example", "postgres://"]) {
      expect(e.message).not.toContain(value);
    }
    expect(sb && e.message.includes(sb.dir)).toBe(false);
  });

  it("is exempt with ALLOW_EPHEMERAL=1", async () => {
    const c = await build({ ...REAL_KEYS, ALLOW_EPHEMERAL: "1" });
    expect(await c.dbHealthy()).toBe(true);
  });

  it("is not exempt with ALLOW_EPHEMERAL other than 1", async () => {
    for (const v of ["0", "true", ""]) {
      const e = await rejection(build({ ...REAL_KEYS, ALLOW_EPHEMERAL: v }));
      expect(e.message).toContain("STORAGE_DRIVER=r2 and DATABASE_URL");
    }
  });

  it("is exempt with FAKE_VENDORS=1", async () => {
    const c = await build({ FAKE_VENDORS: "1" });
    expect(await c.dbHealthy()).toBe(true);
  });

  it("is exempt when both a database and a storage override are supplied", async () => {
    const db = await createTestDb();
    sb ??= sandbox();
    const c = await createContainer(
      { NODE_ENV: "production", PGLITE_MEMORY: "1", DATA_DIR: sb.dir, ...AUTH_ENV, ...REAL_KEYS },
      { logger: nullLogger, outDir: sb.outDir, voiceDir: sb.voiceDir, db, storage: stubStorage },
    );
    sb.containers.push(closingWith(c, db));
    expect(await c.dbHealthy()).toBe(true);
  });

  it("does not apply outside production", async () => {
    for (const nodeEnv of ["development", "test"]) {
      const c = await build({ ...REAL_KEYS, NODE_ENV: nodeEnv });
      expect(await c.dbHealthy()).toBe(true);
      await c.close();
    }
  });
});
