import { DEFAULT_NARRATION_MODE, isNarrationMode, type NarrationMode } from "./narration-mode";
import { PROMPT_VERSION } from "./prompt-hash";

const SEP = ":";

export function cacheVersionFor(
  model: string | undefined,
  geminiModel: string | undefined,
  mode?: NarrationMode,
): string {
  const base = !model || model === geminiModel ? PROMPT_VERSION : `${PROMPT_VERSION}${SEP}${encodeURIComponent(model)}`;
  return mode && mode !== DEFAULT_NARRATION_MODE ? `${base}+${mode}` : base;
}

export function modeOfVersion(version: string | undefined): NarrationMode | undefined {
  if (!version) return undefined;
  const at = version.lastIndexOf("+");
  if (at < 0) return undefined;
  const mode = version.slice(at + 1);
  return isNarrationMode(mode) ? mode : undefined;
}
