import privacyMd from "./gizlilik.md?raw";
import termsMd from "./kullanim-sartlari.md?raw";
import kvkkMd from "./kvkk.md?raw";
import type { LegalPageId } from "../state/nav";

export const LEGAL_PAGES: Record<LegalPageId, string> = {
  gizlilik: privacyMd,
  "kullanim-sartlari": termsMd,
  kvkk: kvkkMd,
};
