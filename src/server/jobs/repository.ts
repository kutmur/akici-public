import { randomUUID } from "node:crypto";
import type { Clock, Job, JobInput, JobRepository } from "../../core/ports";
import { systemClock } from "../adapters/clock";
import { assertTransition } from "./state";

const JOB_ID_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function newJobId(): string {
  return randomUUID();
}

export function isJobId(s: string): boolean {
  return JOB_ID_FORMAT.test(s);
}

export const DEFAULT_EVICT_AFTER_MS = 10 * 60_000;

const EVICT_RETRY_MS = 30_000;

export class InMemoryJobRepository implements JobRepository {
  private readonly jobs = new Map<string, Job>();
  private readonly subscribers = new Map<string, Set<(job: Job) => void>>();
  private readonly evictTimers = new Map<string, NodeJS.Timeout>();
  private readonly evictAfterMs: number;

  constructor(
    private readonly clock: Clock = systemClock,
    opts: { evictAfterMs?: number } = {},
  ) {
    this.evictAfterMs = opts.evictAfterMs ?? DEFAULT_EVICT_AFTER_MS;
  }

  dispose(): void {
    for (const t of this.evictTimers.values()) clearTimeout(t);
    this.evictTimers.clear();
  }

  private scheduleEviction(id: string, delayMs: number): void {
    const timer = setTimeout(() => {
      this.evictTimers.delete(id);

      if (this.subscribers.has(id)) this.scheduleEviction(id, Math.min(this.evictAfterMs, EVICT_RETRY_MS));
      else this.jobs.delete(id);
    }, delayMs);
    timer.unref();
    this.evictTimers.set(id, timer);
  }

  create(input: JobInput, id: string = newJobId()): Job {
    if (this.jobs.has(id)) throw new Error("Job id already exists");
    const now = this.clock.now();
    const job: Job = { id, input: { ...input }, status: "queued", createdAt: now, updatedAt: now };
    this.jobs.set(job.id, job);
    return { ...job };
  }

  get(id: string): Job | undefined {
    const job = this.jobs.get(id);
    return job && { ...job };
  }

  list(): Job[] {
    return [...this.jobs.values()]
      .reverse()
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((j) => ({ ...j }));
  }

  update(id: string, patch: Partial<Omit<Job, "id" | "input" | "createdAt">>): Job {
    const current = this.jobs.get(id);
    if (!current) throw new Error(`Unknown job: ${id}`);
    if (patch.status !== undefined && patch.status !== current.status) assertTransition(current.status, patch.status);
    const next: Job = { ...current, ...patch, updatedAt: this.clock.now() };
    this.jobs.set(id, next);
    if ((next.status === "ready" || next.status === "failed") && !this.evictTimers.has(id)) {
      this.scheduleEviction(id, this.evictAfterMs);
    }
    const snapshot = { ...next };
    for (const fn of [...(this.subscribers.get(id) ?? [])]) {
      try {
        fn({ ...snapshot });
      } catch {}
    }
    return snapshot;
  }

  subscribe(id: string, fn: (job: Job) => void): () => void {
    let set = this.subscribers.get(id);
    if (!set) this.subscribers.set(id, (set = new Set()));
    set.add(fn);
    return () => {
      set.delete(fn);
      if (!set.size) this.subscribers.delete(id);
    };
  }
}
