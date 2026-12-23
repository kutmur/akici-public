import type { Job, JobRepository, Logger } from "../../core/ports";
import type { JobInsertMeta, JobStore, JobStorePatch } from "../../core/ports/job-store";
import { redact } from "../redact";

type InsertMeta = JobInsertMeta & { ownerId: string | null };

type Item = { kind: "insert"; job: Job; meta: InsertMeta } | { kind: "update"; patch: JobStorePatch };

export class JobWriteThrough {
  private readonly slots = new Map<string, { items: Item[]; running: Promise<void> }>();

  constructor(
    private readonly store: JobStore,
    private readonly logger: Logger,
  ) {}

  insert(job: Job, meta: JobInsertMeta): void {
    this.enqueue(job.id, {
      kind: "insert",
      job,
      meta: { ...meta, ownerId: meta.ownerId ?? null },
    });
  }

  update(id: string, patch: JobStorePatch): void {
    this.enqueue(id, { kind: "update", patch });
  }

  async flush(id?: string): Promise<void> {
    for (;;) {
      const running = id === undefined ? [...this.slots.values()] : [this.slots.get(id)].filter((s) => s !== undefined);
      if (running.length === 0) return;
      await Promise.all(running.map((s) => s.running));
    }
  }

  private enqueue(id: string, item: Item): void {
    let slot = this.slots.get(id);
    if (!slot) {
      slot = { items: [], running: Promise.resolve() };
      this.slots.set(id, slot);
      slot.running = this.drain(id, slot);
    }
    const last = slot.items[slot.items.length - 1];
    if (item.kind === "update" && last?.kind === "update") last.patch = { ...last.patch, ...item.patch };
    else slot.items.push(item);
  }

  private async drain(id: string, slot: { items: Item[] }): Promise<void> {
    await Promise.resolve();
    for (let item = slot.items.shift(); item; item = slot.items.shift()) {
      try {
        if (item.kind === "insert") {
          if (!(await this.store.get(id))) await this.store.insert(item.job, item.meta);
        } else {
          await this.store.update(id, item.patch);
        }
      } catch (e) {
        this.logger.warn("job.persist_failed", {
          jobId: id,
          op: item.kind,
          error: e instanceof Error ? redact(e.message).slice(0, 300) : "unknown",
        });
      }
    }
    this.slots.delete(id);
  }
}

export function persistingRepository(base: JobRepository, writer: JobWriteThrough): JobRepository {
  return {
    create: (input, id) => base.create(input, id),
    get: (id) => base.get(id),
    list: () => base.list(),
    subscribe: (id, fn) => base.subscribe(id, fn),
    update: (id, patch) => {
      const job = base.update(id, patch);
      const { result, ...rest } = patch;
      writer.update(id, { ...rest, updatedAt: job.updatedAt, ...(result ? { title: result.name } : {}) });
      return job;
    },
  };
}
