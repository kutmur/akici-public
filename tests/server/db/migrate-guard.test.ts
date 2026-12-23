import { describe, expect, it } from "vitest";
import { assertContractTarget, assertMigrationTarget } from "../../../src/server/db/migrate";

describe("assertMigrationTarget", () => {
  it("refuses a hosted or production run without DATABASE_URL", () => {
    expect(() => assertMigrationTarget({ DYNO: "web.1" })).toThrow(/DATABASE_URL/);
    expect(() => assertMigrationTarget({ HEROKU_APP_NAME: "x", DATABASE_URL: "  " })).toThrow(/DATABASE_URL/);
    expect(() => assertMigrationTarget({ NODE_ENV: "production" })).toThrow(/DATABASE_URL/);
    expect(() => assertMigrationTarget({ NODE_ENV: "production", DATABASE_URL: "" })).toThrow(/DATABASE_URL/);
  });
  it("allows hosted runs with a database and local runs without one", () => {
    expect(() => assertMigrationTarget({ DYNO: "release.1", DATABASE_URL: "postgres://u:p@h/db" })).not.toThrow();
    expect(() => assertMigrationTarget({})).not.toThrow();
    expect(() => assertMigrationTarget({ NODE_ENV: "development" })).not.toThrow();
  });
});

describe("assertContractTarget", () => {
  it("refuses to run contract migrations in the Heroku release phase", () => {
    expect(() => assertContractTarget({ DYNO: "release.42", DATABASE_URL: "postgres://u:p@h/db" })).toThrow(
      /release phase/,
    );
  });
  it("allows a one-off dyno, a local run and CI", () => {
    expect(() => assertContractTarget({ DYNO: "run.1", DATABASE_URL: "postgres://u:p@h/db" })).not.toThrow();
    expect(() => assertContractTarget({})).not.toThrow();
  });
});
