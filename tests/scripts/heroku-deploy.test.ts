import { describe, expect, it, vi } from "vitest";
import {
  buildRequest,
  buildStatusRequest,
  checkGuards,
  deploy,
  parseArgs,
  sourceRequest,
  uploadRequest,
} from "../../scripts/heroku/deploy";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("parseArgs", () => {
  it("reads --app and --allow-branch", () => {
    expect(parseArgs(["--app", "my-app"])).toEqual({ app: "my-app", allowBranch: false });
    expect(parseArgs(["--app=my-app", "--allow-branch"])).toEqual({ app: "my-app", allowBranch: true });
  });
  it("rejects a missing, malformed or unknown argument", () => {
    expect(() => parseArgs([])).toThrow(/Usage/);
    expect(() => parseArgs(["--app"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--app", "Bad_Name"])).toThrow(/Invalid/);
    expect(() => parseArgs(["--app", "ok-app", "--force"])).toThrow(/Unknown/);
  });
});

describe("checkGuards", () => {
  const clean = { porcelain: "", head: "abc", originMain: "abc" };
  it("passes a clean tree on origin/main", () => {
    expect(() => checkGuards(clean, false)).not.toThrow();
  });
  it("refuses a dirty tree even with --allow-branch", () => {
    expect(() => checkGuards({ ...clean, porcelain: " M a.ts" }, true)).toThrow(/dirty/);
  });
  it("refuses HEAD that differs from origin/main unless allowed", () => {
    const off = { ...clean, head: "def" };
    expect(() => checkGuards(off, false)).toThrow(/origin\/main/);
    expect(() => checkGuards(off, true)).not.toThrow();
  });
});

describe("request building", () => {
  it("builds the Platform API requests", () => {
    const s = sourceRequest("app", "tok");
    expect(s.url).toBe("https://api.heroku.com/apps/app/sources");
    expect(s.init.method).toBe("POST");
    expect(s.init.headers).toEqual({ Authorization: "Bearer tok", Accept: "application/vnd.heroku+json; version=3" });
    const u = uploadRequest("https://put", new Uint8Array([1]));
    expect(u.init.method).toBe("PUT");
    expect(u.init.headers).toEqual({ "Content-Type": "" });
    const b = buildRequest("app", "tok", "https://get", "abc1234");
    expect(b.url).toBe("https://api.heroku.com/apps/app/builds");
    expect(JSON.parse(String(b.init.body))).toEqual({ source_blob: { url: "https://get", version: "abc1234" } });
    expect(buildStatusRequest("app", "tok", "id1").url).toBe("https://api.heroku.com/apps/app/builds/id1");
  });
});

describe("deploy", () => {
  function rig(statuses: string[]) {
    const calls: Array<{ url: string; method: string }> = [];
    let poll = 0;
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      calls.push({ url: u, method });
      if (u.endsWith("/sources"))
        return json({ source_blob: { put_url: "https://put.test/x", get_url: "https://get.test/x" } });
      if (u === "https://put.test/x") return new Response(null, { status: 200 });
      if (u.endsWith("/builds") && method === "POST")
        return json({ id: "b1", output_stream_url: "https://out.test/s" });
      if (u === "https://out.test/s") return new Response("build log line\n");
      if (u.endsWith("/builds/b1")) return json({ status: statuses[Math.min(poll++, statuses.length - 1)] });
      return new Response("nope", { status: 404 });
    });
    const out: string[] = [];
    const deps = {
      fetch: fetchMock as unknown as typeof fetch,
      write: (s: string) => out.push(s),
      sleep: async () => undefined,
    };
    return { deps, calls, out };
  }
  const input = { app: "app", token: "SECRET-TOKEN", archive: new Uint8Array([1, 2]), version: "abc1234" };

  it("uploads, builds, streams and returns on success", async () => {
    const { deps, calls, out } = rig(["pending", "succeeded"]);
    await expect(deploy(deps, input)).resolves.toEqual({ buildId: "b1" });
    expect(calls.map((c) => `${c.method} ${c.url}`).slice(0, 3)).toEqual([
      "POST https://api.heroku.com/apps/app/sources",
      "PUT https://put.test/x",
      "POST https://api.heroku.com/apps/app/builds",
    ]);
    expect(out.join("")).toContain("build log line");
    expect(out.join("")).not.toContain("SECRET-TOKEN");
  });
  it("throws when the build fails", async () => {
    const { deps } = rig(["failed"]);
    await expect(deploy(deps, input)).rejects.toThrow(/failed/);
  });
  it("throws when the upload is rejected", async () => {
    const { deps } = rig(["succeeded"]);
    const inner = deps.fetch;
    deps.fetch = (async (u: string | URL | Request, i?: RequestInit) =>
      String(u) === "https://put.test/x" ? new Response(null, { status: 403 }) : inner(u, i)) as typeof fetch;
    await expect(deploy(deps, input)).rejects.toThrow(/Uploading/);
  });
  it("gives up after the poll limit", async () => {
    const { deps } = rig(["pending"]);
    await expect(deploy({ ...deps, maxPolls: 2 }, input)).rejects.toThrow(/may still finish.*heroku builds -a app/);
  });
  it("never puts the token in an error from a failed request", async () => {
    const { deps } = rig(["succeeded"]);
    deps.fetch = (async () => {
      throw new Error("connect failed with Authorization: Bearer SECRET-TOKEN");
    }) as unknown as typeof fetch;
    const err = await deploy(deps, input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).not.toContain("SECRET-TOKEN");
  });
  it("rejects a build response that is not JSON or has no id", async () => {
    for (const buildRes of [() => new Response("<html>", { status: 200 }), () => json({ output_stream_url: "x" })]) {
      const { deps } = rig(["succeeded"]);
      const inner = deps.fetch;
      deps.fetch = (async (u: string | URL | Request, i?: RequestInit) =>
        String(u).endsWith("/builds") && i?.method === "POST" ? buildRes() : inner(u, i)) as typeof fetch;
      await expect(deploy(deps, input)).rejects.toThrow(/unexpected body|build id/);
    }
  });
  it("aborts a log stream that never ends once the build has finished", async () => {
    const { deps } = rig(["succeeded"]);
    const inner = deps.fetch;
    let aborted = false;
    deps.fetch = (async (u: string | URL | Request, i?: RequestInit) => {
      if (String(u) !== "https://out.test/s") return inner(u, i);
      return new Promise<Response>((_resolve, reject) => {
        i?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      });
    }) as typeof fetch;
    await expect(deploy({ ...deps, streamGraceMs: 20 }, input)).resolves.toEqual({ buildId: "b1" });
    expect(aborted).toBe(true);
  });
});
