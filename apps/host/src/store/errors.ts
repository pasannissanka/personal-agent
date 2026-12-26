export type StoreErrorCode =
  | "store.library_unusable"
  | "store.invalid_key"
  | "store.key_rejected"
  | "store.database_damaged"
  | "store.query_failed"
  | "store.closed"
  | "store.invalid_migration"
  | "store.migration_changed"
  | "store.schema_newer"
  | "store.snapshot_failed"
  | "store.rolled_back"
  | "store.invalid_event"
  | "store.event_conflict"
  | "store.event_refused";

/** Messages never hold bound values or keys (C-21, C-26). */
export class StoreError extends Error {
  override readonly name = "StoreError";
  readonly code: StoreErrorCode;
  /** SQLite's extended result code, when SQLite reported the failure. */
  readonly sqliteCode: number | undefined;

  constructor(code: StoreErrorCode, detail: string, sqliteCode?: number) {
    super(`${code}: ${detail}`);
    this.code = code;
    this.sqliteCode = sqliteCode;
  }
}
