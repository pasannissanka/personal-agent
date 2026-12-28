/** Projects the events of a run into the `run` table and refuses the ones that do not fit it (ADR-0043). */
import { isDeepStrictEqual } from "node:util";
import { DataClass, type LogEvent, ModelTier, RunStarted, Ulid } from "@hn/spec-schema";
import { canonicalJson, type Projector, type Row, type Store } from "../../store/index";
import type { RunRecord } from "../dispatch/index";
import { childScope, parseScope, type RunScope } from "../permissions/scope";
import {
  addTurn,
  dropTurns,
  endTurn,
  hasConversation,
  openRunOf,
  TURN_TABLE,
} from "./conversations";

export type SessionErrorCode =
  /** An event that does not fit the stored run. */
  | "session.invalid_event"
  /** The run is not paused, or no decision waits for it. */
  | "session.not_waiting"
  /** There are live runs, so it is too late to recover. */
  | "session.in_use";

/** Messages never hold anything from a run (C-26). */
export class SessionError extends Error {
  override readonly name = "SessionError";
  readonly code: SessionErrorCode;

  constructor(code: SessionErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

export const TYPE = "run";
export const CONVERSATION = "conversation";
/** Who may cause each event. A brief and a summary can come from a model. */
export const TRUST = {
  "run.started": "untrusted",
  "run.paused": "system",
  "run.resumed": "system",
  "run.returned": "system",
  "run.counted": "system",
  "run.ended": "untrusted",
  "conversation.deleted": "user",
} as const;
export type RunEventKind = keyof typeof TRUST;

/** The part of a record that changes. It only ever grows, for a run and for its ancestors. */
export type Usage = Pick<RunRecord, "id" | "turns" | "spent" | "mark" | "untrusted">;

const invalidEvent = (reason: string) => new SessionError("session.invalid_event", reason);

/**
 * The approvals and questions of a run for which agentd still waits: without a word of the user, or with one that was
 * not delivered. One that was delivered is not open any more, even when agentd did not use it.
 */
export const OPEN_WAITS =
  "SELECT w.id, w.state FROM run r JOIN (SELECT id, run_id, state FROM approval WHERE state IN ('pending', 'approved', 'rejected') UNION ALL SELECT id, run_id, state FROM question WHERE state IN ('pending', 'answered')) w ON w.run_id = r.id WHERE r.id = ? AND w.id NOT IN (SELECT value FROM json_each(r.delivered)) ORDER BY w.id";

export function toRecord(row: Row): RunRecord {
  return {
    id: String(row.id),
    ...(row.parent_id !== null && { parentId: String(row.parent_id) }),
    agent: String(row.agent),
    definition: String(row.definition ?? ""),
    tier: row.tier as RunRecord["tier"],
    scope: JSON.parse(String(row.scope)),
    turns: Number(row.turns),
    spent: Number(row.spent),
    mark: row.mark as DataClass,
    untrusted: Number(row.untrusted) !== 0,
    ...(row.started !== null && { started: JSON.parse(String(row.started)) }),
    ...(row.conversation !== null && { conversation: String(row.conversation) }),
  };
}

const isUsage = (u: Usage): boolean =>
  Ulid.safeParse(u.id).success &&
  Number.isSafeInteger(u.turns) &&
  u.turns >= 0 &&
  Number.isFinite(u.spent) &&
  u.spent >= 0 &&
  DataClass.safeParse(u.mark).success &&
  typeof u.untrusted === "boolean";

function requireKeys(value: unknown, keys: readonly string[], optional: readonly string[] = []) {
  const has = typeof value === "object" && value !== null ? Object.keys(value) : [];
  const all = [...new Set([...keys, ...has.filter((key) => optional.includes(key))])];
  if (!isDeepStrictEqual(has.sort(), all.sort())) throw invalidEvent("it has other keys");
}

export const getRun = (store: Store, id: string): Row | undefined =>
  store.get("SELECT * FROM run WHERE id = ?", id);

/** The run and its ancestors. The parent id is never dropped, so none is missing (C-11). */
export function lineageOf(store: Store, id: string): string[] {
  const sql =
    "WITH RECURSIVE up(id, parent_id, n) AS (SELECT id, parent_id, 0 FROM run WHERE id = ? UNION ALL SELECT r.id, r.parent_id, n + 1 FROM run r JOIN up ON r.id = up.parent_id) SELECT id FROM up ORDER BY n";
  return store.all(sql, id).map((row) => String(row.id));
}

const isMorePrivate = (a: DataClass, b: DataClass): boolean =>
  DataClass.options.indexOf(a) < DataClass.options.indexOf(b);

/** Whether a child of `parent` could have been given exactly `scope` (C-11). */
function isNarrower(scope: RunScope, parent: RunScope): boolean {
  if (parent.spawnDepth === 0) return false;
  const sorted = (s: RunScope) => ({
    ...s,
    tools: s.tools.toSorted(),
    disallowedTools: s.disallowedTools.toSorted(),
  });
  return isDeepStrictEqual(sorted(childScope(parent, scope)), sorted(scope));
}

/** Whether the question may be the next one of its conversation. It opens a new one when it has the id of its own run. */
function isNextTurn(store: Store, record: RunRecord, turn: { typed: boolean }): boolean {
  const { id, conversation = "" } = record;
  const fits =
    conversation === id ||
    (hasConversation(store, conversation) && !openRunOf(store, conversation));
  // What the user did not type marks its run (C-19).
  return fits && record.parentId === undefined && (turn.typed || record.untrusted);
}

/** Stores the question of a run that belongs to a conversation. */
function startTurn(store: Store, record: RunRecord, { turn, brief }: LogEvent["payload"]): void {
  if (record.conversation === undefined && turn === undefined) return;
  requireKeys(turn, ["typed", "data_class"]);
  const { typed, data_class } = turn as { typed: boolean; data_class: DataClass };
  const isTurn =
    typeof typed === "boolean" &&
    DataClass.safeParse(data_class).success &&
    !isMorePrivate(data_class, record.mark) &&
    record.started !== undefined &&
    isNextTurn(store, record, { typed });
  if (!isTurn) throw invalidEvent("not the next question of a conversation");
  const { conversation, started } = record as Required<RunRecord>;
  const question = String(brief);
  addTurn(store, record.id, conversation, { question, typed, data_class, askedAt: started.at });
}

function deleteConversation(store: Store, id: string, payload: LogEvent["payload"]): void {
  requireKeys(payload, []);
  if (!hasConversation(store, id) || openRunOf(store, id)) {
    throw invalidEvent("there is no such conversation, or a run of it goes on");
  }
  dropTurns(store, id);
}

function start(store: Store, id: string, payload: LogEvent["payload"]): void {
  requireKeys(payload, ["record", "brief"], ["turn"]);
  const record = payload.record as RunRecord;
  const keys = ["id", "agent", "tier", "scope", "turns", "spent", "mark", "untrusted"];
  // A log from before ADR-0044 has no definition, one from before WS04-P4-04 no start. Both must stay readable.
  requireKeys(record, keys, ["parentId", "definition", "started", "conversation"]);
  const { parentId, agent, definition, tier, turns, spent, mark, untrusted, started } = record;
  const scope = parseScope(record.scope);
  const isNew = record.id === id && isUsage(record) && getRun(store, id) === undefined;
  const isNamed =
    typeof agent === "string" &&
    (typeof definition === "string" || !Object.hasOwn(record, "definition")) &&
    ModelTier.safeParse(tier).success &&
    (RunStarted.safeParse(started).success || !Object.hasOwn(record, "started"));
  if (!isNew || !isNamed || typeof payload.brief !== "string") throw invalidEvent("not a new run");
  if (parentId !== undefined) {
    const row = getRun(store, String(parentId));
    const parent = row?.state === "running" ? toRecord(row) : undefined;
    const isWithin =
      parent !== undefined &&
      isNarrower(scope, parent.scope) &&
      !isMorePrivate(parent.mark, mark) &&
      (untrusted || !parent.untrusted);
    if (!isWithin) throw invalidEvent("the parent cannot have this subagent");
  }
  store.run(
    "INSERT INTO run (id, parent_id, agent, definition, tier, scope, turns, spent, mark, untrusted, started, conversation, state, delivered) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', '[]')",
    id,
    parentId ?? null,
    agent,
    definition ?? null,
    tier,
    canonicalJson(scope),
    turns,
    spent,
    mark,
    untrusted ? 1 : 0,
    started ? canonicalJson(started) : null,
    record.conversation ?? null,
  );
  startTurn(store, record, payload);
}

function count(store: Store, id: string, usage: unknown): void {
  const lineage = lineageOf(store, id);
  if (!Array.isArray(usage) || usage[0]?.id !== id) throw invalidEvent("the run is not counted");
  for (const u of usage as Usage[]) {
    requireKeys(u, ["id", "turns", "spent", "mark", "untrusted"]);
    if (!isUsage(u) || !lineage.includes(u.id)) throw invalidEvent("not the usage of the run");
    const old = toRecord(getRun(store, u.id) as Row);
    const isLess =
      u.turns < old.turns ||
      u.spent < old.spent ||
      isMorePrivate(old.mark, u.mark) ||
      (old.untrusted && !u.untrusted);
    if (isLess) throw invalidEvent("a counter went down");
    store.run(
      "UPDATE run SET turns = ?, spent = ?, mark = ?, untrusted = ? WHERE id = ?",
      u.turns,
      u.spent,
      u.mark,
      u.untrusted ? 1 : 0,
      u.id,
    );
  }
}

function change(store: Store, id: string, kind: RunEventKind, payload: LogEvent["payload"]): void {
  const row = getRun(store, id);
  if (!row || row.state === "ended") throw invalidEvent("there is no such run");
  const delivered = JSON.parse(String(row.delivered)) as string[];
  const need = (state: "running" | "paused") => {
    if (row.state !== state) throw invalidEvent(`the run is not ${state}`);
  };
  const set = (state: "running" | "paused" | "ended", heard = delivered) =>
    store.run(
      "UPDATE run SET state = ?, delivered = ? WHERE id = ?",
      state,
      canonicalJson(heard),
      id,
    );

  if (kind === "run.paused") {
    requireKeys(payload, ["usage"]);
    need("running");
    if (!store.get(OPEN_WAITS, id)) throw invalidEvent("nothing interrupted the run");
    count(store, id, payload.usage);
    set("paused");
  } else if (kind === "run.resumed") {
    requireKeys(payload, ["approval_id"]);
    need("paused");
    const { approval_id } = payload;
    const isDecided = store
      .all(OPEN_WAITS, id)
      .some((a) => a.id === approval_id && a.state !== "pending");
    if (!isDecided) throw invalidEvent("no such decision waits for the run");
    set("running", [...delivered, approval_id as string]);
  } else if (kind === "run.returned") {
    requireKeys(payload, ["approval_id", "usage"]);
    need("running");
    if (delivered.length === 0 || delivered.at(-1) !== payload.approval_id) {
      throw invalidEvent("not what was delivered last");
    }
    // agentd had a good handle until it refused, and can have used it.
    count(store, id, payload.usage);
    set("paused", delivered.slice(0, -1));
    if (!store.get(OPEN_WAITS, id)) throw invalidEvent("nothing is left to wait for");
  } else if (kind === "run.counted") {
    requireKeys(payload, ["usage"]);
    count(store, id, payload.usage);
  } else {
    requireKeys(payload, ["usage", "by"], ["outcome", "summary", "error_code"]);
    if (!["agent", "host", "restart"].includes(String(payload.by))) throw invalidEvent("ended by?");
    count(store, id, payload.usage);
    set("ended");
    endTurn(store, id, payload);
  }
}

export const runProjector: Projector = {
  tables: [
    {
      name: "run",
      columns: [
        "id",
        "parent_id",
        "agent",
        "definition",
        "tier",
        "scope",
        "turns",
        "spent",
        "mark",
        "untrusted",
        "started",
        "conversation",
        "state",
        "delivered",
      ],
      key: ["id"],
    },
    TURN_TABLE,
  ],
  handles: (kind) => Object.hasOwn(TRUST, kind),
  apply(store, event) {
    const kind = event.kind as RunEventKind;
    const { type, id } = event.entity_ref;
    if (type !== (kind === "conversation.deleted" ? CONVERSATION : TYPE))
      throw invalidEvent("the reference has another type");
    if (event.trust !== TRUST[kind]) throw invalidEvent("this source may not cause the event");
    if (event.data_class !== "local_only") throw invalidEvent("a run is local_only");
    if (kind === "run.started") start(store, id, event.payload);
    else if (kind === "conversation.deleted") deleteConversation(store, id, event.payload);
    else change(store, id, kind, event.payload);
  },
};
