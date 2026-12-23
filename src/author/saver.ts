import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface SaveOptions {
  xml: string;
  filename?: string;
  overwrite?: boolean;
}

export interface SaveResult {
  path: string;
  filename: string;
}

export async function saveExplainer(options: SaveOptions): Promise<SaveResult> {
  const { xml, filename, overwrite = false } = options;

  const explainersDir = join(process.cwd(), "explainers");
  await mkdir(explainersDir, { recursive: true });

  let finalFilename = filename;
  if (!finalFilename) {
    finalFilename = await generateFilename(xml);
  }

  if (!finalFilename.endsWith(".xml")) {
    finalFilename += ".xml";
  }

  if (!overwrite) {
    try {
      const files = await readdir(explainersDir);
      if (files.includes(finalFilename)) {
        const timestamp = Date.now();
        const baseName = finalFilename.replace(".xml", "");
        finalFilename = `${baseName}-${timestamp}.xml`;
      }
    } catch {}
  }

  await writeFile(join(explainersDir, finalFilename), xml, "utf-8");

  return {
    path: join("explainers", finalFilename),
    filename: finalFilename,
  };
}

export async function generateFilename(xml: string): Promise<string> {
  const title = xml.match(/<item\b[^>]*?\stitle="([^"]+)"/)?.[1];
  if (title) {
    const slug = slugify(title);
    if (slug) return slug;
  }
  return `explainer-${Date.now()}`;
}

const TR: Record<string, string> = {
  ç: "c",
  ğ: "g",
  ı: "i",
  İ: "i",
  ö: "o",
  ş: "s",
  ü: "u",
  Ç: "c",
  Ğ: "g",
  Ö: "o",
  Ş: "s",
  Ü: "u",
};

export function slugify(text: string): string {
  return text
    .replace(/[çğıİöşüÇĞÖŞÜ]/g, (ch) => TR[ch])
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60)
    .replace(/-$/, "");
}
