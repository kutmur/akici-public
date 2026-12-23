import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";
import { VOICES } from "../src/shared/voices";

export interface VoicePreviewsOptions {
  dir: string;
}

interface EmitContext {
  emitFile(file: { type: "asset"; fileName: string; source: Uint8Array }): string;
}

export function voicePreviews(opts: VoicePreviewsOptions): Plugin {
  return {
    name: "akici-voice-previews",
    apply: "build",
    generateBundle(this: EmitContext) {
      const missing = VOICES.filter((id) => !existsSync(path.join(opts.dir, `${id}.mp3`)));
      if (missing.length > 0) {
        throw new Error(
          `Missing voice preview mp3: ${missing.map((id) => `${id}.mp3`).join(", ")}. Run npm run voices:preview.`,
        );
      }
      for (const id of VOICES) {
        this.emitFile({
          type: "asset",
          fileName: path.posix.join("voice-previews", `${id}.mp3`),
          source: readFileSync(path.join(opts.dir, `${id}.mp3`)),
        });
      }
    },
  };
}
