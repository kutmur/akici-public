import type { Logger } from "../../core/ports";
import type { AudioConfig } from "../config";
import { createPassthroughTranscoder } from "./passthrough";
import { createTranscoder, ffmpegAvailable, type Transcoder } from "./transcode";

export interface SelectTranscoderInput {
  fakeVendors: boolean;
  nodeEnv: string;
  audio: Pick<AudioConfig, "format" | "bitrateKbps" | "transcodeConcurrency">;
  logger: Logger;

  ffmpegPath?: string | null;
}

export async function selectTranscoder(i: SelectTranscoderInput): Promise<Transcoder> {
  if (i.fakeVendors) return createPassthroughTranscoder();
  if (i.nodeEnv !== "production" && !(await ffmpegAvailable(i.ffmpegPath))) {
    i.logger.warn("audio.transcode_passthrough", {
      reason: "ffmpeg binary not found; publishing wav without transcoding (dev only)",
    });
    return createPassthroughTranscoder();
  }
  return createTranscoder({
    format: i.audio.format,
    bitrateKbps: i.audio.bitrateKbps,
    concurrency: i.audio.transcodeConcurrency,
    ffmpegPath: i.ffmpegPath,
  });
}
