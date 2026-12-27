/**
 * hostd module `harness/dispatch`: answers agentd. Every tool call passes the run's handle and scope, permissions,
 * hooks and approvals here before it runs. Owning workstream: WS02. Constraints: C-04, C-09, C-10, C-11, C-12, C-13.
 * Architecture: docs/architecture/02-harness.md, 04-tools-permissions-hooks.md (see CONSTRAINTS.md for rules).
 */
import type { Duplex } from "node:stream";
import { childrenUp } from "../../launcher/index";
import { Connection } from "./connection";
import { Runs, recordOf } from "./runs";
import type { AgentConnection, DispatchOptions, RunRecord } from "./types";

export { forModel } from "./answer";
export { isMorePrivate } from "./runs";
export * from "./types";

/** One per hostd. Holds every run, and gives each agentd its own connection. */
export class Dispatch {
  readonly #options: DispatchOptions;
  readonly #runs: Runs;

  constructor(options: DispatchOptions) {
    const onFault = (error: unknown) => {
      try {
        options.onFault?.(error);
      } catch {
        // It is called from event handlers, where an error would end hostd.
      }
    };
    this.#options = { beside: childrenUp, ...options, onFault };
    this.#runs = new Runs(this.#options);
  }

  /** `socket` is the host's end of the child's own socket, and with that the child's identity (C-09). */
  connect(socket: Duplex): AgentConnection {
    return new Connection(this.#options, this.#runs, socket);
  }

  /** What to store about a run. Undefined when it has ended. */
  record(runId: string): RunRecord | undefined {
    return this.#runs.has(runId) ? recordOf(this.#runs.get(runId)) : undefined;
  }

  /** How many runs have not ended. */
  get size(): number {
    return this.#runs.size;
  }

  isPaused(runId: string): boolean {
    return this.#runs.has(runId) && this.#runs.get(runId).state === "paused";
  }

  /** Brings back a paused run after a restart. Its parent must be back first. */
  restore(record: RunRecord): void {
    this.#runs.restore(record);
  }

  /** Counts what the host saw a run spend, for the run and every ancestor. */
  spend(runId: string, { turns, cost }: { turns: number; cost: number }): void {
    this.#runs.spend(this.#runs.get(runId), turns, cost);
  }

  /** Ends a run and its subagents, unless it has just ended by itself. Their handles are dead from now on. */
  expire(runId: string): void {
    if (!this.#runs.has(runId)) return;
    const run = this.#runs.get(runId);
    if (run.owner instanceof Connection) run.owner.expired(run);
    this.#runs.end(run, { by: "host" });
  }
}
