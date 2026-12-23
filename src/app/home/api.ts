import type { JobArtifactsResponse, JobQueueFields } from "../../shared/contracts";
import {
  cancelJob as cancelJobRequest,
  getExplainerList,
  getJob as getJobRequest,
  getJobArtifacts,
  getJobResult,
  isApiError,
  openJobEvents,
} from "../../web/api/client";

export type JobStatus = "queued" | "llm" | "validating" | "tts" | "assembling" | "verifying" | "ready" | "failed";
export type JobLanguage = "auto" | "tr" | "en";

export interface JobProgress {
  stage: string;
  done?: number;
  total?: number;
  detail?: string;
}
export interface JobError {
  stage: string;
  code: string;
  message: string;
}
export interface PublicJob extends JobQueueFields {
  id: string;
  input: { prompt: string; language: JobLanguage };
  status: JobStatus;
  progress?: JobProgress;

  createdAt: number;
  updatedAt: number;
  error?: JobError;
  result?: { name: string };

  slug?: string;
  model?: { requested: string; actual: string };
}

const STATUSES: readonly string[] = [
  "queued",
  "llm",
  "validating",
  "tts",
  "assembling",
  "verifying",
  "ready",
  "failed",
];
const LANGUAGES: readonly string[] = ["auto", "tr", "en"];

const isTerminal = (status: JobStatus): boolean => status === "ready" || status === "failed";
export const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function rec(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export function parseJob(raw: unknown): PublicJob | undefined {
  const o = rec(raw);
  if (!o) return undefined;
  const id = str(o.id);
  const status = str(o.status);
  const input = rec(o.input);
  if (!id || !status || !STATUSES.includes(status) || !input) return undefined;
  const prompt = str(input.prompt);
  const language = str(input.language);
  if (prompt === undefined || !language || !LANGUAGES.includes(language)) return undefined;
  const job: PublicJob = {
    id,
    input: { prompt, language: language as JobLanguage },
    status: status as JobStatus,
    createdAt: num(o.createdAt) ?? 0,
    updatedAt: num(o.updatedAt) ?? 0,
  };
  const p = rec(o.progress);
  if (p) {
    job.progress = { stage: str(p.stage) ?? status, done: num(p.done), total: num(p.total), detail: str(p.detail) };
  }
  const e = rec(o.error);
  if (e) job.error = { stage: str(e.stage) ?? "", code: str(e.code) ?? "UNKNOWN", message: str(e.message) ?? "" };
  const r = rec(o.result);
  const slug = str(o.slug);
  if (slug) job.slug = slug;
  const m = rec(o.model);
  if (m && str(m.requested) && str(m.actual)) job.model = { requested: str(m.requested)!, actual: str(m.actual)! };
  if (r && str(r.name)) job.result = { name: str(r.name)! };
  const position = num(o.queuePosition);
  if (status === "queued" && position !== undefined && Number.isInteger(position) && position > 0) {
    job.queuePosition = position;
  }
  return job;
}

export async function getJob(id: string): Promise<PublicJob> {
  const body = rec(await getJobRequest(id));
  const job = parseJob(body?.job ?? body);
  if (!job) throw new Error("BAD_RESPONSE");
  return job;
}

export interface ExplainerItem {
  id: string;
  title: string;
  createdAt: number;
  durationS: number;
}

export async function listExplainers(): Promise<ExplainerItem[]> {
  try {
    const list: unknown = (await getExplainerList()).anlatimlar;
    if (!Array.isArray(list)) return [];
    const items: ExplainerItem[] = [];
    for (const raw of list) {
      const o = rec(raw);
      const id = str(o?.id);
      if (!o || !id || !JOB_ID.test(id)) continue;
      items.push({ id, title: str(o.title) || id, createdAt: num(o.createdAt) ?? 0, durationS: num(o.durationS) ?? 0 });
    }
    return items;
  } catch {
    return [];
  }
}

export function watchJob(id: string, onJob: (job: PublicJob) => void): () => void {
  let stopped = false;
  let source: EventSource | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = "";

  const emit = (job: PublicJob) => {
    if (stopped) return;
    const key = JSON.stringify(job);
    if (key === last) return;
    last = key;
    onJob(job);
    if (isTerminal(job.status)) stop();
  };
  const stop = () => {
    stopped = true;
    source?.close();
    if (timer) clearTimeout(timer);
  };
  const poll = async () => {
    if (stopped) return;
    try {
      emit(await getJob(id));
    } catch {}
    if (!stopped) timer = setTimeout(poll, 1000);
  };

  if (typeof EventSource === "undefined") {
    void poll();
  } else {
    source = openJobEvents(id);
    source.addEventListener("job", (ev) => {
      let data: unknown;
      try {
        data = JSON.parse((ev as MessageEvent<string>).data);
      } catch {
        return;
      }
      const job = parseJob(rec(data)?.job ?? data);
      if (job) emit(job);
    });
    source.addEventListener("error", () => {
      if (stopped) return;

      source?.close();
      source = undefined;
      void poll();
    });
  }
  return stop;
}

export type ResultState = { kind: "ok"; xml: string } | { kind: "not-ready" } | { kind: "not-found" };

export async function fetchJobResult(id: string): Promise<ResultState> {
  try {
    return { kind: "ok", xml: await getJobResult(id) };
  } catch (e) {
    if (isApiError(e) && e.status === 409) return { kind: "not-ready" };
    if (isApiError(e) && e.code !== "NETWORK") return { kind: "not-found" };
    throw e;
  }
}

export type CancelOutcome = "accepted" | "not_cancellable" | "not_found";

export async function cancelJob(id: string): Promise<CancelOutcome> {
  try {
    await cancelJobRequest(id);
    return "accepted";
  } catch (e) {
    if (isApiError(e) && e.status === 409) return "not_cancellable";
    if (isApiError(e) && e.status === 404) return "not_found";
    throw e;
  }
}

export type ArtifactsState =
  { kind: "ok"; artifacts: JobArtifactsResponse } | { kind: "not-ready" } | { kind: "not-found" };

export async function fetchJobArtifacts(id: string): Promise<ArtifactsState> {
  let raw: unknown;
  try {
    raw = await getJobArtifacts(id);
  } catch (e) {
    if (isApiError(e) && e.status === 409) return { kind: "not-ready" };
    if (isApiError(e) && e.code !== "NETWORK") return { kind: "not-found" };
    throw e;
  }
  const o = rec(raw);
  const explainerUrl = str(o?.explainerUrl);
  if (!o || !explainerUrl) return { kind: "not-found" };
  const manifestUrl = str(o.manifestUrl) ?? null;
  const title = str(o.title);
  return { kind: "ok", artifacts: { explainerUrl, manifestUrl, ...(title ? { title } : {}) } };
}
