import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { PgUserStore } from "../../../src/server/db/adapters/users";
import type { DbHandle } from "../../../src/server/db/client";
import { auditLog, users } from "../../../src/server/db/schema";
import { describeDrivers, type TestDb } from "./pg-factory";

describeDrivers("PgUserStore", (driver) => {
  let t: TestDb;
  let h: DbHandle;
  let store: PgUserStore;
  beforeAll(async () => {
    t = await driver.create({ poolMax: 12 });
    h = t.handle;
    store = new PgUserStore(h.db);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await h.db.delete(users);
  });

  it("upserts idempotently and updates the email", async () => {
    const a = await store.upsertFromAuth({ id: "u1", email: "a@x.io" });
    expect(a).toMatchObject({ id: "u1", email: "a@x.io", role: "user", bannedAt: null });
    expect(a).not.toHaveProperty("inviteRedeemedAt");
    const b = await store.upsertFromAuth({ id: "u1", email: "b@x.io" });
    expect(b.email).toBe("b@x.io");
    expect(b.createdAt).toBe(a.createdAt);
    expect(await h.db.select().from(users)).toHaveLength(1);
    expect(await store.get("u1")).toEqual(b);
    expect(await store.get("nope")).toBeNull();
  });

  it("keeps a known email when the token has none and skips the write when nothing changed", async () => {
    const version = async (): Promise<string> => {
      const r: unknown = await h.db.execute(sql`select xmin::text as v from users where id = 'u1'`);
      const rows = (Array.isArray(r) ? r : (r as { rows: unknown[] }).rows) as Array<{ v: string }>;
      return rows[0]?.v ?? "";
    };
    await store.upsertFromAuth({ id: "u1", email: "a@x.io" });
    const v0 = await version();
    expect((await store.upsertFromAuth({ id: "u1", email: "a@x.io" })).email).toBe("a@x.io");
    expect((await store.upsertFromAuth({ id: "u1", email: null })).email).toBe("a@x.io");
    expect(await version()).toBe(v0);
    expect((await store.upsertFromAuth({ id: "u1", email: "c@x.io" })).email).toBe("c@x.io");
    expect(await version()).not.toBe(v0);
  });

  it("accepts terms, bans and unbans, and sets the role", async () => {
    await store.upsertFromAuth({ id: "u1", email: null });
    await store.acceptTerms("u1", "2026-12");
    expect((await store.get("u1"))?.acceptedTermsVersion).toBe("2026-12");
    expect((await store.get("u1"))?.acceptedTermsAt).not.toBeNull();
    await store.setBanned("u1", true);
    expect((await store.get("u1"))?.bannedAt).not.toBeNull();
    await store.setBanned("u1", false);
    expect((await store.get("u1"))?.bannedAt).toBeNull();
    await store.setRole("u1", "admin");
    expect((await store.get("u1"))?.role).toBe("admin");
  });

  it("writes the audit row in the same transaction as the ban", async () => {
    await h.db.delete(auditLog);
    await store.upsertFromAuth({ id: "u1", email: null });
    const entry = { actorId: "admin1", action: "user.ban", targetType: "user", targetId: "u1" };
    await store.setBannedAudited("u1", true, entry);
    expect((await store.get("u1"))?.bannedAt).not.toBeNull();
    expect((await h.db.select().from(auditLog)).map((r) => r.action)).toEqual(["user.ban"]);
  });

  it("rolls the mutation back when the audit row cannot be written", async () => {
    await h.db.delete(auditLog);
    await store.upsertFromAuth({ id: "u1", email: null });
    const bad = { actorId: "a", action: null as unknown as string, targetType: "user", targetId: "u1" };
    await expect(store.setBannedAudited("u1", true, bad)).rejects.toBeDefined();
    expect((await store.get("u1"))?.bannedAt).toBeNull();
    expect(await h.db.select().from(auditLog)).toHaveLength(0);
  });
});
