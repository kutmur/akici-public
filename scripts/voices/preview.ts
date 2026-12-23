import { join } from "node:path";
import { VOICES, isVoiceId, type VoiceId } from "../../src/shared/voices";

export const PREVIEW_BITRATE_KBPS = 32;
export const PREVIEW_DIR = "public/voice-previews";

export function previewText(name: string): string {
  return `Merhaba, ben ${name}. Ak\u0131c\u0131 anlat\u0131mlar\u0131n\u0131 ben seslendiriyorum.`;
}

export function previewPath(root: string, id: VoiceId): string {
  return join(root, PREVIEW_DIR, `${id}.mp3`);
}

export function displayName(id: VoiceId): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

export interface PreviewArgs {
  voices: readonly VoiceId[];
  force: boolean;
}

export function parsePreviewArgs(argv: readonly string[]): PreviewArgs {
  const force = argv.includes("--force");
  const i = argv.indexOf("--voice");
  if (i < 0) return { voices: VOICES, force };
  const v = argv[i + 1];
  if (!isVoiceId(v)) throw new Error(`Unknown voice "${v ?? ""}". Expected one of: ${VOICES.join(", ")}`);
  return { voices: [v], force };
}
