import { describe, expect, it } from "vitest";
import { createLogger } from "../../../src/server/adapters/log";
import { selectTranscoder } from "../../../src/server/audio/select";

const audio = { format: "mp3", bitrateKbps: 64, transcodeConcurrency: 1 } as const;

function capture() {
  const lines: string[] = [];
  return { lines, logger: createLogger({ sink: (l) => lines.push(l) }) };
}

describe("selectTranscoder", () => {
  it("uses passthrough wav with a warning when ffmpeg is missing outside production", async () => {
    const { lines, logger } = capture();
    const t = await selectTranscoder({
      fakeVendors: false,
      nodeEnv: "development",
      audio,
      logger,
      ffmpegPath: "/nonexistent/ffmpeg",
    });
    expect(t.ext).toBe("wav");
    expect(t.contentType).toBe("audio/wav");
    expect(lines.some((l) => l.includes("audio.transcode_passthrough"))).toBe(true);
  });

  it("keeps requiring ffmpeg in production", async () => {
    const { lines, logger } = capture();
    const t = await selectTranscoder({
      fakeVendors: false,
      nodeEnv: "production",
      audio,
      logger,
      ffmpegPath: "/nonexistent/ffmpeg",
    });
    expect(t.ext).toBe("mp3");
    expect(lines.some((l) => l.includes("audio.transcode_passthrough"))).toBe(false);
  });

  it("uses passthrough without a warning in fake mode", async () => {
    const { lines, logger } = capture();
    const t = await selectTranscoder({ fakeVendors: true, nodeEnv: "development", audio, logger });
    expect(t.ext).toBe("wav");
    expect(lines).toHaveLength(0);
  });
});
