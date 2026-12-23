export interface ChildLike {
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  kill(signal: NodeJS.Signals): boolean;
  on(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
}

export interface ChildSpec {
  name: string;
  script: string;
  args: string[];
}

export interface SupervisorDeps {
  spawn(spec: ChildSpec): ChildLike;
  exit(code: number): void;
  log(message: string): void;
  setTimer?(fn: () => void, ms: number): void;
  forceExitMs?: number;
}

const FORCE_EXIT_MS = 25_000;

export const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export type ForwardedSignal = (typeof FORWARDED_SIGNALS)[number];

export interface Supervisor {
  launch(spec: ChildSpec): void;
  stop(signal?: NodeJS.Signals): void;
  forward(signal: ForwardedSignal): void;
  readonly stopping: boolean;
  readonly exitCode: number;
}

const alive = (c: ChildLike): boolean => c.exitCode === null && c.signalCode === null;

export function createSupervisor(deps: SupervisorDeps): Supervisor {
  const children: { name: string; proc: ChildLike }[] = [];
  let stopping = false;
  let exitCode = 0;
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => void setTimeout(fn, ms).unref());

  const stop = (signal: NodeJS.Signals = "SIGTERM"): void => {
    if (stopping) return;
    stopping = true;
    for (const { proc } of children) if (alive(proc)) proc.kill(signal);
    setTimer(() => deps.exit(exitCode || 1), deps.forceExitMs ?? FORCE_EXIT_MS);
  };

  const launch = (spec: ChildSpec): void => {
    const proc = deps.spawn(spec);
    children.push({ name: spec.name, proc });
    proc.on("exit", (code, signal) => {
      if (!stopping) {
        deps.log(`dev: ${spec.name} exited (code=${code}, signal=${signal}); stopping the other process`);
        exitCode = code !== null && code !== 0 ? code : 1;
        stop();
      }
      if (children.every((c) => !alive(c.proc))) deps.exit(exitCode);
    });
  };

  return {
    launch,
    stop,
    forward: (signal) => stop(signal === "SIGHUP" ? "SIGTERM" : signal),
    get stopping() {
      return stopping;
    },
    get exitCode() {
      return exitCode;
    },
  };
}
