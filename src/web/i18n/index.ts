import { en } from "./en";
import { tr, type MessageKey, type Messages } from "./tr";

export type Lang = "tr" | "en";
export type { MessageKey, Messages };

export const dictionaries: Record<Lang, Messages> = { tr, en };

export function format(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

export function translate(lang: Lang, key: MessageKey, vars?: Record<string, string | number>): string {
  return format(dictionaries[lang][key], vars);
}
