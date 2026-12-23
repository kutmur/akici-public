import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthUnavailableError } from "../../../src/core/errors";
import type { AuthUser, Authenticator } from "../../../src/core/ports/auth";
import type { Visibility } from "../../../src/core/ports/job-store";
import type { ConfiguredTurnstileVerifier } from "../../../src/server/abuse/turnstile";
import { jobs } from "../../../src/server/db/schema";
import { makeRig, TEST_USER, type Booted, type Rig } from "../phase3/support";
import { boot5, jsonInit, seed, signUp, trustedReporter } from "./support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const ADMIN = { authorization: "Bearer fake:boss" };

const codeOf = async (r: Response): Promise<string> => ((await r.json()) as { error: { code: string } }).error.code;

async function reportBurst(b: Booted, slug: string, ids: readonly string[]): Promise<number[]> {
  const statuses: number[] = [];
  for (const id of ids) {
    const r = await b.req(`/api/a/${slug}/report`, jsonInit(await trustedReporter(rig, b, id), { reason: "spam" }));
    statuses.push(r.status);
  }
  return statuses;
}

describe("admin restore window", () => {
  it("an auto-unlist attempt made once restore has made the job public is refused because it is already reviewed", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    const job = await seed(b, {});
    expect(await reportBurst(b, job.slug, ["w1", "w2", "w3"])).toEqual([204, 204, 204]);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");

    const store = b.c.jobStore;
    const original = store.setVisibility.bind(store);
    const raced: boolean[] = [];
    const openReportsAtPublic: number[] = [];
    vi.spyOn(store, "setVisibility").mockImplementation(async (id, visibility: Visibility, opts) => {
      const result = await original(id, visibility, opts);
      if (id === job.id && visibility === "public" && opts === undefined) {
        openReportsAtPublic.push((await b.c.reports.listOpen({ limit: 50 })).items.length);
        raced.push(await original(job.id, "unlisted", { onlyIf: "public", onlyUnreviewed: true }));
      }
      return result;
    });

    expect((await b.req(`/api/admin/jobs/${job.slug}/restore`, { method: "POST", headers: ADMIN })).status).toBe(204);
    expect(raced).toEqual([false]);
    expect(openReportsAtPublic).toEqual([0]);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("public");
    const [row] = await rig.db.db.select({ reviewedAt: jobs.adminReviewedAt }).from(jobs).where(eq(jobs.id, job.id));
    expect(row?.reviewedAt).toBeInstanceOf(Date);
  });

  it("after a full restore a new report burst leaves the job public", async () => {
    const b = await boot5(rig, { ADMIN_USER_IDS: "boss" });
    await signUp(b, "boss");
    const job = await seed(b, {});
    await reportBurst(b, job.slug, ["x1", "x2", "x3"]);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");
    expect((await b.req(`/api/admin/jobs/${job.slug}/restore`, { method: "POST", headers: ADMIN })).status).toBe(204);

    expect(await reportBurst(b, job.slug, ["y1", "y2", "y3", "y4"])).toEqual([204, 204, 204, 204]);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("public");
    expect(b.logs.filter((l) => l.includes("report.auto_unlisted"))).toHaveLength(1);
  });
});

describe("auto-unlist audit write failure", () => {
  it("still answers 204, unlists the job and logs report.audit_write_failed", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const record = vi.spyOn(b.c.audit, "record").mockRejectedValue(new Error("audit table unavailable"));
    expect(await reportBurst(b, job.slug, ["f1", "f2", "f3"])).toEqual([204, 204, 204]);
    expect(record).toHaveBeenCalledTimes(1);
    expect((await b.c.jobStore.get(job.id))?.visibility).toBe("unlisted");
    const failed = b.logs.filter((l) => l.includes("report.audit_write_failed"));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toContain(job.slug);
    expect(failed[0]).not.toContain("audit table unavailable");
  });
});

describe("report Turnstile fail-open", () => {
  it("accepts the report with 204 and logs turnstile.fail_open when the verifier is unavailable", async () => {
    const turnstile: ConfiguredTurnstileVerifier = { failOpen: true, verify: async () => "unavailable" };
    const b = await boot5(rig, {}, { turnstile });
    const job = await seed(b, {});
    const eve = await signUp(b, "eve");
    const r = await b.req(`/api/a/${job.slug}/report`, jsonInit(eve, { reason: "spam" }));
    expect(r.status).toBe(204);
    const open = b.logs.filter((l) => l.includes("turnstile.fail_open"));
    expect(open).toHaveLength(1);
    expect(open[0]).toContain("eve");
    expect((await b.c.reports.listOpen({ limit: 50 })).items).toHaveLength(1);
  });

  it("an invalid token is still refused with 403 while failing open", async () => {
    const turnstile: ConfiguredTurnstileVerifier = { failOpen: true, verify: async () => "invalid" };
    const b = await boot5(rig, {}, { turnstile });
    const job = await seed(b, {});
    const eve = await signUp(b, "eve");
    const r = await b.req(`/api/a/${job.slug}/report`, jsonInit(eve, { reason: "spam" }));
    expect(r.status).toBe(403);
    expect(await codeOf(r)).toBe("TURNSTILE_FAILED");
    expect(b.logs.some((l) => l.includes("turnstile.fail_open"))).toBe(false);
  });
});

function sessionAs(user: Omit<AuthUser, "id">): Authenticator {
  return { verify: async () => ({ id: TEST_USER, ...user }) };
}

const unavailableAuth: Authenticator = {
  verify: async () => {
    throw new AuthUnavailableError();
  },
};

const GATES: ReadonlyArray<{ name: string; auth: Authenticator; status: number; code: string }> = [
  {
    name: "an unverified email",
    auth: sessionAs({ email: "tester@example.com", emailVerified: false }),
    status: 403,
    code: "EMAIL_UNVERIFIED",
  },
  {
    name: "a verified disposable email",
    auth: sessionAs({ email: "tester@mailinator.com", emailVerified: true }),
    status: 403,
    code: "EMAIL_DISPOSABLE",
  },
  {
    name: "an unknown verification status",
    auth: sessionAs({ email: "tester@example.com", emailVerified: null }),
    status: 503,
    code: "AUTH_UNAVAILABLE",
  },
  { name: "an unavailable verifier", auth: unavailableAuth, status: 503, code: "AUTH_UNAVAILABLE" },
];

describe("report and feedback email gates", () => {
  for (const gate of GATES) {
    it(`POST report answers ${gate.status} ${gate.code} for ${gate.name} and stores nothing`, async () => {
      const b = await boot5(rig, {}, { authenticator: gate.auth });
      await signUp(b, "someone");
      const job = await seed(b, { owner: "someone" });
      const r = await b.req(`/api/a/${job.slug}/report`, jsonInit({}, { reason: "spam" }));
      expect(r.status).toBe(gate.status);
      expect(await codeOf(r)).toBe(gate.code);
      expect((await b.c.reports.listOpen({ limit: 50 })).items).toEqual([]);
    });

    it(`PUT feedback answers ${gate.status} ${gate.code} for ${gate.name} and stores nothing`, async () => {
      const b = await boot5(rig, {}, { authenticator: gate.auth });
      await signUp(b, "someone");
      const job = await seed(b, { owner: "someone" });
      const r = await b.req(`/api/a/${job.slug}/feedback`, jsonInit({}, { rating: 5 }, "PUT"));
      expect(r.status).toBe(gate.status);
      expect(await codeOf(r)).toBe(gate.code);
      expect(await b.c.feedback.get(job.id, TEST_USER)).toBeNull();
    });
  }

  it("a verified permanent email can report and leave feedback", async () => {
    const b = await boot5(rig, {}, { authenticator: sessionAs({ email: "tester@example.com", emailVerified: true }) });
    await signUp(b, "someone");
    const job = await seed(b, { owner: "someone" });
    expect((await b.req(`/api/a/${job.slug}/report`, jsonInit({}, { reason: "spam" }))).status).toBe(204);
    expect((await b.req(`/api/a/${job.slug}/feedback`, jsonInit({}, { rating: 5 }, "PUT"))).status).toBe(200);
  });
});
