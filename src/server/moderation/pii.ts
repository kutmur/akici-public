export type PiiKind = "email" | "phone" | "tckn" | "iban";

const EMAIL =
  /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24})(?![A-Za-z0-9-])/g;

const EXAMPLE_DOMAINS: readonly string[] = ["example.com", "example.org", "example.net"];
const EXAMPLE_TLDS: readonly string[] = ["test", "example", "invalid", "localhost"];

function isExampleDomain(domain: string): boolean {
  const d = domain.toLowerCase();
  if (d === "localhost") return true;
  if (EXAMPLE_DOMAINS.some((x) => d === x || d.endsWith(`.${x}`))) return true;
  const tld = d.slice(d.lastIndexOf(".") + 1);
  return EXAMPLE_TLDS.includes(tld);
}

function hasRealEmail(text: string): boolean {
  if (!text.includes("@")) return false;
  for (const m of text.matchAll(EMAIL)) {
    const local = m[1];
    const domain = m[2];
    if (local.toLowerCase() === "git") continue;
    if (isExampleDomain(domain)) continue;
    return true;
  }
  return false;
}

const SEP = String.raw`[\s.\-]?`;
const PHONES: readonly RegExp[] = [
  new RegExp(String.raw`(?<![\d])(?:(?:\+|00)90${SEP}\(?|0${SEP}\(?)5\d{2}\)?${SEP}\d{3}${SEP}\d{2}${SEP}\d{2}(?!\d)`),
  new RegExp(String.raw`(?<![\d+])5\d{2}[\s.\-]\d{3}[\s.\-]\d{2}[\s.\-]\d{2}(?!\d)`),
  new RegExp(
    String.raw`(?<![\d])(?:(?:\+|00)90${SEP}\(?|0${SEP}\(?)[234]\d{2}\)?${SEP}\d{3}${SEP}\d{2}${SEP}\d{2}(?!\d)`,
  ),
];

const TCKN = /(?<![\d])[1-9]\d{10}(?!\d)/g;
const TCKN_CONTEXT = /(?<![A-Za-z])(?:t\.?\s?c\.?(?![A-Za-z])|tckn|kimlik)/i;
const TCKN_CONTEXT_BEFORE = 24;
const TCKN_CONTEXT_AFTER = 12;

function tcknHasContext(text: string, index: number, length: number): boolean {
  const before = text.slice(Math.max(0, index - TCKN_CONTEXT_BEFORE), index);
  const after = text.slice(index + length, index + length + TCKN_CONTEXT_AFTER);
  return TCKN_CONTEXT.test(before) || TCKN_CONTEXT.test(after);
}
const IBAN = /(?<![A-Za-z0-9])TR\s?\d{2}(?:\s?\d{4}){5}\s?\d{2}(?![A-Za-z0-9])/gi;

export function isValidTckn(value: string): boolean {
  if (!/^[1-9]\d{10}$/.test(value)) return false;
  const d = [...value].map(Number);
  const odd = d[0] + d[2] + d[4] + d[6] + d[8];
  const even = d[1] + d[3] + d[5] + d[7];
  const tenth = (((odd * 7 - even) % 10) + 10) % 10;
  if (d[9] !== tenth) return false;
  return d.slice(0, 10).reduce((a, b) => a + b, 0) % 10 === d[10];
}

export function isValidIban(value: string): boolean {
  const compact = value.replace(/\s+/g, "").toUpperCase();
  if (!/^TR\d{24}$/.test(compact)) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const n = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of n) rem = (rem * 10 + Number(digit)) % 97;
  }
  return rem === 1;
}

export function detectPii(texts: readonly string[]): PiiKind[] {
  const found = new Set<PiiKind>();
  for (const text of texts) {
    if (hasRealEmail(text)) found.add("email");
    for (const m of text.matchAll(IBAN)) if (isValidIban(m[0])) found.add("iban");
    for (const m of text.matchAll(TCKN)) {
      if (isValidTckn(m[0]) && tcknHasContext(text, m.index ?? 0, m[0].length)) found.add("tckn");
    }
    if (PHONES.some((re) => re.test(text))) found.add("phone");
  }
  return [...found].sort();
}
