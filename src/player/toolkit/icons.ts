import { ICON_NAMES } from "./icon-names.generated";
import { ICON_MARKUP } from "./icons.generated";
import { colour, svgEl } from "./tokens";

export interface IconOpts {
  size?: number;
  color?: string;
  colour?: string;
  strokeWidth?: number;
}

export function icon(name: string, opts: IconOpts = {}): SVGSVGElement {
  const markup =
    typeof name === "string"
      ? Object.prototype.hasOwnProperty.call(ICON_MARKUP, name)
        ? ICON_MARKUP[name]
        : undefined
      : undefined;
  if (!markup) {
    const stem = typeof name === "string" ? name.split("-")[0] : "";
    const near = ICON_NAMES.filter((n) => stem && n.includes(stem)).slice(0, 8);
    throw new Error(
      `akici.icon: unknown icon "${String(name)}"; ${near.length ? `similar: ${near.join(", ")}` : `available: ${ICON_NAMES.slice(0, 12).join(", ")} ...`}`,
    );
  }
  const size = opts.size ?? 48;
  if (typeof size !== "number" || !(size > 0)) throw new Error("akici.icon: size must be a positive number");
  const svg = svgEl("svg", {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: colour(opts.color ?? opts.colour ?? "ink", "color"),
    "stroke-width": opts.strokeWidth ?? 2,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "data-akici": "icon",
    "data-icon": name,
  });
  svg.innerHTML = markup;
  return svg as SVGSVGElement;
}
