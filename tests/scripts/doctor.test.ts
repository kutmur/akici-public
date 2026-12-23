import { describe, expect, it } from "vitest";
import {
  checkClerk,
  checkDatabase,
  checkEnvNames,
  checkEvren,
  checkFfmpeg,
  checkGemini,
  checkStorage,
  checkTurnstile,
  exitCodeOf,
  formatResults,
  runDoctor,
  type DoctorDeps,
  type DoctorEnv,
} from "../../scripts/doctor";

const b64 = (s: string): string => Buffer.from(s).toString("base64");
const PK_TEST = `pk_test_${b64("one-shiner-8224.clerk.accounts.dev$")}`;
const PK_LIVE = `pk_live_${b64("clerk.example.com$")}`;

const json = (v: unknown, status = 200): Response =>
  new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

function deps(env: DoctorEnv = {}, over: Partial<DoctorDeps> = {}): DoctorDeps {
  return {
    env,
    fetch: (async () => json({})) as unknown as typeof fetch,
    fs: { existsSync: () => false, readFileSync: () => "" },
    pidAlive: () => false,
    ffmpeg: { available: async () => true, version: async () => "ffmpeg version 7" },
    db: { probePostgres: async () => ({ migrations: true }), probePglite: async () => {} },
    gemini: { getModel: async () => ({ status: "found" }) },
    timeoutMs: 200,
    ...over,
  };
}

describe("checkFfmpeg", () => {
  it("passes with the version line", async () => {
    expect(await checkFfmpeg(deps())).toMatchObject({ level: "PASS", message: "ffmpeg version 7" });
  });
  it("warns in dev and fails in production when missing, with the rebuild hint", async () => {
    const missing = { ffmpeg: { available: async () => false, version: async () => undefined } };
    const dev = await checkFfmpeg(deps({}, missing));
    expect(dev.level).toBe("WARN");
    expect(dev.hint).toBe("npm rebuild ffmpeg-static (installed with --ignore-scripts?)");
    expect((await checkFfmpeg(deps({ NODE_ENV: "production" }, missing))).level).toBe("FAIL");
  });
  it("treats a failing -version as missing", async () => {
    const r = await checkFfmpeg(
      deps(
        {},
        {
          ffmpeg: {
            available: async () => true,
            version: async () => {
              throw new Error("spawn");
            },
          },
        },
      ),
    );
    expect(r.level).toBe("WARN");
  });
});

describe("checkDatabase", () => {
  const PG = { DATABASE_URL: "postgres://u:pw@localhost:5432/db" };
  it("Postgres: passes with migrations, fails without", async () => {
    expect((await checkDatabase(deps(PG))).level).toBe("PASS");
    const r = await checkDatabase(
      deps(PG, { db: { probePostgres: async () => ({ migrations: false }), probePglite: async () => {} } }),
    );
    expect(r.level).toBe("FAIL");
    expect(r.message).toContain("migrations");
  });
  it("Postgres: a probe error fails without leaking the password", async () => {
    const r = await checkDatabase(
      deps(PG, {
        db: {
          probePostgres: async () => {
            throw new Error("connect ECONNREFUSED");
          },
          probePglite: async () => {},
        },
      }),
    );
    expect(r.level).toBe("FAIL");
    expect(r.message).not.toContain("pw@");
  });
  it("Postgres: times out", async () => {
    const r = await checkDatabase(
      deps(PG, { timeoutMs: 20, db: { probePostgres: () => new Promise(() => {}), probePglite: async () => {} } }),
    );
    expect(r.level).toBe("FAIL");
    expect(r.message).toContain("timed out");
  });
  it("PGlite: memory and missing directory pass", async () => {
    expect((await checkDatabase(deps({ PGLITE_MEMORY: "1" }))).level).toBe("PASS");
    expect((await checkDatabase(deps({ DATA_DIR: "d" }))).message).toContain("does not exist");
  });
  it("PGlite: a lock held by a live pid warns instead of opening", async () => {
    let opened = false;
    const r = await checkDatabase(
      deps(
        { DATA_DIR: "d" },
        {
          fs: { existsSync: () => true, readFileSync: () => "4242\n" },
          pidAlive: (pid) => pid === 4242,
          db: {
            probePostgres: async () => ({ migrations: true }),
            probePglite: async () => {
              opened = true;
            },
          },
        },
      ),
    );
    expect(r.level).toBe("WARN");
    expect(r.message).toContain("in use by running dev server pid 4242");
    expect(opened).toBe(false);
  });
  it("PGlite: a stale lock is opened; a broken directory warns in dev and fails in production", async () => {
    const base = { fs: { existsSync: () => true, readFileSync: () => "4242" }, pidAlive: () => false };
    expect((await checkDatabase(deps({ DATA_DIR: "d" }, base))).level).toBe("PASS");
    const broken = {
      ...base,
      db: {
        probePostgres: async () => ({ migrations: true }),
        probePglite: async () => {
          throw new Error("PGlite failed to initialize properly");
        },
      },
    };
    expect((await checkDatabase(deps({ DATA_DIR: "d" }, broken))).level).toBe("WARN");
    expect((await checkDatabase(deps({ DATA_DIR: "d", NODE_ENV: "production" }, broken))).level).toBe("FAIL");
  });
});

describe("checkGemini", () => {
  it("warns without a key", async () => {
    expect((await checkGemini(deps())).level).toBe("WARN");
  });
  it("passes when the model exists and masks the key", async () => {
    let asked = "";
    const r = await checkGemini(
      deps(
        { GEMINI_API_KEY: "AIzaSyABCDEFGHIJ", GEMINI_MODEL: "gemini-x" },
        {
          gemini: {
            getModel: async (_k, m) => {
              asked = m;
              return { status: "found" };
            },
          },
        },
      ),
    );
    expect(r.level).toBe("PASS");
    expect(asked).toBe("gemini-x");
    expect(r.message).not.toContain("ABCDEFGHIJ");
  });
  it("fails when the model is not found or the call errors", async () => {
    const env = { GEMINI_API_KEY: "AIzaSyABCDEFGHIJ" };
    expect((await checkGemini(deps(env, { gemini: { getModel: async () => ({ status: "not_found" }) } }))).level).toBe(
      "FAIL",
    );
    expect(
      (await checkGemini(deps(env, { gemini: { getModel: async () => ({ status: "error", message: "bad key" }) } })))
        .level,
    ).toBe("FAIL");
  });
});

describe("checkEvren", () => {
  const env = { EVREN_API_KEY: "evren_abcdefgh", EVREN_MODELS: "chat-m" };
  function evrenFetch(over: { accepted?: boolean; level?: string; missing?: string[] } = {}): typeof fetch {
    return (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith("/terms/status")) return json({ accepted: over.accepted ?? true, current_version: 1 });
      if (url.includes("/quota")) return json({ level: over.level ?? "ok" });
      const id = decodeURIComponent(url.split("/models/")[1] ?? "");
      if (over.missing?.includes(id)) return json({}, 404);
      return json({ id, task: "chat" });
    }) as unknown as typeof fetch;
  }
  it("passes terms, quota and the three model cards", async () => {
    const r = await checkEvren(deps(env, { fetch: evrenFetch() }));
    expect(r.every((x) => x.level === "PASS")).toBe(true);
    expect(r.map((x) => x.name)).toEqual([
      "evren terms",
      "evren quota",
      "evren model chat-m",
      "evren model voxcpm2",
      "evren model qwen3-guard-4b",
    ]);
  });
  it("fails on unaccepted terms and missing model cards; warns on a non-ok quota level", async () => {
    const r = await checkEvren(
      deps(env, { fetch: evrenFetch({ accepted: false, level: "high", missing: ["voxcpm2", "qwen3-guard-4b"] }) }),
    );
    const by = Object.fromEntries(r.map((x) => [x.name, x.level]));
    expect(by).toEqual({
      "evren terms": "FAIL",
      "evren quota": "WARN",
      "evren model chat-m": "PASS",
      "evren model voxcpm2": "FAIL",
      "evren model qwen3-guard-4b": "FAIL",
    });
  });
  it("fails on a rejected key and warns without one", async () => {
    const rejected = (async () => json({}, 401)) as unknown as typeof fetch;
    const r = await checkEvren(deps(env, { fetch: rejected }));
    expect(r[0]).toMatchObject({ name: "evren terms", level: "FAIL" });
    expect(r[0]?.message).not.toContain("abcdefgh");
    expect((await checkEvren(deps({})))[0]?.level).toBe("WARN");
  });
});

describe("checkClerk", () => {
  const level = (r: ReturnType<typeof checkClerk>, name: string) => r.find((x) => x.name === name)?.level;
  it("passes matching test keys", () => {
    const r = checkClerk(deps({ CLERK_PUBLISHABLE_KEY: PK_TEST, CLERK_SECRET_KEY: "sk_test_abcdef" }));
    expect(level(r, "clerk publishable key")).toBe("PASS");
    expect(level(r, "clerk secret key")).toBe("PASS");
    expect(r.find((x) => x.name === "clerk publishable key")?.message).toContain("one-shiner-8224.clerk.accounts.dev");
  });
  it("fails on a malformed publishable key", () => {
    expect(level(checkClerk(deps({ CLERK_PUBLISHABLE_KEY: "nope_abc" })), "clerk publishable key")).toBe("FAIL");
    const noDollar = `pk_test_${b64("host.example.com")}`;
    expect(level(checkClerk(deps({ CLERK_PUBLISHABLE_KEY: noDollar })), "clerk publishable key")).toBe("FAIL");
  });
  it("warns when the secret key environment differs", () => {
    const r = checkClerk(deps({ CLERK_PUBLISHABLE_KEY: PK_LIVE, CLERK_SECRET_KEY: "sk_test_abcdef" }));
    expect(level(r, "clerk secret key")).toBe("WARN");
  });
  it("requires authorized parties in production only", () => {
    const base = { CLERK_PUBLISHABLE_KEY: PK_LIVE, CLERK_SECRET_KEY: "sk_live_abcdef" };
    expect(level(checkClerk(deps(base)), "clerk authorized parties")).toBeUndefined();
    expect(level(checkClerk(deps({ ...base, NODE_ENV: "production" })), "clerk authorized parties")).toBe("FAIL");
    const ok = checkClerk(deps({ ...base, NODE_ENV: "production", CLERK_AUTHORIZED_PARTIES: "https://a.example" }));
    expect(level(ok, "clerk authorized parties")).toBe("PASS");
  });
  it("warns in dev and fails in production when absent", () => {
    expect(level(checkClerk(deps()), "clerk publishable key")).toBe("WARN");
    expect(level(checkClerk(deps({ NODE_ENV: "production" })), "clerk publishable key")).toBe("FAIL");
  });
});

describe("checkTurnstile", () => {
  const real = { TURNSTILE_SITE_KEY: "0x4AAAAAAAreal", TURNSTILE_SECRET_KEY: "0x4AAAsecretvalue" };
  it("warns on a real site key with localhost or unset PUBLIC_BASE_URL, with the hint", () => {
    const unset = checkTurnstile(deps(real));
    expect(unset.level).toBe("WARN");
    expect(unset.hint).toContain("1x00000000000000000000AA");
    expect(unset.message).not.toContain("secretvalue");
    expect(checkTurnstile(deps({ ...real, PUBLIC_BASE_URL: "http://localhost:5173" })).level).toBe("WARN");
  });
  it("passes a real key on a real origin and the test key anywhere", () => {
    expect(checkTurnstile(deps({ ...real, PUBLIC_BASE_URL: "https://akici.example" })).level).toBe("PASS");
    const test = {
      TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
    };
    expect(checkTurnstile(deps(test)).level).toBe("PASS");
  });
  it("handles absent keys and the disable flag", () => {
    expect(checkTurnstile(deps()).level).toBe("WARN");
    expect(checkTurnstile(deps({ NODE_ENV: "production" })).level).toBe("FAIL");
    expect(checkTurnstile(deps({ DISABLE_TURNSTILE: "1" })).level).toBe("WARN");
  });
});

describe("checkStorage", () => {
  it("accepts local in dev and rejects it in production", () => {
    expect(checkStorage(deps()).level).toBe("PASS");
    expect(checkStorage(deps({ NODE_ENV: "production" })).level).toBe("FAIL");
  });
  it("accepts r2 with a CDN and fails r2 without one", () => {
    const r2 = {
      STORAGE_DRIVER: "r2",
      R2_ACCOUNT_ID: "a",
      R2_ACCESS_KEY_ID: "k",
      R2_SECRET_ACCESS_KEY: "s",
      R2_PUBLIC_BUCKET: "pub",
      R2_PRIVATE_BUCKET: "priv",
    };
    expect(checkStorage(deps({ ...r2, NODE_ENV: "production", CDN_BASE_URL: "https://cdn.example" })).level).toBe(
      "PASS",
    );
    expect(checkStorage(deps({ ...r2, NODE_ENV: "production" })).level).toBe("FAIL");
  });
});

describe("checkEnvNames", () => {
  it("reports only the names of wrong variables", () => {
    const r = checkEnvNames(
      deps({ CLERK_PUBLICK_KEY: "pk_secretvalue", HEYGEN_API_KEY: "hg_secretvalue", PATH: "/bin" }),
    );
    expect(r.level).toBe("WARN");
    expect(r.message).toContain("CLERK_PUBLICK_KEY");
    expect(r.message).toContain("HEYGEN_API_KEY");
    expect(r.message).not.toContain("secretvalue");
    expect(checkEnvNames(deps({ PATH: "/bin" })).level).toBe("PASS");
  });
});

describe("runDoctor", () => {
  it("skips vendor checks under FAKE_VENDORS and exits 0 when nothing fails", async () => {
    const r = await runDoctor(deps({ FAKE_VENDORS: "1" }));
    expect(r.map((x) => x.name)).not.toContain("gemini");
    expect(exitCodeOf(r)).toBe(0);
    expect(formatResults(r)).toContain("0 failed");
  });
  it("exits 1 on any FAIL and prints the hint", async () => {
    const r = await runDoctor(deps({ NODE_ENV: "production" }));
    expect(exitCodeOf(r)).toBe(1);
    expect(formatResults(r)).toMatch(/^FAIL {2}/m);
  });
});
