import { COLOUR_TOKEN_NAMES, FILL_NAMES } from "../../core/theme-tokens";

const ALLOWED = new Set<string>(COLOUR_TOKEN_NAMES);

export function tokenName(input: unknown, what: string): string {
  if (typeof input !== "string")
    throw new Error(`akici: ${what} must be a theme token name such as "sa" or "var(--sa)"`);
  const trimmed = input.trim();
  if (trimmed === "none" || trimmed === "currentColor") return trimmed;
  const m = /^var\(\s*--([\w-]+)\s*\)$/.exec(trimmed) ?? /^(?:--)?([\w-]+)$/.exec(trimmed);
  if (!m || !ALLOWED.has(m[1]))
    throw new Error(
      `akici: ${what} "${trimmed}" is not a theme token; use one of ${COLOUR_TOKEN_NAMES.join(", ")} (as a name or var(--name))`,
    );
  return m[1];
}

export function colour(input: unknown, what: string): string {
  const name = tokenName(input, what);
  return name === "none" || name === "currentColor" ? name : `var(--${name})`;
}

export function onColour(input: unknown): string {
  const name = tokenName(input, "colour");
  if ((FILL_NAMES as readonly string[]).includes(name)) return `var(--on-${name})`;
  if (name === "accent") return "var(--accent-ink)";
  return "var(--ink)";
}

export const NS = "http://www.w3.org/2000/svg";

export function svgEl(tag: string, attrs: Record<string, string | number> = {}): SVGElement {
  const node = document.createElementNS(NS, tag);
  for (const k of Object.keys(attrs)) node.setAttribute(k, String(attrs[k]));
  return node;
}

export function round(n: number): number {
  return Math.round(n * 100) / 100;
}
