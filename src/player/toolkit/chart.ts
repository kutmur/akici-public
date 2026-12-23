import { scaleBand, scaleLinear, scalePoint, type ScaleLinear } from "d3-scale";
import { arc, area as d3area, curveLinear, curveMonotoneX, line as d3line, pie as d3pie } from "d3-shape";
import { FILL_NAMES } from "../../core/theme-tokens";
import { colour, onColour, round, svgEl, tokenName } from "./tokens";

type Datum = number | { label?: string; value: number; color?: string };

export interface ChartOpts {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color?: string;
  colors?: string[];
  valueLabels?: boolean;
  grid?: boolean;
  ticks?: number;
  smooth?: boolean;
  innerRadius?: number;
  radius?: number;
}

interface Row {
  label: string;
  value: number;
  token: string;
}

const MARGIN = { top: 28, right: 16, bottom: 36, left: 48 };

function rows(data: unknown, opts: ChartOpts, what: string): Row[] {
  if (!Array.isArray(data) || !data.length) throw new Error(`akici.chart.${what}: data must be a non-empty array`);
  const palette = (Array.isArray(opts.colors) ? opts.colors : []).map((c) => tokenName(c, "colors entry"));
  return (data as Datum[]).map((d, i) => {
    const item = typeof d === "number" ? { value: d } : d;
    if (!item || typeof item.value !== "number" || !Number.isFinite(item.value))
      throw new Error(`akici.chart.${what}: item ${i + 1} needs a finite numeric value`);
    const fallback = palette[i % Math.max(1, palette.length)] ?? FILL_NAMES[i % FILL_NAMES.length];
    const token =
      item.color !== undefined
        ? tokenName(item.color, "item color")
        : opts.color
          ? tokenName(opts.color, "color")
          : fallback;
    return {
      label:
        typeof item === "object" && "label" in item && item.label !== undefined ? String(item.label) : String(i + 1),
      value: item.value,
      token,
    };
  });
}

function frame(opts: ChartOpts, defaults: { width: number; height: number }) {
  const width = opts.width ?? defaults.width;
  const height = opts.height ?? defaults.height;
  if (!(width > 40) || !(height > 40)) throw new Error("akici.chart: width and height must be numbers above 40");
  const g = svgEl("g", { "data-akici": "chart", transform: `translate(${round(opts.x ?? 0)},${round(opts.y ?? 0)})` });
  return { g, width, height };
}

function text(content: string, attrs: Record<string, string | number>, fill: string, size: number): SVGTextElement {
  const t = svgEl("text", {
    ...attrs,
    fill,
    "font-size": size,
    "font-family": "var(--body)",
  }) as SVGTextElement;
  t.textContent = content;
  return t;
}

function fmt(n: number): string {
  return String(Math.round(n * 100) / 100);
}

function axes(
  g: SVGElement,
  inner: { w: number; h: number },
  y: ScaleLinear<number, number>,
  opts: ChartOpts,
): SVGGElement {
  const axis = svgEl("g", { "data-part": "axis" }) as SVGGElement;
  const ticks = y.ticks(opts.ticks ?? 4);
  for (const t of ticks) {
    const py = round(y(t));
    if (opts.grid !== false)
      axis.append(svgEl("line", { x1: 0, x2: inner.w, y1: py, y2: py, stroke: "var(--rule)", "stroke-width": 1 }));
    axis.append(
      text(fmt(t), { x: -8, y: py, "text-anchor": "end", "dominant-baseline": "middle" }, "var(--ink-soft)", 14),
    );
  }
  axis.append(
    svgEl("line", { x1: 0, x2: inner.w, y1: inner.h, y2: inner.h, stroke: "var(--line)", "stroke-width": 2 }),
  );
  g.append(axis);
  return axis;
}

function plot(opts: ChartOpts, defaults: { width: number; height: number }) {
  const { g, width, height } = frame(opts, defaults);
  const inner = { w: width - MARGIN.left - MARGIN.right, h: height - MARGIN.top - MARGIN.bottom };
  const body = svgEl("g", { transform: `translate(${MARGIN.left},${MARGIN.top})` });
  g.append(body);
  return { g, body, inner };
}

function yScale(values: number[], inner: { h: number }, includeZero = true) {
  const lo = includeZero ? Math.min(0, ...values) : Math.min(...values);
  const hi = Math.max(0, ...values);
  return scaleLinear()
    .domain([lo, hi === lo ? lo + 1 : hi])
    .nice()
    .range([inner.h, 0]);
}

function labelAt(content: string, x: number, inner: { h: number }): SVGTextElement {
  return text(content, { x: round(x), y: inner.h + 24, "text-anchor": "middle" }, "var(--ink)", 16);
}

function bar(data: unknown, opts: ChartOpts = {}) {
  const items = rows(data, opts, "bar");
  const { g, body, inner } = plot(opts, { width: 520, height: 320 });
  const x = scaleBand<string>()
    .domain(items.map((_r, i) => String(i)))
    .range([0, inner.w])
    .padding(0.28);
  const y = yScale(
    items.map((r) => r.value),
    inner,
  );
  const axis = axes(body, inner, y, opts);
  const bars: SVGRectElement[] = [];
  const values: SVGTextElement[] = [];
  const labels: SVGTextElement[] = [];
  items.forEach((r, i) => {
    const bx = x(String(i)) ?? 0;
    const top = Math.min(y(r.value), y(0));
    const h = Math.abs(y(r.value) - y(0));
    const rect = svgEl("rect", {
      x: round(bx),
      y: round(top),
      width: round(x.bandwidth()),
      height: round(h),
      rx: 4,
      fill: colour(r.token, "color"),
      "data-index": i,
    }) as SVGRectElement;
    rect.style.transformBox = "fill-box";
    rect.style.transformOrigin = r.value >= 0 ? "50% 100%" : "50% 0%";
    bars.push(rect);
    body.append(rect);
    labels.push(body.appendChild(labelAt(r.label, bx + x.bandwidth() / 2, inner)));
    if (opts.valueLabels !== false) {
      const v = text(
        fmt(r.value),
        { x: round(bx + x.bandwidth() / 2), y: round(r.value >= 0 ? top - 8 : top + h + 18), "text-anchor": "middle" },
        "var(--ink)",
        16,
      );
      values.push(body.appendChild(v));
    }
  });
  return { g, bars, values, labels, axis };
}

function linePoints(items: Row[], inner: { w: number; h: number }) {
  const x = scalePoint<string>()
    .domain(items.map((_r, i) => String(i)))
    .range([0, inner.w])
    .padding(0.5);
  const y = yScale(
    items.map((r) => r.value),
    inner,
    false,
  );
  return { x, y, pts: items.map((r, i) => [round(x(String(i)) ?? 0), round(y(r.value))] as [number, number]) };
}

function lineChart(data: unknown, opts: ChartOpts, filled: boolean) {
  const what = filled ? "area" : "line";
  const items = rows(data, opts, what);
  const { g, body, inner } = plot(opts, { width: 520, height: 320 });
  const { x, y, pts } = linePoints(items, inner);
  const axis = axes(body, inner, y, opts);
  const token = items[0].token;
  const curve = opts.smooth ? curveMonotoneX : curveLinear;
  let areaPath: SVGPathElement | null = null;
  if (filled) {
    const d = d3area<[number, number]>()
      .x((p) => p[0])
      .y0(inner.h)
      .y1((p) => p[1])
      .curve(curve)
      .digits(2)(pts);
    areaPath = svgEl("path", {
      d: d ?? "",
      fill: colour(token, "color"),
      "fill-opacity": 0.25,
      stroke: "none",
      "data-part": "area",
    }) as SVGPathElement;
    areaPath.style.transformBox = "fill-box";
    areaPath.style.transformOrigin = "50% 100%";
    body.append(areaPath);
  }
  const path = svgEl("path", {
    d: d3line<[number, number]>().curve(curve).digits(2)(pts) ?? "",
    fill: "none",
    stroke: colour(token, "color"),
    "stroke-width": 4,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "data-part": "line",
  }) as SVGPathElement;
  body.append(path);
  const dots: SVGCircleElement[] = [];
  const labels: SVGTextElement[] = [];
  const values: SVGTextElement[] = [];
  items.forEach((r, i) => {
    const dot = svgEl("circle", {
      cx: pts[i][0],
      cy: pts[i][1],
      r: 6,
      fill: colour(token, "color"),
      stroke: "var(--panel)",
      "stroke-width": 2,
    }) as SVGCircleElement;
    dot.style.transformBox = "fill-box";
    dot.style.transformOrigin = "50% 50%";
    dots.push(body.appendChild(dot));
    labels.push(body.appendChild(labelAt(r.label, x(String(i)) ?? 0, inner)));
    if (opts.valueLabels)
      values.push(
        body.appendChild(
          text(fmt(r.value), { x: pts[i][0], y: pts[i][1] - 14, "text-anchor": "middle" }, "var(--ink)", 16),
        ),
      );
  });
  return { g, path, area: areaPath, dots, labels, values, axis };
}

function pie(data: unknown, opts: ChartOpts = {}) {
  const items = rows(data, opts, "pie");
  if (items.some((r) => r.value < 0)) throw new Error("akici.chart.pie: values must not be negative");
  const total = items.reduce((s, r) => s + r.value, 0);
  if (!(total > 0)) throw new Error("akici.chart.pie: the values must add up to more than zero");
  const { g, width, height } = frame(opts, { width: 420, height: 340 });
  const radius = opts.radius ?? Math.min(width, height) / 2 - 44;
  const inner = Math.min(opts.innerRadius ?? 0, radius - 8);
  const centre = svgEl("g", { transform: `translate(${round(width / 2)},${round(height / 2)})` });
  g.append(centre);
  const arcs = d3pie<Row>()
    .sort(null)
    .value((r) => r.value)(items);
  const shape = arc<(typeof arcs)[number]>().innerRadius(inner).outerRadius(radius).digits(2);
  const labelArc = arc<(typeof arcs)[number]>()
    .innerRadius(radius + 18)
    .outerRadius(radius + 18);
  const centroid = arc<(typeof arcs)[number]>()
    .innerRadius((inner + radius) / 2)
    .outerRadius((inner + radius) / 2);
  const slices: SVGPathElement[] = [];
  const values: SVGTextElement[] = [];
  const labels: SVGTextElement[] = [];
  for (const a of arcs) {
    const r = a.data;
    slices.push(
      centre.appendChild(
        svgEl("path", {
          d: shape(a) ?? "",
          fill: colour(r.token, "color"),
          stroke: "var(--stage)",
          "stroke-width": 2,
          "data-index": a.index,
        }) as SVGPathElement,
      ),
    );
    const pct = (r.value / total) * 100;
    if (pct >= 6) {
      const [cx, cy] = centroid.centroid(a);
      values.push(
        centre.appendChild(
          text(
            `${Math.round(pct)}%`,
            { x: round(cx), y: round(cy), "text-anchor": "middle", "dominant-baseline": "middle" },
            onColour(r.token),
            18,
          ),
        ),
      );
    }
    const [lx, ly] = labelArc.centroid(a);
    const anchor = Math.abs(lx) < 6 ? "middle" : lx > 0 ? "start" : "end";
    labels.push(
      centre.appendChild(
        text(
          r.label,
          { x: round(lx), y: round(ly), "text-anchor": anchor, "dominant-baseline": "middle" },
          "var(--ink)",
          16,
        ),
      ),
    );
  }
  return { g, slices, values, labels };
}

export const chartApi = {
  bar,
  line: (data: unknown, opts: ChartOpts = {}) => lineChart(data, opts, false),
  area: (data: unknown, opts: ChartOpts = {}) => lineChart(data, opts, true),
  pie,
};
