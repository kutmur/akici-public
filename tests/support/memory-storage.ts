import type { StoragePort, StorageVisibility } from "../../src/core/ports/storage";

export type MemoryStoragePort = Pick<StoragePort, "put" | "getBytes" | "exists" | "deletePrefix">;

export class MemoryStorage implements MemoryStoragePort {
  readonly files = new Map<string, Uint8Array>();
  readonly deletes: string[] = [];
  failDelete: (prefix: string, visibility: StorageVisibility) => boolean = () => false;
  afterDelete: (prefix: string, visibility: StorageVisibility) => void = () => undefined;
  beforePut: (key: string, visibility: StorageVisibility) => Promise<void> = async () => undefined;

  private static path(key: string, visibility: StorageVisibility): string {
    return `${visibility}:${key}`;
  }

  seed(key: string, visibility: StorageVisibility, body = "x"): void {
    this.files.set(MemoryStorage.path(key, visibility), new TextEncoder().encode(body));
  }

  seedJob(id: string): void {
    for (const visibility of ["public", "private"] as const) {
      this.seed(`jobs/${id}/explainer.xml`, visibility);
      this.seed(`jobs/${id}/voice-manifest.json`, visibility);
    }
  }

  keys(prefix: string, visibility: StorageVisibility): string[] {
    const head = MemoryStorage.path(prefix, visibility);
    return [...this.files.keys()].filter((k) => k.startsWith(head)).sort();
  }

  jobKeys(id: string): string[] {
    return [...this.keys(`jobs/${id}/`, "public"), ...this.keys(`jobs/${id}/`, "private")];
  }

  async put(
    key: string,
    body: Uint8Array | NodeJS.ReadableStream,
    opts: { contentType: string; visibility: StorageVisibility; cacheControl?: string },
  ): Promise<void> {
    if (!(body instanceof Uint8Array)) throw new Error("MemoryStorage only accepts bytes");
    await this.beforePut(key, opts.visibility);
    this.files.set(MemoryStorage.path(key, opts.visibility), body);
  }

  async getBytes(key: string, visibility: StorageVisibility): Promise<Uint8Array | null> {
    return this.files.get(MemoryStorage.path(key, visibility)) ?? null;
  }

  async exists(key: string, visibility: StorageVisibility): Promise<boolean> {
    return this.files.has(MemoryStorage.path(key, visibility));
  }

  async deletePrefix(prefix: string, visibility: StorageVisibility): Promise<number> {
    this.deletes.push(`${visibility}:${prefix}`);
    if (this.failDelete(prefix, visibility)) throw new Error("storage unavailable");
    const doomed = this.keys(prefix, visibility);
    for (const k of doomed) this.files.delete(k);
    this.afterDelete(prefix, visibility);
    return doomed.length;
  }
}
