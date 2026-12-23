import {
  TURNSTILE_HEADER,
  type AcceptTermsRequest,
  type AdminReportsResponse,
  type AdminUsersResponse,
  type AdminEvrenQuotaResponse,
  type ExplainerListResponse,
  type ExplainerResponse,
  type ApiErrorCode,
  type CancelJobResponse,
  type CreateJobRequest,
  type CreateJobResponse,
  type FeedbackRequest,
  type FeedbackResponse,
  type GrantCreditsResponse,
  type GalleryResponse,
  type JobArtifactsResponse,
  type MeResponse,
  type MineResponse,
  type MyFeedbackResponse,
  type PublicConfigResponse,
  type ReportRequest,
} from "../../shared/contracts";
import { ApiFailure, parseApiFailure, type CapacityName, type QuotaKindName } from "../lib/failure";

export { isApiFailure } from "../lib/failure";

export type ApiClientCode = ApiErrorCode | "NETWORK" | "HTTP_ERROR" | "BAD_RESPONSE" | (string & Record<never, never>);

export class ApiError extends ApiFailure {
  declare readonly code: ApiClientCode;

  constructor(
    status: number,
    code: ApiClientCode,
    message: string,
    readonly extra: Readonly<Record<string, unknown>> = {},
    kind?: QuotaKindName,
    retryAfterSec?: number,
    capacity?: CapacityName,
  ) {
    super(status, code, message, kind, retryAfterSec, capacity);
    this.name = "ApiError";
  }
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

export type TokenGetter = () => Promise<string | null>;

let tokenGetter: TokenGetter | undefined;

export function setTokenGetter(g: TokenGetter | undefined): void {
  tokenGetter = g;
}

async function currentToken(): Promise<string | null> {
  try {
    return tokenGetter ? await tokenGetter() : null;
  } catch {
    return null;
  }
}

export function parseApiBase(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return "";
  if (typeof raw !== "string") throw new Error("VITE_API_BASE_URL must be a string");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("VITE_API_BASE_URL must be an absolute http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("VITE_API_BASE_URL must be an absolute http(s) URL");
  }
  if (raw.endsWith("/")) throw new Error("VITE_API_BASE_URL must not end with a slash");
  return raw;
}

export function apiBase(): string {
  const env: unknown = import.meta.env.VITE_API_BASE_URL;
  return parseApiBase(env);
}

export function assertApiBase(): void {
  apiBase();
}

export function apiUrl(path: string): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${apiBase()}${p}`;
}

export function assetUrl(url: string): string {
  return url.startsWith("/") && !url.startsWith("//") ? apiUrl(url) : url;
}

export function credentialsMode(): RequestCredentials {
  return apiBase() ? "include" : "same-origin";
}

export interface RequestOptions {
  body?: unknown;
  token?: string | null;
  signal?: AbortSignal;
  turnstileToken?: string;
  credentials?: RequestCredentials;
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

async function readSuccessJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(res.status, "BAD_RESPONSE", "The server sent an unreadable response.");
  }
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function toApiError(status: number, body: unknown, retryAfter: string | null): ApiError {
  const f = parseApiFailure(status, body, retryAfter);
  const code = f.code.startsWith("HTTP_") ? "HTTP_ERROR" : f.code;
  const extra = Object.fromEntries(
    Object.entries(asRecord(asRecord(body).error)).filter(([k]) => k !== "code" && k !== "message"),
  );
  return new ApiError(status, code, f.message, extra, f.kind, f.retryAfterSec, f.capacity);
}

async function send(url: string, method: string, opts: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const token = opts.token === undefined ? await currentToken() : opts.token;
  if (token) headers.authorization = `Bearer ${token}`;
  if (opts.turnstileToken) headers[TURNSTILE_HEADER] = opts.turnstileToken;
  const init: RequestInit = { method, headers, credentials: opts.credentials ?? credentialsMode() };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  if (opts.signal) init.signal = opts.signal;
  try {
    return await fetch(url, init);
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(0, "NETWORK", e instanceof Error ? e.message : "Network error");
  }
}

export async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await send(apiUrl(path), method, opts);
  if (!res.ok) throw toApiError(res.status, await readJson(res), res.headers.get("retry-after"));
  return (await readSuccessJson(res)) as T;
}

export async function requestText(method: string, path: string, opts: RequestOptions = {}): Promise<string> {
  const res = await send(apiUrl(path), method, opts);
  if (!res.ok) throw toApiError(res.status, await readJson(res), res.headers.get("retry-after"));
  return res.text();
}

function isApiAsset(url: string): boolean {
  const base = apiBase();
  return url.startsWith("/api/") || (base !== "" && url.startsWith(`${base}/api/`));
}

export async function fetchAssetText(url: string, signal?: AbortSignal): Promise<string> {
  const own = isApiAsset(url);
  const res = await send(assetUrl(url), "GET", {
    ...(own ? {} : { token: null, credentials: "omit" as RequestCredentials }),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw toApiError(res.status, undefined, null);
  return res.text();
}

export const assetFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!isApiAsset(url)) return fetch(input, { ...init, credentials: "omit" });
  const token = await currentToken();
  const headers = new Headers(init?.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  return fetch(input, { ...init, headers, credentials: credentialsMode() });
};

const enc = encodeURIComponent;

function query(params: { cursor?: string | null; q?: string }): string {
  const sp = new URLSearchParams();
  const q = params.q?.trim();
  if (q) sp.set("q", q);
  if (params.cursor) sp.set("cursor", params.cursor);
  const s = sp.toString();
  return s ? `?${s}` : "";
}

export interface PageParams {
  cursor?: string | null;
  q?: string;
}

export function getConfig(): Promise<PublicConfigResponse> {
  return request("GET", "/api/config", { token: null });
}

export function getMe(): Promise<MeResponse> {
  return request("GET", "/api/me");
}

export function acceptTerms(body: AcceptTermsRequest): Promise<unknown> {
  return request("POST", "/api/terms/accept", { body });
}

export function createJob(body: CreateJobRequest, opts: { turnstileToken?: string } = {}): Promise<CreateJobResponse> {
  return request("POST", "/api/jobs", { body, ...opts });
}

export function getJob(id: string): Promise<unknown> {
  return request("GET", `/api/jobs/${enc(id)}`);
}

export function jobEventsUrl(id: string): string {
  return apiUrl(`/api/jobs/${enc(id)}/events`);
}

export function openJobEvents(id: string): EventSource {
  return new EventSource(jobEventsUrl(id), { withCredentials: apiBase() !== "" });
}

export function getJobResult(id: string): Promise<string> {
  return requestText("GET", `/api/jobs/${enc(id)}/result`);
}

export function getJobArtifacts(id: string): Promise<JobArtifactsResponse> {
  return request("GET", `/api/jobs/${enc(id)}/artifacts`);
}

export function cancelJob(id: string): Promise<CancelJobResponse | undefined> {
  return request("POST", `/api/jobs/${enc(id)}/cancel`);
}

export function deleteJob(id: string): Promise<unknown> {
  return request("DELETE", `/api/jobs/${enc(id)}`);
}

export function getMine(params: PageParams = {}): Promise<MineResponse> {
  return request("GET", `/api/jobs/mine${query(params)}`);
}

export function getGallery(params: PageParams = {}): Promise<GalleryResponse> {
  return request("GET", `/api/gallery${query(params)}`);
}

export function getExplainer(slug: string): Promise<ExplainerResponse> {
  return request("GET", `/api/a/${enc(slug)}`);
}

export function getExplainerList(): Promise<ExplainerListResponse> {
  return request("GET", "/api/anlatimlar", { token: null });
}

export function reportExplainer(
  slug: string,
  body: ReportRequest,
  opts: { turnstileToken?: string } = {},
): Promise<unknown> {
  return request("POST", `/api/a/${enc(slug)}/report`, { body, ...opts });
}

export function getFeedback(slug: string): Promise<MyFeedbackResponse> {
  return request("GET", `/api/a/${enc(slug)}/feedback`);
}

export function putFeedback(slug: string, body: FeedbackRequest): Promise<FeedbackResponse> {
  return request("PUT", `/api/a/${enc(slug)}/feedback`, { body });
}

export type AdminAction = "hide" | "restore" | "ban-owner" | "delete";

export function getAdminReports(params: PageParams = {}): Promise<AdminReportsResponse> {
  return request("GET", `/api/admin/reports${query(params)}`);
}

export function adminJobAction(slug: string, action: AdminAction): Promise<unknown> {
  if (action === "delete") return request("DELETE", `/api/admin/jobs/${enc(slug)}`);
  return request("POST", `/api/admin/jobs/${enc(slug)}/${action}`);
}

export function getAdminEvrenQuota(): Promise<AdminEvrenQuotaResponse> {
  return request("GET", "/api/admin/evren-quota");
}

export function getAdminUsers(params: PageParams = {}): Promise<AdminUsersResponse> {
  return request("GET", `/api/admin/users${query(params)}`);
}

export function grantAdminCredits(userId: string, add: number): Promise<GrantCreditsResponse> {
  return request("POST", `/api/admin/users/${enc(userId)}/credits`, { body: { add } });
}
