/** What a run may read of the `entity` table (C-04, C-19): behind the tools `query` and `get_entity`. */
import { createHmac, randomBytes } from "node:crypto";
import { DataClass, type GetEntityToolArgs, type Query, type QueryToolArgs } from "@hn/spec-schema";
import { compareKeys, FIELDS, matcher } from "./record-values";
import type { Row, Store } from "./sqlite";

type Entity = Record<string, unknown>;

export interface Reader {
  runId: string;
  /** The most private class that it may see. */
  limit: DataClass;
}

export interface Read {
  records: Entity[];
  /** For the next page, when there is one. */
  cursor?: string;
  /** The most private class that the answer depends on. */
  dataClass: DataClass;
  /** Whether nothing in it comes from an untrusted source. */
  isTrusted: boolean;
}
/** What a registered query gives. */
export interface Result {
  /** `rows`, and beside it each total under its own name. */
  data: Entity;
  /** The most private class that it depends on. */
  dataClass: DataClass;
}
/** A record as it is stored, for hostd itself. */
export interface Found {
  type: string;
  id: string;
  row: Entity;
  /** The exact text of it. */
  body: string;
  /** Of the row. */
  dataClass: DataClass;
}
export interface Refusal {
  error: "above_clearance" | "bad_cursor" | "not_found";
  dataClass: DataClass;
}

/** Records when the arguments name no limit. */
const DEFAULT_LIMIT = 50;
/** JSON of the records in a page, in bytes. A larger record, up to the store's own limit, is a page of its own. */
const MAX_PAGE_BYTES = 64 * 1024;

const CLASSES = DataClass.options;
/** Shareable when there is none. */
export const strictest = (classes: Iterable<DataClass>): DataClass => {
  const found = new Set(classes);
  return CLASSES.find((c) => found.has(c)) ?? "shareable";
};
const isVisible = (dataClass: DataClass, limit: DataClass) =>
  CLASSES.indexOf(dataClass) >= CLASSES.indexOf(limit);
/** A field that the spec does not know counts as the most private. */
const fieldClass = (type: string, name: string): DataClass =>
  FIELDS.get(type)?.get(name)?.dataClass ?? "local_only";
const isTrusted = ({ trust }: Entity) => trust === "user" || trust === "system";
const rowClass = (row: Entity): DataClass => DataClass.parse(row.data_class);

/** By default it depends on nothing that the reader may see. */
const refusal = (error: Refusal["error"], dataClass: DataClass = "shareable"): Refusal => ({
  error,
  dataClass,
});

/**
 * The first moment of the day `days` from the one that `now` is in, by the time zone of this machine. `Date` counts days
 * and not hours, so a day may have 23 or 25 of them. Where the clock skips midnight, it gives the moment of the change.
 */
export function startOfDay(now: number, days: number): Date {
  const day = new Date(now);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days);
}

const parse = ({ body }: Row) => JSON.parse(String(body)) as Entity;

export const isVisibleField = (type: string, name: string, limit: DataClass): boolean =>
  isVisible(fieldClass(type, name), limit);

/** The fields that the reader may see. `provenance` is the host's own bookkeeping, and `trust` says what matters of it. */
const visibleFields = (type: string, row: Entity, limit: DataClass): Entity =>
  Object.fromEntries(
    Object.entries(row).filter(
      ([name]) => name !== "provenance" && isVisible(fieldClass(type, name), limit),
    ),
  );
const classesOf = (type: string, record: Entity) =>
  Object.keys(record).map((name) => fieldClass(type, name));

/**
 * No value of the caller becomes SQL: a query reads every record of the type, and hostd compares them itself. Records
 * and fields above the limit are gone before that, so no condition, order, page or cursor can depend on them.
 */
export class Records {
  readonly #store: Store;
  /** Of this process alone: a cursor from before a restart is refused. */
  readonly #key = randomBytes(32);

  constructor(store: Store) {
    this.#store = store;
  }

  /** The arguments must have passed the spec. */
  query(args: QueryToolArgs, { runId, limit }: Reader): Read | Refusal {
    const { type, where = [], order_by, cursor } = args;
    const used = [...where, ...(order_by ? [order_by] : [])].map(({ field }) =>
      fieldClass(type, field),
    );
    // Decided by the spec alone, so the answer says nothing about the data.
    if (!used.every((c) => isVisible(c, limit))) return refusal("above_clearance");

    const rows = this.#all(type).filter((row) => isVisible(rowClass(row), limit));
    // That a record is not in the answer says something about it too, so each one that was compared counts.
    const compared = [...rows.map(rowClass), ...used];
    const found = inOrder(rows.filter(matchesAll(type, where)), type, order_by);

    const ids = found.map(({ id }) => id);
    const cursorAt = (start: number) => {
      const bound = JSON.stringify([runId, limit, type, where, order_by, ids, start]);
      return `${start}.${createHmac("sha256", this.#key).update(bound).digest("base64url")}`;
    };
    const start = cursor === undefined ? 0 : Number.parseInt(cursor, 10);
    if (cursor !== undefined && cursor !== cursorAt(start)) {
      return refusal("bad_cursor", strictest(compared));
    }

    const page = found.slice(start, start + (args.limit ?? DEFAULT_LIMIT));
    const records: Entity[] = [];
    let bytes = 0;
    for (const row of page) {
      const record = visibleFields(type, row, limit);
      bytes += Buffer.byteLength(JSON.stringify(record));
      if (bytes > MAX_PAGE_BYTES && records.length > 0) break;
      records.push(record);
    }
    const next = start + records.length;
    return {
      records,
      ...(next < found.length && { cursor: cursorAt(next) }),
      dataClass: strictest([...compared, ...records.flatMap((record) => classesOf(type, record))]),
      isTrusted: page.slice(0, records.length).every(isTrusted),
    };
  }

  /**
   * What a registered query gives (ADR-0010), for the user alone: nothing is held back, whatever its class. `query` must
   * have passed the spec, which also limits the rows. `now` is the moment that "today" is meant for.
   */
  run({ type, where = [], rows, totals = {} }: Query, now: number): Result {
    const conditions = where.map(({ value, ...rest }) => ({
      ...rest,
      value: typeof value === "object" ? startOfDay(now, value.today).toISOString() : value,
    }));
    const all = this.#all(type);
    const found = inOrder(all.filter(matchesAll(type, conditions)), type, rows?.order_by);

    const data: Entity = {};
    for (const [name, total] of Object.entries(totals)) {
      const value = total.op === "count" ? found.length : sum(found, total.field);
      // Too large for a number: a client shows it as missing, not as a wrong value.
      if (Number.isFinite(value)) data[name] = value;
    }
    if (rows) {
      data.rows = found
        .slice(0, rows.limit)
        .map((row) =>
          Object.fromEntries(
            rows.fields.flatMap((name) => (row[name] === undefined ? [] : [[name, row[name]]])),
          ),
        );
    }
    const used = [
      ...where.map(({ field }) => field),
      ...(rows ? [...rows.fields, ...(rows.order_by ? [rows.order_by.field] : [])] : []),
      ...Object.values(totals).flatMap((total) => (total.op === "sum" ? [total.field] : [])),
    ];
    // As in `query`: that a record or a field is not in the answer says something about it too.
    const classes = [...all.map(rowClass), ...used.map((name) => fieldClass(type, name))];
    return { data, dataClass: strictest(classes) };
  }

  #all(type: string): Entity[] {
    return this.#store
      .all("SELECT body FROM entity WHERE type = ? AND body IS NOT NULL", type)
      .map(parse);
  }

  /** Every record with that id that a reader up to `limit` may see. Ids are unique, so there is at most one. */
  find({ type, id }: { type?: string; id: string }, limit: DataClass): Found[] {
    const types = type === undefined ? [...FIELDS.keys()] : [type];
    const sql = `SELECT type, body FROM entity WHERE type IN (${types.map(() => "?")}) AND id = ? AND body IS NOT NULL`;
    return this.#store
      .all(sql, ...types, id)
      .map((stored) => {
        const row = parse(stored);
        const body = String(stored.body);
        return { type: String(stored.type), id, row, body, dataClass: rowClass(row) };
      })
      .filter(({ dataClass }) => isVisible(dataClass, limit));
  }

  /** The same answer for a record that never existed, that was deleted and that the reader may not see. */
  get({ type, id }: GetEntityToolArgs, { limit }: Reader): Read | Refusal {
    const stored = this.#store.get(
      "SELECT body FROM entity WHERE type = ? AND id = ? AND body IS NOT NULL",
      type,
      id,
    );
    const row = stored && parse(stored);
    if (!row || !isVisible(rowClass(row), limit)) return refusal("not_found");
    const record = visibleFields(type, row, limit);
    return {
      records: [record],
      dataClass: strictest([rowClass(row), ...classesOf(type, record)]),
      isTrusted: isTrusted(row),
    };
  }
}

function matchesAll(type: string, where: NonNullable<QueryToolArgs["where"]>) {
  const conditions = where.map((condition) => {
    const field = FIELDS.get(type)?.get(condition.field);
    if (!field) throw new Error("a condition on an unknown field");
    return { name: condition.field, matches: matcher(condition, field) };
  });
  return (row: Entity) => conditions.every(({ name, matches }) => matches(row[name]));
}

/** A record without the field adds nothing. */
const sum = (rows: readonly Entity[], field: string) =>
  rows.reduce((all, row) => all + Number(row[field] ?? 0), 0);

/** Newest id first, unless the caller asks for an order; then that only settles ties. */
function inOrder(rows: Entity[], type: string, by: QueryToolArgs["order_by"]): Entity[] {
  const newest = rows.sort((a, b) => (String(a.id) < String(b.id) ? 1 : -1));
  const field = by && FIELDS.get(type)?.get(by.field);
  if (!field) return newest;
  const keyed = newest.map((row) => ({
    row,
    key: row[by.field] === undefined ? undefined : field.keyOf(row[by.field]),
  }));
  const direction = by.descending ? -1 : 1;
  keyed.sort((a, b) => {
    if (!a.key || !b.key) return Number(!a.key) - Number(!b.key);
    return direction * compareKeys(a.key, b.key);
  });
  return keyed.map(({ row }) => row);
}
