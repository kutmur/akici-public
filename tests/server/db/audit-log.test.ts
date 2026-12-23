import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { PgAuditLog } from "../../../src/server/db/adapters/audit-log";
import { auditLog } from "../../../src/server/db/schema";
import { describeDrivers, type TestDb } from "./pg-factory";

describeDrivers("PgAuditLog", (driver) => {
  let t: TestDb;
  let log: PgAuditLog;
  beforeAll(async () => {
    t = await driver.create();
    log = new PgAuditLog(t.handle.db);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.handle.db.delete(auditLog);
  });

  it("records entries and lists newest first with a cursor", async () => {
    for (let i = 0; i < 5; i++) {
      await log.record({ actorId: "a1", action: "user.ban", targetType: "user", targetId: `u${i}`, meta: { i } });
    }
    const first = await log.list({ limit: 2 });
    expect(first.items.map((e) => e.targetId)).toEqual(["u4", "u3"]);
    expect(first.items[0]).toMatchObject({ actorId: "a1", action: "user.ban", targetType: "user", meta: { i: 4 } });
    expect(first.nextCursor).not.toBeNull();
    const second = await log.list({ limit: 2, cursor: first.nextCursor ?? undefined });
    expect(second.items.map((e) => e.targetId)).toEqual(["u2", "u1"]);
    const last = await log.list({ limit: 2, cursor: second.nextCursor ?? undefined });
    expect(last.items.map((e) => e.targetId)).toEqual(["u0"]);
    expect(last.nextCursor).toBeNull();
  });

  it("ignores a malformed cursor and caps the page size", async () => {
    await log.record({ actorId: "a1", action: "job.hide", targetType: "job", targetId: "s1" });
    const page = await log.list({ limit: 100_000, cursor: "abc; drop" });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.meta).toEqual({});
  });
});
