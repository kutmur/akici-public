interface GsapLike {
  set(targets: unknown, vars: Record<string, unknown>): unknown;
}

export type DrawTargets = Array<SVGGeometryElement> & { fills: SVGElement[] };

const SHAPES = "path,line,circle,ellipse,rect,polyline,polygon";

function collect(target: unknown): SVGGeometryElement[] {
  const list = Array.isArray(target) ? target : [target];
  const out: SVGGeometryElement[] = [];
  for (const t of list) {
    if (!t || typeof (t as Element).matches !== "function")
      throw new Error("akici.draw: pass an SVG element (or an array of them)");
    const el = t as Element;
    if (el.matches(SHAPES)) out.push(el as SVGGeometryElement);
    else out.push(...(Array.from(el.querySelectorAll(SHAPES)) as SVGGeometryElement[]));
  }
  return out;
}

export function draw(target: unknown): DrawTargets {
  const gsap = (globalThis as { gsap?: GsapLike }).gsap;
  if (!gsap) throw new Error("akici.draw: gsap is not loaded");
  const strokes = [] as unknown as DrawTargets;
  strokes.fills = [];
  for (const el of collect(target)) {
    if (el.getAttribute("stroke") === "none") {
      strokes.fills.push(el);
      continue;
    }
    const length = el.getTotalLength();
    gsap.set(el, { strokeDasharray: `${length} ${length + 2}`, strokeDashoffset: length + 1 });
    strokes.push(el);
  }
  if (strokes.fills.length) gsap.set(strokes.fills, { opacity: 0 });
  return strokes;
}
