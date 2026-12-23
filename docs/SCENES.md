# Explainer markup and scenes

An explainer is a flat list of `<item>` slides, each followed by one or more `<say>` narration lines, ending with two
`<followup>` suggestions. The LLM writes it, `src/markup` parses and lints it, and the player renders it. The system
prompt that teaches the format is `src/author/prompt.ts`; the bundled examples are in `explainers/`.

## Slides and narration

```xml
<item anchor="intro" theme="paper" title="Title" text="One-sentence summary"></item>
<say lang="tr-TR" title="Title" text="[Opening words](#intro) of the narration."/>

<item layout="cards" anchor="parts" title="Parts" text="...">
  <item anchor="part-a" title="A" text="..."/>
  <item anchor="part-b" title="B" text="..."/>
</item>
<say lang="tr-TR" title="Parts" text="[First](#parts) ... [A](#part-a) ... [B](#part-b)"/>

<item type="code" anchor="c" title="Code" language="typescript" filename="x.ts"><![CDATA[ source ]]></item>
<say lang="tr-TR" title="Code" text="[It](#c) [awaits the user](#c:L2 'await fetchUser')"/>

<item type="scene" anchor="s" title="Scene" text="...">
  <item anchor="step-1" title="First step"/>
  <![CDATA[ <div data-composition-id="s" ...> ... </div> <script> ... </script> ]]>
</item>

<followup prompt="A natural next question"/>
<followup prompt="Another one"/>
```

- The first item is the intro (plain item with `title` and `text`). Slide types: intro, layout (`cards`, `ul`, `ol`),
  `type="code"` and `type="scene"`.
- A narration link is `[label](#anchor)`; `(#anchor:L4-8)` links code lines and `(#anchor:L2 'exact text')` also
  checks that the quoted text is on that line. A `<say>` should open with a link to its own slide. Each link becomes a
  cue at its first word, which is when a layout entry appears, a code range highlights or a scene step plays.
- Anchors use only ASCII letters, digits, `-` and `_` and must be unique across the explainer.
- Code slides: at most 20 lines (error), lines over 80 characters warn.
- Exactly two `<followup>` elements; otherwise a warning.
- Errors block publishing; warnings do not. Unknown slide types are an error.

## Themes

The theme is the `theme` attribute of the first item. Default: `classic`. An unknown id is a lint warning
("Unknown theme ...; the default theme is used instead"), and the player falls back to `classic`. Ids are lowercase
(`src/core/themes.ts`):

| id | Label | Scheme |
|---|---|---|
| `classic` | Classic dark | dark |
| `paper` | Paper | light |
| `pastel` | Pastel | light |
| `cream` | Cream | light |
| `contrast-light` | High contrast light | light |
| `ocean` | Ocean | dark |
| `midnight` | Midnight | dark |
| `forest` | Forest | dark |
| `vivid` | Vivid | dark |

Tokens (`src/core/theme-tokens.ts`), exposed to scenes as CSS custom properties:

- Surfaces and text: `stage`, `panel`, `ink`, `ink-soft`, `muted`, `rule`, `line`.
- Accent: `accent`, `accent-ink` (text on accent), `cue` (highlight colour), `hl` (highlight background).
- Fills: `sa`, `sb`, `sc`, `sd`, `se`, `sf`, each with a matching text colour `on-sa` ... `on-sf`.
- Fonts: `display`, `body`, `mono`.

Scene fonts are system font stacks: the bundled web fonts (Schibsted Grotesk, Instrument Serif, Martian Mono) are
stripped from the font tokens before they reach the sandboxed frame, because the frame has no font access
(`sceneFontStack` in `src/core/theme-tokens.ts`).

## Colours in scenes

The colour lint (`src/markup/colour-lint.ts`) is an error: scenes may not contain literal colours (hex, `rgb()`,
`hsl()`, `oklch()`, `color()`, named colours) in markup attributes, `<style>`, inline styles or script strings. Use only
`var(--token)`, for example `var(--ink)`, `var(--panel)`, `var(--accent)`, `var(--sa)` with `var(--on-sa)` for text on
it. Animate opacity and transforms instead of tweening between colours, so a scene follows whichever theme is chosen.

## Scene structure

A scene is HTML plus a script in a CDATA block:

```html
<div data-composition-id="s" data-width="960" data-height="540"> ...parts... </div>
<style> ... </style>
<script>
  const tl = gsap.timeline({ paused: true });
  tl.from($$(".part"), { opacity: 0 });
  tl.addLabel("step-1");
  window.__timelines["s"] = tl;
</script>
```

- The root needs `data-composition-id`; `data-width` and `data-height` default to 960 and 540 and are scaled to fit.
- Every `<item>` step needs a matching `tl.addLabel("<step anchor>")`. Motion before the first label is the scene's
  intro. A step is played when its link's cue is reached, then held.
- Register the timeline as `window.__timelines["<composition id>"]`; the runtime seeks it with `tl.seek(t, false)`.
- Helpers from the runtime: `$(sel)`, `$$(sel)`, `box(sel)` (position and size relative to the root),
  `link(pathSel, a, b)` (set a wire path between two parts), `hidePaths()`, and the shared classes `.part`, `.glow`,
  `.wires` and `.token`.

## Sandbox and determinism rules

- The scene runs in an iframe with `sandbox="allow-scripts"` (no same-origin), loaded from `/scene-frame`, whose CSP is
  `default-src 'none'`, `script-src 'unsafe-inline'`, `style-src 'unsafe-inline'`, `img-src data: blob:`,
  `font-src data:` and `connect-src 'none'`. There is no network. The player talks to the frame only through
  `postMessage` (`hello`, `ready`, `seek`, `settle`, `ack`, `error`).
- GSAP is injected into the frame and must be seekable: all motion lives on the paused timeline. The lint rejects
  `setTimeout`, `setInterval`, `requestAnimationFrame`, CSS `transition`, `@keyframes` and `fetch()`. The runtime also
  forces `transition: none` and `animation: none`.
- Scenes must be deterministic: the same time gives the same frame, which is what makes seeking and MP4 export work.
- The lint also rejects `import`, external or protocol-relative URLs, `javascript:` and `data:` document URLs,
  `window.location`, `window.open`, `<a>`, `<form>`, `<iframe>`, `<meta>`, `<link>`, `<object>`, `<embed>` and `<base>`.
  This lint is a best-effort filter for common mistakes, not a security boundary; the iframe sandbox and CSP are.

## The akici toolkit

The toolkit is a frozen `window.akici` object (`src/player/toolkit`). Colour arguments are token names (`"sa"`,
`"ink"`) or `"var(--sa)"`; anything else throws. `"none"` and `"currentColor"` are also accepted.

### `akici.rough`

Hand-drawn shapes (roughjs) returned as SVG `<g>` elements. Options `RoughOpts`: `stroke` (default `"ink"`), `fill`,
`strokeWidth` (2.5), `roughness` (1.2), `bowing` (1), `fillStyle` (`hachure` default, `solid`, `zigzag`, `cross-hatch`,
`dots`, `dashed`, `zigzag-line`), `hachureGap` (8), `seed` (7, fixed so frames are reproducible).

- `rough.rect(x, y, w, h, opts?)`
- `rough.line(x1, y1, x2, y2, opts?)`
- `rough.circle(cx, cy, r, opts?)`
- `rough.ellipse(cx, cy, rx, ry, opts?)`
- `rough.path(d, opts?)`
- `rough.arrow(x1, y1, x2, y2, opts?)` (extra option `head`, default 16)

### `akici.draw(target)`

Prepares SVG shapes for a stroke-drawing animation. Accepts an element or array; shapes inside groups are collected.
Returns the stroked elements as an array with a `fills` property for fill-only shapes (stroke `none`), which start at
opacity 0. Animate with `tl.to(strokes, { strokeDashoffset: 0 })` and `tl.to(strokes.fills, { opacity: 1 })`.

### `akici.icon(name, opts?)`

Returns an SVG icon (24x24 viewBox) from a curated allowlist of about 200 Lucide icons across science, math, finance,
tech, nature, health, history, people, arrows and UI. `akici.icons` lists the names; the full list is
`src/player/toolkit/icon-names.generated.ts`, and the lint reports unknown names with suggestions. Options:
`size` (48), `color` or `colour` (token, default `"ink"`), `strokeWidth` (2). Append the returned element to an `<svg>`.

### `akici.chart`

D3-based charts returning `{ g, ... }` where `g` is the SVG group to append and the other fields are element arrays to
animate. Data is an array of numbers or `{ label, value, color }`. Options `ChartOpts`: `x`, `y`, `width`, `height`
(above 40), `color`, `colors` (token list), `valueLabels`, `grid`, `ticks`, `smooth`, `innerRadius`, `radius`.

- `chart.bar(data, opts?)` returns `{ g, bars, values, labels, axis }` (default 520x320).
- `chart.line(data, opts?)` returns `{ g, path, area, dots, labels, values, axis }` (`area` is null).
- `chart.area(data, opts?)` same shape with a filled `area`.
- `chart.pie(data, opts?)` returns `{ g, slices, values, labels }` (default 420x340; values must not be negative).

### `akici.tokens`

Frozen array of the colour token names accepted by the toolkit (every token except the three font tokens).

## Runtime contrast guard

After the timeline is built, and after each seek, the runtime checks every visible text element in the scene
(`CONTRAST_GUARD` in `src/player/scene-runtime.ts`). If the computed text colour against its resolved backdrop (including
gradients and the stage colour) is below WCAG contrast (4.5:1, or 3:1 for large or bold text), it overrides the text
colour with the best passing theme token (or black or white) using an inline `!important` style. This is intentional:
generated scenes can pair a text colour and a background badly, and legibility wins over the author's choice.

- It applies to elements whose effective opacity is at least 0.05; fully faded-out elements are left alone.
- It skips elements (or ancestors) that have a GSAP tween on `color` or `fill`, so colour animations keep working.
- It skips `background-clip: text` and elements with a different text fill colour.
- Work is capped (300 text elements, 16 backdrop variants) and coalesced with `requestAnimationFrame` inside the
  runtime itself (author scripts may not use it).

## Checking a scene

- `npm run author -- "<topic>"` runs the same parse, lint and repair path as the server.
- `SCENE_CHECK=1` makes the server render scene frames in headless Chrome before a job becomes `ready`.
- The e2e specs `scene-check`, `contrast-guard` and `theme-error` in `tests/e2e` cover the runtime.
