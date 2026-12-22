import { CString, type Pointer, ptr, toArrayBuffer } from "bun:ffi";
import { StoreError } from "./errors";
import type { Sqlite } from "./library";

export type SqlValue = null | number | bigint | string | Uint8Array;
export type Row = Record<string, SqlValue>;

const OK = 0;
const ROW = 100;
const DONE = 101;
const NOTADB = 26;
const MAX_BYTES = 0x7fff_ffff;
const READWRITE_FULLMUTEX = 0x2 | 0x10000;
/** Tells SQLite to copy a bound value before the call returns. */
const TRANSIENT = -1n;

const cstr = (s: string) => Buffer.from(`${s}\0`, "utf8");
const pointerOut = () => new BigUint64Array(1);
const pointerFrom = (out: BigUint64Array) => Number(out[0]) as Pointer;

/** SQLCipher raw key syntax, `x'<64 hex digits>'`, built as bytes so that it can be wiped. */
function rawKey(key: Uint8Array): Uint8Array {
  const digit = (n: number) => (n < 10 ? 48 : 87) + n;
  const out = new Uint8Array(key.length * 2 + 3);
  out.set([120, 39]); // x'
  key.forEach((b, i) => {
    out[2 + i * 2] = digit(b >> 4);
    out[3 + i * 2] = digit(b & 15);
  });
  out[out.length - 1] = 39;
  return out;
}

/** The one connection to the encrypted database (C-01). Get one from `openStore`. */
export class Store {
  readonly #lib: Sqlite;
  #db: Pointer | null;

  private constructor(lib: Sqlite, db: Pointer) {
    this.#lib = lib;
    this.#db = db;
  }

  /** Opens an existing file (possibly empty) and proves the key before returning. */
  static open(lib: Sqlite, path: string, key: Uint8Array): Store {
    const out = pointerOut();
    const rc = lib.sqlite3_open_v2(cstr(path), ptr(out), READWRITE_FULLMUTEX, null);
    const db = pointerFrom(out);
    if (rc !== OK) {
      lib.sqlite3_close_v2(db);
      throw new StoreError("store.query_failed", "cannot open the database file", rc);
    }
    const store = new Store(lib, db);
    try {
      lib.sqlite3_extended_result_codes(db, 1);
      store.run("PRAGMA cipher = 'sqlcipher'");
      store.run("PRAGMA legacy = 4");
      // A SQLite without encryption ignores these pragmas and would write plaintext. By value: the library
      // names the column after its value.
      if (Object.values(store.get("PRAGMA cipher") ?? {})[0] !== "sqlcipher") {
        throw new StoreError("store.library_unusable", "this SQLite has no SQLCipher support");
      }
      const raw = rawKey(key);
      const keyed = lib.sqlite3_key(db, raw, raw.length);
      raw.fill(0);
      if (keyed !== OK) throw new StoreError("store.key_rejected", "SQLite refused the key", keyed);
      store.#proveKey();
      return store;
    } catch (e) {
      store.close();
      throw e;
    }
  }

  #proveKey(): void {
    try {
      this.get("SELECT count(*) FROM sqlite_master");
    } catch (e) {
      if (e instanceof StoreError && ((e.sqliteCode ?? 0) & 0xff) === NOTADB) {
        const detail = "wrong key, or not a database of this node";
        throw new StoreError("store.key_rejected", detail, e.sqliteCode);
      }
      throw e;
    }
  }

  run(sql: string, ...params: SqlValue[]): void {
    this.all(sql, ...params);
  }

  get(sql: string, ...params: SqlValue[]): Row | undefined {
    return this.all(sql, ...params)[0];
  }

  /** Runs exactly one statement. Pass every value as a parameter, never inside `sql`. */
  all(sql: string, ...params: SqlValue[]): Row[] {
    const statement = this.#prepare(sql);
    try {
      this.#bind(statement, params);
      const rows: Row[] = [];
      for (;;) {
        const rc = this.#lib.sqlite3_step(statement);
        if (rc === DONE) return rows;
        // No SQLite message here: it can quote a value, such as a malformed FTS5 query.
        if (rc !== ROW) throw new StoreError("store.query_failed", "statement failed", rc);
        rows.push(this.#row(statement));
      }
    } finally {
      this.#lib.sqlite3_finalize(statement);
    }
  }

  /** Commits when `fn` returns and rolls back when it throws. `fn` must be synchronous. */
  transaction<T>(fn: () => T): T {
    this.run("BEGIN IMMEDIATE");
    try {
      const result = fn();
      if (result instanceof Promise) throw new TypeError("transaction: fn must be synchronous");
      this.run("COMMIT");
      return result;
    } catch (e) {
      // SQLite has already rolled back after some errors, such as a full disk.
      if (this.#db !== null && this.#lib.sqlite3_get_autocommit(this.#db) === 0) {
        this.run("ROLLBACK");
      }
      throw e;
    }
  }

  close(): void {
    if (this.#db === null) return;
    this.#lib.sqlite3_close_v2(this.#db);
    this.#db = null;
  }

  #prepare(sql: string): Pointer {
    if (this.#db === null) throw new StoreError("store.closed", "the store is closed");
    const text = cstr(sql);
    const start = ptr(text);
    const out = pointerOut();
    const tail = pointerOut();
    const rc = this.#lib.sqlite3_prepare_v2(this.#db, start, text.length, ptr(out), ptr(tail));
    if (rc !== OK) {
      const message = this.#lib.sqlite3_errmsg(this.#db);
      throw new StoreError("store.query_failed", message ? `${new CString(message)}` : "error", rc);
    }
    const statement = pointerFrom(out);
    const rest = text.subarray(pointerFrom(tail) - start, -1).toString("utf8");
    if (!statement || !/^[\s;]*$/.test(rest)) {
      this.#lib.sqlite3_finalize(statement);
      throw new StoreError("store.query_failed", "expected exactly one statement");
    }
    return statement;
  }

  #bind(statement: Pointer, params: SqlValue[]): void {
    const expected = this.#lib.sqlite3_bind_parameter_count(statement);
    if (expected !== params.length) {
      const detail = `expected ${expected} parameters, got ${params.length}`;
      throw new StoreError("store.query_failed", detail);
    }
    params.forEach((value, i) => {
      const rc = this.#bindOne(statement, i + 1, value);
      if (rc !== OK) throw new StoreError("store.query_failed", `cannot bind value ${i + 1}`, rc);
    });
  }

  #bindOne(statement: Pointer, i: number, value: SqlValue): number {
    const lib = this.#lib;
    // Lengths cross as 32-bit integers, so a longer value would be cut short without an error.
    const size = typeof value === "string" ? Buffer.byteLength(value) : 0;
    if (Math.max(size, value instanceof Uint8Array ? value.length : 0) > MAX_BYTES) {
      throw new StoreError("store.query_failed", `value ${i} is too long`);
    }
    if (value === null) return lib.sqlite3_bind_null(statement, i);
    if (typeof value === "string") {
      const text = cstr(value);
      return lib.sqlite3_bind_text(statement, i, text, text.length - 1, TRANSIENT);
    }
    if (value instanceof Uint8Array) {
      // An empty array has no address, and SQLite reads a null address as NULL.
      if (value.length === 0) return lib.sqlite3_bind_zeroblob(statement, i, 0);
      return lib.sqlite3_bind_blob(statement, i, value, value.length, TRANSIENT);
    }
    if (typeof value === "number" && !Number.isSafeInteger(value) && Number.isFinite(value)) {
      return lib.sqlite3_bind_double(statement, i, value);
    }
    const integer = typeof value === "bigint" || Number.isSafeInteger(value) ? BigInt(value) : null;
    if (integer === null || BigInt.asIntN(64, integer) !== integer) {
      throw new StoreError("store.query_failed", `value ${i} is not a number SQLite can store`);
    }
    return lib.sqlite3_bind_int64(statement, i, integer);
  }

  #row(statement: Pointer): Row {
    const row: Row = {};
    for (let i = 0; i < this.#lib.sqlite3_column_count(statement); i++) {
      const name = this.#lib.sqlite3_column_name(statement, i);
      row[name ? `${new CString(name)}` : `${i}`] = this.#column(statement, i);
    }
    return row;
  }

  #column(statement: Pointer, i: number): SqlValue {
    const lib = this.#lib;
    const bytes = (at: Pointer | bigint | null) => {
      const length = lib.sqlite3_column_bytes(statement, i);
      // Copied: SQLite frees its buffer on the next step.
      return at && length > 0
        ? new Uint8Array(toArrayBuffer(Number(at) as Pointer, 0, length)).slice()
        : new Uint8Array();
    };
    switch (lib.sqlite3_column_type(statement, i)) {
      case 1: {
        const value = lib.sqlite3_column_int64(statement, i);
        const number = Number(value);
        return Number.isSafeInteger(number) ? number : value;
      }
      case 2:
        return lib.sqlite3_column_double(statement, i);
      case 3:
        return Buffer.from(bytes(lib.sqlite3_column_text(statement, i))).toString("utf8");
      case 4:
        return bytes(lib.sqlite3_column_blob(statement, i));
      default:
        return null;
    }
  }
}
