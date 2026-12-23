import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("migrate-cli", () => {
  it("exits non-zero naming DATABASE_URL when hosted without a database", () => {
    const res = spawnSync(resolve("node_modules/.bin/vite-node"), ["src/server/db/migrate-cli.ts"], {
      encoding: "utf8",
      env: { ...process.env, DYNO: "web.1", NODE_ENV: "production", DATABASE_URL: "" },
      timeout: 60_000,
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("DATABASE_URL");
    expect(res.stdout).not.toContain("migrations applied");
  });
});
