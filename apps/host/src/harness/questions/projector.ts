import { isDeepStrictEqual } from "node:util";
import { AskUserToolArgs, type LogEvent, Ulid } from "@hn/spec-schema";
import { canonicalJson, type Projector, type Store } from "../../store/index";
import { callHash } from "../approvals/index";

export type QuestionErrorCode =
  /** An event that does not fit the stored question. */
  | "question.invalid_event"
  /** The arguments of the call are no question. */
  | "question.invalid_call"
  /** Answered already, or its run has ended. */
  | "question.not_pending"
  /** There is no choice with this number. */
  | "question.no_such_choice"
  /** No unused answer belongs to this call. */
  | "question.mismatch";

/** Messages never hold anything from the question or its answer (C-26). */
export class QuestionError extends Error {
  override readonly name = "QuestionError";
  readonly code: QuestionErrorCode;

  constructor(code: QuestionErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

/** `typed`: the user typed all of the text. A choice is the number of one of the question's choices, from 0. */
export type Answer =
  { kind: "text"; text: string; typed: boolean } | { kind: "choice"; index: number };

export const TYPE = "question";
export const ASKED = "question.asked";
export const ANSWERED = "question.answered";
export const USED = "question.used";
export const CLOSED = "question.closed";
export type QuestionEventKind = typeof ASKED | typeof ANSWERED | typeof USED | typeof CLOSED;

/** Who may cause each event. A model writes the question. The user made the choice, but only typed text is theirs. */
export function trustOf(kind: QuestionEventKind, payload: LogEvent["payload"]): LogEvent["trust"] {
  if (kind === ASKED) return "untrusted";
  if (kind !== ANSWERED) return "system";
  const { answer } = payload as { answer?: Partial<Extract<Answer, { kind: "text" }>> };
  return answer?.kind === "text" && answer.typed !== true ? "untrusted" : "user";
}

const invalidEvent = (reason: string) => new QuestionError("question.invalid_event", reason);

const hasKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  isDeepStrictEqual(Object.keys(value).sort(), [...keys].sort());

function payloadOf(event: LogEvent, keys: readonly string[]): Record<string, unknown> {
  if (!hasKeys(event.payload, keys)) throw invalidEvent("the payload has other keys");
  return event.payload;
}

function isAnswer(value: unknown): value is Answer {
  if (hasKeys(value, ["kind", "index"])) {
    return value.kind === "choice" && Number.isInteger(value.index);
  }
  return (
    hasKeys(value, ["kind", "text", "typed"]) &&
    value.kind === "text" &&
    typeof value.text === "string" &&
    typeof value.typed === "boolean"
  );
}

function ask(store: Store, event: LogEvent): void {
  const { run_id, tool, args, call_hash } = payloadOf(event, [
    "run_id",
    "tool",
    "args",
    "call_hash",
  ]);
  if (!AskUserToolArgs.safeParse(args).success) {
    throw new QuestionError("question.invalid_call", "the arguments are no question");
  }
  const isValid =
    event.entity_ref.id === event.id &&
    Ulid.safeParse(run_id).success &&
    typeof tool === "string" &&
    call_hash === callHash(tool, args as Record<string, unknown>);
  if (!isValid) throw invalidEvent("not a question of a run");
  store.run(
    "INSERT INTO question (id, run_id, call_hash, state, asked, answer) VALUES (?, ?, ?, 'pending', ?, NULL)",
    event.id,
    run_id as string,
    call_hash as string,
    canonicalJson(args),
  );
}

function answer(store: Store, event: LogEvent): void {
  const { answer } = payloadOf(event, ["answer"]);
  if (!isAnswer(answer)) throw invalidEvent("not an answer");
  const { id } = event.entity_ref;
  const row = store.get("SELECT asked FROM question WHERE id = ? AND state = 'pending'", id);
  if (!row) throw new QuestionError("question.not_pending", "there is nothing to answer");
  const { choices = [] } = JSON.parse(String(row.asked)) as AskUserToolArgs;
  if (answer.kind === "choice" && choices[answer.index] === undefined) {
    throw new QuestionError("question.no_such_choice", "the question has no such choice");
  }
  store.run(
    "UPDATE question SET state = 'answered', answer = ? WHERE id = ?",
    canonicalJson(answer),
    id,
  );
}

function use(store: Store, event: LogEvent): void {
  const { run_id, call_hash } = payloadOf(event, ["run_id", "call_hash"]);
  const { id } = event.entity_ref;
  const sql = "SELECT run_id, call_hash FROM question WHERE id = ? AND state = 'answered'";
  const row = store.get(sql, id);
  if (!row || row.run_id !== run_id || row.call_hash !== call_hash) {
    throw new QuestionError("question.mismatch", "no unused answer belongs to this call");
  }
  store.run("UPDATE question SET state = 'used' WHERE id = ?", id);
}

/** Its run has ended, so nobody waits for the answer any more. */
function close(store: Store, event: LogEvent): void {
  payloadOf(event, []);
  const { id } = event.entity_ref;
  const open = "SELECT 1 FROM question WHERE id = ? AND state IN ('pending', 'answered')";
  if (!store.get(open, id)) throw invalidEvent("there is nothing to close");
  store.run("UPDATE question SET state = 'closed' WHERE id = ?", id);
}

const APPLY = { [ASKED]: ask, [ANSWERED]: answer, [USED]: use, [CLOSED]: close } as const;

/** Keeps questions apart from approvals: no event of one can change the other (C-13). */
export const questionProjector: Projector = {
  tables: [
    {
      name: "question",
      columns: ["id", "run_id", "call_hash", "state", "asked", "answer"],
      key: ["id"],
    },
  ],
  handles: (kind) => Object.hasOwn(APPLY, kind),
  apply(store, event) {
    const kind = event.kind as QuestionEventKind;
    if (event.entity_ref.type !== TYPE) throw invalidEvent("the reference has another type");
    if (event.trust !== trustOf(kind, event.payload)) {
      throw invalidEvent("this source may not cause the event");
    }
    if (event.data_class !== "local_only") throw invalidEvent("a question is local_only");
    APPLY[kind](store, event);
  },
};
