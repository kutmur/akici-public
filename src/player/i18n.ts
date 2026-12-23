export type PlayerLang = "tr" | "en";

type Plural = { one: string; other: string };

interface PlayerMessages {
  codeAbove: Plural;
  codeBelow: Plural;
}

const MESSAGES: Record<PlayerLang, PlayerMessages> = {
  tr: {
    codeAbove: { one: "^ {n} satır daha yukarıda", other: "^ {n} satır daha yukarıda" },
    codeBelow: { one: "v {n} satır daha aşağıda", other: "v {n} satır daha aşağıda" },
  },
  en: {
    codeAbove: { one: "^ {n} more line above", other: "^ {n} more lines above" },
    codeBelow: { one: "v {n} more line below", other: "v {n} more lines below" },
  },
};

export function playerPlural(lang: PlayerLang, key: keyof PlayerMessages, n: number): string {
  const forms = MESSAGES[lang][key];
  return (n === 1 ? forms.one : forms.other).replace("{n}", String(n));
}
