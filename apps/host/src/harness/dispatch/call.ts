import type { Redacted } from "@hn/log";
import { DataClass, RiskClass } from "@hn/spec-schema";
import { StoreError } from "../../store/index";
import { ApprovalError, callHash, type Resolution } from "../approvals/index";
import { type HookDecision, runHooks } from "../hooks/index";
import { type Decision, decide, OUTCOMES } from "../permissions/index";
import { type Answer, QuestionError, TYPED } from "../questions/index";
import { limitOf } from "./context";
import { isMorePrivate, isOverspent, mostPrivate, type Run, raise, recordOf } from "./runs";
import {
  type CallResult,
  type DispatchOptions,
  type HostTool,
  MAX_FRAME_BYTES,
  MAX_OPEN_APPROVALS,
  type ToolContext,
  type ToolResult,
} from "./types";

export interface CallParams {
  tool: string;
  args: Record<string, unknown>;
  approval_id?: string | undefined;
}

/** What a call needs of the other runs. */
interface Surroundings {
  /** Called when a result has raised the run's marks, before anyone gets it. */
  onSeen: () => void;
  /** Whether that run is this one, or belongs to the same main agent. */
  isKin: (runId: string) => boolean;
  spawn: ToolContext["spawn"];
}

type Failure = Extract<CallResult, { status: "failed" }>;
const FAILURES: readonly unknown[] = [
  "invalid_args",
  "unavailable",
  "timeout",
  "tool_error",
] satisfies Failure["code"][];

const denied = (code: Extract<CallResult, { status: "denied" }>["code"]): CallResult => ({
  status: "denied",
  code,
});
/** Nothing was read, so there is nothing to protect. */
export const BAD_ARGS: CallResult = { status: "failed", code: "invalid_args", taint: "shareable" };

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** Stops JSON from writing null for a value that it cannot hold. */
function exact(_key: string, value: unknown): unknown {
  const isLost =
    typeof value === "number"
      ? !Number.isFinite(value)
      : typeof value === "function" || typeof value === "symbol";
  if (isLost) throw new TypeError("not JSON");
  return value;
}

interface Part {
  tool: string;
  risk: RiskClass;
  dataClass: DataClass;
}

/** What a call is made of: the tool itself, or every step of a pack tool. Throws when the host cannot tell. */
function partsOf(tools: DispatchOptions["tools"], name: string, tool: HostTool, args: object) {
  const part = (tool: string, { risk, dataClass }: Omit<Part, "tool">): Part => ({
    tool,
    risk: RiskClass.parse(risk),
    dataClass: DataClass.parse(dataClass),
  });
  if (!("steps" in tool)) {
    const { risk, dataClass } = tool;
    const own = typeof risk === "function" ? risk(args as Record<string, unknown>) : risk;
    // An answer lets the call run, and it approves nothing (C-13).
    if (tool.asks && (own !== "read" || tool.check)) throw new Error("a question with a risk");
    return [part(name, { risk: own, dataClass })];
  }
  if (tool.steps.length === 0) throw new Error("no steps");
  return tool.steps.map((step) => {
    const found = tools.get(step);
    // A risk that depends on the step's own arguments is not known yet.
    // A question stops the run, and no step of a pack tool can do that.
    if (!found || "steps" in found || typeof found.risk === "function" || found.check || found.asks)
      throw new Error("bad step");
    return part(step, { risk: found.risk, dataClass: found.dataClass });
  });
}

const strictest = (decisions: readonly Decision[]): Decision =>
  decisions.reduce((a, b) => (OUTCOMES.indexOf(b.outcome) > OUTCOMES.indexOf(a.outcome) ? b : a));

function hasUnknownHooks(registry: DispatchOptions["registry"]): boolean {
  try {
    return registry.active("hook").length > 0;
  } catch {
    // Unreadable is not the same as none (C-12).
    return true;
  }
}

/**
 * One tool call of a run whose handle is good. Everything up to the start of the tool happens in one go, so nothing
 * can change between a check and the call. Throws only when the host itself fails; the tool has not run then.
 */
export async function callTool(
  options: DispatchOptions,
  run: Run,
  { tool: name, args: given, approval_id: approvalId }: CallParams,
  { onSeen, isKin, spawn }: Surroundings,
): Promise<CallResult> {
  const { registry, approvals, questions, tools } = options;
  const tool = tools.get(name);
  if (!tool) return denied("scope_denied");

  let args: Record<string, unknown>;
  try {
    // The one object that is checked, hashed and run. Nobody else has it, and nobody can change it.
    args = deepFreeze(structuredClone(given));
    callHash(name, args);
  } catch {
    return BAD_ARGS;
  }
  if (isOverspent(run)) return denied("budget_exceeded");

  let parts: Part[];
  try {
    parts = partsOf(tools, name, tool, args);
  } catch {
    return denied("rule_denied");
  }
  const risk = parts.map((p) => p.risk).reduce((a, b) => (isHigher(b, a) ? b : a));
  const dataClass = mostPrivate(parts.map((p) => p.dataClass));

  const rules = () => registry.active("permission").map(({ body }) => body);
  const decisions = [decide(run.scope, { tool: name, risk }, rules)];
  if ("steps" in tool) {
    // The user granted the pack tool, not its steps. Every other limit and rule holds for each step too.
    for (const step of parts)
      decisions.push(decide({ ...run.scope, tools: [step.tool] }, step, rules));
  }
  let decision: HookDecision = strictest(decisions);
  if (decision.outcome !== "deny") {
    if (isMorePrivate(dataClass, run.scope.dataClearance)) return denied("scope_denied");
    if (hasUnknownHooks(registry)) return denied("hook_denied");
  }
  const call = { runId: run.id, tool: name, risk };
  decision = runHooks(decision, { name: "PreToolUse", ...call, args }, options.hooks);

  // The call has run, so whatever is wrong with its result is a failure and never a denial: a model repeats those.
  const withheld = (taint: DataClass): CallResult => ({
    status: "failed",
    code: "tool_error",
    taint,
  });
  const see = (seen: DataClass, isTrusted: boolean) => {
    const { mark, untrusted } = run;
    raise(run, seen);
    if (!isTrusted) run.untrusted = true;
    if (run.mark !== mark || run.untrusted !== untrusted) onSeen();
  };
  const check = "steps" in tool ? undefined : tool.check;
  // The strictest wins, so a rule can still deny it.
  if (check && decision.outcome === "allow") decision = { outcome: "ask" };

  const limit = limitOf(run, options.egress.routing);
  const mayPass = decision.outcome === "allow" || decision.outcome === "ask";
  /** Else the call goes the way of any other, which denies it. */
  const isQuestion = mayPass && !("steps" in tool) && tool.asks === true;
  // Nothing that the user types could reach the run, so nobody is asked for it (C-04).
  if (isQuestion && isMorePrivate(TYPED.dataClass, limit)) return denied("scope_denied");
  if ((decision.outcome === "ask" || isQuestion) && approvalId === undefined) {
    const open = [...approvals.pending(), ...questions.pending()];
    const own = open.filter(({ runId }) => isKin(runId));
    if (own.length >= MAX_OPEN_APPROVALS) return denied("budget_exceeded");
  }
  let basis: string | undefined;
  if (check && decision.outcome === "ask" && approvalId === undefined) {
    const checked = check(args, { run: recordOf(run), limit });
    const { dataClass: taint } = checked;
    // That the user is asked says something about the records too (C-04).
    see(taint, true);
    if (isMorePrivate(taint, run.scope.dataClearance)) return withheld(taint);
    if (!("basis" in checked)) {
      const { code, content } = checked;
      return { status: "failed", code, ...(content !== undefined && { content }), taint };
    }
    basis = checked.basis;
  }
  // Last, because it can use up an approval or an answer (ADR-0039).
  let resolution: Resolution;
  let answer: Answer | undefined;
  try {
    if (isQuestion) {
      if (approvalId === undefined) {
        const { id, callHash } = questions.ask({ ...call, args });
        return { status: "interrupted", approval_id: id, call_hash: callHash };
      }
      answer = questions.use(approvalId, { ...call, args });
      // An approval is no answer either: `Questions` does not know its id.
      if (!answer) return denied("approval_invalid");
      resolution = { outcome: "allow" };
    } else {
      resolution = approvals.resolve(
        decision,
        { ...call, args, ...(basis !== undefined && { basis }) },
        approvalId,
      );
    }
  } catch (e) {
    const isBadCall =
      (e instanceof ApprovalError && e.code === "approval.invalid_call") ||
      (e instanceof QuestionError && e.code === "question.invalid_call") ||
      (e instanceof StoreError && e.code === "store.invalid_event");
    if (isBadCall) return BAD_ARGS;
    throw e;
  }
  if (resolution.outcome === "deny") return denied(resolution.code);
  if (resolution.outcome === "interrupted") {
    const { approvalId: approval_id, callHash: call_hash } = resolution;
    return { status: "interrupted", approval_id, call_hash };
  }

  // One step of a pack tool can send on what another one read.
  const markBefore = "steps" in tool ? mostPrivate([run.mark, dataClass]) : run.mark;
  raise(run, dataClass);
  const { handle } = run;
  const secrets: Redacted<string>[] = [];
  const secret = (ref: string) => {
    const value = options.secret(ref);
    if (value) secrets.push(value);
    return value;
  };
  let result: ToolResult;
  let text: string;
  try {
    const about = { runId: run.id, run: recordOf(run), limit };
    const context = {
      ...about,
      markBefore,
      secret,
      spawn,
      ...(answer && { answer }),
      ...(resolution.basis !== undefined && { basis: resolution.basis }),
    };
    result = { ...(await tool.run(args, context)) };
    text = JSON.stringify(result.content ?? null, exact);
  } catch {
    // Its error can hold content or a secret (C-21, C-26).
    return withheld(dataClass);
  }
  const taint = DataClass.safeParse(result.dataClass).data ?? "local_only";
  // Before the hooks, whatever they say (C-04).
  see(taint, result.trusted === true);
  const verdict = runHooks(
    { outcome: "allow" },
    { name: "PostToolUse", ...call, dataClass: taint },
    options.hooks,
  );
  const mayReturn =
    verdict.outcome === "allow" &&
    // While the tool ran, the run can have ended or moved to another agentd.
    run.state !== "ended" &&
    run.handle === handle &&
    !isMorePrivate(taint, run.scope.dataClearance) &&
    typeof text === "string" &&
    // Room for the rest of the frame.
    Buffer.byteLength(text) < MAX_FRAME_BYTES - 1024 &&
    !secrets.some((s) => text.includes(JSON.stringify(s.reveal()).slice(1, -1)));
  if (!mayReturn) return withheld(taint);
  // What was checked, not the object that the tool still holds.
  const content: unknown = JSON.parse(text);
  if (result.status === "ok") return { status: "ok", content, taint };
  if (result.status !== "failed" || !FAILURES.includes(result.code)) return withheld(taint);
  return {
    status: "failed",
    code: result.code,
    ...(result.content === undefined ? {} : { content }),
    taint,
  };
}

const isHigher = (a: RiskClass, b: RiskClass): boolean =>
  RiskClass.options.indexOf(a) > RiskClass.options.indexOf(b);
