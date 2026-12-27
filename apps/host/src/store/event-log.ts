/**
 * The append-only event log and the state built from it (docs/architecture/06-data-model.md, ADR-0036).
 * Appending projects in the same transaction, so the log holds only events that replay can apply.
 */
import { createHash } from "node:crypto";
import type { LogEvent } from "@hn/spec-schema";
import { validate } from "@hn/validate";
import { entityProjector } from "./entities";
import { StoreError } from "./errors";
import { canonicalJson, issueCodes, MAX_BYTES, type Projector, type StateTable } from "./projector";
import type { SqlValue, Store } from "./sqlite";

const PAGE = 100;
/** Fixed, so that whether an event is accepted never depends on the free stack. */
const MAX_DEPTH = 64;

const invalid = (reason: string) => new StoreError("store.invalid_event", reason);

const deeperThan = (levels: number, value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  (levels === 0 || Object.values(value).some((v) => deeperThan(levels - 1, v)));

/** A stored or new event and its canonical text. */
function checked(value: unknown): { event: LogEvent; body: string } {
  if (deeperThan(MAX_DEPTH, value)) throw invalid(`nested deeper than ${MAX_DEPTH} levels`);
  const result = validate("log-event", value);
  if (!result.ok) throw invalid(`not a log event (${issueCodes(result.issues)})`);
  return { event: result.value as LogEvent, body: canonicalJson(result.value) };
}

/** What JSON keeps of `event`, so that the first projection and every replay see the same value. */
function throughJson(event: unknown): unknown {
  let text: string | undefined;
  try {
    text = JSON.stringify(event, (key, v: unknown) => {
      // JSON would write null, which removes a field in an update, or leave the field out.
      const lost =
        typeof v === "number" ? !Number.isFinite(v) : /^(function|symbol)$/.test(typeof v);
      // Validation leaves out a key named __proto__.
      if (lost || key === "__proto__") throw new TypeError("not storable");
      return v;
    });
  } catch {
    text = undefined;
  }
  if (text === undefined) throw invalid("not a storable JSON value");
  if (Buffer.byteLength(text) > MAX_BYTES) throw invalid(`larger than ${MAX_BYTES} bytes`);
  return JSON.parse(text);
}

/** One column value as unambiguous JSON: SQLite numbers can exceed what JSON numbers hold. */
function hashable(value: SqlValue | undefined): unknown {
  if (typeof value === "number" && !Number.isFinite(value)) return ["real", `${value}`];
  if (typeof value === "bigint") return ["integer", `${value}`];
  if (value instanceof Uint8Array) return ["blob", Buffer.from(value).toString("hex")];
  return value;
}

/**
 * Stops UPDATE, DELETE and REPLACE on `event` in this connection, which is the only one (C-01). A guard against
 * mistakes in hostd: code with the store could still drop the triggers or the table. Temporary triggers, because
 * migrations refuse triggers. REPLACE does not fire delete triggers, so the insert trigger covers it.
 */
export function protectEventLog(store: Store): void {
  const refuse = "BEGIN SELECT RAISE(ABORT, 'the event log is append-only'); END";
  store.run(`CREATE TEMP TRIGGER event_no_update BEFORE UPDATE ON main.event ${refuse}`);
  store.run(`CREATE TEMP TRIGGER event_no_delete BEFORE DELETE ON main.event ${refuse}`);
  store.run(
    `CREATE TEMP TRIGGER event_no_replace BEFORE INSERT ON main.event WHEN EXISTS (SELECT 1 FROM main.event WHERE id = NEW.id OR seq = NEW.seq) ${refuse}`,
  );
}

export class EventLog {
  readonly #store: Store;
  readonly #projectors: readonly Projector[];

  constructor(store: Store, projectors: readonly Projector[] = [entityProjector]) {
    this.#store = store;
    this.#projectors = projectors;
  }

  /** Adds the events in order, all or none, and returns how many were new. An event already in the log is skipped. */
  append(events: readonly LogEvent[]): number {
    return this.#store.transaction(() => this.#add(events));
  }

  /** Throws what `append` would throw now, and changes nothing. */
  tryOut(events: readonly LogEvent[]): void {
    const undo = new Error("undo");
    try {
      this.#store.transaction(() => {
        this.#add(events);
        throw undo;
      });
    } catch (e) {
      if (e !== undo) throw e;
    }
  }

  #add(events: readonly LogEvent[]): number {
    let added = 0;
    for (const input of events) {
      const { event, body } = checked(throughJson(input));
      const known = this.#store.get("SELECT body FROM event WHERE id = ?", event.id);
      if (known) {
        if (known.body === body) continue;
        const detail = `event ${event.id} is in the log with other content`;
        throw new StoreError("store.event_conflict", detail);
      }
      this.#store.run("INSERT INTO event (id, body) VALUES (?, ?)", event.id, body);
      this.#project(event);
      added++;
    }
    return added;
  }

  /** Rebuilds the state tables from the log alone and returns the state hash. */
  replay(): string {
    return this.#store.transaction(() => {
      for (const { name } of this.#tables()) this.#store.run(`DELETE FROM ${name}`);
      const sql = "SELECT seq, body FROM event WHERE seq > ? ORDER BY seq LIMIT ?";
      for (let last = 0; ; ) {
        const page = this.#store.all(sql, last, PAGE);
        for (const row of page) {
          this.#project(checked(JSON.parse(String(row.body))).event);
          last = Number(row.seq);
        }
        if (page.length < PAGE) return this.stateHash();
      }
    });
  }

  /** SHA-256 over every row of every state table, in key order. Equal state gives an equal hash on every node. */
  stateHash(): string {
    const hash = createHash("sha256");
    for (const { name, columns, key } of this.#tables()) {
      hash.update(`${JSON.stringify([name, columns])}\n`);
      const keys = key.join(", ");
      const select = `SELECT ${columns.join(", ")} FROM ${name}`;
      const after = `WHERE (${keys}) > (${key.map(() => "?").join(", ")})`;
      const order = `ORDER BY ${keys} LIMIT ${PAGE}`;
      let page = this.#store.all(`${select} ${order}`);
      while (page.length > 0) {
        for (const row of page) {
          hash.update(`${JSON.stringify(columns.map((c) => hashable(row[c])))}\n`);
        }
        const last = page.at(-1);
        page = this.#store.all(`${select} ${after} ${order}`, ...key.map((k) => last?.[k] ?? null));
      }
    }
    return hash.digest("hex");
  }

  #tables(): StateTable[] {
    return this.#projectors.flatMap((p) => p.tables).sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  #project(event: LogEvent): void {
    const projectors = this.#projectors.filter((p) => p.handles(event.kind));
    // An event that changes no state would be lost without anyone noticing.
    if (projectors.length === 0) {
      throw new StoreError("store.invalid_event", "no projector handles this kind");
    }
    for (const p of projectors) p.apply(this.#store, event);
  }
}
