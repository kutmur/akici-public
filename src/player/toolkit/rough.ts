import rough from "roughjs";
import type { Options } from "roughjs/bin/core";
import { colour, round, svgEl } from "./tokens";

export interface RoughOpts {
  stroke?: string;
  fill?: string;
  strokeWidth?: number;
  roughness?: number;
  bowing?: number;
  fillStyle?: "hachure" | "solid" | "zigzag" | "cross-hatch" | "dots" | "dashed" | "zigzag-line";
  hachureGap?: number;
  seed?: number;
}

export const ROUGH_SEED = 7;

const FILL_STYLES = ["hachure", "solid", "zigzag", "cross-hatch", "dots", "dashed", "zigzag-line"];

let generator: ReturnType<typeof rough.svg> | null = null;

function gen(): ReturnType<typeof rough.svg> {
  if (!generator) generator = rough.svg(svgEl("svg") as SVGSVGElement);
  return generator;
}

function num(v: unknown, fallback: number, what: string): number {
  if (v === undefined) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`akici.rough: ${what} must be a finite number`);
  return v;
}

function options(opts: RoughOpts | undefined, offset = 0): Options {
  const o = opts ?? {};
  if (o.fillStyle !== undefined && !FILL_STYLES.includes(o.fillStyle))
    throw new Error(`akici.rough: fillStyle must be one of ${FILL_STYLES.join(", ")}`);
  const out: Options = {
    seed: ((Math.trunc(num(o.seed, ROUGH_SEED, "seed")) >>> 0) % 2147483000) + 1 + offset,
    roughness: num(o.roughness, 1.2, "roughness"),
    bowing: num(o.bowing, 1, "bowing"),
    strokeWidth: num(o.strokeWidth, 2.5, "strokeWidth"),
    stroke: colour(o.stroke ?? "ink", "stroke"),
    fillStyle: o.fillStyle ?? "hachure",
    hachureGap: num(o.hachureGap, 8, "hachureGap"),
    fillWeight: 2,
    disableMultiStroke: false,
  };
  if (o.fill !== undefined && o.fill !== "none") out.fill = colour(o.fill, "fill");
  return out;
}

function coords(values: unknown[], what: string): number[] {
  return values.map((v, i) => {
    if (typeof v !== "number" || !Number.isFinite(v))
      throw new Error(`akici.rough.${what}: argument ${i + 1} must be a finite number`);
    return v;
  });
}

function mark(node: SVGElement): SVGGElement {
  node.setAttribute("data-akici", "rough");
  return node as SVGGElement;
}

export const roughApi = {
  rect(x: number, y: number, w: number, h: number, opts?: RoughOpts): SVGGElement {
    const [a, b, c, d] = coords([x, y, w, h], "rect");
    return mark(gen().rectangle(a, b, c, d, options(opts)));
  },
  line(x1: number, y1: number, x2: number, y2: number, opts?: RoughOpts): SVGGElement {
    const [a, b, c, d] = coords([x1, y1, x2, y2], "line");
    return mark(gen().line(a, b, c, d, options(opts)));
  },
  circle(cx: number, cy: number, r: number, opts?: RoughOpts): SVGGElement {
    const [a, b, c] = coords([cx, cy, r], "circle");
    return mark(gen().circle(a, b, c * 2, options(opts)));
  },
  ellipse(cx: number, cy: number, rx: number, ry: number, opts?: RoughOpts): SVGGElement {
    const [a, b, c, d] = coords([cx, cy, rx, ry], "ellipse");
    return mark(gen().ellipse(a, b, c * 2, d * 2, options(opts)));
  },
  path(d: string, opts?: RoughOpts): SVGGElement {
    if (typeof d !== "string" || !d.trim()) throw new Error("akici.rough.path: d must be a non-empty path string");
    return mark(gen().path(d, options(opts)));
  },
  arrow(x1: number, y1: number, x2: number, y2: number, opts?: RoughOpts & { head?: number }): SVGGElement {
    const [a, b, c, d] = coords([x1, y1, x2, y2], "arrow");
    const head = num(opts?.head, 16, "head");
    const angle = Math.atan2(d - b, c - a);
    const spread = Math.PI / 7;
    const tip = (sign: number): [number, number] => [
      round(c - head * Math.cos(angle + sign * spread)),
      round(d - head * Math.sin(angle + sign * spread)),
    ];
    const [lx, ly] = tip(-1);
    const [rx, ry] = tip(1);
    const g = svgEl("g");
    g.append(
      gen().line(a, b, c, d, options(opts, 0)),
      gen().line(c, d, lx, ly, options(opts, 1)),
      gen().line(c, d, rx, ry, options(opts, 2)),
    );
    return mark(g);
  },
};
