import type { ReactNode } from "react";

export type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] };

const HEADING = /^(#{1,3})\s+(.*)$/;
const UL = /^[-*]\s+(.*)$/;
const OL = /^\d+\.\s+(.*)$/;
const QUOTE = /^>\s?(.*)$/;

export function parseBlocks(src: string): Block[] {
  const blocks: Block[] = [];
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  let quote: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flush = () => {
    if (para.length) blocks.push({ kind: "paragraph", text: para.join(" ") });
    if (quote.length) blocks.push({ kind: "quote", text: quote.join(" ") });
    if (list) blocks.push({ kind: "list", ordered: list.ordered, items: list.items });
    para = [];
    quote = [];
    list = null;
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (line === "") {
      flush();
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      flush();
      blocks.push({ kind: "heading", level: (h[1] ?? "#").length as 1 | 2 | 3, text: h[2] ?? "" });
      continue;
    }
    const q = QUOTE.exec(line);
    if (q) {
      if (!quote.length) flush();
      quote.push(q[1] ?? "");
      continue;
    }
    const ul = UL.exec(line);
    const ol = ul ? null : OL.exec(line);
    const item = ul ?? ol;
    if (item) {
      const ordered = ol !== null;
      if (!list || list.ordered !== ordered) {
        flush();
        list = { ordered, items: [] };
      }
      list.items.push(item[1] ?? "");
      continue;
    }
    if (quote.length || list) flush();
    para.push(line);
  }
  flush();
  return blocks;
}

export function isSafeHref(href: string): boolean {
  if (/^https?:\/\/[^\s]+$/i.test(href)) return true;
  if (/^mailto:[^\s]+$/i.test(href)) return true;
  return /^\/(?![/\\])[^\s]*$/.test(href);
}

const INLINE = /\[([^\]]+)\]\(([^)\s]*)\)|\*\*(.+?)\*\*|\*(.+?)\*/;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  while (rest.length > 0) {
    const m = INLINE.exec(rest);
    if (!m) {
      out.push(rest);
      break;
    }
    if (m.index > 0) out.push(rest.slice(0, m.index));
    const key = `${keyPrefix}-${n++}`;
    if (m[1] !== undefined) {
      const label = m[1];
      const href = m[2] ?? "";
      if (isSafeHref(href)) {
        const external = /^https?:/i.test(href);
        out.push(
          <a
            key={key}
            href={href}
            className="underline"
            {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})}
          >
            {renderInline(label, key)}
          </a>,
        );
      } else {
        out.push(label);
      }
    } else if (m[3] !== undefined) {
      out.push(<strong key={key}>{renderInline(m[3], key)}</strong>);
    } else if (m[4] !== undefined) {
      out.push(<em key={key}>{renderInline(m[4], key)}</em>);
    }
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

const HEADING_CLASS: Record<1 | 2 | 3, string> = {
  1: "mb-4 mt-2 text-[34px] leading-tight",
  2: "mb-2 mt-8 text-[22px]",
  3: "mb-2 mt-6 text-[17px] font-semibold",
};

export function Markdown({ source }: { source: string }) {
  const blocks = parseBlocks(source);
  return (
    <>
      {blocks.map((b, i) => {
        const key = `b${i}`;
        switch (b.kind) {
          case "heading": {
            const Tag = b.level === 1 ? "h1" : b.level === 2 ? "h2" : "h3";
            return (
              <Tag key={key} className={HEADING_CLASS[b.level]} style={{ fontFamily: "'Instrument Serif', serif" }}>
                {renderInline(b.text, key)}
              </Tag>
            );
          }
          case "paragraph":
            return (
              <p key={key} className="mb-3 text-[15px] leading-relaxed">
                {renderInline(b.text, key)}
              </p>
            );
          case "quote":
            return (
              <blockquote
                key={key}
                className="mb-6 border-l-4 px-4 py-3 text-[14px] font-semibold"
                style={{ borderColor: "currentColor" }}
              >
                {renderInline(b.text, key)}
              </blockquote>
            );
          case "list": {
            const Tag = b.ordered ? "ol" : "ul";
            return (
              <Tag
                key={key}
                className={`mb-4 flex ${b.ordered ? "list-decimal" : "list-disc"} flex-col gap-2 pl-5 text-[15px] leading-relaxed`}
              >
                {b.items.map((it, j) => (
                  <li key={`${key}-${j}`}>{renderInline(it, `${key}-${j}`)}</li>
                ))}
              </Tag>
            );
          }
        }
      })}
    </>
  );
}
