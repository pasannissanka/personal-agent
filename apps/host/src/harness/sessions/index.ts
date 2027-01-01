/**
 * hostd module `harness/sessions`: keeps runs over a restart. Owning workstream: WS02. Constraints: C-01, C-10, C-11.
 * Architecture: docs/architecture/02-harness.md, ADR-0034, ADR-0043 (see CONSTRAINTS.md for rules).
 */
import type { LogEvent } from "@hn/spec-schema";
import type { EventLog, Store } from "../../store/index";
import {
  type AgentConnection,
  Dispatch,
  type DispatchOptions,
  type RunEnd,
  type RunRecord,
} from "../dispatch/index";
import { Memory } from "../memory/index";
import { Conversations, earlierTurns } from "./conversations";
import {
  CONVERSATION,
  getRun,
  lineageOf,
  OPEN_WAITS,
  type RunEventKind,
  SessionError,
  TRUST,
  TYPE,
  toRecord,
  type Usage,
} from "./projector";

export { answerIn, type Conversation, cut, type Turn } from "./conversations";
export { runProjector, SessionError, type SessionErrorCode } from "./projector";

type StoreHooks = Pick<DispatchOptions, "onResume" | "onReturn" | "onCount" | "earlier">;

export interface SessionsOptions {
  store: Store;
  /** The log of `store`, with the projectors of runs, approvals and questions among its projectors. */
  log: EventLog;
  /** A new id and time for each event. */
  stamp: () => Pick<LogEvent, "id" | "clock">;
  /** The three hooks are called after Sessions has done its own work. */
  dispatch: Omit<DispatchOptions, "memory" | keyof StoreHooks | "onStart" | "onPause" | "onEnd"> &
    Partial<Pick<DispatchOptions, "onStart" | "onPause" | "onEnd">>;
}

const usageOf = ({ id, turns, spent, mark, untrusted }: RunRecord): Usage => ({
  id,
  turns,
  spent,
  mark,
  untrusted,
});
const notWaiting = () =>
  new SessionError("session.not_waiting", "the run is not paused with a decision to deliver");

/** One per hostd. Owns the Dispatch, so that no run escapes the store. */
export class Sessions {
  readonly dispatch: Dispatch;
  readonly conversations: Conversations;
  readonly #options: SessionsOptions;
  /** Of the last run that got the turns before it. hostd works on one question at a time. */
  #lastContext: { runId: string; isWithheld: boolean } | undefined;

  constructor(options: SessionsOptions) {
    this.#options = options;
    const { onStart, onPause, onEnd } = options.dispatch;
    this.conversations = new Conversations(options.store, (id) =>
      this.#append([this.#event("conversation.deleted", id, {})]),
    );
    this.dispatch = new Dispatch({
      ...options.dispatch,
      memory: new Memory(options),
      earlier: (conversation, runId, limit) => {
        const { turns, isWithheld } = earlierTurns(options.store, conversation, runId, limit);
        this.#lastContext = { runId, isWithheld };
        return turns;
      },
      onStart: (run, brief, about) => {
        const { briefClass: data_class, briefTrusted } = about;
        const turn = { typed: briefTrusted === true, data_class };
        const payload = { record: run, brief, ...(run.conversation !== undefined && { turn }) };
        this.#append([this.#event("run.started", run.id, payload)]);
        onStart?.(run, brief, about);
      },
      onPause: (runId, state) => {
        this.#pause(runId, state);
        try {
          onPause?.(runId, state);
        } catch (error) {
          // The pause is stored, so nothing may refuse it any more.
          try {
            options.dispatch.onFault?.(error);
          } catch {}
        }
      },
      onResume: (runId, approval_id) => {
        this.#append([this.#event("run.resumed", runId, { approval_id })]);
      },
      onReturn: (runId, approval_id) => {
        const usage = this.#usage(runId);
        this.#append([this.#event("run.returned", runId, { approval_id, usage })]);
      },
      onCount: (runId) => {
        this.#append([this.#event("run.counted", runId, { usage: this.#usage(runId) })]);
      },
      onEnd: (run, end) => {
        try {
          this.#end(run, end);
        } finally {
          onEnd?.(run, end);
        }
      },
    });
  }

  /**
   * Call it once at the start of hostd, before any agentd connects. Brings back every paused run that can go on: its
   * state is there, a call still waits for an answer, and its parent came back too. All others have ended: a running
   * run is never resumed. What a lost subagent had left of its budget counts as spent by its ancestors (C-11).
   */
  recover(): { restored: string[]; lost: string[] } {
    if (this.dispatch.size > 0) throw new SessionError("session.in_use", "runs have started");
    const { store, dispatch } = this.#options;
    const rows = new Map(
      store.all("SELECT * FROM run WHERE state <> 'ended'").map((row) => [String(row.id), row]),
    );
    const records = new Map([...rows].map(([id, row]) => [id, toRecord(row)]));
    const lineage = (id: string) => lineageOf(store, id).filter((other) => rows.has(other));
    // Parents first: they have fewer ancestors.
    const ids = [...rows.keys()].sort((a, b) => lineage(a).length - lineage(b).length);
    const restored: string[] = [];
    for (const id of ids) {
      const parentId = records.get(id)?.parentId;
      const canGoOn =
        rows.get(id)?.state === "paused" &&
        store.get("SELECT 1 FROM run_state WHERE run_id = ?", id) !== undefined &&
        store.get(OPEN_WAITS, id) !== undefined &&
        (parentId === undefined || restored.includes(parentId));
      if (canGoOn) restored.push(id);
    }
    // Nobody knows what a running run spent after its last event. A subagent's budget is part of its parent's.
    for (const id of ids) {
      const [, ...ancestors] = lineage(id);
      const isCounted = ancestors.some((other) => rows.get(other)?.state === "running");
      if (rows.get(id)?.state !== "running" || isCounted) continue;
      const { scope, spent } = records.get(id) as RunRecord;
      const left = Math.max(0, scope.maxBudget - spent);
      for (const other of ancestors) {
        const record = records.get(other) as RunRecord;
        const total = Math.min(record.spent + left, Number.MAX_VALUE);
        records.set(other, { ...record, spent: total });
      }
    }
    const lost = ids.filter((id) => !restored.includes(id));
    this.#append(
      lost.flatMap((id) => {
        const usage = lineage(id).map((other) => usageOf(records.get(other) as RunRecord));
        return [
          this.#event("run.ended", id, { usage, by: "restart" }),
          ...dispatch.approvals.closing(id),
          ...dispatch.questions.closing(id),
        ];
      }),
    );
    store.run(
      "DELETE FROM run_state WHERE run_id NOT IN (SELECT id FROM run WHERE state = 'paused')",
    );
    for (const id of restored) this.dispatch.restore(records.get(id) as RunRecord);
    return { restored, lost };
  }

  /** The conversation that a run belongs to, whether or not the run has ended. */
  conversationOf(runId: string): string | undefined {
    const id = getRun(this.#options.store, runId)?.conversation;
    return typeof id === "string" ? id : undefined;
  }

  /**
   * Whether something said earlier in its conversation was kept from the run when it started or went on last, because
   * its model may not see it (C-04). Only for the user. Undefined when that is not known any more.
   */
  isEarlierWithheld(runId: string): boolean | undefined {
    return this.#lastContext?.runId === runId ? this.#lastContext.isWithheld : undefined;
  }

  /** The run of the question that `runId` works for: itself, or its outermost ancestor. */
  rootOf(runId: string): string {
    return lineageOf(this.#options.store, runId).at(-1) ?? runId;
  }

  /** The paused runs for which the user has decided or answered something that agentd has not heard yet. */
  waiting(): string[] {
    const rows = this.#options.store.all("SELECT id FROM run WHERE state = 'paused' ORDER BY id");
    return rows.map((row) => String(row.id)).filter((id) => this.decided(id) !== undefined);
  }

  /**
   * Continues a paused run with a decision or an answer that it has not heard: the one for its oldest call. If hostd
   * stops before agentd has answered, the run is lost. When agentd refuses the run, it waits again, or ends if it
   * already used that up.
   */
  async resume(connection: AgentConnection, runId: string): Promise<void> {
    const { store, dispatch } = this.#options;
    const id = this.decided(runId);
    const wait = id && (dispatch.approvals.get(id) ?? dispatch.questions.get(id));
    const saved = store.get("SELECT state FROM run_state WHERE run_id = ?", runId);
    if (!this.dispatch.isPaused(runId) || !wait || !saved) throw notWaiting();
    await connection.resume(runId, {
      approvalId: wait.id,
      callHash: wait.callHash,
      // To agentd this only says that it may repeat the call. For a question the call then gives the answer, and
      // nothing is approved by it: Approvals does not know the id (C-13).
      decision: wait.state === "rejected" ? "rejected" : "approved",
      state: String(saved.state),
    });
  }

  /** The approval or the question with which `resume` would continue the run. */
  decided(runId: string): string | undefined {
    const open = this.#options.store.all(OPEN_WAITS, runId);
    const decided = open.find((a) => a.state !== "pending");
    return decided && String(decided.id);
  }

  #pause(runId: string, state: string): void {
    // Not in the log, which never forgets. Without the event below, the next start removes it.
    this.#options.store.run(
      "INSERT INTO run_state (run_id, state) VALUES (?, ?) ON CONFLICT (run_id) DO UPDATE SET state = excluded.state",
      runId,
      state,
    );
    try {
      this.#append([this.#event("run.paused", runId, { usage: this.#usage(runId) })]);
    } catch (e) {
      this.#forget(runId);
      throw e;
    }
  }

  #end(run: RunRecord, end: RunEnd): void {
    // One that could not be stored never started.
    if (!getRun(this.#options.store, run.id)) return;
    const { by } = end;
    const usage = [usageOf(run), ...this.#usage(run.id).filter(({ id }) => id !== run.id)];
    const append = (more: LogEvent["payload"]) =>
      this.#append([
        this.#event("run.ended", run.id, { usage, by, ...more }),
        ...this.#options.dispatch.approvals.closing(run.id),
        ...this.#options.dispatch.questions.closing(run.id),
      ]);
    try {
      if (end.by === "host") {
        append({});
        return;
      }
      const { outcome, summary, error_code } = end;
      const more = Object.entries({ outcome, summary, error_code });
      try {
        append(Object.fromEntries(more.filter(([, value]) => value !== undefined)));
      } catch {
        // A summary that cannot be stored must not keep the run open. Any other fault comes back here.
        append({ outcome });
      }
    } finally {
      this.#forget(run.id);
    }
  }

  /** The run, and its ancestors because they pay for it (C-11). One that has ended has been counted already. */
  #usage(runId: string): Usage[] {
    return lineageOf(this.#options.store, runId).flatMap((id) => {
      const record = this.dispatch.record(id);
      return record ? [usageOf(record)] : [];
    });
  }

  #forget(runId: string): void {
    this.#options.store.run("DELETE FROM run_state WHERE run_id = ?", runId);
  }

  #event(kind: RunEventKind, id: string, payload: LogEvent["payload"]): LogEvent {
    return {
      ...this.#options.stamp(),
      source: "sessions",
      kind,
      entity_ref: { type: kind === "conversation.deleted" ? CONVERSATION : TYPE, id },
      payload,
      provenance: { source: "sessions" },
      trust: TRUST[kind],
      data_class: "local_only",
    };
  }

  #append(events: readonly LogEvent[]): void {
    // The log skips an event that it already has, and the run would then differ from its record.
    if (this.#options.log.append(events) !== events.length) {
      throw new SessionError("session.invalid_event", "the stamp was used before");
    }
  }
}
