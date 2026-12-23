import { THEME_TOKEN_NAMES, type ThemeTokenName } from "./theme-tokens";

export { THEME_TOKEN_NAMES, type ThemeTokenName };

export type ThemeTokens = Record<ThemeTokenName, string>;

export interface Theme {
  id: string;
  label: string;
  scheme: "light" | "dark";
  tokens: ThemeTokens;
}

export { FILL_NAMES } from "./theme-tokens";

const SYSTEM_SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const SYSTEM_MONO = 'ui-monospace, "SF Mono", Consolas, "Liberation Mono", monospace';
const GROTESK = `"Schibsted Grotesk Variable", ${SYSTEM_SANS}`;
const SERIF = `"Instrument Serif", Georgia, "Times New Roman", serif`;
const MARTIAN = `"Martian Mono", ${SYSTEM_MONO}`;

function theme(id: string, label: string, scheme: Theme["scheme"], t: Omit<ThemeTokens, "muted">): Theme {
  return { id, label, scheme, tokens: { ...t, muted: t["ink-soft"] } };
}

export const DEFAULT_THEME_ID = "classic";

const classic = theme("classic", "Classic dark", "dark", {
  stage: "#131a19",
  panel: "#172020",
  ink: "#e5ebe9",
  "ink-soft": "#9baba6",
  rule: "#2a3533",
  line: "#5e6d69",
  accent: "#4cc0b4",
  "accent-ink": "#0f1413",
  cue: "#f2b640",
  hl: "#5a4410",
  sa: "#7d9dff",
  sb: "#b393ff",
  sc: "#5fd08e",
  sd: "#ff8b6f",
  se: "#f2b640",
  sf: "#4cc0b4",
  "on-sa": "#0f1413",
  "on-sb": "#0f1413",
  "on-sc": "#0f1413",
  "on-sd": "#0f1413",
  "on-se": "#0f1413",
  "on-sf": "#0f1413",
  display: SYSTEM_SANS,
  body: SYSTEM_SANS,
  mono: SYSTEM_MONO,
});

const paper = theme("paper", "Paper", "light", {
  stage: "#fbfaf7",
  panel: "#ffffff",
  ink: "#1c1b19",
  "ink-soft": "#55524c",
  rule: "#d9d5cb",
  line: "#6f6a60",
  accent: "#0b6b61",
  "accent-ink": "#ffffff",
  cue: "#9a4d00",
  hl: "#fde9b8",
  sa: "#2748b8",
  sb: "#6a3fb5",
  sc: "#1b7a45",
  sd: "#b3401f",
  se: "#8a5a00",
  sf: "#0b6b61",
  "on-sa": "#ffffff",
  "on-sb": "#ffffff",
  "on-sc": "#ffffff",
  "on-sd": "#ffffff",
  "on-se": "#ffffff",
  "on-sf": "#ffffff",
  display: SERIF,
  body: GROTESK,
  mono: MARTIAN,
});

const pastel = theme("pastel", "Pastel", "light", {
  stage: "#f4effa",
  panel: "#fffafc",
  ink: "#2a2438",
  "ink-soft": "#575069",
  rule: "#d9cfe8",
  line: "#6e6585",
  accent: "#6a3fb5",
  "accent-ink": "#ffffff",
  cue: "#b3382f",
  hl: "#ffe3ef",
  sa: "#3a55b8",
  sb: "#8a3fa8",
  sc: "#1f7a58",
  sd: "#b3472f",
  se: "#8c5a14",
  sf: "#a13a6e",
  "on-sa": "#ffffff",
  "on-sb": "#ffffff",
  "on-sc": "#ffffff",
  "on-sd": "#ffffff",
  "on-se": "#ffffff",
  "on-sf": "#ffffff",
  display: GROTESK,
  body: GROTESK,
  mono: MARTIAN,
});

const cream = theme("cream", "Cream", "light", {
  stage: "#f6efdc",
  panel: "#fffaf0",
  ink: "#2b2418",
  "ink-soft": "#5b5240",
  rule: "#dccfae",
  line: "#76694d",
  accent: "#8a4b0c",
  "accent-ink": "#ffffff",
  cue: "#a62d2d",
  hl: "#f4dd9a",
  sa: "#2f5496",
  sb: "#7a3b8f",
  sc: "#2f6b2f",
  sd: "#a83d1b",
  se: "#7d5a00",
  sf: "#0f6a68",
  "on-sa": "#ffffff",
  "on-sb": "#ffffff",
  "on-sc": "#ffffff",
  "on-sd": "#ffffff",
  "on-se": "#ffffff",
  "on-sf": "#ffffff",
  display: SERIF,
  body: GROTESK,
  mono: MARTIAN,
});

const contrastLight = theme("contrast-light", "High contrast light", "light", {
  stage: "#ffffff",
  panel: "#ffffff",
  ink: "#000000",
  "ink-soft": "#2e2e2e",
  rule: "#767676",
  line: "#4d4d4d",
  accent: "#0033cc",
  "accent-ink": "#ffffff",
  cue: "#b00020",
  hl: "#ffeb99",
  sa: "#0033cc",
  sb: "#5a1fa8",
  sc: "#0b6b22",
  sd: "#b00020",
  se: "#6b4a00",
  sf: "#006064",
  "on-sa": "#ffffff",
  "on-sb": "#ffffff",
  "on-sc": "#ffffff",
  "on-sd": "#ffffff",
  "on-se": "#ffffff",
  "on-sf": "#ffffff",
  display: GROTESK,
  body: GROTESK,
  mono: MARTIAN,
});

const ocean = theme("ocean", "Ocean", "dark", {
  stage: "#0b1d2e",
  panel: "#10283d",
  ink: "#e8f1f8",
  "ink-soft": "#a5bccd",
  rule: "#27435c",
  line: "#6f8ea8",
  accent: "#4fc3e8",
  "accent-ink": "#06141f",
  cue: "#ffc857",
  hl: "#1d4466",
  sa: "#6fb0ff",
  sb: "#a99bff",
  sc: "#52d1a4",
  sd: "#ff9a7a",
  se: "#ffc857",
  sf: "#4fc3e8",
  "on-sa": "#06141f",
  "on-sb": "#06141f",
  "on-sc": "#06141f",
  "on-sd": "#06141f",
  "on-se": "#06141f",
  "on-sf": "#06141f",
  display: GROTESK,
  body: GROTESK,
  mono: MARTIAN,
});

const midnight = theme("midnight", "Midnight", "dark", {
  stage: "#0a0c14",
  panel: "#12151f",
  ink: "#eceef6",
  "ink-soft": "#a3a9bd",
  rule: "#2a3045",
  line: "#6d7592",
  accent: "#8ea2ff",
  "accent-ink": "#0a0c14",
  cue: "#ffd166",
  hl: "#2a3157",
  sa: "#8ea2ff",
  sb: "#c39bff",
  sc: "#6fdca0",
  sd: "#ff9487",
  se: "#ffd166",
  sf: "#5ed3e0",
  "on-sa": "#0a0c14",
  "on-sb": "#0a0c14",
  "on-sc": "#0a0c14",
  "on-sd": "#0a0c14",
  "on-se": "#0a0c14",
  "on-sf": "#0a0c14",
  display: SERIF,
  body: GROTESK,
  mono: MARTIAN,
});

const forest = theme("forest", "Forest", "dark", {
  stage: "#0f1d16",
  panel: "#16291f",
  ink: "#e9f2ea",
  "ink-soft": "#a9bfae",
  rule: "#2d4a39",
  line: "#6f8f78",
  accent: "#7fd38a",
  "accent-ink": "#08140d",
  cue: "#f0c75e",
  hl: "#2f4d36",
  sa: "#7fb4ff",
  sb: "#c4a0ff",
  sc: "#7fd38a",
  sd: "#ff9c78",
  se: "#f0c75e",
  sf: "#5fd3c4",
  "on-sa": "#08140d",
  "on-sb": "#08140d",
  "on-sc": "#08140d",
  "on-sd": "#08140d",
  "on-se": "#08140d",
  "on-sf": "#08140d",
  display: SERIF,
  body: GROTESK,
  mono: MARTIAN,
});

const vivid = theme("vivid", "Vivid", "dark", {
  stage: "#1a0f2e",
  panel: "#251544",
  ink: "#fff8ff",
  "ink-soft": "#d3c3ef",
  rule: "#4a2f80",
  line: "#9a82cc",
  accent: "#ff5fa8",
  "accent-ink": "#1a0f2e",
  cue: "#ffe14d",
  hl: "#5a2d8f",
  sa: "#5cc8ff",
  sb: "#c28bff",
  sc: "#4dffa6",
  sd: "#ff7a5c",
  se: "#ffe14d",
  sf: "#ff5fa8",
  "on-sa": "#1a0f2e",
  "on-sb": "#1a0f2e",
  "on-sc": "#1a0f2e",
  "on-sd": "#1a0f2e",
  "on-se": "#1a0f2e",
  "on-sf": "#1a0f2e",
  display: GROTESK,
  body: GROTESK,
  mono: MARTIAN,
});

export const CURATED_THEMES: readonly Theme[] = [paper, pastel, cream, contrastLight, ocean, midnight, forest, vivid];

export const THEMES: readonly Theme[] = [classic, ...CURATED_THEMES];

export const THEME_IDS: readonly string[] = THEMES.map((t) => t.id);

export function findTheme(id: string | undefined | null): Theme | undefined {
  return id ? THEMES.find((t) => t.id === id.trim().toLowerCase()) : undefined;
}

export function resolveTheme(id: string | undefined | null): Theme {
  return findTheme(id) ?? THEMES[0];
}

export function themeCssText(t: Theme): string {
  return THEME_TOKEN_NAMES.map((n) => `--${n}:${t.tokens[n]};`).join("") + `color-scheme:${t.scheme};`;
}

export function applyTheme(target: HTMLElement, t: Theme): void {
  for (const n of THEME_TOKEN_NAMES) target.style.setProperty(`--${n}`, t.tokens[n]);
  target.style.colorScheme = t.scheme;
  target.dataset.theme = t.id;
}
