/**
 * agentd module `loop`: the runs that this agentd has. Owning workstream: WS04. Constraints: C-01, C-10, C-11.
 * Architecture: docs/architecture/02-harness.md.
 */
import { type AgentProfile, type RunParams, runLoop, type StopReason } from "@hn/harness-core";
import type { LlmProvider } from "@hn/llm";
import type { IpcHostRequest } from "@hn/spec-schema";
import type { HostConnection } from "../host-socket/index";
import { ulid } from "../host-socket/model-calls";

/** What the runs need besides the host. */
export interface Harness {
  llm: LlmProvider;
  /** Undefined for an agent that this agentd does not know. */
  profile(agent: string): AgentProfile | undefined;
}

interface OpenRun {
  handle: string;
  stop: AbortController;
}

export class RunTable {
  readonly #host: HostConnection;
  readonly #harness: Harness;
  /** By run id. A run leaves before the host hears that it paused or finished, because the answer can be a resume. */
  readonly #runs = new Map<string, OpenRun>();

  constructor(host: HostConnection, harness: Harness) {
    this.#host = host;
    this.#harness = harness;
  }

  /** Throws when it does not take the run. */
  request({ method, params }: IpcHostRequest): void {
    if (method === "run.cancel") {
      this.stop(params.handle, "cancelled");
      return;
    }
    const profile = this.#harness.profile(params.agent);
    if (!profile) throw new Error("unknown agent");
    if (this.#runs.has(params.run_id)) throw new Error("the run is here already");
    const run = { handle: params.handle, stop: new AbortController() };
    this.#runs.set(params.run_id, run);
    // After the caller has acknowledged the request.
    queueMicrotask(() => this.#serve(params, profile, run.stop.signal));
  }

  /** Does nothing for a run that has just ended here. */
  stop(handle: string, reason: StopReason): void {
    for (const run of this.#runs.values()) if (run.handle === handle) run.stop.abort(reason);
  }

  async #serve(params: RunParams, profile: AgentProfile, signal: AbortSignal): Promise<void> {
    const { handle, run_id } = params;
    const host = this.#host;
    const end = await runLoop(params, {
      host,
      llm: this.#harness.llm,
      profile,
      newId: ulid,
      signal,
    });
    this.#runs.delete(run_id);
    if (end.type === "gone") return;
    try {
      if (end.type === "paused") {
        const { status } = await host.call("run.pause", { handle, state: end.state });
        if (status === "ack") return;
        // Cancelled or over in the meantime. The cancel found no run here, so nobody has answered it yet.
        await host.call("run.finish", { handle, outcome: "failed", error_code: "CANCELLED" });
        return;
      }
      const { type: _, ...result } = end;
      await host.call("run.finish", { handle, ...result });
    } catch {
      // The host would wait for this run for ever. Without a connection it ends the run.
      host.close();
    }
  }
}
