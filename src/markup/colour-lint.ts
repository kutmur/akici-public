const NAMED_COLOURS =
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(
    " ",
  );

const NAMED = new RegExp(`(?<![\\w-])(?:${NAMED_COLOURS.join("|")})(?![\\w-])`, "i");
const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/i;
const FUNCTION = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\s*\(/i;
const STRING_FUNCTION = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\((?=[^)]*(?:\d|%|,|deg|var\())/;
const EXACT_HEX = /^\s*#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\s*$/i;

const COLOUR_ATTRS = ["fill", "stroke", "stop-color", "flood-color", "lighting-color", "color", "bgcolor"];
const COLOUR_PROPS = new Set([
  ...COLOUR_ATTRS,
  "background",
  "background-color",
  "background-image",
  "border",
  "border-color",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "outline",
  "outline-color",
  "box-shadow",
  "text-shadow",
  "caret-color",
  "accent-color",
  "text-decoration",
  "text-decoration-color",
  "column-rule-color",
  "filter",
  "drop-shadow",
]);
const SKIP_CSS_PROPS = new Set([
  "font",
  "font-family",
  "content",
  "animation-name",
  "will-change",
  "grid-area",
  "grid-template-areas",
  "quotes",
  "list-style-type",
  "transition-property",
  "src",
]);

const SELECTOR_CONTEXT =
  /(?:\$\$?|querySelector(?:All)?|closest|matches|getElementById|\.to|\.from|\.set|\.fromTo|\.add|\.call|toArray|getProperty)\s*\(\s*(?:\[[^\]]*)?$/;

export interface ColourFinding {
  literal: string;
  where: string;
}

function neutralise(value: string): string {
  return value
    .replace(/\$\{[^}]*\}/g, " ")
    .replace(/\\(["'`])/g, "$1")
    .replace(/url\([^)]*\)/gi, " ")
    .replace(/var\(\s*--[\w-]+\s*\)/gi, " ")
    .replace(/var\(\s*--[\w-]+\s*,/gi, "(");
}

export function findColour(value: string, strict = false): string | null {
  const v = neutralise(value);
  const hex = HEX.exec(v);
  if (hex) return hex[0];
  const fn = FUNCTION.exec(v);
  if (fn) return fn[0].replace(/\s*\($/, "(...)");
  if (!strict) {
    const named = NAMED.exec(v);
    if (named) return named[0];
  }
  return null;
}

function kebab(prop: string): string {
  return prop
    .replace(/^["'`]|["'`]$/g, "")
    .replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
    .toLowerCase();
}

function declarations(css: string, where: string, out: ColourFinding[]): void {
  for (const m of css.matchAll(/([\w-]+)\s*:\s*([^;{}]+)/g)) {
    const prop = kebab(m[1]);
    if (SKIP_CSS_PROPS.has(prop)) continue;
    const hit = findColour(m[2].replace(/"[^"]*"|'[^']*'/g, " "));
    if (hit) out.push({ literal: hit, where: `${where} (${prop})` });
  }
}

function htmlParts(source: string): { scripts: string[]; styleBlocks: string[]; tags: string } {
  const html = source.replace(/<!--[\s\S]*?-->/g, "");
  const scripts: string[] = [];
  const styleBlocks: string[] = [];
  const rest = html
    .replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (_m, code: string) => {
      scripts.push(code);
      return "";
    })
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
      styleBlocks.push(css);
      return "";
    });
  const tags = [...rest.matchAll(/<[a-z][^>]*>/gi)].map((m) => m[0]).join("\n");
  return { scripts, styleBlocks, tags };
}

function scanMarkup(tags: string, out: ColourFinding[]): void {
  const attr = new RegExp(`(?<![\\w:-])(${COLOUR_ATTRS.join("|")})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "gi");
  for (const m of tags.matchAll(attr)) {
    const hit = findColour(m[2] ?? m[3] ?? "");
    if (hit) out.push({ literal: hit, where: `${m[1].toLowerCase()} attribute` });
  }
  for (const m of tags.matchAll(/(?<![\w:-])style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi))
    declarations(m[1] ?? m[2] ?? "", "style attribute", out);
}

function scanStyleBlock(css: string, out: ColourFinding[]): void {
  let rest = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const body = /\{([^{}]*)\}/g;
  for (let guard = 0; guard < 6; guard++) {
    const bodies = [...rest.matchAll(body)];
    if (!bodies.length) break;
    for (const b of bodies) declarations(b[1], "<style>", out);
    rest = rest.replace(body, " ");
  }
}

interface Token {
  value: string;
  before: string;
}

function jsStrings(code: string): Token[] {
  const tokens: Token[] = [];
  const re = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  for (const m of code.matchAll(re)) {
    const text = m[0];
    const start = m.index ?? 0;
    if (text.startsWith("//") || text.startsWith("/*")) continue;
    tokens.push({ value: text.slice(1, -1), before: code.slice(Math.max(0, start - 120), start) });
  }
  return tokens;
}

function scanScript(code: string, out: ColourFinding[]): void {
  const attr = new RegExp(`(?<![\\w-])(${COLOUR_ATTRS.join("|")})\\s*=\\s*\\\\?["']?\\s*([^"'\\s>;]+)`, "gi");
  for (const { value, before } of jsStrings(code)) {
    const text = neutralise(value);
    const sink = /(?:^|[\s,{(.[])["'`]?([A-Za-z_$-][\w$-]*)["'`]?\s*(?::|=(?!=))\s*$/.exec(before);
    const setter = /\.(setAttribute|setProperty)\s*\(\s*["'`]([\w-]+)["'`]\s*,\s*$/.exec(before);
    const prop = setter ? kebab(setter[2]) : sink ? kebab(sink[1]) : null;
    const styleSink = prop === "style" || prop === "css-text" || (setter?.[1] === "setAttribute" && prop === "style");

    if (styleSink) {
      declarations(text, "style string", out);
    } else if (prop && (COLOUR_PROPS.has(prop) || prop.startsWith("--"))) {
      const hit = findColour(text);
      if (hit) out.push({ literal: hit, where: `script (${prop})` });
    } else if (EXACT_HEX.test(text) && !SELECTOR_CONTEXT.test(before)) {
      out.push({ literal: text.trim(), where: "script string" });
    } else {
      const fn = STRING_FUNCTION.exec(text);
      if (fn) out.push({ literal: fn[0].replace(/\($/, "(...)"), where: "script string" });
      else if (/[:=]/.test(text)) {
        for (const m of text.matchAll(attr)) {
          const hit = findColour(m[2]);
          if (hit) out.push({ literal: hit, where: `${m[1].toLowerCase()} in markup string` });
        }
        if (/[;{]/.test(text) || text.includes(":")) {
          for (const m of text.matchAll(/(?<![\w-])([\w-]+)\s*:\s*([^;"'}]*)/g)) {
            const p = kebab(m[1]);
            if (!COLOUR_PROPS.has(p) && !p.startsWith("--")) continue;
            const hit = findColour(m[2], !text.includes(";"));
            if (hit) out.push({ literal: hit, where: `css in script string (${p})` });
          }
        }
      }
    }
  }
}

export function sceneColourFindings(source: string): ColourFinding[] {
  const { scripts, styleBlocks, tags } = htmlParts(source);
  const out: ColourFinding[] = [];
  scanMarkup(tags, out);
  for (const css of styleBlocks) scanStyleBlock(css, out);
  for (const code of scripts) scanScript(code, out);
  return out;
}

export function sceneColourIssues(source: string): string[] {
  const findings = sceneColourFindings(source);
  if (!findings.length) return [];
  const seen = new Set<string>();
  const shown: string[] = [];
  for (const f of findings) {
    const key = `${f.literal.toLowerCase()}|${f.where}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (shown.length < 4) shown.push(`${f.literal} in ${f.where}`);
  }
  const more = seen.size > shown.length ? `, +${seen.size - shown.length} more` : "";
  return [
    `Scene hardcodes colours (${shown.join("; ")}${more}); use only theme tokens such as var(--ink), var(--ink-soft), var(--panel), var(--accent), var(--sa)..var(--sf) with var(--on-sa)..var(--on-sf) for text on them, so the scene follows the chosen theme. Replace each literal with a var(--token); animate opacity or transforms instead of tweening between colours`,
  ];
}
