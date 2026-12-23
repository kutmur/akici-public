export const THEME_TOKEN_NAMES = [
  "stage",
  "panel",
  "ink",
  "ink-soft",
  "muted",
  "rule",
  "line",
  "accent",
  "accent-ink",
  "cue",
  "hl",
  "sa",
  "sb",
  "sc",
  "sd",
  "se",
  "sf",
  "on-sa",
  "on-sb",
  "on-sc",
  "on-sd",
  "on-se",
  "on-sf",
  "display",
  "body",
  "mono",
] as const;

export type ThemeTokenName = (typeof THEME_TOKEN_NAMES)[number];

export const FILL_NAMES = ["sa", "sb", "sc", "sd", "se", "sf"] as const;

export const COLOUR_TOKEN_NAMES = THEME_TOKEN_NAMES.filter((n) => !["display", "body", "mono"].includes(n));

export const BUNDLED_FONT_FAMILIES = ["Schibsted Grotesk Variable", "Instrument Serif", "Martian Mono"] as const;

export function sceneFontStack(stack: string): string {
  let out = stack;
  for (const family of BUNDLED_FONT_FAMILIES) out = out.split(`"${family}",`).join("");
  return out.replace(/\s+/g, " ").trim();
}
