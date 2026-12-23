import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { StoragePort, StorageVisibility } from "../../core/ports/storage";
import { StorageError } from "./errors";
import { assertValidKey, assertValidPrefix } from "./keys";

export const MAX_BUFFERED_STREAM_BYTES = 50 * 1024 * 1024;

const DELETE_BATCH = 1000;

export type S3Command =
  PutObjectCommand | GetObjectCommand | HeadObjectCommand | ListObjectsV2Command | DeleteObjectsCommand;

export interface S3Like {
  send(command: S3Command): Promise<unknown>;
}

export interface R2Options {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBucket: string;
  privateBucket: string;
  cdnBaseUrl: string;

  client?: S3Like;
}

function realClient(o: R2Options): S3Like {
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${o.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey },
  });
  return { send: (command) => client.send(command as PutObjectCommand) };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function statusOf(e: unknown): number | undefined {
  if (!isObj(e)) return undefined;
  const meta = e.$metadata;
  if (isObj(meta) && typeof meta.httpStatusCode === "number") return meta.httpStatusCode;
  return undefined;
}

function isMissing(e: unknown): boolean {
  if (statusOf(e) === 404) return true;
  return isObj(e) && (e.name === "NoSuchKey" || e.name === "NotFound");
}

function toStorageError(e: unknown): StorageError {
  if (e instanceof StorageError) return e;

  return new StorageError("Object storage request failed.", statusOf(e));
}

async function collect(stream: NodeJS.ReadableStream): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const b = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array);
    total += b.length;
    if (total > MAX_BUFFERED_STREAM_BYTES) throw new StorageError("Stream body exceeds the upload buffer limit.");
    chunks.push(b);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

function isNodeStream(v: unknown): v is NodeJS.ReadableStream {
  return isObj(v) && typeof v.pipe === "function";
}

export class R2Storage implements StoragePort {
  private readonly client: S3Like;
  private readonly cdn: string;

  constructor(private readonly o: R2Options) {
    this.client = o.client ?? realClient(o);
    this.cdn = o.cdnBaseUrl.replace(/\/+$/, "");
  }

  private bucket(vis: StorageVisibility): string {
    return vis === "public" ? this.o.publicBucket : this.o.privateBucket;
  }

  async put(
    key: string,
    body: Uint8Array | NodeJS.ReadableStream,
    opts: { contentType: string; visibility: StorageVisibility; cacheControl?: string },
  ): Promise<void> {
    assertValidKey(key);
    const bytes = body instanceof Uint8Array ? body : await collect(body);
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket(opts.visibility),
          Key: key,
          Body: bytes,
          ContentType: opts.contentType,
          CacheControl: opts.cacheControl,
        }),
      );
    } catch (e) {
      throw toStorageError(e);
    }
  }

  private async get(key: string, vis: StorageVisibility): Promise<Record<string, unknown> | null> {
    assertValidKey(key);
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket(vis), Key: key }));
      return isObj(res) ? res : null;
    } catch (e) {
      if (isMissing(e)) return null;
      throw toStorageError(e);
    }
  }

  async getBytes(key: string, visibility: StorageVisibility): Promise<Uint8Array | null> {
    const res = await this.get(key, visibility);
    if (!res) return null;
    const bodyVal = res.Body;
    try {
      if (isObj(bodyVal) && typeof bodyVal.transformToByteArray === "function") {
        return (await (bodyVal as { transformToByteArray(): Promise<Uint8Array> }).transformToByteArray()) ?? null;
      }
      if (isNodeStream(bodyVal)) return await collect(bodyVal);
    } catch (e) {
      throw toStorageError(e);
    }
    return null;
  }

  async getStream(
    key: string,
    visibility: StorageVisibility,
  ): Promise<{ stream: NodeJS.ReadableStream; contentType?: string; size?: number } | null> {
    const res = await this.get(key, visibility);
    if (!res || !isNodeStream(res.Body)) return null;
    return {
      stream: res.Body,
      contentType: typeof res.ContentType === "string" ? res.ContentType : undefined,
      size: typeof res.ContentLength === "number" ? res.ContentLength : undefined,
    };
  }

  async exists(key: string, visibility: StorageVisibility): Promise<boolean> {
    assertValidKey(key);
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket(visibility), Key: key }));
      return true;
    } catch (e) {
      if (isMissing(e)) return false;
      throw toStorageError(e);
    }
  }

  publicUrl(key: string): string {
    assertValidKey(key);
    return `${this.cdn}/${key}`;
  }

  async signedUrl(key: string, visibility: StorageVisibility, _ttlSec: number): Promise<string> {
    assertValidKey(key);
    if (visibility === "public") return this.publicUrl(key);

    throw new StorageError("Signed URLs for private R2 objects are not configured (presigner not installed).");
  }

  async deletePrefix(prefix: string, visibility: StorageVisibility): Promise<number> {
    assertValidPrefix(prefix);
    const Bucket = this.bucket(visibility);
    let deleted = 0;
    let token: string | undefined;
    try {
      do {
        const res = await this.client.send(
          new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: DELETE_BATCH }),
        );
        const page = isObj(res) ? res : {};
        const contents = Array.isArray(page.Contents) ? page.Contents : [];
        const keys: string[] = [];
        for (const c of contents) if (isObj(c) && typeof c.Key === "string") keys.push(c.Key);
        for (let i = 0; i < keys.length; i += DELETE_BATCH) {
          const batch = keys.slice(i, i + DELETE_BATCH);
          await this.client.send(
            new DeleteObjectsCommand({ Bucket, Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true } }),
          );
          deleted += batch.length;
        }
        token =
          page.IsTruncated === true && typeof page.NextContinuationToken === "string"
            ? page.NextContinuationToken
            : undefined;
      } while (token);
    } catch (e) {
      throw toStorageError(e);
    }
    return deleted;
  }
}
