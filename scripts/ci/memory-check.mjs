/* global console, fetch, process, setTimeout */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const budgetMb = Number(process.env.MEMORY_BUDGET_MB ?? 400);
const port = process.env.PORT ?? "5191";
const base = `http://127.0.0.1:${port}`;
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rssMb = (pid) => {
  const r = spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" });
  const kb = Number(r.stdout.trim());
  return Number.isFinite(kb) && kb > 0 ? kb / 1024 : null;
};

const ffmpegPath = createRequire(import.meta.url)("ffmpeg-static");
if (!ffmpegPath || !existsSync(ffmpegPath)) {
  console.error(`FAIL: ffmpeg-static binary missing (${ffmpegPath})`);
  process.exit(1);
}
const ff = spawnSync(ffmpegPath, ["-version"], { encoding: "utf8" });
if (ff.status !== 0) {
  console.error(`FAIL: ffmpeg -version exited ${ff.status}: ${ff.stderr}`);
  process.exit(1);
}
console.log(`ffmpeg ok: ${ff.stdout.split("\n")[0]}`);
const tmpMp3 = join(mkdtempSync(join(tmpdir(), "akici-ff-")), "t.mp3");
const enc = spawnSync(
  ffmpegPath,
  ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "libmp3lame", tmpMp3],
  { encoding: "utf8" },
);
if (enc.status !== 0 || !existsSync(tmpMp3)) {
  console.error(`FAIL: ffmpeg mp3 encode failed: ${enc.stderr}`);
  process.exit(1);
}
console.log("ffmpeg mp3 encode ok");

const dataDir = mkdtempSync(join(tmpdir(), "akici-mem-"));
const child = spawn("node", ["dist-server/main.js"], {
  env: {
    ...process.env,
    NODE_ENV: "production",
    PORT: port,
    SKIP_DOTENV: "1",
    FAKE_VENDORS: "1",

    ALLOW_FAKE_AUTH: "1",
    STORAGE_DRIVER: "local",
    DATA_DIR: dataDir,
    DATABASE_SSL: process.env.DATABASE_SSL ?? "false",
    RUN_MIGRATIONS_ON_BOOT: process.env.RUN_MIGRATIONS_ON_BOOT ?? "1",
    QUOTA_DAILY: process.env.QUOTA_DAILY ?? "1000",
    AKICI_PROMPT_CACHE: "0",
  },
  stdio: ["ignore", "inherit", "inherit"],
});
let exited = false;
child.on("exit", (code, sig) => {
  exited = true;
  console.log(`server exited code=${code} signal=${sig}`);
});

let peak = 0;
let last = 0;
let sampling = true;
const sampler = (async () => {
  while (sampling) {
    const v = rssMb(child.pid);
    if (v !== null) {
      last = v;
      peak = Math.max(peak, v);
    }
    await sleep(250);
  }
})();

async function main() {
  const deadline = Date.now() + 90_000;
  for (;;) {
    if (exited) throw new Error("server exited before becoming healthy");
    try {
      const r = await fetch(`${base}/healthz`);
      if (r.ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("timeout waiting for /healthz");
    await sleep(250);
  }
  await sleep(1000);
  const idle = rssMb(child.pid) ?? last;
  console.log(`idle RSS: ${idle.toFixed(1)} MB`);

  const auth = { authorization: "Bearer fake:mem" };

  const cfg = await (await fetch(`${base}/api/config`)).json();
  const accepted = await fetch(`${base}/api/terms/accept`, {
    method: "POST",
    headers: { "content-type": "application/json", ...auth },
    body: JSON.stringify({ version: cfg.termsVersion, termsAccepted: true, crossBorderConsent: true, adult: true }),
  });
  if (!accepted.ok) throw new Error(`POST /api/terms/accept -> ${accepted.status}`);

  const res = await fetch(`${base}/api/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json", ...auth, "x-turnstile-token": "fake-ok" },
    body: JSON.stringify({ prompt: "Fotosentez nasil calisir?", language: "auto" }),
  });
  const created = await res.json();
  if (res.status !== 202) throw new Error(`POST /api/jobs -> ${res.status} ${JSON.stringify(created)}`);
  const id = created.job.id;
  console.log(`job ${id} created`);

  const jobDeadline = Date.now() + 120_000;
  let status = created.job.status;
  while (status !== "ready") {
    if (status === "failed" || status === "canceled") throw new Error(`job ended as ${status}`);
    if (Date.now() > jobDeadline) throw new Error(`job not ready after 120 s (status ${status})`);
    await sleep(250);
    const r = await fetch(`${base}/api/jobs/${id}`, { headers: auth });
    status = (await r.json()).job.status;
  }
  console.log("job ready");
  const rr = await fetch(`${base}/api/jobs/${id}/result`);
  if (!rr.ok) throw new Error(`GET result -> ${rr.status}`);
  await sleep(1000);
  const after = rssMb(child.pid) ?? last;
  return { idle, after };
}

let failed = false;
let summary = { idle: NaN, after: NaN };
try {
  summary = await main();
} catch (e) {
  console.error(`FAIL: ${e instanceof Error ? e.message : e}`);
  failed = true;
} finally {
  sampling = false;
  await sampler;
  child.kill("SIGTERM");
  await sleep(500);
  if (!exited) child.kill("SIGKILL");
  rmSync(dataDir, { recursive: true, force: true });
}
console.log(
  `RSS MB  idle=${summary.idle.toFixed(1)} peak=${peak.toFixed(1)} after=${summary.after.toFixed(1)} budget=${budgetMb}`,
);
if (!failed && peak > budgetMb) {
  console.error(`FAIL: peak RSS ${peak.toFixed(1)} MB exceeds ${budgetMb} MB`);
  failed = true;
}
process.exit(failed ? 1 : 0);
