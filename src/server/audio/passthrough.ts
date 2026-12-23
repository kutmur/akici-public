import { readFileSync } from "node:fs";
import type { Transcoder } from "./transcode";

export function createPassthroughTranscoder(): Transcoder {
  return {
    ext: "wav",
    contentType: "audio/wav",
    async transcode(wav, signal) {
      if (signal?.aborted) throw signal.reason;
      const bytes = typeof wav === "string" ? new Uint8Array(readFileSync(wav)) : wav;
      return { bytes, contentType: "audio/wav", ext: "wav" };
    },
  };
}
