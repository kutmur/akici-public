export const DEFAULT_TITLE = "Anlatim";

export const MAX_TITLE_CHARS = 80;

export function cleanTitle(raw: string | undefined | null): string {
  const text = (raw ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#~]+/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return DEFAULT_TITLE;
  if (text.length <= MAX_TITLE_CHARS) return text;
  const room = MAX_TITLE_CHARS - 3;
  const head = text.slice(0, room + 1);
  const space = head.lastIndexOf(" ");

  const cut = space > 0 ? head.slice(0, space) : text.slice(0, room);
  return `${cut.replace(/[\s.,;:!?-]+$/, "")}...`;
}
