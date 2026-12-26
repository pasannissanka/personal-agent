import { closeSync, fchmodSync, fstatSync, openSync, statSync } from "node:fs";
import type { PlatformPort } from "../platform/index";
import { StoreError } from "./errors";
import { loadSqlite } from "./library";
import { Store } from "./sqlite";

const KEY_BYTES = 32;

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

/** Gets the key and the library once. The result opens the database, as often as an update needs it. */
export async function connector(path: string, platform: PlatformPort): Promise<() => Store> {
  const key = (await platform.databaseKey()).reveal();
  if (key.length !== KEY_BYTES) {
    throw new StoreError("store.invalid_key", `the database key must be ${KEY_BYTES} bytes`);
  }
  const sqlite = await loadSqlite();
  return () => {
    prepareFile(path);
    const store = Store.open(sqlite, path, key);
    try {
      store.run("PRAGMA busy_timeout = 5000");
      store.run("PRAGMA journal_mode = WAL");
      // What is committed survives a power cut: a used approval must stay used (ADR-0039). The second is for macOS.
      store.run("PRAGMA synchronous = FULL");
      store.run("PRAGMA fullfsync = ON");
      store.run("PRAGMA foreign_keys = ON");
      store.run("PRAGMA trusted_schema = OFF");
      return store;
    } catch (e) {
      store.close();
      throw e;
    }
  };
}
