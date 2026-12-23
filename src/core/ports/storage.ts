export type StorageVisibility = "public" | "private";

export interface StoragePort {
  put(
    key: string,
    body: Uint8Array | NodeJS.ReadableStream,
    opts: { contentType: string; visibility: StorageVisibility; cacheControl?: string },
  ): Promise<void>;
  getBytes(key: string, visibility: StorageVisibility): Promise<Uint8Array | null>;
  getStream(
    key: string,
    visibility: StorageVisibility,
  ): Promise<{ stream: NodeJS.ReadableStream; contentType?: string; size?: number } | null>;
  exists(key: string, visibility: StorageVisibility): Promise<boolean>;

  publicUrl(key: string): string;
  signedUrl(key: string, visibility: StorageVisibility, ttlSec: number): Promise<string>;

  deletePrefix(prefix: string, visibility: StorageVisibility): Promise<number>;
}
