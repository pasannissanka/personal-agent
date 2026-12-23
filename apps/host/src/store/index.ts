/**
 * hostd module `store`: opens the encrypted database. Owning workstream: WS02. Constraints: C-01, C-17, C-21.
 * Architecture: docs/architecture/06-data-model.md, ADR-0013, ADR-0033 (see CONSTRAINTS.md for rules).
 */
import { closeSync, fchmodSync, fstatSync, openSync, statSync } from "node:fs";
import type { PlatformPort } from "../platform/index";
import { StoreError } from "./errors";
import { protectEventLog } from "./event-log";
import { loadSqlite } from "./library";
import { MIGRATIONS, type Migration, migrate } from "./migrations";
import { Store } from "./sqlite";

export { entityProjector } from "./entities";
export type { StoreErrorCode } from "./errors";
export { EventLog } from "./event-log";
export type { Migration } from "./migrations";
export { canonicalJson, type Projector, type StateTable } from "./projector";
export type { Row, SqlValue, Store } from "./sqlite";
export { StoreError };

const KEY_BYTES = 32;

export interface OpenStoreOptions {
  /** The database file. Its directory must exist. */
  path: string;
  platform: PlatformPort;
  /** For tests. The event log exists, and is append-only, only with the default migrations. */
  migrations?: readonly Migration[];
}

/** Creates the file when missing, readable only by this user. SQLite gives the -wal and -shm files the same mode. */
function prepareFile(path: string): void {
  const file = openSync(path, "a", 0o600);
  try {
    if (process.platform !== "win32") fchmodSync(file, 0o600);
    // SQLite would delete the WAL and start a new database, losing what the WAL still holds.
    const wal = statSync(`${path}-wal`, { throwIfNoEntry: false });
    if (fstatSync(file).size === 0 && wal && wal.size > 0) {
      const detail = "the database file is empty but its -wal file is not";
      throw new StoreError("store.database_damaged", detail);
    }
  } finally {
    closeSync(file);
  }
}

/** Opens the database, creating it when missing, and migrates it. Any failure leaves it closed. */
export async function openStore(options: OpenStoreOptions): Promise<Store> {
  const key = (await options.platform.databaseKey()).reveal();
  if (key.length !== KEY_BYTES) {
    throw new StoreError("store.invalid_key", `the database key must be ${KEY_BYTES} bytes`);
  }
  const sqlite = await loadSqlite();
  prepareFile(options.path);
  const store = Store.open(sqlite, options.path, key);
  try {
    store.run("PRAGMA busy_timeout = 5000");
    store.run("PRAGMA journal_mode = WAL");
    // What is committed survives a power cut: a used approval must stay used (ADR-0039). The second is for macOS.
    store.run("PRAGMA synchronous = FULL");
    store.run("PRAGMA fullfsync = ON");
    store.run("PRAGMA foreign_keys = ON");
    store.run("PRAGMA trusted_schema = OFF");
    migrate(store, options.migrations ?? MIGRATIONS);
    if (!options.migrations) protectEventLog(store);
    return store;
  } catch (e) {
    store.close();
    throw e;
  }
}
