import { type Agent, RunState } from "@openai/agents-core";
import { z } from "zod";
import { Compacted } from "./compact";
import { LoopError } from "./errors";
import type { ResumeParams } from "./types";

/** The limit of `run.pause` in the specs, in characters. */
const MAX_STATE = 4_194_304;

/** A paused run, as the host keeps it (ADR-0034). Raise the version with every change that an older state breaks. */
const PausedRun = z.strictObject({
  version: z.literal(1),
  run_id: z.string(),
  approval_id: z.string(),
  /** The call that waits: the SDK's id for it and ours. */
  tool_call: z.string(),
  call_id: z.string(),
  /** The SDK's state, with a version of its own. */
  sdk: z.string(),
  /** The summary that stands in for older turns. The SDK's state still has them. */
  compacted: Compacted.optional(),
});
export type PausedRun = z.infer<typeof PausedRun>;
/** The call that waits for an approval. */
export type Waiting = Pick<PausedRun, "approval_id" | "tool_call" | "call_id">;

type State = RunState<unknown, Agent>;

export function pack(
  run_id: string,
  waiting: Waiting,
  state: State,
  compacted?: Compacted,
): string {
  const paused: PausedRun = {
    version: 1,
    run_id,
    ...waiting,
    sdk: state.toString(),
    ...(compacted && { compacted }),
  };
  const text = JSON.stringify(paused);
  if (text.length > MAX_STATE) throw new LoopError("STATE_TOO_LARGE");
  return text;
}

/** The state must be of this run and wait for this approval. */
export function unpack({ state, run_id, approval_id }: ResumeParams): PausedRun {
  let value: unknown;
  try {
    value = JSON.parse(state);
  } catch {
    throw new LoopError("STATE_INVALID");
  }
  const paused = PausedRun.safeParse(value).data;
  if (paused?.run_id !== run_id || paused.approval_id !== approval_id) {
    throw new LoopError("STATE_INVALID");
  }
  return paused;
}

/** The SDK checks the version and the shape. The decision goes to the call that waited, and to no other. */
export async function restore(
  agent: Agent,
  { sdk, tool_call }: PausedRun,
  decision: ResumeParams["decision"],
): Promise<State> {
  try {
    const state: State = await RunState.fromString(agent, sdk);
    const item = state
      .getInterruptions()
      .find(({ rawItem }) => "callId" in rawItem && rawItem.callId === tool_call);
    if (!item) throw new LoopError("STATE_INVALID");
    if (decision === "approved") state.approve(item);
    else state.reject(item, { message: "denied: rejected" });
    return state;
  } catch {
    // The SDK's message can quote the state (C-26).
    throw new LoopError("STATE_INVALID");
  }
}
