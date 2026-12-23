import type { GalleryVoice } from "../../../shared/contracts";
import type { MessageKey } from "../../i18n";
import { formatDuration } from "../library/format";

export function voiceKey(v: GalleryVoice): MessageKey {
  return `voice.${v}`;
}

export function durationLabel(s: number | null): string {
  return s === null ? "" : formatDuration(s);
}

export const SEARCH_DEBOUNCE_MS = 300;
