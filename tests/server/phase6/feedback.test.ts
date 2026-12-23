import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FeedbackResponse, MineResponse, MyFeedbackResponse } from "../../../src/shared/contracts";
import { makeRig, TEST_USER, type Rig } from "../phase3/support";
import { boot5, jsonInit, seed, setLimiter, signUp } from "../phase5/support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const ANON = { authorization: "" };
const put = (headers: Record<string, string>, body?: unknown): RequestInit => jsonInit(headers, body, "PUT");

describe("PUT/GET /api/a/:slug/feedback", () => {
  it("anonymous callers get 401", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const url = `/api/a/${job.slug}/feedback`;
    expect((await b.req(url, put(ANON, { rating: 5 }))).status).toBe(401);
    expect((await b.req(url, { headers: ANON })).status).toBe(401);
  });

  it("unknown, malformed, deleted and non-viewable items are 404", async () => {
    const b = await boot5(rig);
    const eve = await signUp(b, "eve");
    const body = { rating: 5 };
    expect((await b.req("/api/a/nope/feedback", put(eve, body))).status).toBe(404);
    expect((await b.req("/api/a/nope/feedback", { headers: eve })).status).toBe(404);
    const unknown = "a".repeat(12);
    expect((await b.req(`/api/a/${unknown}/feedback`, put(eve, body))).status).toBe(404);

    const deleted = await seed(b, { owner: "eve" });
    await b.c.jobStore.softDelete(deleted.id, "eve");
    expect((await b.req(`/api/a/${deleted.slug}/feedback`, put(eve, body))).status).toBe(404);
    expect((await b.req(`/api/a/${deleted.slug}/feedback`, { headers: eve })).status).toBe(404);

    const unlisted = await seed(b, { visibility: "unlisted" });
    expect((await b.req(`/api/a/${unlisted.slug}/feedback`, put(eve, body))).status).toBe(404);
    expect((await b.req(`/api/a/${unlisted.slug}/feedback`, { headers: eve })).status).toBe(404);
    expect(await b.c.feedback.get(unlisted.id, "eve")).toBeNull();
  });

  it("non-owners get 404 on unlisted, private, flagged and pending items for GET and PUT", async () => {
    const b = await boot5(rig);
    const eve = await signUp(b, "eve");
    const hidden = [
      await seed(b, { visibility: "unlisted" }),
      await seed(b, { visibility: "private" }),
      await seed(b, { moderation: "flagged" }),
      await seed(b, { moderation: "pending" }),
    ];
    for (const job of hidden) {
      const url = `/api/a/${job.slug}/feedback`;
      expect((await b.req(url, { headers: eve })).status, `GET ${job.slug}`).toBe(404);
      expect((await b.req(url, put(eve, { rating: 5 }))).status, `PUT ${job.slug}`).toBe(404);
      expect(await b.c.feedback.get(job.id, "eve")).toBeNull();
    }
    expect(await b.c.feedback.reportRows()).toEqual([]);
  });

  it("rejects an oversized body with 413 and stores nothing", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const res = await b.req(`/api/a/${job.slug}/feedback`, put({}, { rating: 5, comment: "x".repeat(20 * 1024) }));
    expect(res.status).toBe(413);
    expect(await b.c.feedback.get(job.id, TEST_USER)).toBeNull();
  });

  it("GET is isolated per user", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const alice = await signUp(b, "alice");
    const bob = await signUp(b, "bob");
    const url = `/api/a/${job.slug}/feedback`;
    await b.req(url, put(alice, { rating: 8, tags: ["voice"], comment: "mine" }));
    const bobGet = (await (await b.req(url, { headers: bob })).json()) as MyFeedbackResponse;
    expect(bobGet).toEqual({ feedback: null });
    const aliceGet = (await (await b.req(url, { headers: alice })).json()) as MyFeedbackResponse;
    expect(aliceGet.feedback).toMatchObject({ rating: 8, comment: "mine" });
    await b.req(url, put(bob, { rating: 1 }));
    const aliceAgain = (await (await b.req(url, { headers: alice })).json()) as MyFeedbackResponse;
    expect(aliceAgain.feedback?.rating).toBe(8);
  });

  it("PUT is a full replace: omitted tags and comment become empty", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const eve = await signUp(b, "eve");
    const url = `/api/a/${job.slug}/feedback`;
    await b.req(url, put(eve, { rating: 4, tags: ["clarity", "voice"], comment: "first" }));
    const res = await b.req(url, put(eve, { rating: 6 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ rating: 6, tags: [], comment: null });
    const got = (await (await b.req(url, { headers: eve })).json()) as MyFeedbackResponse;
    expect(got.feedback).toMatchObject({ rating: 6, tags: [], comment: null });
  });

  it("invalid input is 400 with INVALID_INPUT", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const eve = await signUp(b, "eve");
    const url = `/api/a/${job.slug}/feedback`;
    const bad: unknown[] = [
      {},
      { rating: "5" },
      { rating: 5.5 },
      { rating: -1 },
      { rating: 11 },
      { rating: 5, tags: "clarity" },
      { rating: 5, tags: ["nope"] },
      { rating: 5, tags: ["clarity", "clarity"] },
      { rating: 5, comment: 7 },
      { rating: 5, comment: "x".repeat(1001) },
    ];
    for (const body of bad) {
      const res = await b.req(url, put(eve, body));
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
    }
    const notObject = await b.req(url, { ...put(eve), body: "[1]" });
    expect(notObject.status).toBe(400);
    expect(await b.c.feedback.get(job.id, "eve")).toBeNull();
  });

  it("the owner and a non-owner viewer can rate a public item", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const url = `/api/a/${job.slug}/feedback`;
    const ownerRes = await b.req(url, put({}, { rating: 7, tags: ["clarity"], comment: "  nice  " }));
    expect(ownerRes.status).toBe(200);
    const saved = (await ownerRes.json()) as FeedbackResponse;
    expect(saved).toMatchObject({ rating: 7, tags: ["clarity"], comment: "nice" });
    expect(await b.c.feedback.get(job.id, TEST_USER)).toEqual(saved);

    const eve = await signUp(b, "eve");
    const eveRes = await b.req(url, put(eve, { rating: 2 }));
    expect(eveRes.status).toBe(200);
    expect(await eveRes.json()).toMatchObject({ rating: 2, tags: [], comment: null });
    expect((await b.c.feedback.get(job.id, TEST_USER))?.rating).toBe(7);
  });

  it("the owner can rate a private ready item", async () => {
    const b = await boot5(rig);
    const job = await seed(b, { visibility: "private" });
    expect((await b.req(`/api/a/${job.slug}/feedback`, put({}, { rating: 0 }))).status).toBe(200);
  });

  it("GET reflects the PUT, including an update", async () => {
    const b = await boot5(rig);
    const job = await seed(b, {});
    const eve = await signUp(b, "eve");
    const url = `/api/a/${job.slug}/feedback`;
    const empty = (await (await b.req(url, { headers: eve })).json()) as MyFeedbackResponse;
    expect(empty).toEqual({ feedback: null });
    await b.req(url, put(eve, { rating: 3, tags: ["length"], comment: "long" }));
    const first = (await (await b.req(url, { headers: eve })).json()) as MyFeedbackResponse;
    expect(first.feedback).toMatchObject({ rating: 3, tags: ["length"], comment: "long" });
    await b.req(url, put(eve, { rating: 9, comment: null }));
    const second = (await (await b.req(url, { headers: eve })).json()) as MyFeedbackResponse;
    expect(second.feedback).toMatchObject({ rating: 9, tags: [], comment: null });
    expect(await b.c.feedback.reportRows()).toHaveLength(1);
  });

  it("is rate limited per user", async () => {
    const b = await boot5(rig);
    setLimiter(b.c, "feedback", 2);
    const job = await seed(b, {});
    const eve = await signUp(b, "eve");
    const url = `/api/a/${job.slug}/feedback`;
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await b.req(url, put(eve, { rating: i }))).status);
    expect(statuses).toEqual([200, 200, 429]);
    const limited = await b.req(url, put(eve, { rating: 4 }));
    expect(limited.status).toBe(429);
    const retry = Number(limited.headers.get("retry-after"));
    expect(Number.isInteger(retry)).toBe(true);
    expect(retry).toBeGreaterThan(0);
    const other = await signUp(b, "bob");
    expect((await b.req(url, put(other, { rating: 1 }))).status).toBe(200);
  });
});

describe("GET /api/jobs/mine voice", () => {
  it("includes each item's voice", async () => {
    const b = await boot5(rig);
    const a = await seed(b, { voice: "kaan", createdAt: Date.parse("2026-12-06T10:00:00Z") });
    const c = await seed(b, { voice: "deniz", createdAt: Date.parse("2026-12-06T11:00:00Z") });
    const res = (await (await b.req("/api/jobs/mine")).json()) as MineResponse;
    const voices = new Map(res.items.map((i) => [i.slug, i.voice]));
    expect(voices.get(a.slug)).toBe("kaan");
    expect(voices.get(c.slug)).toBe("deniz");
  });
});
