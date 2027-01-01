/** The questions of a conversation and what became of them: their table, and what a later question gets of them. */
import type { DataClass, IpcHostRequest, LogEvent } from "@hn/spec-schema";
import { canonicalJson, type Row, type Store } from "../../store/index";
import type { RunEnd } from "../dispatch/index";
import { isMorePrivate, mostPrivate } from "../dispatch/runs";

type Earlier = NonNullable<Extract<IpcHostRequest, { method: "run.start" }>["params"]["earlier"]>;
/** How a run ended, as its last event says. */
export type TurnEnd = { by: string } & Partial<
  Pick<Extract<RunEnd, { by: "agent" }>, "outcome" | "summary" | "error_code">
>;

export interface Turn {
  readonly runId: string;
  readonly askedAt: string;
  readonly question: { readonly text: string; readonly typed: boolean };
  /** Null while the run has not ended. */
  readonly end: TurnEnd | null;
  /** The most private class that the run has seen, and with it the class of its answer (C-04). */
  readonly mark: DataClass;
  readonly untrusted: boolean;
}

export interface Conversation {
  /** The id of its first run. */
  readonly id: string;
  readonly startedAt: string;
  /** Of its latest question. */
  readonly lastAt: string;
  readonly firstQuestion: Turn["question"];
}

/** What a run gets of the turns before it, and what that counts for. */
export interface EarlierTurns {
  readonly earlier: Earlier;
  readonly dataClass: DataClass;
  readonly untrusted: boolean;
}

/** Characters of all earlier turns in a context, about 2,000 tokens. Older ones than fit are left out. */
export const MAX_EARLIER = 8000;
/** Characters of one question or answer in it. */
const MAX_TEXT = 2000;
const MAX_TURNS = 50;
const CUT = " […]";

/** At most `max` characters, and never half of one that takes two. */
export function cut(text: string, max: number, end = ""): string {
  if (text.length <= max) return text;
  const kept = text.slice(0, max - end.length);
  return `${/[\uD800-\uDBFF]$/.test(kept) ? kept.slice(0, -1) : kept}${end}`;
}

/** What the user was shown as the answer. */
export const answerIn = (end: TurnEnd | null): string | undefined =>
  end?.outcome === "completed" && end.summary ? end.summary : undefined;

/** The columns of a turn that the state hash covers. `seq` orders the turns: ids do not after a clock went back. */
export const TURN_TABLE = {
  name: "conversation_turn",
  columns: ["run_id", "conversation", "question", "typed", "data_class", "asked_at", "ending"],
  key: ["run_id"],
};
const TURNS =
  "SELECT t.*, r.mark, r.untrusted FROM conversation_turn t JOIN run r ON r.id = t.run_id WHERE t.conversation = ?";

const toTurn = (row: Row): Turn => ({
  runId: String(row.run_id),
  askedAt: String(row.asked_at),
  question: { text: String(row.question), typed: Number(row.typed) !== 0 },
  end: row.ending === null ? null : JSON.parse(String(row.ending)),
  mark: row.mark as DataClass,
  untrusted: Number(row.untrusted) !== 0,
});

export const hasConversation = (store: Store, id: string): boolean =>
  store.get("SELECT 1 FROM conversation_turn WHERE conversation = ?", id) !== undefined;

/** Its run that has not ended. */
export function openRunOf(store: Store, id: string): string | undefined {
  const row = store.get(
    "SELECT run_id FROM conversation_turn WHERE conversation = ? AND ending IS NULL",
    id,
  );
  return row && String(row.run_id);
}

export function addTurn(
  store: Store,
  runId: string,
  conversation: string,
  turn: { question: string; typed: boolean; data_class: DataClass; askedAt: string },
): void {
  store.run(
    "INSERT INTO conversation_turn (run_id, conversation, question, typed, data_class, asked_at, ending) VALUES (?, ?, ?, ?, ?, ?, NULL)",
    runId,
    conversation,
    turn.question,
    turn.typed ? 1 : 0,
    turn.data_class,
    turn.askedAt,
  );
}

/** Does nothing for a run that belongs to no conversation. */
export function endTurn(store: Store, runId: string, payload: LogEvent["payload"]): void {
  const { by, outcome, summary, error_code } = payload;
  const ending = canonicalJson({ by, outcome, summary, error_code });
  store.run("UPDATE conversation_turn SET ending = ? WHERE run_id = ?", ending, runId);
}

/**
 * The texts stay in the event log, which never forgets (ADR-0043), and what its runs asked the user stays with the
 * approvals and questions.
 */
export const dropTurns = (store: Store, conversation: string): void =>
  void store.run("DELETE FROM conversation_turn WHERE conversation = ?", conversation);

/** For the user. The caller has authenticated them. */
export class Conversations {
  readonly #store: Store;
  readonly #delete: (id: string) => void;

  constructor(store: Store, onDelete: (id: string) => void) {
    this.#store = store;
    this.#delete = onDelete;
  }

  /** The one with the latest question first. */
  list(): Conversation[] {
    const sql =
      "SELECT c.id, a.asked_at AS started_at, z.asked_at AS last_at, a.question, a.typed FROM (SELECT conversation AS id, max(seq) AS last FROM conversation_turn GROUP BY conversation) c JOIN conversation_turn a ON a.run_id = c.id JOIN conversation_turn z ON z.seq = c.last ORDER BY c.last DESC";
    return this.#store.all(sql).map((row) => ({
      id: String(row.id),
      startedAt: String(row.started_at),
      lastAt: String(row.last_at),
      firstQuestion: { text: String(row.question), typed: Number(row.typed) !== 0 },
    }));
  }

  /** The latest first. None when there is no such conversation. */
  turns(id: string): Turn[] {
    return this.#store.all(`${TURNS} ORDER BY t.seq DESC`, id).map(toTurn);
  }

  openRun(id: string): string | undefined {
    return openRunOf(this.#store, id);
  }

  /** Refused while a run of it has not ended. */
  delete(id: string): void {
    this.#delete(id);
  }
}

/**
 * The turns before `runId`, the open one, that a run with this limit may see. A question above it is left out with its answer, and an
 * answer above it alone. Neither is counted: that something is hidden can say too much (C-04). Only the user hears of
 * it, so `isWithheld` must not reach the run. What is in counts for the run, as if it had read it itself (C-19).
 */
export function earlierTurns(
  store: Store,
  conversation: string,
  runId: string,
  limit: DataClass,
): { turns: EarlierTurns | undefined; isWithheld: boolean } {
  const all = store.all(
    `${TURNS} AND t.run_id <> ? AND t.ending IS NOT NULL ORDER BY t.seq DESC`,
    conversation,
    runId,
  );
  const rows = all.filter((row) => !isMorePrivate(row.data_class as DataClass, limit));
  const isWithheld =
    rows.length < all.length ||
    rows
      .map(toTurn)
      .some((turn) => isMorePrivate(turn.mark, limit) && answerIn(turn.end) !== undefined);
  const turns: Earlier["turns"] = [];
  const classes: DataClass[] = [];
  let untrusted = false;
  let size = 0;
  for (const row of rows) {
    const { askedAt, question, end, mark, untrusted: wasUntrusted } = toTurn(row);
    const text = isMorePrivate(mark, limit) ? undefined : answerIn(end);
    const turn = {
      asked_at: askedAt,
      question: cut(question.text, MAX_TEXT, CUT),
      ...(text !== undefined && { answer: cut(text, MAX_TEXT, CUT) }),
    };
    size += turn.question.length + (turn.answer?.length ?? 0);
    if (size > MAX_EARLIER || turns.length === MAX_TURNS) break;
    turns.unshift(turn);
    classes.push(row.data_class as DataClass, ...(text === undefined ? [] : [mark]));
    untrusted ||= !question.typed || (text !== undefined && wasUntrusted);
  }
  if (turns.length === 0) return { turns: undefined, isWithheld };
  const earlier = { turns, left_out: rows.length - turns.length };
  return { turns: { earlier, dataClass: mostPrivate(classes), untrusted }, isWithheld };
}
