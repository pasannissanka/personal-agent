import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { type LogEvent, RiskClass, Ulid } from "@hn/spec-schema";
import { parseToolName } from "@hn/validate";
import { canonicalJson, type Projector, type Store } from "../../store/index";

export type ApprovalErrorCode =
  "approval.invalid_event" | "approval.invalid_call" | "approval.not_pending" | "approval.mismatch";

/** Messages never hold anything from the call (C-26). */
export class ApprovalError extends Error {
  override readonly name = "ApprovalError";
  readonly code: ApprovalErrorCode;

  constructor(code: ApprovalErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

export const TYPE = "approval";
export const REQUESTED = "approval.requested";
export const DECIDED = "approval.decided";
export const USED = "approval.used";
export const CLOSED = "approval.closed";

/** Who may cause each event. Only the user approves; the arguments of a request come from a model. */
export const TRUST = {
  [REQUESTED]: "untrusted",
  [DECIDED]: "user",
  [USED]: "system",
  [CLOSED]: "system",
} as const;
export type ApprovalEventKind = keyof typeof TRUST;

const invalidEvent = (reason: string) => new ApprovalError("approval.invalid_event", reason);

/** What an approval binds to (C-13). It can be guessed from short arguments, so it is as private as they are. */
export function callHash(tool: string, args: Record<string, unknown>): string {
  const call = { args, tool };
  try {
    const text = canonicalJson(call);
    // Else two calls could share a hash: JSON writes both null and Infinity as null.
    if (isDeepStrictEqual(JSON.parse(text), call)) {
      return `sha256:${createHash("sha256").update(text).digest("hex")}`;
    }
  } catch {
    // Not JSON, or nested too deeply. The error could hold content.
  }
  throw new ApprovalError("approval.invalid_call", "the arguments are not exact JSON");
}

function payloadOf(event: LogEvent, keys: readonly string[]): Record<string, unknown> {
  if (!isDeepStrictEqual(Object.keys(event.payload).sort(), [...keys].sort())) {
    throw invalidEvent("the payload has other keys");
  }
  return event.payload;
}

function request(store: Store, event: LogEvent): void {
  // Only some tools bind a yes to more than the arguments (ADR-0051).
  const hasBasis = Object.hasOwn(event.payload, "basis");
  const keys = ["run_id", "tool", "risk", "args", "call_hash", ...(hasBasis ? ["basis"] : [])];
  const { run_id, tool, risk, args, call_hash, basis } = payloadOf(event, keys);
  const valid =
    event.entity_ref.id === event.id &&
    Ulid.safeParse(run_id).success &&
    typeof tool === "string" &&
    parseToolName(tool) !== null &&
    RiskClass.safeParse(risk).success &&
    // The node never runs a money action, so there is nothing to approve (C-13).
    risk !== "money" &&
    typeof args === "object" &&
    args !== null &&
    !Array.isArray(args) &&
    (!hasBasis || (typeof basis === "string" && /^sha256:[0-9a-f]{64}$/.test(basis))) &&
    call_hash === callHash(tool, args as Record<string, unknown>);
  if (!valid) throw invalidEvent("not a request that can be approved");
  store.run(
    "INSERT INTO approval (id, run_id, call_hash, state, call) VALUES (?, ?, ?, 'pending', ?)",
    event.id,
    run_id as string,
    call_hash as string,
    canonicalJson({ tool, risk, args, ...(hasBasis && { basis }) }),
  );
}

function decide(store: Store, event: LogEvent): void {
  const { decision } = payloadOf(event, ["decision"]);
  if (decision !== "approved" && decision !== "rejected") throw invalidEvent("unknown decision");
  const { id } = event.entity_ref;
  if (!store.get("SELECT 1 FROM approval WHERE id = ? AND state = 'pending'", id)) {
    throw new ApprovalError("approval.not_pending", "there is nothing to decide");
  }
  store.run("UPDATE approval SET state = ? WHERE id = ?", decision, id);
}

function use(store: Store, event: LogEvent): void {
  const { run_id, risk, call_hash } = payloadOf(event, ["run_id", "risk", "call_hash"]);
  const row = store.get(
    "SELECT run_id, call_hash, call ->> 'risk' AS risk FROM approval WHERE id = ? AND state = 'approved'",
    event.entity_ref.id,
  );
  // The user approved the risk that they saw, and a tool's class can change while an approval waits.
  if (!row || row.run_id !== run_id || row.risk !== risk || row.call_hash !== call_hash) {
    throw new ApprovalError("approval.mismatch", "no unused approval covers this call");
  }
  store.run("UPDATE approval SET state = 'used' WHERE id = ?", event.entity_ref.id);
}

/** Its run has ended, so nobody can use it any more (ADR-0043). */
function close(store: Store, event: LogEvent): void {
  payloadOf(event, []);
  const { id } = event.entity_ref;
  const open = "SELECT 1 FROM approval WHERE id = ? AND state IN ('pending', 'approved')";
  if (!store.get(open, id)) throw invalidEvent("there is nothing to close");
  store.run("UPDATE approval SET state = 'closed' WHERE id = ?", id);
}

const APPLY = { [REQUESTED]: request, [DECIDED]: decide, [USED]: use, [CLOSED]: close } as const;

/** Holds every rule of ADR-0039, so that they also cover hand-made events and replay. */
export const approvalProjector: Projector = {
  tables: [
    {
      name: "approval",
      columns: ["id", "run_id", "call_hash", "state", "call"],
      key: ["id"],
    },
  ],
  handles: (kind) => Object.hasOwn(APPLY, kind),
  apply(store, event) {
    const kind = event.kind as ApprovalEventKind;
    if (event.entity_ref.type !== TYPE) throw invalidEvent("the reference has another type");
    if (event.trust !== TRUST[kind]) throw invalidEvent("this source may not cause the event");
    if (event.data_class !== "local_only") throw invalidEvent("a call is local_only");
    APPLY[kind](store, event);
  },
};
