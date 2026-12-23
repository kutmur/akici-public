import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nullLogger } from "../../../src/server/adapters/log";
import { createApp } from "../../../src/server/http/app";
import { fakeContainer, sandbox, testHeaders, withTestAuth, type Sandbox } from "../pipeline/helpers";
import { tempDir } from "../../support/tmp";

let sb: Sandbox;
let web: { dir: string; cleanup(): void };
beforeEach(() => {
  sb = sandbox();
  web = tempDir("spa");
  writeFileSync(join(web.dir, "index.html"), "<!doctype html><title>spa</title>");
});
afterEach(async () => {
  await sb.cleanup();
  web.cleanup();
});

describe("removed invite routes on the full app", () => {
  it("answer a JSON 404 for admins and users, never the SPA shell", async () => {
    const c = await fakeContainer(sb, { ADMIN_USER_IDS: "tester" });
    const app = createApp({ getContainer: () => c, logger: nullLogger, staticDir: web.dir });
    const json = { "content-type": "application/json", ...testHeaders() };
    const calls: Array<[string, RequestInit]> = [
      ["/api/invites/redeem", { method: "POST", headers: json, body: JSON.stringify({ code: "AKICI-AAAA-BBBB" }) }],
      ["/api/admin/invites", { method: "GET", headers: testHeaders() }],
      ["/api/admin/invites", { method: "POST", headers: json, body: JSON.stringify({ uses: 3 }) }],
    ];
    for (const [path, init] of calls) {
      const res = await app.request(path, withTestAuth(init));
      expect(res.status, `${init.method} ${path}`).toBe(404);
      expect(res.headers.get("content-type") ?? "", path).toContain("application/json");
      const text = await res.text();
      expect(text).not.toContain("<!doctype html>");
      expect((JSON.parse(text) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
    }
  });
});
