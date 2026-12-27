import type { LlmProvider } from "@hn/llm";
import type { IpcAgentEvent, IpcAgentRequest, IpcHostRequest, IpcResponse } from "@hn/spec-schema";

type Params<F, M> = F extends { method: M; params: infer P } ? P : never;

export type StartParams = Params<IpcHostRequest, "run.start">;
export type ResumeParams = Params<IpcHostRequest, "run.resume">;
/** They say all there is to know about the agent. The harness has no prompts of its own (C-27, ADR-0044). */
export type RunParams = StartParams | ResumeParams;

/** The part of the host connection that the loop uses. */
export interface LoopHost {
  /** Only for an answer with an `output_schema`: `failed` says what is wrong with it, and the run goes on. */
  call(
    method: "run.finish",
    params: Params<IpcAgentRequest, "run.finish">,
  ): Promise<IpcResponse["result"]>;
  call(
    method: "tool.call",
    params: Params<IpcAgentRequest, "tool.call">,
  ): Promise<IpcResponse["result"]>;
  notify(method: "run.usage", params: Params<IpcAgentEvent, "run.usage">): void;
}

/** Why a caller stops a run: the host asked for it, or has ended the run already. */
export type StopReason = "cancelled" | "expired";

export interface LoopOptions {
  host: LoopHost;
  llm: LlmProvider;
  /** Makes a ULID. */
  newId: () => string;
  /** Aborted with a StopReason. */
  signal: AbortSignal;
}

export type LoopEnd =
  | { type: "paused"; state: string }
  | { type: "finished"; outcome: "completed"; summary?: string }
  | { type: "finished"; outcome: "failed"; error_code: string }
  /** The host has ended the run, or has taken its answer already, so there is nothing to tell it. */
  | { type: "gone" };
