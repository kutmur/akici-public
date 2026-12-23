import { afterEach, describe, expect, it } from "vitest";
import type { Logger } from "../../../src/core/ports";
import { createDb, type DbHandle } from "../../../src/server/db/client";
import { loadDbConfig } from "../../../src/server/config";
import { TEST_DATABASE_URL } from "./pg-factory";

interface PoolLike {
  listenerCount(event: string): number;
  emit(event: string, ...args: unknown[]): boolean;
  options: { connectionTimeoutMillis?: number; idleTimeoutMillis?: number; max?: number };
}

const poolOf = (h: DbHandle): PoolLike => (h.native as unknown as { $client: PoolLike }).$client;

let handle: DbHandle | undefined;
afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

const UNREACHABLE = "postgres://user:pw@127.0.0.1:1/none";

describe("createDb node-postgres pool", () => {
  it("registers an error listener and sets connect and idle timeouts", async () => {
    handle = await createDb({
      databaseUrl: UNREACHABLE,
      pgliteMemory: false,
      pgliteDir: "unused",
      poolMax: 3,
      ssl: false,
    });
    const pool = poolOf(handle);
    expect(handle.driver).toBe("pg");
    expect(pool.listenerCount("error")).toBeGreaterThan(0);
    expect(pool.options).toMatchObject({ max: 3, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000 });
  });

  it("logs idle-client errors as db.pool_error without throwing and masks secrets", async () => {
    const warns: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
    const logger: Logger = {
      info() {},
      error() {},
      warn: (msg, fields) => void warns.push({ msg, fields }),
      child: () => logger,
    };
    handle = await createDb(
      { databaseUrl: UNREACHABLE, pgliteMemory: false, pgliteDir: "unused", poolMax: 1, ssl: false },
      { logger },
    );
    expect(() => poolOf(handle!).emit("error", new Error("connection reset password=hunter2-secret"))).not.toThrow();
    expect(warns).toHaveLength(1);
    expect(warns[0]?.msg).toBe("db.pool_error");
    expect(String(warns[0]?.fields?.error)).not.toContain("hunter2-secret");
  });

  it("survives an idle-client error without any logger", async () => {
    handle = await createDb({
      databaseUrl: UNREACHABLE,
      pgliteMemory: false,
      pgliteDir: "unused",
      poolMax: 1,
      ssl: false,
    });
    expect(() => poolOf(handle!).emit("error", new Error("boom"))).not.toThrow();
  });

  it.skipIf(TEST_DATABASE_URL === undefined)(
    "a pool built from TEST_DATABASE_URL has the listener and timeouts",
    async () => {
      handle = await createDb({ ...loadDbConfig({ DATABASE_URL: TEST_DATABASE_URL, DATABASE_SSL: "false" }) });
      const pool = poolOf(handle);
      expect(pool.listenerCount("error")).toBeGreaterThan(0);
      expect(pool.options.connectionTimeoutMillis).toBe(10_000);
      expect(pool.options.idleTimeoutMillis).toBe(30_000);
    },
  );
});
