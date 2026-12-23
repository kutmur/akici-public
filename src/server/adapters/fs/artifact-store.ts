import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { ExplainerMeta, ArtifactStore, Logger } from "../../../core/ports";
import { nullLogger } from "../log";

const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function assertJobId(jobId: string): void {
  if (!JOB_ID.test(jobId)) throw new Error("Invalid job id");
}

const metaSchema = z.object({
  id: z.string().regex(JOB_ID),
  title: z.string(),
  prompt: z.string(),
  language: z.enum(["auto", "tr", "en"]),
  createdAt: z.number().finite(),
  readyAt: z.number().finite(),
  durationS: z.number().finite().nonnegative(),
});

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export class FsArtifactStore implements ArtifactStore {
  readonly root: string;

  constructor(
    root = join(process.cwd(), "out", "jobs"),
    private readonly logger: Logger = nullLogger,
  ) {
    this.root = resolve(root);
  }

  jobDir(jobId: string): string {
    assertJobId(jobId);
    return join(this.root, jobId);
  }

  explainerPath(jobId: string): string {
    return join(this.jobDir(jobId), "explainer.xml");
  }

  private async atomicWrite(path: string, text: string): Promise<void> {
    await mkdir(join(path, ".."), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, text, "utf8");
    await rename(tmp, path);
  }

  async writeExplainer(jobId: string, xml: string): Promise<string> {
    const path = this.explainerPath(jobId);
    await this.atomicWrite(path, xml);
    return path;
  }

  async readExplainer(jobId: string): Promise<string> {
    return readFile(this.explainerPath(jobId), "utf8");
  }

  async writeMeta(jobId: string, meta: ExplainerMeta): Promise<void> {
    await this.atomicWrite(join(this.jobDir(jobId), "meta.json"), JSON.stringify(meta, null, 2) + "\n");
  }

  async readMeta(jobId: string): Promise<ExplainerMeta | undefined> {
    const path = join(this.jobDir(jobId), "meta.json");
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch {
      return undefined;
    }
    try {
      const parsed = metaSchema.safeParse(JSON.parse(raw));
      if (parsed.success && parsed.data.id === jobId) return parsed.data;
      this.logger.warn("Ignoring invalid meta.json", { jobId });
    } catch {
      this.logger.warn("Ignoring unreadable meta.json", { jobId });
    }
    return undefined;
  }

  async listReady(): Promise<ExplainerMeta[]> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch {
      return [];
    }
    const found: ExplainerMeta[] = [];
    for (const name of names) {
      if (!JOB_ID.test(name)) continue;
      const meta = await this.readMeta(name);
      if (meta && (await exists(this.explainerPath(name)))) found.push(meta);
    }
    return found.sort((a, b) => b.createdAt - a.createdAt);
  }
}
