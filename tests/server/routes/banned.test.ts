import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeRig, type Booted, type Rig } from "../phase3/support";

let rig: Rig;
let b: Booted;
beforeEach(async () => {
  rig = await makeRig();
  b = await rig.boot();
  await b.c.users.upsertFromAuth({ id: "banned1", email: null });
  await b.c.users.setBanned("banned1", true);
});
afterEach(() => rig.cleanup());

const AS = { authorization: "Bearer fake:banned1", "content-type": "application/json" };
describe("a banned user", () => {
  it("gets 403 BANNED on every route that needs sign-in", async () => {
    const calls: Array<[string, Record<string, string>, unknown]> = [
      [
        "/api/terms/accept",
        {},
        { version: b.c.auth.termsVersion, termsAccepted: true, crossBorderConsent: true, adult: true },
      ],
      ["/api/jobs", {}, { prompt: "Fotosentez nasil calisir?", language: "tr" }],
    ];
    for (const [path, extra, body] of calls) {
      const res = await b.req(path, { method: "POST", headers: { ...AS, ...extra }, body: JSON.stringify(body) });
      expect(res.status, path).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code, path).toBe("BANNED");
    }
  });

  it("can still read /api/me, which reports banned", async () => {
    const res = await b.req("/api/me", { headers: AS });
    expect(res.status).toBe(200);
    const me = (await res.json()) as { user: { banned: boolean } };
    expect(me.user.banned).toBe(true);
  });
});
