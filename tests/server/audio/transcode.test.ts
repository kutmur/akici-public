import { spawn as realSpawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createTranscoder, ffmpegArgs } from "../../../src/server/audio/transcode";
import { silentWav } from "../../../src/server/tts/wav";

type Spawn = typeof realSpawn;

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed: string | undefined;
  input: Buffer[] = [];
  constructor() {
    super();
    this.stdin.on("data", (d: Buffer) => this.input.push(d));
  }
  kill(sig?: string): boolean {
    this.killed = sig ?? "SIGTERM";
    this.emit("close", null);
    return true;
  }
  finish(code: number, out = "", err = ""): void {
    if (out) this.stdout.write(out);
    if (err) this.stderr.write(err);
    setImmediate(() => this.emit("close", code));
  }
}

function fakeSpawn(onChild: (c: FakeChild, args: string[]) => void): { spawn: Spawn; calls: string[][] } {
  const calls: string[][] = [];
  const spawn = ((_bin: string, args: string[]) => {
    calls.push(args);
    const c = new FakeChild();
    setImmediate(() => onChild(c, args));
    return c;
  }) as unknown as Spawn;
  return { spawn, calls };
}

describe("transcoder (fake spawn)", () => {
  it("builds mp3 args and returns the output", async () => {
    const { spawn, calls } = fakeSpawn((c) => c.finish(0, "MP3DATA"));
    const t = createTranscoder({ format: "mp3", bitrateKbps: 48, concurrency: 1, spawn });
    const r = await t.transcode(new Uint8Array([1, 2, 3]));
    expect(Buffer.from(r.bytes).toString()).toBe("MP3DATA");
    expect(r).toMatchObject({ contentType: "audio/mpeg", ext: "mp3" });
    const a = calls[0].join(" ");
    expect(a).toContain("-f mp3 -codec:a libmp3lame -b:a 48k -ac 1");
  });

  it("builds opus args", async () => {
    expect(ffmpegArgs("opus", 24).join(" ")).toContain("-f ogg -codec:a libopus -b:a 24k -ac 1");
    const { spawn } = fakeSpawn((c) => c.finish(0, "OGG"));
    const t = createTranscoder({ format: "opus", bitrateKbps: 24, concurrency: 1, spawn });
    expect(await t.transcode(new Uint8Array(1))).toMatchObject({ ext: "ogg", contentType: "audio/ogg" });
  });

  it("maps a non-zero exit to TRANSCODE_FAILED with redacted stderr tail", async () => {
    const noise = "x".repeat(900);
    const { spawn } = fakeSpawn((c) => c.finish(1, "", `${noise} api_key=SECRETVALUE123 end`));
    const t = createTranscoder({ format: "mp3", bitrateKbps: 64, concurrency: 1, spawn });
    const err = await t.transcode(new Uint8Array(1)).catch((e: unknown) => e as Error & { code?: string });
    expect((err as { code?: string }).code).toBe("TRANSCODE_FAILED");
    const msg = (err as Error).message;
    expect(msg).not.toContain("SECRETVALUE123");
    expect(msg.length).toBeLessThan(600);
    expect(msg).toContain("end");
  });

  it("kills the child on abort", async () => {
    let child: FakeChild | undefined;
    const { spawn } = fakeSpawn((c) => {
      child = c;
    });
    const t = createTranscoder({ format: "mp3", bitrateKbps: 64, concurrency: 1, spawn });
    const ac = new AbortController();
    const p = t.transcode(new Uint8Array(1), ac.signal);
    const assertion = expect(p).rejects.toThrow("stop");
    await vi.waitFor(() => expect(child).toBeDefined(), { timeout: 2000, interval: 5 });
    ac.abort(new Error("stop"));
    await assertion;
    expect(child?.killed).toBe("SIGKILL");
  });

  it("does not spawn when already aborted", async () => {
    const { spawn, calls } = fakeSpawn((c) => c.finish(0, "x"));
    const t = createTranscoder({ format: "mp3", bitrateKbps: 64, concurrency: 1, spawn });
    const ac = new AbortController();
    ac.abort(new Error("early"));
    await expect(t.transcode(new Uint8Array(1), ac.signal)).rejects.toThrow("early");
    expect(calls).toHaveLength(0);
  });

  it("limits concurrency", async () => {
    let live = 0;
    let peak = 0;
    const held: FakeChild[] = [];
    const { spawn } = fakeSpawn((c) => {
      live++;
      peak = Math.max(peak, live);
      held.push(c);

      if (held.length === 2) {
        const batch = held.splice(0, 2);
        live -= batch.length;
        for (const h of batch) h.finish(0, "ok");
      }
    });
    const t = createTranscoder({ format: "mp3", bitrateKbps: 64, concurrency: 2, spawn });
    await Promise.all(Array.from({ length: 6 }, () => t.transcode(new Uint8Array(1))));
    expect(peak).toBe(2);
  });

  it("reports a missing ffmpeg binary clearly", async () => {
    const t = createTranscoder({ ffmpegPath: "/nonexistent/ffmpeg", format: "mp3", bitrateKbps: 64, concurrency: 1 });
    await expect(t.transcode(new Uint8Array(1))).rejects.toMatchObject({ code: "TRANSCODE_FAILED" });
  });
});

async function ffmpegBinary(): Promise<string | null> {
  try {
    const mod = (await import("ffmpeg-static")) as { default: string | null };
    return mod.default && existsSync(mod.default) ? mod.default : null;
  } catch {
    return null;
  }
}

const binary = await ffmpegBinary();

describe.skipIf(!binary)("transcoder (real ffmpeg-static)", () => {
  it("encodes a wav to mp3", async () => {
    const t = createTranscoder({ format: "mp3", bitrateKbps: 32, concurrency: 1 });
    const r = await t.transcode(silentWav(1));
    expect(r.bytes.length).toBeGreaterThan(100);
  });
});
