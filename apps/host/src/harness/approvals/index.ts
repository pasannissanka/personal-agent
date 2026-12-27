/**
 * hostd module `harness/approvals`: calls that wait for the user, each approved for one exact call and used once.
 * Owning workstream: WS02. Constraints: C-13.
 * Architecture: docs/architecture/04-tools-permissions-hooks.md, ADR-0034, ADR-0039 (see CONSTRAINTS.md for rules).
 */
import type { LogEvent } from "@hn/spec-schema";
import type { EventLog, Row, Store } from "../../store/index";
import type { HookDecision } from "../hooks/index";
import type { ToolCall } from "../permissions/index";
import {
  ApprovalError,
  type ApprovalEventKind,
  CLOSED,
  callHash,
  DECIDED,
  REQUESTED,
  TRUST,
  TYPE,
  USED,
} from "./projector";

export { ApprovalError, type ApprovalErrorCode, approvalProjector, callHash } from "./projector";

export interface Call extends ToolCall {
  runId: string;
  args: Record<string, unknown>;
  /** What a yes is bound to besides the arguments, such as the state of the records (ADR-0051). */
  basis?: string;
}

export interface Approval extends Call {
  id: string;
  callHash: string;
  /** Closed: its run ended before the approval was used. */
  state: "pending" | "approved" | "rejected" | "used" | "closed";
}

/** The codes are those of the IPC response. */
export type Resolution =
  /** With the `basis` of the approval that was used, if it has one. */
  | { outcome: "allow"; basis?: string }
  | { outcome: "interrupted"; approvalId: string; callHash: string }
  | Extract<HookDecision, { outcome: "deny" }>
  | { outcome: "deny"; code: "approval_invalid" };

export interface ApprovalsOptions {
  store: Store;
  /** The log of `store`, with `approvalProjector` among its projectors. */
  log: EventLog;
  /** A new id and time for each event. */
  stamp: () => Pick<LogEvent, "id" | "clock">;
}

const toApproval = (row: Row): Approval => ({
  id: String(row.id),
  runId: String(row.run_id),
  callHash: String(row.call_hash),
  state: row.state as Approval["state"],
  ...(JSON.parse(String(row.call)) as Omit<Call, "runId">),
});

export class Approvals {
  readonly #options: ApprovalsOptions;

  constructor(options: ApprovalsOptions) {
    this.#options = options;
  }

  /**
   * Turns the decision of permissions and hooks into the answer for this call. The call may run only on `allow`, and
   * must not run when this throws. An approval that is used here stays used, whatever happens to the call (C-13).
   */
  resolve(decision: HookDecision, call: Call, approvalId?: string): Resolution {
    if (decision?.outcome === "deny") return decision;
    const canRun = decision?.outcome === "allow" || decision?.outcome === "ask";
    if (!canRun || call.risk === "money") return { outcome: "deny", code: "rule_denied" };
    if (approvalId !== undefined) {
      if (!this.#use(approvalId, call)) return { outcome: "deny", code: "approval_invalid" };
      const { basis } = this.get(approvalId) as Approval;
      return { outcome: "allow", ...(basis !== undefined && { basis }) };
    }
    return decision.outcome === "allow" ? { outcome: "allow" } : this.#request(call);
  }

  /** Records what the user decided. The caller has authenticated the user. */
  decide(id: string, decision: "approved" | "rejected"): Approval {
    if (!this.get(id)) {
      throw new ApprovalError("approval.not_pending", "there is nothing to decide");
    }
    this.#append(DECIDED, { decision }, id);
    return this.get(id) as Approval;
  }

  get(id: string): Approval | undefined {
    const row = this.#options.store.get("SELECT * FROM approval WHERE id = ?", id);
    return row && toApproval(row);
  }

  /** What waits for the user, oldest first. */
  pending(): Approval[] {
    const sql = "SELECT * FROM approval WHERE state = 'pending' ORDER BY id";
    return this.#options.store.all(sql).map(toApproval);
  }

  /** Events that close what a run leaves open. The caller appends them together with the end of the run. */
  closing(runId: string): LogEvent[] {
    const sql =
      "SELECT id FROM approval WHERE run_id = ? AND state IN ('pending', 'approved') ORDER BY id";
    return this.#options.store
      .all(sql, runId)
      .map((row) => this.#event(CLOSED, {}, String(row.id)));
  }

  #request({ runId, tool, risk, args, basis }: Call): Resolution {
    const hash = callHash(tool, args);
    const payload = {
      run_id: runId,
      tool,
      risk,
      args,
      call_hash: hash,
      ...(basis !== undefined && { basis }),
    };
    return { outcome: "interrupted", approvalId: this.#append(REQUESTED, payload), callHash: hash };
  }

  /** False for every mismatch, without saying which. Any other failure throws. */
  #use(id: string, { runId, tool, risk, args }: Call): boolean {
    // A malformed id is no event reference, so the log would refuse it with another error.
    if (!this.get(id)) return false;
    try {
      this.#append(USED, { run_id: runId, risk, call_hash: callHash(tool, args) }, id);
      return true;
    } catch (e) {
      // invalid_event is a mistake in the host, not in the call.
      if (e instanceof ApprovalError && e.code !== "approval.invalid_event") return false;
      throw e;
    }
  }

  #event(kind: ApprovalEventKind, payload: LogEvent["payload"], ref?: string): LogEvent {
    const at = this.#options.stamp();
    return {
      ...at,
      source: "approvals",
      kind,
      entity_ref: { type: TYPE, id: ref ?? at.id },
      payload,
      provenance: { source: "approvals" },
      trust: TRUST[kind],
      data_class: "local_only",
    };
  }

  #append(kind: ApprovalEventKind, payload: LogEvent["payload"], ref?: string): string {
    const event = this.#event(kind, payload, ref);
    // The log skips an event that it already has. A used approval would then count twice.
    if (this.#options.log.append([event]) !== 1) {
      throw new ApprovalError("approval.invalid_event", "the stamp was used before");
    }
    return event.id;
  }
}
