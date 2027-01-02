import type { Redacted } from "@hn/log";
import type {
  DataClass,
  IpcAgentRequest,
  IpcResponse,
  ModelTier,
  RiskClass,
  RunStarted,
} from "@hn/spec-schema";
import type { Egress } from "../../egress/index";
import type { Beside } from "../../launcher/index";
import type { Registry } from "../../registry/index";
import type { Approvals } from "../approvals/index";
import type { Hook } from "../hooks/index";
import type { Memory } from "../memory/index";
import type { RunScope } from "../permissions/index";
import type { Answer, Questions } from "../questions/index";
import type { EarlierTurns } from "../sessions/conversations";
import type { Clock } from "./started";

export type DispatchErrorCode =
  /** No such run, or it is not one that this operation accepts. */
  | "dispatch.unknown_run"
  | "dispatch.not_paused"
  /** The registry has no definition in force for the agent, or more than one. */
  | "dispatch.unknown_agent"
  /** The registry has no harness prompt in force. It holds the safety rules, so no run goes without it. */
  | "dispatch.no_harness_prompt"
  /** The paused run started with another definition. It has ended (ADR-0044). */
  | "dispatch.agent_changed"
  /** A request to agentd that breaks the IPC spec, or a record that is not one of a run. */
  | "dispatch.invalid_request"
  /** agentd answered with an error. */
  | "dispatch.refused"
  /** The run has MAX_SUBAGENTS already. */
  | "dispatch.too_many_subagents"
  /** The run has no turn left to start a subagent with. */
  | "dispatch.out_of_turns"
  /** The brief or the prompt of a new run is more private than its scope allows (C-04). */
  | "dispatch.above_clearance"
  | "dispatch.closed";

/** Messages never hold anything from a call or a run (C-26). */
export class DispatchError extends Error {
  override readonly name = "DispatchError";
  readonly code: DispatchErrorCode;

  constructor(code: DispatchErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

/** What a tool gives back. The content is untrusted (C-29). `dataClass` is the most private class in it. */
export type ToolResult = {
  dataClass: DataClass;
  /**
   * Only for content that comes from the user or the host alone. Anything else marks the run: from then on it may
   * have read instructions of somebody else (C-19). agentd still gets every result as untrusted.
   */
  trusted?: true;
} & (
  | { status: "ok"; content: unknown }
  | {
      status: "failed";
      code: "invalid_args" | "unavailable" | "timeout" | "tool_error";
      content?: unknown;
    }
);

export interface ToolContext {
  readonly runId: string;
  /** The run as it was when the call started. */
  readonly run: RunRecord;
  /**
   * How private the run was before the class of this tool counted for it. The arguments can carry no more than that,
   * because the run has seen none of the answer yet. For a pack tool, the class of its steps counts too (C-04).
   */
  readonly markBefore: DataClass;
  /**
   * The most private class that the run may see and its model may too. A tool that chooses what it returns leaves out
   * what is above it (C-04).
   */
  readonly limit: DataClass;
  /** What the user's yes is bound to besides the arguments. Only for a tool with a `check`. */
  readonly basis?: string;
  /** A secret for this call. Dispatch withholds a result that contains one it handed out (C-01, C-21). */
  secret(ref: string): Redacted<string> | undefined;
  /**
   * Starts a subagent of this run in the same agentd, and resolves when it is over, however that came about: also when
   * agentd refused it. Rejects only when there was no run.
   */
  spawn(request: Omit<RunRequest, "parentId">): Promise<Over>;
  /** What the user answered. Only for a tool with `asks`, and always there for one. */
  readonly answer?: Answer;
}

/** What `onEnd` got. When it could not store that, the end is `by: "host"`. */
export interface Over {
  readonly run: RunRecord;
  readonly end: RunEnd;
}

/** Whether a call is worth asking the user about. `basis` stands for everything else that a yes depends on. */
type Check = (
  args: Record<string, unknown>,
  context: Pick<ToolContext, "run" | "limit">,
) => Extract<ToolResult, { status: "failed" }> | { basis: string; dataClass: DataClass };
type RunTool = (args: Record<string, unknown>, context: ToolContext) => Promise<ToolResult>;

/** An entry of the host's own tables or of a connector's manifest. Nothing in it comes from agentd. */
export type HostTool = {
  /** This and the JSON Schema of the arguments are for the model. `run` checks the arguments itself. */
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
} & (
  | {
      /** A function when it depends on the arguments, as for `propose`. */
      readonly risk: RiskClass | ((args: Record<string, unknown>) => RiskClass);
      /** The most private class that a call can read. */
      readonly dataClass: DataClass;
      /**
       * The arguments are a question to the user. The call stops the run, and the tool runs only once there is an
       * answer. A permission rule or a hook that says `ask` adds nothing: the user is asked anyway. Only for a tool of
       * risk `read` without a `check`, because an answer is no approval (C-13). Dispatch denies any other.
       */
      readonly asks?: true;
      /**
       * A tool that has this asks for approval every time, whatever the rules allow. It runs before the user is asked;
       * what it refuses is the result of the call. `run` checks again, and that `basis` is still the same (ADR-0051).
       */
      readonly check?: Check;
      readonly run: RunTool;
    }
  /** A pack tool: as risky and as private as the worst of its steps, and never allowed when one of them is not. */
  | { readonly steps: readonly string[]; readonly run: RunTool }
);

export type ToolTable = ReadonlyMap<string, HostTool>;

/** Everything about a run that must survive a restart. */
export interface RunRecord {
  readonly id: string;
  readonly parentId?: string;
  readonly agent: string;
  /** The content hash of the agent's definition when the run started. Empty for a run from before ADR-0044. */
  readonly definition: string;
  readonly tier: ModelTier;
  readonly scope: RunScope;
  readonly turns: number;
  /** USD, its subagents included. */
  readonly spent: number;
  /** The most private data class the run has seen (C-04). */
  readonly mark: DataClass;
  /** Whether it may have read untrusted content. It then writes only candidate memory (C-19). Never taken back. */
  readonly untrusted: boolean;
  /** For the date in its context. Missing for a run from before WS04-P4-04. */
  readonly started?: RunStarted;
  /** The id of its conversation, which is that of the first run in it. Only for a question of the user. */
  readonly conversation?: string;
}

export interface RunRequest {
  /** The run whose subagent this is. */
  parentId?: string;
  agent: string;
  tier: ModelTier;
  /** What the definition asks for. The run gets no more than its parent has left (C-11). */
  scope: RunScope;
  brief: string;
  /** The most private data class in the brief. */
  briefClass: DataClass;
  /** Only when the user or the host alone wrote the brief. A subagent of a marked run is marked anyway (C-19). */
  briefTrusted?: true;
  /** The brief is a question of this conversation, or of a new one when it is null. Not for a subagent. */
  conversation?: string | null;
}

export interface Resume {
  approvalId: string;
  callHash: string;
  decision: "approved" | "rejected";
  /** What agentd handed over when it paused. */
  state: string;
}

/** `proposal` is there only when hostd has checked it against the `outputSchema` of the agent. */
export type RunEnd =
  | (Omit<Extract<IpcAgentRequest, { method: "run.finish" }>["params"], "handle"> & {
      by: "agent";
    })
  /** The host expired it, its parent ended, or agentd went away. */
  | { by: "host" };

export interface DispatchOptions {
  registry: Pick<Registry, "active">;
  /** The notes that go into every context. */
  memory: Pick<Memory, "layers">;
  approvals: Approvals;
  questions: Questions;
  tools: ToolTable;
  /**
   * The way out for model calls. It decides where a call may go and what it costs (C-03, ADR-0045). Its routing goes to
   * agentd for reading. Without an active one no run starts or resumes.
   */
  egress: Pick<Egress, "llm" | "routing">;
  secret: (ref: string) => Redacted<string> | undefined;
  newId: () => string;
  /** Read once for each new run. Without it, the clock and the time zone of this machine. */
  clock?: () => Clock;
  /** Stores a new run before agentd hears of it. When it throws, the run does not start. */
  onStart: (
    run: RunRecord,
    brief: string,
    about: Pick<RunRequest, "briefClass" | "briefTrusted">,
  ) => void;
  /** What was said in a conversation before this run, as far as the limit allows. */
  earlier?: (conversation: string, runId: string, limit: DataClass) => EarlierTurns | undefined;
  /** Stores the state of a paused run. When it throws, the pause is refused. */
  onPause: (runId: string, state: string) => void;
  /** Stores that a paused run runs again, before agentd hears of it. When it throws, the run stays paused. */
  onResume: (runId: string, approvalId: string) => void;
  /** Stores that agentd refused to resume the run, so that it is paused again. When it throws, the run ends. */
  onReturn: (runId: string, approvalId: string) => void;
  /**
   * Stores what the run and its ancestors have used and seen, when that changed while one of them is paused: only a
   * paused run comes back after a restart. When it throws, the paused run ends.
   */
  onCount: (runId: string) => void;
  /** Called once for each run that ends, with its last record, when its handle is dead already. */
  onEnd: (run: RunRecord, end: RunEnd) => void;
  /** An error of the host that agentd saw only as "internal error". It can hold content: log its code (C-26). */
  onFault?: (error: unknown) => void;
  hooks?: readonly Hook[];
  /**
   * The children that cannot be kept apart: whatever one of their runs has seen counts for all. By default all children
   * on Windows, and none elsewhere.
   */
  beside?: Beside | undefined;
}

/** How a tool call ends. */
export type CallResult = Exclude<IpcResponse["result"], { status: "ack" | "answered" }>;

/** One agentd. Every promise is refused with a DispatchError when agentd answers with an error or goes away. */
export interface AgentConnection {
  /** Resolves with the run id once agentd has accepted the run. */
  start(request: RunRequest): Promise<string>;
  /**
   * Continues a paused run, here or from another connection, under a new handle. The old one is dead. When the agent's
   * definition is no longer the one that the run started with, the run ends instead.
   */
  resume(runId: string, resume: Resume): Promise<void>;
  /** No call of the run or its subagents is allowed any more, but agentd may still report the end. */
  cancel(runId: string, reason: "user" | "budget" | "expired" | "shutdown"): Promise<void>;
  /** Ends every run here that is not paused. The same happens when the socket closes or agentd breaks the protocol. */
  close(): void;
}

/** The most open approvals and questions that a run and all its subagents may have together. */
export const MAX_OPEN_APPROVALS = 8;
/** The most subagents that one run may have at a time. */
export const MAX_SUBAGENTS = 8;
/** The most open model calls of one agentd. Each can hold a prompt of several megabytes. */
export const MAX_MODEL_CALLS = 8;
/** One line from agentd, in bytes: room for the largest paused state with its escapes. */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
/** A tool call, in bytes. Copying and hashing a larger one would hold up hostd. */
export const MAX_CALL_BYTES = 1024 * 1024;
