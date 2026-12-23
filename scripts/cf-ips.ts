import { writeFile } from "node:fs/promises";

const TARGET = "src/server/http/cloudflare-ips.ts";
const CIDR = /^[0-9a-fA-F:.]+\/\d{1,3}$/;

async function list(url: string): Promise<string[]> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const lines = (await res.text())
    .split(/\s+/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (lines.length === 0 || !lines.every((l) => CIDR.test(l))) throw new Error(`${url} returned unexpected content`);
  return lines;
}

function block(name: string, lines: string[]): string {
  return `export const ${name}: readonly string[] = [\n${lines.map((l) => `  "${l}",`).join("\n")}\n];\n`;
}

const v4 = await list("https://www.cloudflare.com/ips-v4");
const v6 = await list("https://www.cloudflare.com/ips-v6");
await writeFile(TARGET, `${block("CLOUDFLARE_IPV4", v4)}\n${block("CLOUDFLARE_IPV6", v6)}`);
console.log(`wrote ${TARGET}: ${v4.length} IPv4 and ${v6.length} IPv6 ranges`);
