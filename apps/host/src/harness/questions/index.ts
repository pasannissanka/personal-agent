/**
 * hostd module `harness/questions`: questions of an agent that wait for the user, each answered once.
 * Owning workstream: WS02. Constraints: C-04, C-13, C-19.
 * Architecture: docs/architecture/04-tools-permissions-hooks.md, ADR-0050 (see CONSTRAINTS.md for rules).
 */
import type { AskUserToolArgs, DataClass, LogEvent } from "@hn/spec-schema";
import type { EventLog, Row, Store } from "../../store/index";
import { type Call, callHash } from "../approvals/index";
import {
  ANSWERED,
  type Answer,
  ASKED,
  CLOSED,
  QuestionError,
  type QuestionEventKind,
  TYPE,
  trustOf,
  USED,
} from "./projector";

export {
  type Answer,
  QuestionError,
  type QuestionErrorCode,
  questionProjector,
} from "./projector";

export interface Question {
  id: string;
  runId: string;
  callHash: string;
  /** A model wrote it, and the choices too. */
  asked: AskUserToolArgs;
  answer?: Answer;
  /** Used: the run has the answer. Closed: its run ended before that. */
  state: "pending" | "answered" | "used" | "closed";
}

export interface QuestionsOptions {
  store: Store;
  /** The log of `store`, with `questionProjector` among its projectors. */
  log: EventLog;
  /** A new id and time for each event. */
  stamp: () => Pick<LogEvent, "id" | "clock">;
}

/** The marks of what the user typed. The main agent's job may see words of the user (model routing, C-04). */
export const TYPED = { dataClass: "pseudonymizable", trusted: true } as const;
/** The marks of any other text that came from a client, such as a file (C-04, C-19). */
export const NOT_TYPED = { dataClass: "local_only" } as const;

/**
 * What an answer does to the run that gets it. The run wrote the choices itself, so a choice tells it nothing that it
 * has not seen, and changes neither its class nor its trust.
 */
export function marksOf(answer: Answer): { dataClass: DataClass; trusted?: true } {
  if (answer.kind === "choice") return { dataClass: "shareable", trusted: true };
  return answer.typed ? TYPED : NOT_TYPED;
}

const toQuestion = (row: Row): Question => ({
  id: String(row.id),
  runId: String(row.run_id),
  callHash: String(row.call_hash),
  asked: JSON.parse(String(row.asked)),
  ...(row.answer !== null && { answer: JSON.parse(String(row.answer)) }),
  state: row.state as Question["state"],
});

export class Questions {
  readonly #options: QuestionsOptions;

  constructor(options: QuestionsOptions) {
    this.#options = options;
  }

  /** Stores the question that this call asks. Permissions and hooks have let the call pass. */
  ask({ runId, tool, args }: Omit<Call, "risk">): { id: string; callHash: string } {
    const hash = callHash(tool, args);
    const id = this.#append(ASKED, { run_id: runId, tool, args, call_hash: hash });
    return { id, callHash: hash };
  }

  /** Records what the user answered. The caller has authenticated the user. */
  answer(id: string, answer: Answer): void {
    // A malformed id is no event reference, so the log would refuse it with another error.
    if (!this.get(id)) {
      throw new QuestionError("question.not_pending", "there is nothing to answer");
    }
    this.#append(ANSWERED, { answer }, id);
  }

  /**
   * The answer for the call that asked, which can be taken once. Undefined for any other call or id, without saying
   * why. Any other failure throws.
   */
  use(id: string, { runId, tool, args }: Omit<Call, "risk">): Answer | undefined {
    const question = this.get(id);
    if (!question?.answer) return undefined;
    try {
      this.#append(USED, { run_id: runId, call_hash: callHash(tool, args) }, id);
      return question.answer;
    } catch (e) {
      if (e instanceof QuestionError && e.code === "question.mismatch") return undefined;
      throw e;
    }
  }

  get(id: string): Question | undefined {
    const row = this.#options.store.get("SELECT * FROM question WHERE id = ?", id);
    return row && toQuestion(row);
  }

  /** What waits for the user, oldest first. */
  pending(): Question[] {
    const sql = "SELECT * FROM question WHERE state = 'pending' ORDER BY id";
    return this.#options.store.all(sql).map(toQuestion);
  }

  /** Events that close what a run leaves open. The caller appends them together with the end of the run. */
  closing(runId: string): LogEvent[] {
    const sql =
      "SELECT id FROM question WHERE run_id = ? AND state IN ('pending', 'answered') ORDER BY id";
    return this.#options.store
      .all(sql, runId)
      .map((row) => this.#event(CLOSED, {}, String(row.id)));
  }

  #event(kind: QuestionEventKind, payload: LogEvent["payload"], ref?: string): LogEvent {
    const at = this.#options.stamp();
    return {
      ...at,
      source: "questions",
      kind,
      entity_ref: { type: TYPE, id: ref ?? at.id },
      payload,
      provenance: { source: "questions" },
      trust: trustOf(kind, payload),
      data_class: "local_only",
    };
  }

  #append(kind: QuestionEventKind, payload: LogEvent["payload"], ref?: string): string {
    const event = this.#event(kind, payload, ref);
    // The log skips an event that it already has. A used answer would then count twice.
    if (this.#options.log.append([event]) !== 1) {
      throw new QuestionError("question.invalid_event", "the stamp was used before");
    }
    return event.id;
  }
}
