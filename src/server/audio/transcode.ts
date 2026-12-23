import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { AppError, type AppErrorDetails } from "../../core/errors";
import { Semaphore } from "../../core/semaphore";
import { redact } from "../redact";

export class TranscodeError extends AppError {
  constructor(message: string, details?: AppErrorDetails) {
    super(message, "TRANSCODE_FAILED", false, details);
  }
}

export interface TranscodeResult {
  bytes: Uint8Array;
  contentType: string;
  ext: string;
}

export interface Transcoder {
  readonly ext: string;
  readonly bitrateKbps?: number;
  readonly contentType: string;

  transcode(wav: Uint8Array | string, signal?: AbortSignal): Promise<TranscodeResult>;
}

export interface TranscoderOptions {
  ffmpegPath?: string | null;
  format: "mp3" | "opus";
  bitrateKbps: number;
  concurrency: number;
  spawn?: typeof nodeSpawn;
}

const FORMATS = {
  mp3: { fmt: "mp3", codec: "libmp3lame", contentType: "audio/mpeg", ext: "mp3" },
  opus: { fmt: "ogg", codec: "libopus", contentType: "audio/ogg", ext: "ogg" },
} as const;

export function ffmpegArgs(format: "mp3" | "opus", bitrateKbps: number): string[] {
  const f = FORMATS[format];
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    "pipe:0",
    "-f",
    f.fmt,
    "-codec:a",
    f.codec,
    "-b:a",
    `${bitrateKbps}k`,
    "-ac",
    "1",
    "pipe:1",
  ];
}

async function resolveFfmpeg(explicit: string | null | undefined): Promise<string> {
  let path: string | null = explicit ?? null;
  if (path === null) {
    const mod: unknown = await import("ffmpeg-static");
    const def = typeof mod === "object" && mod !== null ? (mod as { default?: unknown }).default : undefined;
    path = typeof def === "string" ? def : typeof mod === "string" ? mod : null;
  }
  if (!path) throw new TranscodeError("ffmpeg is not available (ffmpeg-static returned no path).");
  if (!existsSync(path))
    throw new TranscodeError("The ffmpeg binary is missing on disk (was the postinstall skipped?).");
  return path;
}

export async function ffmpegAvailable(explicit?: string | null): Promise<boolean> {
  try {
    await resolveFfmpeg(explicit);
    return true;
  } catch {
    return false;
  }
}

export function createTranscoder(opts: TranscoderOptions): Transcoder {
  const spawn = opts.spawn ?? nodeSpawn;
  const sem = new Semaphore(Math.max(1, Math.floor(opts.concurrency)));
  const fmt = FORMATS[opts.format];
  const args = ffmpegArgs(opts.format, opts.bitrateKbps);

  async function run(input: Uint8Array, signal?: AbortSignal): Promise<TranscodeResult> {
    if (signal?.aborted) throw signal.reason;
    const bin = opts.spawn ? (opts.ffmpegPath ?? "ffmpeg") : await resolveFfmpeg(opts.ffmpegPath);
    return new Promise<TranscodeResult>((resolve, reject) => {
      const child: ChildProcess = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
      const out: Buffer[] = [];
      let err = "";
      let settled = false;
      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        fn();
      };
      const onAbort = (): void => {
        finish(() => reject(signal?.reason));
        child.kill("SIGKILL");
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout?.on("data", (d: Buffer) => out.push(Buffer.from(d)));
      child.stderr?.on("data", (d: Buffer) => {
        err = (err + d.toString("utf8")).slice(-4000);
      });
      child.on("error", (e) =>
        finish(() => reject(new TranscodeError(`ffmpeg could not be started: ${redact(e.message)}`, { cause: e }))),
      );
      child.on("close", (code) =>
        finish(() => {
          if (code === 0) {
            const bytes = new Uint8Array(Buffer.concat(out));
            if (bytes.length === 0) reject(new TranscodeError("ffmpeg produced no output."));
            else resolve({ bytes, contentType: fmt.contentType, ext: fmt.ext });
          } else {
            reject(new TranscodeError(`ffmpeg exited with code ${code}: ${redact(err).slice(-500)}`));
          }
        }),
      );
      child.stdin?.on("error", () => {});
      child.stdin?.end(Buffer.from(input));
    });
  }

  return {
    ext: fmt.ext,
    bitrateKbps: opts.bitrateKbps,
    contentType: fmt.contentType,
    transcode(wav, signal) {
      return sem.run(async () => {
        const input = typeof wav === "string" ? new Uint8Array(readFileSync(wav)) : wav;
        return run(input, signal);
      }, signal);
    },
  };
}
