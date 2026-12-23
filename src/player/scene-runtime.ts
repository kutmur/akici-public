import { sceneFontStack, THEME_TOKEN_NAMES } from "../core/theme-tokens";

const BASE_CSS = `
html, body { margin: 0; height: 100%; overflow: hidden; background: transparent; }
* { transition: none !important; animation: none !important; }
[data-composition-id] { position: absolute; left: 0; top: 0; transform-origin: 0 0; color: var(--ink); font-family: var(--body); }
.part { position: absolute; box-sizing: border-box; border: 3px solid var(--c, var(--rule)); border-radius: 14px; background: var(--panel);
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; text-align: center; }
.part b { font: 600 26px/1.1 var(--body); }
.part small { font: 400 18px/1.2 var(--body); color: var(--muted); }
.glow { position: absolute; inset: -10px; border-radius: 20px; border: 3px solid var(--c); opacity: 0; pointer-events: none; }
.wires { position: absolute; left: 0; top: 0; overflow: visible; }
.wires path { stroke: var(--line); stroke-width: 4; fill: none; }
.token { position: absolute; left: 0; top: 0; padding: 6px 14px; border-radius: 999px; font: 500 20px var(--mono); white-space: nowrap;
  color: var(--panel); background: var(--c); opacity: 0; }
`;

export const SVG_GEOMETRY_SHIM = `
(function () {
  var map = {
    SVGLineElement: ["x1", "y1", "x2", "y2"],
    SVGCircleElement: ["cx", "cy", "r"],
    SVGEllipseElement: ["cx", "cy", "rx", "ry"],
    SVGRectElement: ["x", "y", "width", "height", "rx", "ry"],
    SVGImageElement: ["x", "y", "width", "height"],
    SVGForeignObjectElement: ["x", "y", "width", "height"],
    SVGUseElement: ["x", "y", "width", "height"],
    SVGSVGElement: ["x", "y", "width", "height"],
    SVGTextPositioningElement: ["x", "y"]
  };
  Object.keys(map).forEach(function (ctor) {
    var C = window[ctor];
    if (!C || !C.prototype) return;
    map[ctor].forEach(function (name) {
      var d = Object.getOwnPropertyDescriptor(C.prototype, name);
      if (!d || !d.configurable || !d.get || d.set || d.get.__sceneShim) return;
      var get = d.get;
      var set = function (v) { this.setAttribute(name, String(v)); };
      try {
        Object.defineProperty(C.prototype, name, { configurable: true, enumerable: d.enumerable, get: get, set: set });
        get.__sceneShim = true;
      } catch (err) {}
    });
  });
})();
`;

const HELPERS = `
window.__timelines = {};
window.onerror = function (msg) { parent.postMessage({ __scene: true, type: "error", message: String(msg) }, "*"); };
function __root() { return document.querySelector("[data-composition-id]"); }
function $(sel) { return __root().querySelector(sel); }
function $$(sel) { return Array.prototype.slice.call(__root().querySelectorAll(sel)); }
function box(sel) {
  var root = __root(), el = typeof sel === "string" ? root.querySelector(sel) : sel, left = 0, top = 0;
  for (var n = el; n && n !== root; n = n.offsetParent) { left += n.offsetLeft; top += n.offsetTop; }
  var w = el.offsetWidth, h = el.offsetHeight;
  return { left: left, top: top, right: left + w, bottom: top + h, w: w, h: h, x: left + w / 2, y: top + h / 2 };
}
function __edge(b, x, y) {
  var dx = x - b.x, dy = y - b.y;
  var t = Math.min(b.w / 2 / Math.abs(dx), b.h / 2 / Math.abs(dy)) || 0;
  return (b.x + t * dx) + " " + (b.y + t * dy);
}
function link(path, a, b) {
  var A = typeof a === "string" ? box(a) : { x: a.x, y: a.y, w: 0, h: 0 };
  var B = typeof b === "string" ? box(b) : { x: b.x, y: b.y, w: 0, h: 0 };
  $(path).setAttribute("d", "M" + __edge(A, B.x, B.y) + " L" + __edge(B, A.x, A.y));
}
function hidePaths() {
  akici.draw($$(".wires path"));
}
`;

export const CONTRAST_GUARD = `
(function () {
  var MAX_ELEMENTS = 300;
  var MAX_VARIANTS = 16;
  var SKIP = /^(script|style|noscript|title|defs|clippath|mask|pattern|lineargradient|radialgradient|filter|symbol|marker)$/i;
  var SHAPES = /^(rect|circle|ellipse|path|polygon)$/i;
  var TOKENS = ["stage", "ink", "accent-ink", "panel", "on-sa", "on-sb", "on-sc", "on-sd", "on-se", "on-sf"];
  var applied = [];
  var probes = null;
  var ctx = null;
  var resolved = {};
  function accepts(v, sentinel) {
    ctx.fillStyle = sentinel;
    var before = ctx.fillStyle;
    ctx.fillStyle = v;
    return ctx.fillStyle !== before;
  }
  function fromCanvas(v) {
    if (ctx === null) {
      try {
        var cv = document.createElement("canvas");
        cv.width = 1;
        cv.height = 1;
        ctx = cv.getContext("2d", { willReadFrequently: true }) || false;
      } catch (err) { ctx = false; }
    }
    if (!ctx) return null;
    try {
      ctx.clearRect(0, 0, 1, 1);
      if (!accepts(v, "#000000") && !accepts(v, "#ffffff")) return null;
      ctx.fillRect(0, 0, 1, 1);
      var d = ctx.getImageData(0, 0, 1, 1).data;
      return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
    } catch (err) { return null; }
  }
  function parseDirect(v) {
    var m = v.match(/^rgba?\\(([^)]+)\\)$/i);
    var p;
    if (m) {
      p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(function (x) { return x.slice(-1) === "%" ? parseFloat(x) * 2.55 : Number(x); });
      if (p.length > 3 && /%$/.test(m[1].split(/[ ,\\/]+/).filter(Boolean)[3])) p[3] = p[3] / 255;
      if (p.length < 3 || p.some(isNaN)) return null;
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    }
    m = v.match(/^color\\(srgb ([^)]+)\\)$/i);
    if (m) {
      p = m[1].split(/[ \\/]+/).filter(Boolean).map(Number);
      if (p.length < 3 || p.some(isNaN)) return null;
      return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 };
    }
    m = v.match(/^#([0-9a-f]{3,8})$/i);
    if (m) {
      var h = m[1];
      if (h.length === 3 || h.length === 4) h = h.replace(/./g, "$&$&");
      if (h.length !== 6 && h.length !== 8) return null;
      var n = parseInt(h.slice(0, 6), 16);
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 };
    }
    return null;
  }
  function parse(v) {
    if (!v) return null;
    v = String(v).trim();
    if (!v) return null;
    var hit = resolved[v];
    if (hit !== undefined) return hit ? { r: hit.r, g: hit.g, b: hit.b, a: hit.a } : null;
    var c = parseDirect(v);
    if (!c && /^(lab|lch|oklab|oklch|color|hsl|hsla|hwb)\\(/i.test(v)) c = fromCanvas(v);
    resolved[v] = c;
    return c ? { r: c.r, g: c.g, b: c.b, a: c.a } : null;
  }
  function over(f, b) {
    var a = f.a + b.a * (1 - f.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: (f.r * f.a + b.r * b.a * (1 - f.a)) / a,
      g: (f.g * f.a + b.g * b.a * (1 - f.a)) / a,
      b: (f.b * f.a + b.b * b.a * (1 - f.a)) / a,
      a: a
    };
  }
  function lum(c) {
    function f(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }
  function ratio(a, b) {
    var x = lum(a), y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  function isSvg(el) { return !!el.namespaceURI && el.namespaceURI.indexOf("svg") >= 0; }
  function ensureProbes() {
    if (probes) return;
    var host = document.createElement("div");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none";
    probes = {};
    for (var i = 0; i < TOKENS.length; i++) {
      var p = document.createElement("i");
      p.setAttribute("data-probe", TOKENS[i]);
      p.style.setProperty("color", "var(--" + TOKENS[i] + ", rgba(0, 0, 0, 0))");
      host.appendChild(p);
      probes[TOKENS[i]] = p;
    }
    document.body.appendChild(host);
  }
  function tokens() {
    ensureProbes();
    var out = {};
    for (var i = 0; i < TOKENS.length; i++) {
      var c = parse(getComputedStyle(probes[TOKENS[i]]).color);
      out[TOKENS[i]] = c && c.a > 0 ? { r: c.r, g: c.g, b: c.b, a: 1 } : null;
    }
    return out;
  }
  function gradientStops(img) {
    var out = [];
    var re = /(rgba?\\([^)]*\\)|color\\([^)]*\\)|(?:oklab|oklch|lab|lch|hsla?|hwb)\\([^)]*\\)|#[0-9a-f]{3,8}\\b)/gi;
    var m;
    while ((m = re.exec(img))) {
      var c = parse(m[0]);
      if (!c) return null;
      out.push(c);
    }
    return out.length ? out : null;
  }
  function Pass() {
    this.op = new Map();
    this.paint = new Map();
  }
  Pass.prototype.opacity = function (el) {
    if (!el || el.nodeType !== 1) return 1;
    var hit = this.op.get(el);
    if (hit !== undefined) return hit;
    var o = Number(getComputedStyle(el).opacity);
    if (isNaN(o)) o = 1;
    o *= this.opacity(el.parentElement);
    this.op.set(el, o);
    return o;
  };
  Pass.prototype.layer = function (el) {
    var hit = this.paint.get(el);
    if (hit !== undefined) return hit;
    var cs = getComputedStyle(el), op = this.opacity(el), out = null;
    if (isSvg(el)) {
      if (SHAPES.test(el.localName)) {
        var c = parse(cs.fill);
        if (c) {
          c.a *= Number(cs.fillOpacity) * op;
          if (c.a > 0) out = { colors: [c] };
        } else if (cs.fill && cs.fill !== "none" && Number(cs.fillOpacity) * op > 0) {
          out = { unknown: true };
        }
      }
    } else {
      var bg = parse(cs.backgroundColor);
      if (bg && bg.a > 0) {
        bg.a *= op;
        out = { colors: [bg] };
      } else if (!bg && cs.backgroundColor && cs.backgroundColor !== "transparent") {
        out = { unknown: true };
      } else if (cs.backgroundImage && cs.backgroundImage !== "none" && /gradient\\(/i.test(cs.backgroundImage)) {
        var stops = gradientStops(cs.backgroundImage);
        if (!stops) out = { unknown: true };
        else {
          for (var s = 0; s < stops.length; s++) stops[s].a *= op;
          out = { colors: stops };
        }
      }
    }
    this.paint.set(el, out);
    return out;
  };
  function textBox(el) {
    var node = null;
    for (var i = 0; i < el.childNodes.length; i++) {
      var n = el.childNodes[i];
      if (n.nodeType === 3 && n.textContent.trim()) { node = n; break; }
    }
    if (node && document.createRange && typeof Range.prototype.getBoundingClientRect === "function") {
      var rg = document.createRange();
      rg.selectNodeContents(node);
      var rr = rg.getBoundingClientRect();
      if (rr.width > 0 && rr.height > 0) return rr;
    }
    return el.getBoundingClientRect();
  }
  function chainOf(el) {
    var out = [];
    for (var x = el; x && x.nodeType === 1; x = x.parentElement) out.push(x);
    return out;
  }
  Pass.prototype.backdrops = function (el, base) {
    var r = textBox(el), list = null, idx = -1;
    var mx = r.left + r.width / 2, my = r.top + r.height / 2;
    var onScreen = mx >= 0 && my >= 0 && mx < innerWidth && my < innerHeight;
    if (onScreen && typeof document.elementsFromPoint === "function" && r.width > 0 && r.height > 0) {
      var cx = Math.min(Math.max(mx, 0), Math.max(innerWidth - 1, 0));
      var cy = Math.min(Math.max(my, 0), Math.max(innerHeight - 1, 0));
      list = document.elementsFromPoint(cx, cy);
      var top = list[0];
      if (top && (top === el || top.contains(el) || el.contains(top))) {
        idx = list.indexOf(el);
        if (idx < 0) {
          for (var i = 0; i < list.length; i++) if (list[i].contains(el)) { idx = i; break; }
        }
      }
    }
    var layers = list && idx >= 0 ? list.slice(idx) : chainOf(el);
    var stack = [];
    for (var j = 0; j < layers.length; j++) {
      var l = this.layer(layers[j]);
      if (!l) continue;
      if (l.unknown) return null;
      stack.push(l.colors);
      var opaque = true;
      for (var q = 0; q < l.colors.length; q++) if (l.colors[q].a < 0.999) opaque = false;
      if (opaque) break;
    }
    var variants = [{ r: base.r, g: base.g, b: base.b, a: 1 }];
    for (var k = stack.length - 1; k >= 0; k--) {
      var next = [];
      for (var v = 0; v < variants.length; v++) {
        for (var cI = 0; cI < stack[k].length && next.length < MAX_VARIANTS; cI++) next.push(over(stack[k][cI], variants[v]));
      }
      variants = next;
    }
    return variants;
  };
  function worst(fg, backs) {
    var min = Infinity;
    for (var i = 0; i < backs.length; i++) {
      var r = ratio(over(fg, backs[i]), backs[i]);
      if (r < min) min = r;
    }
    return min;
  }
  function tweensColour(el) {
    if (typeof gsap === "undefined" || !gsap.getTweensOf) return false;
    for (var x = el; x && x.nodeType === 1; x = x.parentElement) {
      var list = gsap.getTweensOf(x);
      for (var i = 0; i < list.length; i++) {
        var v = list[i].vars || {};
        var css = v.css || {};
        var attr = v.attr || {};
        if ("color" in v || "fill" in v || "color" in css || "fill" in css || "fill" in attr || "color" in attr) return true;
      }
    }
    return false;
  }
  function restore() {
    for (var i = 0; i < applied.length; i++) {
      var a = applied[i], st = a.el.style;
      if (st.getPropertyValue(a.prop) !== a.value || st.getPropertyPriority(a.prop) !== "important") continue;
      if (a.orig) st.setProperty(a.prop, a.orig, a.prio);
      else st.removeProperty(a.prop);
    }
    applied = [];
  }
  function guard() {
    restore();
    var root = document.querySelector("[data-composition-id]");
    if (!root) return 0;
    var tok = tokens();
    var base = tok.stage;
    if (!base) {
      var page = parse(getComputedStyle(document.body).backgroundColor);
      base = page && page.a > 0.999 ? page : { r: 255, g: 255, b: 255, a: 1 };
    }
    var pass = new Pass();
    var pool = null;
    var fixes = [];
    var all = root.querySelectorAll("*");
    var seen = 0;
    for (var i = 0; i < all.length && seen < MAX_ELEMENTS; i++) {
      var el = all[i];
      if (SKIP.test(el.localName)) continue;
      var has = false;
      for (var c = 0; c < el.childNodes.length; c++) {
        var cn = el.childNodes[c];
        if (cn.nodeType === 3 && cn.textContent.trim()) { has = true; break; }
      }
      if (!has) continue;
      seen++;
      var cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      if (pass.opacity(el) < 0.05) continue;
      var clip = cs.webkitBackgroundClip || cs.backgroundClip;
      if (clip === "text") continue;
      var svg = isSvg(el);
      var prop = svg ? "fill" : "color";
      var fgRaw = parse(svg ? cs.fill : cs.color);
      if (!fgRaw || fgRaw.a <= 0) continue;
      var fillColor = cs.webkitTextFillColor;
      if (!svg && fillColor && fillColor !== cs.color) continue;
      var backs = pass.backdrops(el, base);
      if (!backs) continue;
      var px = parseFloat(cs.fontSize) || 16;
      var bold = parseInt(cs.fontWeight, 10) >= 700;
      var need = px >= 24 || (bold && px >= 18.66) ? 3 : 4.5;
      var current = worst(fgRaw, backs);
      if (current >= need) continue;
      if (tweensColour(el)) continue;
      if (!pool) {
        pool = [tok.ink, tok["accent-ink"], tok.stage, tok.panel];
        for (var f = 0; f < 6; f++) pool.push(tok[TOKENS[4 + f]]);
        pool = pool.filter(Boolean);
      }
      var best = null, bestRatio = current;
      var tryPool = function (list) {
        for (var p = 0; p < list.length && bestRatio < need; p++) {
          var r = worst(list[p], backs);
          if (r > bestRatio) { best = list[p]; bestRatio = r; }
        }
      };
      var pickFirst = function (list) {
        for (var p = 0; p < list.length; p++) {
          if (worst(list[p], backs) >= need) { best = list[p]; bestRatio = need; return true; }
        }
        return false;
      };
      if (!pickFirst(pool)) {
        tryPool(pool);
        if (bestRatio < need) tryPool([{ r: 0, g: 0, b: 0, a: 1 }, { r: 255, g: 255, b: 255, a: 1 }]);
      }
      if (!best) continue;
      fixes.push({
        el: el,
        prop: prop,
        value: "rgb(" + Math.round(best.r) + ", " + Math.round(best.g) + ", " + Math.round(best.b) + ")"
      });
    }
    for (var w = 0; w < fixes.length; w++) {
      var fx = fixes[w], st = fx.el.style;
      var rec = { el: fx.el, prop: fx.prop, value: fx.value, orig: st.getPropertyValue(fx.prop), prio: st.getPropertyPriority(fx.prop) };
      st.setProperty(fx.prop, fx.value, "important");
      rec.value = st.getPropertyValue(fx.prop);
      applied.push(rec);
    }
    return fixes.length;
  }
  var THROTTLE_MS = 250;
  var raf = 0;
  var timer = 0;
  var marks = [];
  var sceneTime = 0;
  var passedAt = 0;
  var lastRun = -Infinity;
  function run() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (timer) { clearTimeout(timer); timer = 0; }
    lastRun = Date.now();
    passedAt = sceneTime;
    try { return guard(); } catch (err) { return 0; }
  }
  function soon() {
    if (typeof requestAnimationFrame !== "function") { run(); return; }
    if (raf) return;
    raf = requestAnimationFrame(function () { raf = 0; run(); });
  }
  function crossed(from, to) {
    for (var i = 0; i < marks.length; i++) if ((from < marks[i]) !== (to < marks[i])) return true;
    return false;
  }
  window.__contrastGuard = run;
  window.__contrastGuardSoon = soon;
  window.__contrastGuardMarks = function (times) {
    marks = [];
    for (var i = 0; i < times.length; i++) if (typeof times[i] === "number" && isFinite(times[i])) marks.push(times[i]);
  };
  window.__contrastGuardSeek = function (t) {
    if (typeof t === "number" && isFinite(t)) sceneTime = t;
    if (crossed(passedAt, sceneTime)) { run(); return; }
    if (raf || timer) return;
    var wait = THROTTLE_MS - (Date.now() - lastRun);
    if (wait <= 0) { soon(); return; }
    timer = setTimeout(function () { timer = 0; soon(); }, wait);
  };
})();
`;

const BOOT = `
window.__bootScene = function () {
  var send = function (m) { m.__scene = true; parent.postMessage(m, "*"); };
  var root = __root();
  if (!root) { send({ type: "error", message: "Scene has no element with data-composition-id" }); return; }
  var W = +root.dataset.width || 960, H = +root.dataset.height || 540;
  root.style.width = W + "px"; root.style.height = H + "px";
  function fit() {
    if (!innerWidth || !innerHeight) return;
    var s = Math.min(innerWidth / W, innerHeight / H);
    root.style.transform = "translate(" + (innerWidth - W * s) / 2 + "px," + (innerHeight - H * s) / 2 + "px) scale(" + s + ")";
  }
  addEventListener("resize", fit);
  function sized() {
    return new Promise(function (done) {
      (function check() { if (innerWidth > 0 && innerHeight > 0 && root.offsetParent !== null) done(); else setTimeout(check, 30); })();
    });
  }
  Promise.all([sized(), document.fonts ? document.fonts.ready : null]).then(function () {
    fit();
    var sources = document.querySelectorAll("script[type='text/x-scene']");
    for (var i = 0; i < sources.length; i++) {
      var s = document.createElement("script");
      s.textContent = sources[i].textContent;
      document.body.appendChild(s);
    }
    start(root.dataset.compositionId);
  });
  function start(id) {
  var tl = window.__timelines[id];
  if (!tl) { send({ type: "error", message: 'Scene did not register window.__timelines["' + id + '"]' }); return; }
  tl.pause(0);
  var labels = Object.keys(tl.labels).map(function (k) { return [k, tl.labels[k]]; }).sort(function (a, b) { return a[1] - b[1]; });
  window.__contrastGuardMarks(labels.map(function (l) { return l[1]; }));
  window.__contrastGuard();
  addEventListener("message", function (e) {
    var m = e.data;
    if (e.source !== parent || !m || m.__scene !== true) return;
    if (m.cmd === "settle") {
      window.__contrastGuard();
      send({ type: "ack", seq: m.seq });
      return;
    }
    if (m.cmd !== "seek") return;
    tl.seek(m.time, false);
    window.__contrastGuardSeek(tl.time());
    send({ type: "ack", seq: m.seq });
  });
  send({ type: "ready", labels: labels, duration: tl.duration() });
  }
};
`;

export const BLOCKED_ELEMENTS = [
  "meta",
  "a",
  "form",
  "iframe",
  "link",
  "object",
  "embed",
  "base",
  "frame",
  "frameset",
] as const;

const LOADER = `
(function () {
  var BLOCKED_SELECTOR = ${JSON.stringify(BLOCKED_ELEMENTS.join(","))};
  var loaded = false;
  function text(v) { return typeof v === "string"; }
  addEventListener("message", function (e) {
    var m = e.data;
    if (loaded || e.source !== parent || !m || m.__scene !== true || m.cmd !== "load") return;
    if (!text(m.html) || !text(m.themeCss) || !text(m.gsap) || !text(m.toolkit)) return;
    loaded = true;
    var style = document.createElement("style");
    style.textContent = ":root{" + m.themeCss + "}";
    document.head.appendChild(style);
    var lib = document.createElement("script");
    lib.textContent = m.gsap;
    document.head.appendChild(lib);
    var kit = document.createElement("script");
    kit.textContent = m.toolkit;
    document.head.appendChild(kit);
    var tpl = document.createElement("template");
    tpl.innerHTML = m.html;
    var blocked = tpl.content.querySelectorAll(BLOCKED_SELECTOR);
    for (var i = 0; i < blocked.length; i++) blocked[i].remove();
    document.body.textContent = "";
    document.body.appendChild(tpl.content);
    window.__bootScene();
  });
  parent.postMessage({ __scene: true, type: "hello" }, "*");
})();
`;

export const SCENE_FRAME_PATH = "/scene-frame";

const BLOCKED_NAMES = BLOCKED_ELEMENTS.join("|");
const BLOCKED_PAIRED = new RegExp(`<(${BLOCKED_NAMES})(?=[\\s/>])[^>]*>[\\s\\S]*?</\\1\\s*>`, "gi");
const BLOCKED_LOOSE = new RegExp(`</?(?:${BLOCKED_NAMES})(?=[\\s/>])[^>]*>`, "gi");

export function stripBlockedElements(source: string): string {
  return source
    .split(/(<script\b[\s\S]*?<\/script\s*>)/i)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(BLOCKED_PAIRED, "").replace(BLOCKED_LOOSE, "")))
    .join("");
}

export function deferSceneScripts(source: string): string {
  return stripBlockedElements(source).replace(/<script(\s[^>]*)?>/gi, '<script type="text/x-scene">');
}

export function buildSceneHostDocument(): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<style>${BASE_CSS}</style>
<script>${SVG_GEOMETRY_SHIM}</script>
<script>${HELPERS}</script>
<script>${CONTRAST_GUARD}</script>
<script>${BOOT}</script>
<script>${LOADER}</script>
</head><body></body></html>`;
}

export interface SceneLoadMessage {
  __scene: true;
  cmd: "load";
  html: string;
  themeCss: string;
  gsap: string;
  toolkit: string;
}

export interface SceneSources {
  gsap: string;
  toolkit: string;
}

export function buildSceneLoad(source: string, themeCss: string, sources: SceneSources): SceneLoadMessage {
  return {
    __scene: true,
    cmd: "load",
    html: deferSceneScripts(source),
    themeCss,
    gsap: sources.gsap,
    toolkit: sources.toolkit,
  };
}

export type SceneEvent =
  | { type: "hello" }
  | { type: "ready"; labels: Array<[string, number]>; duration: number }
  | { type: "ack"; seq: number }
  | { type: "error"; message: string };

const MAX_ERROR_LENGTH = 500;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function isLabel(v: unknown): v is [string, number] {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && Number.isFinite(v[1]);
}

export function parseSceneEvent(data: unknown): SceneEvent | null {
  if (!isRecord(data) || data.__scene !== true) return null;
  switch (data.type) {
    case "hello":
      return { type: "hello" };
    case "ready": {
      const { labels, duration } = data;
      if (!Array.isArray(labels) || !labels.every(isLabel)) return null;
      if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) return null;
      return { type: "ready", labels: labels.map((l): [string, number] => [l[0], l[1]]), duration };
    }
    case "ack":
      return typeof data.seq === "number" && Number.isFinite(data.seq) ? { type: "ack", seq: data.seq } : null;
    case "error":
      return typeof data.message === "string"
        ? { type: "error", message: data.message.slice(0, MAX_ERROR_LENGTH) }
        : null;
    default:
      return null;
  }
}

export const SCENE_TOKENS = THEME_TOKEN_NAMES.map((n) => `--${n}`);

const FONT_TOKENS = new Set(["--display", "--body", "--mono"]);

export function readThemeCss(
  from: Element = document.querySelector(".player-viewport") ?? document.documentElement,
): string {
  const cs = getComputedStyle(from);
  const scheme = cs.colorScheme && cs.colorScheme !== "normal" ? cs.colorScheme : "light";
  const value = (t: string) => {
    const v = cs.getPropertyValue(t).trim();
    return FONT_TOKENS.has(t) ? sceneFontStack(v) : v;
  };
  return SCENE_TOKENS.map((t) => `${t}:${value(t)};`).join("") + `color-scheme:${scheme};`;
}
