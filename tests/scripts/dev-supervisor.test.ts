import { describe, expect, it } from "vitest";
import { createSupervisor, FORWARDED_SIGNALS, type ChildLike, type ChildSpec } from "../../scripts/dev-supervisor";

class FakeChild implements ChildLike {
  exitCode: number | null = null;
  signalCode: string | null = null;
  killed: string[] = [];
  private listener: ((code: number | null, signal: string | null) => void) | undefined;
  kill(signal: NodeJS.Signals): boolean {
    this.killed.push(signal);
    return true;
  }
  on(_event: "exit", listener: (code: number | null, signal: string | null) => void): void {
    this.listener = listener;
  }
  finish(code: number | null, signal: string | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.listener?.(code, signal);
  }
}

function rig() {
  const children = new Map<string, FakeChild>();
  const exits: number[] = [];
  const logs: string[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const sup = createSupervisor({
    spawn: (spec: ChildSpec) => {
      const c = new FakeChild();
      children.set(spec.name, c);
      return c;
    },
    exit: (code) => exits.push(code),
    log: (m) => logs.push(m),
    setTimer: (fn, ms) => timers.push({ fn, ms }),
  });
  sup.launch({ name: "server", script: "s", args: [] });
  sup.launch({ name: "client", script: "c", args: [] });
  return { sup, children, exits, logs, timers, server: children.get("server")!, client: children.get("client")! };
}

describe("dev supervisor", () => {
  it("stops the other child and exits non-zero when one exits with code 0", () => {
    const { server, client, exits, logs } = rig();
    server.finish(0);
    expect(client.killed).toEqual(["SIGTERM"]);
    expect(logs[0]).toContain("server exited");
    expect(exits).toEqual([]);
    client.finish(0);
    expect(exits).toEqual([1]);
  });

  it("keeps the failing exit code of the child that died first", () => {
    const { server, client, exits } = rig();
    client.finish(3);
    expect(server.killed).toEqual(["SIGTERM"]);
    server.finish(0);
    expect(exits).toEqual([3]);
  });

  it("treats a signal death as a failure", () => {
    const { server, client, exits } = rig();
    server.finish(null, "SIGKILL");
    client.finish(null, "SIGTERM");
    expect(exits).toEqual([1]);
  });

  it("arms a force-exit timer that exits non-zero", () => {
    const { server, timers, exits } = rig();
    server.finish(0);
    expect(timers).toHaveLength(1);
    timers[0]!.fn();
    expect(exits).toEqual([1]);
  });

  it.each(FORWARDED_SIGNALS)("forwards %s to every live child and exits cleanly", (signal) => {
    const { sup, server, client, exits } = rig();
    sup.forward(signal);
    const expected = signal === "SIGHUP" ? "SIGTERM" : signal;
    expect(server.killed).toEqual([expected]);
    expect(client.killed).toEqual([expected]);
    server.finish(0);
    client.finish(0);
    expect(exits).toEqual([0]);
  });

  it("includes SIGHUP and does not signal a child twice or one that has exited", () => {
    expect(FORWARDED_SIGNALS).toContain("SIGHUP");
    const { sup, server, client } = rig();
    server.finish(0);
    sup.forward("SIGINT");
    sup.forward("SIGTERM");
    expect(client.killed).toEqual(["SIGTERM"]);
    expect(server.killed).toEqual([]);
  });
});
