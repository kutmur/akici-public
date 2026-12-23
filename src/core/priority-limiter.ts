export type LimiterLane = "interactive" | "pipeline";

export type ReleasePermit = () => void;

export interface PermitSource {
  acquire(signal?: AbortSignal): Promise<ReleasePermit>;
}

export interface LaneOptions {
  maxWaitMs?: number;
}

export interface PriorityLimiterOptions {
  interactiveReserve?: number;
  maxInteractiveStreak?: number;
}

export class PermitWaitTimeoutError extends Error {
  constructor(
    readonly lane: LimiterLane,
    readonly waitedMs: number,
  ) {
    super(`No EVREN permit for the ${lane} lane within ${waitedMs} ms.`);
    this.name = "PermitWaitTimeoutError";
  }
}

export function isPermitWaitTimeout(err: unknown): err is PermitWaitTimeoutError {
  return err instanceof PermitWaitTimeoutError;
}

interface Waiter {
  grant: () => void;
}

export const DEFAULT_MAX_INTERACTIVE_STREAK = 4;

export class PriorityLimiter {
  private active = 0;
  private streak = 0;
  private readonly queues: Record<LimiterLane, Waiter[]> = { interactive: [], pipeline: [] };
  readonly interactiveReserve: number;
  private readonly maxInteractiveStreak: number;

  constructor(
    readonly max: number,
    opts: PriorityLimiterOptions = {},
  ) {
    if (!Number.isInteger(max) || max < 1) throw new RangeError("PriorityLimiter max must be an integer >= 1");
    const reserve = opts.interactiveReserve ?? 0;
    if (!Number.isInteger(reserve) || reserve < 0 || reserve >= max) {
      throw new RangeError("PriorityLimiter interactiveReserve must be an integer >= 0 and below max");
    }
    const streak = opts.maxInteractiveStreak ?? DEFAULT_MAX_INTERACTIVE_STREAK;
    if (!Number.isInteger(streak) || streak < 1) {
      throw new RangeError("PriorityLimiter maxInteractiveStreak must be an integer >= 1");
    }
    this.interactiveReserve = reserve;
    this.maxInteractiveStreak = streak;
  }

  get inFlight(): number {
    return this.active;
  }

  waiting(lane?: LimiterLane): number {
    return lane ? this.queues[lane].length : this.queues.interactive.length + this.queues.pipeline.length;
  }

  lane(lane: LimiterLane, opts: LaneOptions = {}): PermitSource {
    const maxWaitMs = opts.maxWaitMs;
    if (maxWaitMs === undefined || !(maxWaitMs > 0)) return { acquire: (signal) => this.acquire(lane, signal) };
    return {
      acquire: async (signal) => {
        const cap = AbortSignal.timeout(maxWaitMs);
        try {
          return await this.acquire(lane, signal ? AbortSignal.any([signal, cap]) : cap);
        } catch (e) {
          if (cap.aborted && !signal?.aborted) throw new PermitWaitTimeoutError(lane, maxWaitMs);
          throw e;
        }
      },
    };
  }

  async run<T>(lane: LimiterLane, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(lane, signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  acquire(lane: LimiterLane, signal?: AbortSignal): Promise<ReleasePermit> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise<ReleasePermit>((resolve, reject) => {
      const queue = this.queues[lane];
      const onAbort = (): void => {
        const i = queue.indexOf(waiter);
        if (i >= 0) queue.splice(i, 1);
        reject(signal?.reason);
      };
      const waiter: Waiter = {
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve(this.permit());
        },
      };
      queue.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.dispatch();
    });
  }

  private permit(): ReleasePermit {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.dispatch();
    };
  }

  private next(): Waiter | undefined {
    const { interactive, pipeline } = this.queues;
    const canInteractive = interactive.length > 0 && this.active < this.max;
    const canPipeline = pipeline.length > 0 && this.active < this.max - this.interactiveReserve;
    if (canInteractive && (!canPipeline || this.streak < this.maxInteractiveStreak)) {
      this.streak = canPipeline ? this.streak + 1 : 0;
      return interactive.shift();
    }
    if (!canPipeline) return undefined;
    this.streak = 0;
    return pipeline.shift();
  }

  private dispatch(): void {
    for (;;) {
      const waiter = this.next();
      if (!waiter) return;
      this.active++;
      waiter.grant();
    }
  }
}
