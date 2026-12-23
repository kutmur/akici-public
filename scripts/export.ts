import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import type { ExportSay } from "../src/app/export-hook";
import { resolveExplainer, ROOT } from "./explainers";
import { buildCaptions, toVtt, windowCaptions } from "./export/captions";
import { fmtDuration, frameTimes, parseTime } from "./export/frames";
import { mixClips, type Clip } from "./export/mix";
import { encodeWav, readWav } from "../src/server/tts/wav";

const STAGE = { width: 1280, height: 720 };
const AUDIO_RATE = 48000;

function option(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function numberOption(name: string, fallback: number): number {
  const raw = option(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--${name} must be a positive number (got "${raw}")`);
  return n;
}

async function freePort(): Promise<number> {
  const srv = createNetServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const { port } = srv.address() as { port: number };
  srv.close();
  await once(srv, "close");
  return port;
}

async function startVite(): Promise<{ url: string; server: ViteDevServer }> {
  const port = await freePort();
  const server = await createServer({
    root: ROOT,
    logLevel: "warn",
    server: { host: "127.0.0.1", port, strictPort: true, hmr: false },
  });
  await server.listen();
  return { url: `http://127.0.0.1:${port}/`, server };
}

async function launchBrowser(): Promise<Browser> {
  const choice = option("browser") ?? (process.platform === "win32" ? "msedge" : "chrome");
  const isPath = /[\\/]/.test(choice);
  try {
    return await chromium.launch({ headless: true, ...(isPath ? { executablePath: choice } : { channel: choice }) });
  } catch (err) {
    throw new Error(
      `Could not start the browser "${choice}". Install Edge or Chrome, or pass --browser <channel or path>.\n${(err as Error).message.split("\n")[0]}`,
      { cause: err },
    );
  }
}

async function narrationTrack(
  says: ExportSay[],
  base: string,
  from: number,
  to: number,
): Promise<{ wav: Buffer; voiced: number }> {
  const clips: Clip[] = [];
  for (const say of says) {
    if (!say.audioUrl || say.end <= from || say.start >= to) continue;
    const res = await fetch(new URL(say.audioUrl, base));
    if (!res.ok) throw new Error(`Narration ${say.audioUrl}: HTTP ${res.status}`);
    clips.push({ at: say.start - from, pcm: readWav(Buffer.from(await res.arrayBuffer())) });
  }
  return { wav: encodeWav(mixClips(clips, to - from, AUDIO_RATE)), voiced: clips.length };
}

function startFfmpeg(args: string[]) {
  const bin = option("ffmpeg") ?? process.env.FFMPEG ?? "ffmpeg";
  const proc = spawn(bin, args, { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  proc.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
  const done = new Promise<void>((ok, fail) => {
    proc.on("error", (err) =>
      fail(
        (err as NodeJS.ErrnoException).code === "ENOENT"
          ? new Error(`ffmpeg not found. Install it (winget install Gyan.FFmpeg) or pass --ffmpeg <path>.`)
          : err,
      ),
    );
    proc.on("close", (code) =>
      code === 0 ? ok() : fail(new Error(`ffmpeg exited with code ${code}\n${stderr.trim()}`)),
    );
  });

  proc.stdin.on("error", () => {});
  return { stdin: proc.stdin, done };
}

function explainerName(value: string | undefined): string {
  if (!value) return "how-the-player-works";
  const { path, name } = resolveExplainer(value);
  if (!name)
    throw new Error(
      `${path} is not in explainers/. Copy it there to export it; the player only opens explainers from that folder.`,
    );
  return name;
}

async function main() {
  const fps = numberOption("fps", 30);
  const scale = numberOption("scale", 1.5);
  const crf = option("crf") ?? "18";
  const theme = option("theme") ?? "light";
  if (theme !== "light" && theme !== "dark") throw new Error(`--theme must be light or dark (got "${theme}")`);
  const name = explainerName(option("file"));
  const out = resolve(option("out") ?? join(ROOT, `export/${name}.mp4`));
  const vttPath = out.replace(/\.[^.\\/]+$/, "") + ".vtt";

  let vite: ViteDevServer | undefined;
  let browser: Browser | undefined;
  const work = mkdtempSync(join(tmpdir(), "explainer-export-"));
  try {
    let base = option("url");
    if (!base) {
      const started = await startVite();
      vite = started.server;
      base = started.url;
    }

    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: STAGE, deviceScaleFactor: scale, colorScheme: theme });
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(new URL(`?export&file=${encodeURIComponent(name)}`, base).href);
    await page.waitForFunction(() => !!window.__explainer, null, { timeout: 30_000 });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const { duration, says } = await page.evaluate(() => ({
      duration: window.__explainer!.duration,
      says: window.__explainer!.says,
    }));

    const from = option("from") ? parseTime(option("from")!) : 0;
    const to = Math.min(duration, option("to") ? parseTime(option("to")!) : duration);
    if (!(to > from))
      throw new Error(`Empty window: --from ${from}s is not before --to ${to}s (duration ${duration.toFixed(1)}s)`);
    const times = frameTimes(from, to, fps);
    const size = `${Math.round(STAGE.width * scale)}×${Math.round(STAGE.height * scale)}`;
    console.log(
      `Exporting ${fmtDuration(from)}–${fmtDuration(to)} of ${fmtDuration(duration)}: ${times.length} frames, ${size} @ ${fps} fps`,
    );

    const narration = await narrationTrack(says, base, from, to);
    const audioPath = join(work, "narration.wav");
    writeFileSync(audioPath, narration.wav);
    if (!narration.voiced)
      console.warn(
        "No narration audio in the cache for this window: the video will be silent. Run npm run voice first.",
      );

    const captions = windowCaptions(buildCaptions(says.map((s) => s.words)), from, to);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(vttPath, toVtt(captions));

    const ffmpeg = startFfmpeg([
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "image2pipe",
      "-framerate",
      String(fps),
      "-c:v",
      "png",
      "-i",
      "pipe:0",
      "-i",
      audioPath,
      ...(captions.length ? ["-i", vttPath] : []),
      "-map",
      "0:v",
      "-map",
      "1:a",
      ...(captions.length ? ["-map", "2:s", "-c:s", "mov_text"] : []),
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      crf,
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-t",
      (to - from).toFixed(3),
      "-movflags",
      "+faststart",
      out,
    ]);

    const started = Date.now();
    for (let i = 0; i < times.length; i++) {
      await page.evaluate((t) => window.__explainer!.renderFrame(t), times[i]);
      if (pageErrors.length) throw new Error(`Page error at ${times[i].toFixed(2)}s: ${pageErrors[0]}`);
      const png = await page.screenshot({ type: "png" });
      if (!ffmpeg.stdin.write(png)) await Promise.race([once(ffmpeg.stdin, "drain"), ffmpeg.done]);
      if (i % fps === 0 || i === times.length - 1) {
        const rate = (i + 1) / ((Date.now() - started) / 1000);
        const left = (times.length - i - 1) / rate;
        process.stdout.write(
          `\r  frame ${i + 1}/${times.length}  ${rate.toFixed(1)} fps  ~${Math.ceil(left)}s left   `,
        );
      }
    }
    ffmpeg.stdin.end();
    await ffmpeg.done;
    process.stdout.write("\n");
    console.log(
      `Wrote ${out}\n      ${vttPath}  (${captions.length} captions, ${narration.voiced} narration lines, ${((Date.now() - started) / 1000).toFixed(0)}s)`,
    );
  } finally {
    await browser?.close();
    await vite?.close();
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`\n${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
