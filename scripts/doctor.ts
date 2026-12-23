#!/usr/bin/env node

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { GoogleGenAI } from "@google/genai";
import { sql } from "drizzle-orm";
import {
  clerkHostFromPublishableKey,
  loadDbConfig,
  loadLlmConfig,
  loadModerationConfig,
  loadStorageConfig,
  maskSecret,
  type DbConfig,
} from "../src/server/config";
import { getModelCard, getQuota, getTermsStatus, type EvrenTarget } from "../src/server/adapters/evren/diagnostics";
import { ffmpegAvailable } from "../src/server/audio/transcode";
import { createDb } from "../src/server/db/client";
import { loadDotenvFiles } from "../src/server/env";

export type Level = "PASS" | "WARN" | "FAIL";

export interface CheckResult {
  name: string;
  level: Level;
  message: string;
  hint?: string;
}

export type DoctorEnv = Record<string, string | undefined>;

export interface DoctorFs {
  existsSync(path: string): boolean;
  readFileSync(path: string, encoding: "utf8"): string;
}

export type GeminiModelLookup = { status: "found" } | { status: "not_found" } | { status: "error"; message: string };

export interface DoctorDeps {
  env: DoctorEnv;
  fetch: typeof fetch;
  fs: DoctorFs;
  pidAlive(pid: number): boolean;
  ffmpeg: { available(): Promise<boolean>; version(): Promise<string | undefined> };
  db: {
    probePostgres(cfg: DbConfig): Promise<{ migrations: boolean }>;

    probePglite(dir: string): Promise<void>;
  };
  gemini: { getModel(apiKey: string, model: string): Promise<GeminiModelLookup> };

  timeoutMs: number;
}

const DEFAULT_GEMINI_MODEL = "gemini-3.6-flash";
const DEFAULT_TTS_MODEL = "voxcpm2";

const TURNSTILE_TEST_KEY = "1x00000000000000000000AA";
const WRONG_ENV_NAMES: Record<string, string> = {
  CLERK_PUBLICK_KEY: "CLERK_PUBLISHABLE_KEY",
  CLERK_PUBLIC_KEY: "CLERK_PUBLISHABLE_KEY",
  CLERK_PUBLISHABLE: "CLERK_PUBLISHABLE_KEY",
  CLERK_KEY: "CLERK_SECRET_KEY",
  CLERK_SECRET: "CLERK_SECRET_KEY",
  GOOGLE_API_KEY: "GEMINI_API_KEY",
  GEMINI_KEY: "GEMINI_API_KEY",
  EVREN_KEY: "EVREN_API_KEY",
  EVREN_TOKEN: "EVREN_API_KEY",
  TURNSTILE_SECRET: "TURNSTILE_SECRET_KEY",
  TURNSTILE_KEY: "TURNSTILE_SITE_KEY",
};

const pass = (name: string, message: string): CheckResult => ({ name, level: "PASS", message });
const warn = (name: string, message: string, hint?: string): CheckResult => ({ name, level: "WARN", message, hint });
const fail = (name: string, message: string, hint?: string): CheckResult => ({ name, level: "FAIL", message, hint });

function isProduction(env: DoctorEnv): boolean {
  return env.NODE_ENV === "production";
}

function isFake(env: DoctorEnv): boolean {
  return ["1", "true", "yes", "on"].includes((env.FAKE_VENDORS ?? "").trim().toLowerCase());
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function checkFfmpeg(deps: DoctorDeps): Promise<CheckResult> {
  const name = "ffmpeg";
  const production = isProduction(deps.env);
  const missing = (message: string): CheckResult =>
    production
      ? fail(name, message, "npm rebuild ffmpeg-static (installed with --ignore-scripts?)")
      : warn(
          name,
          `${message}; dev falls back to passthrough wav`,
          "npm rebuild ffmpeg-static (installed with --ignore-scripts?)",
        );
  let available: boolean;
  try {
    available = await withTimeout(deps.ffmpeg.available(), deps.timeoutMs, "ffmpeg lookup");
  } catch (e) {
    return missing(`ffmpeg lookup failed: ${errMessage(e)}`);
  }
  if (!available) return missing("ffmpeg binary not found");
  let version: string | undefined;
  try {
    version = await withTimeout(deps.ffmpeg.version(), deps.timeoutMs, "ffmpeg -version");
  } catch {
    version = undefined;
  }
  return version ? pass(name, version) : missing("ffmpeg is present but `-version` did not run");
}

export async function checkDatabase(deps: DoctorDeps): Promise<CheckResult> {
  const name = "database";
  let cfg: DbConfig;
  try {
    cfg = loadDbConfig(deps.env);
  } catch (e) {
    return fail(name, errMessage(e));
  }
  if (cfg.databaseUrl) {
    try {
      const r = await withTimeout(deps.db.probePostgres(cfg), deps.timeoutMs, "Postgres probe");
      return r.migrations
        ? pass(name, "Postgres answers select 1; drizzle migrations table present")
        : fail(name, "Postgres answers select 1 but the drizzle migrations table is missing", "npm run db:migrate:dev");
    } catch (e) {
      return fail(name, `Postgres probe failed: ${errMessage(e)}`);
    }
  }
  if (cfg.pgliteMemory) return pass(name, "PGlite in memory (PGLITE_MEMORY=1)");
  const dir = cfg.pgliteDir;
  if (!deps.fs.existsSync(dir)) return pass(name, `PGlite directory ${dir} does not exist yet; created on first boot`);
  const lockFile = join(dir, ".akici.lock");
  if (deps.fs.existsSync(lockFile)) {
    const pid = Number.parseInt(deps.fs.readFileSync(lockFile, "utf8").trim(), 10);
    if (Number.isInteger(pid) && pid > 0 && deps.pidAlive(pid)) {
      return warn(name, `PGlite ${dir} is in use by running dev server pid ${pid}; not opened`);
    }
  }
  try {
    await withTimeout(deps.db.probePglite(dir), deps.timeoutMs, "PGlite probe");
    return pass(name, `PGlite ${dir} opens and answers select 1`);
  } catch (e) {
    if (!isProduction(deps.env) && errMessage(e).includes("failed to initialize")) {
      return warn(
        name,
        `PGlite ${dir} cannot be started (broken data directory)`,
        "The dev server moves it aside and recreates it on the next boot; delete it yourself to start fresh.",
      );
    }
    return fail(name, `PGlite ${dir} failed: ${errMessage(e)}`);
  }
}

export async function checkGemini(deps: DoctorDeps): Promise<CheckResult> {
  const name = "gemini";
  const key = deps.env.GEMINI_API_KEY?.trim();
  if (!key) return warn(name, "GEMINI_API_KEY is absent; Gemini is disabled for system jobs");
  const model = deps.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  try {
    const r = await withTimeout(deps.gemini.getModel(key, model), deps.timeoutMs, "Gemini models.get");
    if (r.status === "found") return pass(name, `key ${maskSecret(key)}; model ${model} exists`);
    if (r.status === "not_found") return fail(name, `model ${model} was not found`, "Check GEMINI_MODEL");
    return fail(name, `models.get ${model} failed: ${r.message}`);
  } catch (e) {
    return fail(name, `models.get ${model} failed: ${errMessage(e)}`);
  }
}

export async function checkEvren(deps: DoctorDeps): Promise<CheckResult[]> {
  const key = deps.env.EVREN_API_KEY?.trim();
  if (!key) return [warn("evren", "EVREN_API_KEY is absent; EVREN is disabled")];
  let baseUrl: string;
  let llmModel: string;
  let moderationModel: string;
  try {
    const llm = loadLlmConfig(deps.env);
    baseUrl = llm.baseUrl;
    llmModel = llm.model;
    moderationModel = loadModerationConfig(deps.env).model;
  } catch (e) {
    return [fail("evren", errMessage(e))];
  }
  const ttsModel = deps.env.EVREN_TTS_MODEL?.trim() || DEFAULT_TTS_MODEL;
  const target: EvrenTarget = { baseUrl, apiKey: key, fetch: deps.fetch, timeoutMs: deps.timeoutMs };
  const out: CheckResult[] = [];

  const terms = await getTermsStatus(target);
  if (terms.error) out.push(fail("evren terms", `request failed: ${terms.error}`));
  else if (terms.status === 401 || terms.status === 403) {
    out.push(fail("evren terms", `HTTP ${terms.status}: the API key (${maskSecret(key)}) was rejected`));
  } else if (!terms.ok) out.push(warn("evren terms", `HTTP ${terms.status}`));
  else if (terms.accepted === true) out.push(pass("evren terms", `accepted (version ${terms.currentVersion ?? "?"})`));
  else if (terms.accepted === false) {
    out.push(fail("evren terms", "terms are not accepted", "Accept them in the EVREN portal; doctor never does."));
  } else out.push(warn("evren terms", "the answer has no `accepted` flag"));

  const quota = await getQuota(target, llmModel);
  if (quota.error) out.push(warn("evren quota", `request failed: ${quota.error}`));
  else if (!quota.ok) out.push(warn("evren quota", `HTTP ${quota.status}`));
  else if (quota.level === "ok") out.push(pass("evren quota", `level ok for ${llmModel}`));
  else out.push(warn("evren quota", `level ${quota.level ?? "unknown"} for ${llmModel}`));

  const models: [string, string][] = [
    ["EVREN_MODELS", llmModel],
    ["EVREN_TTS_MODEL", ttsModel],
    ["EVREN_MODERATION_MODEL", moderationModel],
  ];
  for (const [envName, id] of models) {
    const card = await getModelCard(target, id);
    const name = `evren model ${id}`;
    if (card.exists) out.push(pass(name, card.task ? `exists (task ${card.task})` : "exists"));
    else if (card.status === 404) out.push(fail(name, "model card not found", `Check ${envName}`));
    else out.push(warn(name, card.error ? `request failed: ${card.error}` : `HTTP ${card.status}`));
  }
  return out;
}

export function checkClerk(deps: DoctorDeps): CheckResult[] {
  const env = deps.env;
  const production = isProduction(env);
  const pub =
    env.CLERK_PUBLISHABLE_KEY?.trim() ||
    env.VITE_CLERK_PUBLISHABLE_KEY?.trim() ||
    env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();
  const secret = env.CLERK_SECRET_KEY?.trim();
  const out: CheckResult[] = [];
  const name = "clerk publishable key";
  const pubEnv = /^pk_(test|live)_/.exec(pub ?? "")?.[1];
  if (!pub) {
    const msg = "CLERK_PUBLISHABLE_KEY is absent; sign-in is unavailable";
    out.push(production ? fail(name, msg) : warn(name, msg));
  } else if (!pubEnv) {
    out.push(fail(name, `${maskSecret(pub)} does not look like pk_test_ / pk_live_`));
  } else {
    const host = clerkHostFromPublishableKey(pub);
    out.push(
      host
        ? pass(name, `${maskSecret(pub)} (${pubEnv}) -> ${host}`)
        : fail(
            name,
            `${maskSecret(pub)} does not decode to a host ending in '$'`,
            "Copy the key again from the Clerk dashboard",
          ),
    );
  }
  const sname = "clerk secret key";
  if (!secret) {
    const msg = "CLERK_SECRET_KEY is absent";
    out.push(production ? fail(sname, msg) : warn(sname, msg));
  } else {
    const secEnv = /^sk_(test|live)_/.exec(secret)?.[1];
    if (!secEnv) out.push(warn(sname, `${maskSecret(secret)} does not look like sk_test_ / sk_live_`));
    else if (pubEnv && secEnv !== pubEnv) {
      out.push(
        warn(
          sname,
          `sk_${secEnv} does not match the publishable key environment (${pubEnv})`,
          "Use keys from the same Clerk instance",
        ),
      );
    } else out.push(pass(sname, `${maskSecret(secret)} (${secEnv})`));
  }
  if (production) {
    const parties = (env.CLERK_AUTHORIZED_PARTIES ?? "").split(",").some((p) => p.trim() !== "");
    out.push(
      parties
        ? pass("clerk authorized parties", "CLERK_AUTHORIZED_PARTIES is set")
        : fail("clerk authorized parties", "CLERK_AUTHORIZED_PARTIES is not set", "e.g. https://your-domain.example"),
    );
  }
  return out;
}

function isLocalOrigin(url: string | undefined): boolean {
  if (!url?.trim()) return true;
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

export function checkTurnstile(deps: DoctorDeps): CheckResult {
  const env = deps.env;
  const name = "turnstile";
  const production = isProduction(env);
  if (["1", "true", "yes", "on"].includes((env.DISABLE_TURNSTILE ?? "").trim().toLowerCase())) {
    return warn(name, "DISABLE_TURNSTILE=1; the human check is skipped (dev only)");
  }
  const site = (env.TURNSTILE_SITE_KEY?.trim() || env.VITE_TURNSTILE_SITE_KEY?.trim()) ?? "";
  const secret = env.TURNSTILE_SECRET_KEY?.trim() ?? "";
  if (!site || !secret) {
    const absent = [!site ? "TURNSTILE_SITE_KEY" : "", !secret ? "TURNSTILE_SECRET_KEY" : ""]
      .filter(Boolean)
      .join(", ");
    const msg = `${absent} absent; the human check is skipped`;
    return production ? fail(name, msg) : warn(name, msg);
  }
  const isTestKey = /^[123]x0{10,}/.test(site);
  if (!isTestKey && isLocalOrigin(env.PUBLIC_BASE_URL)) {
    return warn(
      name,
      `site key ${maskSecret(site)} is a real key but PUBLIC_BASE_URL is localhost or unset; the widget may show a hostname error`,
      `Add localhost to the widget hostnames in Cloudflare, or use the test key ${TURNSTILE_TEST_KEY}`,
    );
  }
  return pass(name, `site ${maskSecret(site)}, secret ${maskSecret(secret)}${isTestKey ? " (test keys)" : ""}`);
}

export function checkStorage(deps: DoctorDeps): CheckResult {
  const name = "storage";
  let cfg: ReturnType<typeof loadStorageConfig>;
  try {
    cfg = loadStorageConfig(deps.env);
  } catch (e) {
    return fail(name, errMessage(e));
  }
  if (cfg.driver === "r2") return pass(name, `r2 (public bucket ${cfg.publicBucket}, CDN ${cfg.cdnBaseUrl})`);
  if (isProduction(deps.env)) {
    return fail(name, "production needs STORAGE_DRIVER=r2 with CDN_BASE_URL; local storage is not durable");
  }
  return pass(name, `local (${cfg.dir})`);
}

export function checkEnvNames(deps: DoctorDeps): CheckResult {
  const name = "env names";
  const found: string[] = [];
  for (const key of Object.keys(deps.env)) {
    if (deps.env[key] === undefined) continue;
    const right = WRONG_ENV_NAMES[key];
    if (right) found.push(`${key} (did you mean ${right}?)`);
    else if (key.startsWith("HEYGEN_")) found.push(`${key} (HeyGen is not used)`);
  }
  return found.length === 0
    ? pass(name, "no known-wrong variable names")
    : warn(name, `suspicious: ${found.join(", ")}`);
}

export async function runDoctor(deps: DoctorDeps): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  out.push(await checkFfmpeg(deps));
  out.push(await checkDatabase(deps));
  if (isFake(deps.env)) {
    out.push(warn("vendors", "FAKE_VENDORS=1; Gemini, EVREN, Clerk and Turnstile checks skipped"));
  } else {
    out.push(await checkGemini(deps));
    out.push(...(await checkEvren(deps)));
    out.push(...checkClerk(deps));
    out.push(checkTurnstile(deps));
  }
  out.push(checkStorage(deps));
  out.push(checkEnvNames(deps));
  return out;
}

export function formatResults(results: CheckResult[]): string {
  const lines: string[] = [];
  for (const r of results) {
    lines.push(`${r.level.padEnd(4)}  ${r.name}: ${r.message}`);
    if (r.hint) lines.push(`      hint: ${r.hint}`);
  }
  const count = (l: Level): number => results.filter((r) => r.level === l).length;
  lines.push("", `${count("PASS")} passed, ${count("WARN")} warnings, ${count("FAIL")} failed`);
  return lines.join("\n");
}

export function exitCodeOf(results: CheckResult[]): number {
  return results.some((r) => r.level === "FAIL") ? 1 : 0;
}

const execFileAsync = promisify(execFile);

async function ffmpegPath(): Promise<string | undefined> {
  const mod: unknown = await import("ffmpeg-static");
  const def = typeof mod === "object" && mod !== null ? (mod as { default?: unknown }).default : undefined;
  return typeof def === "string" ? def : typeof mod === "string" ? mod : undefined;
}

function httpStatusOf(e: unknown): number | undefined {
  if (typeof e !== "object" || e === null) return undefined;
  const s = (e as { status?: unknown }).status;
  return typeof s === "number" ? s : undefined;
}

function realDeps(env: DoctorEnv): DoctorDeps {
  return {
    env,
    fetch,
    fs: { existsSync, readFileSync },
    pidAlive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "EPERM";
      }
    },
    ffmpeg: {
      available: () => ffmpegAvailable(),
      async version() {
        const bin = await ffmpegPath();
        if (!bin) return undefined;
        const { stdout } = await execFileAsync(bin, ["-version"], { timeout: 5000 });
        return stdout.split("\n")[0]?.trim() || undefined;
      },
    },
    db: {
      async probePostgres(cfg) {
        const handle = await createDb(cfg);
        try {
          await handle.db.execute(sql`select 1`);
          const r = await handle.db.execute(sql`select to_regclass('drizzle.__drizzle_migrations') as t`);
          const rows: unknown = typeof r === "object" && r !== null ? (r as { rows?: unknown }).rows : undefined;
          const row: unknown = Array.isArray(rows) ? rows[0] : undefined;
          const t = typeof row === "object" && row !== null ? (row as { t?: unknown }).t : undefined;
          return { migrations: t !== null && t !== undefined };
        } finally {
          void handle.close().catch(() => {});
        }
      },
      async probePglite(dir) {
        const handle = await createDb(
          { pgliteMemory: false, pgliteDir: dir, poolMax: 1, ssl: false },
          { nodeEnv: "production" },
        );
        try {
          await handle.db.execute(sql`select 1`);
        } finally {
          await handle.close();
        }
      },
    },
    gemini: {
      async getModel(apiKey, model) {
        try {
          await new GoogleGenAI({ apiKey }).models.get({ model });
          return { status: "found" };
        } catch (e) {
          if (httpStatusOf(e) === 404) return { status: "not_found" };
          return { status: "error", message: errMessage(e).replace(apiKey, maskSecret(apiKey)).slice(0, 200) };
        }
      },
    },
    timeoutMs: 15_000,
  };
}

async function main(): Promise<void> {
  loadDotenvFiles();
  const results = await runDoctor(realDeps(process.env));
  console.log(formatResults(results));
  process.exit(exitCodeOf(results));
}

if (!process.env.VITEST) {
  main().catch((err) => {
    console.error(`doctor crashed: ${errMessage(err)}`);
    process.exit(1);
  });
}
