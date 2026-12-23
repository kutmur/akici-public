export interface DeployArgs {
  app: string;
  allowBranch: boolean;
}

const APP_NAME = /^[a-z][a-z0-9-]{1,28}[a-z0-9]$/;
const API = "https://api.heroku.com";
const ACCEPT = "application/vnd.heroku+json; version=3";

export function parseArgs(argv: readonly string[]): DeployArgs {
  let app = "";
  let allowBranch = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === "--allow-branch") allowBranch = true;
    else if (a === "--app") {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error("--app needs a value");
      app = v;
    } else if (a.startsWith("--app=")) app = a.slice("--app=".length);
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (app === "") throw new Error("Usage: npm run deploy:heroku -- --app <name> [--allow-branch]");
  if (!APP_NAME.test(app)) throw new Error(`Invalid Heroku app name: ${app}`);
  return { app, allowBranch };
}

export interface RepoState {
  porcelain: string;
  head: string;
  originMain: string;
}

export function checkGuards(state: RepoState, allowBranch: boolean): void {
  if (state.porcelain.trim() !== "") throw new Error("The worktree is dirty. Commit or stash your changes first.");
  if (!allowBranch && state.head.trim() !== state.originMain.trim()) {
    throw new Error("HEAD is not origin/main. Check out the latest main, or pass --allow-branch to override.");
  }
}

export interface PlannedRequest {
  url: string;
  init: { method: string; headers: Record<string, string>; body?: string | Uint8Array };
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, Accept: ACCEPT };
}

export function sourceRequest(app: string, token: string): PlannedRequest {
  return { url: `${API}/apps/${app}/sources`, init: { method: "POST", headers: authHeaders(token) } };
}

export function uploadRequest(putUrl: string, body: Uint8Array): PlannedRequest {
  return { url: putUrl, init: { method: "PUT", headers: { "Content-Type": "" }, body } };
}

export function buildRequest(app: string, token: string, getUrl: string, version: string): PlannedRequest {
  return {
    url: `${API}/apps/${app}/builds`,
    init: {
      method: "POST",
      headers: { ...authHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({ source_blob: { url: getUrl, version } }),
    },
  };
}

export function buildStatusRequest(app: string, token: string, id: string): PlannedRequest {
  return { url: `${API}/apps/${app}/builds/${id}`, init: { method: "GET", headers: authHeaders(token) } };
}

export interface DeployDeps {
  fetch: typeof fetch;
  write: (chunk: string) => void;
  sleep: (ms: number) => Promise<void>;
  pollMs?: number;
  maxPolls?: number;
  streamGraceMs?: number;
}

async function send(deps: DeployDeps, r: PlannedRequest): Promise<Response> {
  try {
    return await deps.fetch(r.url, r.init as RequestInit);
  } catch {
    throw new Error(`Request to ${new URL(r.url).host} failed`);
  }
}

async function json(res: Response, what: string): Promise<Record<string, unknown>> {
  if (!res.ok) throw new Error(`${what} failed with status ${res.status}`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error(`${what} returned an unexpected body`);
  }
  if (typeof body !== "object" || body === null) throw new Error(`${what} returned an unexpected body`);
  return body as Record<string, unknown>;
}

function str(o: unknown, ...path: string[]): string {
  let cur: unknown = o;
  for (const k of path) {
    if (typeof cur !== "object" || cur === null) return "";
    cur = (cur as Record<string, unknown>)[k];
  }
  return typeof cur === "string" ? cur : "";
}

async function stream(deps: DeployDeps, url: string, signal: AbortSignal): Promise<void> {
  try {
    const res = await deps.fetch(url, { signal });
    if (!res.ok || !res.body) return;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      deps.write(decoder.decode(value, { stream: true }));
    }
  } catch {
    return;
  }
}

export async function deploy(
  deps: DeployDeps,
  input: { app: string; token: string; archive: Uint8Array; version: string },
): Promise<{ buildId: string }> {
  const { app, token } = input;
  const source = await json(await send(deps, sourceRequest(app, token)), "Creating the source blob");
  const putUrl = str(source, "source_blob", "put_url");
  const getUrl = str(source, "source_blob", "get_url");
  if (putUrl === "" || getUrl === "") throw new Error("Heroku did not return source blob URLs");

  const put = await send(deps, uploadRequest(putUrl, input.archive));
  if (!put.ok) throw new Error(`Uploading the source failed with status ${put.status}`);

  const build = await json(await send(deps, buildRequest(app, token, getUrl, input.version)), "Creating the build");
  const id = str(build, "id");
  if (id === "") throw new Error("Heroku did not return a build id");
  const outputUrl = str(build, "output_stream_url");

  const controller = new AbortController();
  const streaming = outputUrl === "" ? Promise.resolve() : stream(deps, outputUrl, controller.signal);
  const finish = async (): Promise<void> => {
    const timer = setTimeout(() => controller.abort(), deps.streamGraceMs ?? 30_000);
    try {
      await streaming;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };
  const pollMs = deps.pollMs ?? 3000;
  const maxPolls = deps.maxPolls ?? 400;
  try {
    for (let i = 0; i < maxPolls; i++) {
      const status = str(
        await json(await send(deps, buildStatusRequest(app, token, id)), "Reading the build"),
        "status",
      );
      if (status === "succeeded") {
        await finish();
        return { buildId: id };
      }
      if (status === "failed") {
        await finish();
        throw new Error(`Build ${id} failed`);
      }
      await deps.sleep(pollMs);
    }
  } finally {
    controller.abort();
  }
  throw new Error(
    `Build ${id} was still running when polling stopped. It may still finish; check with: heroku builds -a ${app}`,
  );
}
