import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { StorageError } from "../../../src/server/storage/errors";
import { R2Storage, type S3Command, type S3Like } from "../../../src/server/storage/r2";

class FakeS3 implements S3Like {
  sent: S3Command[] = [];
  handler: (c: S3Command) => unknown = () => ({});
  async send(c: S3Command): Promise<unknown> {
    this.sent.push(c);
    return this.handler(c);
  }
}

function make(fake: FakeS3): R2Storage {
  return new R2Storage({
    accountId: "acct",
    accessKeyId: "AKIDEXAMPLE",
    secretAccessKey: "SUPERSECRETVALUE",
    publicBucket: "pub",
    privateBucket: "priv",
    cdnBaseUrl: "https://cdn.example.com/",
    client: fake,
  });
}

const sdkError = (name: string, status: number) =>
  Object.assign(new Error(`${name} for bucket pub key k SUPERSECRETVALUE`), {
    name,
    $metadata: { httpStatusCode: status },
  });

describe("R2Storage", () => {
  it("puts bytes into the right bucket with headers", async () => {
    const f = new FakeS3();
    await make(f).put("a/b.mp3", new Uint8Array([1, 2]), {
      contentType: "audio/mpeg",
      visibility: "private",
      cacheControl: "no-cache",
    });
    const c = f.sent[0];
    expect(c).toBeInstanceOf(PutObjectCommand);
    expect(c.input).toMatchObject({
      Bucket: "priv",
      Key: "a/b.mp3",
      ContentType: "audio/mpeg",
      CacheControl: "no-cache",
    });
  });

  it("buffers streams", async () => {
    const f = new FakeS3();
    await make(f).put("s", Readable.from([Buffer.from("ab"), Buffer.from("cd")]), {
      contentType: "x/y",
      visibility: "public",
    });
    const body = (f.sent[0].input as { Body: Uint8Array }).Body;
    expect(Buffer.from(body).toString()).toBe("abcd");
  });

  it("getBytes: data, NoSuchKey -> null, other errors map", async () => {
    const f = new FakeS3();
    const s = make(f);
    f.handler = () => ({ Body: { transformToByteArray: async () => new Uint8Array([7]) } });
    expect(Array.from((await s.getBytes("k", "public")) ?? [])).toEqual([7]);
    expect(f.sent[0]).toBeInstanceOf(GetObjectCommand);
    f.handler = () => {
      throw sdkError("NoSuchKey", 404);
    };
    expect(await s.getBytes("k", "public")).toBeNull();
    expect(await s.getStream("k", "public")).toBeNull();
    f.handler = () => {
      throw sdkError("InternalError", 500);
    };
    await expect(s.getBytes("k", "public")).rejects.toMatchObject({ code: "STORAGE_ERROR", status: 500 });
  });

  it("getStream returns the stream and metadata", async () => {
    const f = new FakeS3();
    f.handler = () => ({ Body: Readable.from([Buffer.from("x")]), ContentType: "audio/mpeg", ContentLength: 1 });
    const got = await make(f).getStream("k", "private");
    expect(got).toMatchObject({ contentType: "audio/mpeg", size: 1 });
  });

  it("exists: true, 404 -> false, 403 -> error", async () => {
    const f = new FakeS3();
    const s = make(f);
    expect(await s.exists("k", "public")).toBe(true);
    expect(f.sent[0]).toBeInstanceOf(HeadObjectCommand);
    f.handler = () => {
      throw sdkError("NotFound", 404);
    };
    expect(await s.exists("k", "public")).toBe(false);
    f.handler = () => {
      throw sdkError("Forbidden", 403);
    };
    await expect(s.exists("k", "public")).rejects.toBeInstanceOf(StorageError);
  });

  it("publicUrl joins the CDN base; private signedUrl is not configured", async () => {
    const s = make(new FakeS3());
    expect(s.publicUrl("voice/x.mp3")).toBe("https://cdn.example.com/voice/x.mp3");
    expect(await s.signedUrl("voice/x.mp3", "public", 5)).toBe("https://cdn.example.com/voice/x.mp3");
    await expect(s.signedUrl("p", "private", 5)).rejects.toThrow(/not configured/);
  });

  it("deletePrefix pages the listing and deletes in batches of at most 1000", async () => {
    const f = new FakeS3();
    const mk = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => ({ Key: `p/${a + i}` }));
    let page = 0;
    f.handler = (c) => {
      if (c instanceof ListObjectsV2Command) {
        page++;
        return page === 1
          ? { Contents: mk(0, 1000), IsTruncated: true, NextContinuationToken: "t" }
          : { Contents: mk(1000, 1500), IsTruncated: false };
      }
      return {};
    };
    expect(await make(f).deletePrefix("p/", "public")).toBe(1500);
    const dels = f.sent.filter((c): c is DeleteObjectsCommand => c instanceof DeleteObjectsCommand);
    expect(dels.map((d) => d.input.Delete?.Objects?.length)).toEqual([1000, 500]);
    const lists = f.sent.filter((c): c is ListObjectsV2Command => c instanceof ListObjectsV2Command);
    expect(lists[1].input.ContinuationToken).toBe("t");
  });

  it("error messages carry only the status, never keys or secrets", async () => {
    const f = new FakeS3();
    f.handler = () => {
      throw sdkError("AccessDenied", 403);
    };
    const err = await make(f)
      .put("secret/key", new Uint8Array(1), { contentType: "x/y", visibility: "public" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageError);
    const text = JSON.stringify({ m: (err as Error).message, c: (err as StorageError).cause });
    expect(text).not.toMatch(/SUPERSECRET|secret\/key|pub/);
    expect((err as StorageError).message).toContain("403");
  });

  it("rejects invalid keys before sending", async () => {
    const f = new FakeS3();
    await expect(make(f).exists("../x", "public")).rejects.toThrow();
    expect(f.sent).toHaveLength(0);
  });
});
