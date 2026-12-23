export interface CircuitBreakerOptions {
  threshold?: number;
}

interface Entry {
  failures: number;
  openUntil: number;
}

export class CircuitBreaker {
  private readonly threshold: number;
  private readonly entries = new Map<string, Entry>();

  constructor(opts: CircuitBreakerOptions = {}) {
    this.threshold = Math.max(1, opts.threshold ?? 2);
  }

  static key(provider: string, model: string): string {
    return `${provider}:${model}`;
  }

  isOpen(key: string, nowMs: number): boolean {
    const e = this.entries.get(key);
    return e !== undefined && nowMs < e.openUntil;
  }

  recordFailure(key: string, nowMs: number, cooldownMs: number): boolean {
    if (cooldownMs <= 0) return false;
    const e = this.entries.get(key) ?? { failures: 0, openUntil: 0 };
    e.failures += 1;
    this.entries.set(key, e);
    if (e.failures < this.threshold) return false;

    e.failures = this.threshold;
    e.openUntil = nowMs + cooldownMs;
    return true;
  }

  recordSuccess(key: string): void {
    this.entries.delete(key);
  }

  reset(): void {
    this.entries.clear();
  }
}

export const llmCircuitBreaker = new CircuitBreaker();
