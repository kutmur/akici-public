import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { format } from "prettier";

const GROUPS: Record<string, string[]> = {
  science: [
    "atom",
    "flask-conical",
    "flask-round",
    "microscope",
    "telescope",
    "dna",
    "test-tube",
    "magnet",
    "orbit",
    "satellite",
    "rocket",
    "zap",
    "flame",
    "droplet",
    "droplets",
    "thermometer",
    "radiation",
    "biohazard",
    "pill",
    "syringe",
  ],
  math: [
    "calculator",
    "sigma",
    "pi",
    "percent",
    "plus",
    "minus",
    "x",
    "divide",
    "equal",
    "infinity",
    "square-function",
    "triangle",
    "circle",
    "square",
    "hexagon",
    "ruler",
    "compass",
    "shapes",
    "variable",
    "radical",
  ],
  finance: [
    "dollar-sign",
    "euro",
    "coins",
    "banknote",
    "wallet",
    "piggy-bank",
    "credit-card",
    "landmark",
    "receipt",
    "trending-up",
    "trending-down",
    "chart-line",
    "chart-column",
    "chart-pie",
    "scale",
    "briefcase",
    "building",
    "shopping-cart",
    "store",
    "handshake",
    "badge-percent",
  ],
  tech: [
    "cpu",
    "server",
    "database",
    "cloud",
    "code",
    "terminal",
    "laptop",
    "smartphone",
    "monitor",
    "wifi",
    "globe",
    "network",
    "lock",
    "key",
    "shield",
    "bug",
    "git-branch",
    "binary",
    "bot",
    "hard-drive",
    "keyboard",
    "battery",
    "plug",
    "circuit-board",
    "qr-code",
  ],
  nature: [
    "leaf",
    "tree-pine",
    "sprout",
    "flower",
    "sun",
    "moon",
    "cloud-rain",
    "snowflake",
    "wind",
    "mountain",
    "waves-horizontal",
    "earth",
    "bird",
    "fish",
    "cat",
    "dog",
    "rabbit",
    "trees",
    "cloud-sun",
    "rainbow",
    "sunrise",
  ],
  health: [
    "heart",
    "heart-pulse",
    "activity",
    "stethoscope",
    "brain",
    "eye",
    "ear",
    "bone",
    "apple",
    "dumbbell",
    "hospital",
    "cross",
  ],
  history: [
    "scroll",
    "castle",
    "crown",
    "swords",
    "hourglass",
    "book-open",
    "library",
    "map",
    "anchor",
    "flag",
    "award",
    "trophy",
    "ship",
    "newspaper",
    "feather",
  ],
  people: [
    "user",
    "users",
    "user-round",
    "baby",
    "graduation-cap",
    "person-arms-spread",
    "message-circle",
    "face-slightly-smiling",
    "face-slightly-frowning",
    "messages-square",
    "hand",
    "contact",
  ],
  arrows: [
    "arrow-up",
    "arrow-down",
    "arrow-left",
    "arrow-right",
    "arrow-up-right",
    "arrow-down-right",
    "arrow-left-right",
    "arrow-up-down",
    "move-right",
    "refresh-cw",
    "rotate-ccw",
    "repeat",
    "undo-2",
    "redo-2",
    "corner-down-right",
    "chevron-right",
    "chevrons-right",
    "merge",
    "split",
    "shuffle",
  ],
  ui: [
    "check",
    "circle-check",
    "circle-x",
    "circle-exclamation-point",
    "triangle-exclamation-point",
    "info",
    "circle-question-mark",
    "search",
    "settings",
    "menu",
    "list",
    "list-checks",
    "layers",
    "funnel",
    "clock",
    "calendar",
    "bell",
    "star",
    "lightbulb",
    "target",
    "puzzle",
    "bookmark",
    "tag",
    "link",
    "mail",
    "image",
    "file-text",
    "folder",
    "download",
    "upload",
    "share-2",
    "play",
    "pause",
    "timer",
    "gauge",
    "sliders-horizontal",
  ],
};

type Node = [string, Record<string, string>];

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function markup(nodes: Node[]): string {
  return nodes
    .map(
      ([tag, attrs]) =>
        `<${tag}${Object.entries(attrs)
          .map(([k, v]) => ` ${k}="${esc(v)}"`)
          .join("")}/>`,
    )
    .join("");
}

export async function generateIcons(): Promise<{ names: string[]; namesTs: string; iconsTs: string }> {
  const require = createRequire(import.meta.url);
  const pkgDir = dirname(require.resolve("lucide-static/package.json"));
  const source = JSON.parse(readFileSync(join(pkgDir, "icon-nodes.json"), "utf8")) as Record<string, Node[]>;
  const names = [...new Set(Object.values(GROUPS).flat())].sort();
  const missing = names.filter((n) => !source[n]);
  if (missing.length) throw new Error(`Unknown Lucide icons: ${missing.join(", ")}`);
  const namesTs = `export const ICON_NAMES = ${JSON.stringify(names)} as const;\n\nexport type IconName = (typeof ICON_NAMES)[number];\n`;
  const iconsTs = `export const ICON_MARKUP: Record<string, string> = ${JSON.stringify(
    Object.fromEntries(names.map((n) => [n, markup(source[n])])),
  )};\n`;
  const fmt = (code: string) => format(code, { parser: "typescript", printWidth: 120 });
  return { names, namesTs: await fmt(namesTs), iconsTs: await fmt(iconsTs) };
}

async function main(): Promise<void> {
  const { names, namesTs, iconsTs } = await generateIcons();
  const outDir = join(process.cwd(), "src/player/toolkit");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "icon-names.generated.ts"), namesTs);
  writeFileSync(join(outDir, "icons.generated.ts"), iconsTs);
  console.log(`generated ${names.length} icons`);
}

if (process.argv[1] && /gen-icons\.ts$/.test(process.argv[1])) void main();
