import type { LlmProvider } from "@hn/llm";
import type { IpcAgentEvent, IpcAgentRequest, IpcHostRequest, IpcResponse } from "@hn/spec-schema";

type Params<F, M> = F extends { method: M; params: infer P } ? P : never;

export type StartParams = Params<IpcHostRequest, "run.start">;
export type ResumeParams = Params<IpcHostRequest, "run.resume">;
export type RunParams = StartParams | ResumeParams;

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON schema of the arguments, for the model. The tool checks them on the host's side. */
  parameters: object;
}

/** What an agent is, as the host's registry has it. The harness has no prompts of its own (C-27). */
export interface AgentProfile {
  instructions: string;
  /** Its job in the model routing. */
  job: string;
  tools: readonly ToolDefinition[];
  /** Ends a run that goes in circles. The host counts too, and its count decides (C-12). */
  maxTurns: number;
}

/** The part of the host connection that the loop uses. */
export interface LoopHost {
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
  profile: AgentProfile;
  /** Makes a ULID. */
  newId: () => string;
  /** Aborted with a StopReason. */
  signal: AbortSignal;
}

export type LoopEnd =
  | { type: "paused"; state: string }
  | { type: "finished"; outcome: "completed"; summary?: string }
  | { type: "finished"; outcome: "failed"; error_code: string }
  /** The host has ended the run, so there is nothing to tell it. */
  | { type: "gone" };
