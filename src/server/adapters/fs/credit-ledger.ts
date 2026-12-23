import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { InsufficientCreditsError, type CreditLedger } from "../../../core/ports/credit-ledger";

interface State {
  balance: number;
  debitedJobs: string[];
  refundedJobs: string[];
}

export class FileCreditLedger implements CreditLedger {
  private state?: State;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly startCredits = 10,
  ) {}

  private run<T>(fn: (s: State) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => fn(await this.load()));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async load(): Promise<State> {
    if (this.state) return this.state;
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8")) as Partial<State>;
      this.state = {
        balance: typeof raw.balance === "number" ? raw.balance : this.startCredits,
        debitedJobs: Array.isArray(raw.debitedJobs) ? raw.debitedJobs : [],
        refundedJobs: Array.isArray(raw.refundedJobs) ? raw.refundedJobs : [],
      };
    } catch {
      this.state = { balance: this.startCredits, debitedJobs: [], refundedJobs: [] };
    }
    return this.state;
  }

  private async save(s: State): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(s, null, 2));
    await rename(tmp, this.file);
  }

  get(): Promise<number> {
    return this.run(async (s) => s.balance);
  }

  debit(jobId: string): Promise<number> {
    return this.run(async (s) => {
      if (s.debitedJobs.includes(jobId)) return s.balance;

      if (s.refundedJobs.includes(jobId)) return s.balance;
      if (s.balance < 1) throw new InsufficientCreditsError();
      s.balance -= 1;
      s.debitedJobs.push(jobId);
      await this.save(s);
      return s.balance;
    });
  }

  refund(jobId: string): Promise<number> {
    return this.run(async (s) => {
      if (s.refundedJobs.includes(jobId)) return s.balance;

      if (s.debitedJobs.includes(jobId)) s.balance += 1;
      s.refundedJobs.push(jobId);
      await this.save(s);
      return s.balance;
    });
  }
}
