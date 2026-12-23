import { CLOUDFLARE_IPV4, CLOUDFLARE_IPV6 } from "./cloudflare-ips";

export interface ParsedIp {
  version: 4 | 6;
  value: bigint;
}

interface ParsedCidr extends ParsedIp {
  bits: number;
}

function parseV4(text: string): bigint | undefined {
  const parts = text.split(".");
  if (parts.length !== 4) return undefined;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const n = Number(part);
    if (n > 255) return undefined;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function parseV6(text: string): bigint | undefined {
  if (!/^[0-9a-fA-F:.]+$/.test(text) || !text.includes(":")) return undefined;
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const groupsOf = (s: string): string[] | undefined => {
    if (s === "") return [];
    const out: string[] = [];
    const parts = s.split(":");
    for (const [i, part] of parts.entries()) {
      if (part.includes(".")) {
        if (i !== parts.length - 1) return undefined;
        const v4 = parseV4(part);
        if (v4 === undefined) return undefined;
        out.push(((v4 >> 16n) & 0xffffn).toString(16), (v4 & 0xffffn).toString(16));
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return undefined;
        out.push(part);
      }
    }
    return out;
  };
  const head = groupsOf(halves[0] ?? "");
  const tail = halves.length === 2 ? groupsOf(halves[1] ?? "") : [];
  if (!head || !tail) return undefined;
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return undefined;
    groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return undefined;
  let value = 0n;
  for (const g of groups) value = (value << 16n) | BigInt(parseInt(g, 16));
  return value;
}

export function parseIp(raw: string): ParsedIp | undefined {
  const text = raw.trim().replace(/^\[|\]$/g, "");
  const zone = text.indexOf("%");
  const bare = zone === -1 ? text : text.slice(0, zone);
  const v4 = parseV4(bare);
  if (v4 !== undefined) return { version: 4, value: v4 };
  const v6 = parseV6(bare);
  if (v6 === undefined) return undefined;
  if (v6 >> 32n === 0xffffn) return { version: 4, value: v6 & 0xffffffffn };
  return { version: 6, value: v6 };
}

export function parseCidr(raw: string): ParsedCidr | undefined {
  const slash = raw.indexOf("/");
  if (slash === -1) return undefined;
  const ip = parseIp(raw.slice(0, slash));
  const lenText = raw.slice(slash + 1);
  if (!ip || !/^\d{1,3}$/.test(lenText)) return undefined;
  const bits = Number(lenText);
  if (bits > (ip.version === 4 ? 32 : 128)) return undefined;
  return { ...ip, bits };
}

export function ipInCidr(ip: ParsedIp, cidr: ParsedCidr): boolean {
  if (ip.version !== cidr.version) return false;
  const width = cidr.version === 4 ? 32n : 128n;
  const shift = width - BigInt(cidr.bits);
  return ip.value >> shift === cidr.value >> shift;
}

export function createRangeMatcher(cidrs: readonly string[]): (ip: string) => boolean {
  const parsed = cidrs.flatMap((c) => {
    const p = parseCidr(c);
    return p ? [p] : [];
  });
  return (ip) => {
    const addr = parseIp(ip);
    return addr !== undefined && parsed.some((c) => ipInCidr(addr, c));
  };
}

export const isCloudflareIp = createRangeMatcher([...CLOUDFLARE_IPV4, ...CLOUDFLARE_IPV6]);
